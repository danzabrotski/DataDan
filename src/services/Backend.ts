/**
 * The engine-agnostic IPC boundary. Every Tauri command goes through here:
 * requests are built from domain values, responses are decoded with their
 * Schema, and failures become a typed `BackendError`. Components never call
 * this service directly; Queries and Commands capture it.
 */
import { invoke } from "@tauri-apps/api/core"
import { Context, Effect, Layer, Schema } from "effect"
import {
  DiagramCatalog,
  CompletionCatalog,
  DatabaseInfo,
  ObjectDetails,
  ObjectInfo,
  type ObjectKind,
  SchemaInfo
} from "../domain/Catalog.ts"
import {
  ConnectionProfile,
  type ConnectionProfileInput,
  type CliAccess,
  type PasswordChange,
  passwordChangeToWire,
  SessionInfo,
  TestResult
} from "../domain/Connection.ts"
import { AppErrorWire, BackendError, decodeFailure } from "../domain/Errors.ts"
import { type IconInput, Project, ProjectIcon, type ProjectInput } from "../domain/Project.ts"
import {
  type EditStatement,
  EditsResult,
  type ExportFormat,
  ExportResult,
  HistoryEntry,
  QueryResult,
  type QueryTarget,
  TransactionStatus
} from "../domain/Result.ts"

export interface RunQueryRequest {
  readonly sessionId: string
  readonly queryId: string
  readonly sql: string
  readonly maxRows: number
  readonly timeoutMs: number
  readonly target: QueryTarget
}

export interface DetailsRequest {
  readonly sessionId: string
  readonly schema: string
  readonly name: string
  readonly kind: ObjectKind
  readonly signature: string | null
}

export const CliAction = Schema.Literals(["status", "install", "repair", "remove"])
export const CliStatus = Schema.Struct({
  state: Schema.Literals(["absent", "installed", "conflict", "moved"]),
  path: Schema.String,
  directory: Schema.String,
  version: Schema.NullOr(Schema.String),
  detected: Schema.NullOr(Schema.String),
  onPath: Schema.Boolean
})

export interface BackendShape {
  manageCli(action: typeof CliAction.Type): Effect.Effect<typeof CliStatus.Type, BackendError>
  readonly listProjects: Effect.Effect<ReadonlyArray<Project>, BackendError>
  /** Creates or renames a project. */
  saveProject(project: ProjectInput): Effect.Effect<Project, BackendError>
  /** Deletes a project with its connections and their saved passwords; the last project can't be deleted. */
  deleteProject(id: string): Effect.Effect<void, BackendError>
  /** Sets the icon from an image file (an absolute path from the file dialog). */
  setProjectIconFromFile(projectId: string, path: string): Effect.Effect<Project, BackendError>
  /** Sets the icon from an image address; the backend downloads it once. */
  setProjectIconFromUrl(projectId: string, url: string): Effect.Effect<Project, BackendError>
  clearProjectIcon(projectId: string): Effect.Effect<Project, BackendError>
  /** Reads and checks an icon without storing it, to show it before its project exists. */
  previewProjectIcon(input: IconInput): Effect.Effect<ProjectIcon, BackendError>
  /** Stores an icon `previewProjectIcon` returned; the backend checks its bytes again. */
  setProjectIconFromPreview(projectId: string, icon: ProjectIcon): Effect.Effect<Project, BackendError>
  readonly listConnections: Effect.Effect<ReadonlyArray<ConnectionProfile>, BackendError>
  saveConnection(
    profile: ConnectionProfileInput,
    password: PasswordChange,
    cliAccess?: CliAccess
  ): Effect.Effect<ConnectionProfile, BackendError>
  duplicateConnection(id: string, newId: string, name: string): Effect.Effect<ConnectionProfile, BackendError>
  deleteConnection(id: string): Effect.Effect<void, BackendError>
  testConnection(profile: ConnectionProfileInput, password: PasswordChange): Effect.Effect<TestResult, BackendError>
  openSession(connectionId: string, database: string | null): Effect.Effect<SessionInfo, BackendError>
  closeSession(sessionId: string): Effect.Effect<void, BackendError>
  databases(sessionId: string): Effect.Effect<ReadonlyArray<DatabaseInfo>, BackendError>
  schemas(sessionId: string): Effect.Effect<ReadonlyArray<SchemaInfo>, BackendError>
  objects(sessionId: string, schema: string): Effect.Effect<ReadonlyArray<ObjectInfo>, BackendError>
  details(request: DetailsRequest): Effect.Effect<ObjectDetails, BackendError>
  diagram(sessionId: string, schema: string): Effect.Effect<DiagramCatalog, BackendError>
  completion(sessionId: string): Effect.Effect<CompletionCatalog, BackendError>
  runQuery(request: RunQueryRequest): Effect.Effect<QueryResult, BackendError>
  cancelQuery(queryId: string): Effect.Effect<boolean, BackendError>
  consoleTransaction(
    sessionId: string,
    consoleId: string,
    action: "commit" | "rollback"
  ): Effect.Effect<TransactionStatus, BackendError>
  closeConsole(sessionId: string, consoleId: string): Effect.Effect<void, BackendError>
  applyEdits(sessionId: string, statements: ReadonlyArray<EditStatement>): Effect.Effect<EditsResult, BackendError>
  history(connectionId: string, search: string | null, limit: number): Effect.Effect<ReadonlyArray<HistoryEntry>, BackendError>
  clearHistory(connectionId: string): Effect.Effect<void, BackendError>
  readonly loadWorkspace: Effect.Effect<unknown, BackendError>
  saveWorkspace(state: unknown): Effect.Effect<void, BackendError>
  exportQuery(sessionId: string, sql: string, format: ExportFormat, path: string): Effect.Effect<ExportResult, BackendError>
  writeTextFile(path: string, content: string): Effect.Effect<void, BackendError>
}

const decodeAppError = Schema.decodeUnknownOption(AppErrorWire)

/** Turns whatever `invoke` rejected with into a BackendError. */
export const toBackendError = (command: string, cause: unknown): BackendError => {
  const wire = decodeAppError(cause)
  if (wire._tag === "Some") return new BackendError({ command, ...wire.value })
  const message = typeof cause === "string"
    ? cause
    : cause instanceof Error
    ? cause.message
    : "The backend failed without a message."
  return new BackendError({
    command,
    kind: "internal",
    message,
    detail: null,
    hint: null,
    code: null,
    position: null,
    statementIndex: null
  })
}

const Null = Schema.Null
const Unknown = Schema.Unknown

/** Tauri's `invoke`, or a fake of it in tests. */
export type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>

/**
 * Invokes a command and decodes its answer. `request` is wrapped as the
 * command's single `request` argument.
 */
const callWith = (invokeFn: Invoke) =>
<A>(
  command: string,
  schema: Schema.Decoder<A>,
  request?: object
): Effect.Effect<A, BackendError> =>
  Effect.tryPromise({
    try: () => request === undefined ? invokeFn(command) : invokeFn(command, { request }),
    catch: (cause) => toBackendError(command, cause)
  }).pipe(
    Effect.flatMap((raw) =>
      Schema.decodeUnknownEffect(schema)(raw).pipe(
        Effect.mapError((error) => decodeFailure(command, error.message))
      )
    ),
    Effect.withSpan(`Backend.${command}`)
  )

/** The Backend over an `invoke` function. */
export const makeBackend = (invokeFn: Invoke): BackendShape => {
  const call = callWith(invokeFn)
  return {
      manageCli: (action) => call("cli_manage", CliStatus, { action }),
      listProjects: call("projects_list", Schema.Array(Project)),
      saveProject: (project) => call("projects_save", Project, { project }),
      deleteProject: (id) => Effect.asVoid(call("projects_delete", Null, { id })),
      setProjectIconFromFile: (projectId, path) => call("project_icon_set_file", Project, { projectId, path }),
      setProjectIconFromUrl: (projectId, url) => call("project_icon_set_url", Project, { projectId, url }),
      clearProjectIcon: (projectId) => call("project_icon_clear", Project, { projectId }),
      previewProjectIcon: (input) => call("project_icon_preview", ProjectIcon, { input }),
      setProjectIconFromPreview: (projectId, icon) => call("project_icon_set_data", Project, { projectId, icon }),
      listConnections: call("connections_list", Schema.Array(ConnectionProfile)),
      saveConnection: (profile, password, cliAccess) =>
        call("connections_save", ConnectionProfile, { profile, ...(cliAccess && { cliAccess }), password: passwordChangeToWire(password) }),
      duplicateConnection: (id, newId, name) => call("connections_duplicate", ConnectionProfile, { id, newId, name }),
      deleteConnection: (id) => Effect.asVoid(call("connections_delete", Null, { id })),
      testConnection: (profile, password) =>
        call("connections_test", TestResult, { profile, password: passwordChangeToWire(password) }),
      openSession: (connectionId, database) => call("session_open", SessionInfo, { connectionId, database }),
      closeSession: (sessionId) => Effect.asVoid(call("session_close", Null, { sessionId })),
      databases: (sessionId) => call("catalog_databases", Schema.Array(DatabaseInfo), { sessionId }),
      schemas: (sessionId) => call("catalog_schemas", Schema.Array(SchemaInfo), { sessionId }),
      objects: (sessionId, schema) => call("catalog_objects", Schema.Array(ObjectInfo), { sessionId, schema }),
      details: (request) => call("catalog_details", ObjectDetails, request),
      diagram: (sessionId, schema) => call("catalog_diagram", DiagramCatalog, { sessionId, schema }),
      completion: (sessionId) => call("catalog_completion", CompletionCatalog, { sessionId }),
      runQuery: (request) => call("query_run", QueryResult, request),
      cancelQuery: (queryId) => call("query_cancel", Schema.Boolean, { queryId }),
      consoleTransaction: (sessionId, consoleId, action) =>
        call("console_transaction", TransactionStatus, { sessionId, consoleId, action }),
      closeConsole: (sessionId, consoleId) => Effect.asVoid(call("console_close", Null, { sessionId, consoleId })),
      applyEdits: (sessionId, statements) => call("edits_apply", EditsResult, { sessionId, statements }),
      history: (connectionId, search, limit) =>
        call("history_list", Schema.Array(HistoryEntry), { connectionId, search, limit }),
      clearHistory: (connectionId) => Effect.asVoid(call("history_clear", Null, { connectionId })),
      loadWorkspace: call("workspace_load", Unknown),
      saveWorkspace: (state) => Effect.asVoid(call("workspace_save", Null, { state })),
      exportQuery: (sessionId, sql, format, path) =>
        call("export_query", ExportResult, { sessionId, sql, format, path }),
      writeTextFile: (path, content) => Effect.asVoid(call("file_write_text", Null, { path, content }))
  }
}

export class Backend extends Context.Service<Backend, BackendShape>()("datadan/services/Backend") {
  static readonly layerInvoke = (invokeFn: Invoke) => Layer.succeed(Backend, Backend.of(makeBackend(invokeFn)))
  static readonly layerTauri = Backend.layerInvoke((command, args) => invoke<unknown>(command, args))
}

/** Builds a BackendError, for fakes and tests. */
export const backendError = (
  command: string,
  kind: BackendError["kind"],
  message: string,
  extra: Partial<Pick<BackendError, "detail" | "hint" | "code" | "position" | "statementIndex">> = {}
): BackendError =>
  new BackendError({
    command,
    kind,
    message,
    detail: extra.detail ?? null,
    hint: extra.hint ?? null,
    code: extra.code ?? null,
    position: extra.position ?? null,
    statementIndex: extra.statementIndex ?? null
  })
