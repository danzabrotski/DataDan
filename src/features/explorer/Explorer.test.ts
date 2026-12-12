import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Component } from "effect/ui"
import { Story, Locator } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { AsyncResult } from "effect/reactivity"
import type { DatabaseInfo, ObjectInfo, SchemaInfo } from "../../domain/Catalog.ts"
import type { SessionInfo } from "../../domain/Connection.ts"
import { backendError } from "../../services/Backend.ts"
import { DEFAULT_PROJECT_ID } from "../../domain/Project.ts"
import { DEMO_PROJECT_ID, demoProfiles } from "../../services/demoData.ts"
import { CloseSessions, ExplorerEvents, ExplorerMessage, ExplorerNoDeps } from "./Explorer.ts"
import { connectionNode, databaseNode, flatten, nodeId, parseNodeId } from "./tree.ts"

const local = demoProfiles[0]!
const inDefault = { projectId: DEFAULT_PROJECT_ID, projectName: "Default project" }
const session: SessionInfo = {
  sessionId: "s1",
  connectionId: local.id,
  database: local.database,
  serverVersion: "16.4",
  user: "datadan",
  readOnly: false
}
const databases: ReadonlyArray<DatabaseInfo> = [{ name: "sample", sizeBytes: 1, isCurrent: true }]
const schemas: ReadonlyArray<SchemaInfo> = [
  { name: "public", owner: null, isSystem: false, comment: null },
  { name: "pg_catalog", owner: null, isSystem: true, comment: null }
]
const objects: ReadonlyArray<ObjectInfo> = [
  { schema: "public", name: "orders", kind: "table", signature: null, rowEstimate: 1200, comment: null },
  { schema: "public", name: "users", kind: "table", signature: null, rowEstimate: null, comment: null },
  { schema: "public", name: "active_users", kind: "view", signature: null, rowEstimate: null, comment: null },
  { schema: "public", name: "status", kind: "enum", signature: null, rowEstimate: null, comment: null }
]

const schemaNode = nodeId({ _tag: "Schema", connectionId: local.id, database: "sample", schema: "public" })
const tablesNode = nodeId({ _tag: "Group", connectionId: local.id, database: "sample", schema: "public", group: "tables" })

const lookup = (expanded: ReadonlyArray<string>, filter = "") => ({
  connections: [local],
  expanded: new Set(expanded),
  filter,
  showSystem: false,
  session: () => AsyncResult.success(session),
  databases: () => AsyncResult.success(databases),
  schemas: () => AsyncResult.success(schemas),
  objects: () => AsyncResult.success(objects)
})

describe("tree", () => {
  it("round-trips node ids, names with separators included", () => {
    const ref = {
      _tag: "Object" as const,
      target: { connectionId: "c/1", database: "a:b", schema: "s\"x", name: "t,1", kind: "table" as const, signature: null }
    }
    assert.deepStrictEqual(parseNodeId(nodeId(ref)), ref)
    assert.isNull(parseNodeId("not json"))
  })

  it("flattens expanded nodes with kind groups and hides system schemas", () => {
    const rows = flatten(lookup([connectionNode(local.id), databaseNode(local.id, "sample"), schemaNode, tablesNode]))
    assert.deepStrictEqual(rows.map((r) => `${r.level}:${r.label}`), [
      "1:Local dev",
      "2:sample",
      "3:public",
      "4:Tables",
      "5:orders",
      "5:users",
      "4:Views",
      "4:Enum types"
    ])
    assert.strictEqual(rows.find((r) => r.label === "orders")?.detail, "1.2K")
  })

  it("shows loading and error rows in place of children", () => {
    const loading = flatten({ ...lookup([connectionNode(local.id)]), session: () => AsyncResult.initial(true) })
    assert.strictEqual(loading[1]?.status, "loading")
    const failed = flatten({
      ...lookup([connectionNode(local.id)]),
      session: () => AsyncResult.fail(backendError("session_open", "auth", "nope"))
    })
    assert.strictEqual(failed[1]?.status, "error")
    assert.strictEqual(failed[1]?.retryNodeId, connectionNode(local.id))
  })

  it("filters objects and keeps the path to them", () => {
    const rows = flatten(lookup([connectionNode(local.id), databaseNode(local.id, "sample"), schemaNode], "user"))
    assert.deepStrictEqual(rows.map((r) => r.label), ["Local dev", "sample", "public", "Tables", "users", "Views", "active_users"])
  })
})

describe("Explorer scene: projects", () => {
  it.effect("lists only the active project's connections", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ExplorerNoDeps, { initialExpanded: [], projectId: DEMO_PROJECT_ID, projectName: "Acme Analytics" })
      s.loaded("connections", demoProfiles)
        .expect(Locator.text("Analytics replica")).toExist()
        .expect(Locator.text("Reporting")).toExist()
        .expect(Locator.text("Local dev")).toBeAbsent()
    }))

  it.effect("shows an empty state that names a project without connections", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(ExplorerNoDeps, { initialExpanded: [], projectId: "empty", projectName: "Side project" })
      s.loaded("connections", demoProfiles)
        .expect(Locator.text("No connections in Side project")).toExist()
        .expect(HtmlLocator.role("button", { name: "New connection" })).toExist()
    }))
})

describe("Explorer story", () => {
  it.effect("expands a connection and its default database, and reports it", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(ExplorerNoDeps, { initialExpanded: [], ...inDefault })
      s.loaded("connections", demoProfiles)
        .send(ExplorerMessage.ClickedRow({ id: connectionNode(local.id) }))
      const expanded = [connectionNode(local.id), databaseNode(local.id, local.database)]
      assert.deepStrictEqual(s.model.expanded, expanded)
      // Expanding asks for the connection's sessions; the test leaves them loading.
      s.emitted(ExplorerEvents.ChangedExpanded({ expanded })).keepPending("sessions")
    }))

  it.effect("opens a table's data on Enter and its structure on Shift+Enter", () =>
    Effect.gen(function*() {
      const target = { connectionId: local.id, database: "sample", schema: "public", name: "orders", kind: "table" as const, signature: null }
      const id = nodeId({ _tag: "Object", target })
      const s = yield* Story.make(ExplorerNoDeps, {
        initialExpanded: [connectionNode(local.id), databaseNode(local.id, "sample"), schemaNode, tablesNode],
        ...inDefault
      })
      s.loaded("connections", demoProfiles)
        .loaded("sessions", { connectionId: local.id, database: null }, session)
        .loaded("sessions", { connectionId: local.id, database: "sample" }, session)
        .loaded("databases", { sessionId: "s1", revision: 0 }, databases)
        .loaded("schemas", { sessionId: "s1", revision: 0 }, schemas)
        .loaded("objects", { sessionId: "s1", schema: "public", revision: 0 }, objects)
        .send(ExplorerMessage.ClickedRow({ id }))
        .send(ExplorerMessage.PressedTreeKey({ key: "f", shift: false, mod: false }))
        .emitted(ExplorerEvents.ToggledFavorite({ target }))
        .send(ExplorerMessage.PressedTreeKey({ key: "Enter", shift: false, mod: false }))
        .emitted(ExplorerEvents.RequestedOpenObject({ target, view: "data", where: "" }))
        .send(ExplorerMessage.PressedTreeKey({ key: "Enter", shift: true, mod: false }))
        .emitted(ExplorerEvents.RequestedOpenObject({ target, view: "structure", where: "" }))
    }))

  it.effect("disconnecting closes the sessions and collapses the connection", () =>
    Effect.gen(function*() {
      const expanded = [connectionNode(local.id), databaseNode(local.id, "sample")]
      const s = yield* Story.make(ExplorerNoDeps, { initialExpanded: expanded, ...inDefault })
      s.loaded("connections", demoProfiles)
        .loaded("sessions", { connectionId: local.id, database: null }, session)
        .loaded("sessions", { connectionId: local.id, database: "sample" }, session)
        .loaded("databases", { sessionId: "s1", revision: 0 }, databases)
        .loaded("schemas", { sessionId: "s1", revision: 0 }, schemas)
        .send(ExplorerMessage.RightClickedRow({ id: connectionNode(local.id) }))
        .send(ExplorerMessage.RequestedOpenContextMenu())
        .send(ExplorerMessage.PickedContextMenuItem({ value: "disconnect" }))
        .expectExact(CloseSessions)
      assert.deepStrictEqual(s.model.expanded, [])
      assert.deepStrictEqual(s.pending[0]!.command.args, { sessionIds: ["s1"] })
      s.emitted(ExplorerEvents.ChangedExpanded({ expanded: [] }))
        .emitted(ExplorerEvents.Disconnected({ connectionId: local.id }))
        .resolve(CloseSessions, Component.noop)
    }))
})
