/**
 * The root: sidebar (explorer), tabbed workspace, status bar, command
 * palette and the connection editor. Owns the workspace (tabs, layout,
 * theme), restores it on launch and saves it as it changes, holds the
 * global shortcuts and the running-query timer.
 */
import { ToastProvider } from "effect/ui/kit"
import { Command, Component, Subscription, UiSchema } from "effect/ui"
import { Html, HtmlHead, HtmlSubscription } from "effect/ui/html"
import { Cause, Clock, Effect, Layer, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import logoUrl from "../src-tauri/icons/128x128@2x.png"
import { Icon } from "./components/Icon.ts"
import { brands, icons } from "./components/icons.ts"
import { Button, Kbd } from "./components/ui.ts"
import { ConnectionProfile } from "./domain/Connection.ts"
import { TransactionStatus } from "./domain/Result.ts"
import { DEFAULT_PROJECT_ID } from "./domain/Project.ts"
import {
  DiagramTarget,
  decodeWorkspace,
  defaultSidebarWidth,
  emptyProjectWorkspace,
  maxSidebarWidth,
  minSidebarWidth,
  ProjectWorkspace,
  Theme,
  type WorkspaceState,
  WorkspaceState as WorkspaceStateSchema,
  WorkspaceTab
} from "./domain/Workspace.ts"
import { ConnectionEditor } from "./features/connections/ConnectionEditor.ts"
import { Diagrams, DiagramLayouts, emptyDiagram } from "#domain/Diagram"
import { Layouts, TableLayouts, layoutKey, emptyLayouts } from "#domain/Layout"
import { nodeId } from "./features/explorer/tree.ts"
import { ObjectTarget } from "#domain/Workspace"
import { QueryLibrary, LibraryRequest } from "./features/library/QueryLibrary.ts"
import { Libraries, Library, SavedQuery, emptyLibrary } from "./domain/Library.ts"
import { SqlConsole } from "./features/console/SqlConsole.ts"
import { NewConsoleRequest, OpenObjectRequest } from "./features/events.ts"
import { Explorer } from "./features/explorer/Explorer.ts"
import { DataGrid } from "./features/grid/DataGrid.ts"
import { CommandPalette, PaletteAction } from "./features/palette/CommandPalette.ts"
import { DiagramView } from "./features/diagram/DiagramView.ts"
import { StructureView } from "./features/structure/StructureView.ts"
import { DeleteProjectDialog, ProjectEditor } from "./features/projects/ProjectEditor.ts"
import { ProjectSwitcher } from "./features/projects/ProjectSwitcher.ts"
import { ListConnections, OpenSession } from "./queries/Connections.ts"
import { ListProjects } from "./queries/Projects.ts"
import { Backend } from "./services/Backend.ts"
import { CliSettings } from "./shell/CliSettings.ts"
import { StatusBar } from "./shell/StatusBar.ts"
import { TabBar } from "./shell/TabBar.ts"
import {
  activeTab,
  allTabs,
  allWorkspaces,
  closeConnectionEverywhere,
  closeTab,
  closeTabsWhere,
  consoleTab,
  dropProject,
  moveConnectionTabs,
  cycleTab,
  dataTab,
  nextConsoleNumber,
  openTab,
  reconcileProjects,
  structureTab,
  switchProject
} from "./shell/workspace.ts"

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)

export const Shortcut = Schema.Literals([
  "palette",
  "newConsole",
  "closeTab",
  "nextTab",
  "previousTab",
  "toggleSidebar",
  "newConnection"
])
export type Shortcut = typeof Shortcut.Type

const Running = Schema.Struct({ queryId: Schema.String, label: Schema.String, elapsedMs: Schema.Number })

export const AppMessage = UiSchema.TaggedEnum({
  ChangedDiagram: { connectionId: Schema.String, key: Schema.String, layouts: DiagramLayouts },
  ChangedLayouts: { connectionId: Schema.String, key: Schema.String, layouts: TableLayouts },
  ToggledFavorite: { target: ObjectTarget },
  RequestedLibrary: { request: LibraryRequest },
  ChangedLibrary: { library: Library, saved: Schema.NullOr(SavedQuery), tabId: Schema.String },
  OpenedQuery: { query: SavedQuery, connectionId: Schema.String, database: Schema.String },
  ClosedLibrary: {},
  RetrySave: {}, SavedWorkspace: {}, FailedWorkspace: {},
  NeededWorkspace: {},
  /** `projectIds`: the projects that exist, to forget the workspaces of deleted ones (empty when unknown). */
  CompletedLoadWorkspace: { state: Schema.NullOr(WorkspaceStateSchema), projectIds: Schema.Array(Schema.String) },
  PickedProject: { projectId: Schema.String },
  RequestedNewProjectSwitcher: {},
  RequestedEditProjectSwitcher: {},
  RequestedDeleteProjectSwitcher: {},
  SavedProjectEditor: { projectId: Schema.String, created: Schema.Boolean },
  RequestedCloseProjectEditor: {},
  DeletedProjectDialog: { projectId: Schema.String },
  RequestedCloseDeleteProjectDialog: {},
  ChangedSystemTheme: { dark: Schema.Boolean },
  PickedTheme: { theme: Theme },
  ClickedTab: { id: Schema.String },
  ClickedCloseTab: { id: Schema.String },
  PressedShortcut: { shortcut: Shortcut },
  PressedTabNumber: { index: Schema.Number },
  ClickedToggleSidebar: {},
  ClickedToggleQueries: {},
  PressedSidebarResizer: { x: Schema.Number },
  MovedSidebarResizer: { x: Schema.Number },
  ReleasedSidebarResizer: {},
  ClickedNewConsole: {},
  ClickedOpenPalette: {},
  ClickedSettings: {},
  ClosedSettings: {},
  RequestedDiagram: DiagramTarget,
  RequestedOpenObjectExplorer: OpenObjectRequest,
  RequestedNewConsoleExplorer: NewConsoleRequest,
  RequestedNewConnectionExplorer: {},
  RequestedEditConnectionExplorer: { connectionId: Schema.String },
  ChangedExpandedExplorer: { expanded: Schema.Array(Schema.String) },
  DisconnectedExplorer: { connectionId: Schema.String },
  DeletedConnectionExplorer: { connectionId: Schema.String },
  SavedConnectionEditor: { profile: ConnectionProfile },
  RequestedCloseConnectionEditor: {},
  RequestedOpenObjectTab: OpenObjectRequest,
  RequestedNewConsoleTab: NewConsoleRequest,
  StartedQueryConsole: { tabId: Schema.String, queryId: Schema.String, label: Schema.String },
  FinishedQueryConsole: { tabId: Schema.String },
  ChangedTransactionConsole: { tabId: Schema.String, status: TransactionStatus },
  UpdatedDraftConsole: { tabId: Schema.String, sql: Schema.String },
  Ticked: { tabId: Schema.String, elapsedMs: Schema.Number },
  ClickedCancelQuery: { tabId: Schema.String },
  ClickedReloadTab: { tabId: Schema.String },
  RequestedClosePalette: {},
  PickedPaletteAction: { action: PaletteAction }
})
export type AppMessage = typeof AppMessage.Type

/** A project dialog: re-keyed on each opening so it starts fresh; `projectId` null creates one. */
const ProjectDialog = Schema.Struct({ key: Schema.String, open: Schema.Boolean, projectId: Schema.NullOr(Schema.String) })

const Editor = Schema.Struct({
  /** Re-keys the editor so each opening starts fresh. */
  key: Schema.String,
  open: Schema.Boolean,
  connectionId: Schema.NullOr(Schema.String)
})

export const AppModel = Schema.Struct({
  diagrams: Diagrams,
  layouts: Layouts,
  favorites: Schema.Array(ObjectTarget),
  deletingConnections: Schema.Array(Schema.String),
  libraries: Libraries,
  libraryRequest: Schema.NullOr(LibraryRequest),
  saveFailed: Schema.Boolean,
  loaded: Schema.Boolean,
  /** The project whose connections and tabs are shown. */
  activeProjectId: Schema.String,
  /** The active project's tabs, live. */
  tabs: Schema.Array(WorkspaceTab),
  activeTabId: Schema.NullOr(Schema.String),
  /** Every other project's tabs, active tab and expanded nodes. */
  projectWorkspaces: Schema.Record(Schema.String, ProjectWorkspace),
  sidebarWidth: Schema.Number,
  sidebarVisible: Schema.Boolean,
  queriesVisible: Schema.Boolean,
  resizing: Schema.NullOr(Schema.Struct({ startX: Schema.Number, startWidth: Schema.Number })),
  theme: Theme,
  systemDark: Schema.Boolean,
  expanded: Schema.Array(Schema.String),
  editor: Editor,
  editorCount: Schema.Number,
  projectEditor: ProjectDialog,
  deletingProject: ProjectDialog,
  settingsOpen: Schema.Boolean,
  paletteOpen: Schema.Boolean,
  running: Schema.Record(Schema.String, Running),
  transactions: Schema.Record(Schema.String, TransactionStatus),
  /** Bumped to restart a tab that failed. */
  tabEpochs: Schema.Record(Schema.String, Schema.Number)
})
export type AppModel = typeof AppModel.Type

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export class LoadWorkspace extends Command.Service<LoadWorkspace>()("app/LoadWorkspace", { success: AppMessage, mode: "switch" }) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return () =>
      Effect.all([
        backend.loadWorkspace.pipe(Effect.map(decodeWorkspace), Effect.orElseSucceed(() => null)),
        backend.listProjects.pipe(Effect.map((projects) => projects.map((p) => p.id)), Effect.orElseSucceed((): Array<string> => []))
      ], { concurrency: "unbounded" }).pipe(
        Effect.map(([state, projectIds]) => AppMessage.CompletedLoadWorkspace({ state, projectIds }))
      )
  }))
}

/** Saves the workspace after it holds still for half a second (`switch` cancels the waiting save). */
export class SaveWorkspace extends Command.Service<SaveWorkspace>()("app/SaveWorkspace", {
  args: { state: WorkspaceStateSchema, immediate: Schema.optionalKey(Schema.Boolean) },
  success: AppMessage,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    const encode = Schema.encodeEffect(WorkspaceStateSchema)
    return ({ state, immediate }) =>
      (immediate ? Effect.void : Effect.sleep("500 millis")).pipe(
        Effect.andThen(encode(state)),
        Effect.flatMap((encoded) => backend.saveWorkspace(encoded)),
        Effect.match({ onFailure: () => AppMessage.FailedWorkspace(), onSuccess: () => AppMessage.SavedWorkspace() })
      )
  }))
}

export class CancelQuery extends Command.Service<CancelQuery>()("app/CancelQuery", { args: { queryId: Schema.String } }) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ queryId }) => Effect.ignore(backend.cancelQuery(queryId))
  }))
}

/** Closes a console tab's own server connection (its session is reopened idempotently). */
export class CloseConsoleConnection extends Command.Service<CloseConsoleConnection>()("app/CloseConsoleConnection", {
  args: { connectionId: Schema.String, database: Schema.String, consoleId: Schema.String }
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ connectionId, consoleId, database }) =>
      backend.openSession(connectionId, database).pipe(
        Effect.flatMap((session) => backend.closeConsole(session.sessionId, consoleId)),
        Effect.ignore
      )
  }))
}

/** The Commands that release what a closing tab holds on the server. */
const releaseTab = (model: AppModel, id: string) => {
  const tab = model.tabs.find((t) => t.id === id)
  return tab?._tag === "Console"
    ? [CloseConsoleConnection.make({ connectionId: tab.connectionId, database: tab.database, consoleId: tab.id })]
    : []
}

const favoriteId = (target: ObjectTarget) => nodeId({ _tag: "Object", target })
const forgetConnections = (model: AppModel, ids: readonly string[]): AppModel => ({
  ...model,
  diagrams: Object.fromEntries(Object.entries(model.diagrams).filter(([id]) => !ids.includes(id))),
  layouts: Object.fromEntries(Object.entries(model.layouts).filter(([id]) => !ids.includes(id))),
  favorites: model.favorites.filter(t => !ids.includes(t.connectionId))
})

const snapshot = (model: AppModel): WorkspaceState => ({
  version: 2,
  diagrams: model.diagrams,
  layouts: model.layouts,
  favorites: model.favorites,
  libraries: model.libraries,
  activeProjectId: model.activeProjectId,
  theme: model.theme,
  sidebarWidth: model.sidebarWidth,
  sidebarVisible: model.sidebarVisible,
  queriesVisible: model.queriesVisible,
  projects: allWorkspaces(model)
})

/**
 * Switches project. The other project's tabs unmount, which cancels their
 * running queries, so their timers go; open sessions and transactions stay.
 */
const switchedTo = (model: AppModel, projectId: string): AppModel => {
  const next = switchProject(model, projectId)
  const open = new Set(next.tabs.map((tab) => tab.id))
  return { ...next, libraryRequest: null, running: Object.fromEntries(Object.entries(next.running).filter(([id]) => open.has(id))) }
}

const resolvedTheme = (model: AppModel): "light" | "dark" =>
  model.theme === "system" ? (model.systemDark ? "dark" : "light") : model.theme

const AppDef = Html.component({
  name: "App",
  model: AppModel,
  message: AppMessage,
  queries: {
    connections: { query: ListConnections, args: () => ({}) },
    projects: { query: ListProjects, args: () => ({}) },
    activeSession: {
      query: OpenSession,
      args: ({ model }) => {
        const tab = activeTab(model)
        return tab === undefined ? undefined : { connectionId: tab.connectionId, database: tab.database }
      }
    }
  }
})

/** Saves the workspace as the steps before it left it: `$.combine(() => next, persist)`. */
const persistNow = AppDef.update(($) => $.run(SaveWorkspace.make({ state: snapshot($.model), immediate: true })))
const persist = AppDef.update(($) => $.run(SaveWorkspace.make({ state: snapshot($.model) })))

/** The connection a new console starts on: the active tab's, else the first expanded one. */
const consoleTarget = (model: AppModel, connections: ReadonlyArray<ConnectionProfile>) => {
  const tab = activeTab(model)
  if (tab !== undefined) return { connectionId: tab.connectionId, database: tab.database }
  for (const id of model.expanded) {
    const match = /^\["c","(.+)"\]$/.exec(id)
    const profile = match === null ? undefined : connections.find((p) => p.id === match[1])
    if (profile !== undefined) return { connectionId: profile.id, database: profile.database }
  }
  const first = connections[0]
  return first === undefined ? null : { connectionId: first.id, database: first.database }
}

/** Every connection, or with `projectId` only that project's. */
const connectionsOf = (
  queries: { readonly connections: AsyncResult.AsyncResult<ReadonlyArray<ConnectionProfile>, unknown> },
  projectId?: string
) => {
  const all = AsyncResult.isSuccess(queries.connections) ? queries.connections.value : []
  return projectId === undefined ? all : all.filter((p) => p.projectId === projectId)
}

const openProjectEditor = (model: AppModel, projectId: string | null): AppModel => ({
  ...model,
  editorCount: model.editorCount + 1,
  projectEditor: { key: `project-editor-${model.editorCount + 1}`, open: true, projectId }
})

const openDeleteProject = (model: AppModel): AppModel => ({
  ...model,
  editorCount: model.editorCount + 1,
  deletingProject: { key: `delete-project-${model.editorCount + 1}`, open: true, projectId: model.activeProjectId }
})

const openEditor = (model: AppModel, connectionId: string | null): AppModel => ({
  ...model,
  editorCount: model.editorCount + 1,
  editor: { key: `editor-${model.editorCount + 1}`, open: true, connectionId }
})

export const AppNoDeps = AppDef.make({
  init: ($) =>
    $.set({
      diagrams: {},
      layouts: {},
      favorites: [], deletingConnections: [],
      libraries: {}, libraryRequest: null,
      saveFailed: false,
      loaded: false,
      activeProjectId: DEFAULT_PROJECT_ID,
      tabs: [],
      activeTabId: null,
      projectWorkspaces: {},
      sidebarWidth: defaultSidebarWidth,
      sidebarVisible: true,
      queriesVisible: false,
      resizing: null,
      theme: "system" as const,
      systemDark: false,
      expanded: [],
      editor: { key: "editor-0", open: false, connectionId: null },
      editorCount: 0,
      projectEditor: { key: "project-editor-0", open: false, projectId: null },
      deletingProject: { key: "delete-project-0", open: false, projectId: null },
      settingsOpen: false,
      paletteOpen: false,
      running: {},
      transactions: {},
      tabEpochs: {}
    }),
  update: {
    SavedWorkspace: $ => $.evolve({ saveFailed: false }),
    FailedWorkspace: $ => $.evolve({ saveFailed: true }),
    RetrySave: persistNow,
    ChangedDiagram: ($, { connectionId, key, layouts }) => $.combine(() => ({
      ...$.model, diagrams: {
        ...$.model.diagrams, [connectionId]: { ...$.model.diagrams[connectionId], [key]: layouts }
      }
    }), persist),
    ChangedLayouts: ($, { connectionId, key, layouts }) => $.combine(() => ({
      ...$.model, layouts: {
        ...$.model.layouts, [connectionId]: { ...$.model.layouts[connectionId], [key]: layouts }
      }
    }), persist),
    ToggledFavorite: ($, { target }) => $.combine(() => {
      const rest = $.model.favorites.filter(t => favoriteId(t) !== favoriteId(target))
      return { ...$.model, favorites: rest.length === $.model.favorites.length ? [...rest, target] : rest }
    }, persistNow),
    RequestedLibrary: ($, { request }) => $.evolve({ libraryRequest: request }),
    ClosedLibrary: $ => $.evolve({ libraryRequest: null }),
    ChangedLibrary: ($, { library, tabId, saved }) => $.combine(() => ({
      ...$.model, libraryRequest: null,
      libraries: { ...$.model.libraries, [$.model.activeProjectId]: library },
      tabs: $.model.tabs.map(tab => {
        if (tab._tag !== "Console") return tab
        if (tab.id === tabId && saved) return { ...tab, queryId: saved.id, title: saved.name, sql: saved.sql }
        const linked = library.queries.find(q => q.id === tab.queryId)
        return linked ? { ...tab, title: linked.name } : tab
      })
    }), persistNow),
    OpenedQuery: ($, { query, connectionId, database }) => $.combine(() => openTab(
      { ...$.model, libraryRequest: null },
      { ...consoleTab(nextConsoleNumber(allTabs($.model)), connectionId, database, query.sql), queryId: query.id, title: query.name }
    ), persist),
    NeededWorkspace: ($) => $.model.loaded ? $.model : $.run(LoadWorkspace.make()),
    CompletedLoadWorkspace: ($, { projectIds, state }) => {
      if (state === null) {
        return $.set(reconcileProjects({ ...$.model, loaded: true }, projectIds))
      }
      const { [state.activeProjectId]: active = emptyProjectWorkspace, ...others } = state.projects
      return $.set(reconcileProjects({
        ...$.model,
        loaded: true,
        diagrams: state.diagrams ?? {},
        layouts: state.layouts ?? {},
        favorites: state.favorites ?? [],
        libraries: Object.fromEntries(Object.entries(state.libraries ?? {}).filter(([id]) => !projectIds.length || projectIds.includes(id))),
        activeProjectId: state.activeProjectId,
        tabs: active.tabs,
        activeTabId: active.activeTabId,
        expanded: active.expanded,
        projectWorkspaces: others,
        sidebarWidth: Math.min(maxSidebarWidth, Math.max(minSidebarWidth, state.sidebarWidth)),
        sidebarVisible: state.sidebarVisible,
        queriesVisible: state.queriesVisible ?? false,
        theme: state.theme
      }, projectIds))
    },
    PickedProject: ($, { projectId }) =>
      projectId === $.model.activeProjectId ? $.model : $.combine(() => switchedTo($.model, projectId), persist),
    RequestedNewProjectSwitcher: ($) => $.set(openProjectEditor($.model, null)),
    RequestedEditProjectSwitcher: ($) => $.set(openProjectEditor($.model, $.model.activeProjectId)),
    RequestedDeleteProjectSwitcher: ($) => $.set(openDeleteProject({
      ...$.model, deletingConnections: connectionsOf($.queries, $.model.activeProjectId).map(c => c.id)
    })),
    // A new project becomes the active one.
    SavedProjectEditor: ($, { created, projectId }) => {
      const closed = { ...$.model, projectEditor: { ...$.model.projectEditor, open: false } }
      return created && projectId !== closed.activeProjectId
        ? $.combine(() => switchedTo(closed, projectId), persist)
        : $.set(closed)
    },
    RequestedCloseProjectEditor: ($) => $.evolve({ projectEditor: { ...$.model.projectEditor, open: false } }),
    // The backend deleted the project's connections; its tabs go with it, and
    // when it was active the first remaining project takes over.
    DeletedProjectDialog: ($, { projectId }) => {
      const closed = { ...$.model, deletingProject: { ...$.model.deletingProject, open: false } }
      const remaining = AsyncResult.isSuccess($.queries.projects) ? $.queries.projects.value.filter((p) => p.id !== projectId) : []
      const fallback = remaining[0]?.id ?? DEFAULT_PROJECT_ID
      return $.combine(() => {
        const { [projectId]: _removed, ...libraries } = closed.libraries
        const next = dropProject({ ...forgetConnections(closed, closed.deletingConnections), libraries }, projectId, fallback)
        const open = new Set(next.tabs.map((tab) => tab.id))
        return { ...next, running: Object.fromEntries(Object.entries(next.running).filter(([id]) => open.has(id))) }
      }, persistNow)
    },
    RequestedCloseDeleteProjectDialog: ($) => $.evolve({ deletingProject: { ...$.model.deletingProject, open: false } }),
    ChangedSystemTheme: ($, { dark }) => $.evolve({ systemDark: dark }),
    PickedTheme: ($, { theme }) => $.combine(() => ({ ...$.model, theme }), persist),
    ClickedTab: ($, { id }) => $.combine(() => ({ ...$.model, activeTabId: id }), persist),
    ClickedCloseTab: ($, { id }) => $.combine(() => closeTabAndState($.model, id), persist).run(...releaseTab($.model, id)),
    PressedShortcut: ($, { shortcut }) => {
      switch (shortcut) {
        case "palette":
          return $.evolve({ paletteOpen: !$.model.paletteOpen })
        case "newConsole":
          return $.combine(() => newConsole($.model, connectionsOf($.queries, $.model.activeProjectId)), persist)
        case "closeTab":
          return $.model.activeTabId === null
            ? $.model
            : $.combine(() => closeTabAndState($.model, $.model.activeTabId ?? ""), persist)
              .run(...releaseTab($.model, $.model.activeTabId))
        case "nextTab":
          return $.combine(() => cycleTab($.model, 1), persist)
        case "previousTab":
          return $.combine(() => cycleTab($.model, -1), persist)
        case "toggleSidebar":
          return $.combine(() => ({ ...$.model, sidebarVisible: !$.model.sidebarVisible }), persist)
        case "newConnection":
          return $.set(openEditor($.model, null))
      }
    },
    PressedTabNumber: ($, { index }) => {
      const tab = index === 9 ? $.model.tabs.at(-1) : $.model.tabs[index - 1]
      return tab === undefined ? $.model : $.combine(() => ({ ...$.model, activeTabId: tab.id }), persist)
    },
    ClickedToggleSidebar: ($) => $.combine(() => ({ ...$.model, sidebarVisible: !$.model.sidebarVisible }), persist),
    ClickedToggleQueries: ($) => $.combine(() => ({ ...$.model, queriesVisible: !$.model.queriesVisible }), persist),
    PressedSidebarResizer: ($, { x }) => $.evolve({ resizing: { startX: x, startWidth: $.model.sidebarWidth } }),
    MovedSidebarResizer: ($, { x }) =>
      $.model.resizing === null ? $.model : $.evolve({
        sidebarWidth: Math.round(
          Math.min(maxSidebarWidth, Math.max(minSidebarWidth, $.model.resizing.startWidth + x - $.model.resizing.startX))
        )
      }),
    ReleasedSidebarResizer: ($) => $.combine(() => ({ ...$.model, resizing: null }), persist),
    ClickedNewConsole: ($) => $.combine(() => newConsole($.model, connectionsOf($.queries, $.model.activeProjectId)), persist),
    ClickedSettings: ($) => $.evolve({ settingsOpen: true }),
    ClosedSettings: ($) => $.evolve({ settingsOpen: false }),
    ClickedOpenPalette: ($) => $.evolve({ paletteOpen: true }),
    RequestedDiagram: ($, { connectionId, database, schema, focus }) => $.combine(() => openTab($.model, {
      _tag: "Diagram", id: `diagram:${JSON.stringify([connectionId, database, schema, focus])}`,
      connectionId, database, schema, focus
    }), persist),
    RequestedOpenObjectExplorer: ($, request) => $.combine(() => openObject($.model, request), persist),
    RequestedNewConsoleExplorer: ($, { connectionId, database, sql }) =>
      $.combine(() => newConsoleOn($.model, connectionId, database, sql), persist),
    RequestedNewConnectionExplorer: ($) => $.set(openEditor($.model, null)),
    RequestedEditConnectionExplorer: ($, { connectionId }) => $.set(openEditor($.model, connectionId)),
    ChangedExpandedExplorer: ($, { expanded }) => $.combine(() => ({ ...$.model, expanded }), persist),
    DisconnectedExplorer: ($, { connectionId }) =>
      $.combine(() => closeTabsWhere($.model, (tab) => tab.connectionId === connectionId), persist),
    DeletedConnectionExplorer: ($, { connectionId }) =>
      $.combine(() => closeConnectionEverywhere(forgetConnections($.model, [connectionId]), connectionId), persistNow),
    // The explorer expands a new connection itself; saving drops the profile's
    // sessions in the backend, so open tabs reconnect with the new settings.
    // A connection saved into another project takes its open tabs along.
    SavedConnectionEditor: ($, { profile }) => {
      const closed = { ...$.model, editor: { ...$.model.editor, open: false } }
      const from = Object.entries(allWorkspaces(closed)).find(([, workspace]) =>
        workspace.tabs.some((tab) => tab.connectionId === profile.id) ||
        workspace.expanded.some((node) => node.includes(JSON.stringify(profile.id)))
      )?.[0]
      return from === undefined || from === profile.projectId
        ? $.set(closed)
        : $.combine(() => moveConnectionTabs(closed, profile.id, from, profile.projectId), persist)
    },
    RequestedCloseConnectionEditor: ($) => $.evolve({ editor: { ...$.model.editor, open: false } }),
    RequestedOpenObjectTab: ($, request) => $.combine(() => openObject($.model, request), persist),
    RequestedNewConsoleTab: ($, { connectionId, database, sql }) =>
      $.combine(() => newConsoleOn($.model, connectionId, database, sql), persist),
    StartedQueryConsole: ($, { label, queryId, tabId }) =>
      $.evolve({ running: { ...$.model.running, [tabId]: { queryId, label, elapsedMs: 0 } } }),
    FinishedQueryConsole: ($, { tabId }) => {
      const { [tabId]: _, ...running } = $.model.running
      return $.evolve({ running })
    },
    ChangedTransactionConsole: ($, { status, tabId }) =>
      $.evolve({ transactions: { ...$.model.transactions, [tabId]: status } }),
    UpdatedDraftConsole: ($, { sql, tabId }) =>
      $.combine(() => ({
        ...$.model,
        tabs: $.model.tabs.map((tab) => tab.id === tabId && tab._tag === "Console" ? { ...tab, sql } : tab)
      }), persist),
    Ticked: ($, { elapsedMs, tabId }) => {
      const run = $.model.running[tabId]
      return run === undefined ? $.model : $.evolve({ running: { ...$.model.running, [tabId]: { ...run, elapsedMs } } })
    },
    ClickedReloadTab: ($, { tabId }) =>
      $.evolve({ tabEpochs: { ...$.model.tabEpochs, [tabId]: ($.model.tabEpochs[tabId] ?? 0) + 1 } }),
    ClickedCancelQuery: ($, { tabId }) => {
      const run = $.model.running[tabId]
      return run === undefined ? $.model : $.run(CancelQuery.make({ queryId: run.queryId }))
    },
    RequestedClosePalette: ($) => $.evolve({ paletteOpen: false }),
    PickedPaletteAction: ($, { action }) => {
      const closed = { ...$.model, paletteOpen: false }
      switch (action._tag) {
        case "SavedQuery":
          return $.set({ ...closed, libraryRequest: { mode: "open", id: action.id, sql: "", tabId: "" } })
        case "OpenObject":
          return $.combine(() => openObject(closed, { target: action.target, view: action.view, where: "" }), persist)
        case "SwitchTab":
          return $.combine(() => ({ ...closed, activeTabId: action.tabId }), persist)
        case "NewConsole":
          return $.combine(() => newConsoleOn(closed, action.connectionId, action.database, ""), persist)
        case "NewConnection":
          return $.set(openEditor(closed, null))
        case "EditConnection":
          return $.set(openEditor(closed, action.connectionId))
        case "SetTheme":
          return $.combine(() => ({ ...closed, theme: action.theme }), persist)
        case "ToggleSidebar":
          return $.combine(() => ({ ...closed, sidebarVisible: !closed.sidebarVisible }), persist)
        case "NewProject":
          return $.set(openProjectEditor(closed, null))
        case "EditProject":
          return $.set(openProjectEditor(closed, closed.activeProjectId))
        case "SwitchProject":
          return action.projectId === closed.activeProjectId
            ? $.set(closed)
            : $.combine(() => switchedTo(closed, action.projectId), persist)
        case "CloseTab":
          return closed.activeTabId === null
            ? $.set(closed)
            : $.combine(() => closeTabAndState(closed, closed.activeTabId ?? ""), persist)
              .run(...releaseTab(closed, closed.activeTabId))
      }
    }
  },
  subscriptions: ({ model }) => [
    // Starts once at mount, and again after a hot reload, until the workspace has loaded.
    !model.loaded && Subscription.make("loadWorkspace", Stream.make(AppMessage.NeededWorkspace())),
    HtmlSubscription.onMediaQuery("(prefers-color-scheme: dark)", (dark) => AppMessage.ChangedSystemTheme({ dark })),
    HtmlSubscription.onDocument("keydown", ({ alt, ctrl, key, meta, shift }) => {
      const mod = isMac ? meta && !ctrl : ctrl && !meta
      if (!mod || alt) return undefined
      const lower = key.toLowerCase()
      if (lower === "k") return AppMessage.PressedShortcut({ shortcut: "palette" })
      if (lower === "t") return AppMessage.PressedShortcut({ shortcut: "newConsole" })
      if (lower === "w") return AppMessage.PressedShortcut({ shortcut: "closeTab" })
      if (lower === "b") return AppMessage.PressedShortcut({ shortcut: "toggleSidebar" })
      if (lower === "n" && !shift) return AppMessage.PressedShortcut({ shortcut: "newConnection" })
      if (shift && (key === "]" || key === "}")) return AppMessage.PressedShortcut({ shortcut: "nextTab" })
      if (shift && (key === "[" || key === "{")) return AppMessage.PressedShortcut({ shortcut: "previousTab" })
      if (/^[1-9]$/.test(key)) return AppMessage.PressedTabNumber({ index: Number(key) })
      return undefined
    }, { preventDefault: true }),
    HtmlSubscription.onDocument("keydown", ({ ctrl, key, shift }) =>
      ctrl && key === "Tab" ? AppMessage.PressedShortcut({ shortcut: shift ? "previousTab" : "nextTab" }) : undefined,
      { preventDefault: true, capture: true }),
    ...Object.entries(model.running).map(([tabId, run]) =>
      Subscription.make(
        `timer:${tabId}:${run.queryId}`,
        Stream.unwrap(Effect.map(Clock.currentTimeMillis, (start) =>
          Stream.tick("100 millis").pipe(
            Stream.mapEffect(() =>
              Effect.map(Clock.currentTimeMillis, (now): AppMessage => AppMessage.Ticked({ tabId, elapsedMs: now - start }))
            )
          )
        ))
      )
    )
  ],
  head: ({ model }) => [HtmlHead.htmlData("data-theme", resolvedTheme(model))],
  view: (h, model) => {
    const connections = connectionsOf(h.queries)
    const projects = AsyncResult.isSuccess(h.queries.projects) ? h.queries.projects.value : []
    const library = model.libraries[model.activeProjectId] ?? emptyLibrary
    const profiles = connectionsOf(h.queries, model.activeProjectId)
    const activeProjectName = projects.find((p) => p.id === model.activeProjectId)?.name ?? "this project"
    const active = activeTab(model)
    const profileOf = (id: string) => connections.find((p) => p.id === id)
    const session = AsyncResult.isSuccess(h.queries.activeSession) ? h.queries.activeSession.value : null
    return ToastProvider(h, {
      view: (toastProvider) =>
        h.div.class(
          "grid h-full",
          model.resizing !== null && "cursor-col-resize select-none"
        ).attr(
          "style",
          `grid-template-columns:${model.sidebarVisible ? `${model.sidebarWidth}px` : "0px"} 1fr;grid-template-rows:1fr var(--statusbar-h)`
        ).children(
          // Sidebar
          h.aside.class(
            "relative row-span-1 flex min-h-0 flex-col overflow-hidden border-r border-border bg-bg-sidebar",
            !model.sidebarVisible && "invisible"
          ).attr("aria-label", "Sidebar").children(
            // Title-bar space for the window controls (overlay title bar on macOS).
            h.div.class("h-[38px] shrink-0").attr("data-tauri-drag-region", ""),
            model.loaded &&
              ProjectSwitcher(h, {
                key: "project-switcher",
                props: { activeProjectId: model.activeProjectId },
                onEmit: {
                  Picked: ({ projectId }) => AppMessage.PickedProject({ projectId }),
                  RequestedNewProject: () => AppMessage.RequestedNewProjectSwitcher(),
                  RequestedEditProject: () => AppMessage.RequestedEditProjectSwitcher(),
                  RequestedDeleteProject: () => AppMessage.RequestedDeleteProjectSwitcher()
                }
              }),
            model.loaded
              ? Explorer(h, {
                // One per project: its expanded nodes are a seed, read when it mounts.
                key: `explorer:${model.activeProjectId}`,
                props: { favorites: model.favorites.map(favoriteId), initialExpanded: model.expanded, projectId: model.activeProjectId, projectName: activeProjectName },
                onEmit: {
                  ToggledFavorite: data => AppMessage.ToggledFavorite(data),
                  RequestedDiagram: request => AppMessage.RequestedDiagram(request),
                  RequestedOpenObject: (request) => AppMessage.RequestedOpenObjectExplorer(request),
                  RequestedNewConsole: (request) => AppMessage.RequestedNewConsoleExplorer(request),
                  RequestedNewConnection: () => AppMessage.RequestedNewConnectionExplorer(),
                  RequestedEditConnection: ({ connectionId }) => AppMessage.RequestedEditConnectionExplorer({ connectionId }),
                  ChangedExpanded: ({ expanded }) => AppMessage.ChangedExpandedExplorer({ expanded }),
                  Disconnected: ({ connectionId }) => AppMessage.DisconnectedExplorer({ connectionId }),
                  DeletedConnection: ({ connectionId }) => AppMessage.DeletedConnectionExplorer({ connectionId })
                }
              })
              : null,
            // Resize handle
            h.div.class(
              "absolute inset-y-0 -right-[3px] z-10 w-[6px] cursor-col-resize",
              "after:absolute after:inset-y-0 after:left-[2px] after:w-[2px] after:bg-accent after:opacity-0 after:transition-opacity",
              "hover:after:opacity-60",
              model.resizing !== null && "after:opacity-100"
            ).attrs({ role: "separator", "aria-orientation": "vertical", "aria-label": "Resize sidebar" })
              .on("pointerdown", ({ x }) => AppMessage.PressedSidebarResizer({ x }), { preventDefault: true, capturePointer: true })
              .on("pointermove", ({ x }) => model.resizing === null ? undefined : AppMessage.MovedSidebarResizer({ x }))
              .on("pointerup", AppMessage.ReleasedSidebarResizer())
              .on("pointercancel", AppMessage.ReleasedSidebarResizer())
          ),
          // Workspace
          h.main.class("@container relative grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)_auto] grid-rows-[38px_minmax(0,1fr)] bg-bg").children(
            TabBar(h, {
              tabs: model.tabs,
              activeTabId: model.activeTabId,
              sidebarVisible: model.sidebarVisible,
              queriesVisible: model.queriesVisible,
              running: model.running,
              environmentOf: id => profileOf(id)?.environment?.label,
              colorOf: (id) => profileOf(id)?.color ?? null,
              onSelect: (id) => AppMessage.ClickedTab({ id }),
              onClose: (id) => AppMessage.ClickedCloseTab({ id }),
              onToggleSidebar: AppMessage.ClickedToggleSidebar(),
              onToggleQueries: AppMessage.ClickedToggleQueries(),
              onNewConsole: AppMessage.ClickedNewConsole(),
              onSettings: AppMessage.ClickedSettings(),
              onOpenPalette: AppMessage.ClickedOpenPalette(),
              theme: model.theme,
              onPickTheme: (theme) => AppMessage.PickedTheme({ theme })
            }),
            h.div.class("relative min-h-0 min-w-0").children(
              model.tabs.length === 0
                ? Welcome(h, connections.filter((p) => p.projectId === model.activeProjectId).length)
                : model.tabs.map((tab) => {
                  const isActive = tab.id === model.activeTabId
                  const childKey = `${tab.id}#${model.tabEpochs[tab.id] ?? 0}`
                  const fallback = (failure: AsyncResult.Failure<never, unknown>) => TabFailure(h, tab.id, failure)
                  return h.div
                    .key(tab.id)
                    .class("absolute inset-0 flex flex-col")
                    .attrs({ role: "tabpanel", id: h.id("panel", tab.id), "aria-labelledby": h.id("tab", tab.id) })
                    .attr("hidden", isActive ? undefined : "")
                    .children(
                      tab._tag === "Data"
                        ? DataGrid(h, {
                          key: childKey,
                          fallback,
                          props: {
                            tab, active: isActive, profile: profileOf(tab.connectionId) ?? null,
                            layouts: model.layouts[tab.connectionId]?.[layoutKey(tab)] ?? emptyLayouts
                          },
                          onEmit: {
                            ChangedLayouts: ({ layouts }) => AppMessage.ChangedLayouts({
                              connectionId: tab.connectionId, key: layoutKey(tab), layouts
                            }),
                            RequestedOpenObject: (request) => AppMessage.RequestedOpenObjectTab(request),
                            RequestedNewConsole: (request) => AppMessage.RequestedNewConsoleTab(request)
                          }
                        })
                        : tab._tag === "Diagram"
                        ? DiagramView(h, {
                          key: childKey, fallback,
                          props: { tab, layouts: model.diagrams[tab.connectionId]?.[tab.id] ?? emptyDiagram },
                          onEmit: {
                            ChangedDiagram: ({ layouts }) => AppMessage.ChangedDiagram({ connectionId: tab.connectionId, key: tab.id, layouts }),
                            RequestedOpenObject: request => AppMessage.RequestedOpenObjectTab(request)
                          }
                        })
                        : tab._tag === "Structure"
                        ? StructureView(h, {
                          key: childKey,
                          fallback,
                          props: { tab, active: isActive },
                          onEmit: { RequestedOpenObject: (request) => AppMessage.RequestedOpenObjectTab(request) }
                        })
                        : SqlConsole(h, {
                          key: childKey,
                          fallback,
                          props: { tab, active: isActive, elapsedMs: model.running[tab.id]?.elapsedMs ?? 0 },
                          onEmit: {
                            RequestedSave: ({ sql, history }) => AppMessage.RequestedLibrary({
                              request: { mode: "save", sql, id: history ? "" : tab.queryId ?? "", tabId: history ? "" : tab.id }
                            }),
                            StartedQuery: ({ label, queryId }) => AppMessage.StartedQueryConsole({ tabId: tab.id, queryId, label }),
                            FinishedQuery: () => AppMessage.FinishedQueryConsole({ tabId: tab.id }),
                            ChangedTransaction: ({ status }) => AppMessage.ChangedTransactionConsole({ tabId: tab.id, status }),
                            UpdatedDraft: ({ sql }) => AppMessage.UpdatedDraftConsole({ tabId: tab.id, sql })
                          }
                        })
                    )
                })
            ),
            model.loaded && QueryLibrary(h, {
              key: `library:${model.activeProjectId}:${model.libraryRequest ? "dialog" : "list"}`,
              props: {
                visible: model.queriesVisible, activeTabId: model.activeTabId,
                consoles: model.tabs.filter(tab => tab._tag === "Console"),
                project: model.activeProjectId, library, connections: profiles,
                favorites: model.favorites.filter(t => profiles.some(p => p.id === t.connectionId)),
                request: model.libraryRequest, target: consoleTarget(model, profiles) },
              onEmit: {
                RequestedHide: () => AppMessage.ClickedToggleQueries(),
                SelectedConsole: ({ id }) => AppMessage.ClickedTab({ id }),
                ToggledFavorite: data => AppMessage.ToggledFavorite(data),
                RequestedOpenObject: data => AppMessage.RequestedOpenObjectExplorer(data),
                Changed: data => AppMessage.ChangedLibrary(data),
                Opened: data => AppMessage.OpenedQuery(data),
                Closed: () => AppMessage.ClosedLibrary()
              }
            })
          ),
          model.saveFailed && h.div.class("fixed inset-x-3 bottom-9 z-50 flex items-center justify-center gap-3 rounded-md border border-danger bg-bg-elevated-solid p-2 text-sm text-danger")
            .attr("role", "alert").children("Couldn’t save workspace. Check disk space and folder permissions before closing DataDan.",
              Button(h, { size: "sm" }).on("click", AppMessage.RetrySave()).children("Retry")),
          StatusBar(h, {
            profile: active === undefined ? null : profileOf(active.connectionId) ?? null,
            database: active?.database ?? null,
            session,
            sessionPending: active !== undefined && AsyncResult.isInitial(h.queries.activeSession),
            transaction: active === undefined ? null : model.transactions[active.id] ?? null,
            running: active === undefined ? null : model.running[active.id] ?? null,
            onCancel: active === undefined ? null : AppMessage.ClickedCancelQuery({ tabId: active.id }),
            tabCount: model.tabs.length
          }),
          model.settingsOpen && CliSettings(h, {
            key: "cli-settings", props: {},
            onEmit: { Closed: () => AppMessage.ClosedSettings() }
          }),
          CommandPalette(h, {
            key: "palette",
            props: {
              open: model.paletteOpen,
              queries: library.queries,
              activeProjectId: model.activeProjectId,
              tabs: model.tabs,
              expanded: model.expanded,
              activeTabId: model.activeTabId
            },
            onEmit: {
              RequestedClose: () => AppMessage.RequestedClosePalette(),
              Picked: ({ action }) => AppMessage.PickedPaletteAction({ action })
            }
          }),
          ConnectionEditor(h, {
            key: model.editor.key,
            props: {
              open: model.editor.open,
              initialProfile: model.editor.connectionId === null ? null : profileOf(model.editor.connectionId) ?? null,
              initialProjectId: model.activeProjectId
            },
            onEmit: {
              Saved: ({ profile }) => AppMessage.SavedConnectionEditor({ profile }),
              RequestedClose: () => AppMessage.RequestedCloseConnectionEditor()
            }
          }),
          ProjectEditor(h, {
            key: model.projectEditor.key,
            props: {
              open: model.projectEditor.open,
              initialProject: model.projectEditor.projectId === null
                ? null
                : projects.find((p) => p.id === model.projectEditor.projectId) ?? null
            },
            onEmit: {
              Saved: ({ created, projectId }) => AppMessage.SavedProjectEditor({ projectId, created }),
              RequestedClose: () => AppMessage.RequestedCloseProjectEditor()
            }
          }),
          DeleteProjectDialog(h, {
            key: model.deletingProject.key,
            props: {
              open: model.deletingProject.open,
              project: projects.find((p) => p.id === model.deletingProject.projectId) ?? null,
              queryCount: library.queries.length,
              connectionCount: connections.filter((c) => c.projectId === model.deletingProject.projectId).length
            },
            onEmit: {
              Deleted: ({ projectId }) => AppMessage.DeletedProjectDialog({ projectId }),
              RequestedClose: () => AppMessage.RequestedCloseDeleteProjectDialog()
            }
          }),
          toastProvider.viewport(h.div.class("pointer-events-none fixed bottom-9 right-3 z-50 flex w-80 flex-col gap-2")).children(
            toastProvider.toasts.map((toast) =>
              toastProvider.root({
                element: h.div.class(
                  "material motion-pop pointer-events-auto flex items-start gap-2 rounded-lg px-3 py-2.5 text-sm",
                  "data-[type=error]:border-l-2 data-[type=error]:border-l-danger"
                ),
                toast
              }).children(
                h.span.class("mt-0.5 text-fg-muted").children(Icon(h, toast.type === "error" ? icons.warning : icons.check, { size: 14 })),
                h.div.class("flex-1").children(
                  toastProvider.title({ element: h.p.class("font-medium"), toast }).children(toast.title ?? ""),
                  toast.description !== undefined &&
                    toastProvider.description({ element: h.p.class("text-xs text-fg-muted"), toast }).children(toast.description)
                ),
                toastProvider.close({ element: h.button.class("text-fg-subtle hover:text-fg").attr("aria-label", "Dismiss"), toast })
                  .children(Icon(h, icons.close, { size: 14 }))
              )
            )
          )
        )
    })
  }
})

// ---------------------------------------------------------------------------
// Workspace changes (pure)
// ---------------------------------------------------------------------------

function openObject(
  model: AppModel,
  request: { readonly target: typeof OpenObjectRequest.target.Type; readonly view: "data" | "structure"; readonly where: string }
): AppModel {
  return openTab(model, request.view === "data" ? dataTab(request.target, request.where) : structureTab(request.target))
}

function newConsoleOn(model: AppModel, connectionId: string, database: string, sql: string): AppModel {
  // Numbered across projects, so a console keeps its id when its connection moves.
  return openTab(model, consoleTab(nextConsoleNumber(allTabs(model)), connectionId, database, sql))
}

function newConsole(model: AppModel, connections: ReadonlyArray<ConnectionProfile>): AppModel {
  const target = consoleTarget(model, connections)
  return target === null ? openEditor(model, null) : newConsoleOn(model, target.connectionId, target.database, "")
}

function closeTabAndState(model: AppModel, id: string): AppModel {
  const { [id]: _running, ...running } = model.running
  const { [id]: _transaction, ...transactions } = model.transactions
  return { ...closeTab(model, id), running, transactions }
}

/** What a tab shows if its component fails: the cause, and a way to start it again. */
const TabFailure = AppDef.fragment((h, tabId: string, failure: AsyncResult.Failure<never, unknown>) =>
  h.div.class("flex h-full flex-col items-center justify-center gap-3 p-8").attr("role", "alert").children(
    h.p.class("flex items-center gap-1.5 text-sm font-medium text-danger").children(Icon(h, icons.warning, { size: 15 }), "This tab stopped working"),
    h.pre.class("selectable max-h-64 max-w-3xl overflow-auto rounded-md bg-bg-subtle p-3 font-mono text-2xs text-fg-muted")
      .children(Cause.pretty(failure.cause)),
    Button(h, {}).on("click", AppMessage.ClickedReloadTab({ tabId })).children(Icon(h, icons.refresh, { size: 13 }), "Reload tab")
  )
)

const socials = [
  { href: "https://x.com/dantechceo", icon: brands.x, label: "X" },
  { href: "https://www.instagram.com/dantechceo", icon: brands.instagram, label: "Instagram" },
  { href: "https://www.youtube.com/@dantechceo", icon: brands.youtube, label: "YouTube" }
]

const Welcome = AppDef.fragment((h, connectionCount: number) =>
  h.div.class("flex h-full flex-col items-center justify-center gap-6 p-8 text-center").children(
    h.div.class("flex flex-col items-center gap-3").children(
      h.img.class("size-24 select-none").attr("src", logoUrl).attr("alt", "").attr("draggable", "false"),
      h.div.class("flex flex-col items-center gap-0.5").children(
        h.h1.class("text-lg font-semibold").children("DataDan"),
        h.p.class("text-xs text-fg-subtle").children("by Dan Zabrotski")
      ),
      h.p.class("max-w-sm text-sm text-fg-muted").children(
        connectionCount === 0
          ? "Add a PostgreSQL connection to browse its schemas, data and run SQL."
          : "Open a table from the sidebar, or start a SQL console."
      )
    ),
    h.div.class("flex gap-2").children(
      // With no connection yet, adding one is the only next step; after that a console is.
      connectionCount > 0 &&
        Button(h, { variant: "primary" }).on("click", AppMessage.ClickedNewConsole()).children(
          Icon(h, icons.newConsole, { size: 14 }),
          "New console"
        ),
      Button(h, { variant: connectionCount === 0 ? "primary" : "secondary" })
        .on("click", AppMessage.RequestedNewConnectionExplorer())
        .children(Icon(h, icons.add, { size: 14 }), "New connection"),
      Button(h, {}).on("click", AppMessage.ClickedOpenPalette()).children(Icon(h, icons.search, { size: 14 }), "Search")
    ),
    h.dl.class("grid grid-cols-[auto_auto] gap-x-4 gap-y-1.5 text-xs text-fg-muted").children(
      [["⌘K", "Search objects and actions"], ["⌘N", "New connection"], ["⌘T", "New console"], ["⌘↵", "Run statement"], ["⌘W", "Close tab"], ["⌘B", "Toggle sidebar"]]
        .flatMap(([keys, label]) => [
          h.dt.key(`k-${keys}`).class("text-right").children(Kbd(h, keys!)),
          h.dd.key(`d-${keys}`).class("text-left").children(label!)
        ])
    ),
    h.nav.class("flex items-center gap-1 text-fg-subtle").attr("aria-label", "Dan Zabrotski on social media").children(
      socials.map(({ href, icon, label }) =>
        h.a.key(label)
          .class("rounded-md p-1.5 transition-colors hover:bg-bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent")
          .attr("href", href).attr("target", "_blank").attr("rel", "noreferrer").attr("title", label)
          .children(Icon(h, icon, { size: 15, label }))
      )
    )
  )
)

export const App = AppNoDeps.pipe(
  Component.provide(Layer.mergeAll(
    LoadWorkspace.layer,
    SaveWorkspace.layer,
    CancelQuery.layer,
    CloseConsoleConnection.layer,
    ListConnections.layer,
    ListProjects.layer,
    OpenSession.layer
  ))
)
