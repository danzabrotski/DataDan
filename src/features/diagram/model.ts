import type { Layout, Point } from "#domain/Diagram"
import type { DiagramCatalog, DiagramTable } from "#domain/Catalog"
import type { DiagramTab, ObjectView } from "#domain/Workspace"

export const tableId = (schema: string, name: string) => JSON.stringify([schema, name])
export const label = (table: DiagramTable) => `${table.schema}.${table.name}`
export const navigation = (tab: DiagramTab, table: DiagramTable, view: ObjectView) => ({
  view, where: "",
  target: {
    connectionId: tab.connectionId, database: tab.database, schema: table.schema,
    name: table.name, kind: table.kind, signature: null
  }
})

export function graphOf(catalog: DiagramCatalog, tab: DiagramTab) {
  const tables = new Map(catalog.tables.map(t => [tableId(t.schema, t.name), t]))
  const neighbours = new Map([...tables.keys()].map(id => [id, new Set<string>()]))
  const foreign = new Map([...tables.keys()].map(id => [id, new Set<string>()]))
  const lanes = new Map<string, number>()
  const edges = catalog.foreignKeys.flatMap(fk => {
    const from = tableId(fk.schema, fk.table)
    const to = tableId(fk.refSchema, fk.refTable)
    if (!tables.has(from) || !tables.has(to)) return []
    if (from !== to) {
      neighbours.get(from)!.add(to)
      neighbours.get(to)!.add(from)
    }
    for (const column of fk.columns) foreign.get(from)!.add(column)
    const key = JSON.stringify([from, to].sort())
    const lane = lanes.get(key) ?? 0
    lanes.set(key, lane + 1)
    return [{ from, to, fk, lane, pairs: fk.columns.map((name, i) => [name, fk.refColumns[i]!] as const) }]
  })
  const focus = tab.focus === null ? null : tableId(tab.schema, tab.focus)
  const initial = new Set<string>()
  for (const [id, t] of tables) {
    if (focus === null ? t.schema === tab.schema : id === focus) initial.add(id)
  }
  // Include both ends of cross-schema relationships, but only one hop.
  for (const id of [...initial]) for (const other of neighbours.get(id)!) initial.add(other)
  return { tables, neighbours, foreign, edges, initial, focus }
}
export type Graph = ReturnType<typeof graphOf>
export type Edge = Graph["edges"][number]

export const rowHeight = 23
export const height = (t: DiagramTable) => 44 + rowHeight * t.columns.length
export function width(t: DiagramTable) {
  let w = Math.max(290, label(t).length * 8 + 90)
  for (const c of t.columns) w = Math.max(w, (c.name.length + c.dataType.length) * 7.5 + 90)
  return w
}

export function bounds(graph: Graph, positions: Layout["positions"]) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const [id, p] of Object.entries(positions)) {
    const table = graph.tables.get(id)!
    left = Math.min(left, p.x)
    top = Math.min(top, p.y)
    right = Math.max(right, p.x + width(table))
    bottom = Math.max(bottom, p.y + height(table))
  }
  if (!Number.isFinite(left)) return { x: 0, y: 0, width: 1, height: 1 }
  const extra = graph.edges.reduce((n, e) =>
    positions[e.from] && positions[e.to] ? Math.max(n, e.lane * 16) : n, 0)
  return {
    x: left - 70 - extra, y: top - 32 - extra,
    width: right - left + 140 + extra * 2, height: bottom - top + 64 + extra * 2
  }
}

/** Keep surviving coordinates. Add new tables in rows below any manual placement. */
export function arrange(graph: Graph, saved?: Layout, add: Iterable<string> = []) {
  const positions: Record<string, Point> = {}
  const known = new Set(saved?.initial)
  for (const [id, p] of Object.entries(saved?.positions ?? {})) if (graph.tables.has(id)) positions[id] = p
  const pending = new Set([...graph.initial].filter(id => !known.has(id)))
  for (const id of add) pending.add(id)
  const ids = [...pending].filter(id => !positions[id] && graph.tables.has(id))
  const cols = Math.ceil(Math.sqrt(ids.length))
  let x = 0, y = 0, next = 0
  for (const [id, p] of Object.entries(positions)) y = Math.max(y, p.y + height(graph.tables.get(id)!) + 64)
  ids.forEach((id, i) => {
    const t = graph.tables.get(id)!
    positions[id] = { x, y }
    x += width(t) + 128
    next = Math.max(next, y + height(t) + 64)
    if ((i + 1) % cols === 0) {
      x = 0
      y = next
    }
  })
  return positions
}
