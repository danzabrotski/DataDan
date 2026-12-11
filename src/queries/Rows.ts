/**
 * Data-grid queries: one page of rows, and the row count. Both run on the
 * session's pool and are cancelled on the server when the grid stops
 * needing them (scrolled away, filter changed).
 */
import { Query } from "effect/ui"
import { Effect, Schema } from "effect"
import { BackendError } from "../domain/Errors.ts"
import { QueryResult } from "../domain/Result.ts"
import { Backend } from "../services/Backend.ts"

export const pageSize = 200

export class FetchRows extends Query.Service<FetchRows>()("datadan/FetchRows", {
  args: { sessionId: Schema.String, sql: Schema.String, revision: Schema.Number },
  success: QueryResult,
  error: BackendError,
  staleTime: "Infinity",
  idleTimeToLive: "2 minutes"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ sessionId, sql }) =>
      Effect.suspend(() => {
        const queryId = crypto.randomUUID()
        return backend.runQuery({ sessionId, queryId, sql, maxRows: pageSize, timeoutMs: 60_000, target: { _tag: "Pool" } })
          .pipe(Effect.onInterrupt(() => Effect.ignore(backend.cancelQuery(queryId))))
      })
  }))
}

export class CountRows extends Query.Service<CountRows>()("datadan/CountRows", {
  args: { sessionId: Schema.String, sql: Schema.String, revision: Schema.Number },
  success: Schema.Number,
  error: BackendError,
  staleTime: "Infinity",
  idleTimeToLive: "2 minutes"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ sessionId, sql }) =>
      Effect.suspend(() => {
        const queryId = crypto.randomUUID()
        return backend.runQuery({ sessionId, queryId, sql, maxRows: 1, timeoutMs: 15_000, target: { _tag: "Pool" } })
          .pipe(
            Effect.map((result) => Number(result.rows[0]?.[0] ?? 0)),
            Effect.onInterrupt(() => Effect.ignore(backend.cancelQuery(queryId)))
          )
      })
  }))
}
