/**
 * The workspace: open tabs and layout, saved to workspace.json (through the
 * backend) and restored on launch. It never holds a secret; console drafts
 * are SQL text the user typed.
 */
import { Schema } from "effect"
import { ObjectKind } from "./Catalog.ts"

export const Theme = Schema.Literals(["system", "light", "dark"])
export type Theme = typeof Theme.Type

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
  title: Schema.String,
  /** The editor's text when last saved. */
  sql: Schema.String
})
export type ConsoleTab = typeof ConsoleTab.Type

export const WorkspaceTab = Schema.Union([DataTab, StructureTab, ConsoleTab])
export type WorkspaceTab = typeof WorkspaceTab.Type

export const WorkspaceState = Schema.Struct({
  version: Schema.Literal(1),
  tabs: Schema.Array(WorkspaceTab),
  activeTabId: Schema.NullOr(Schema.String),
  sidebarWidth: Schema.Number,
  sidebarVisible: Schema.Boolean,
  theme: Theme,
  /** Expanded explorer nodes. */
  expanded: Schema.Array(Schema.String)
})
export type WorkspaceState = typeof WorkspaceState.Type

export const defaultSidebarWidth = 272
export const minSidebarWidth = 200
export const maxSidebarWidth = 520

export const tabTitle = (tab: WorkspaceTab): string => {
  switch (tab._tag) {
    case "Data":
      return tab.name
    case "Structure":
      return tab.name
    case "Console":
      return tab.title
  }
}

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
