import type { DiagramLayouts, Layout, Point } from "#domain/Diagram"
import type { DiagramCatalog } from "#domain/Catalog"
import type { DiagramTab } from "#domain/Workspace"
import { arrange, bounds, graphOf, height, label, navigation, width, type Edge } from "./model.ts"
import { describe, draw, exportSvg, svg } from "./svg.ts"

function option(text: string, value: string) {
  const el = document.createElement("option")
  el.value = value
  el.textContent = text
  return el
}

function control<K extends "input" | "select" | "button">(tag: K, title: string) {
  const el = document.createElement(tag)
  el.title = title
  el.setAttribute("aria-label", title)
  return el
}
function button(title: string, run: () => void, text = title) {
  const el = control("button", title)
  el.textContent = text
  el.onclick = run
  return el
}

export function attachDiagram(node: HTMLElement, tab: DiagramTab, catalog: DiagramCatalog, initial: DiagramLayouts, actions: {
  change(layouts: DiagramLayouts): void
  open(request: ReturnType<typeof navigation>): void
  refresh(layout: Layout): void
  export(svg: string): void
}) {
  const saved = initial.current
  let named = initial.named
  const graph = graphOf(catalog, tab)
  let positions = arrange(graph, saved ?? undefined)
  let viewport = saved?.viewport ?? { x: 0, y: 0, zoom: 1 }
  const snapshot = (): Layout => ({ positions: { ...positions }, viewport, initial: [...graph.initial] })
  const changed = () => {
    layouts.value = ""
    actions.change({ named, current: snapshot() })
  }
  let selected = graph.focus && positions[graph.focus] ? graph.focus : Object.keys(positions)[0]
  let edge: Edge | undefined
  const bar = document.createElement("div")
  const inspector = document.createElement("div")
  const info = document.createElement("div")
  info.setAttribute("role", "status")
  const search = control("input", "Search tables or columns")
  search.type = "search"
  search.placeholder = "Find table or column"
  const tables = control("select", "Tables")
  const links = control("select", "Relationships")
  let listedPositions: typeof positions | undefined
  const scale = document.createElement("span")
  const canvas = svg("svg", { width: "100%", height: "100%", tabindex: 0, "aria-label": "Table diagram" })
  const layer = svg("g")
  canvas.append(layer)
  let drawing: ReturnType<typeof draw>
  const size = () => ({ w: canvas.clientWidth || 800, h: canvas.clientHeight || 500 })
  function transform() {
    layer.setAttribute("transform", `translate(${viewport.x} ${viewport.y}) scale(${viewport.zoom})`)
    scale.textContent = Math.round(viewport.zoom * 100) + "%"
  }
  function fit(scope = positions) {
    const { w, h } = size()
    const b = bounds(graph, scope)
    const zoom = Math.min(1, w / b.width, h / b.height)
    viewport = { x: (w - b.width * zoom) / 2 - b.x * zoom, y: (h - b.height * zoom) / 2 - b.y * zoom, zoom }
    transform()
  }
  function zoomBy(factor: number, x = size().w / 2, y = size().h / 2) {
    const zoom = Math.min(4, Math.max(0.005, viewport.zoom * factor))
    viewport = { x: x - (x - viewport.x) * zoom / viewport.zoom, y: y - (y - viewport.y) * zoom / viewport.zoom, zoom }
    transform()
    changed()
  }
  function center(id: string) {
    const t = graph.tables.get(id)!, p = positions[id]!
    const { w, h } = size()
    const zoom = Math.max(viewport.zoom, 0.9)
    viewport = { x: w / 2 - (p.x + width(t) / 2) * zoom, y: h / 2 - (p.y + height(t) / 2) * zoom, zoom }
    transform()
  }
  function choices() {
    const term = search.value.trim().toLowerCase()
    const matches: HTMLOptionElement[] = []
    for (const [id, t] of graph.tables) {
      if (!positions[id] && !term) continue
      if (!label(t).toLowerCase().includes(term) && !t.columns.some(c => c.name.toLowerCase().includes(term))) continue
      if (matches.length < 50 || id === selected) matches.push(option(label(t) + (positions[id] ? "" : " · Add"), id))
    }
    if (matches.length >= 50) {
      const hint = option("Refine search for more…", "")
      hint.disabled = true
      matches.push(hint)
    }
    if (!matches.length) matches.push(option("No matches", ""))
    tables.replaceChildren(...matches)
    tables.selectedIndex = 0
    if (!term && selected) tables.value = selected
  }
  function choose(id: string) {
    if (!id) return
    if (!positions[id]) positions = arrange(graph, snapshot(), [id])
    selected = id
    edge = undefined
    search.value = ""
    center(id)
    render()
    changed()
  }
  search.addEventListener("input", choices)
  search.onkeydown = e => { if (e.key === "Enter") choose(tables.value) }
  tables.onchange = () => choose(tables.value)
  links.onchange = () => {
    edge = links.value ? graph.edges[Number(links.value)] : undefined
    if (edge) {
      selected = edge.from
      fit({ [edge.from]: positions[edge.from]!, [edge.to]: positions[edge.to]! })
      changed()
    }
    render()
  }
  const data = button("Open Data", () => actions.open(navigation(tab, graph.tables.get(selected!)!, "data")), "Data")
  const structure = button("Open Structure", () => actions.open(navigation(tab, graph.tables.get(selected!)!, "structure")), "Structure")
  const expand = button("Expand neighbours", () => {
    positions = arrange(graph, snapshot(), graph.neighbours.get(selected!))
    render()
    fit()
    changed()
  })
  const hide = button("Hide table", () => {
    positions = { ...positions }
    delete positions[selected!]
    selected = Object.keys(positions)[0]
    edge = undefined
    render()
    changed()
  })
  const reset = button("Reset diagram", () => {
    positions = arrange(graph)
    selected = Object.keys(positions)[0]
    edge = undefined
    render()
    fit()
    changed()
  }, "Reset")
  const download = button("Export SVG", () => actions.export(exportSvg(graph, positions)))
  function render() {
    drawing = draw(graph, positions, selected, edge)
    layer.replaceChildren(drawing.scene)
    choices()
    if (listedPositions !== positions) {
      listedPositions = positions
      links.replaceChildren(option("Relationships", ""))
      graph.edges.forEach((e, i) => {
        if (positions[e.from] && positions[e.to]) links.add(option(describe(e), String(i)))
      })
      links.disabled = links.length < 2
    }
    links.value = edge ? String(graph.edges.indexOf(edge)) : ""
    const t = selected ? graph.tables.get(selected) : undefined
    data.disabled = !t?.accessible
    structure.disabled = hide.disabled = download.disabled = !t
    const count = selected ? [...graph.neighbours.get(selected)!].filter(id => !positions[id]).length : 0
    expand.disabled = !count
    expand.textContent = count ? `Expand (${count})` : "Expand"
    info.textContent = edge ? describe(edge)
      : t ? `${label(t)} · ${Object.keys(positions).length} tables · ${links.length - 1} relationships${t.accessible ? "" : " · No permission to read data"}`
      : graph.initial.size ? "All tables hidden. Reset the diagram or search to add a table."
      : tab.focus ? "Table removed or unavailable." : "No tables in this schema."
  }

  const layouts = control("select", "Saved layouts")
  const name = control("input", "Layout name")
  name.placeholder = "Layout name"
  function list() {
    layouts.replaceChildren(option("Layouts", ""))
    for (const key of Object.keys(named)) layouts.add(option(key, key))
  }
  const save = button("Save layout", () => {
    const key = name.value.trim()
    if (!key) {
      name.focus()
      info.textContent = "Enter a layout name."
      return
    }
    named = { ...named, [key]: snapshot() }
    changed()
    list()
    layouts.value = key
    info.textContent = `Saved layout “${key}”.`
  }, "Save")
  layouts.onchange = () => {
    const layout = named[layouts.value]
    if (!layout) return
    positions = arrange(graph, layout)
    viewport = layout.viewport
    selected = Object.keys(positions)[0]
    edge = undefined
    const key = layouts.value
    name.value = key
    render()
    transform()
    changed()
    layouts.value = key
  }
  bar.append(search, tables, button("Go to table", () => choose(tables.value), "Go"),
    button("Zoom out", () => zoomBy(0.8), "−"), scale, button("Zoom in", () => zoomBy(1.25), "+"),
    button("Fit", () => { fit(); changed() }), reset, button("Refresh", () => actions.refresh(snapshot())), download)
  inspector.append(links, data, structure, expand, hide, layouts, name, save)
  node.replaceChildren(bar, inspector, canvas, info)
  render()
  list()
  if (saved) transform()
  else fit()

  let drag: { id?: string, x: number, y: number, start: Point, pointer: number } | undefined
  canvas.onpointerdown = e => {
    if (e.button !== 0 || !(e.target instanceof Element)) return
    const index = e.target.closest("[data-edge]")?.getAttribute("data-edge")
    if (index) {
      edge = graph.edges[Number(index)]
      selected = edge?.from
      render()
      return
    }
    const id = e.target.closest("[data-card]")?.getAttribute("data-card")
    canvas.setPointerCapture(e.pointerId)
    drag = { x: e.clientX, y: e.clientY, pointer: e.pointerId, ...(id ? { id, start: positions[id]! } : { start: viewport }) }
    if (id && (id !== selected || edge)) {
      selected = id
      edge = undefined
      render()
    }
  }
  canvas.onpointermove = e => {
    if (!drag || e.pointerId !== drag.pointer) return
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y
    if (drag.id) {
      const p = { x: drag.start.x + dx / viewport.zoom, y: drag.start.y + dy / viewport.zoom }
      positions[drag.id] = p
      drawing.move(drag.id, p)
    } else {
      viewport = { ...viewport, x: drag.start.x + dx, y: drag.start.y + dy }
      transform()
    }
  }
  canvas.onlostpointercapture = () => {
    drag = undefined
    changed()
  }
  canvas.onwheel = e => {
    e.preventDefault()
    const rect = canvas.getBoundingClientRect()
    zoomBy(Math.exp(-e.deltaY * 0.002), e.clientX - rect.left, e.clientY - rect.top)
  }
  canvas.onkeydown = e => {
    if (!["ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp"].includes(e.key)) return
    e.preventDefault()
    viewport = { ...viewport, x: viewport.x + (e.key === "ArrowLeft" ? 48 : e.key === "ArrowRight" ? -48 : 0),
      y: viewport.y + (e.key === "ArrowUp" ? 48 : e.key === "ArrowDown" ? -48 : 0) }
    transform()
    changed()
  }
  return () => node.replaceChildren()
}
