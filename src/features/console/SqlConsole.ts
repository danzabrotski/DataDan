/**
 * A SQL console on its own server connection: run the statement under the
 * cursor, the selection or the whole script; one result tab per statement;
 * errors underlined at their position; EXPLAIN shown as a plan tree;
 * cancel; transaction state with commit/rollback; searchable history;
 * autocomplete from the catalog.
 */
import { production } from "#domain/Connection"
import { Dialog, ToastProvider } from "effect/ui/kit"
import { Command, Component, Mount, Subscription, UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { Effect, Layer, Option, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Icon } from "../../components/Icon.ts"
import { icons } from "../../components/icons.ts"
import { Badge, Button, dialogPortalClass, EmptyState, ErrorState, formatCount, formatDuration, IconButton, inputClass, Kbd, Loading, Spinner } from "../../components/ui.ts"
import { ErrorKind } from "../../domain/Errors.ts"
import { QueryResult, TransactionStatus } from "../../domain/Result.ts"
import { ConsoleTab } from "../../domain/Workspace.ts"
import { statementAt } from "../../drivers/Dialect.ts"
import { dialectFor } from "../../drivers/dialects.ts"
import { GetCompletion } from "../../queries/Catalog.ts"
import { ListConnections, OpenSession } from "../../queries/Connections.ts"
import { HistoryTag, ListHistory } from "../../queries/History.ts"
import { Backend } from "../../services/Backend.ts"
import { AttachEditor, type EditorEvent } from "./editor.ts"
import { parsePlan } from "./explain.ts"
import { ResultTable } from "./ResultTable.ts"

const Problem = {
  kind: ErrorKind,
  message: Schema.String,
  detail: Schema.NullOr(Schema.String),
  hint: Schema.NullOr(Schema.String),
  code: Schema.NullOr(Schema.String),
  position: Schema.NullOr(Schema.Number)
}

const EntryState = Schema.Literals(["pending", "running", "done", "failed", "cancelled", "skipped"])

const Entry = Schema.Struct({
  id: Schema.String,
  sql: Schema.String,
  /** Where the statement sits in the editor, for error positions. */
  from: Schema.Number,
  explain: Schema.Boolean,
  state: EntryState,
  result: Schema.NullOr(QueryResult),
  error: Schema.NullOr(Schema.Struct(Problem))
})
type Entry = typeof Entry.Type

export const SqlConsoleMessage = UiSchema.TaggedEnum({
  ChangedEditor: { doc: Schema.String, from: Schema.Number, to: Schema.Number },
  SelectedEditor: { from: Schema.Number, to: Schema.Number },
  RequestedRunEditor: { scope: Schema.Literals(["statement", "all"]), doc: Schema.String, from: Schema.Number, to: Schema.Number },
  RequestedExplainEditor: { analyze: Schema.Boolean, doc: Schema.String, from: Schema.Number, to: Schema.Number },
  ConfirmedWrite: {}, CancelledWrite: {},
  ClickedRun: {},
  ClickedRunAll: {},
  ClickedExplain: { analyze: Schema.Boolean },
  ClickedCancel: {},
  SucceededRunStatement: { queryId: Schema.String, result: QueryResult },
  FailedRunStatement: { queryId: Schema.String, ...Problem },
  ClickedResult: { index: Schema.Number },
  ClickedShowError: {},
  ClickedCommit: {},
  ClickedRollback: {},
  SucceededTransaction: { status: TransactionStatus },
  FailedTransaction: { message: Schema.String },
  PickedMaxRows: { value: Schema.Number },
  SaveQuery: { sql: Schema.NullOr(Schema.String) },
  ToggledHistory: {},
  UpdatedHistorySearch: { value: Schema.String },
  ClickedHistoryEntry: { sql: Schema.String },
  ElapsedDraftDelay: {},
  PressedSplitter: { y: Schema.Number },
  MovedSplitter: { y: Schema.Number },
  ReleasedSplitter: {},
  ClickedClearHistory: {}
})
export type SqlConsoleMessage = typeof SqlConsoleMessage.Type

export const SqlConsoleEvents = UiSchema.TaggedEnum({
  StartedQuery: { queryId: Schema.String, label: Schema.String },
  FinishedQuery: {},
  ChangedTransaction: { status: TransactionStatus },
  RequestedSave: { sql: Schema.String, history: Schema.Boolean },
  UpdatedDraft: { sql: Schema.String }
})

const SqlConsoleProps = Schema.Struct({ tab: ConsoleTab, active: Schema.Boolean, elapsedMs: Schema.Number })

const SqlConsoleModel = Schema.Struct({
  pendingWrite: Schema.NullOr(Schema.Struct({
    entries: Schema.Array(Entry), sessionId: Schema.String, target: Schema.String, updatedAt: Schema.String
  })),
  sql: Schema.String,
  savedSql: Schema.String,
  edits: Schema.Number,
  selection: Schema.Struct({ from: Schema.Number, to: Schema.Number }),
  entries: Schema.Array(Entry),
  activeEntry: Schema.Number,
  runId: Schema.Number,
  runningQueryId: Schema.NullOr(Schema.String),
  maxRows: Schema.Number,
  transaction: TransactionStatus,
  historyOpen: Schema.Boolean,
  historySearch: Schema.String,
  error: Schema.NullOr(Schema.Struct({ from: Schema.Number, to: Schema.Number, message: Schema.String })),
  notice: Schema.NullOr(Schema.String),
  editorHeight: Schema.Number,
  resizing: Schema.NullOr(Schema.Struct({ startY: Schema.Number, startHeight: Schema.Number })),
  focusRequest: Schema.Number
})
type SqlConsoleModel = typeof SqlConsoleModel.Type

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export class RunStatement extends Command.Service<RunStatement>()("console/RunStatement", {
  args: {
    sessionId: Schema.String,
    consoleId: Schema.String,
    queryId: Schema.String,
    sql: Schema.String,
    maxRows: Schema.Number
  },
  success: SqlConsoleMessage,
  mode: "queue",
  invalidates: () => [HistoryTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ consoleId, maxRows, queryId, sessionId, sql }) =>
      backend.runQuery({ sessionId, queryId, sql, maxRows, timeoutMs: 0, target: { _tag: "Console", consoleId } }).pipe(
        Effect.match({
          onSuccess: (result) => SqlConsoleMessage.SucceededRunStatement({ queryId, result }),
          onFailure: (error) =>
            SqlConsoleMessage.FailedRunStatement({
              queryId,
              kind: error.kind,
              message: error.message,
              detail: error.detail,
              hint: error.hint,
              code: error.code,
              position: error.position
            })
        }),
        // If the console goes away mid-run, the server stops too.
        Effect.onInterrupt(() => Effect.ignore(backend.cancelQuery(queryId)))
      )
  }))
}

export class CancelStatement extends Command.Service<CancelStatement>()("console/CancelStatement", { args: { queryId: Schema.String } }) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ queryId }) => Effect.ignore(backend.cancelQuery(queryId))
  }))
}

export class EndTransaction extends Command.Service<EndTransaction>()("console/EndTransaction", {
  args: { sessionId: Schema.String, consoleId: Schema.String, action: Schema.Literals(["commit", "rollback"]) },
  success: SqlConsoleMessage,
  mode: "queue"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ action, consoleId, sessionId }) =>
      backend.consoleTransaction(sessionId, consoleId, action).pipe(Effect.match({
        onSuccess: (status) => SqlConsoleMessage.SucceededTransaction({ status }),
        onFailure: (error) => SqlConsoleMessage.FailedTransaction({ message: error.message })
      }))
  }))
}

export class ClearHistory extends Command.Service<ClearHistory>()("console/ClearHistory", {
  args: { connectionId: Schema.String },
  invalidates: () => [HistoryTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ connectionId }) => Effect.ignore(backend.clearHistory(connectionId))
  }))
}

// ---------------------------------------------------------------------------
// Definition
// ---------------------------------------------------------------------------

const SqlConsoleDef = Html.component({
  name: "SqlConsole",
  props: SqlConsoleProps,
  model: SqlConsoleModel,
  message: SqlConsoleMessage,
  events: SqlConsoleEvents,
  queries: {
    connections: { query: ListConnections, args: () => ({}) },
    session: { query: OpenSession, args: ({ props }) => ({ connectionId: props.tab.connectionId, database: props.tab.database }) },
    completion: {
      query: GetCompletion,
      args: ({ queries }) => AsyncResult.isSuccess(queries.session) ? { sessionId: queries.session.value.sessionId, revision: 0 } : undefined
    },
    history: {
      query: ListHistory,
      debounce: "150 millis",
      args: ({ model, props }) => model.historyOpen ? { connectionId: props.tab.connectionId, search: model.historySearch } : undefined
    }
  },
  restore: false
})

type Queries = Parameters<Parameters<typeof SqlConsoleDef.view>[0]>[0]["queries"]

const sessionIdOf = (queries: Queries): string | null =>
  AsyncResult.isSuccess(queries.session) ? queries.session.value.sessionId : null

const queryIdFor = (tabId: string, runId: number, index: number) => `${tabId}#${runId}.${index}`

const labelOf = (sql: string) => {
  const line = sql.trim().split("\n")[0] ?? ""
  return line.length > 48 ? `${line.slice(0, 48)}…` : line
}

/** The statements a run covers: the selection's, the one under the cursor, or all. */
const statementsFor = (doc: string, from: number, to: number, scope: "statement" | "all") => {
  const dialect = dialectFor("postgres")
  if (scope === "all") return dialect.splitStatements(doc)
  if (from !== to) {
    const start = Math.min(from, to)
    return dialect.splitStatements(doc.slice(start, Math.max(from, to))).map((s) => ({ ...s, from: s.from + start, to: s.to + start }))
  }
  const statement = statementAt(dialect.splitStatements(doc), from)
  return statement === undefined ? [] : [statement]
}

const entryFor = (runId: number, index: number, statement: { sql: string; from: number }, explain: boolean): Entry => ({
  id: `${runId}.${index}`,
  sql: statement.sql,
  from: statement.from,
  explain,
  state: index === 0 ? "running" : "pending",
  result: null,
  error: null
})

/** The editor range of a server error position (1-based, in the statement): the word there. */
const errorRange = (doc: string, entry: Entry, position: number, message: string) => {
  const from = Math.max(0, Math.min(doc.length, entry.from + position - 1))
  let to = from
  while (to < doc.length && /[\w$."]/.test(doc[to]!)) to++
  return { from, to: Math.max(to, from + 1), message }
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export const SqlConsoleNoDeps = SqlConsoleDef.make({
  init: ({ props }) => ({
    pendingWrite: null,
    sql: props.tab.sql,
    savedSql: props.tab.sql,
    edits: 0,
    selection: { from: props.tab.sql.length, to: props.tab.sql.length },
    entries: [],
    activeEntry: 0,
    runId: 0,
    runningQueryId: null,
    maxRows: 1000,
    transaction: "idle" as const,
    historyOpen: false,
    historySearch: "",
    error: null,
    notice: null,
    editorHeight: 280,
    resizing: null,
    focusRequest: 1
  }),
  update: {
    ChangedEditor: ($, { doc, from, to }) => $.evolve({ sql: doc, selection: { from, to }, edits: $.model.edits + 1, error: null, notice: null }),
    SelectedEditor: ($, { from, to }) => $.evolve({ selection: { from, to } }),
    RequestedRunEditor: ($, { doc, from, scope, to }) => startRun($, doc, from, to, scope, null),
    RequestedExplainEditor: ($, { analyze, doc, from, to }) => startRun($, doc, from, to, "statement", { analyze }),
    CancelledWrite: $ => $.evolve({ pendingWrite: null }),
    ConfirmedWrite: $ => {
      const pending = $.model.pendingWrite
      if (!pending) return $.model
      const profile = profileFor($)
      if (pending.sessionId !== sessionIdOf($.queries) || profile?.updatedAt !== pending.updatedAt ||
          pending.target !== profile.name + " / " + $.props.tab.database) {
        return $.evolve({ pendingWrite: null, notice: "Connection changed. Review the target and run again." })
      }
      return submitBatch($, $.model.sql, pending.sessionId, pending.entries)
    },
    ClickedRun: ($) => startRun($, $.model.sql, $.model.selection.from, $.model.selection.to, "statement", null),
    ClickedRunAll: ($) => startRun($, $.model.sql, 0, 0, "all", null),
    ClickedExplain: ($, { analyze }) => startRun($, $.model.sql, $.model.selection.from, $.model.selection.to, "statement", { analyze }),
    ClickedCancel: ($) => $.model.runningQueryId === null ? $.model : $.run(CancelStatement.make({ queryId: $.model.runningQueryId })),
    SucceededRunStatement: ($, { queryId, result }) => {
      if (queryId !== $.model.runningQueryId) return $.model
      const index = $.model.entries.findIndex((e) => e.state === "running")
      const entries = $.model.entries.map((e, i) => (i === index ? { ...e, state: "done" as const, result } : e))
      const next = entries.findIndex((e) => e.state === "pending")
      const transactionChanged = result.transactionStatus !== $.model.transaction
      const sessionId = sessionIdOf($.queries)
      if (next !== -1 && sessionId !== null) {
        const nextId = queryIdFor($.props.tab.id, $.model.runId, next)
        const step = $.evolve({
          entries: entries.map((e, i) => (i === next ? { ...e, state: "running" as const } : e)),
          runningQueryId: nextId,
          transaction: result.transactionStatus,
          activeEntry: next
        }).run(RunStatement.make({ sessionId, consoleId: $.props.tab.id, queryId: nextId, sql: entries[next]!.sql, maxRows: $.model.maxRows }))
          .emit(SqlConsoleEvents.StartedQuery({ queryId: nextId, label: labelOf(entries[next]!.sql) }))
        return transactionChanged ? step.emit(SqlConsoleEvents.ChangedTransaction({ status: result.transactionStatus })) : step
      }
      // Show the last result that has rows, else the last one.
      const withRows = entries.map((e, i) => (e.result !== null && e.result.columns.length > 0 ? i : -1)).filter((i) => i >= 0)
      const step = $.evolve({
        entries,
        runningQueryId: null,
        transaction: result.transactionStatus,
        activeEntry: withRows.at(-1) ?? entries.length - 1
      }).emit(SqlConsoleEvents.FinishedQuery())
      return transactionChanged ? step.emit(SqlConsoleEvents.ChangedTransaction({ status: result.transactionStatus })) : step
    },
    FailedRunStatement: ($, { queryId, ...problem }) => {
      if (queryId !== $.model.runningQueryId) return $.model
      const index = $.model.entries.findIndex((e) => e.state === "running")
      const cancelled = problem.kind === "cancelled"
      const entries = $.model.entries.map((e, i) =>
        i === index
          ? { ...e, state: cancelled ? "cancelled" as const : "failed" as const, error: problem }
          : e.state === "pending"
          ? { ...e, state: "skipped" as const }
          : e
      )
      const entry = entries[index]
      const transaction: TransactionStatus = $.model.transaction === "inTransaction" ? "failed" : $.model.transaction
      const error = entry !== undefined && problem.position !== null ? errorRange($.model.sql, entry, problem.position, problem.message) : null
      const step = $.evolve({ entries, runningQueryId: null, activeEntry: Math.max(0, index), error, transaction })
        .emit(SqlConsoleEvents.FinishedQuery())
      return transaction !== $.model.transaction ? step.emit(SqlConsoleEvents.ChangedTransaction({ status: transaction })) : step
    },
    ClickedResult: ($, { index }) => $.evolve({ activeEntry: index }),
    ClickedShowError: ($) => $.evolve({ focusRequest: $.model.focusRequest + 1 }),
    ClickedCommit: ($) => endTransaction($, "commit"),
    ClickedRollback: ($) => endTransaction($, "rollback"),
    SucceededTransaction: ($, { status }) =>
      $.evolve({ transaction: status }).emit(SqlConsoleEvents.ChangedTransaction({ status })),
    FailedTransaction: ($, { message }) =>
      $.evolve({ notice: message }).send(ToastProvider, { _tag: "RequestedAdd", toast: { id: "transaction", title: "Transaction", description: message, type: "error" } }),
    PickedMaxRows: ($, { value }) => $.evolve({ maxRows: value }),
    ToggledHistory: ($) => $.evolve({ historyOpen: !$.model.historyOpen }),
    UpdatedHistorySearch: ($, { value }) => $.evolve({ historySearch: value }),
    SaveQuery: ($, { sql }) => $.emit(SqlConsoleEvents.RequestedSave({ sql: sql ?? $.model.sql, history: sql !== null })),
    ClickedHistoryEntry: ($, { sql }) =>
      $.evolve({
        sql: $.model.sql.trim() === "" ? sql : `${$.model.sql.replace(/\s*$/, "")}\n\n${sql}`,
        edits: $.model.edits + 1,
        focusRequest: $.model.focusRequest + 1
      }),
    ElapsedDraftDelay: ($) =>
      $.model.sql === $.model.savedSql ? $.model : $.evolve({ savedSql: $.model.sql }).emit(SqlConsoleEvents.UpdatedDraft({ sql: $.model.sql })),
    PressedSplitter: ($, { y }) => $.evolve({ resizing: { startY: y, startHeight: $.model.editorHeight } }),
    MovedSplitter: ($, { y }) =>
      $.model.resizing === null ? $.model : $.evolve({ editorHeight: Math.round(Math.max(96, Math.min(1400, $.model.resizing.startHeight + y - $.model.resizing.startY))) }),
    ReleasedSplitter: ($) => $.evolve({ resizing: null }),
    ClickedClearHistory: ($) => $.run(ClearHistory.make({ connectionId: $.props.tab.connectionId }))
  },
  subscriptions: ({ model, props }) => [
    model.sql !== model.savedSql &&
    Subscription.make(`draft:${model.edits}`, Stream.fromEffect(Effect.as(Effect.sleep("700 millis"), SqlConsoleMessage.ElapsedDraftDelay()))),
    props.active && model.runningQueryId !== null &&
    HtmlSubscription.onDocument("keydown", ({ ctrl, key, meta }) =>
      ((meta || ctrl) && key === ".") || key === "Escape" ? SqlConsoleMessage.ClickedCancel() : undefined, { preventDefault: true })
  ],
  view: (h, model) => {
    const sessionId = sessionIdOf(h.queries)
    const session = AsyncResult.isSuccess(h.queries.session) ? h.queries.session.value : null
    const running = model.runningQueryId !== null
    const completion = AsyncResult.isSuccess(h.queries.completion) ? h.queries.completion.value : null
    const entry = model.entries[model.activeEntry]
    return h.div.class("flex h-full min-h-0", model.resizing !== null && "cursor-row-resize select-none").children(
      h.div.class("flex min-w-0 flex-1 flex-col").children(
        // Toolbar
        h.div.class("flex h-10 shrink-0 items-center gap-1.5 border-b border-border px-2").children(
          Button(h, { variant: "run", size: "md" }).attrs({ "aria-keyshortcuts": "Meta+Enter" }).disabled(running || sessionId === null)
            .on("click", SqlConsoleMessage.ClickedRun()).children(Icon(h, icons.run, { size: 13 }), "Run"),
          IconButton(h, { icon: "list", label: "Run all statements", shortcut: "⇧⌘↵" }).disabled(running || sessionId === null)
            .on("click", SqlConsoleMessage.ClickedRunAll()),
          IconButton(h, { icon: "explain", label: "Explain", shortcut: "⌘E" }).disabled(running || sessionId === null)
            .on("click", SqlConsoleMessage.ClickedExplain({ analyze: false })),
          IconButton(h, { icon: "tuning", label: "Explain analyze (runs the statement)", shortcut: "⇧⌘E" }).disabled(running || sessionId === null)
            .on("click", SqlConsoleMessage.ClickedExplain({ analyze: true })),
          running &&
            Button(h, { variant: "danger", size: "md" }).on("click", SqlConsoleMessage.ClickedCancel())
              .children(Icon(h, icons.cancel, { size: 13 }), `Cancel · ${formatDuration(h.props.elapsedMs)}`),
          h.div.class("mx-1 h-5 w-px bg-border"),
          model.transaction !== "idle" && h.div.class("flex items-center gap-1").children(
            Badge(h, model.transaction === "failed" ? "danger" : "warning").children(model.transaction === "failed" ? "Transaction failed" : "In transaction"),
            Button(h, { size: "sm" }).disabled(running || model.transaction === "failed").on("click", SqlConsoleMessage.ClickedCommit()).children("Commit"),
            Button(h, { size: "sm" }).disabled(running).on("click", SqlConsoleMessage.ClickedRollback()).children("Rollback")
          ),
          h.span.class("flex-1"),
          session?.readOnly === true && Badge(h, "warning").children(Icon(h, icons.readOnly, { size: 11 }), "Read-only"),
          h.label.class("flex items-center gap-1.5 text-xs text-fg-muted").children(
            "Limit",
            h.select.class(inputClass, "h-6 w-auto pr-6 text-xs").attr("aria-label", "Maximum rows")
              .on("change", ({ value }) => SqlConsoleMessage.PickedMaxRows({ value: Number(value) }))
              .children([100, 500, 1000, 5000, 10000, 50000].map((n) =>
                h.option.key(String(n)).attr("value", String(n)).selected(model.maxRows === n).children(formatCount(n))
              ))
          ),
          Button(h, { size: "sm" }).disabled(!model.sql.trim()).on("click", SqlConsoleMessage.SaveQuery({ sql: null })).children("Save query…"),
          IconButton(h, { icon: "history", label: "History", active: model.historyOpen }).on("click", SqlConsoleMessage.ToggledHistory())
        ),
        // Editor
        h.div.class("min-h-0 shrink-0 overflow-hidden").attr("style", `height:${model.editorHeight}px`).onMount(
          AttachEditor({
            doc: model.sql,
            readOnly: false,
            placeholder: "Write SQL. ⌘↵ runs the statement under the cursor or the selection, ⇧⌘↵ runs everything.",
            completion,
            error: model.error,
            focusRequest: h.props.active ? model.focusRequest : 0
          }).pipe(Mount.map((event: EditorEvent) => {
            switch (event._tag) {
              case "Changed":
                return SqlConsoleMessage.ChangedEditor(event)
              case "Selected":
                return SqlConsoleMessage.SelectedEditor(event)
              case "RequestedRun":
                return SqlConsoleMessage.RequestedRunEditor(event)
              case "RequestedExplain":
                return SqlConsoleMessage.RequestedExplainEditor(event)
            }
          }))
        ),
        // Splitter
        h.div.class("group relative h-[7px] shrink-0 cursor-row-resize border-y border-border bg-bg-subtle")
          .attrs({ role: "separator", "aria-orientation": "horizontal", "aria-label": "Resize editor" })
          .on("pointerdown", ({ y }) => SqlConsoleMessage.PressedSplitter({ y }), { preventDefault: true, capturePointer: true })
          .on("pointermove", ({ y }) => model.resizing === null ? undefined : SqlConsoleMessage.MovedSplitter({ y }))
          .on("pointerup", SqlConsoleMessage.ReleasedSplitter())
          .children(h.span.class("absolute left-1/2 top-[1px] h-[3px] w-8 -translate-x-1/2 rounded-full bg-border-strong group-hover:bg-accent")),
        // Results
        h.div.class("flex min-h-0 flex-1 flex-col").children(
          model.entries.length === 0
            ? EmptyState(h, {
              icon: "run",
              title: sessionId === null ? "Connecting…" : "Run a statement to see results",
              detail: model.notice ?? `${h.props.tab.database} · results show here, one tab per statement.`
            })
            : [
              h.div.class("flex h-8 shrink-0 items-stretch overflow-x-auto border-b border-border bg-bg-subtle [scrollbar-width:none]")
                .attrs({ role: "tablist", "aria-label": "Results" }).children(
                  model.entries.map((e, i) =>
                    h.button.key(e.id).class(
                      "flex shrink-0 items-center gap-1.5 border-r border-border px-3 text-xs",
                      i === model.activeEntry ? "bg-bg text-fg" : "text-fg-muted hover:bg-bg-hover"
                    ).attrs({ type: "button", role: "tab", "aria-selected": i === model.activeEntry ? "true" : "false", title: e.sql })
                      .on("click", SqlConsoleMessage.ClickedResult({ index: i }))
                      .children(
                        e.state === "running"
                          ? Spinner(h, 10)
                          : e.state === "failed"
                          ? Icon(h, icons.warning, { size: 12, class: "text-danger" })
                          : e.state === "cancelled"
                          ? Icon(h, icons.cancel, { size: 12, class: "text-warning" })
                          : e.state === "done"
                          ? Icon(h, e.explain ? icons.explain : icons.check, { size: 12, class: "text-success" })
                          : Icon(h, icons.more, { size: 12, class: "text-fg-subtle" }),
                        h.span.class("font-mono").children(
                          e.result !== null ? `${i + 1} · ${e.explain ? "EXPLAIN" : e.result.commandTag}` : `${i + 1} · ${labelOf(e.sql)}`
                        )
                      )
                  )
                ),
              entry === undefined ? null : EntryView(h, entry)
            ]
        )
      ),
      model.historyOpen && HistoryPanel(h, model),
      Dialog(h, {
        props: { open: model.pendingWrite !== null && h.props.active },
        onEmit: { RequestedClose: () => SqlConsoleMessage.CancelledWrite(), RequestedOpen: () => undefined, Settled: () => undefined },
        view: d => h.div.class("contents").children(d.portal(h.div.class(dialogPortalClass))?.children(
          d.backdrop(h.div.class("fixed inset-0 bg-scrim")),
          d.viewport(h.div.class("fixed inset-0 grid place-items-center p-6")).children(
            d.popup(h.div.class("flex max-h-[80vh] w-full max-w-xl flex-col gap-3 rounded-xl border border-border bg-bg-elevated-solid p-5 shadow-pop")).children(
              d.title(h.h2.class("font-semibold text-danger")).children("Run SQL on Production?"),
              d.description(h.p.class("break-all text-sm")).children(model.pendingWrite?.target ?? ""),
              h.div.class("overflow-auto").children((model.pendingWrite?.entries ?? []).map(e =>
                h.pre.key(e.id).class("whitespace-pre-wrap break-all border-t border-border py-2 text-xs").children(e.sql))),
              h.div.class("flex justify-end gap-2").children(
                Button(h).on("click", SqlConsoleMessage.CancelledWrite()).children("Cancel"),
                Button(h, { variant: "danger" }).on("click", SqlConsoleMessage.ConfirmedWrite()).children("Run on Production"))
            )
          )
        ))
      })
    )
  }
})

type Self = Parameters<typeof anyUpdate>[0]
const anyUpdate = SqlConsoleDef.update(($) => $.model)

const profileFor = ($: Self) => AsyncResult.isSuccess($.queries.connections)
  ? $.queries.connections.value.find(p => p.id === $.props.tab.connectionId) : undefined

function startRun(
  $: Self,
  doc: string,
  from: number,
  to: number,
  scope: "statement" | "all",
  explain: { readonly analyze: boolean } | null
) {
  const sessionId = sessionIdOf($.queries)
  if (sessionId === null || $.model.runningQueryId !== null || $.model.pendingWrite) return $.model
  if (!profileFor($)) return $.evolve({ notice: "Connection settings are unavailable." })
  const dialect = dialectFor("postgres")
  const statements = statementsFor(doc, from, to, scope)
  if (statements.length === 0) return $.evolve({ sql: doc, notice: "Nothing to run: the cursor isn't in a statement." })
  const first = statements[0]!
  if (explain?.analyze === true && dialect.isWrite(first.sql) && $.model.transaction !== "inTransaction") {
    return $.evolve({
      sql: doc,
      notice: "EXPLAIN ANALYZE runs the statement. Start a transaction (BEGIN) first, then roll it back afterwards."
    }).send(ToastProvider, {
      _tag: "RequestedAdd",
      toast: { id: "explain", title: "Not run", description: "EXPLAIN ANALYZE would change data. Run BEGIN first, then ROLLBACK.", type: "error" }
    })
  }
  const runId = $.model.runId + 1
  const queued = explain === null ? statements : [{ ...first, sql: dialect.explainSql(first.sql, explain) }]
  const entries = queued.map((s, i) => entryFor(runId, i, { sql: s.sql, from: explain === null ? s.from : first.from }, explain !== null))
  const profile = profileFor($)
  if (profile && production(profile)?.confirmSql && entries.some(e => dialect.isWrite(e.sql))) {
    return $.evolve({ sql: doc, pendingWrite: {
      entries, sessionId, updatedAt: profile.updatedAt, target: profile.name + " / " + $.props.tab.database
    } })
  }
  return submitBatch($, doc, sessionId, entries)
}

function submitBatch($: Self, doc: string, sessionId: string, entries: readonly Entry[]) {
  const runId = $.model.runId + 1
  const queryId = queryIdFor($.props.tab.id, runId, 0)
  return $.evolve({ pendingWrite: null, sql: doc, runId, entries, activeEntry: 0, runningQueryId: queryId, error: null, notice: null })
    .run(RunStatement.make({ sessionId, consoleId: $.props.tab.id, queryId, sql: entries[0]!.sql, maxRows: $.model.maxRows }))
    .emit(SqlConsoleEvents.StartedQuery({ queryId, label: labelOf(entries[0]!.sql) }))
}

function endTransaction($: Self, action: "commit" | "rollback") {
  const sessionId = sessionIdOf($.queries)
  return sessionId === null ? $.model : $.run(EndTransaction.make({ sessionId, consoleId: $.props.tab.id, action }))
}

const EntryView = SqlConsoleDef.fragment((h, entry: Entry) => {
  switch (entry.state) {
    case "pending":
    case "running":
      return h.div.class("flex flex-1 items-center justify-center gap-2 text-sm text-fg-muted").attr("role", "status").children(
        Spinner(h, 14),
        entry.state === "running" ? `Running… ${formatDuration(h.props.elapsedMs)}` : "Waiting…",
        entry.state === "running" && Button(h, { size: "sm" }).on("click", SqlConsoleMessage.ClickedCancel()).children("Cancel"),
        entry.state === "running" && h.span.class("flex items-center gap-1 text-xs text-fg-subtle").children(Kbd(h, "⌘."), "cancels")
      )
    case "skipped":
      return EmptyState(h, { icon: "info", title: "Not run", detail: "An earlier statement failed, so the rest of the script stopped." })
    case "failed":
    case "cancelled":
      return h.div.class("flex flex-1 flex-col items-center justify-center gap-2 overflow-auto").children(
        entry.error === null ? null : h.div.class("max-w-[64ch]").children(ErrorState(h, { error: entry.error, compact: true })),
        entry.error?.position != null && entry.state === "failed" &&
          Button(h, { size: "sm" }).on("click", SqlConsoleMessage.ClickedShowError()).children("Show in editor"),
        h.p.class("max-w-[64ch] truncate font-mono text-2xs text-fg-subtle").children(entry.sql.replace(/\s+/g, " "))
      )
    case "done": {
      const result = entry.result
      if (result === null) return null
      const notices = result.notices.length > 0 &&
        h.ul.class("max-h-24 shrink-0 overflow-auto border-t border-border bg-bg-subtle px-3 py-1.5 font-mono text-2xs").attr("aria-label", "Notices")
          .children(result.notices.map((n, i) =>
            h.li.key(String(i)).class(n.severity === "WARNING" ? "text-warning" : "text-fg-muted").children(`${n.severity}: ${n.message}${n.detail === null ? "" : ` — ${n.detail}`}`)
          ))
      const footer = h.div.class("flex h-7 shrink-0 items-center gap-3 border-t border-border px-3 text-2xs text-fg-muted tabular").children(
        h.span.children(result.columns.length > 0
          ? `${formatCount(result.rows.length)} row${result.rows.length === 1 ? "" : "s"}${result.hasMore ? ` (first ${formatCount(result.rows.length)}; more available — raise the limit)` : ""}`
          : result.affectedRows !== null
          ? `${formatCount(result.affectedRows)} row${result.affectedRows === 1 ? "" : "s"} affected`
          : result.commandTag),
        h.span.children(formatDuration(result.durationMs)),
        h.span.class("min-w-0 flex-1 truncate font-mono").children(entry.sql.replace(/\s+/g, " "))
      )
      if (entry.explain) {
        const text = result.rows.map((r) => r[0] ?? "").join("\n")
        return h.div.class("flex min-h-0 flex-1 flex-col").children(PlanView(h, text), notices, footer)
      }
      if (result.columns.length === 0) {
        return h.div.class("flex min-h-0 flex-1 flex-col").children(
          h.div.class("flex flex-1 flex-col items-center justify-center gap-1").children(
            Icon(h, icons.check, { size: 22, class: "text-success" }),
            h.p.class("font-mono text-sm").children(result.commandTag),
            h.p.class("text-xs text-fg-muted").children(`Finished in ${formatDuration(result.durationMs)}`)
          ),
          notices,
          footer
        )
      }
      return h.div.class("flex min-h-0 flex-1 flex-col").children(
        h.div.class("relative min-h-0 flex-1").children(
          ResultTable(h, { key: entry.id, props: { columns: result.columns, rows: result.rows, name: "result" } })
        ),
        notices,
        footer
      )
    }
  }
})

const PlanView = SqlConsoleDef.fragment((h, text: string) =>
  Option.match(parsePlan(text), {
    onNone: () => h.pre.class("selectable min-h-0 flex-1 overflow-auto p-3 font-mono text-xs").children(text),
    onSome: (plan) => {
      const maxSelf = Math.max(1e-9, ...plan.nodes.map((n) => n.selfMs ?? 0))
      const maxCost = Math.max(1e-9, ...plan.nodes.map((n) => n.totalCost ?? 0))
      return h.div.class("min-h-0 flex-1 overflow-auto").children(
        h.div.class("flex gap-4 border-b border-border px-3 py-2 text-xs text-fg-muted").children(
          plan.planningMs !== null && h.span.children(`Planning ${formatDuration(plan.planningMs)}`),
          plan.executionMs !== null && h.span.class("font-medium text-fg").children(`Execution ${formatDuration(plan.executionMs)}`),
          !plan.analyzed && h.span.children("Estimates only — use Explain analyze for real timings")
        ),
        h.ol.class("selectable py-1").attr("aria-label", "Query plan").children(
          plan.nodes.map((node, i) => {
            const share = plan.analyzed ? (node.selfMs ?? 0) / maxSelf : (node.totalCost ?? 0) / maxCost
            const misestimate = node.actualRows !== null && node.estimatedRows !== null && node.estimatedRows > 0 &&
              (node.actualRows / node.estimatedRows > 10 || node.estimatedRows / Math.max(1, node.actualRows) > 10)
            return h.li.key(String(i)).class("relative flex items-start gap-3 py-1 pr-3 hover:bg-bg-hover").attr("style", `padding-left:${12 + node.depth * 18}px`).children(
              h.span.class("absolute inset-y-1 left-0 rounded-r-sm bg-accent-soft").attrs({ "aria-hidden": "true", style: `width:${Math.round(share * 100)}%` }),
              h.div.class("relative min-w-0 flex-1").children(
                h.p.class("text-sm").children(node.depth > 0 ? "↳ " : "", h.span.class("font-medium").children(node.title)),
                node.detail.map((d, j) => h.p.key(String(j)).class("truncate font-mono text-2xs text-fg-muted").children(d))
              ),
              h.div.class("relative shrink-0 text-right font-mono text-2xs text-fg-muted tabular").children(
                node.selfMs !== null && h.p.class("text-fg").children(`${formatDuration(node.selfMs)} self`),
                h.p.class(misestimate && "text-warning").children(
                  node.actualRows !== null
                    ? `${formatCount(node.actualRows)} rows (est. ${formatCount(node.estimatedRows ?? 0)})${node.loops !== null && node.loops > 1 ? ` × ${node.loops}` : ""}`
                    : `est. ${formatCount(node.estimatedRows ?? 0)} rows · cost ${node.totalCost?.toFixed(1) ?? "?"}`
                )
              )
            )
          })
        )
      )
    }
  })
)

const timeFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })

const HistoryPanel = SqlConsoleDef.fragment((h, model: SqlConsoleModel) =>
  h.aside.class("flex w-80 shrink-0 flex-col border-l border-border bg-bg-subtle").attr("aria-label", "Query history").children(
    h.div.class("flex h-10 items-center gap-2 border-b border-border px-3").children(
      h.h3.class("flex-1 text-xs font-semibold").children("History"),
      h.button.class("text-2xs text-fg-subtle hover:text-danger").attr("type", "button").on("click", SqlConsoleMessage.ClickedClearHistory()).children("Clear"),
      IconButton(h, { icon: "close", label: "Close history", size: "sm", tooltipSide: "left" }).on("click", SqlConsoleMessage.ToggledHistory())
    ),
    h.div.class("p-2").children(
      h.input.class(inputClass, "bg-bg").attrs({ type: "search", placeholder: "Search history", "aria-label": "Search history", spellcheck: "false" })
        .value(model.historySearch).on("input", ({ value }) => SqlConsoleMessage.UpdatedHistorySearch({ value }))
    ),
    h.div.class("min-h-0 flex-1 overflow-y-auto px-2 pb-2").children(
      AsyncResult.match(h.queries.history, {
        onInitial: () => Loading(h),
        onFailure: () => h.p.class("p-3 text-xs text-danger").children("Couldn't load the history."),
        onSuccess: ({ value: entries }) =>
          entries.length === 0
            ? h.p.class("p-3 text-center text-xs text-fg-muted").children(model.historySearch === "" ? "Statements you run show up here." : "No matches.")
            : h.ul.class("flex flex-col gap-1").children(entries.map((entry) =>
              h.li.key(entry.id).class("flex items-start").children(
                IconButton(h, { icon: "add", label: "Save history query", size: "sm" }).on("click", SqlConsoleMessage.SaveQuery({ sql: entry.sql })),
                h.button.class("w-full rounded-md border border-transparent p-2 text-left hover:border-border hover:bg-bg")
                  .attrs({ type: "button", title: "Insert into the editor" })
                  .on("click", SqlConsoleMessage.ClickedHistoryEntry({ sql: entry.sql }))
                  .children(
                    h.p.class("line-clamp-3 whitespace-pre-wrap break-all font-mono text-2xs text-fg").children(entry.sql),
                    h.p.class("mt-1 flex min-w-0 items-center gap-2 text-2xs text-fg-subtle tabular").children(
                      h.span.class("shrink-0").children(timeFormat.format(new Date(entry.executedAt))),
                      entry.durationMs !== null && h.span.class("shrink-0").children(formatDuration(entry.durationMs)),
                      entry.error === null
                        ? entry.rowCount !== null && h.span.class("shrink-0").children(`${formatCount(entry.rowCount)} row${entry.rowCount === 1 ? "" : "s"}`)
                        : h.span.class("min-w-0 truncate text-danger").children(entry.error)
                    )
                  )
              )
            ))
      })
    )
  )
)

export const SqlConsole = SqlConsoleNoDeps.pipe(
  Component.provide(Layer.mergeAll(
    ListConnections.layer,
    OpenSession.layer,
    GetCompletion.layer,
    ListHistory.layer,
    RunStatement.layer,
    CancelStatement.layer,
    EndTransaction.layer,
    ClearHistory.layer
  ))
)
