/**
 * What the schema explorer shows: databases, schemas, the objects in a
 * schema and one object's details. Engine-neutral names; the dialect labels
 * them for people.
 */
import { Schema } from "effect"

/** How a value should be rendered and edited, derived from its type by the driver. */
export const TypeCategory = Schema.Literals([
  "boolean",
  "integer",
  "float",
  "numeric",
  "money",
  "text",
  "uuid",
  "json",
  "xml",
  "bytea",
  "date",
  "time",
  "timestamp",
  "timestamptz",
  "interval",
  "array",
  "enum",
  "network",
  "geometric",
  "range",
  "bit",
  "other"
])
export type TypeCategory = typeof TypeCategory.Type

export const ObjectKind = Schema.Literals([
  "table",
  "partitionedTable",
  "foreignTable",
  "view",
  "materializedView",
  "function",
  "procedure",
  "sequence",
  "enum"
])
export type ObjectKind = typeof ObjectKind.Type

/** Kinds whose rows can be opened in the data grid. */
export const isRelation = (kind: ObjectKind): boolean =>
  kind === "table" || kind === "partitionedTable" || kind === "foreignTable" || kind === "view" ||
  kind === "materializedView"

export const DatabaseInfo = Schema.Struct({
  name: Schema.String,
  sizeBytes: Schema.NullOr(Schema.Number),
  isCurrent: Schema.Boolean
})
export type DatabaseInfo = typeof DatabaseInfo.Type

export const SchemaInfo = Schema.Struct({
  name: Schema.String,
  owner: Schema.NullOr(Schema.String),
  isSystem: Schema.Boolean,
  comment: Schema.NullOr(Schema.String)
})
export type SchemaInfo = typeof SchemaInfo.Type

export const ObjectInfo = Schema.Struct({
  schema: Schema.String,
  name: Schema.String,
  kind: ObjectKind,
  /** Identity arguments of a function or procedure, e.g. "integer, text"; null otherwise. */
  signature: Schema.NullOr(Schema.String),
  rowEstimate: Schema.NullOr(Schema.Number),
  comment: Schema.NullOr(Schema.String)
})
export type ObjectInfo = typeof ObjectInfo.Type

export const ColumnForeignKey = Schema.Struct({
  constraint: Schema.String,
  schema: Schema.String,
  table: Schema.String,
  column: Schema.String
})
export type ColumnForeignKey = typeof ColumnForeignKey.Type

export const ColumnInfo = Schema.Struct({
  name: Schema.String,
  position: Schema.Int,
  /** The type as the engine prints it, e.g. "character varying(255)". */
  dataType: Schema.String,
  typeCategory: TypeCategory,
  nullable: Schema.Boolean,
  default: Schema.NullOr(Schema.String),
  isPrimaryKey: Schema.Boolean,
  isIdentity: Schema.Boolean,
  /** The generation expression of a generated column. */
  generated: Schema.NullOr(Schema.String),
  comment: Schema.NullOr(Schema.String),
  /** Set when the column alone is a single-column foreign key. */
  foreignKey: Schema.NullOr(ColumnForeignKey),
  /** The labels of an enum column's type, in order; null for other types. */
  enumValues: Schema.NullOr(Schema.Array(Schema.String))
})
export type ColumnInfo = typeof ColumnInfo.Type

export const IndexInfo = Schema.Struct({
  name: Schema.String,
  definition: Schema.String,
  columns: Schema.Array(Schema.String),
  isUnique: Schema.Boolean,
  isPrimary: Schema.Boolean,
  method: Schema.String,
  sizeBytes: Schema.NullOr(Schema.Number)
})
export type IndexInfo = typeof IndexInfo.Type

export const ConstraintType = Schema.Literals(["primaryKey", "foreignKey", "unique", "check", "exclusion"])
export type ConstraintType = typeof ConstraintType.Type

export const ConstraintInfo = Schema.Struct({
  name: Schema.String,
  type: ConstraintType,
  definition: Schema.String,
  columns: Schema.Array(Schema.String)
})
export type ConstraintInfo = typeof ConstraintInfo.Type

/**
 * A foreign key. In `foreignKeys` the source (`schema`, `table`, `columns`)
 * is the object itself; in `referencedBy` it is the referencing table and
 * the target is the object.
 */
export const ForeignKeyInfo = Schema.Struct({
  name: Schema.String,
  schema: Schema.String,
  table: Schema.String,
  columns: Schema.Array(Schema.String),
  refSchema: Schema.String,
  refTable: Schema.String,
  refColumns: Schema.Array(Schema.String),
  onUpdate: Schema.String,
  onDelete: Schema.String
})
export type ForeignKeyInfo = typeof ForeignKeyInfo.Type

export const TriggerInfo = Schema.Struct({
  name: Schema.String,
  timing: Schema.String,
  events: Schema.Array(Schema.String),
  definition: Schema.String,
  enabled: Schema.Boolean
})
export type TriggerInfo = typeof TriggerInfo.Type

export const ObjectDetails = Schema.Struct({
  schema: Schema.String,
  name: Schema.String,
  kind: ObjectKind,
  signature: Schema.NullOr(Schema.String),
  owner: Schema.NullOr(Schema.String),
  comment: Schema.NullOr(Schema.String),
  rowEstimate: Schema.NullOr(Schema.Number),
  totalBytes: Schema.NullOr(Schema.Number),
  tableBytes: Schema.NullOr(Schema.Number),
  indexBytes: Schema.NullOr(Schema.Number),
  columns: Schema.Array(ColumnInfo),
  primaryKey: Schema.Array(Schema.String),
  indexes: Schema.Array(IndexInfo),
  constraints: Schema.Array(ConstraintInfo),
  foreignKeys: Schema.Array(ForeignKeyInfo),
  referencedBy: Schema.Array(ForeignKeyInfo),
  triggers: Schema.Array(TriggerInfo),
  /** Labels of an enum type, in order. */
  enumValues: Schema.NullOr(Schema.Array(Schema.String)),
  /** Read-only DDL that recreates the object. */
  ddl: Schema.String
})
export type ObjectDetails = typeof ObjectDetails.Type

/** Names for SQL autocompletion. */
export const CompletionCatalog = Schema.Struct({
  defaultSchema: Schema.String,
  schemas: Schema.Array(Schema.Struct({
    name: Schema.String,
    objects: Schema.Array(Schema.Struct({
      name: Schema.String,
      kind: ObjectKind,
      columns: Schema.Array(Schema.Struct({ name: Schema.String, dataType: Schema.String }))
    }))
  }))
})
export type CompletionCatalog = typeof CompletionCatalog.Type

export const DiagramTable = Schema.Struct({
  schema: Schema.String,
  name: Schema.String,
  kind: ObjectKind,
  accessible: Schema.Boolean,
  columns: Schema.Array(Schema.Struct({ name: Schema.String, dataType: Schema.String })),
  primaryKey: Schema.Array(Schema.String)
})
export type DiagramTable = typeof DiagramTable.Type

export const DiagramCatalog = Schema.Struct({
  tables: Schema.Array(DiagramTable),
  foreignKeys: Schema.Array(ForeignKeyInfo)
})
export type DiagramCatalog = typeof DiagramCatalog.Type
