import { describe, expect, it } from "@effect/vitest"
import { type Tabs, activeTab, closeTab, closeTabsWhere, consoleTab, cycleTab, dataTab, nextConsoleNumber, openTab, structureTab } from "./workspace.ts"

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
