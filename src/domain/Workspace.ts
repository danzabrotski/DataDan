/**
 * The workspace: layout and, per project, open tabs, saved to workspace.json
 * (through the backend, which keeps it opaque) and restored on launch. It never holds a secret; console drafts
 * are SQL text the user typed.
 */
import { Diagrams } from "./Diagram.ts"
import { Layouts } from "./Layout.ts"
import { Libraries } from "./Library.ts"
import { Schema } from "effect"
import { ObjectKind } from "./Catalog.ts"
import { DEFAULT_PROJECT_ID } from "./Project.ts"

export const Theme = Schema.Literals(["system", "light", "dark"])
export type Theme = typeof Theme.Type

/** An object in a database, as the explorer, the palette and the grid name it. */
export const ObjectTarget = Schema.Struct({
  connectionId: Schema.String,
  database: Schema.String,
  schema: Schema.String,
  name: Schema.String,
  kind: ObjectKind,
  signature: Schema.NullOr(Schema.String)
})
export type ObjectTarget = typeof ObjectTarget.Type

export const ObjectView = Schema.Literals(["data", "structure"])
export type ObjectView = typeof ObjectView.Type

export const DataTab = Schema.TaggedStruct("Data", {
  id: Schema.String,
  connectionId: Schema.String,
  database: Schema.String,
  schema: Schema.String,
  name: Schema.String,
  kind: ObjectKind,
  /** A condition the tab opens with, e.g. from following a foreign key. */
  initialWhere: Schema.String
})
export type DataTab = typeof DataTab.Type

export const StructureTab = Schema.TaggedStruct("Structure", {
  id: Schema.String,
  connectionId: Schema.String,
  database: Schema.String,
  schema: Schema.String,
  name: Schema.String,
  kind: ObjectKind,
  signature: Schema.NullOr(Schema.String)
})
export type StructureTab = typeof StructureTab.Type

export const ConsoleTab = Schema.TaggedStruct("Console", {
  id: Schema.String,
  connectionId: Schema.String,
  database: Schema.String,
  queryId: Schema.optionalKey(Schema.String),
  title: Schema.String,
  /** The editor's text when last saved. */
  sql: Schema.String
})
export type ConsoleTab = typeof ConsoleTab.Type

export const DiagramTarget = {
  connectionId: Schema.String,
  database: Schema.String,
  schema: Schema.String,
  focus: Schema.NullOr(Schema.String)
}
export const DiagramTab = Schema.TaggedStruct("Diagram", { id: Schema.String, ...DiagramTarget })
export type DiagramTab = typeof DiagramTab.Type

export const WorkspaceTab = Schema.Union([DataTab, StructureTab, ConsoleTab, DiagramTab])
export type WorkspaceTab = typeof WorkspaceTab.Type

/** What each project remembers: its open tabs, the active one and the expanded explorer nodes. */
export const ProjectWorkspace = Schema.Struct({
  tabs: Schema.Array(WorkspaceTab),
  activeTabId: Schema.NullOr(Schema.String),
  /** Expanded explorer nodes. */
  expanded: Schema.Array(Schema.String)
})
export type ProjectWorkspace = typeof ProjectWorkspace.Type

export const emptyProjectWorkspace: ProjectWorkspace = { tabs: [], activeTabId: null, expanded: [] }

/** workspace.json as 0.2 writes it: the layout is global, tabs are per project. */
export const WorkspaceState = Schema.Struct({
  version: Schema.Literal(2),
  favorites: Schema.optionalKey(Schema.Array(ObjectTarget)),
  diagrams: Schema.optionalKey(Diagrams),
  layouts: Schema.optionalKey(Layouts),
  libraries: Schema.optionalKey(Libraries),
  activeProjectId: Schema.String,
  theme: Theme,
  sidebarWidth: Schema.Number,
  sidebarVisible: Schema.Boolean,
  queriesVisible: Schema.optionalKey(Schema.Boolean),
  projects: Schema.Record(Schema.String, ProjectWorkspace)
})
export type WorkspaceState = typeof WorkspaceState.Type

/** workspace.json as 0.1 wrote it: one set of tabs. */
export const WorkspaceStateV1 = Schema.Struct({
  version: Schema.Literal(1),
  tabs: Schema.Array(WorkspaceTab),
  activeTabId: Schema.NullOr(Schema.String),
  sidebarWidth: Schema.Number,
  sidebarVisible: Schema.Boolean,
  theme: Theme,
  expanded: Schema.Array(Schema.String)
})
export type WorkspaceStateV1 = typeof WorkspaceStateV1.Type

/** Every 0.1 tab belongs to the Default project (where the backend put every 0.1 connection). */
export const migrateWorkspaceV1 = (v1: WorkspaceStateV1): WorkspaceState => ({
  version: 2,
  activeProjectId: DEFAULT_PROJECT_ID,
  theme: v1.theme,
  sidebarWidth: v1.sidebarWidth,
  sidebarVisible: v1.sidebarVisible,
  projects: { [DEFAULT_PROJECT_ID]: { tabs: v1.tabs, activeTabId: v1.activeTabId, expanded: v1.expanded } }
})

const decodeV2 = Schema.decodeUnknownOption(WorkspaceState)
const decodeV1 = Schema.decodeUnknownOption(WorkspaceStateV1)

/** Decodes a saved workspace of either version as version 2; null when it is missing or unreadable. */
export const decodeWorkspace = (raw: unknown): WorkspaceState | null => {
  const v2 = decodeV2(raw)
  if (v2._tag === "Some") return v2.value
  const v1 = decodeV1(raw)
  return v1._tag === "Some" ? migrateWorkspaceV1(v1.value) : null
}

export const defaultSidebarWidth = 272
export const minSidebarWidth = 200
export const maxSidebarWidth = 520

export const tabTitle = (tab: WorkspaceTab): string => {
  switch (tab._tag) {
    case "Diagram":
      return `Diagram · ${tab.focus ?? tab.schema}`
    case "Data":
      return tab.name
    case "Structure":
      return tab.name
    case "Console":
      return tab.title
  }
}
