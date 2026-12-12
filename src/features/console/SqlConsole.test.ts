import { demoProfiles } from "../../services/demoData.ts"
import { Component } from "effect/ui"
import { Story } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import type { SessionInfo } from "../../domain/Connection.ts"
import type { QueryResult } from "../../domain/Result.ts"
import { CancelStatement, EndTransaction, RunStatement, SqlConsoleEvents, SqlConsoleMessage, SqlConsoleNoDeps } from "./SqlConsole.ts"

const tab = { _tag: "Console" as const, id: "console:1", connectionId: "c1", database: "app", title: "Console 1", sql: "" }
const session: SessionInfo = { sessionId: "s1", connectionId: "c1", database: "app", serverVersion: "16.4", user: "u", readOnly: false }
const catalog = { defaultSchema: "public", schemas: [] }

const result = (queryId: string, fields: Partial<QueryResult> = {}): QueryResult => ({
  queryId,
  commandTag: "SELECT 1",
  columns: [{ name: "one", typeName: "int4", typeOid: 23, category: "integer", tableOid: null, columnId: null }],
  rows: [["1"]],
  hasMore: false,
  affectedRows: null,
  durationMs: 2,
  notices: [],
  transactionStatus: "idle",
  ...fields
})

const start = () =>
  Effect.map(Story.make(SqlConsoleNoDeps, { tab, active: true, elapsedMs: 0 }), (s) =>
    s.loaded("connections", [{ ...demoProfiles[0]!, id: tab.connectionId }]).loaded("session", session).loaded("completion", catalog))

describe("SqlConsole story", () => {
  it.effect("runs every statement in order and reports start and finish", () =>
    Effect.gen(function*() {
      const s = yield* start()
      const doc = "select 1;\nselect 2;"
      s.send(SqlConsoleMessage.RequestedRunEditor({ scope: "all", doc, from: 0, to: 0 }))
        .expectExact(RunStatement)
      assert.deepStrictEqual(s.pending[0]!.command.args, {
        sessionId: "s1",
        consoleId: "console:1",
        queryId: "console:1#1.0",
        sql: "select 1",
        maxRows: 1000
      })
      s.emitted(SqlConsoleEvents.StartedQuery({ queryId: "console:1#1.0", label: "select 1" }))
        .resolve(RunStatement, SqlConsoleMessage.SucceededRunStatement({ queryId: "console:1#1.0", result: result("console:1#1.0") }))
        .emitted(SqlConsoleEvents.StartedQuery({ queryId: "console:1#1.1", label: "select 2" }))
        .resolve(RunStatement, SqlConsoleMessage.SucceededRunStatement({ queryId: "console:1#1.1", result: result("console:1#1.1") }))
        .emitted(SqlConsoleEvents.FinishedQuery())
      assert.deepStrictEqual(s.model.entries.map((e) => e.state), ["done", "done"])
      assert.isNull(s.model.runningQueryId)
    }))

  it.effect("runs only the statement under the cursor, or the selection", () =>
    Effect.gen(function*() {
      const s = yield* start()
      const doc = "select 1;\nselect 2;\nselect 3;"
      s.send(SqlConsoleMessage.RequestedRunEditor({ scope: "statement", doc, from: doc.indexOf("2"), to: doc.indexOf("2") }))
      assert.deepStrictEqual(s.model.entries.map((e) => e.sql), ["select 2"])
      s.emitted(SqlConsoleEvents.StartedQuery({ queryId: "console:1#1.0", label: "select 2" }))
        .resolve(RunStatement, SqlConsoleMessage.SucceededRunStatement({ queryId: "console:1#1.0", result: result("console:1#1.0") }))
        .emitted(SqlConsoleEvents.FinishedQuery())
        .send(SqlConsoleMessage.RequestedRunEditor({ scope: "statement", doc, from: doc.indexOf("select 2"), to: doc.length }))
      assert.deepStrictEqual(s.model.entries.map((e) => e.sql), ["select 2", "select 3"])
      s.emitted(SqlConsoleEvents.StartedQuery({ queryId: "console:1#2.0", label: "select 2" }))
        .resolve(RunStatement, SqlConsoleMessage.SucceededRunStatement({ queryId: "console:1#2.0", result: result("console:1#2.0") }))
        .emitted(SqlConsoleEvents.StartedQuery({ queryId: "console:1#2.1", label: "select 3" }))
        .resolve(RunStatement, SqlConsoleMessage.SucceededRunStatement({ queryId: "console:1#2.1", result: result("console:1#2.1") }))
        .emitted(SqlConsoleEvents.FinishedQuery())
    }))

  it.effect("stops at a failing statement and underlines the error position", () =>
    Effect.gen(function*() {
      const s = yield* start()
      const doc = "select 1;\nselec oops;\nselect 3;"
      s.send(SqlConsoleMessage.RequestedRunEditor({ scope: "all", doc, from: 0, to: 0 }))
        .emitted(SqlConsoleEvents.StartedQuery({ queryId: "console:1#1.0", label: "select 1" }))
        .resolve(RunStatement, SqlConsoleMessage.SucceededRunStatement({ queryId: "console:1#1.0", result: result("console:1#1.0") }))
        .emitted(SqlConsoleEvents.StartedQuery({ queryId: "console:1#1.1", label: "selec oops" }))
        .resolve(RunStatement, SqlConsoleMessage.FailedRunStatement({
          queryId: "console:1#1.1",
          kind: "query",
          message: "syntax error at or near \"selec\"",
          detail: null,
          hint: null,
          code: "42601",
          position: 1
        }))
        .emitted(SqlConsoleEvents.FinishedQuery())
      assert.deepStrictEqual(s.model.entries.map((e) => e.state), ["done", "failed", "skipped"])
      assert.deepStrictEqual(s.model.error, { from: doc.indexOf("selec "), to: doc.indexOf("selec ") + 5, message: "syntax error at or near \"selec\"" })
    }))

  it.effect("cancels the running statement", () =>
    Effect.gen(function*() {
      const s = yield* start()
      s.send(SqlConsoleMessage.ClickedRun())
      assert.strictEqual(s.model.notice, "Nothing to run: the cursor isn't in a statement.")
      s.send(SqlConsoleMessage.RequestedRunEditor({ scope: "statement", doc: "select pg_sleep(60)", from: 3, to: 3 }))
        .emitted(SqlConsoleEvents.StartedQuery({ queryId: "console:1#1.0", label: "select pg_sleep(60)" }))
        .send(SqlConsoleMessage.ClickedCancel())
        .expectExact(RunStatement, CancelStatement)
        .resolve(CancelStatement, Component.noop)
        .resolve(RunStatement, SqlConsoleMessage.FailedRunStatement({
          queryId: "console:1#1.0",
          kind: "cancelled",
          message: "canceling statement due to user request",
          detail: null,
          hint: null,
          code: "57014",
          position: null
        }))
        .emitted(SqlConsoleEvents.FinishedQuery())
      assert.strictEqual(s.model.entries[0]?.state, "cancelled")
    }))

  it.effect("tracks the transaction and ends it", () =>
    Effect.gen(function*() {
      const s = yield* start()
      s.send(SqlConsoleMessage.RequestedRunEditor({ scope: "statement", doc: "begin", from: 1, to: 1 }))
        .emitted(SqlConsoleEvents.StartedQuery({ queryId: "console:1#1.0", label: "begin" }))
        .resolve(RunStatement, SqlConsoleMessage.SucceededRunStatement({
          queryId: "console:1#1.0",
          result: result("console:1#1.0", { commandTag: "BEGIN", columns: [], rows: [], transactionStatus: "inTransaction" })
        }))
        .emitted(SqlConsoleEvents.FinishedQuery(), SqlConsoleEvents.ChangedTransaction({ status: "inTransaction" }))
      assert.strictEqual(s.model.transaction, "inTransaction")
      s.send(SqlConsoleMessage.ClickedRollback())
        .expectExact(EndTransaction)
        .resolve(EndTransaction, SqlConsoleMessage.SucceededTransaction({ status: "idle" }))
        .emitted(SqlConsoleEvents.ChangedTransaction({ status: "idle" }))
      assert.strictEqual(s.model.transaction, "idle")
    }))

  it.effect("wraps EXPLAIN around the statement", () =>
    Effect.gen(function*() {
      const s = yield* start()
      s.send(SqlConsoleMessage.RequestedExplainEditor({ analyze: false, doc: "select * from t", from: 2, to: 2 }))
      assert.strictEqual(s.model.entries[0]?.sql, "EXPLAIN (VERBOSE, FORMAT JSON) select * from t")
      assert.isTrue(s.model.entries[0]?.explain)
      s.emitted(SqlConsoleEvents.StartedQuery({ queryId: "console:1#1.0", label: "EXPLAIN (VERBOSE, FORMAT JSON) select * from t" }))
        .resolve(RunStatement, SqlConsoleMessage.SucceededRunStatement({ queryId: "console:1#1.0", result: result("console:1#1.0") }))
        .emitted(SqlConsoleEvents.FinishedQuery())
    }))
})

it.effect("checks the whole production batch and selection before running anything", () =>
  Effect.gen(function*() {
    const s = yield* Story.make(SqlConsoleNoDeps, { tab, active: true, elapsedMs: 0 })
    const profile = { ...demoProfiles[0]!, id: "c1", environment: { label: "Production", confirmSql: true, confirmEdits: false } }
    s.loaded("connections", [profile]).loaded("session", session).loaded("completion", catalog)
    const doc = "select 'delete'; /* a /* b */ c */ DROP table t;"
    for (const scope of ["all", "statement"] as const) {
      s.send(SqlConsoleMessage.RequestedRunEditor({ scope, doc, from: doc.indexOf("DROP"), to: doc.length }))
      assert.lengthOf(s.model.pendingWrite!.entries, scope === "all" ? 2 : 1)
      assert.isEmpty(s.pending)
      s.send(SqlConsoleMessage.CancelledWrite())
      assert.isEmpty(s.pending)
    }
    s.send(SqlConsoleMessage.RequestedRunEditor({ scope: "statement", doc: "delete from t", from: 0, to: 0 }))
      .send(SqlConsoleMessage.ConfirmedWrite())
      .expectExact(RunStatement)
      .emitted(SqlConsoleEvents.StartedQuery({ queryId: "console:1#1.0", label: "delete from t" }))
      .resolve(RunStatement, SqlConsoleMessage.SucceededRunStatement({ queryId: "console:1#1.0", result: result("console:1#1.0") }))
      .emitted(SqlConsoleEvents.FinishedQuery())
  }))
