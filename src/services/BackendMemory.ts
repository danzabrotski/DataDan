/**
 * An in-memory Backend: the test double for service and component tests,
 * and the data source when the UI runs in a plain browser (no Tauri).
 * It keeps secrets in a separate map that nothing returns, like the keychain.
 */
import { Effect, Layer, Redacted } from "effect"
import type { DatabaseInfo, ObjectInfo, SchemaInfo } from "../domain/Catalog.ts"
import { sameCliTarget, type ConnectionProfile, type SessionInfo } from "../domain/Connection.ts"
import { type Project, PROJECT_NAME_MAX, type ProjectIcon } from "../domain/Project.ts"
import type { EditStatement, HistoryEntry, QueryResult, TransactionStatus } from "../domain/Result.ts"
import { Backend, backendError, type BackendShape, type RunQueryRequest } from "./Backend.ts"
import {
  demoOtherObjects,
  demoProfiles,
  demoProjects,
  demoTables,
  detailsOf,
  type MemoryTable,
  resultColumns,
  svgIcon
} from "./demoData.ts"

export interface MemoryOptions {
  /** Defaults to the demo projects (Default project and Acme Analytics). */
  readonly projects?: ReadonlyArray<Project>
  readonly profiles?: ReadonlyArray<ConnectionProfile>
  readonly secrets?: ReadonlyArray<readonly [string, string]>
  readonly tables?: ReadonlyArray<MemoryTable>
  readonly otherObjects?: ReadonlyArray<ObjectInfo>
  /** Answers a query before the default handler; return undefined to fall through. */
  readonly onQuery?: (request: RunQueryRequest) => Effect.Effect<QueryResult, ReturnType<typeof backendError>> | undefined
  /** Simulated latency of every call. */
  readonly latencyMs?: number
}

/** What the fake recorded, for assertions. */
export interface MemoryState {
  readonly projects: Map<string, Project>
  readonly profiles: Map<string, ConnectionProfile>
  readonly secrets: Map<string, string>
  readonly sessions: Map<string, SessionInfo>
  readonly history: Array<HistoryEntry>
  readonly appliedEdits: Array<ReadonlyArray<EditStatement>>
  readonly cancelled: Set<string>
  readonly running: Set<string>
  workspace: unknown
  readonly consoles: Map<string, TransactionStatus>
}

const now = () => new Date().toISOString()

const commandTag = (sql: string, rows: number): string => {
  const keyword = /^\s*(\w+)/.exec(sql)?.[1]?.toUpperCase() ?? "SELECT"
  return keyword === "SELECT" || keyword === "WITH" || keyword === "VALUES" ? `SELECT ${rows}` : keyword
}

const result = (
  request: RunQueryRequest,
  fields: Partial<QueryResult>,
  status: TransactionStatus = "idle"
): QueryResult => ({
  queryId: request.queryId,
  commandTag: "SELECT 0",
  columns: [],
  rows: [],
  hasMore: false,
  affectedRows: null,
  durationMs: 3,
  notices: [],
  transactionStatus: status,
  ...fields
})

const unquote = (name: string): string => name.startsWith("\"") ? name.slice(1, -1).replaceAll("\"\"", "\"") : name

const tableOf = (tables: ReadonlyArray<MemoryTable>, qualified: string): MemoryTable | undefined => {
  const [schema, name] = qualified.split(".").map(unquote)
  return tables.find((t) => t.info.schema === schema && t.info.name === name)
}

/** Applies `col = 'v'` conditions (what FK navigation and edits produce) to small tables. */
const matches = (table: MemoryTable, where: string | undefined) => {
  if (where === undefined) return null
  const conditions = [...where.matchAll(/"?([\w ]+?)"?\s*=\s*'((?:[^']|'')*)'/g)].map((m) => ({
    index: table.columns.findIndex((c) => c.name === m[1]),
    value: m[2]!.replaceAll("''", "'")
  }))
  const contains = [...where.matchAll(/"?([\w ]+?)"?::text ILIKE '%((?:[^']|'')*)%'/g)].map((m) => ({
    index: table.columns.findIndex((c) => c.name === m[1]),
    value: m[2]!.replaceAll("''", "'").replaceAll("\\", "").toLowerCase()
  }))
  if (conditions.length === 0 && contains.length === 0) return null
  if (table.rowCount > 20_000) return null
  const indexes: Array<number> = []
  for (let i = 0; i < table.rowCount; i++) {
    const row = table.row(i)
    if (
      conditions.every((c) => c.index >= 0 && row[c.index] === c.value) &&
      contains.every((c) => c.index >= 0 && (row[c.index] ?? "").toLowerCase().includes(c.value))
    ) indexes.push(i)
  }
  return indexes
}

export const makeMemoryBackend = (options: MemoryOptions = {}): { readonly service: BackendShape; readonly state: MemoryState } => {
  const tables = options.tables ?? demoTables
  const otherObjects = options.otherObjects ?? demoOtherObjects
  const state: MemoryState = {
    projects: new Map((options.projects ?? demoProjects).map((p) => [p.id, p])),
    profiles: new Map((options.profiles ?? demoProfiles).map((p) => [p.id, p])),
    secrets: new Map(options.secrets ?? (options.profiles === undefined ? [["demo-local", "datadan"]] : [])),
    sessions: new Map(),
    history: [],
    appliedEdits: [],
    cancelled: new Set(),
    running: new Set(),
    workspace: null,
    consoles: new Map()
  }
  const delay = <A, E>(effect: Effect.Effect<A, E>) =>
    options.latencyMs === undefined || options.latencyMs === 0 ? effect : Effect.delay(effect, options.latencyMs)

  const session = (command: string, sessionId: string) =>
    Effect.suspend(() => {
      const info = state.sessions.get(sessionId)
      return info === undefined
        ? Effect.fail(backendError(command, "notConnected", "This session is closed. Reconnect and try again."))
        : Effect.succeed(info)
    })

  const runDefault = (request: RunQueryRequest, info: SessionInfo): Effect.Effect<QueryResult, ReturnType<typeof backendError>> => {
    const sql = request.sql.trim()
    const consoleId = request.target._tag === "Console" ? request.target.consoleId : null
    const status = consoleId === null ? "idle" : state.consoles.get(consoleId) ?? "idle"
    const setStatus = (next: TransactionStatus) => {
      if (consoleId !== null) state.consoles.set(consoleId, next)
      return next
    }
    const sleep = /pg_sleep\(\s*([\d.]+)\s*\)/i.exec(sql)
    if (sleep !== null) {
      state.running.add(request.queryId)
      return Effect.sleep(`${Number(sleep[1]) * 1000} millis`).pipe(
        Effect.as(result(request, {
          commandTag: "SELECT 1",
          columns: [{ name: "pg_sleep", typeName: "void", typeOid: 2278, category: "other", tableOid: null, columnId: null }],
          rows: [[""]]
        }, status)),
        Effect.raceFirst(
          Effect.suspend(function loop(): Effect.Effect<never, ReturnType<typeof backendError>> {
            return state.cancelled.has(request.queryId)
              ? Effect.fail(backendError("query_run", "cancelled", "Canceling statement due to user request.", { code: "57014" }))
              : Effect.flatMap(Effect.sleep("20 millis"), loop)
          })
        ),
        Effect.ensuring(Effect.sync(() => state.running.delete(request.queryId)))
      )
    }
    if (/\bselec\s/i.test(sql) || /\bfrom\s+nowhere\b/i.test(sql)) {
      const position = (sql.search(/selec\s|nowhere/i) + 1) || 1
      if (status === "inTransaction") setStatus("failed")
      return Effect.fail(backendError("query_run", "query", "syntax error at or near \"selec\"", { code: "42601", position }))
    }
    if (info.readOnly && /^\s*(insert|update|delete|create|alter|drop|truncate)\b/i.test(sql)) {
      return Effect.fail(backendError("query_run", "readOnly", "This connection is read-only, so it can't change data."))
    }
    if (/^begin\b|^start transaction\b/i.test(sql)) return Effect.succeed(result(request, { commandTag: "BEGIN" }, setStatus("inTransaction")))
    if (/^(commit|end)\b/i.test(sql)) return Effect.succeed(result(request, { commandTag: "COMMIT" }, setStatus("idle")))
    if (/^(rollback|abort)\b/i.test(sql)) return Effect.succeed(result(request, { commandTag: "ROLLBACK" }, setStatus("idle")))
    const count = /^SELECT count\(\*\) FROM (\S+)(?: WHERE (.*))?$/i.exec(sql)
    if (count !== null) {
      const table = tableOf(tables, count[1]!)
      if (table === undefined) return Effect.fail(backendError("query_run", "query", `relation "${count[1]}" does not exist`, { code: "42P01" }))
      const found = matches(table, count[2])
      return Effect.succeed(result(request, {
        commandTag: "SELECT 1",
        columns: [{ name: "count", typeName: "int8", typeOid: 20, category: "integer", tableOid: null, columnId: null }],
        rows: [[String(found === null ? table.rowCount : found.length)]]
      }))
    }
    const page = /^SELECT \* FROM (\S+)(?: WHERE (.*?))?(?: ORDER BY (.*?))?(?: LIMIT (\d+) OFFSET (\d+))?$/i.exec(sql)
    if (page !== null) {
      const table = tableOf(tables, page[1]!)
      if (table === undefined) return Effect.fail(backendError("query_run", "query", `relation "${page[1]}" does not exist`, { code: "42P01" }))
      const found = matches(table, page[2])
      const total = found === null ? table.rowCount : found.length
      const limit = Math.min(Number(page[4] ?? request.maxRows), request.maxRows)
      const offset = Number(page[5] ?? 0)
      const descending = /^"?id"? DESC/i.test(page[3] ?? "")
      const rows: Array<ReadonlyArray<string | null>> = []
      for (let i = offset; i < Math.min(total, offset + limit); i++) {
        const index = descending ? total - 1 - i : i
        rows.push(table.row(found === null ? index : found[index]!))
      }
      return Effect.succeed(result(request, {
        commandTag: `SELECT ${rows.length}`,
        columns: resultColumns(table.columns),
        rows,
        hasMore: offset + limit < total && page[4] === undefined
      }, status))
    }
    if (/^explain/i.test(sql)) {
      const plan = JSON.stringify([{
        Plan: {
          "Node Type": "Seq Scan",
          "Relation Name": "events",
          "Startup Cost": 0,
          "Total Cost": 18334,
          "Plan Rows": 1000000,
          "Plan Width": 120,
          ...(/analyze/i.test(sql) ? { "Actual Total Time": 84.2, "Actual Rows": 1000000, "Actual Loops": 1 } : {})
        },
        ...(/analyze/i.test(sql) ? { "Planning Time": 0.1, "Execution Time": 91.7 } : {})
      }])
      return Effect.succeed(result(request, {
        commandTag: "EXPLAIN",
        columns: [{ name: "QUERY PLAN", typeName: "json", typeOid: 114, category: "json", tableOid: null, columnId: null }],
        rows: [[plan]]
      }, status))
    }
    if (/^\s*(insert|update|delete)\b/i.test(sql)) {
      return Effect.succeed(result(request, { commandTag: `${commandTag(sql, 0)} 1`, affectedRows: 1 }, status))
    }
    const literal = /^select\s+(.+)$/i.exec(sql)
    if (literal !== null) {
      const values = literal[1]!.split(",").map((part) => part.trim())
      return Effect.succeed(result(request, {
        commandTag: "SELECT 1",
        columns: values.map((v, i) => ({
          name: /\bas\s+(\w+)$/i.exec(v)?.[1] ?? "?column?",
          typeName: /^\d+$/.test(v) ? "int4" : "text",
          typeOid: 23 + i,
          category: /^\d+$/.test(v) ? "integer" as const : "text" as const,
          tableOid: null,
          columnId: null
        })),
        rows: [values.map((v) => v.replace(/\s+as\s+\w+$/i, "").replace(/^'(.*)'$/, "$1"))],
        notices: /raise|notice/i.test(sql) ? [{ severity: "NOTICE", code: "00000", message: "hello from the server", detail: null, hint: null }] : []
      }, status))
    }
    return Effect.succeed(result(request, { commandTag: commandTag(sql, 0) }, status))
  }

  const projectError = (command: string, message: string, hint: string | null = null) =>
    backendError(command, "invalidInput", message, { hint })

  const findProject = (command: string, id: string) =>
    Effect.suspend(() => {
      const project = state.projects.get(id)
      return project === undefined
        ? Effect.fail(projectError(command, "This project doesn't exist any more. It may have been deleted."))
        : Effect.succeed(project)
    })

  /** An icon command: the address or path `not-an-image` fails like a page or a text file would. */
  const setIcon = (command: string, projectId: string, input: string, source: ProjectIcon["source"]) =>
    delay(Effect.flatMap(findProject(command, projectId), (project) => {
      if (input.includes("not-an-image")) {
        return Effect.fail(projectError(
          command,
          "That address is a web page, not an image.",
          "Use the address of the image itself: right-click the image and copy its address."
        ))
      }
      const saved: Project = {
        ...project,
        icon: { dataUrl: svgIcon("#0ea5e9", project.name.trim().charAt(0).toUpperCase() || "?"), source },
        updatedAt: now()
      }
      state.projects.set(projectId, saved)
      return Effect.succeed(saved)
    }))

  const deleteConnectionNow = (id: string) => {
    state.profiles.delete(id)
    state.secrets.delete(id)
    for (const [sessionId, info] of state.sessions) if (info.connectionId === id) state.sessions.delete(sessionId)
  }

  const service: BackendShape = {
    listProjects: delay(Effect.sync(() => Array.from(state.projects.values()))),
    saveProject: ({ id, name }) =>
      delay(Effect.suspend(() => {
        const trimmed = name.trim()
        if (trimmed === "") return Effect.fail(projectError("projects_save", "Enter a project name."))
        if (Array.from(trimmed).length > PROJECT_NAME_MAX) {
          return Effect.fail(projectError("projects_save", `The project name is too long; use at most ${PROJECT_NAME_MAX} characters.`))
        }
        for (const other of state.projects.values()) {
          if (other.id !== id && other.name.toLowerCase() === trimmed.toLowerCase()) {
            return Effect.fail(projectError("projects_save", `A project named "${trimmed}" already exists.`, "Choose another name."))
          }
        }
        const existing = state.projects.get(id)
        const saved: Project = existing === undefined
          ? { id, name: trimmed, icon: null, createdAt: now(), updatedAt: now() }
          : { ...existing, name: trimmed, updatedAt: existing.name === trimmed ? existing.updatedAt : now() }
        state.projects.set(id, saved)
        return Effect.succeed(saved)
      })),
    deleteProject: (id) =>
      delay(Effect.suspend(() => {
        if (!state.projects.has(id)) return Effect.void
        if (state.projects.size <= 1) {
          return Effect.fail(projectError("projects_delete", "The last project can't be deleted.", "Create another project first, or rename this one."))
        }
        for (const profile of Array.from(state.profiles.values())) if (profile.projectId === id) deleteConnectionNow(profile.id)
        state.projects.delete(id)
        return Effect.void
      })),
    setProjectIconFromFile: (projectId, path) =>
      setIcon("project_icon_set_file", projectId, path, { _tag: "File", fileName: path.split(/[\\/]/).at(-1) ?? path }),
    setProjectIconFromUrl: (projectId, url) => setIcon("project_icon_set_url", projectId, url, { _tag: "Url", url }),
    previewProjectIcon: (input) =>
      delay(Effect.suspend(() => {
        const text = input._tag === "File" ? input.path : input.url
        if (text.includes("not-an-image")) {
          return Effect.fail(projectError(
            "project_icon_preview",
            "That address is a web page, not an image.",
            "Use the address of the image itself: right-click the image and copy its address."
          ))
        }
        const source: ProjectIcon["source"] = input._tag === "File"
          ? { _tag: "File", fileName: input.path.split(/[\\/]/).at(-1) ?? input.path }
          : { _tag: "Url", url: input.url }
        return Effect.succeed({ dataUrl: svgIcon("#10b981", "★"), source })
      })),
    setProjectIconFromPreview: (projectId, icon) =>
      delay(Effect.map(findProject("project_icon_set_data", projectId), (project) => {
        const saved: Project = { ...project, icon, updatedAt: now() }
        state.projects.set(projectId, saved)
        return saved
      })),
    clearProjectIcon: (projectId) =>
      delay(Effect.map(findProject("project_icon_clear", projectId), (project) => {
        const saved: Project = { ...project, icon: null, updatedAt: now() }
        state.projects.set(projectId, saved)
        return saved
      })),
    manageCli: () => Effect.fail(backendError("cli_manage", "invalidInput", "Open the installed Desktop app to manage the CLI.")),
    listConnections: delay(Effect.sync(() =>
      Array.from(state.profiles.values()).map((p) => ({ ...p, hasPassword: state.secrets.has(p.id) }))
    )),
    saveConnection: (profile, password, cliAccess) =>
      delay(Effect.suspend(() => {
        if (!state.projects.has(profile.projectId)) {
          return Effect.fail(projectError("connections_save", "This connection's project doesn't exist any more.", "Choose another project for the connection."))
        }
        if (password._tag === "Set") state.secrets.set(profile.id, Redacted.value(password.value))
        if (password._tag === "Clear") state.secrets.delete(profile.id)
        const existing = state.profiles.get(profile.id)
        const saved: ConnectionProfile = {
          ...profile,
          cliAccess: existing && (!sameCliTarget(existing, profile) || password._tag !== "Keep") ? "disabled" : cliAccess ?? existing?.cliAccess ?? "disabled",
          hasPassword: state.secrets.has(profile.id),
          createdAt: existing?.createdAt ?? now(),
          updatedAt: now()
        }
        state.profiles.set(profile.id, saved)
        for (const [id, info] of state.sessions) if (info.connectionId === profile.id) state.sessions.delete(id)
        return Effect.succeed(saved)
      })),
    duplicateConnection: (id, newId, name) =>
      delay(Effect.suspend(() => {
        const existing = state.profiles.get(id)
        if (existing === undefined) return Effect.fail(backendError("connections_duplicate", "invalidInput", "That connection no longer exists."))
        const secret = state.secrets.get(id)
        if (secret !== undefined) state.secrets.set(newId, secret)
        const copy = { ...existing, cliAccess: "disabled" as const, id: newId, name, createdAt: now(), updatedAt: now() }
        state.profiles.set(newId, copy)
        return Effect.succeed(copy)
      })),
    deleteConnection: (id) => delay(Effect.sync(() => deleteConnectionNow(id))),
    testConnection: (profile, password) =>
      delay(Effect.suspend(() => {
        if (!state.projects.has(profile.projectId)) {
          return Effect.fail(projectError("connections_test", "This connection's project doesn't exist any more.", "Choose another project for the connection."))
        }
        const secret = password._tag === "Set" ? Redacted.value(password.value) : password._tag === "Keep" ? state.secrets.get(profile.id) : undefined
        if (profile.host === "unreachable.invalid") {
          return Effect.fail(backendError("connections_test", "unreachable", `Couldn't connect to ${profile.host}:${profile.port}: connection refused.`))
        }
        if (secret === "wrong") {
          return Effect.fail(backendError("connections_test", "auth", `password authentication failed for user "${profile.user}"`, { code: "28P01" }))
        }
        return Effect.succeed({ serverVersion: "16.4 (memory)", latencyMs: 2, tls: profile.ssl.mode !== "disable" })
      })),
    openSession: (connectionId, database) =>
      delay(Effect.suspend(() => {
        const profile = state.profiles.get(connectionId)
        if (profile === undefined) return Effect.fail(backendError("session_open", "invalidInput", "That connection no longer exists."))
        if (state.secrets.get(connectionId) === "wrong") {
          return Effect.fail(backendError("session_open", "auth", `password authentication failed for user "${profile.user}"`, { code: "28P01" }))
        }
        const db = database ?? profile.database
        for (const info of state.sessions.values()) {
          if (info.connectionId === connectionId && info.database === db) return Effect.succeed(info)
        }
        const info: SessionInfo = {
          sessionId: `${connectionId}/${db}/${state.sessions.size + 1}`,
          connectionId,
          database: db,
          serverVersion: "16.4",
          user: profile.user,
          readOnly: profile.readOnly
        }
        state.sessions.set(info.sessionId, info)
        return Effect.succeed(info)
      })),
    closeSession: (sessionId) => Effect.sync(() => void state.sessions.delete(sessionId)),
    databases: (sessionId) =>
      delay(Effect.map(session("catalog_databases", sessionId), (info): ReadonlyArray<DatabaseInfo> => [
        { name: info.database, sizeBytes: 812_000_000, isCurrent: true },
        { name: "postgres", sizeBytes: 7_800_000, isCurrent: false }
      ])),
    schemas: (sessionId) =>
      delay(Effect.map(session("catalog_schemas", sessionId), (): ReadonlyArray<SchemaInfo> => [
        { name: "public", owner: "datadan", isSystem: false, comment: "standard public schema" },
        { name: "sales", owner: "datadan", isSystem: false, comment: null },
        { name: "information_schema", owner: "postgres", isSystem: true, comment: null },
        { name: "pg_catalog", owner: "postgres", isSystem: true, comment: null }
      ])),
    objects: (sessionId, schema) =>
      delay(Effect.map(session("catalog_objects", sessionId), () => [
        ...tables.filter((t) => t.info.schema === schema).map((t) => t.info),
        ...otherObjects.filter((o) => o.schema === schema)
      ])),
    details: (request) =>
      delay(Effect.flatMap(session("catalog_details", request.sessionId), () => {
        const table = tables.find((t) => t.info.schema === request.schema && t.info.name === request.name)
        if (table !== undefined) return Effect.succeed(detailsOf(table, tables))
        const other = otherObjects.find((o) => o.schema === request.schema && o.name === request.name)
        if (other === undefined) {
          return Effect.fail(backendError("catalog_details", "query", `${request.schema}.${request.name} doesn't exist anymore.`))
        }
        return Effect.succeed({
          schema: other.schema,
          name: other.name,
          kind: other.kind,
          signature: other.signature,
          owner: "datadan",
          comment: null,
          rowEstimate: null,
          totalBytes: null,
          tableBytes: null,
          indexBytes: null,
          columns: [],
          primaryKey: [],
          indexes: [],
          constraints: [],
          foreignKeys: [],
          referencedBy: [],
          triggers: [],
          enumValues: other.kind === "enum" ? ["signup", "login", "purchase", "refund", "logout"] : null,
          ddl: other.kind === "enum"
            ? `CREATE TYPE ${other.schema}.${other.name} AS ENUM ('signup', 'login', 'purchase', 'refund', 'logout');`
            : `-- ${other.kind} ${other.schema}.${other.name}`
        })
      })),
    diagram: (sessionId) =>
      delay(Effect.map(session("catalog_diagram", sessionId), () => ({
        tables: tables.filter(t => t.info.kind.endsWith("Table") || t.info.kind === "table").map(t => ({
          schema: t.info.schema, name: t.info.name, kind: t.info.kind, accessible: true,
          columns: t.columns.map(({ name, dataType }) => ({ name, dataType })),
          primaryKey: t.columns.filter(c => c.isPrimaryKey).map(c => c.name)
        })),
        foreignKeys: tables.flatMap(t => t.foreignKeys)
      }))),
    completion: (sessionId) =>
      delay(Effect.map(session("catalog_completion", sessionId), () => ({
        defaultSchema: "public",
        schemas: ["public", "sales"].map((schema) => ({
          name: schema,
          objects: tables.filter((t) => t.info.schema === schema).map((t) => ({
            name: t.info.name,
            kind: t.info.kind,
            columns: t.columns.map((c) => ({ name: c.name, dataType: c.dataType }))
          }))
        }))
      }))),
    runQuery: (request) =>
      delay(Effect.flatMap(session("query_run", request.sessionId), (info) => {
        const custom = options.onQuery?.(request)
        const run = custom ?? runDefault(request, info)
        if (request.target._tag !== "Console") return run
        const record = (error: string | null, rows: number | null) =>
          Effect.sync(() =>
            state.history.unshift({
              id: crypto.randomUUID(),
              connectionId: info.connectionId,
              database: info.database,
              sql: request.sql,
              executedAt: now(),
              durationMs: 3,
              rowCount: rows,
              error
            })
          )
        return run.pipe(
          Effect.tap((r) => record(null, r.rows.length)),
          Effect.tapError((e) => record(e.message, null))
        )
      })),
    cancelQuery: (queryId) =>
      Effect.sync(() => {
        state.cancelled.add(queryId)
        return state.running.has(queryId)
      }),
    consoleTransaction: (_sessionId, consoleId, _action) =>
      Effect.sync(() => {
        state.consoles.set(consoleId, "idle")
        return "idle" as const
      }),
    closeConsole: (_sessionId, consoleId) => Effect.sync(() => void state.consoles.delete(consoleId)),
    applyEdits: (sessionId, statements) =>
      delay(Effect.flatMap(session("edits_apply", sessionId), (info) => {
        if (info.readOnly) {
          return Effect.fail(backendError("edits_apply", "readOnly", "This connection is read-only, so it can't change data."))
        }
        state.appliedEdits.push(statements)
        return Effect.succeed({ affectedRows: statements.map((s) => s.expectedRows ?? 1) })
      })),
    history: (connectionId, search, limit) =>
      Effect.sync(() =>
        state.history
          .filter((e) => e.connectionId === connectionId)
          .filter((e) => search === null || e.sql.toLowerCase().includes(search.toLowerCase()))
          .slice(0, limit)
      ),
    clearHistory: (connectionId) =>
      Effect.sync(() => {
        const keep = state.history.filter((e) => e.connectionId !== connectionId)
        state.history.splice(0, state.history.length, ...keep)
      }),
    loadWorkspace: Effect.sync(() => state.workspace),
    saveWorkspace: (workspace) => Effect.sync(() => void (state.workspace = workspace)),
    exportQuery: (sessionId) => Effect.as(session("export_query", sessionId), { rows: 0 }),
    writeTextFile: () => Effect.void
  }
  return { service, state }
}

/** A memory Backend Layer with the demo data, or the given options. */
export const layerMemory = (options: MemoryOptions = {}) =>
  Layer.sync(Backend, () => Backend.of(makeMemoryBackend(options).service))
