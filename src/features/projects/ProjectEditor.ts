/**
 * Create or edit a project: its name and its icon (from an image file, from
 * an address, or none). Editing applies an icon change at once. Creating
 * previews the chosen icon at once (the backend reads and checks it but
 * stores nothing), then saves the name and stores exactly that icon. If the
 * icon fails after the project was created, the dialog stays open on the new
 * project with the error, and closing it still reports the project as created.
 *
 * `DeleteProjectDialog` is the confirmation for deleting a project with its
 * connections, reached from the switcher.
 */
import { AlertDialog, Dialog } from "effect/ui/kit"
import { Command, Component, UiSchema } from "effect/ui"
import { Html, HtmlCommand } from "effect/ui/html"
import { Effect, Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Icon } from "../../components/Icon.ts"
import { icons } from "../../components/icons.ts"
import { ProjectIcon } from "../../components/ProjectIcon.ts"
import { Button, dialogPortalClass, inputClass, Spinner } from "../../components/ui.ts"
import { ErrorKind } from "../../domain/Errors.ts"
import {
  IconInput,
  Project,
  PROJECT_NAME_MAX,
  ProjectIcon as ProjectIconSchema,
  type ProjectIconSource
} from "../../domain/Project.ts"
import { ConnectionsTag, OpenSession } from "../../queries/Connections.ts"
import { ListProjects, ProjectsTag } from "../../queries/Projects.ts"
import { Backend } from "../../services/Backend.ts"
import { FileDialogs } from "../../services/Platform.ts"

const Problem = Schema.Struct({
  kind: ErrorKind,
  message: Schema.String,
  detail: Schema.NullOr(Schema.String),
  hint: Schema.NullOr(Schema.String)
})
type Problem = typeof Problem.Type

const problem = (error: Problem): Problem => ({ kind: error.kind, message: error.message, detail: error.detail, hint: error.hint })

/** Which field an icon came from, so its error shows under that field. */
const IconField = Schema.Literals(["file", "url"])
type IconField = typeof IconField.Type

const fieldOf = (input: IconInput | ProjectIconSource): IconField => input._tag === "File" ? "file" : "url"

/** The image types the file dialog offers (the backend checks the bytes anyway). */
export const iconFileExtensions = ["png", "jpg", "jpeg", "gif", "webp", "ico", "svg"] as const

export const ProjectEditorMessage = UiSchema.TaggedEnum({
  UpdatedName: { value: Schema.String },
  ClickedChooseFile: {},
  CompletedPickIconFile: { path: Schema.NullOr(Schema.String) },
  ClickedFromUrl: {},
  UpdatedIconUrl: { value: Schema.String },
  SubmittedIconUrl: {},
  ClickedCancelIconUrl: {},
  ClickedRemoveIcon: {},
  SucceededSetProjectIcon: { input: IconField },
  FailedSetProjectIcon: { input: IconField, problem: Problem },
  SucceededPreviewProjectIcon: { input: IconField, icon: ProjectIconSchema },
  FailedPreviewProjectIcon: { input: IconField, problem: Problem },
  SucceededClearProjectIcon: {},
  FailedClearProjectIcon: { problem: Problem },
  Submitted: {},
  SucceededSaveProject: { projectId: Schema.String },
  FailedSaveProject: { problem: Problem },
  /** The project was saved (or created) but its new icon couldn't be set. */
  FailedSetIconAfterSave: { projectId: Schema.String, input: IconField, problem: Problem },
  RequestedCloseDialog: {}
})

export const ProjectEditorEvents = UiSchema.TaggedEnum({
  /** `created`: the project is new (the App makes it the active one). */
  Saved: { projectId: Schema.String, created: Schema.Boolean },
  RequestedClose: {}
})

export const ProjectEditorProps = Schema.Struct({
  open: Schema.Boolean,
  /** The project to edit; null creates one. Read once: re-key the editor for another. */
  initialProject: Schema.NullOr(Project)
})

const ProjectEditorModel = Schema.Struct({
  name: Schema.String,
  submitted: Schema.Boolean,
  /** The project being edited: the initial one, or the one this dialog created. */
  projectId: Schema.NullOr(Schema.String),
  /** This dialog created the project (its icon then failed). */
  created: Schema.Boolean,
  nameError: Schema.NullOr(Problem),
  /** The icon chosen for a project that doesn't exist yet, as previewed; stored once it's created. */
  pendingIcon: Schema.NullOr(ProjectIconSchema),
  urlOpen: Schema.Boolean,
  url: Schema.String,
  urlError: Schema.NullOr(Problem),
  fileError: Schema.NullOr(Problem),
  clearError: Schema.NullOr(Problem)
})
type ProjectEditorModel = typeof ProjectEditorModel.Type

/** Derived, never stored. */
export const nameError = (name: string): string | null => {
  const trimmed = name.trim()
  if (trimmed === "") return "Enter a project name."
  if (Array.from(trimmed).length > PROJECT_NAME_MAX) return `Use at most ${PROJECT_NAME_MAX} characters.`
  return null
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const setIcon = (backend: Backend["Service"], projectId: string, input: IconInput) =>
  input._tag === "File" ? backend.setProjectIconFromFile(projectId, input.path) : backend.setProjectIconFromUrl(projectId, input.url)

/** Saves the name (creating the project when `id` is null), then stores the previewed icon. */
export class SaveProject extends Command.Service<SaveProject>()("projects/SaveProject", {
  args: { id: Schema.NullOr(Schema.String), name: Schema.String, icon: Schema.NullOr(ProjectIconSchema) },
  success: ProjectEditorMessage,
  mode: "queue",
  invalidates: () => [ProjectsTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ icon, id, name }) =>
      Effect.suspend(() => backend.saveProject({ id: id ?? crypto.randomUUID(), name })).pipe(
        Effect.matchEffect({
          onFailure: (error) => Effect.succeed(ProjectEditorMessage.FailedSaveProject({ problem: problem(error) })),
          onSuccess: (project) =>
            icon === null
              ? Effect.succeed(ProjectEditorMessage.SucceededSaveProject({ projectId: project.id }))
              : backend.setProjectIconFromPreview(project.id, icon).pipe(Effect.match({
                onSuccess: () => ProjectEditorMessage.SucceededSaveProject({ projectId: project.id }),
                onFailure: (error) =>
                  ProjectEditorMessage.FailedSetIconAfterSave({ projectId: project.id, input: fieldOf(icon.source), problem: problem(error) })
              }))
        })
      )
  }))
}

/** Sets an existing project's icon. */
export class SetProjectIcon extends Command.Service<SetProjectIcon>()("projects/SetProjectIcon", {
  args: { projectId: Schema.String, input: IconInput },
  success: ProjectEditorMessage,
  mode: "switch",
  invalidates: () => [ProjectsTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ input, projectId }) =>
      setIcon(backend, projectId, input).pipe(Effect.match({
        onSuccess: () => ProjectEditorMessage.SucceededSetProjectIcon({ input: fieldOf(input) }),
        onFailure: (error) => ProjectEditorMessage.FailedSetProjectIcon({ input: fieldOf(input), problem: problem(error) })
      }))
  }))
}

/** Reads and checks an icon for a project that doesn't exist yet, to show it; stores nothing. */
export class PreviewProjectIcon extends Command.Service<PreviewProjectIcon>()("projects/PreviewProjectIcon", {
  args: { input: IconInput },
  success: ProjectEditorMessage,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ input }) =>
      backend.previewProjectIcon(input).pipe(Effect.match({
        onSuccess: (icon) => ProjectEditorMessage.SucceededPreviewProjectIcon({ input: fieldOf(input), icon }),
        onFailure: (error) => ProjectEditorMessage.FailedPreviewProjectIcon({ input: fieldOf(input), problem: problem(error) })
      }))
  }))
}

export class ClearProjectIcon extends Command.Service<ClearProjectIcon>()("projects/ClearProjectIcon", {
  args: { projectId: Schema.String },
  success: ProjectEditorMessage,
  invalidates: () => [ProjectsTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ projectId }) =>
      backend.clearProjectIcon(projectId).pipe(Effect.match({
        onSuccess: () => ProjectEditorMessage.SucceededClearProjectIcon(),
        onFailure: (error) => ProjectEditorMessage.FailedClearProjectIcon({ problem: problem(error) })
      }))
  }))
}

export class PickIconFile extends Command.Service<PickIconFile>()("projects/PickIconFile", {
  success: ProjectEditorMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const dialogs = yield* FileDialogs
    return () =>
      dialogs.open({ title: "Choose an icon", filters: [{ name: "Images", extensions: iconFileExtensions }] }).pipe(
        Effect.orElseSucceed(() => null),
        Effect.map((path) => ProjectEditorMessage.CompletedPickIconFile({ path }))
      )
  }))
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

const ProjectEditorDef = Html.component({
  name: "ProjectEditor",
  props: ProjectEditorProps,
  model: ProjectEditorModel,
  message: ProjectEditorMessage,
  events: ProjectEditorEvents,
  queries: { projects: { query: ListProjects, args: () => ({}) } }
})

const IconUrlInput = Html.ref("ProjectEditor.iconUrl", "input")
const focusUrl = HtmlCommand.Focus.make({ ref: IconUrlInput }).pipe(Command.asNoop)

/** A saved project's icon is set at once; a new project's is previewed, and stored when it's created. */
const chooseIcon = (model: ProjectEditorModel, input: IconInput) =>
  model.projectId === null ? PreviewProjectIcon.make({ input }) : SetProjectIcon.make({ projectId: model.projectId, input })

const ProblemText = ProjectEditorDef.fragment((h, error: Problem | null, id: string) =>
  error === null ? null : h.div.attrs({ id, role: "alert" }).class("flex flex-col gap-0.5 text-2xs").children(
    h.p.class("text-danger").children(error.message),
    error.hint !== null && h.p.class("text-fg-muted").children(error.hint)
  )
)

const sourceText = (source: ProjectIconSource): string =>
  source._tag === "File" ? `From ${source.fileName}` : `From ${source.url}`

export const ProjectEditorNoDeps = ProjectEditorDef.make({
  init: ({ props }) => ({
    name: props.initialProject?.name ?? "",
    submitted: false,
    projectId: props.initialProject?.id ?? null,
    created: false,
    nameError: null,
    pendingIcon: null,
    urlOpen: false,
    url: "",
    urlError: null,
    fileError: null,
    clearError: null
  }),
  update: {
    UpdatedName: ($, { value }) => $.evolve({ name: value, nameError: null }),
    ClickedChooseFile: ($) => $.evolve({ fileError: null }).run(PickIconFile.make()),
    CompletedPickIconFile: ($, { path }) =>
      path === null ? $.model : $.evolve({ fileError: null }).run(chooseIcon($.model, { _tag: "File", path })),
    ClickedFromUrl: ($) => $.evolve({ urlOpen: true, urlError: null }).run(focusUrl),
    UpdatedIconUrl: ($, { value }) => $.evolve({ url: value, urlError: null }),
    SubmittedIconUrl: ($) => {
      const url = $.model.url.trim()
      if (url === "") {
        return $.evolve({ urlError: { kind: "invalidInput", message: "Enter the address of an image or a website.", detail: null, hint: null } })
      }
      return $.evolve({ urlError: null }).run(chooseIcon($.model, { _tag: "Url", url }))
    },
    ClickedCancelIconUrl: ($) => $.evolve({ urlOpen: false, url: "", urlError: null }),
    ClickedRemoveIcon: ($) =>
      $.model.projectId === null
        ? $.evolve({ pendingIcon: null })
        : $.evolve({ clearError: null }).run(ClearProjectIcon.make({ projectId: $.model.projectId })),
    SucceededSetProjectIcon: ($, { input }) =>
      input === "url" ? $.evolve({ urlOpen: false, url: "", urlError: null }) : $.evolve({ fileError: null }),
    FailedSetProjectIcon: ($, { input, problem }) =>
      input === "url" ? $.evolve({ urlOpen: true, urlError: problem }) : $.evolve({ fileError: problem }),
    SucceededPreviewProjectIcon: ($, { icon, input }) =>
      input === "url"
        ? $.evolve({ pendingIcon: icon, urlOpen: false, url: "", urlError: null, fileError: null })
        : $.evolve({ pendingIcon: icon, fileError: null, urlError: null }),
    FailedPreviewProjectIcon: ($, { input, problem }) =>
      input === "url" ? $.evolve({ urlOpen: true, urlError: problem }) : $.evolve({ fileError: problem }),
    SucceededClearProjectIcon: ($) => $.evolve({ clearError: null }),
    FailedClearProjectIcon: ($, { problem }) => $.evolve({ clearError: problem }),
    Submitted: ($) => {
      if (nameError($.model.name) !== null) return $.evolve({ submitted: true })
      return $.evolve({ submitted: true, nameError: null }).run(SaveProject.make({
        id: $.model.projectId,
        name: $.model.name.trim(),
        icon: $.model.projectId === null ? $.model.pendingIcon : null
      }))
    },
    SucceededSaveProject: ($, { projectId }) =>
      $.emit(ProjectEditorEvents.Saved({ projectId, created: $.model.projectId === null || $.model.created })),
    FailedSaveProject: ($, { problem }) => $.evolve({ nameError: problem }),
    FailedSetIconAfterSave: ($, { input, problem, projectId }) => {
      const created = $.model.projectId === null || $.model.created
      const next = { ...$.model, projectId, created, pendingIcon: null }
      const source = $.model.pendingIcon?.source
      return input === "url"
        ? $.set({ ...next, urlOpen: true, url: source?._tag === "Url" ? source.url : $.model.url, urlError: problem })
        : $.set({ ...next, fileError: problem })
    },
    RequestedCloseDialog: ($) =>
      $.model.created && $.model.projectId !== null
        ? $.emit(ProjectEditorEvents.Saved({ projectId: $.model.projectId, created: true }))
        : $.emit(ProjectEditorEvents.RequestedClose())
  },
  view: (h, model) => {
    const projects = AsyncResult.isSuccess(h.queries.projects) ? h.queries.projects.value : []
    const saved = model.projectId === null ? null : projects.find((p) => p.id === model.projectId) ?? null
    const editing = model.projectId !== null
    const clientError = model.submitted ? nameError(model.name) : null
    const nameProblem = clientError ?? model.nameError?.message ?? null
    const saving = h.isRunning(SaveProject)
    const fetching = h.isRunning(SetProjectIcon) || h.isRunning(PreviewProjectIcon)
    // A saved project shows its stored icon; a new one the icon previewed for it.
    const icon = saved?.icon ?? model.pendingIcon
    const preview = { name: model.name.trim() === "" ? "?" : model.name, icon }
    return Dialog(h, {
      props: { open: h.props.open },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => ProjectEditorMessage.RequestedCloseDialog(),
        Settled: () => undefined
      },
      view: (dialog) =>
        h.div.class("contents").children(dialog.portal(h.div.class(dialogPortalClass))?.children(
          dialog.backdrop(h.div.class("motion-fade fixed inset-0 bg-scrim")),
          dialog.viewport(h.div.class("fixed inset-0 grid place-items-center overflow-y-auto p-6")).children(
            dialog.popup(h.div.class(
              "motion-dialog flex max-h-full w-full max-w-[440px] flex-col overflow-hidden rounded-xl border border-border",
              "bg-bg-elevated-solid shadow-pop"
            )).children(
              h.form.class("flex min-h-0 flex-col").attr("aria-label", "Project settings")
                .on("submit", ProjectEditorMessage.Submitted())
                .children(
                  h.div.class("flex items-start gap-3 border-b border-border px-5 py-4").children(
                    h.div.class("rounded-lg bg-accent-soft p-2 text-accent").children(Icon(h, icons.project, { size: 18 })),
                    h.div.class("flex-1").children(
                      dialog.title(h.h2.class("text-base font-semibold")).children(
                        editing && !model.created ? "Edit project" : "New project"
                      ),
                      dialog.description(h.p.class("text-xs text-fg-muted")).children(
                        "A project groups connections. Each project keeps its own open tabs."
                      )
                    )
                  ),
                  h.div.class("flex min-w-0 flex-col gap-4 px-5 py-4").children(
                    // Name
                    h.div.class("flex flex-col gap-1").children(
                      h.label.class("text-xs font-medium text-fg-muted").attr("for", h.id("name")).children("Name"),
                      h.input.class(inputClass).attrs({
                        id: h.id("name"),
                        type: "text",
                        maxlength: String(PROJECT_NAME_MAX),
                        autocomplete: "off",
                        spellcheck: "false",
                        placeholder: "Acme",
                        "aria-invalid": nameProblem === null ? undefined : "true",
                        "aria-describedby": nameProblem === null ? undefined : h.id("name-error")
                      }).value(model.name).on("input", ({ value }) => ProjectEditorMessage.UpdatedName({ value })),
                      nameProblem !== null &&
                        h.div.attrs({ id: h.id("name-error"), role: "alert" }).class("flex flex-col gap-0.5 text-2xs").children(
                          h.p.class("text-danger").children(nameProblem),
                          clientError === null && model.nameError?.hint !== null && model.nameError?.hint !== undefined &&
                            h.p.class("text-fg-muted").children(model.nameError.hint)
                        )
                    ),
                    // Icon
                    h.fieldset.class("flex min-w-0 flex-col gap-2").children(
                      h.legend.class("mb-1 text-xs font-medium text-fg-muted").children("Icon"),
                      h.div.class("flex items-center gap-3").children(
                        h.div.class("flex size-12 shrink-0 items-center justify-center rounded-lg border border-border bg-bg-subtle")
                          .children(ProjectIcon(h, preview, { size: 32 })),
                        h.div.class("flex min-w-0 flex-1 flex-col gap-1.5").children(
                          h.div.class("flex flex-wrap gap-1.5").children(
                            Button(h, { size: "sm" }).attr("disabled", fetching || saving ? "" : undefined)
                              .on("click", ProjectEditorMessage.ClickedChooseFile())
                              .children(Icon(h, icons.upload, { size: 13 }), "Choose file…"),
                            Button(h, { size: "sm" }).attr("disabled", fetching || saving ? "" : undefined)
                              .attr("aria-expanded", model.urlOpen ? "true" : "false")
                              .on("click", ProjectEditorMessage.ClickedFromUrl())
                              .children(Icon(h, icons.url, { size: 13 }), "From URL…"),
                            (icon !== null || model.pendingIcon !== null) &&
                              Button(h, { size: "sm", variant: "ghost" }).attr("disabled", fetching || saving ? "" : undefined)
                                .on("click", ProjectEditorMessage.ClickedRemoveIcon())
                                .children("Remove icon")
                          ),
                          h.p.class("text-2xs text-fg-subtle [overflow-wrap:anywhere]").children(
                            icon !== null
                              ? sourceText(icon.source)
                              : "PNG, JPEG, GIF, WebP, ICO or SVG, up to 2 MB. A website's address uses its icon."
                          )
                        )
                      ),
                      ProblemText(h, model.fileError, h.id("file-error")),
                      ProblemText(h, model.clearError, h.id("clear-error")),
                      model.urlOpen &&
                        h.div.class("flex flex-col gap-1").children(
                          h.label.class("sr-only").attr("for", h.id("url")).children("Image or website address"),
                          h.div.class("flex min-w-0 gap-1.5").children(
                            h.input.ref(IconUrlInput).class(inputClass, "min-w-0 flex-1 font-mono text-xs").attrs({
                              id: h.id("url"),
                              type: "url",
                              inputmode: "url",
                              autocomplete: "off",
                              spellcheck: "false",
                              placeholder: "https://example.com/logo.png",
                              "aria-invalid": model.urlError === null ? undefined : "true",
                              "aria-describedby": model.urlError === null ? undefined : h.id("url-error")
                            }).value(model.url)
                              .on("input", ({ value }) => ProjectEditorMessage.UpdatedIconUrl({ value }))
                              // Enter fetches instead of submitting the whole form.
                              .on("keydown", ({ key }) => key === "Enter" ? ProjectEditorMessage.SubmittedIconUrl() : undefined, { preventDefault: true }),
                            Button(h, { size: "sm" }).attr("disabled", fetching ? "" : undefined)
                              .on("click", ProjectEditorMessage.SubmittedIconUrl())
                              .children(fetching ? h.span.class("delayed-reveal inline-flex").children(Spinner(h, 12)) : null, "Fetch"),
                            Button(h, { size: "sm", variant: "ghost" }).attr("aria-label", "Cancel the address")
                              .on("click", ProjectEditorMessage.ClickedCancelIconUrl()).children("Cancel")
                          ),
                          ProblemText(h, model.urlError, h.id("url-error"))
                        )
                    )
                  ),
                  h.div.class("flex items-center justify-end gap-2 border-t border-border px-5 py-3").children(
                    Button(h, {}).on("click", ProjectEditorMessage.RequestedCloseDialog()).children(model.created ? "Close" : "Cancel"),
                    Button(h, { variant: "primary" }).attrs({ type: "submit", disabled: saving ? "" : undefined }).children(
                      saving ? h.span.class("delayed-reveal inline-flex").children(Spinner(h, 12)) : null,
                      editing && !model.created ? "Save" : model.created ? "Save" : "Create project"
                    )
                  )
                )
            )
          )
        ))
    })
  }
})

export const ProjectEditor = ProjectEditorNoDeps.pipe(
  Component.provide(Layer.mergeAll(
    SaveProject.layer,
    SetProjectIcon.layer,
    PreviewProjectIcon.layer,
    ClearProjectIcon.layer,
    PickIconFile.layer,
    ListProjects.layer
  ))
)

// ---------------------------------------------------------------------------
// Delete confirmation
// ---------------------------------------------------------------------------

export const DeleteProjectMessage = UiSchema.TaggedEnum({
  ClickedConfirmDelete: {},
  SucceededDeleteProject: { projectId: Schema.String },
  FailedDeleteProject: { problem: Problem },
  RequestedCloseDialog: {}
})

export const DeleteProjectEvents = UiSchema.TaggedEnum({
  Deleted: { projectId: Schema.String },
  RequestedClose: {}
})

export const DeleteProjectProps = Schema.Struct({
  open: Schema.Boolean,
  project: Schema.NullOr(Project),
  queryCount: Schema.optionalKey(Schema.Number),
  connectionCount: Schema.Number
})

export class DeleteProject extends Command.Service<DeleteProject>()("projects/DeleteProject", {
  args: { projectId: Schema.String },
  success: DeleteProjectMessage,
  invalidates: () => [ProjectsTag, ConnectionsTag, OpenSession]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ projectId }) =>
      backend.deleteProject(projectId).pipe(Effect.match({
        onSuccess: () => DeleteProjectMessage.SucceededDeleteProject({ projectId }),
        onFailure: (error) => DeleteProjectMessage.FailedDeleteProject({ problem: problem(error) })
      }))
  }))
}

/** What deleting removes, in words. */
export const deleteConsequence = (count: number): string =>
  count === 0
    ? "It has no connections. This can't be undone."
    : count === 1
    ? "Its 1 connection and its saved password will be deleted. This can't be undone."
    : `Its ${count} connections and their saved passwords will be deleted. This can't be undone.`

export const DeleteProjectDialogNoDeps = Html.component({
  name: "DeleteProjectDialog",
  props: DeleteProjectProps,
  model: Schema.Struct({ error: Schema.NullOr(Problem) }),
  message: DeleteProjectMessage,
  events: DeleteProjectEvents
}).make({
  init: () => ({ error: null }),
  update: {
    ClickedConfirmDelete: ($) =>
      $.props.project === null ? $.model : $.evolve({ error: null }).run(DeleteProject.make({ projectId: $.props.project.id })),
    SucceededDeleteProject: ($, { projectId }) => $.emit(DeleteProjectEvents.Deleted({ projectId })),
    FailedDeleteProject: ($, { problem }) => $.evolve({ error: problem }),
    RequestedCloseDialog: ($) => $.emit(DeleteProjectEvents.RequestedClose())
  },
  view: (h, model) => {
    const deleting = h.isRunning(DeleteProject)
    return AlertDialog(h, {
      props: { open: h.props.open },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => DeleteProjectMessage.RequestedCloseDialog(),
        Settled: () => undefined
      },
      view: (alertDialog) =>
        h.div.class("contents").children(alertDialog.portal(h.div.class(dialogPortalClass))?.children(
          alertDialog.backdrop(h.div.class("motion-fade fixed inset-0 bg-scrim")),
          alertDialog.viewport(h.div.class("fixed inset-0 grid place-items-center p-6")).children(
            alertDialog.popup(h.div.class("motion-dialog w-full max-w-sm rounded-xl border border-border bg-bg-elevated-solid p-5 shadow-pop")).children(
              alertDialog.title(h.h2.class("text-base font-semibold")).children(`Delete “${h.props.project?.name ?? ""}”?`),
              alertDialog.description(h.p.class("mt-2 text-sm text-fg-muted")).children(
                h.props.queryCount ? `This deletes ${h.props.queryCount} saved ${h.props.queryCount === 1 ? "query" : "queries"} and the project’s favorites and table views. ` : "",
                deleteConsequence(h.props.connectionCount)
              ),
              model.error !== null &&
                h.div.attr("role", "alert").class("mt-3 rounded-md bg-danger-soft px-2 py-1.5 text-xs text-danger").children(
                  h.p.children(model.error.message),
                  model.error.hint !== null && h.p.class("text-fg-muted").children(model.error.hint)
                ),
              h.div.class("mt-5 flex justify-end gap-2").children(
                alertDialog.close(Button(h, {})).children("Cancel"),
                Button(h, { variant: "danger" }).attr("disabled", deleting ? "" : undefined)
                  .on("click", DeleteProjectMessage.ClickedConfirmDelete())
                  .children(deleting ? h.span.class("delayed-reveal inline-flex").children(Spinner(h, 12)) : null, "Delete project")
              )
            )
          )
        ))
    })
  }
})

export const DeleteProjectDialog = DeleteProjectDialogNoDeps.pipe(Component.provide(DeleteProject.layer))
