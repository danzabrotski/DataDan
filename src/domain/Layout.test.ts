import { assert, it } from "@effect/vitest"
import { captureLayout, defaults, initialLayout, layoutKey, reconcileLayout } from "./Layout.ts"
import { type DataTab, decodeWorkspace } from "./Workspace.ts"

const tab: DataTab = {
  _tag: "Data", id: "a", connectionId: "local", database: "test", schema: "public",
  name: "users", kind: "table", initialWhere: ""
}

it("restores the applied layout only and discards missing column references", () => {
  const model = {
    ...defaults, where: "active", whereDraft: "draft", staged: { secret: 1 }, rows: [["secret"]],
    widths: { id: 70, gone: 100 }, order: ["gone", "id"], pinned: ["id"], hidden: ["gone"],
    sort: [{ column: "gone", direction: "desc" as const }, { column: "id", direction: "asc" as const }],
    quickFilters: { gone: "old", id: ">10" }
  }
  const current = captureLayout(model)
  assert.notInclude(JSON.stringify(current), "secret")
  const saved = { current, views: [{ name: "Active", layout: current }] }
  const key = layoutKey(tab)
  const workspace = decodeWorkspace({
    version: 2, activeProjectId: "default", sidebarWidth: 272, sidebarVisible: true, theme: "system",
    projects: {}, layouts: { local: { [key]: saved } }
  })
  assert.deepStrictEqual(workspace?.layouts?.local?.[key], saved)
  assert.notEqual(layoutKey({ ...tab, schema: "sales" }), key)
  assert.notEqual(layoutKey({ ...tab, database: "other" }), key)
  assert.deepStrictEqual(initialLayout({ ...tab, initialWhere: "id=3" }, saved), { current: { ...defaults, where: "id=3" }, views: [] })
  assert.deepStrictEqual(reconcileLayout(current, ["id", "new"]), {
    ...defaults, where: "active", widths: { id: 70 }, pinned: ["id"], order: ["id"],
    sort: [{ column: "id", direction: "asc" }], quickFilters: { id: ">10" }
  })
})
