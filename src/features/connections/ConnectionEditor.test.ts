import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator, Story } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Redacted } from "effect"
import { defaultProfile } from "../../domain/Connection.ts"
import { DEFAULT_PROJECT_ID } from "../../domain/Project.ts"
import { DEMO_PROJECT_ID, demoProjects } from "../../services/demoData.ts"
import { Backend } from "../../services/Backend.ts"
import { makeMemoryBackend } from "../../services/BackendMemory.ts"
import {
  ConnectionEditorEvents,
  ConnectionEditorMessage,
  ConnectionEditorNoDeps,
  SaveConnection,
  TestConnection,
  validate
} from "./ConnectionEditor.ts"

const saved = {
  ...defaultProfile("c1", DEFAULT_PROJECT_ID),
  name: "Prod",
  host: "db.example.com",
  hasPassword: true,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z"
}

describe("ConnectionEditor story", () => {
  it.effect("makes CLI access an explicit choice", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ConnectionEditorNoDeps, { open: true, initialProfile: saved, initialProjectId: DEFAULT_PROJECT_ID })
      s.loaded("projects", demoProjects)
      assert.strictEqual(s.model.cliAccess, "disabled")
      s.send(ConnectionEditorMessage.PickedCliAccess({ access: "catalog" }))
        .send(ConnectionEditorMessage.Submitted()).expectExact(SaveConnection)
      assert.deepInclude(s.pending[0]!.command.args, { cliAccess: "catalog" })
      const profile = { ...saved, cliAccess: "catalog" as const }
      s.resolve(SaveConnection, ConnectionEditorMessage.SucceededSaveConnection({ profile }))
        .emitted(ConnectionEditorEvents.Saved({ profile }))
    }))

  it.effect("keeps production confirmations independent", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ConnectionEditorNoDeps, { open: true, initialProfile: saved, initialProjectId: DEFAULT_PROJECT_ID })
      s.loaded("projects", demoProjects)
        .send(ConnectionEditorMessage.EnvironmentChanged({ field: "environment", value: "Production" }))
        .send(ConnectionEditorMessage.GuardChanged({ field: "confirmSql", checked: false }))
        .send(ConnectionEditorMessage.Submitted()).expectExact(SaveConnection)
      assert.deepInclude((s.pending[0]!.command.args as { profile: object }).profile, { environment: { label: "Production", confirmSql: false, confirmEdits: true } })
      s.resolve(SaveConnection, ConnectionEditorMessage.FailedSaveConnection({ kind: "internal", message: "x", detail: null, hint: null }))
    }))

  it.effect("fills the form from a pasted URL, password included", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ConnectionEditorNoDeps, { open: true, initialProfile: null, initialProjectId: DEFAULT_PROJECT_ID })
      s.loaded("projects", demoProjects)
      s.send(ConnectionEditorMessage.UpdatedUrl({ value: "postgres://app:pa55@db.internal:6543/shop?sslmode=require" }))
      assert.deepStrictEqual(
        { host: s.model.form.host, port: s.model.form.port, database: s.model.form.database, user: s.model.form.user, ssl: s.model.form.sslMode },
        { host: "db.internal", port: "6543", database: "shop", user: "app", ssl: "require" }
      )
      assert.strictEqual(Redacted.value(s.model.password), "pa55")
      assert.isNull(s.model.urlError)
    }))

  it.effect("doesn't save an invalid form, and saves a valid one with the password redacted", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ConnectionEditorNoDeps, { open: true, initialProfile: null, initialProjectId: DEFAULT_PROJECT_ID })
      s.loaded("projects", demoProjects)
      s.send(ConnectionEditorMessage.UpdatedField({ field: "host", value: "" }))
        .send(ConnectionEditorMessage.Submitted())
      assert.isTrue(s.model.submitted)
      assert.lengthOf(s.pending, 0)
      s.send(ConnectionEditorMessage.UpdatedField({ field: "host", value: "localhost" }))
        .send(ConnectionEditorMessage.UpdatedPassword({ value: Redacted.make("secret") }))
        .send(ConnectionEditorMessage.Submitted())
        .expectExact(SaveConnection)
      const args = s.pending[0]!.command.args as { password: { _tag: string; value?: Redacted.Redacted<string> } }
      assert.strictEqual(args.password._tag, "Set")
      // Redacted values print as <redacted>, so the message log never shows them.
      assert.notInclude(String(args.password.value), "secret")
      s.resolve(SaveConnection, ConnectionEditorMessage.SucceededSaveConnection({ profile: saved }))
        .emitted(ConnectionEditorEvents.Saved({ profile: saved }))
    }))

  it.effect("a new connection starts in the given project; picking another moves it there", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ConnectionEditorNoDeps, { open: true, initialProfile: null, initialProjectId: DEMO_PROJECT_ID })
      s.loaded("projects", demoProjects)
      s.send(ConnectionEditorMessage.Submitted()).expectExact(SaveConnection)
      assert.strictEqual((s.pending[0]!.command.args as { profile: { projectId: string } }).profile.projectId, DEMO_PROJECT_ID)
      s.resolve(SaveConnection, ConnectionEditorMessage.FailedSaveConnection({ kind: "internal", message: "x", detail: null, hint: null }))
      s.send(ConnectionEditorMessage.PickedProject({ projectId: DEFAULT_PROJECT_ID }))
        .send(ConnectionEditorMessage.Submitted())
        .expectExact(SaveConnection)
      assert.strictEqual((s.pending[0]!.command.args as { profile: { projectId: string } }).profile.projectId, DEFAULT_PROJECT_ID)
      s.resolve(SaveConnection, ConnectionEditorMessage.FailedSaveConnection({ kind: "internal", message: "x", detail: null, hint: null }))
    }))

  it.effect("editing keeps the connection's own project, and offers every project", () =>
    Effect.gen(function*() {
      const props = { open: true, initialProfile: { ...saved, projectId: DEMO_PROJECT_ID }, initialProjectId: DEFAULT_PROJECT_ID }
      const story = yield* Story.make(ConnectionEditorNoDeps, props)
      story.loaded("projects", demoProjects)
      assert.strictEqual(story.model.form.projectId, DEMO_PROJECT_ID)
      const s = yield* HtmlScene.make(ConnectionEditorNoDeps, props)
      s.loaded("projects", demoProjects)
        .expect(HtmlLocator.label("Project")).toExist()
        .expect(HtmlLocator.role("option", { name: "Acme Analytics" })).toExist()
        .expect(HtmlLocator.role("option", { name: "Default project" })).toExist()
    }))

  it.effect("keeps the saved password unless the user types or removes one", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ConnectionEditorNoDeps, { open: true, initialProfile: saved, initialProjectId: DEFAULT_PROJECT_ID })
      s.loaded("projects", demoProjects)
      s.send(ConnectionEditorMessage.ClickedTest()).expectExact(TestConnection)
      const keep = s.pending[0]!.command.args as { password: { _tag: string } }
      assert.strictEqual(keep.password._tag, "Keep")
      s.resolve(TestConnection, ConnectionEditorMessage.SucceededTestConnection({ result: { serverVersion: "16.4", latencyMs: 3, tls: true } }))
      assert.strictEqual(s.model.test?._tag, "Passed")
      s.send(ConnectionEditorMessage.ClickedClearPassword()).send(ConnectionEditorMessage.ClickedTest())
      const clear = s.pending[0]!.command.args as { password: { _tag: string } }
      assert.strictEqual(clear.password._tag, "Clear")
      s.resolve(TestConnection, ConnectionEditorMessage.FailedTestConnection({ kind: "auth", message: "password authentication failed", detail: null, hint: null }))
      assert.strictEqual(s.model.test?._tag, "Failed")
    }))

  it("validates ports, timeouts and verify-ca's certificate", () => {
    const form = {
      projectId: DEFAULT_PROJECT_ID,
      name: "",
      environment: "", customLabel: "", confirmSql: true, confirmEdits: true,
      color: "blue" as const,
      host: "h",
      port: "70000",
      database: "d",
      user: "u",
      sslMode: "verify-ca" as const,
      caCertPath: "",
      connectTimeout: "0",
      readOnly: false
    }
    assert.deepStrictEqual(Object.keys(validate(form)).sort(), ["caCertPath", "connectTimeout", "port"])
  })
})

describe("ConnectionEditor scene", () => {
  it.effect("shows field errors after a submit and the test result", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ConnectionEditorNoDeps, { open: true, initialProfile: null, initialProjectId: DEFAULT_PROJECT_ID })
      s.loaded("projects", demoProjects)
      s.type(HtmlLocator.label("Host"), "")
        .click(HtmlLocator.role("button", { name: "Add connection" }))
        .expect(Locator.text("Enter a host name or address.")).toExist()
        .type(HtmlLocator.label("Host"), "localhost")
        .click(HtmlLocator.role("button", { name: "Test connection" }))
        .expectExact(TestConnection)
        .resolve(TestConnection, ConnectionEditorMessage.SucceededTestConnection({ result: { serverVersion: "16.4", latencyMs: 2, tls: false } }))
        .expect(Locator.text("Connected")).toExist()
        .expect(Locator.text("Not encrypted")).toExist()
    }))
})

describe("connection commands", () => {
  const profile = { ...defaultProfile("c9", DEFAULT_PROJECT_ID), name: "Scratch" }

  it.effect("SaveConnection stores the password in the keychain double, not in the profile", () =>
    Effect.gen(function*() {
      const { service, state } = makeMemoryBackend({ profiles: [] })
      const message = yield* SaveConnection.make({ profile, password: { _tag: "Set", value: Redacted.make("hunter2") } }).effect.pipe(
        Effect.provide(SaveConnection.layer.pipe(Layer.provide(Layer.succeed(Backend, Backend.of(service)))))
      )
      assert.strictEqual(message._tag, "SucceededSaveConnection")
      assert.strictEqual(state.secrets.get("c9"), "hunter2")
      assert.notInclude(JSON.stringify(Array.from(state.profiles.values())), "hunter2")
    }))

  it.effect("TestConnection reports a wrong password as an auth error", () =>
    Effect.gen(function*() {
      const { service } = makeMemoryBackend({ profiles: [] })
      const message = yield* TestConnection.make({ profile, password: { _tag: "Set", value: Redacted.make("wrong") } }).effect.pipe(
        Effect.provide(TestConnection.layer.pipe(Layer.provide(Layer.succeed(Backend, Backend.of(service)))))
      )
      assert.strictEqual(message._tag, "FailedTestConnection")
      assert.strictEqual(message._tag === "FailedTestConnection" ? message.kind : null, "auth")
    }))
})
