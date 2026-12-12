import { Schema } from "effect"
import type { DataTab } from "./Workspace.ts"

const SortKey = Schema.Struct({ column: Schema.String, direction: Schema.Literals(["asc", "desc"]) })
export const Layout = Schema.Struct({
  sort: Schema.Array(SortKey),
  quickFilters: Schema.Record(Schema.String, Schema.String),
  showFilters: Schema.Boolean,
  where: Schema.String,
  order: Schema.Array(Schema.String),
  hidden: Schema.Array(Schema.String),
  pinned: Schema.Array(Schema.String),
  widths: Schema.Record(Schema.String, Schema.Number)
})
export type Layout = typeof Layout.Type
export const NamedView = Schema.Struct({ name: Schema.String, layout: Layout })
export const TableLayouts = Schema.Struct({
  current: Layout, views: Schema.Array(NamedView)
})
export type TableLayouts = typeof TableLayouts.Type
export const Layouts = Schema.Record(Schema.String, Schema.Record(Schema.String, TableLayouts))

export const layoutKey = (tab: DataTab) => JSON.stringify([tab.database, tab.schema, tab.name, tab.kind])
export const defaults: Layout = {
  sort: [], quickFilters: {}, showFilters: false, where: "", order: [], hidden: [], pinned: [], widths: {}
}
export const emptyLayouts: TableLayouts = { current: defaults, views: [] }

// Explicit allowlist. The rest of the grid model includes edit drafts and selection.
export const captureLayout = ({ sort, quickFilters, showFilters, where, order, hidden, pinned, widths }: Layout): Layout =>
  ({ sort, quickFilters, showFilters, where, order, hidden, pinned, widths })

export const initialLayout = (tab: DataTab, saved?: TableLayouts): TableLayouts =>
  tab.initialWhere ? { current: { ...defaults, where: tab.initialWhere }, views: [] } : saved ?? emptyLayouts

export const reconcileLayout = (layout: Layout, columns: ReadonlyArray<string>): Layout => {
  const valid = new Set(columns)
  const keep = (name: string) => valid.has(name)
  const hidden = layout.hidden.filter(keep)
  return {
    ...captureLayout(layout),
    sort: layout.sort.filter(k => keep(k.column)),
    order: layout.order.filter(keep),
    hidden: columns.every(name => hidden.includes(name)) ? [] : hidden,
    pinned: layout.pinned.filter(keep),
    widths: Object.fromEntries(Object.entries(layout.widths).filter(([name]) => keep(name))),
    quickFilters: Object.fromEntries(Object.entries(layout.quickFilters).filter(([name]) => keep(name)))
  }
}
