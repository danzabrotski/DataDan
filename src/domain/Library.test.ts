import { assert, it } from "@effect/vitest"
import { Schema } from "effect"
import { emptyLibrary, putQuery } from "./Library.ts"
import { WorkspaceState, decodeWorkspace } from "./Workspace.ts"

it("round trips a saved query after moving it, even with no open tabs", () => {
  const first = putQuery(emptyLibrary, "one", { id: "", name: "A", favorite: true, folder: "", sql: "select 'é'" })
  const next = putQuery({ ...first.library, folders: ["Reports"] }, "one", { ...first.saved, folder: "Reports", name: "B" })
  assert.strictEqual(first.saved.id, next.saved.id)
  assert.isTrue(next.saved.favorite)
  const state: WorkspaceState = {
    version: 2, activeProjectId: "one", theme: "system", sidebarVisible: true,
    sidebarWidth: 272, projects: {}, libraries: { one: next.library }
  }
  assert.deepStrictEqual(decodeWorkspace(JSON.parse(JSON.stringify(Schema.encodeSync(WorkspaceState)(state)))), state)
})
