/**
 * The explorer tree as pure data: node identity, and the flattening of the
 * expanded nodes plus the loaded catalog into visible rows (with loading,
 * error and empty rows in place of children that aren't there yet).
 */
import { Option } from "effect"
import { AsyncResult } from "effect/reactivity"
import type { IconName } from "../../components/icons.ts"
import type { DatabaseInfo, ObjectInfo, ObjectKind, SchemaInfo } from "../../domain/Catalog.ts"
import type { ColorTag, ConnectionProfile, SessionInfo } from "../../domain/Connection.ts"
import type { BackendError } from "../../domain/Errors.ts"
import type { ObjectTarget } from "../../domain/Workspace.ts"
import { dialectFor } from "../../drivers/dialects.ts"

export type NodeRef =
  | { readonly _tag: "Connection"; readonly connectionId: string }
  | { readonly _tag: "Database"; readonly connectionId: string; readonly database: string }
  | { readonly _tag: "Schema"; readonly connectionId: string; readonly database: string; readonly schema: string }
  | {
    readonly _tag: "Group"
    readonly connectionId: string
    readonly database: string
    readonly schema: string
    readonly group: string
  }
  | { readonly _tag: "Object"; readonly target: ObjectTarget }

export const nodeId = (ref: NodeRef): string => {
  switch (ref._tag) {
    case "Connection":
      return JSON.stringify(["c", ref.connectionId])
    case "Database":
      return JSON.stringify(["d", ref.connectionId, ref.database])
    case "Schema":
      return JSON.stringify(["s", ref.connectionId, ref.database, ref.schema])
    case "Group":
      return JSON.stringify(["g", ref.connectionId, ref.database, ref.schema, ref.group])
    case "Object":
      return JSON.stringify([
        "o",
        ref.target.connectionId,
        ref.target.database,
        ref.target.schema,
        ref.target.kind,
        ref.target.name,
        ref.target.signature
      ])
  }
}

export const connectionNode = (connectionId: string): string => nodeId({ _tag: "Connection", connectionId })
export const databaseNode = (connectionId: string, database: string): string =>
  nodeId({ _tag: "Database", connectionId, database })

/** Reads back a node id written by `nodeId`. */
export const parseNodeId = (id: string): NodeRef | null => {
  try {
    const parts: unknown = JSON.parse(id)
    if (!Array.isArray(parts) || parts.some((p) => typeof p !== "string" && p !== null)) return null
    const [tag, a, b, c, d, e, f] = parts as Array<string | null>
    if (tag === "c" && typeof a === "string") return { _tag: "Connection", connectionId: a }
    if (tag === "d" && typeof a === "string" && typeof b === "string") return { _tag: "Database", connectionId: a, database: b }
    if (tag === "s" && typeof a === "string" && typeof b === "string" && typeof c === "string") {
      return { _tag: "Schema", connectionId: a, database: b, schema: c }
    }
    if (tag === "g" && typeof a === "string" && typeof b === "string" && typeof c === "string" && typeof d === "string") {
      return { _tag: "Group", connectionId: a, database: b, schema: c, group: d }
    }
    if (tag === "o" && typeof a === "string" && typeof b === "string" && typeof c === "string" && typeof e === "string") {
      return {
        _tag: "Object",
        target: { connectionId: a, database: b, schema: c, kind: d as ObjectKind, name: e, signature: f ?? null }
      }
    }
    return null
  } catch {
    return null
  }
}

export type StatusKind = "loading" | "error" | "empty"

export interface TreeRow {
  readonly id: string
  readonly ref: NodeRef | null
  readonly level: number
  readonly label: string
  readonly detail: string | null
  readonly icon: IconName | null
  readonly expandable: boolean
  readonly expanded: boolean
  readonly color: ColorTag | null
  readonly readOnly: boolean
  /** A row that stands in for children: loading, an error, or nothing to show. */
  readonly status: StatusKind | null
  readonly error: BackendError | null
  /** For an error row: the node whose children failed, to refresh. */
  readonly retryNodeId: string | null
  readonly posInSet: number
  readonly setSize: number
  readonly match: boolean
}

export interface Lookup {
  readonly connections: ReadonlyArray<ConnectionProfile>
  readonly expanded: ReadonlySet<string>
  readonly filter: string
  readonly showSystem: boolean
  readonly session: (connectionId: string, database: string | null) => AsyncResult.AsyncResult<SessionInfo, BackendError>
  readonly databases: (sessionId: string) => AsyncResult.AsyncResult<ReadonlyArray<DatabaseInfo>, BackendError>
  readonly schemas: (sessionId: string) => AsyncResult.AsyncResult<ReadonlyArray<SchemaInfo>, BackendError>
  readonly objects: (sessionId: string, schema: string) => AsyncResult.AsyncResult<ReadonlyArray<ObjectInfo>, BackendError>
}

export const objectIcon = (kind: ObjectKind): IconName => {
  switch (kind) {
    case "table":
    case "partitionedTable":
    case "foreignTable":
      return "table"
    case "view":
      return "view"
    case "materializedView":
      return "materializedView"
    case "function":
      return "function"
    case "procedure":
      return "procedure"
    case "sequence":
      return "sequence"
    case "enum":
      return "enum"
  }
}

const groupIcon: Record<string, IconName> = {
  tables: "table",
  views: "view",
  materializedViews: "materializedView",
  functions: "function",
  sequences: "sequence",
  types: "enum"
}

const compactNumber = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 })

const base = {
  detail: null,
  icon: null,
  expandable: false,
  expanded: false,
  color: null,
  readOnly: false,
  status: null,
  error: null,
  retryNodeId: null,
  posInSet: 1,
  setSize: 1,
  match: false
} satisfies Partial<TreeRow>

const statusRow = (parentId: string, level: number, result: AsyncResult.AsyncResult<unknown, BackendError>): TreeRow =>
  AsyncResult.isFailure(result)
    ? {
      ...base,
      id: `${parentId}#error`,
      ref: null,
      level,
      label: "Couldn't load",
      status: "error",
      error: Option.getOrNull(AsyncResult.error(result)),
      retryNodeId: parentId
    }
    : { ...base, id: `${parentId}#loading`, ref: null, level, label: "Loading…", status: "loading" }

const emptyRow = (parentId: string, level: number, label: string): TreeRow => ({
  ...base,
  id: `${parentId}#empty`,
  ref: null,
  level,
  label,
  status: "empty"
})

/** Children of an expanded node from a loaded result, or a status row. */
const loaded = <A>(
  parentId: string,
  level: number,
  result: AsyncResult.AsyncResult<A, BackendError>,
  children: (value: A) => ReadonlyArray<TreeRow>
): ReadonlyArray<TreeRow> => AsyncResult.isSuccess(result) ? children(result.value) : [statusRow(parentId, level, result)]

const withPositions = (rows: ReadonlyArray<ReadonlyArray<TreeRow>>): ReadonlyArray<TreeRow> =>
  rows.flatMap((group, index) => group.map((row, i) => (i === 0 ? { ...row, posInSet: index + 1, setSize: rows.length } : row)))

/**
 * The visible rows. With a filter, objects show only when their name
 * contains it, and their ancestors stay as the path to them.
 */
export const flatten = (lookup: Lookup): ReadonlyArray<TreeRow> => {
  const filter = lookup.filter.trim().toLowerCase()
  const filtering = filter !== ""
  const open = (id: string) => lookup.expanded.has(id)

  const objectRows = (
    profile: ConnectionProfile,
    database: string,
    schema: string,
    level: number,
    objects: ReadonlyArray<ObjectInfo>
  ): ReadonlyArray<TreeRow> => {
    const dialect = dialectFor(profile.engine)
    return withPositions(dialect.kindGroups.flatMap((group) => {
      const members = objects.filter((o) => group.kinds.includes(o.kind))
      const visible = filtering ? members.filter((o) => o.name.toLowerCase().includes(filter)) : members
      if (visible.length === 0) return []
      const ref: NodeRef = { _tag: "Group", connectionId: profile.id, database, schema, group: group.id }
      const id = nodeId(ref)
      const expanded = filtering || open(id)
      const groupRow: TreeRow = {
        ...base,
        id,
        ref,
        level,
        label: group.label,
        detail: String(visible.length),
        icon: groupIcon[group.id] ?? "list",
        expandable: true,
        expanded
      }
      if (!expanded) return [[groupRow]]
      return [[
        groupRow,
        ...visible.map((o, i): TreeRow => {
          const target: ObjectTarget = {
            connectionId: profile.id,
            database,
            schema,
            name: o.name,
            kind: o.kind,
            signature: o.signature
          }
          const objectRef: NodeRef = { _tag: "Object", target }
          return {
            ...base,
            id: nodeId(objectRef),
            ref: objectRef,
            level: level + 1,
            label: o.name,
            detail: o.signature !== null
              ? `(${o.signature})`
              : o.rowEstimate !== null && o.rowEstimate > 0
              ? compactNumber.format(o.rowEstimate)
              : null,
            icon: objectIcon(o.kind),
            posInSet: i + 1,
            setSize: visible.length,
            match: filtering
          }
        })
      ]]
    }))
  }

  const schemaRows = (profile: ConnectionProfile, database: string, session: SessionInfo, level: number) =>
  (schemas: ReadonlyArray<SchemaInfo>): ReadonlyArray<TreeRow> => {
    const shown = schemas.filter((s) => lookup.showSystem || !s.isSystem)
    if (shown.length === 0) return [emptyRow(databaseNode(profile.id, database), level, "No schemas")]
    const rows = shown.map((schema, i): ReadonlyArray<TreeRow> => {
      const ref: NodeRef = { _tag: "Schema", connectionId: profile.id, database, schema: schema.name }
      const id = nodeId(ref)
      const expanded = open(id)
      const children = expanded
        ? loaded(id, level + 1, lookup.objects(session.sessionId, schema.name), (objects) => {
          const rows = objectRows(profile, database, schema.name, level + 1, objects)
          return rows.length === 0 ? [emptyRow(id, level + 1, filtering ? "No matches" : "Empty schema")] : rows
        })
        : []
      if (filtering && expanded && children.every((c) => c.status !== null)) return []
      return [{
        ...base,
        id,
        ref,
        level,
        label: schema.name,
        icon: expanded ? "schemaOpen" : "schema",
        expandable: true,
        expanded,
        posInSet: i + 1,
        setSize: shown.length,
        detail: schema.isSystem ? "system" : null
      }, ...children]
    })
    return rows.flat()
  }

  const databaseRows = (profile: ConnectionProfile, level: number) =>
  (databases: ReadonlyArray<DatabaseInfo>): ReadonlyArray<TreeRow> =>
    databases.flatMap((db, i): ReadonlyArray<TreeRow> => {
      const ref: NodeRef = { _tag: "Database", connectionId: profile.id, database: db.name }
      const id = nodeId(ref)
      const expanded = open(id)
      const children = expanded
        ? loaded(
          id,
          level + 1,
          lookup.session(profile.id, db.name),
          (session) =>
            loaded(id, level + 1, lookup.schemas(session.sessionId), schemaRows(profile, db.name, session, level + 1))
        )
        : []
      return [{
        ...base,
        id,
        ref,
        level,
        label: db.name,
        icon: "database",
        expandable: true,
        expanded,
        posInSet: i + 1,
        setSize: databases.length,
        detail: db.isCurrent ? "default" : null
      }, ...children]
    })

  return lookup.connections.flatMap((profile, i): ReadonlyArray<TreeRow> => {
    const ref: NodeRef = { _tag: "Connection", connectionId: profile.id }
    const id = nodeId(ref)
    const expanded = open(id)
    const children = expanded
      ? loaded(
        id,
        2,
        lookup.session(profile.id, null),
        (session) => loaded(id, 2, lookup.databases(session.sessionId), databaseRows(profile, 2))
      )
      : []
    return [{
      ...base,
      id,
      ref,
      level: 1,
      label: profile.name === "" ? `${profile.host}/${profile.database}` : profile.name,
      detail: profile.environment?.label ?? null,
      icon: "connection",
      expandable: true,
      expanded,
      color: profile.color,
      readOnly: profile.readOnly,
      posInSet: i + 1,
      setSize: lookup.connections.length
    }, ...children]
  })
}

/** The rows' ids, for keyboard movement. */
export const parentOf = (rows: ReadonlyArray<TreeRow>, id: string): string | null => {
  const index = rows.findIndex((r) => r.id === id)
  const row = rows[index]
  if (row === undefined) return null
  for (let i = index - 1; i >= 0; i--) {
    if (rows[i]!.level < row.level) return rows[i]!.id
  }
  return null
}
