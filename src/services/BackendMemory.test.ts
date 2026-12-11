import { assert, describe, it } from "@effect/vitest"
import { Effect, Redacted } from "effect"
import { defaultProfile } from "../domain/Connection.ts"
import { DEFAULT_PROJECT_ID } from "../domain/Project.ts"
import { makeBackend } from "./Backend.ts"
import { makeMemoryBackend } from "./BackendMemory.ts"
import { DEMO_PROJECT_ID } from "./demoData.ts"

const setPassword = { _tag: "Set", value: Redacted.make("pw") } as const

describe("memory backend: projects", () => {
  it.effect("seeds the Default project and a demo project with connections", () =>
    Effect.gen(function*() {
      const { service } = makeMemoryBackend()
      const projects = yield* service.listProjects
      assert.deepStrictEqual(projects.map((p) => p.id), [DEFAULT_PROJECT_ID, DEMO_PROJECT_ID])
      const connections = yield* service.listConnections
      assert.isAtLeast(connections.filter((c) => c.projectId === DEMO_PROJECT_ID).length, 2)
      assert.isAtLeast(connections.filter((c) => c.projectId === DEFAULT_PROJECT_ID).length, 1)
    }))

  it.effect("creates and renames, keeping createdAt and the icon", () =>
    Effect.gen(function*() {
      const { service } = makeMemoryBackend()
      const created = yield* service.saveProject({ id: "p1", name: "  Shop  " })
      assert.strictEqual(created.name, "Shop")
      const withIcon = yield* service.setProjectIconFromFile("p1", "/Users/me/logo.png")
      assert.deepStrictEqual(withIcon.icon?.source, { _tag: "File", fileName: "logo.png" })
      assert.match(withIcon.icon?.dataUrl ?? "", /^data:image\/svg\+xml,/)
      const renamed = yield* service.saveProject({ id: "p1", name: "Store" })
      assert.strictEqual(renamed.name, "Store")
      assert.strictEqual(renamed.createdAt, created.createdAt)
      assert.deepStrictEqual(renamed.icon, withIcon.icon)
      assert.strictEqual((yield* service.listProjects).length, 3)
    }))

  it.effect("refuses empty, too long and duplicate names (ignoring case)", () =>
    Effect.gen(function*() {
      const { service } = makeMemoryBackend()
      for (const name of ["", "   ", "x".repeat(65), "default PROJECT", "acme analytics"]) {
        const error = yield* Effect.flip(service.saveProject({ id: "p2", name }))
        assert.strictEqual(error.kind, "invalidInput", name)
      }
      const duplicate = yield* Effect.flip(service.saveProject({ id: "p2", name: "ACME ANALYTICS" }))
      assert.match(duplicate.message, /already exists/)
      assert.strictEqual(duplicate.hint, "Choose another name.")
      // A project may change the case of its own name.
      assert.strictEqual((yield* service.saveProject({ id: DEMO_PROJECT_ID, name: "ACME ANALYTICS" })).name, "ACME ANALYTICS")
    }))

  it.effect("deleting a project deletes its connections, passwords and sessions", () =>
    Effect.gen(function*() {
      const { service, state } = makeMemoryBackend()
      yield* service.saveConnection({ ...defaultProfile("c1", DEMO_PROJECT_ID), name: "x" }, setPassword)
      yield* service.openSession("c1", null)
      yield* service.deleteProject(DEMO_PROJECT_ID)
      assert.deepStrictEqual((yield* service.listProjects).map((p) => p.id), [DEFAULT_PROJECT_ID])
      const left = yield* service.listConnections
      assert.isTrue(left.every((c) => c.projectId === DEFAULT_PROJECT_ID))
      assert.isFalse(state.secrets.has("c1"))
      assert.isFalse(state.secrets.has("demo-analytics"))
      assert.strictEqual(Array.from(state.sessions.values()).filter((s) => s.connectionId === "c1").length, 0)
      // Gone already: not an error.
      yield* service.deleteProject(DEMO_PROJECT_ID)
    }))

  it.effect("the last project can't be deleted", () =>
    Effect.gen(function*() {
      const { service, state } = makeMemoryBackend()
      yield* service.deleteProject(DEMO_PROJECT_ID)
      const error = yield* Effect.flip(service.deleteProject(DEFAULT_PROJECT_ID))
      assert.strictEqual(error.kind, "invalidInput")
      assert.isNotNull(error.hint)
      assert.isTrue(state.projects.has(DEFAULT_PROJECT_ID))
      assert.isTrue(state.profiles.has("demo-local"))
    }))

  it.effect("connections must name an existing project; duplicates keep theirs", () =>
    Effect.gen(function*() {
      const { service } = makeMemoryBackend()
      const error = yield* Effect.flip(service.saveConnection({ ...defaultProfile("c1", "nope"), name: "x" }, setPassword))
      assert.strictEqual(error.kind, "invalidInput")
      const copy = yield* service.duplicateConnection("demo-analytics", "copy", "Copy")
      assert.strictEqual(copy.projectId, DEMO_PROJECT_ID)
    }))

  it.effect("icon URLs: `not-an-image` fails with a hint, and clearing removes the icon", () =>
    Effect.gen(function*() {
      const { service } = makeMemoryBackend()
      const set = yield* service.setProjectIconFromUrl(DEFAULT_PROJECT_ID, "https://example.com/logo.png")
      assert.deepStrictEqual(set.icon?.source, { _tag: "Url", url: "https://example.com/logo.png" })
      const error = yield* Effect.flip(service.setProjectIconFromUrl(DEFAULT_PROJECT_ID, "https://example.com/not-an-image"))
      assert.strictEqual(error.kind, "invalidInput")
      assert.match(error.hint ?? "", /address of the image/)
      assert.deepStrictEqual((yield* service.listProjects)[0]?.icon, set.icon, "a failed set keeps the icon")
      assert.isNull((yield* service.clearProjectIcon(DEFAULT_PROJECT_ID)).icon)
      assert.strictEqual((yield* Effect.flip(service.clearProjectIcon("nope"))).kind, "invalidInput")
    }))
})

describe("Backend: project commands over IPC", () => {
  it.effect("sends each command's request and decodes the Project", () =>
    Effect.gen(function*() {
      const project = { id: "p1", name: "Shop", icon: null, createdAt: "t", updatedAt: "t" }
      const calls: Array<[string, unknown]> = []
      const backend = makeBackend((command, args) => {
        calls.push([command, args])
        return Promise.resolve(command === "projects_list" ? [project] : command === "projects_delete" ? null : project)
      })
      yield* backend.listProjects
      yield* backend.saveProject({ id: "p1", name: "Shop" })
      yield* backend.deleteProject("p1")
      yield* backend.setProjectIconFromFile("p1", "/a.png")
      yield* backend.setProjectIconFromUrl("p1", "https://x/a.png")
      yield* backend.clearProjectIcon("p1")
      assert.deepStrictEqual(calls, [
        ["projects_list", undefined],
        ["projects_save", { request: { project: { id: "p1", name: "Shop" } } }],
        ["projects_delete", { request: { id: "p1" } }],
        ["project_icon_set_file", { request: { projectId: "p1", path: "/a.png" } }],
        ["project_icon_set_url", { request: { projectId: "p1", url: "https://x/a.png" } }],
        ["project_icon_clear", { request: { projectId: "p1" } }]
      ])
    }))
})
