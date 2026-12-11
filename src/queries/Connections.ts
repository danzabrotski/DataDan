import { Query } from "effect/ui"
import { Effect, Schema } from "effect"
import { ConnectionProfile, SessionInfo } from "../domain/Connection.ts"
import { BackendError } from "../domain/Errors.ts"
import { Backend } from "../services/Backend.ts"

/** Commands that change profiles invalidate this tag. */
export const ConnectionsTag = Query.Tag("connections")

export class ListConnections extends Query.Service<ListConnections>()("datadan/ListConnections", {
  success: Schema.Array(ConnectionProfile),
  error: BackendError,
  staleTime: "Infinity",
  tags: [ConnectionsTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return () => backend.listConnections
  }))
}

/**
 * The session for a connection's database. Opening is idempotent on the
 * backend, so every component that needs a session asks this query and the
 * cache shares one answer. Disconnecting invalidates the whole query.
 */
export class OpenSession extends Query.Service<OpenSession>()("datadan/OpenSession", {
  args: { connectionId: Schema.String, database: Schema.NullOr(Schema.String) },
  success: SessionInfo,
  error: BackendError,
  staleTime: "Infinity",
  idleTimeToLive: "30 minutes"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ connectionId, database }) => backend.openSession(connectionId, database)
  }))
}
