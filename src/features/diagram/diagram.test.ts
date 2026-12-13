// @vitest-environment happy-dom
import { expect, it, vi } from "vitest"
import { Effect, Fiber, Layer, Schema } from "effect"
import { BrowserHost } from "effect/ui/html"
import { decodeWorkspace } from "#domain/Workspace"
import { DiagramLayouts } from "#domain/Diagram"
import { App } from "../../App.ts"
import type { DiagramCatalog, DiagramTable } from "#domain/Catalog"
import type { DiagramTab } from "#domain/Workspace"
import { Backend, backendError } from "#services/Backend"
import { makeMemoryBackend } from "#services/BackendMemory"
import { demoTables } from "#services/demoData"
import { Clipboard, FileDialogs } from "#services/Platform"
import { arrange, graphOf, navigation, tableId } from "./model.ts"
import { exportSvg } from "./svg.ts"

const tab: DiagramTab = {
  _tag: "Diagram", id: "diagram:test", connectionId: "demo-local", database: "sample", schema: "public", focus: null
}
const table = (schema: string, name: string): DiagramTable => ({
  schema, name, accessible: true, kind: "table", primaryKey: ["id"],
  columns: ["id", "parent"].map(name => ({ name, dataType: "integer" }))
})
const fk = {
  schema: "public", table: "a", name: "fk", refSchema: "sales", refTable: "b",
  columns: ["parent", "id"], refColumns: ["id", "parent"], onDelete: "CASCADE", onUpdate: "NO ACTION"
}
const catalog: DiagramCatalog = {
  tables: [table("public", "a"), table("public", "other"), table("sales", "b"), table("sales", "c")],
  foreignKeys: [
    fk, { ...fk, name: "second" }, { ...fk, name: "self", refSchema: "public", refTable: "a" },
    { ...fk, schema: "sales", table: "c" }
  ]
}
const a = tableId("public", "a"), b = tableId("sales", "b")
it("keeps parallel and self links, ordered pairs and just one hop in either direction", () => {
  const graph = graphOf(catalog, { ...tab, focus: "a" })
  expect([...graph.initial]).toEqual([a, b])
  expect(graph.edges.map(e => e.lane)).toEqual([0, 1, 0, 0])
  expect(graph.edges[0]?.pairs).toEqual([["parent", "id"], ["id", "parent"]])
  expect(graph.neighbours.get(b)).toEqual(new Set([a, tableId("sales", "c")]))
  expect(graphOf(catalog, tab).initial.size).toBe(3)
  expect(navigation(tab, graph.tables.get(b)!, "structure")).toEqual({
    target: { connectionId: tab.connectionId, database: tab.database, schema: "sales", kind: "table", name: "b", signature: null },
    view: "structure", where: ""
  })
})

it("restores viewport and manual positions, dropping removed tables and keeping hidden ones hidden", () => {
  const graph = graphOf(catalog, tab)
  const saved = {
    positions: { [a]: { x: -10000, y: 32 }, [b]: { x: 16000, y: 16 } },
    viewport: { x: 73, y: 24, zoom: 1.8 }, initial: [...graph.initial]
  }
  const restored = Schema.decodeUnknownSync(DiagramLayouts)({ current: null, named: { example: saved } }).named.example!
  expect(restored.viewport).toEqual(saved.viewport)
  expect(arrange(graph, restored)).toEqual(saved.positions)
  const next = graphOf({ ...catalog, tables: [...catalog.tables.filter(t => t.name !== "b"), table("public", "new")] }, tab)
  const positions = arrange(next, restored)
  expect(positions[a]).toEqual(saved.positions[a])
  expect(positions[b]).toBeUndefined()
  expect(positions[tableId("public", "new")]).toBeDefined()
  const xml = exportSvg(graph, saved.positions)
  expect(xml).toContain("sales.b")
  expect(xml).not.toContain("public.other")
  expect(xml).not.toContain("var(")
  expect(xml).toContain('viewBox="-10086')
})

function mounted(tables = demoTables) {
  const memory = makeMemoryBackend({ tables })
  const diagram = vi.spyOn(memory.service, "diagram")
  const details = vi.spyOn(memory.service, "details")
  memory.state.workspace = {
    version: 2, activeProjectId: "default", sidebarVisible: true, sidebarWidth: 272, theme: "system",
    projects: { default: { tabs: [tab], activeTabId: tab.id, expanded: [] } }
  }
  const root = document.createElement("div")
  document.body.append(root)
  const platform = Layer.mergeAll(Layer.succeed(Backend, memory.service), Clipboard.layerMemory([]), FileDialogs.layerFixed(null))
  const fiber = Effect.runFork(Layer.launch(BrowserHost.mount(App, {}, root).pipe(Layer.provide(platform))))
  const close = async () => {
    await Effect.runPromise(Fiber.interrupt(fiber))
    root.remove()
  }
  return { diagram, details, close, root, memory }
}

it("opens a 500-table schema in a single bulk request without object details", async () => {
  const base = demoTables[1]!
  const { diagram, details, close, root } = mounted(Array.from({ length: 500 }, (_, i) => ({
    ...base, columns: base.columns.slice(0, 1), info: { ...base.info, name: "t" + i }
  })))
  try {
    await vi.waitFor(() => expect(root.querySelectorAll("[data-card]").length).toBe(500))
    expect(diagram).toHaveBeenCalledTimes(1)
    expect(details).not.toHaveBeenCalled()
  } finally { await close() }
})

it("selects relationships, saves and restores a layout, refreshes and navigates across schemas", async () => {
  const { root, details, diagram, close, memory } = mounted()
  const byLabel = (name: string) => root.querySelector<HTMLElement>(`.er-diagram [aria-label="${name}"]`)!
  const cards = () => root.querySelectorAll("[data-card]").length
  try {
    await vi.waitFor(() => expect(cards()).toBe(3))
    const links = byLabel("Relationships") as HTMLSelectElement
    links.selectedIndex = 2
    links.dispatchEvent(new Event("change"))
    expect(root.querySelector(".er-diagram [role=status]")?.textContent).toContain("user_id → id")
    byLabel("Hide table").click()
    expect(cards()).toBe(2)
    const layoutName = byLabel("Layout name") as HTMLInputElement
    layoutName.value = "Small"
    byLabel("Save layout").click()
    byLabel("Reset diagram").click()
    expect(cards()).toBe(3)
    const layouts = byLabel("Saved layouts") as HTMLSelectElement
    layouts.value = "Small"
    layouts.dispatchEvent(new Event("change"))
    expect(cards()).toBe(2)
    byLabel("Refresh").click()
    await vi.waitFor(() => expect(diagram).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(cards()).toBe(2))
    const search = byLabel("Search tables or columns") as HTMLInputElement
    search.value = "sales.orders"
    search.dispatchEvent(new Event("input"))
    expect((byLabel("Tables") as HTMLSelectElement).value).toBe(tableId("sales", "orders"))
    byLabel("Go to table").click()
    await vi.waitFor(() => {
      const state = decodeWorkspace(memory.state.workspace)
      const layouts = state?.diagrams?.[tab.connectionId]?.[tab.id]
      expect(Object.keys(layouts?.named.Small?.positions ?? {})).toHaveLength(2)
      expect(Object.keys(layouts?.current?.positions ?? {})).toHaveLength(3)
      expect(decodeWorkspace({ ...state, diagrams: { bad: { invalid: 42 } } })?.projects.default?.tabs).toEqual([tab])
    })
    byLabel("Open Structure").click()
    await vi.waitFor(() => expect(details).toHaveBeenCalledWith(expect.objectContaining({ schema: "sales", name: "orders" })))
    byLabel("Open Data").click()
    await vi.waitFor(() => expect(root.querySelectorAll('[role="tab"][aria-selected="true"]')[0]?.id).toContain("data"))
  } finally { await close() }
})

it("keeps dragged positions and zoom on refresh without writing to the database", async () => {
  const { root, close, memory } = mounted()
  const writes = vi.spyOn(memory.service, "applyEdits")
  const card = () => root.querySelector<SVGGElement>("[data-card]")!
  try {
    await vi.waitFor(() => expect(card()).toBeTruthy())
    const canvas = root.querySelector<SVGSVGElement>(".er-diagram > svg")!
    canvas.setPointerCapture = vi.fn()
    const before = card().getAttribute("transform")
    card().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, button: 0, clientX: 10 }))
    canvas.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 75 }))
    canvas.dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 1 }))
    const moved = card().getAttribute("transform")
    expect(moved).not.toBe(before)
    root.querySelector<HTMLButtonElement>('.er-diagram [aria-label="Zoom in"]')!.click()
    const zoom = canvas.firstElementChild!.getAttribute("transform")
    root.querySelector<HTMLButtonElement>('.er-diagram [aria-label="Refresh"]')!.click()
    await vi.waitFor(() => expect(card()?.ownerSVGElement).not.toBe(canvas))
    await vi.waitFor(() => expect(card()?.getAttribute("transform")).toBe(moved))
    expect(root.querySelector(".er-diagram > svg > g")?.getAttribute("transform")).toBe(zoom)
    expect(writes).not.toHaveBeenCalled()
  } finally { await close() }
})

it("retries disconnected sessions and handles inaccessible and empty tables", async () => {
  const { root, close, diagram } = mounted([])
  try {
    await vi.waitFor(() => expect(root.textContent).toContain("No tables in this schema"))
    diagram.mockReturnValueOnce(Effect.fail(backendError("catalog_diagram", "notConnected", "Session closed")))
    root.querySelector<HTMLButtonElement>('.er-diagram [aria-label="Refresh"]')!.click()
    await vi.waitFor(() => expect(root.textContent).toContain("Session closed"))
    diagram.mockReturnValueOnce(Effect.succeed({ tables: [{ ...table("public", "restricted"), accessible: false }], foreignKeys: [] }))
    root.querySelector<HTMLButtonElement>('[role="alert"] button')!.click()
    await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>('[aria-label="Open Data"]')?.disabled).toBe(true))
    expect(root.textContent).toContain("No permission to read data")
  } finally { await close() }
})
