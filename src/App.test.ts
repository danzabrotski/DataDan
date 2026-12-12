import { defaults } from "./domain/Layout.ts"
import { Component } from "effect/ui"
import { HtmlScene } from "effect/ui/html/testing"
import { Locator, Story } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { AppMessage, AppNoDeps, CloseConsoleConnection, LoadWorkspace, SaveWorkspace } from "./App.ts"
import { DEFAULT_PROJECT_ID } from "./domain/Project.ts"
import type { WorkspaceState } from "./domain/Workspace.ts"
import { DEMO_PROJECT_ID, demoProfiles, demoProjects } from "./services/demoData.ts"

const target = { connectionId: "demo-local", database: "sample", schema: "public", name: "users", kind: "table" as const, signature: null }

const consoleTab = (n: number, sql: string, connectionId = "demo-local") => ({
  _tag: "Console" as const,
  id: `console:${n}`,
  connectionId,
  database: "sample",
  title: `Console ${n}`,
  sql
})

/** Two projects with a console each: Default (active) and the demo project. */
const twoProjects: WorkspaceState = {
  version: 2,
  activeProjectId: DEFAULT_PROJECT_ID,
  sidebarWidth: 272,
  sidebarVisible: true,
  theme: "system",
  projects: {
    [DEFAULT_PROJECT_ID]: { tabs: [consoleTab(1, "select 1"), consoleTab(2, "select 2")], activeTabId: "console:1", expanded: ["[\"c\",\"demo-local\"]"] },
    [DEMO_PROJECT_ID]: { tabs: [consoleTab(3, "select 3", "demo-analytics")], activeTabId: "console:3", expanded: [] }
  }
}

const start = () =>
  Effect.map(Story.make(AppNoDeps, {}), (s) =>
    s.keepPending("connections").loaded("projects", demoProjects).subscription("loadWorkspace", AppMessage.NeededWorkspace()).resolve(LoadWorkspace, AppMessage.CompletedLoadWorkspace({ state: null, projectIds: [] })).loaded("connections", demoProfiles))

describe("App story", () => {
  it.effect("loads the workspace while it isn't loaded, so a hot reload that interrupts the load starts it again", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(AppNoDeps, {})
      // Nothing runs from init; the subscription asks for the workspace instead.
      assert.include(s.subscriptions, "loadWorkspace")
      s.keepPending("connections").loaded("projects", demoProjects).subscription("loadWorkspace", AppMessage.NeededWorkspace()).expectExact(LoadWorkspace)
      s.resolve(LoadWorkspace, AppMessage.CompletedLoadWorkspace({ state: null, projectIds: [] })).loaded("connections", demoProfiles)
      assert.isTrue(s.model.loaded)
      assert.notInclude(s.subscriptions, "loadWorkspace")
    }))

  it.effect("opens objects as tabs, saves the workspace, and focuses a tab already open", () =>
    Effect.gen(function*() {
      const s = yield* start()
      s.send(AppMessage.RequestedOpenObjectExplorer({ target, view: "data", where: "" }))
        .keepPending("activeSession")
        .expectExact(SaveWorkspace)
      assert.deepStrictEqual(s.model.tabs.map((t) => t.id), ["data:demo-local:sample:public.users"])
      s.send(AppMessage.RequestedOpenObjectExplorer({ target, view: "structure", where: "" }))
        .send(AppMessage.RequestedOpenObjectExplorer({ target, view: "data", where: "" }))
      assert.strictEqual(s.model.tabs.length, 2)
      assert.strictEqual(s.model.activeTabId, "data:demo-local:sample:public.users")
      // Saving waits for the workspace to hold still (`switch`), so only the last save is left.
      s.resolve(SaveWorkspace, AppMessage.SavedWorkspace())
    }))

  it.effect("opens the palette with ⌘K and a console with ⌘T, and closing a console releases its connection", () =>
    Effect.gen(function*() {
      const s = yield* start()
      s.send(AppMessage.PressedShortcut({ shortcut: "palette" }))
      assert.isTrue(s.model.paletteOpen)
      s.send(AppMessage.RequestedClosePalette())
        .send(AppMessage.PressedShortcut({ shortcut: "newConsole" }))
        .keepPending("activeSession")
      assert.deepStrictEqual(s.model.tabs.map((t) => t._tag), ["Console"])
      s.send(AppMessage.PressedShortcut({ shortcut: "closeTab" }))
      assert.lengthOf(s.model.tabs, 0)
      s.expectExact(SaveWorkspace, CloseConsoleConnection)
        .resolve(CloseConsoleConnection, Component.noop)
        .resolve(SaveWorkspace, AppMessage.SavedWorkspace())
    }))

  it.effect("restores a saved workspace and clamps the sidebar width", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(AppNoDeps, {})
      s.keepPending("connections").loaded("projects", demoProjects).subscription("loadWorkspace", AppMessage.NeededWorkspace()).resolve(LoadWorkspace, AppMessage.CompletedLoadWorkspace({
        state: {
          version: 2,
          activeProjectId: DEFAULT_PROJECT_ID,
          sidebarWidth: 9999,
          sidebarVisible: false,
          theme: "dark",
          projects: { [DEFAULT_PROJECT_ID]: { tabs: [consoleTab(3, "select 1")], activeTabId: "console:3", expanded: [] } }
        },
        projectIds: [DEFAULT_PROJECT_ID]
      }))
        .loaded("connections", demoProfiles)
        .keepPending("activeSession")
      assert.strictEqual(s.model.sidebarWidth, 520)
      assert.strictEqual(s.model.theme, "dark")
      assert.isTrue(s.model.loaded)
    }))

  it.effect("tracks a running console query for the status bar and cancels it", () =>
    Effect.gen(function*() {
      const s = yield* start()
      s.send(AppMessage.StartedQueryConsole({ tabId: "console:1", queryId: "q1", label: "select pg_sleep(9)" }))
        .send(AppMessage.Ticked({ tabId: "console:1", elapsedMs: 1200 }))
      assert.strictEqual(s.model.running["console:1"]?.elapsedMs, 1200)
      assert.isTrue(s.subscriptions.some((key) => key.startsWith("timer") && key.includes("q1")))
      s.send(AppMessage.FinishedQueryConsole({ tabId: "console:1" }))
      assert.deepStrictEqual(s.model.running, {})
    }))
})

describe("App story: projects", () => {
  const load = (state: WorkspaceState | null, projectIds: ReadonlyArray<string>) =>
    Effect.map(Story.make(AppNoDeps, {}), (s) =>
      s.keepPending("connections").loaded("projects", demoProjects).subscription("loadWorkspace", AppMessage.NeededWorkspace())
        .resolve(LoadWorkspace, AppMessage.CompletedLoadWorkspace({ state, projectIds }))
        .loaded("connections", demoProfiles)
        .keepPending("activeSession"))

  it.effect("switching away and back keeps console drafts and the active tab, and saves every project", () =>
    Effect.gen(function*() {
      const s = yield* load(twoProjects, [DEFAULT_PROJECT_ID, DEMO_PROJECT_ID])
      s.send(AppMessage.ClickedTab({ id: "console:2" }))
        .send(AppMessage.UpdatedDraftConsole({ tabId: "console:2", sql: "select 'draft'" }))
        .send(AppMessage.StartedQueryConsole({ tabId: "console:2", queryId: "q1", label: "select" }))
        .send(AppMessage.PickedProject({ projectId: DEMO_PROJECT_ID }))
        .keepPending("activeSession")
      assert.strictEqual(s.model.activeProjectId, DEMO_PROJECT_ID)
      assert.deepStrictEqual(s.model.tabs.map((t) => t.id), ["console:3"])
      assert.strictEqual(s.model.activeTabId, "console:3")
      assert.deepStrictEqual(s.model.expanded, [])
      // The other project's consoles unmount, which cancels their queries: no timer is left.
      assert.deepStrictEqual(s.model.running, {})

      s.send(AppMessage.PickedProject({ projectId: DEFAULT_PROJECT_ID }))
        .loaded("activeSession", { sessionId: "s", connectionId: "demo-local", database: "sample", serverVersion: "16", user: "u", readOnly: false })
      assert.strictEqual(s.model.activeTabId, "console:2")
      const draft = s.model.tabs.find((t) => t.id === "console:2")
      assert.strictEqual(draft?._tag === "Console" ? draft.sql : null, "select 'draft'")
      assert.deepStrictEqual(s.model.expanded, ["[\"c\",\"demo-local\"]"])
      assert.deepStrictEqual(Object.keys(s.model.projectWorkspaces), [DEMO_PROJECT_ID])

      // A new console is numbered across projects.
      s.send(AppMessage.PressedShortcut({ shortcut: "newConsole" }))
      assert.strictEqual(s.model.activeTabId, "console:4")
      s.resolve(SaveWorkspace, AppMessage.SavedWorkspace())
    }))

  it.effect("a deleted active project falls back to the first project", () =>
    Effect.gen(function*() {
      const s = yield* load({ ...twoProjects, activeProjectId: DEMO_PROJECT_ID }, [DEFAULT_PROJECT_ID])
      assert.strictEqual(s.model.activeProjectId, DEFAULT_PROJECT_ID)
      assert.deepStrictEqual(s.model.tabs.map((t) => t.id), ["console:1", "console:2"])
      assert.deepStrictEqual(s.model.projectWorkspaces, {})
    }))

  it.effect("a connection saved into another project takes its tabs along", () =>
    Effect.gen(function*() {
      const s = yield* load(twoProjects, [DEFAULT_PROJECT_ID, DEMO_PROJECT_ID])
      const local = demoProfiles.find((p) => p.id === "demo-local")!
      s.send(AppMessage.SavedConnectionEditor({ profile: { ...local, projectId: DEMO_PROJECT_ID } }))
      assert.deepStrictEqual(s.model.tabs, [])
      assert.deepStrictEqual(s.model.expanded, [])
      const demo = s.model.projectWorkspaces[DEMO_PROJECT_ID]
      assert.deepStrictEqual(demo?.tabs.map((t) => t.id), ["console:3", "console:1", "console:2"])
      assert.include(demo?.expanded ?? [], "[\"c\",\"demo-local\"]")
      // Saving without a move changes no tabs.
      s.send(AppMessage.SavedConnectionEditor({ profile: demoProfiles.find((p) => p.id === "demo-analytics")! }))
      s.resolve(SaveWorkspace, AppMessage.SavedWorkspace())
    }))

  it.effect("the palette switches project", () =>
    Effect.gen(function*() {
      const s = yield* load(twoProjects, [DEFAULT_PROJECT_ID, DEMO_PROJECT_ID])
      s.send(AppMessage.ClickedOpenPalette())
        .send(AppMessage.PickedPaletteAction({ action: { _tag: "SwitchProject", projectId: DEMO_PROJECT_ID } }))
        .keepPending("activeSession")
      assert.isFalse(s.model.paletteOpen)
      assert.strictEqual(s.model.activeProjectId, DEMO_PROJECT_ID)
      assert.deepStrictEqual(s.model.tabs.map((t) => t.id), ["console:3"])
      s.resolve(SaveWorkspace, AppMessage.SavedWorkspace())
    }))

  it.effect("a new project becomes active; deleting the active project falls back to the first remaining one", () =>
    Effect.gen(function*() {
      const s = yield* load(twoProjects, [DEFAULT_PROJECT_ID, DEMO_PROJECT_ID])
      s.send(AppMessage.RequestedNewProjectSwitcher())
      assert.isTrue(s.model.projectEditor.open)
      assert.isNull(s.model.projectEditor.projectId)
      s.send(AppMessage.SavedProjectEditor({ projectId: "p-new", created: true }))
      assert.isFalse(s.model.projectEditor.open)
      assert.strictEqual(s.model.activeProjectId, "p-new")
      assert.deepStrictEqual(s.model.tabs, [])

      s.send(AppMessage.PickedPaletteAction({ action: { _tag: "EditProject" } }))
      assert.strictEqual(s.model.projectEditor.projectId, "p-new")
      s.send(AppMessage.SavedProjectEditor({ projectId: "p-new", created: false }))
      assert.strictEqual(s.model.activeProjectId, "p-new")

      s.send(AppMessage.PickedProject({ projectId: DEMO_PROJECT_ID })).keepPending("activeSession")
        .send(AppMessage.ChangedLibrary({ tabId: "", saved: null, library: {
          serial: 1, folders: [], queries: [{ id: "1", name: "sample", sql: "select 1", folder: "" }]
        } }))
        .send(AppMessage.ToggledFavorite({ target: { ...target, connectionId: "demo-analytics" } }))
        .send(AppMessage.ChangedLayouts({ connectionId: "demo-analytics", key: "users", layouts: { current: defaults, views: [] } }))
        .send(AppMessage.RequestedDeleteProjectSwitcher())
      assert.deepStrictEqual(s.model.deletingProject.projectId, DEMO_PROJECT_ID)
      s.send(AppMessage.DeletedProjectDialog({ projectId: DEMO_PROJECT_ID }))
        .loaded("activeSession", { sessionId: "s", connectionId: "demo-local", database: "sample", serverVersion: "16", user: "u", readOnly: false })
      assert.isFalse(s.model.deletingProject.open)
      assert.strictEqual(s.model.activeProjectId, DEFAULT_PROJECT_ID)
      assert.deepStrictEqual(s.model.tabs.map((t) => t.id), ["console:1", "console:2"])
      assert.notProperty(s.model.projectWorkspaces, DEMO_PROJECT_ID)
      assert.notProperty(s.model.libraries, DEMO_PROJECT_ID)
      assert.notProperty(s.model.layouts, "demo-analytics")
      assert.isEmpty(s.model.favorites)
      s.resolve(SaveWorkspace, AppMessage.SavedWorkspace())
    }))

  it.effect("deleting a connection closes its tabs in whichever project holds them", () =>
    Effect.gen(function*() {
      const s = yield* load(twoProjects, [DEFAULT_PROJECT_ID, DEMO_PROJECT_ID])
      s.send(AppMessage.DeletedConnectionExplorer({ connectionId: "demo-analytics" }))
      assert.deepStrictEqual(s.model.projectWorkspaces[DEMO_PROJECT_ID]?.tabs, [])
      assert.strictEqual(s.model.tabs.length, 2)
      s.resolve(SaveWorkspace, AppMessage.SavedWorkspace())
    }))
})

describe("App scene", () => {
  it.effect("shows the welcome screen with the shortcut list", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(AppNoDeps, {})
      s.keepPending("connections").loaded("projects", demoProjects).subscription("loadWorkspace", AppMessage.NeededWorkspace()).resolve(LoadWorkspace, AppMessage.CompletedLoadWorkspace({ state: null, projectIds: [] }))
        .loaded("connections", demoProfiles)
        .expect(Locator.text("DataDan")).toExist()
        .expect(Locator.text("Search objects and actions")).toExist()
    }))
})

describe("Project query library", () => {
  it.effect("keeps saved SQL separate from drafts, survives removal and reopens on another target", () =>
    Effect.gen(function*() {
      const s = yield* start()
      const saved = { name: "Orders", sql: "select 1", id: "q", folder: "" }
      const library = { serial: 1, folders: [], queries: [saved] }
      s.send(AppMessage.ChangedLibrary({ library, saved, tabId: "" }))
        .send(AppMessage.OpenedQuery({ query: saved, connectionId: "demo-local", database: "sample" }))
        .keepPending("activeSession")
        .send(AppMessage.UpdatedDraftConsole({ tabId: "console:1", sql: "select 2" }))
        .send(AppMessage.DeletedConnectionExplorer({ connectionId: "demo-local" }))
      assert.lengthOf(s.model.tabs, 0)
      assert.deepStrictEqual(s.model.libraries[DEFAULT_PROJECT_ID], library)
      s.send(AppMessage.PickedProject({ projectId: DEMO_PROJECT_ID }))
      assert.isUndefined(s.model.libraries[DEMO_PROJECT_ID])
      s.send(AppMessage.PickedProject({ projectId: DEFAULT_PROJECT_ID }))
        .send(AppMessage.OpenedQuery({ query: saved, connectionId: "replacement", database: "test" }))
        .keepPending("activeSession")
      assert.include(s.model.tabs[0], { sql: "select 1", connectionId: "replacement", database: "test" })
      assert.isEmpty(s.model.running)
      s.resolve(SaveWorkspace, AppMessage.SavedWorkspace())
    }))
})

it.effect("distinguishes favorite targets and removes a deleted connection's entries", () =>
  Effect.gen(function*() {
    const s = yield* start()
    const other = { ...target, database: "reporting" }
    s.send(AppMessage.ToggledFavorite({ target }))
      .send(AppMessage.ToggledFavorite({ target: other }))
      .send(AppMessage.ToggledFavorite({ target }))
    assert.deepStrictEqual(s.model.favorites, [other])
    s.send(AppMessage.DeletedConnectionExplorer({ connectionId: target.connectionId }))
    assert.isEmpty(s.model.favorites)
    s.resolve(SaveWorkspace, AppMessage.SavedWorkspace())
  }))

it.effect("keeps table layouts with their owning connection across moves and removes them on deletion", () =>
  Effect.gen(function*() {
    const s = yield* start()
    const local = demoProfiles.find(c => c.id === target.connectionId)!
    const layouts = { current: { ...defaults, pinned: ["id"] }, views: [] }
    s.send(AppMessage.RequestedOpenObjectExplorer({ target, view: "data", where: "" })).keepPending("activeSession")
      .send(AppMessage.ChangedLayouts({ key: "table", connectionId: local.id, layouts }))
      .send(AppMessage.SavedConnectionEditor({ profile: { ...local, projectId: DEMO_PROJECT_ID } }))
      .send(AppMessage.PickedProject({ projectId: DEMO_PROJECT_ID })).keepPending("activeSession")
    assert.deepStrictEqual(s.model.layouts[local.id]?.table, layouts)
    assert.isUndefined(s.model.layouts["demo-analytics"])
    s.send(AppMessage.DeletedConnectionExplorer({ connectionId: local.id }))
    assert.isEmpty(s.model.layouts)
    s.resolve(SaveWorkspace, AppMessage.SavedWorkspace())
  }))
