import { describe, expect, it } from "@effect/vitest"
import {
  activeTab,
  allTabs,
  allWorkspaces,
  closeConnectionEverywhere,
  closeTab,
  closeTabsWhere,
  consoleTab,
  currentWorkspace,
  cycleTab,
  dataTab,
  dropProject,
  moveConnectionTabs,
  nextConsoleNumber,
  openTab,
  type ProjectTabs,
  reconcileProjects,
  structureTab,
  switchProject,
  type Tabs
} from "./workspace.ts"

const target = { connectionId: "c1", database: "app", schema: "public", name: "users", kind: "table" as const, signature: null }
const empty: Tabs = { tabs: [], activeTabId: null }

describe("workspace", () => {
  it("opens a tab after the active one and focuses an open one instead of duplicating it", () => {
    const a = openTab(empty, dataTab(target, ""))
    const b = openTab(a, consoleTab(1, "c1", "app"))
    const c = openTab({ ...b, activeTabId: a.activeTabId }, structureTab(target))
    expect(c.tabs.map((t) => t._tag)).toEqual(["Data", "Structure", "Console"])
    const again = openTab(c, dataTab(target, ""))
    expect(again.tabs).toHaveLength(3)
    expect(activeTab(again)?._tag).toBe("Data")
  })

  it("gives a foreign-key view its own tab", () => {
    const a = openTab(empty, dataTab(target, ""))
    const b = openTab(a, dataTab(target, "id = '3'"))
    expect(b.tabs).toHaveLength(2)
  })

  it("activates the right neighbour, then the left, when closing the active tab", () => {
    let state = openTab(empty, consoleTab(1, "c1", "app"))
    state = openTab(state, consoleTab(2, "c1", "app"))
    state = openTab(state, consoleTab(3, "c1", "app"))
    state = closeTab({ ...state, activeTabId: "console:2" }, "console:2")
    expect(state.activeTabId).toBe("console:3")
    state = closeTab(state, "console:3")
    expect(state.activeTabId).toBe("console:1")
    expect(closeTab(state, "console:1").activeTabId).toBeNull()
  })

  it("closes every tab of a connection", () => {
    let state = openTab(empty, consoleTab(1, "c1", "app"))
    state = openTab(state, consoleTab(2, "c2", "app"))
    state = closeTabsWhere(state, (t) => t.connectionId === "c1")
    expect(state.tabs.map((t) => t.id)).toEqual(["console:2"])
  })

  it("cycles both ways and numbers consoles", () => {
    let state = openTab(empty, consoleTab(1, "c1", "app"))
    state = openTab(state, consoleTab(4, "c1", "app"))
    expect(cycleTab(state, 1).activeTabId).toBe("console:1")
    expect(cycleTab(state, -1).activeTabId).toBe("console:1")
    expect(nextConsoleNumber(state.tabs)).toBe(5)
  })
})

describe("workspace across projects", () => {
  const consoleOf = (n: number, connectionId: string, sql = "") => consoleTab(n, connectionId, "app", sql)
  const node = (connectionId: string) => JSON.stringify(["c", connectionId])
  const state = (): ProjectTabs => ({
    activeProjectId: "a",
    tabs: [consoleOf(1, "c1", "select 1"), dataTab(target, "")],
    activeTabId: "console:1",
    expanded: [node("c1"), JSON.stringify(["d", "c1", "app"])],
    projectWorkspaces: { b: { tabs: [consoleOf(2, "c2")], activeTabId: "console:2", expanded: [node("c2")] } }
  })

  it("switches away and back, keeping each project's tabs, active tab and expanded nodes", () => {
    const away = switchProject(state(), "b")
    expect(away.activeProjectId).toBe("b")
    expect(away.tabs.map((t) => t.id)).toEqual(["console:2"])
    expect(away.expanded).toEqual([node("c2")])
    expect(Object.keys(away.projectWorkspaces)).toEqual(["a"])
    const back = switchProject(away, "a")
    expect(back).toEqual(state())
    // A project never opened starts empty.
    const fresh = switchProject(state(), "new")
    expect(currentWorkspace(fresh)).toEqual({ tabs: [], activeTabId: null, expanded: [] })
    expect(Object.keys(allWorkspaces(fresh)).sort()).toEqual(["a", "b", "new"])
  })

  it("moves a connection's tabs and expanded nodes, console SQL included", () => {
    const moved = moveConnectionTabs(state(), "c1", "a", "b")
    expect(moved.tabs).toEqual([])
    expect(moved.activeTabId).toBeNull()
    expect(moved.expanded).toEqual([])
    const b = moved.projectWorkspaces["b"]!
    expect(b.tabs.map((t) => t.id)).toEqual(["console:2", "console:1", "data:c1:app:public.users"])
    expect(b.tabs[1]?._tag === "Console" && b.tabs[1].sql).toBe("select 1")
    expect(b.activeTabId).toBe("console:2")
    expect(b.expanded).toEqual([node("c2"), node("c1"), JSON.stringify(["d", "c1", "app"])])
    // Into the active project, and into a project with no tabs yet.
    const back = moveConnectionTabs(moved, "c1", "b", "a")
    expect(back.tabs.map((t) => t.id)).toEqual(["console:1", "data:c1:app:public.users"])
    expect(back.activeTabId).toBe("console:1")
    expect(moveConnectionTabs(state(), "c1", "a", "empty").projectWorkspaces["empty"]?.activeTabId).toBe("console:1")
    // Nothing to move, or no move at all.
    expect(moveConnectionTabs(state(), "zz", "a", "b")).toEqual(state())
    expect(moveConnectionTabs(state(), "c1", "a", "a")).toEqual(state())
  })

  it("renumbers a moved console whose id the target already uses", () => {
    const clash: ProjectTabs = { ...state(), projectWorkspaces: { b: { tabs: [consoleOf(1, "c2")], activeTabId: null, expanded: [] } } }
    const moved = moveConnectionTabs(clash, "c1", "a", "b").projectWorkspaces["b"]!
    expect(moved.tabs.map((t) => t.id)).toEqual(["console:1", "console:2", "data:c1:app:public.users"])
    expect(moved.tabs[1]?._tag === "Console" && moved.tabs[1].title).toBe("Console 2")
  })

  it("forgets deleted projects and falls back when the active one is gone", () => {
    expect(Object.keys(dropProject(state(), "b", "a").projectWorkspaces)).toEqual([])
    const fallen = reconcileProjects(state(), ["b"])
    expect(fallen.activeProjectId).toBe("b")
    expect(fallen.tabs.map((t) => t.id)).toEqual(["console:2"])
    expect(fallen.projectWorkspaces).toEqual({})
    expect(reconcileProjects(state(), ["a"]).projectWorkspaces).toEqual({})
    expect(reconcileProjects(state(), ["a", "b"])).toEqual(state())
    expect(reconcileProjects(state(), [])).toEqual(state())
  })

  it("closes a connection's tabs in whichever project holds them and numbers consoles across projects", () => {
    const closed = closeConnectionEverywhere(state(), "c2")
    expect(closed.projectWorkspaces["b"]?.tabs).toEqual([])
    expect(closed.tabs).toHaveLength(2)
    expect(nextConsoleNumber(allTabs(state()))).toBe(3)
  })
})
