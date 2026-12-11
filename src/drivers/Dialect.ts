/**
 * The engine boundary of the frontend. Everything that depends on the SQL
 * dialect or the engine's vocabulary goes through a `Dialect`, chosen by a
 * profile's `engine`. The UI never writes SQL text itself.
 *
 * To add an engine: implement this interface in `drivers/<engine>/`, add the
 * engine to `Engine` in `domain/Connection.ts`, and register it in
 * `dialectFor`. The Rust side needs a matching `Driver`.
 */
import type { ObjectKind, TypeCategory } from "../domain/Catalog.ts"
import type { Engine, SslMode } from "../domain/Connection.ts"
import type { Cell } from "../domain/Result.ts"

export interface TableRef {
  readonly schema: string
  readonly name: string
}

export type SortDirection = "asc" | "desc"

export interface SortKey {
  readonly column: string
  readonly direction: SortDirection
}

export type FilterOp = "contains" | "eq" | "ne" | "lt" | "le" | "gt" | "ge" | "isNull" | "notNull"

export interface ColumnFilter {
  readonly column: string
  readonly op: FilterOp
  readonly value: string
}

/** What the data grid shows: a relation, ordered and filtered. */
export interface RelationQuery {
  readonly table: TableRef
  readonly sort: ReadonlyArray<SortKey>
  readonly filters: ReadonlyArray<ColumnFilter>
  /** A raw condition typed by the user; empty for none. */
  readonly where: string
  /** Columns that order rows stably (the primary key), used after `sort`. */
  readonly stableOrder: ReadonlyArray<string>
}

/** One statement of a script, with its place in the source text. */
export interface Statement {
  readonly sql: string
  /** Offset of the statement's first character in the source. */
  readonly from: number
  /** Offset just past the statement's last character (before any `;`). */
  readonly to: number
}

export interface ParsedUrl {
  readonly host: string
  readonly port: number
  readonly database: string
  readonly user: string
  readonly password: string | null
  readonly sslMode: SslMode | null
  readonly caCertPath: string | null
  readonly connectTimeoutSec: number | null
}

export type ParseUrlResult =
  | { readonly _tag: "Parsed"; readonly url: ParsedUrl }
  | { readonly _tag: "Invalid"; readonly reason: string }

export interface KindGroup {
  readonly id: string
  readonly label: string
  readonly kinds: ReadonlyArray<ObjectKind>
}

export interface ColumnValue {
  readonly column: string
  readonly value: Cell
}

export interface TypedColumn {
  readonly name: string
  readonly category: TypeCategory
}

export interface Dialect {
  readonly engine: Engine
  readonly displayName: string
  readonly defaultPort: number
  readonly defaultDatabase: string
  readonly defaultUser: string
  /** How the explorer groups a schema's objects. */
  readonly kindGroups: ReadonlyArray<KindGroup>
  readonly kindLabel: (kind: ObjectKind) => string

  readonly quoteIdent: (name: string) => string
  readonly qualify: (table: TableRef) => string
  /** A literal for a text-format value; the server coerces it to the column type. */
  readonly literal: (value: Cell) => string
  /** A literal that keeps numbers and booleans unquoted, for readable INSERTs. */
  readonly typedLiteral: (value: Cell, category: TypeCategory) => string

  readonly selectSql: (query: RelationQuery) => string
  readonly pageSql: (query: RelationQuery, offset: number, limit: number) => string
  readonly countSql: (query: RelationQuery) => string
  /** Rows of `refTable` whose `refColumns` equal `values`. */
  readonly lookupWhere: (columns: ReadonlyArray<ColumnValue>) => string
  readonly explainSql: (sql: string, options: { readonly analyze: boolean }) => string

  readonly updateSql: (table: TableRef, set: ReadonlyArray<ColumnValue>, key: ReadonlyArray<ColumnValue>) => string
  readonly insertSql: (table: TableRef, values: ReadonlyArray<ColumnValue>) => string
  readonly deleteSql: (table: TableRef, key: ReadonlyArray<ColumnValue>) => string
  /** One multi-row INSERT for copying rows as SQL. */
  readonly insertRowsSql: (
    table: TableRef,
    columns: ReadonlyArray<TypedColumn>,
    rows: ReadonlyArray<ReadonlyArray<Cell>>
  ) => string

  readonly splitStatements: (text: string) => ReadonlyArray<Statement>
  /** Whether running the statement could change data or schema (for EXPLAIN ANALYZE). */
  readonly isWrite: (sql: string) => boolean
  readonly parseUrl: (input: string) => ParseUrlResult
  /** Reads a column quick filter: `>10`, `!=x`, `null`, `!null`, or a substring. */
  readonly parseQuickFilter: (column: string, input: string) => ColumnFilter | null
}

/** The statement under or just before the cursor. */
export const statementAt = (statements: ReadonlyArray<Statement>, offset: number): Statement | undefined => {
  let candidate: Statement | undefined
  for (const statement of statements) {
    if (offset >= statement.from && offset <= statement.to) return statement
    if (statement.to <= offset) candidate = statement
    else if (candidate === undefined) return statement
    else return candidate
  }
  return candidate
}
