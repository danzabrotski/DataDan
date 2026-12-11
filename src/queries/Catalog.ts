/**
 * Schema-explorer queries. Each takes a `revision` the caller bumps to
 * refresh exactly what it shows.
 */
import { Query } from "effect/ui"
import { Effect, Schema } from "effect"
import { CompletionCatalog, DatabaseInfo, ObjectDetails, ObjectInfo, ObjectKind, SchemaInfo } from "../domain/Catalog.ts"
import { BackendError } from "../domain/Errors.ts"
import { Backend } from "../services/Backend.ts"

export class ListDatabases extends Query.Service<ListDatabases>()("datadan/ListDatabases", {
  args: { sessionId: Schema.String, revision: Schema.Number },
  success: Schema.Array(DatabaseInfo),
  error: BackendError,
  staleTime: "Infinity"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ sessionId }) => backend.databases(sessionId)
  }))
}

export class ListSchemas extends Query.Service<ListSchemas>()("datadan/ListSchemas", {
  args: { sessionId: Schema.String, revision: Schema.Number },
  success: Schema.Array(SchemaInfo),
  error: BackendError,
  staleTime: "Infinity"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ sessionId }) => backend.schemas(sessionId)
  }))
}

export class ListObjects extends Query.Service<ListObjects>()("datadan/ListObjects", {
  args: { sessionId: Schema.String, schema: Schema.String, revision: Schema.Number },
  success: Schema.Array(ObjectInfo),
  error: BackendError,
  staleTime: "Infinity"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ schema, sessionId }) => backend.objects(sessionId, schema)
  }))
}

export class GetObjectDetails extends Query.Service<GetObjectDetails>()("datadan/GetObjectDetails", {
  args: {
    sessionId: Schema.String,
    schema: Schema.String,
    name: Schema.String,
    kind: ObjectKind,
    signature: Schema.NullOr(Schema.String),
    revision: Schema.Number
  },
  success: ObjectDetails,
  error: BackendError,
  staleTime: "Infinity"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ kind, name, schema, sessionId, signature }) => backend.details({ sessionId, schema, name, kind, signature })
  }))
}

export class GetCompletion extends Query.Service<GetCompletion>()("datadan/GetCompletion", {
  args: { sessionId: Schema.String, revision: Schema.Number },
  success: CompletionCatalog,
  error: BackendError,
  staleTime: "Infinity"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ sessionId }) => backend.completion(sessionId)
  }))
}
