import { Query } from "effect/ui"
import { Effect, Schema } from "effect"
import { BackendError } from "../domain/Errors.ts"
import { HistoryEntry } from "../domain/Result.ts"
import { Backend } from "../services/Backend.ts"

export const HistoryTag = Query.Tag("history")

export class ListHistory extends Query.Service<ListHistory>()("datadan/ListHistory", {
  args: { connectionId: Schema.String, search: Schema.String },
  success: Schema.Array(HistoryEntry),
  error: BackendError,
  staleTime: 0,
  tags: [HistoryTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ connectionId, search }) => backend.history(connectionId, search.trim() === "" ? null : search.trim(), 500)
  }))
}
