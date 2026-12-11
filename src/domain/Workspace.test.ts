import { assert, describe, it } from "@effect/vitest"
import { Schema } from "effect"
import { DEFAULT_PROJECT_ID } from "./Project.ts"
import { decodeWorkspace, WorkspaceState } from "./Workspace.ts"

/** workspace.json as DataDan 0.1.0 saved it (its `snapshot`, JSON-encoded). */
const saved01 = JSON.parse(`{
  "version": 1,
  "tabs": [
    {"_tag":"Data","id":"data:c1:sample:public.users","connectionId":"c1","database":"sample","schema":"public","name":"users","kind":"table","initialWhere":""},
    {"_tag":"Console","id":"console:1","connectionId":"c1","database":"sample","title":"Console 1","sql":"select * from users"},
    {"_tag":"Structure","id":"structure:c1:sample:public.users()","connectionId":"c1","database":"sample","schema":"public","name":"users","kind":"table","signature":null}
  ],
  "activeTabId": "console:1",
  "sidebarWidth": 300,
  "sidebarVisible": true,
  "theme": "dark",
  "expanded": ["[\\"c\\",\\"c1\\"]", "[\\"d\\",\\"c1\\",\\"sample\\"]"]
}`) as unknown

describe("Workspace", () => {
  it("turns a 0.1 workspace into version 2 with everything under the Default project", () => {
    const state = decodeWorkspace(saved01)
    assert.isNotNull(state)
    assert.strictEqual(state?.version, 2)
    assert.strictEqual(state?.activeProjectId, DEFAULT_PROJECT_ID)
    assert.strictEqual(state?.theme, "dark")
    assert.strictEqual(state?.sidebarWidth, 300)
    const project = state?.projects[DEFAULT_PROJECT_ID]
    assert.deepStrictEqual(project?.tabs.map((t) => t.id), ["data:c1:sample:public.users", "console:1", "structure:c1:sample:public.users()"])
    assert.strictEqual(project?.activeTabId, "console:1")
    assert.deepStrictEqual(project?.expanded, ["[\"c\",\"c1\"]", "[\"d\",\"c1\",\"sample\"]"])
    assert.deepStrictEqual(Object.keys(state?.projects ?? {}), [DEFAULT_PROJECT_ID])
  })

  it("reads version 2 back as written, and nothing it can't read", () => {
    const v2 = decodeWorkspace(saved01)!
    const encoded = JSON.parse(JSON.stringify(Schema.encodeSync(WorkspaceState)(v2))) as unknown
    assert.deepStrictEqual(decodeWorkspace(encoded), v2)
    for (const bad of [null, "nope", { version: 3 }, { ...(saved01 as object), tabs: "x" }]) {
      assert.isNull(decodeWorkspace(bad))
    }
  })
})
