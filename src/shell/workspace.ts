/**
 * Pure workspace operations: tab identity, opening (or focusing) a tab,
 * closing and cycling. The App's `update` uses these, and tests check them
 * without a runtime.
 */
import type { ConsoleTab, DataTab, ObjectTarget, StructureTab, WorkspaceTab } from "../domain/Workspace.ts"

export interface Tabs {
  readonly tabs: ReadonlyArray<WorkspaceTab>
  readonly activeTabId: string | null
}

export const dataTabId = (target: ObjectTarget, where: string): string =>
  `data:${target.connectionId}:${target.database}:${target.schema}.${target.name}${where === "" ? "" : `?${where}`}`

export const structureTabId = (target: ObjectTarget): string =>
  `structure:${target.connectionId}:${target.database}:${target.schema}.${target.name}(${target.signature ?? ""})`

export const dataTab = (target: ObjectTarget, where: string): DataTab => ({
  _tag: "Data",
  id: dataTabId(target, where),
  connectionId: target.connectionId,
  database: target.database,
  schema: target.schema,
  name: target.name,
  kind: target.kind,
  initialWhere: where
})

export const structureTab = (target: ObjectTarget): StructureTab => ({
  _tag: "Structure",
  id: structureTabId(target),
  connectionId: target.connectionId,
  database: target.database,
  schema: target.schema,
  name: target.name,
  kind: target.kind,
  signature: target.signature
})

export const consoleTab = (
  number: number,
  connectionId: string,
  database: string,
  sql = ""
): ConsoleTab => ({
  _tag: "Console",
  id: `console:${number}`,
  connectionId,
  database,
  title: `Console ${number}`,
  sql
})

/** Opens a tab after the active one, or focuses it when one with its id is open. */
export const openTab = <T extends Tabs>(state: T, tab: WorkspaceTab): T => {
  if (state.tabs.some((t) => t.id === tab.id)) return { ...state, activeTabId: tab.id }
  const activeIndex = state.tabs.findIndex((t) => t.id === state.activeTabId)
  const at = activeIndex === -1 ? state.tabs.length : activeIndex + 1
  return { ...state, tabs: [...state.tabs.slice(0, at), tab, ...state.tabs.slice(at)], activeTabId: tab.id }
}

/** Closes a tab; when it was active, its right neighbour (or left) becomes active. */
export const closeTab = <T extends Tabs>(state: T, id: string): T => {
  const index = state.tabs.findIndex((t) => t.id === id)
  if (index === -1) return state
  const tabs = [...state.tabs.slice(0, index), ...state.tabs.slice(index + 1)]
  const activeTabId = state.activeTabId !== id
    ? state.activeTabId
    : (tabs[index] ?? tabs[index - 1])?.id ?? null
  return { ...state, tabs, activeTabId }
}

export const closeTabsWhere = <T extends Tabs>(state: T, predicate: (tab: WorkspaceTab) => boolean): T =>
  state.tabs.filter(predicate).reduce((next, tab) => closeTab(next, tab.id), state)

/** The tab `offset` places from the active one, wrapping around. */
export const cycleTab = <T extends Tabs>(state: T, offset: number): T => {
  if (state.tabs.length === 0) return state
  const index = state.tabs.findIndex((t) => t.id === state.activeTabId)
  const next = ((index === -1 ? 0 : index + offset) % state.tabs.length + state.tabs.length) % state.tabs.length
  return { ...state, activeTabId: state.tabs[next]!.id }
}

export const activeTab = (state: Tabs): WorkspaceTab | undefined => state.tabs.find((t) => t.id === state.activeTabId)

/** The next free console number. */
export const nextConsoleNumber = (tabs: ReadonlyArray<WorkspaceTab>): number =>
  tabs.reduce((n, tab) => {
    const match = /^console:(\d+)$/.exec(tab.id)
    return match === null ? n : Math.max(n, Number(match[1]) + 1)
  }, 1)
