/**
 * Create or edit a connection profile. The password is `Redacted` in the
 * Model, the messages and the Command args, so the message log and DevTools
 * never show it; it goes to the backend once, on save or test, and the
 * backend puts it in the OS keychain. An existing password is never read
 * back: leaving the field empty keeps it.
 */
import { Dialog } from "effect/ui/kit"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Layer, Redacted, Schema } from "effect"
import { Icon } from "../../components/Icon.ts"
import { icons } from "../../components/icons.ts"
import { Badge, Button, ColorDot, dialogPortalClass, ErrorState, formatDuration, inputClass, Spinner } from "../../components/ui.ts"
import {
  type ColorTag,
  ColorTag as ColorTagSchema,
  colorTags,
  CliAccess,
  sameCliTarget,
  ConnectionProfile,
  ConnectionProfileInput,
  defaultProfile,
  PasswordChange,
  type SslMode,
  SslMode as SslModeSchema,
  sslModes,
  TestResult,
  toInput
} from "../../domain/Connection.ts"
import { ErrorKind } from "../../domain/Errors.ts"
import { AsyncResult } from "effect/reactivity"
import { ListProjects } from "../../queries/Projects.ts"
import { dialectFor } from "../../drivers/dialects.ts"
import { ConnectionsTag, OpenSession } from "../../queries/Connections.ts"
import { Backend } from "../../services/Backend.ts"
import { FileDialogs } from "../../services/Platform.ts"

const TextField = Schema.Literals(["name", "host", "port", "database", "user", "caCertPath", "connectTimeout"])
type TextField = typeof TextField.Type

const presets = ["Development", "Staging", "Production"]
const Form = Schema.Struct({
  projectId: Schema.String,
  name: Schema.String,
  environment: Schema.String,
  customLabel: Schema.String,
  confirmSql: Schema.Boolean,
  confirmEdits: Schema.Boolean,
  color: ColorTagSchema,
  host: Schema.String,
  port: Schema.String,
  database: Schema.String,
  user: Schema.String,
  sslMode: SslModeSchema,
  caCertPath: Schema.String,
  connectTimeout: Schema.String,
  readOnly: Schema.Boolean
})
type Form = typeof Form.Type

const ProblemFields = {
  kind: ErrorKind,
  message: Schema.String,
  detail: Schema.NullOr(Schema.String),
  hint: Schema.NullOr(Schema.String)
}

const TestState = Schema.Union([
  Schema.TaggedStruct("Passed", { result: TestResult }),
  Schema.TaggedStruct("Failed", ProblemFields)
])

export const ConnectionEditorMessage = UiSchema.TaggedEnum({
  UpdatedField: { field: TextField, value: Schema.String },
  EnvironmentChanged: { field: Schema.Literals(["environment", "customLabel"]), value: Schema.String },
  GuardChanged: { field: Schema.Literals(["confirmSql", "confirmEdits"]), checked: Schema.Boolean },
  PickedColor: { color: ColorTagSchema },
  PickedSslMode: { mode: SslModeSchema },
  PickedCliAccess: { access: CliAccess },
  PickedProject: { projectId: Schema.String },
  ToggledReadOnly: { checked: Schema.Boolean },
  UpdatedPassword: { value: Schema.Redacted(Schema.String) },
  ClickedClearPassword: {},
  UpdatedUrl: { value: Schema.String },
  ClickedBrowseCaCert: {},
  CompletedPickCaCert: { path: Schema.NullOr(Schema.String) },
  ClickedTest: {},
  SucceededTestConnection: { result: TestResult },
  FailedTestConnection: ProblemFields,
  Submitted: {},
  SucceededSaveConnection: { profile: ConnectionProfile },
  FailedSaveConnection: ProblemFields,
  RequestedCloseDialog: {}
})

export const ConnectionEditorEvents = UiSchema.TaggedEnum({
  Saved: { profile: ConnectionProfile },
  RequestedClose: {}
})

export const ConnectionEditorProps = Schema.Struct({
  open: Schema.Boolean,
  /** The profile to edit; null creates a new one. Read once: re-key the editor for another. */
  initialProfile: Schema.NullOr(ConnectionProfile),
  /** The project a new connection starts in (the active one). Read once. */
  initialProjectId: Schema.String
})

const ConnectionEditorModel = Schema.Struct({
  form: Form,
  cliAccess: CliAccess,
  password: Schema.Redacted(Schema.String),
  passwordTouched: Schema.Boolean,
  clearPassword: Schema.Boolean,
  url: Schema.String,
  urlError: Schema.NullOr(Schema.String),
  submitted: Schema.Boolean,
  test: Schema.NullOr(TestState),
  saveError: Schema.NullOr(Schema.Struct(ProblemFields))
})
type ConnectionEditorModel = typeof ConnectionEditorModel.Type

// ---------------------------------------------------------------------------
// Form ↔ profile
// ---------------------------------------------------------------------------

const formOf = (profile: ConnectionProfile | null, projectId: string): Form => {
  const p = profile === null ? defaultProfile("", projectId) : toInput(profile)
  return {
    projectId: p.projectId,
    name: p.name,
    environment: !p.environment ? "" : presets.includes(p.environment.label) ? p.environment.label : "Custom",
    customLabel: p.environment?.label ?? "",
    confirmSql: p.environment?.confirmSql ?? true,
    confirmEdits: p.environment?.confirmEdits ?? true,
    color: p.color,
    host: p.host,
    port: String(p.port),
    database: p.database,
    user: p.user,
    sslMode: p.ssl.mode,
    caCertPath: p.ssl.caCertPath ?? "",
    connectTimeout: String(p.connectTimeoutSec),
    readOnly: p.readOnly
  }
}

const environmentLabel = (form: Form) => form.environment === "Custom" ? form.customLabel.trim() : form.environment

type Errors = Partial<Record<TextField, string>>

/** Derived, never stored. */
export const validate = (form: Form): Errors => {
  const errors: Errors = {}
  if (form.host.trim() === "") errors.host = "Enter a host name or address."
  const port = Number(form.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) errors.port = "Use a port from 1 to 65535."
  if (form.database.trim() === "") errors.database = "Enter a database name."
  if (form.user.trim() === "") errors.user = "Enter a user name."
  const timeout = Number(form.connectTimeout)
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 300) errors.connectTimeout = "Use 1 to 300 seconds."
  if ((form.sslMode === "verify-ca") && form.caCertPath.trim() === "") {
    errors.caCertPath = "verify-ca needs the CA certificate that signed the server's certificate."
  }
  return errors
}

const profileInput = (id: string, form: Form): ConnectionProfileInput => ({
  id,
  projectId: form.projectId,
  engine: "postgres",
  name: form.name.trim() === "" ? `${form.host.trim()}/${form.database.trim()}` : form.name.trim(),
  ...(environmentLabel(form) && { environment: {
    label: environmentLabel(form), confirmSql: form.confirmSql, confirmEdits: form.confirmEdits
  } }),
  color: form.color,
  host: form.host.trim(),
  port: Number(form.port),
  database: form.database.trim(),
  user: form.user.trim(),
  ssl: { mode: form.sslMode, caCertPath: form.caCertPath.trim() === "" ? null : form.caCertPath.trim() },
  connectTimeoutSec: Number(form.connectTimeout),
  readOnly: form.readOnly,
  transport: { _tag: "Direct" }
})

const passwordChange = (model: ConnectionEditorModel): PasswordChange =>
  model.passwordTouched && Redacted.value(model.password) !== ""
    ? { _tag: "Set", value: model.password }
    : model.clearPassword
    ? { _tag: "Clear" }
    : { _tag: "Keep" }

const problem = (error: { kind: ErrorKind; message: string; detail: string | null; hint: string | null }) => ({
  kind: error.kind,
  message: error.message,
  detail: error.detail,
  hint: error.hint
})

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export class TestConnection extends Command.Service<TestConnection>()("connections/TestConnection", {
  args: { profile: ConnectionProfileInput, password: PasswordChange },
  success: ConnectionEditorMessage,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ password, profile }) =>
      // A profile that isn't saved yet has no id; the test uses a throwaway one.
      Effect.suspend(() => backend.testConnection(profile.id === "" ? { ...profile, id: crypto.randomUUID() } : profile, password)).pipe(Effect.match({
        onSuccess: (result) => ConnectionEditorMessage.SucceededTestConnection({ result }),
        onFailure: (error) => ConnectionEditorMessage.FailedTestConnection(problem(error))
      }))
  }))
}

export class SaveConnection extends Command.Service<SaveConnection>()("connections/SaveConnection", {
  args: { profile: ConnectionProfileInput, password: PasswordChange, cliAccess: Schema.optionalKey(CliAccess) },
  success: ConnectionEditorMessage,
  mode: "queue",
  invalidates: () => [ConnectionsTag, OpenSession]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ password, profile, cliAccess }) =>
      Effect.suspend(() =>
        backend.saveConnection(profile.id === "" ? { ...profile, id: crypto.randomUUID() } : profile, password, cliAccess)
      ).pipe(Effect.match({
        onSuccess: (saved) => ConnectionEditorMessage.SucceededSaveConnection({ profile: saved }),
        onFailure: (error) => ConnectionEditorMessage.FailedSaveConnection(problem(error))
      }))
  }))
}

export class PickCaCert extends Command.Service<PickCaCert>()("connections/PickCaCert", {
  success: ConnectionEditorMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const dialogs = yield* FileDialogs
    return () =>
      dialogs.open({ title: "Choose a CA certificate", filters: [{ name: "Certificates", extensions: ["pem", "crt", "cer"] }] })
        .pipe(
          Effect.orElseSucceed(() => null),
          Effect.map((path) => ConnectionEditorMessage.CompletedPickCaCert({ path }))
        )
  }))
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

const ConnectionEditorDef = Html.component({
  name: "ConnectionEditor",
  props: ConnectionEditorProps,
  model: ConnectionEditorModel,
  message: ConnectionEditorMessage,
  events: ConnectionEditorEvents,
  queries: { projects: { query: ListProjects, args: () => ({}) } }
})

const sslLabels: Record<SslMode, string> = {
  disable: "Disable",
  prefer: "Prefer",
  require: "Require",
  "verify-ca": "Verify CA",
  "verify-full": "Verify full"
}

const sslDescriptions: Record<SslMode, string> = {
  disable: "No encryption.",
  prefer: "Encrypts when the server supports it; doesn't verify the certificate.",
  require: "Always encrypts; doesn't verify the certificate.",
  "verify-ca": "Always encrypts and checks the certificate against the CA.",
  "verify-full": "Also checks that the certificate matches the host name."
}

const colorNames: Record<ColorTag, string> = {
  gray: "Gray",
  red: "Red",
  orange: "Orange",
  yellow: "Yellow",
  green: "Green",
  teal: "Teal",
  blue: "Blue",
  purple: "Purple"
}

const Field = ConnectionEditorDef.fragment((h, options: {
  readonly field: TextField
  readonly label: string
  readonly value: string
  readonly error: string | undefined
  readonly placeholder?: string
  readonly type?: string
  readonly mono?: boolean
  readonly class?: string
}) => {
  const id = h.id("field", options.field)
  const errorId = h.id("error", options.field)
  return h.div.class("flex min-w-0 flex-col gap-1", options.class).children(
    h.label.class("text-xs font-medium text-fg-muted").attr("for", id).children(options.label),
    h.input
      .class(inputClass, options.mono === true && "font-mono text-xs")
      .attrs({
        id,
        type: options.type ?? "text",
        placeholder: options.placeholder ?? "",
        spellcheck: "false",
        autocomplete: "off",
        autocapitalize: "off",
        ...(options.error === undefined ? {} : { "aria-invalid": "true", "aria-describedby": errorId })
      })
      .value(options.value)
      .on("input", ({ value }) => ConnectionEditorMessage.UpdatedField({ field: options.field, value })),
    options.error !== undefined && h.p.attr("id", errorId).class("text-2xs text-danger").children(options.error)
  )
})

/** The project the connection belongs to; saving with another one moves it (and its open tabs). */
const ProjectField = ConnectionEditorDef.fragment((h, model: ConnectionEditorModel) => {
  const projects = AsyncResult.isSuccess(h.queries.projects) ? h.queries.projects.value : []
  if (projects.length === 0) return null
  return h.div.class("flex flex-col gap-1").children(
    h.label.class("text-xs font-medium text-fg-muted").attr("for", h.id("project")).children("Project"),
    h.select.class(inputClass, "pr-6").attr("id", h.id("project"))
      .on("change", ({ value }) => ConnectionEditorMessage.PickedProject({ projectId: value }))
      .children(projects.map((project) =>
        h.option.key(project.id).attr("value", project.id).selected(model.form.projectId === project.id).children(project.name)
      ))
  )
})

const TestPanel = ConnectionEditorDef.fragment((h, model: ConnectionEditorModel) => {
  if (h.isRunning(TestConnection)) {
    return h.div.class("flex items-center gap-2 rounded-md bg-bg-subtle px-3 py-2 text-xs text-fg-muted").attr("role", "status").children(
      Spinner(h, 12),
      "Connecting…"
    )
  }
  if (model.test === null) return null
  if (model.test._tag === "Passed") {
    const { result } = model.test
    return h.div
      .attr("role", "status")
      .class("flex items-center gap-2 rounded-md bg-staged-new px-3 py-2 text-xs text-fg")
      .children(
        h.span.class("text-success").children(Icon(h, icons.check, { size: 15 })),
        h.span.class("font-medium").children("Connected"),
        h.span.class("text-fg-muted").children(`PostgreSQL ${result.serverVersion}`),
        h.span.class("text-fg-muted tabular").children(`· ${formatDuration(result.latencyMs)} round trip`),
        result.tls ? Badge(h, "success").children(Icon(h, icons.ssl, { size: 11 }), "TLS") : Badge(h, "warning").children("Not encrypted")
      )
  }
  return h.div.class("rounded-md border border-danger/30 bg-danger-soft").children(ErrorState(h, { error: model.test, compact: true }))
})

export const ConnectionEditorNoDeps = ConnectionEditorDef.make({
  init: ({ props }) => ({
    cliAccess: props.initialProfile?.cliAccess ?? "disabled",
    form: formOf(props.initialProfile, props.initialProjectId),
    password: Redacted.make(""),
    passwordTouched: false,
    clearPassword: false,
    url: "",
    urlError: null,
    submitted: false,
    test: null,
    saveError: null
  }),
  update: {
    UpdatedField: ($, { field, value }) =>
      $.evolve({ form: { ...$.model.form, [field]: value }, test: null, saveError: null }),
    EnvironmentChanged: ($, { field, value }) => $.evolve({ form: { ...$.model.form, [field]: value } }),
    GuardChanged: ($, { field, checked }) => $.evolve({ form: { ...$.model.form, [field]: checked } }),
    PickedColor: ($, { color }) => $.evolve({ form: { ...$.model.form, color } }),
    PickedSslMode: ($, { mode }) => $.evolve({ form: { ...$.model.form, sslMode: mode }, test: null }),
    PickedCliAccess: ($, { access }) => $.evolve({ cliAccess: access }),
    PickedProject: ($, { projectId }) => $.evolve({ form: { ...$.model.form, projectId }, saveError: null }),
    ToggledReadOnly: ($, { checked }) => $.evolve({ form: { ...$.model.form, readOnly: checked } }),
    UpdatedPassword: ($, { value }) => $.evolve({ password: value, passwordTouched: true, clearPassword: false, test: null }),
    ClickedClearPassword: ($) =>
      $.evolve({ password: Redacted.make(""), passwordTouched: false, clearPassword: true, test: null }),
    UpdatedUrl: ($, { value }) => {
      if (value.trim() === "") return $.evolve({ url: value, urlError: null })
      const parsed = dialectFor("postgres").parseUrl(value)
      if (parsed._tag === "Invalid") return $.evolve({ url: value, urlError: parsed.reason })
      const { url } = parsed
      return $.evolve({
        url: value,
        urlError: null,
        test: null,
        form: {
          ...$.model.form,
          host: url.host,
          port: String(url.port),
          database: url.database,
          user: url.user,
          sslMode: url.sslMode ?? $.model.form.sslMode,
          caCertPath: url.caCertPath ?? $.model.form.caCertPath,
          connectTimeout: url.connectTimeoutSec === null ? $.model.form.connectTimeout : String(url.connectTimeoutSec)
        },
        ...(url.password === null
          ? {}
          : { password: Redacted.make(url.password), passwordTouched: true, clearPassword: false })
      })
    },
    ClickedBrowseCaCert: ($) => $.run(PickCaCert.make()),
    CompletedPickCaCert: ($, { path }) => path === null ? $.model : $.evolve({ form: { ...$.model.form, caCertPath: path } }),
    ClickedTest: ($) => {
      const errors = validate($.model.form)
      if (Object.keys(errors).length > 0) return $.evolve({ submitted: true })
      return $.evolve({ test: null }).run(TestConnection.make({
        profile: profileInput($.props.initialProfile?.id ?? "", $.model.form),
        password: passwordChange($.model)
      }))
    },
    SucceededTestConnection: ($, { result }) => $.evolve({ test: { _tag: "Passed", result } }),
    FailedTestConnection: ($, error) => $.evolve({ test: { _tag: "Failed", ...problem(error) } }),
    Submitted: ($) => {
      const errors = validate($.model.form)
      if (Object.keys(errors).length > 0) return $.evolve({ submitted: true })
      return $.evolve({ submitted: true, saveError: null }).run(SaveConnection.make({
        ...($.model.cliAccess === ($.props.initialProfile?.cliAccess ?? "disabled") ||
          ($.props.initialProfile !== null && passwordChange($.model)._tag !== "Keep")
          ? {} : { cliAccess: $.model.cliAccess }),
        profile: profileInput($.props.initialProfile?.id ?? "", $.model.form),
        password: passwordChange($.model)
      }))
    },
    SucceededSaveConnection: ($, { profile }) =>
      $.evolve({ password: Redacted.make(""), passwordTouched: false }).emit(ConnectionEditorEvents.Saved({ profile })),
    FailedSaveConnection: ($, error) => $.evolve({ saveError: problem(error) }),
    RequestedCloseDialog: ($) => $.emit(ConnectionEditorEvents.RequestedClose())
  },
  view: (h, model) => {
    const editing = h.props.initialProfile
    const errors = model.submitted ? validate(model.form) : {}
    const savedPassword = editing?.hasPassword === true && !model.clearPassword && !model.passwordTouched
    const saving = h.isRunning(SaveConnection)
    const changed = editing !== null && (!sameCliTarget(editing, profileInput(editing.id, model.form)) ||
      passwordChange(model)._tag !== "Keep")
    return Dialog(h, {
      props: { open: h.props.open },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => ConnectionEditorMessage.RequestedCloseDialog(),
        Settled: () => undefined
      },
      view: (dialog) =>
        h.div.class("contents").children(dialog.portal(h.div.class(dialogPortalClass))?.children(
          dialog.backdrop(h.div.class("motion-fade fixed inset-0 bg-scrim")),
          dialog.viewport(h.div.class("fixed inset-0 grid place-items-center overflow-y-auto p-6")).children(
            dialog.popup(h.div.class(
              "motion-dialog flex max-h-full w-full max-w-[560px] flex-col overflow-hidden rounded-xl border border-border",
              "bg-bg-elevated-solid shadow-pop"
            )).children(
              h.form.class("flex min-h-0 flex-col").attr("aria-label", "Connection settings")
                .on("submit", ConnectionEditorMessage.Submitted())
                .children(
                  // Header
                  h.div.class("flex items-start gap-3 border-b border-border px-5 py-4").children(
                    h.div.class("rounded-lg bg-accent-soft p-2 text-accent").children(Icon(h, icons.connection, { size: 18 })),
                    h.div.class("flex-1").children(
                      dialog.title(h.h2.class("text-base font-semibold")).children(editing === null ? "New connection" : "Edit connection"),
                      dialog.description(h.p.class("text-xs text-fg-muted")).children(
                        "PostgreSQL. The password is stored only in the system keychain."
                      )
                    ),
                    dialog.close(h.button.class("rounded-md p-1 text-fg-subtle hover:bg-bg-hover hover:text-fg").attrs({ type: "button", "aria-label": "Close" }))
                      .children(Icon(h, icons.close, { size: 16 }))
                  ),
                  // Body
                  h.div.class("flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4").children(
                    h.div.class("flex flex-col gap-1").children(
                      h.label.class("text-xs font-medium text-fg-muted").attr("for", h.id("url")).children("Paste a connection URL"),
                      h.input.class(inputClass, "font-mono text-xs").attrs({
                        id: h.id("url"),
                        type: "text",
                        placeholder: "postgres://user:password@host:5432/database?sslmode=require",
                        spellcheck: "false",
                        autocomplete: "off",
                        ...(model.urlError === null ? {} : { "aria-invalid": "true" })
                      }).value(model.url).on("input", ({ value }) => ConnectionEditorMessage.UpdatedUrl({ value })),
                      model.urlError !== null
                        ? h.p.class("text-2xs text-danger").children(model.urlError)
                        : model.url !== ""
                        ? h.p.class("text-2xs text-success").children("Filled in the fields below from the URL.")
                        : null
                    ),
                    h.div.class("h-px bg-border"),
                    // Name + color
                    h.div.class("flex items-end gap-3").children(
                      Field(h, { field: "name", label: "Name", value: model.form.name, error: errors.name, placeholder: "Production", class: "flex-1" }),
                      h.fieldset.class("flex flex-col gap-1").children(
                        h.legend.class("mb-1 text-xs font-medium text-fg-muted").children("Color"),
                        h.div.class("flex h-7 items-center gap-1").attr("role", "radiogroup").children(
                          colorTags.map((color) =>
                            h.label.key(color).class(
                              "relative flex size-6 items-center justify-center rounded-full",
                              model.form.color === color ? "ring-2 ring-accent ring-offset-1 ring-offset-bg-elevated-solid" : "hover:bg-bg-hover"
                            ).attr("title", colorNames[color]).children(
                              h.input.class("peer absolute inset-0 cursor-default opacity-0").attrs({
                                type: "radio",
                                name: h.id("color"),
                                value: color,
                                "aria-label": colorNames[color]
                              }).checked(model.form.color === color)
                                .on("change", ConnectionEditorMessage.PickedColor({ color })),
                              ColorDot(h, color, 12)
                            )
                          )
                        )
                      )
                    ),
                    ProjectField(h, model),
                    h.div.class("grid gap-2 text-xs").children(
                      h.label.class("flex items-center gap-3").children("Environment",
                        h.select.class(inputClass).on("change", ({ value }) => ConnectionEditorMessage.EnvironmentChanged({ field: "environment", value }))
                          .children(["", ...presets, "Custom"].map(label =>
                            h.option.key("env-" + label).attr("value", label).selected(label === model.form.environment).children(label || "Unset")))),
                      model.form.environment === "Custom" && h.input.class(inputClass)
                        .attrs({ "aria-label": "Custom environment", placeholder: "Environment name" }).value(model.form.customLabel)
                        .on("input", ({ value }) => ConnectionEditorMessage.EnvironmentChanged({ field: "customLabel", value })),
                      environmentLabel(model.form).toLowerCase() === "production" && h.div.class("grid gap-2 rounded-md bg-danger-soft p-3").children(
                        (["confirmSql", "confirmEdits"] as const).map(field =>
                          h.label.key(field).class("flex items-center gap-2").children(
                            h.input.attr("type", "checkbox").checked(model.form[field])
                              .on("change", ({ checked }) => ConnectionEditorMessage.GuardChanged({ field, checked })),
                            field === "confirmSql" ? "Confirm SQL writes on Production" : "Confirm staged edits on Production"
                          ))
                      )
                    ),
                    h.div.class("grid grid-cols-[1fr_96px] gap-3").children(
                      Field(h, { field: "host", label: "Host", value: model.form.host, error: errors.host, placeholder: "localhost" }),
                      Field(h, { field: "port", label: "Port", value: model.form.port, error: errors.port, mono: true })
                    ),
                    h.div.class("grid grid-cols-2 gap-3").children(
                      Field(h, { field: "database", label: "Database", value: model.form.database, error: errors.database }),
                      Field(h, { field: "user", label: "User", value: model.form.user, error: errors.user })
                    ),
                    // Password
                    h.div.class("flex flex-col gap-1").children(
                      h.div.class("flex items-center justify-between").children(
                        h.label.class("text-xs font-medium text-fg-muted").attr("for", h.id("password")).children("Password"),
                        savedPassword &&
                          h.span.class("flex items-center gap-2 text-2xs text-fg-subtle").children(
                            Badge(h, "neutral").children(Icon(h, icons.primaryKey, { size: 11 }), "Saved in keychain"),
                            h.button.class("text-accent hover:underline").attr("type", "button")
                              .on("click", ConnectionEditorMessage.ClickedClearPassword()).children("Remove")
                          ),
                        model.clearPassword && h.span.class("text-2xs text-warning").children("The saved password will be removed")
                      ),
                      h.input.class(inputClass).attrs({
                        id: h.id("password"),
                        type: "password",
                        autocomplete: "off",
                        placeholder: savedPassword ? "Leave empty to keep the saved password" : "Optional"
                      })
                        .value(Redacted.value(model.password))
                        .on("input", ({ value }) => ConnectionEditorMessage.UpdatedPassword({ value: Redacted.make(value) }))
                    ),
                    // SSL
                    h.div.class("grid grid-cols-2 items-start gap-3").children(
                      h.div.class("flex flex-col gap-1").children(
                        h.label.class("text-xs font-medium text-fg-muted").attr("for", h.id("ssl")).children("SSL mode"),
                        h.select.class(inputClass, "pr-6").attr("id", h.id("ssl"))
                          .on("change", ({ value }) => {
                            const mode = sslModes.find((m) => m === value)
                            return mode === undefined ? undefined : ConnectionEditorMessage.PickedSslMode({ mode })
                          })
                          .children(sslModes.map((mode) =>
                            h.option.key(mode).attr("value", mode).selected(model.form.sslMode === mode).children(sslLabels[mode])
                          )),
                        h.p.class("text-2xs text-fg-subtle").children(sslDescriptions[model.form.sslMode])
                      ),
                      h.div.class("flex flex-col gap-1").children(
                        h.label.class("text-xs font-medium text-fg-muted").attr("for", h.id("field", "caCertPath")).children("CA certificate"),
                        h.div.class("flex gap-1.5").children(
                          h.input.class(inputClass, "font-mono text-xs").attrs({
                            id: h.id("field", "caCertPath"),
                            type: "text",
                            placeholder: model.form.sslMode === "disable" ? "Not used" : "System trust store",
                            spellcheck: "false",
                            ...(errors.caCertPath === undefined ? {} : { "aria-invalid": "true" })
                          }).disabled(model.form.sslMode === "disable").value(model.form.caCertPath)
                            .on("input", ({ value }) => ConnectionEditorMessage.UpdatedField({ field: "caCertPath", value })),
                          Button(h, {}).disabled(model.form.sslMode === "disable").on("click", ConnectionEditorMessage.ClickedBrowseCaCert())
                            .children("Browse…")
                        ),
                        errors.caCertPath !== undefined && h.p.class("text-2xs text-danger").children(errors.caCertPath)
                      )
                    ),
                    h.div.class("grid grid-cols-2 items-end gap-3").children(
                      Field(h, {
                        field: "connectTimeout",
                        label: "Connect timeout (seconds)",
                        value: model.form.connectTimeout,
                        error: errors.connectTimeout,
                        mono: true
                      }),
                      h.label.class("flex h-7 items-center gap-2 text-sm").children(
                        h.input.class("size-4 accent-[var(--accent)]").attr("type", "checkbox").checked(model.form.readOnly)
                          .on("change", ({ checked }) => ConnectionEditorMessage.ToggledReadOnly({ checked })),
                        Icon(h, icons.readOnly, { size: 14, class: "text-fg-muted" }),
                        "Read-only connection"
                      )
                    ),
                    h.div.class("grid gap-1.5 border-t border-border pt-3").children(
                      h.label.class("text-xs font-medium").attr("for", h.id("cli-access")).children("DataDan CLI access"),
                      h.select.class(inputClass).attr("id", h.id("cli-access")).disabled(changed)
                        .on("change", ({ value }) => {
                          const access = CliAccess.literals.find((level) => level === value)
                          return access && ConnectionEditorMessage.PickedCliAccess({ access })
                        }).children(CliAccess.literals.map((access) =>
                          h.option.key(access).attr("value", access).selected((changed ? "disabled" : model.cliAccess) === access)
                            .children({ disabled: "Disabled", catalog: "Catalog only", readOnly: "Catalog and read-only SQL" }[access]))),
                      h.p.class("text-2xs text-fg-muted").children(changed
                        ? "Changing the target or password disables CLI access. Reopen the connection to grant access again."
                        : "Local scripts and agents can inspect names and definitions in this database. SQL access also lets them read rows without confirmation.")
                    ),
                    TestPanel(h, model),
                    model.saveError !== null &&
                      h.div.class("rounded-md border border-danger/30 bg-danger-soft").children(ErrorState(h, { error: model.saveError, compact: true }))
                  ),
                  // Footer
                  h.div.class("flex items-center gap-2 border-t border-border bg-bg-subtle px-5 py-3").children(
                    Button(h, {}).on("click", ConnectionEditorMessage.ClickedTest()).disabled(h.isRunning(TestConnection))
                      .children(Icon(h, icons.connect, { size: 14 }), "Test connection"),
                    h.div.class("flex-1"),
                    dialog.close(Button(h, { variant: "ghost" })).children("Cancel"),
                    Button(h, { variant: "primary" }).attr("type", "submit").disabled(saving)
                      .children(saving ? "Saving…" : editing === null ? "Add connection" : "Save")
                  )
                )
            )
          )
        ))
    })
  }
})

export const ConnectionEditor = ConnectionEditorNoDeps.pipe(
  Component.provide(Layer.mergeAll(TestConnection.layer, SaveConnection.layer, PickCaCert.layer, ListProjects.layer))
)
