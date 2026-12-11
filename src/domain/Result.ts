/**
 * Query results. Values travel in the engine's text format (`string | null`)
 * with per-column type metadata, so numerics stay exact and every value can
 * be written back as a literal.
 */
import { Schema } from "effect"
import { TypeCategory } from "./Catalog.ts"

export const ResultColumn = Schema.Struct({
  name: Schema.String,
  typeName: Schema.String,
  typeOid: Schema.Number,
  category: TypeCategory,
  /** The table the column comes from, when it is a plain table column. */
  tableOid: Schema.NullOr(Schema.Number),
  columnId: Schema.NullOr(Schema.Number)
})
export type ResultColumn = typeof ResultColumn.Type

export const Cell = Schema.NullOr(Schema.String)
export type Cell = typeof Cell.Type

export const Row = Schema.Array(Cell)
export type Row = typeof Row.Type

export const Notice = Schema.Struct({
  severity: Schema.String,
  code: Schema.String,
  message: Schema.String,
  detail: Schema.NullOr(Schema.String),
  hint: Schema.NullOr(Schema.String)
})
export type Notice = typeof Notice.Type

export const TransactionStatus = Schema.Literals(["idle", "inTransaction", "failed"])
export type TransactionStatus = typeof TransactionStatus.Type

export const QueryResult = Schema.Struct({
  queryId: Schema.String,
  /** The server's command tag, e.g. "SELECT 20" or "UPDATE 3". */
  commandTag: Schema.String,
  columns: Schema.Array(ResultColumn),
  rows: Schema.Array(Row),
  /** More rows existed than `maxRows`; only the first `maxRows` came back. */
  hasMore: Schema.Boolean,
  affectedRows: Schema.NullOr(Schema.Number),
  durationMs: Schema.Number,
  notices: Schema.Array(Notice),
  transactionStatus: TransactionStatus
})
export type QueryResult = typeof QueryResult.Type

/** Where a statement runs: the session's pool, or a console's own connection. */
export const QueryTarget = Schema.Union([
  Schema.TaggedStruct("Pool", {}),
  Schema.TaggedStruct("Console", { consoleId: Schema.String })
])
export type QueryTarget = typeof QueryTarget.Type

export const HistoryEntry = Schema.Struct({
  id: Schema.String,
  connectionId: Schema.String,
  database: Schema.String,
  sql: Schema.String,
  executedAt: Schema.String,
  durationMs: Schema.NullOr(Schema.Number),
  rowCount: Schema.NullOr(Schema.Number),
  error: Schema.NullOr(Schema.String)
})
export type HistoryEntry = typeof HistoryEntry.Type

export const EditStatement = Schema.Struct({
  sql: Schema.String,
  /** The apply fails and rolls back unless exactly this many rows change; null skips the check. */
  expectedRows: Schema.NullOr(Schema.Number)
})
export type EditStatement = typeof EditStatement.Type

export const EditsResult = Schema.Struct({ affectedRows: Schema.Array(Schema.Number) })
export type EditsResult = typeof EditsResult.Type

export const ExportFormat = Schema.Literals(["csv", "json"])
export type ExportFormat = typeof ExportFormat.Type

export const ExportResult = Schema.Struct({ rows: Schema.Number })
export type ExportResult = typeof ExportResult.Type
