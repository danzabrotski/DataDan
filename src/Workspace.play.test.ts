import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, it } from "@effect/vitest"
import { Effect, Layer, type Scope } from "effect"
import { TestClock } from "effect/testing"
import { App } from "./App.ts"
import { decodeWorkspace } from "./domain/Workspace.ts"
import { layoutKey } from "./domain/Layout.ts"
import { dataTab } from "./shell/workspace.ts"
import { demoProfiles } from "./services/demoData.ts"
import { Backend } from "./services/Backend.ts"
import { makeMemoryBackend } from "./services/BackendMemory.ts"
import { Clipboard, FileDialogs } from "./services/Platform.ts"

const button = (name: string) => HtmlLocator.role("button", { name })
const tab = dataTab({
  connectionId: "demo-local", database: "sample", schema: "public", name: "users", kind: "table", signature: null
}, "")

it.effect("upgrades a 0.2 workspace and saves a named view across remounts", (): Effect.Effect<void, unknown, Scope.Scope> => {
  const memory = makeMemoryBackend()
  memory.state.workspace = {
    version: 2, activeProjectId: "default", sidebarVisible: true, sidebarWidth: 272, theme: "system",
    projects: { default: { tabs: [tab], activeTabId: tab.id, expanded: [] } }
  }
  const layouts = () => decodeWorkspace(memory.state.workspace)?.layouts?.[tab.connectionId]?.[layoutKey(tab)]
  return Effect.gen(function*() {
    yield* Effect.scoped(Effect.gen(function*() {
      const play = yield* HtmlPlay.make(App, {})
      yield* TestClock.adjust("1 second")
      yield* play.type(HtmlLocator.label("WHERE condition"), "id = '7'")
      yield* play.keydown(HtmlLocator.label("WHERE condition"), "Enter")
      yield* play.click(button("Table views"))
      yield* play.type(HtmlLocator.label("View name"), "Seven")
      yield* play.click(button("Save current"))
      yield* play.click(button("Reset layout"))
      yield* TestClock.adjust("1 second")
      assert.strictEqual(layouts()?.current.where, "")
      assert.strictEqual(layouts()?.views[0]?.layout.where, "id = '7'")
    }))
    const play = yield* HtmlPlay.make(App, {})
    yield* TestClock.adjust("1 second")
    yield* play.click(button("Table views"))
    yield* play.click(button("Rename Seven"))
    yield* play.type(HtmlLocator.label("View name"), "One row")
    yield* play.click(button("Rename"))
    yield* play.click(button("One row"))
    yield* TestClock.adjust("1 second")
    yield* play.expect(Locator.text("1 row matching")).toExist()
    assert.strictEqual(layouts()?.current.where, "id = '7'")
    yield* play.click(button("Table views"))
    yield* play.click(button("Delete One row"))
    yield* TestClock.adjust("1 second")
    assert.deepStrictEqual(layouts()?.views, [])
  }).pipe(Effect.provide(Layer.mergeAll(
    Layer.succeed(Backend, Backend.of(memory.service)), Clipboard.layerMemory([]), FileDialogs.layerFixed(null)
  ).pipe(Layer.provideMerge(TestHost.layer()))))
})

it.effect("saves, favorites and reopens a console draft without executing it", (): Effect.Effect<void, unknown, Scope.Scope> => {
  const memory = makeMemoryBackend({
    profiles: demoProfiles.map(p => p.id === tab.connectionId
      ? { ...p, environment: { label: "Staging", confirmSql: false, confirmEdits: false } } : p),
    secrets: [[tab.connectionId, "test-secret"]]
  })
  const draft = { _tag: "Console", id: "console:1", title: "Console 1", connectionId: "demo-local", database: "sample", sql: "select 42" }
  memory.state.workspace = {
    version: 2, activeProjectId: "default", sidebarVisible: true, sidebarWidth: 272, theme: "system",
    projects: { default: { tabs: [draft, tab], activeTabId: draft.id, expanded: [] } }
  }
  return Effect.gen(function*() {
    const play = yield* HtmlPlay.make(App, {})
    yield* TestClock.adjust("1 second")
    yield* play.click(button("Save query…"))
    yield* play.type(HtmlLocator.label("Name"), "Report")
    yield* play.click(button("Save"))
    yield* play.expect(button("Saved Queries")).toBeAbsent()
    yield* play.click(button("Show queries"))
    yield* play.click(button("Favorite Report"))
    yield* play.click(button("Saved Queries"))
    yield* play.click(button("Report"))
    yield* play.type(HtmlLocator.label("Database"), "different")
    yield* play.click(button("Open in console"))
    yield* TestClock.adjust("1 second")
    const state = decodeWorkspace(memory.state.workspace)
    assert.isTrue(state?.libraries?.default?.queries[0]?.favorite)
    assert.isTrue(state?.queriesVisible)
    assert.include(state?.projects.default?.tabs[1], { sql: "select 42", database: "different" })
    assert.isEmpty(memory.state.history)
    assert.strictEqual(memory.state.secrets.get(tab.connectionId), "test-secret")
    yield* play.click(HtmlLocator.role("tab", { name: /users/ }))
    yield* play.type(HtmlLocator.label("WHERE condition"), "id = '7'")
    yield* play.keydown(HtmlLocator.label("WHERE condition"), "Enter")
    yield* play.click(button("Project: Default project. Switch project"))
    yield* play.click(HtmlLocator.role("menuitemradio", { name: /Acme Analytics/ }))
    yield* play.expect(button("Favorite Report")).toBeAbsent()
    yield* play.expect(button("Unfavorite Report")).toBeAbsent()
    yield* play.click(button("Project: Acme Analytics. Switch project"))
    yield* play.click(HtmlLocator.role("menuitemradio", { name: /Default project/ }))
    yield* TestClock.adjust("1 second")
    yield* play.expect(Locator.text("1 row matching")).toExist()
    assert.strictEqual(decodeWorkspace(memory.state.workspace)?.layouts?.[tab.connectionId]?.[layoutKey(tab)]?.current.where, "id = '7'")
  }).pipe(Effect.provide(Layer.mergeAll(
    Layer.succeed(Backend, Backend.of(memory.service)), Clipboard.layerMemory([]), FileDialogs.layerFixed(null)
  ).pipe(Layer.provideMerge(TestHost.layer()))))
})

it.effect("restores Queries independently of Explorer and switches between existing consoles", (): Effect.Effect<void, unknown, Scope.Scope> => {
  const memory = makeMemoryBackend()
  const draft = { _tag: "Console", id: "console:1", title: "Report", connectionId: "demo-local", database: "sample", sql: "select 42" }
  memory.state.workspace = {
    version: 2, activeProjectId: "default", sidebarVisible: false, sidebarWidth: 272, theme: "system",
    projects: { default: { tabs: [draft, tab], activeTabId: tab.id, expanded: [] } }
  }
  return Effect.gen(function*() {
    yield* Effect.scoped(Effect.gen(function*() {
      const play = yield* HtmlPlay.make(App, {})
      yield* TestClock.adjust("1 second")
      yield* play.click(button("Show queries"))
      yield* play.click(button("Hide queries"))
      yield* play.expect(button("Saved Queries")).toBeAbsent()
      yield* play.click(button("Show queries"))
      yield* TestClock.adjust("1 second")
    }))
    const play = yield* HtmlPlay.make(App, {})
    yield* TestClock.adjust("1 second")
    yield* play.expect(button("Show sidebar")).toExist()
    yield* play.click(button("Local dev"))
    yield* play.expect(button("Switch to Report · sample")).toBeAbsent()
    yield* play.click(button("Local dev"))
    yield* play.click(button("Switch to Report · sample"))
    yield* play.click(button("Collapse queries"))
    yield* play.expect(button("Saved Queries")).toBeAbsent()
    yield* TestClock.adjust("1 second")
    const state = decodeWorkspace(memory.state.workspace)
    assert.isFalse(state?.queriesVisible)
    assert.isFalse(state?.sidebarVisible)
    assert.strictEqual(state?.projects.default?.activeTabId, draft.id)
    assert.strictEqual(state?.projects.default?.tabs.length, 2)
    assert.isEmpty(memory.state.history)
  }).pipe(Effect.provide(Layer.mergeAll(
    Layer.succeed(Backend, Backend.of(memory.service)), Clipboard.layerMemory([]), FileDialogs.layerFixed(null)
  ).pipe(Layer.provideMerge(TestHost.layer()))))
})
