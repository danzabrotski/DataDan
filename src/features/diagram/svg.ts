import type { Layout, Point } from "#domain/Diagram"
import { bounds, height, label, rowHeight, width, type Graph, type Edge } from "./model.ts"

export function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, text?: string) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value))
  if (text !== undefined) node.textContent = text
  return node
}

export const describe = ({ fk, pairs }: Edge) =>
  `${fk.schema}.${fk.table} → ${fk.refSchema}.${fk.refTable} · ${fk.name} · ${pairs.map(([a, b]) => a + " → " + b).join(", ")}`

function route(graph: Graph, positions: Layout["positions"], e: Edge) {
  const a = positions[e.from]!, b = positions[e.to]!
  const source = graph.tables.get(e.from)!, target = graph.tables.get(e.to)!
  const anchor = (p: Point, table: typeof source, column: string | undefined) =>
    p.y + 48 + rowHeight * table.columns.findIndex(c => c.name === column)
  const y = anchor(a, source, e.fk.columns[0])
  const end = anchor(b, target, e.fk.refColumns[0])
  const offset = e.lane * 16
  const side = a.x + width(source) <= b.x ? 1 : b.x + width(target) <= a.x ? -1 : 0
  const x = a.x + (side < 0 ? 0 : width(source))
  const dest = b.x + (side > 0 ? 0 : width(target))
  const reach = side ? Math.abs(dest - x) / 2 : 56 + offset
  const bend = side ? offset : e.from === e.to && y === end ? 22 : 0
  const path = `M${x} ${y} C${x + (side || 1) * reach} ${y - bend} ${dest - (side || -1) * reach} ${end + (side ? -bend : bend)} ${dest} ${end}`
  return { path, dest, end, side }
}

export function draw(graph: Graph, positions: Layout["positions"], selected: string | undefined, edge?: Edge) {
  const scene = svg("g", { "font-family": "monospace", "font-size": 12, fill: "var(--fg)" })
  const cards = new Map<string, SVGGElement>()
  const paths = new Map<Edge, SVGGElement>()
  function moveLink(e: Edge) {
    const group = paths.get(e)!
    const { path, dest, end, side } = route(graph, positions, e)
    for (const child of group.querySelectorAll("path")) child.setAttribute("d", path)
    group.lastElementChild!.setAttribute("transform", `translate(${dest} ${end}) scale(${side === 1 ? 1 : -1} 1)`)
  }
  graph.edges.forEach((e, index) => {
    if (!positions[e.from] || !positions[e.to]) return
    const color = e === edge ? "var(--accent)" : "var(--fg-subtle)"
    const group = svg("g", { "data-edge": index, cursor: "pointer", fill: "none" })
    group.append(svg("title", {}, describe(e)),
      svg("path", { stroke: "transparent", "stroke-width": 14 }),
      svg("path", { stroke: color, "stroke-width": e === edge ? 3 : 1.5 }),
      svg("polygon", { points: "0,0 -9,-5 -9,5", fill: color }))
    paths.set(e, group)
    moveLink(e)
    scene.append(group)
  })
  if (edge && paths.has(edge)) scene.append(paths.get(edge)!)
  for (const [id, p] of Object.entries(positions)) {
    const t = graph.tables.get(id)!
    const active = selected === id || edge?.from === id || edge?.to === id
    const w = width(t)
    const card = svg("g", { "data-card": id, transform: `translate(${p.x} ${p.y})`, cursor: "move" })
    cards.set(id, card)
    card.append(
      svg("rect", { width: w, height: height(t), rx: 8, fill: "var(--bg)", stroke: active ? "var(--accent)" : "var(--border-strong)", "stroke-width": active ? 2 : 1 }),
      svg("rect", { x: 1, y: 1, width: w - 2, height: 33, rx: 7, fill: active ? "var(--accent-soft)" : "var(--bg-muted)" }),
      svg("text", { x: 12, y: 22, "font-weight": 700, "font-size": 13 }, label(t))
    )
    if (!t.accessible) card.append(svg("text", { x: w - 12, y: 22, "text-anchor": "end", fill: "var(--fg-muted)" }, "No SELECT"))
    t.columns.forEach((c, i) => {
      const y = 52 + i * rowHeight
      const keys = [t.primaryKey.includes(c.name) && "PK", graph.foreign.get(id)!.has(c.name) && "FK"].filter(Boolean)
      if ((edge?.from === id && edge.fk.columns.includes(c.name)) || (edge?.to === id && edge.fk.refColumns.includes(c.name))) {
        card.append(svg("rect", { x: 1, y: y - 15, width: w - 2, height: rowHeight, fill: "var(--accent-soft)" }))
      }
      card.append(svg("text", { x: 12, y, fill: "var(--accent)", "font-weight": 700, "font-size": 11 }, keys.join(" ")),
        svg("text", { x: 54, y }, c.name),
        svg("text", { x: w - 12, y, "text-anchor": "end", fill: "var(--fg-muted)" }, c.dataType))
    })
    scene.append(card)
  }
  return {
    scene,
    move(id: string, p: Point) {
      cards.get(id)!.setAttribute("transform", `translate(${p.x} ${p.y})`)
      for (const e of paths.keys()) if (e.from === id || e.to === id) moveLink(e)
    }
  }
}

/** Serialize a fresh scene with its own bounds and palette, independent of app CSS and zoom. */
export function exportSvg(graph: Graph, positions: Layout["positions"]) {
  const b = bounds(graph, positions)
  const root = svg("svg", { width: b.width, height: b.height, viewBox: `${b.x} ${b.y} ${b.width} ${b.height}` })
  root.append(svg("rect", { ...b, fill: "#fafbfc" }), draw(graph, positions, undefined).scene)
  const palette: Record<string, string> = {
    fg: "#172133", "fg-muted": "#475569", "fg-subtle": "#64748b", bg: "#fff",
    "bg-muted": "#edf1f6", accent: "#255ac0", "border-strong": "#a6b2c3"
  }
  for (const el of root.querySelectorAll("[fill],[stroke]")) {
    for (const attr of ["fill", "stroke"]) {
      const value = el.getAttribute(attr)
      if (value?.startsWith("var(")) el.setAttribute(attr, palette[value.slice(6, -1)]!)
    }
  }
  return new XMLSerializer().serializeToString(root)
}
