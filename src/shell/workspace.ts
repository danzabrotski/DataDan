/**
 * Pure workspace operations: tab identity, opening (or focusing) a tab,
 * closing and cycling, and the per-project workspaces (switching, moving a
 * connection's tabs, forgetting a deleted project). The App's `update` uses these, and tests check them
 * without a runtime.
 */
import type { ConsoleTab, DataTab, ObjectTarget, ProjectWorkspace, StructureTab, WorkspaceTab } from "../domain/Workspace.ts"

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

// ---------------------------------------------------------------------------
// Projects: each project remembers its own tabs
// ---------------------------------------------------------------------------

/**
 * The shell's tabs across projects. `tabs`, `activeTabId` and `expanded` are
 * the active project's, live; `projectWorkspaces` holds every other
 * project's (the active project has no entry while it is active).
 */
export interface ProjectTabs extends Tabs {
  readonly activeProjectId: string
  readonly expanded: ReadonlyArray<string>
  readonly projectWorkspaces: Readonly<Record<string, ProjectWorkspace>>
}

const emptyWorkspace: ProjectWorkspace = { tabs: [], activeTabId: null, expanded: [] }

/** The active project's workspace. */
export const currentWorkspace = (state: ProjectTabs): ProjectWorkspace => ({
  tabs: state.tabs,
  activeTabId: state.activeTabId,
  expanded: state.expanded
})

/** Every project's workspace, the active one included (what is saved). */
export const allWorkspaces = (state: ProjectTabs): Record<string, ProjectWorkspace> => ({
  ...state.projectWorkspaces,
  [state.activeProjectId]: currentWorkspace(state)
})

/** Every open tab of every project (console numbers are unique across projects). */
export const allTabs = (state: ProjectTabs): ReadonlyArray<WorkspaceTab> =>
  Object.values(allWorkspaces(state)).flatMap((w) => w.tabs)

const without = <V>(record: Readonly<Record<string, V>>, key: string): Record<string, V> => {
  const { [key]: _, ...rest } = record
  return rest
}

/** Makes `projectId` active with what it held, storing the current project's tabs. */
export const switchProject = <T extends ProjectTabs>(state: T, projectId: string): T => {
  if (projectId === state.activeProjectId) return state
  const target = state.projectWorkspaces[projectId] ?? emptyWorkspace
  return {
    ...state,
    ...target,
    activeProjectId: projectId,
    projectWorkspaces: { ...without(state.projectWorkspaces, projectId), [state.activeProjectId]: currentWorkspace(state) }
  }
}

/** Forgets a deleted project; when it was active, `fallback` becomes active. */
export const dropProject = <T extends ProjectTabs>(state: T, projectId: string, fallback: string): T => {
  if (projectId !== state.activeProjectId) return { ...state, projectWorkspaces: without(state.projectWorkspaces, projectId) }
  const target = state.projectWorkspaces[fallback] ?? emptyWorkspace
  return { ...state, ...target, activeProjectId: fallback, projectWorkspaces: without(state.projectWorkspaces, fallback) }
}

/**
 * Keeps the workspace in step with the projects that exist: forgets the
 * ones that are gone and, when the active one is gone, activates the first.
 */
export const reconcileProjects = <T extends ProjectTabs>(state: T, projectIds: ReadonlyArray<string>): T => {
  const first = projectIds[0]
  if (first === undefined) return state
  const kept = Object.fromEntries(Object.entries(state.projectWorkspaces).filter(([id]) => projectIds.includes(id)))
  const pruned = Object.keys(kept).length === Object.keys(state.projectWorkspaces).length ? state : { ...state, projectWorkspaces: kept }
  return projectIds.includes(state.activeProjectId) ? pruned : dropProject(pruned, state.activeProjectId, first)
}

/** The connection an explorer node id (`["c", id, …]` as JSON) belongs to. */
const nodeConnection = (node: string): string | null => {
  try {
    const parsed: unknown = JSON.parse(node)
    return Array.isArray(parsed) && typeof parsed[1] === "string" ? parsed[1] : null
  } catch {
    return null
  }
}

const closeConnectionIn = (workspace: ProjectWorkspace, connectionId: string): ProjectWorkspace => ({
  ...closeTabsWhere(workspace, (tab) => tab.connectionId === connectionId),
  expanded: workspace.expanded.filter((node) => nodeConnection(node) !== connectionId)
})

/** Closes a deleted connection's tabs in whichever project holds them. */
export const closeConnectionEverywhere = <T extends ProjectTabs>(state: T, connectionId: string): T => ({
  ...state,
  ...closeTabsWhere(state, (tab) => tab.connectionId === connectionId),
  projectWorkspaces: Object.fromEntries(
    Object.entries(state.projectWorkspaces).map(([id, w]) => [id, closeTabsWhere(w, (tab) => tab.connectionId === connectionId)])
  )
})

/**
 * A connection moved to another project takes its open tabs (console SQL
 * included) and its expanded explorer nodes along. A console whose id is
 * taken in the target gets a new number.
 */
export const moveConnectionTabs = <T extends ProjectTabs>(state: T, connectionId: string, from: string, to: string): T => {
  if (from === to) return state
  const workspaces = allWorkspaces(state)
  const source = workspaces[from] ?? emptyWorkspace
  const target = workspaces[to] ?? emptyWorkspace
  const moving = source.tabs.filter((tab) => tab.connectionId === connectionId)
  const movingNodes = source.expanded.filter((node) => nodeConnection(node) === connectionId)
  if (moving.length === 0 && movingNodes.length === 0) return state

  let number = nextConsoleNumber(allTabs(state))
  const taken = new Set(target.tabs.map((tab) => tab.id))
  const moved = moving.map((tab) => {
    if (!taken.has(tab.id) || tab._tag !== "Console") return tab
    const renumbered = { ...tab, id: `console:${number}`, title: `Console ${number}` }
    number += 1
    return renumbered
  })
  // The target keeps its active tab; with none, the moved tab that was active (or the first) becomes it.
  const movedActive = moved[moving.findIndex((tab) => tab.id === source.activeTabId)] ?? moved[0]
  const nextSource = closeConnectionIn(source, connectionId)
  const nextTarget: ProjectWorkspace = {
    tabs: [...target.tabs, ...moved],
    activeTabId: target.activeTabId ?? movedActive?.id ?? null,
    expanded: [...target.expanded, ...movingNodes.filter((node) => !target.expanded.includes(node))]
  }
  const next = { ...workspaces, [from]: nextSource, [to]: nextTarget }
  const { [state.activeProjectId]: active = emptyWorkspace, ...others } = next
  return { ...state, ...active, projectWorkspaces: others }
}
