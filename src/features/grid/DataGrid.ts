/**
 * A table or view's rows in a virtualized grid. Rows are fetched in pages
 * of 200 for the visible range only (LIMIT/OFFSET over a stable order), so a
 * million-row table scrolls without loading it. Sort, quick filters and a
 * raw WHERE run on the server. Columns resize, reorder, hide and pin; cells
 * render by type; selections copy as TSV, CSV, JSON or INSERTs and paste
 * back as staged edits (NULLs included); results
 * export to a file; foreign keys can be followed; tables with a primary key
 * can be edited with staged, previewed, atomic commits.
 */
import { Calendar, ContextMenu, Dialog, Menu, Popover, SortableList, ToastProvider, VirtualGrid } from "effect/ui/kit"
import { Command, Component, Mount, Subscription, UiSchema } from "effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html"
import { DateTime, Effect, Equal, Layer, Option, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Icon } from "../../components/Icon.ts"
import { icons } from "../../components/icons.ts"
import { Button, dialogPortalClass, EmptyState, ErrorState, formatCount, IconButton, inputClass, Loading, popupClass, Spinner, topLayer } from "../../components/ui.ts"
import type { ColumnInfo, ObjectDetails } from "../../domain/Catalog.ts"
import { ErrorKind } from "../../domain/Errors.ts"
import { Cell as CellSchema, ExportFormat, Row as RowSchema } from "../../domain/Result.ts"
import { Layout, NamedView, TableLayouts, captureLayout, defaults, initialLayout, reconcileLayout } from "#domain/Layout"
import { DataTab } from "../../domain/Workspace.ts"
import type { RelationQuery } from "../../drivers/Dialect.ts"
import { dialectFor } from "../../drivers/dialects.ts"
import { GetObjectDetails } from "../../queries/Catalog.ts"
import { ConnectionProfile, production } from "#domain/Connection"
import { ListConnections, OpenSession } from "../../queries/Connections.ts"
import { CountRows, FetchRows } from "../../queries/Rows.ts"
import { Backend } from "../../services/Backend.ts"
import { Clipboard, FileDialogs } from "../../services/Platform.ts"
import { NewConsoleRequest, OpenObjectRequest } from "../events.ts"
import {
  boundsOf,
  clampPosition,
  contains,
  dateOf,
  defaultWidth,
  display,
  displayColumns,
  emptyStaged,
  foreignKeyOf,
  foreignKeyWhere,
  formatRows,
  formInputOf,
  formRows,
  inRanges,
  isNumeric,
  type JsonTokenKind,
  jsonTokens,
  keyId,
  keyOf,
  maxColumnWidth,
  minColumnWidth,
  orderedColumns,
  pageSize,
  pagesFor,
  parseTsv,
  pickerOf,
  booleanChoices,
  booleanDraft,
  booleanValue,
  enumChoices,
  enumHighlight,
  moveEnumHighlight,
  prettyJson,
  rangesSize,
  type RowRange,
  selectedRanges,
  selectionContains,
  stagedCount,
  stagedStatements,
  timeOf,
  type TimeOfDay,
  toggleRow,
  windowSize,
  withDate,
  withTime
} from "./model.ts"

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const Position = Schema.Struct({ row: Schema.Number, col: Schema.Number })
const RowRangeSchema = Schema.Struct({ top: Schema.Number, bottom: Schema.Number })
const SelectionSchema = Schema.Struct({ anchor: Position, focus: Position, rows: Schema.Boolean, extra: Schema.Array(RowRangeSchema) })
const ColumnValueSchema = Schema.Struct({ column: Schema.String, value: CellSchema })
const StagedSchema = Schema.Struct({
  updates: Schema.Record(Schema.String, Schema.Struct({ key: Schema.Array(ColumnValueSchema), set: Schema.Record(Schema.String, CellSchema) })),
  inserts: Schema.Array(Schema.Struct({ id: Schema.String, values: Schema.Record(Schema.String, CellSchema) })),
  deletes: Schema.Record(Schema.String, Schema.Array(ColumnValueSchema))
})
const Problem = Schema.Struct({
  kind: ErrorKind,
  message: Schema.String,
  detail: Schema.NullOr(Schema.String),
  hint: Schema.NullOr(Schema.String),
  statementIndex: Schema.NullOr(Schema.Number)
})
const CopyFormatSchema = Schema.Literals(["tsv", "csv", "json", "sql"])
const ContextTarget = Schema.Union([
  Schema.TaggedStruct("Header", { column: Schema.String }),
  Schema.TaggedStruct("Cell", { row: Schema.Number, col: Schema.Number })
])

export const DataGridMessage = UiSchema.TaggedEnum({
  LoadedColumns: { names: Schema.Array(Schema.String) },
  PublishLayouts: {},
  OpenViews: {}, CloseViews: {},
  NamedView: { name: Schema.String }, RenameView: { name: Schema.String },
  SaveView: {}, DeleteView: { name: Schema.String }, ApplyView: { layout: Layout },
  ClickedRefresh: {},
  UpdatedWhere: { value: Schema.String },
  PressedWhereKey: { key: Schema.String },
  ClickedClearWhere: {},
  ClickedClearFilters: {},
  ToggledFilters: {},
  UpdatedQuickFilter: { column: Schema.String, value: Schema.String },
  ClickedHeader: { column: Schema.String, shift: Schema.Boolean },
  PressedResizeHandle: { column: Schema.String, x: Schema.Number },
  MovedResizeHandle: { x: Schema.Number },
  ReleasedResizeHandle: {},
  DoubleClickedResizeHandle: { column: Schema.String },
  ScrolledRowsGrid: { first: Schema.Number, last: Schema.Number },
  PressedCell: { row: Schema.Number, col: Schema.Number, shift: Schema.Boolean, button: Schema.Number },
  DoubleClickedCell: { row: Schema.Number, col: Schema.Number },
  PressedRowNumber: { row: Schema.Number, shift: Schema.Boolean, mod: Schema.Boolean, button: Schema.Number },
  PressedGutterHeader: {},
  ClickedDeleteSelectedRows: {},
  ClickedClearSelection: {},
  PressedHeaderButton: { column: Schema.String, button: Schema.Number },
  PressedGridKey: { key: Schema.String, shift: Schema.Boolean, mod: Schema.Boolean },
  UpdatedEditDraft: { value: Schema.String },
  PressedEditKey: { key: Schema.String, shift: Schema.Boolean },
  BlurredEditInput: {},
  PressedCellTimeSelect: {},
  LeftCellPicker: {},
  PickedCellCalendarDate: { date: Schema.DateTimeUtc },
  RequestedMonthCellCalendar: { month: Schema.DateTimeUtc },
  PickedCellTime: { hour: Schema.Number, minute: Schema.Number, second: Schema.Number },
  PickedCellEnumValue: { value: Schema.String },
  ClickedFollowForeignKey: { row: Schema.Number, col: Schema.Number },
  ClickedAddRow: {},
  ClickedDiscardChanges: {},
  ClickedReviewChanges: {},
  RequestedCloseReview: {},
  AcknowledgedProduction: { checked: Schema.Boolean },
  ClickedCommit: {},
  SucceededApplyEdits: { count: Schema.Number },
  FailedApplyEdits: Problem.fields,
  RequestedOpenColumns: {},
  RequestedCloseColumns: {},
  ToggledColumnVisible: { column: Schema.String },
  ToggledColumnPinned: { column: Schema.String },
  ReorderedColumns: { from: Schema.Number, to: Schema.Number },
  ClickedResetColumns: {},
  RequestedOpenExport: {},
  RequestedCloseExport: {},
  PickedExportItem: { value: Schema.String },
  RequestedOpenContextMenu: {},
  RequestedCloseContextMenu: {},
  PickedContextMenuItem: { value: Schema.String },
  ClickedCloseViewer: {},
  UpdatedViewerDraft: { value: Schema.String },
  ClickedSaveViewerEdit: {},
  ClickedSetNull: {},
  ClickedCopyViewerValue: {},
  ClickedOpenInConsole: {},
  ClickedNextWindow: {},
  ClickedPreviousWindow: {},
  ClickedOpenRowForm: {},
  DoubleClickedRowNumber: { row: Schema.Number },
  RequestedCloseRowForm: {},
  UpdatedRowFormField: { column: Schema.String, value: CellSchema },
  ClickedRevertRowFormField: { column: Schema.String },
  ClickedPreviousFormRow: {},
  ClickedNextFormRow: {},
  SubmittedRowForm: {},
  ClickedFollowForeignKeyInForm: { column: Schema.String },
  ClickedCopyFormRowAsJson: {},
  CompletedCopy: { rows: Schema.Number, format: CopyFormatSchema },
  FailedCopy: { message: Schema.String },
  ReadClipboardCells: { cells: Schema.Array(Schema.Array(CellSchema)) },
  FailedPaste: { message: Schema.String },
  CompletedExport: { rows: Schema.Number, path: Schema.String },
  FailedExport: { message: Schema.String },
  CancelledExport: {}
})
export type DataGridMessage = typeof DataGridMessage.Type

export const DataGridEvents = UiSchema.TaggedEnum({
  ChangedLayouts: { layouts: TableLayouts },
  RequestedOpenObject: OpenObjectRequest,
  RequestedNewConsole: NewConsoleRequest
})

const DataGridModel = Schema.Struct({
  revision: Schema.Number,
  ...Layout.fields,
  views: Schema.Array(NamedView),
  viewsOpen: Schema.Boolean,
  viewName: Schema.String,
  renaming: Schema.String,
  whereDraft: Schema.String,
  resizing: Schema.NullOr(Schema.Struct({ column: Schema.String, startX: Schema.Number, startWidth: Schema.Number })),
  visible: Schema.Struct({ first: Schema.Number, last: Schema.Number }),
  windowStart: Schema.Number,
  selection: Schema.NullOr(SelectionSchema),
  /**
   * A scroll the grid should make: to a cell (keyboard), or back to the top (new sort/filter).
   * `first` and `header` are the first visible row and header height when it was asked for: the
   * request is built from them, so later scrolling can't change it and make the grid redo it.
   */
  scroll: Schema.NullOr(Schema.Struct({
    row: Schema.Number,
    col: Schema.NullOr(Schema.Number),
    id: Schema.Number,
    first: Schema.Number,
    header: Schema.Number
  })),
  /**
   * The cell being edited. `month` is the month its calendar shows when the user moved it; null
   * follows the draft. `picking` is true while a time select under it is pressed or focused, so the
   * editor losing focus to it doesn't end the edit. `option` is the enum value the arrow keys moved
   * to (an index into the listed choices); null follows the draft. `initial` is the draft the edit
   * opened with: leaving it unchanged stages nothing, so opening and closing a NULL cell keeps it NULL.
   */
  editing: Schema.NullOr(Schema.Struct({
    row: Schema.Number,
    column: Schema.String,
    draft: Schema.String,
    initial: Schema.String,
    month: Schema.NullOr(Schema.DateTimeUtc),
    picking: Schema.Boolean,
    option: Schema.NullOr(Schema.Number)
  })),
  staged: StagedSchema,
  nextInsertId: Schema.Number,
  viewerOpen: Schema.Boolean,
  viewerDraft: Schema.NullOr(Schema.String),
  columnsOpen: Schema.Boolean,
  exportOpen: Schema.Boolean,
  contextOpen: Schema.Boolean,
  contextTarget: Schema.NullOr(ContextTarget),
  productionAcknowledged: Schema.Boolean,
  reviewOpen: Schema.Boolean,
  applyError: Schema.NullOr(Problem),
  /**
   * The row open in the form (an index into the grid, like a selection), and
   * the fields changed there but not staged yet, by column name. Kept after
   * the form closes so it doesn't empty while it animates out.
   */
  rowForm: Schema.NullOr(Schema.Struct({ open: Schema.Boolean, row: Schema.Number, drafts: Schema.Record(Schema.String, CellSchema) }))
})
type DataGridModel = typeof DataGridModel.Type
type GridSelection = NonNullable<DataGridModel["selection"]>

const DataGridProps = Schema.Struct({ tab: DataTab, active: Schema.Boolean, layouts: Schema.optionalKey(TableLayouts), profile: Schema.optionalKey(Schema.NullOr(ConnectionProfile)) })
type DataGridProps = typeof DataGridProps.Type

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const toastOf = (id: string, title: string, description?: string, type = "success") => ({
  _tag: "RequestedAdd" as const,
  toast: { id, title, type, timeout: type === "error" ? 8000 : 2500, ...(description === undefined ? {} : { description }) }
})

/** Copies rows; fetches them from the server when the selection reaches rows that aren't loaded. */
export class CopyRows extends Command.Service<CopyRows>()("grid/CopyRows", {
  args: {
    format: CopyFormatSchema,
    header: Schema.Boolean,
    engine: Schema.Literal("postgres"),
    table: Schema.Struct({ schema: Schema.String, name: Schema.String }),
    columns: Schema.Array(Schema.Struct({ name: Schema.String, category: Schema.String, index: Schema.Number })),
    rows: Schema.NullOr(Schema.Array(RowSchema)),
    fetch: Schema.NullOr(Schema.Struct({ sessionId: Schema.String, sql: Schema.String, maxRows: Schema.Number })),
    /** Which of the fetched rows to copy (by index), for a selection with gaps; null copies them all. */
    pick: Schema.NullOr(Schema.Array(RowRangeSchema))
  },
  success: DataGridMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    const clipboard = yield* Clipboard
    return ({ columns, engine, fetch, format, header, pick, rows, table }) =>
      Effect.gen(function*() {
        const fetched = rows ?? (fetch === null ? [] : (yield* backend.runQuery({
          sessionId: fetch.sessionId,
          queryId: crypto.randomUUID(),
          sql: fetch.sql,
          maxRows: fetch.maxRows,
          timeoutMs: 60_000,
          target: { _tag: "Pool" }
        })).rows)
        const source = pick === null ? fetched : fetched.filter((_, index) => inRanges(pick, index))
        const picked = source.map((row) => columns.map((c) => row[c.index] ?? null))
        const formatColumns = columns.map((c) => ({ name: c.name, category: categoryOf(c.category) }))
        const text = formatRows(format, formatColumns, picked, { header, dialect: dialectFor(engine), table })
        yield* clipboard.writeText(text)
        // TSV writes NULL as an empty field and flattens tabs and newlines: keep the cells, so pasting them back is exact.
        lastCopy = format === "tsv" && !header ? { text, cells: picked } : null
        return DataGridMessage.CompletedCopy({ rows: picked.length, format })
      }).pipe(Effect.catch((error) => Effect.succeed(DataGridMessage.FailedCopy({ message: error.message }))))
  }))
}

/**
 * The cells of the last plain copy, by the text it put on the clipboard. Shared by every grid, so
 * cells copied in one tab paste into another; when the clipboard holds other text, that is parsed.
 */
let lastCopy: { readonly text: string; readonly cells: ReadonlyArray<ReadonlyArray<string | null>> } | null = null

/** Reads the clipboard as rows of cells for a paste. */
export class ReadPaste extends Command.Service<ReadPaste>()("grid/ReadPaste", {
  args: {},
  success: DataGridMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const clipboard = yield* Clipboard
    return () =>
      clipboard.readText().pipe(Effect.match({
        onSuccess: (text) =>
          // A copied NULL alone is an empty clipboard: look the text up before treating empty as nothing.
          DataGridMessage.ReadClipboardCells({ cells: lastCopy?.text === text ? lastCopy.cells : text === "" ? [] : parseTsv(text) }),
        onFailure: (error) => DataGridMessage.FailedPaste({ message: error.message })
      }))
  }))
}

const categoryOf = (category: string): ColumnInfo["typeCategory"] =>
  (["boolean", "integer", "float", "numeric", "json"] as const).find((c) => c === category) ?? "text"

export class ExportRows extends Command.Service<ExportRows>()("grid/ExportRows", {
  args: { sessionId: Schema.String, sql: Schema.String, format: ExportFormat, defaultName: Schema.String },
  success: DataGridMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    const dialogs = yield* FileDialogs
    return ({ defaultName, format, sessionId, sql }) =>
      Effect.gen(function*() {
        const path = yield* dialogs.save({
          defaultPath: `${defaultName}.${format}`,
          filters: [{ name: format.toUpperCase(), extensions: [format] }]
        })
        if (path === null) return DataGridMessage.CancelledExport()
        const result = yield* backend.exportQuery(sessionId, sql, format, path)
        return DataGridMessage.CompletedExport({ rows: result.rows, path })
      }).pipe(Effect.catch((error) => Effect.succeed(DataGridMessage.FailedExport({ message: error.message }))))
  }))
}

export class ApplyEdits extends Command.Service<ApplyEdits>()("grid/ApplyEdits", {
  args: { sessionId: Schema.String, statements: Schema.Array(Schema.Struct({ sql: Schema.String, expectedRows: Schema.NullOr(Schema.Number) })) },
  success: DataGridMessage,
  mode: "queue"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ sessionId, statements }) =>
      backend.applyEdits(sessionId, statements).pipe(Effect.match({
        onSuccess: (result) => DataGridMessage.SucceededApplyEdits({ count: result.affectedRows.length }),
        onFailure: (error) =>
          DataGridMessage.FailedApplyEdits({
            kind: error.kind,
            message: error.message,
            detail: error.detail,
            hint: error.hint,
            statementIndex: error.statementIndex
          })
      }))
  }))
}

const GridViewport = Html.ref("DataGrid.viewport", "div")
const WhereInput = Html.ref("DataGrid.where", "input")
const focusViewport = HtmlCommand.Focus.make({ ref: GridViewport, options: { preventScroll: true } }).pipe(Command.asNoop)
const EditInput = Html.ref("DataGrid.editInput", "input")
const focusEditInput = HtmlCommand.Focus.make({ ref: EditInput, options: { preventScroll: true } }).pipe(Command.asNoop)

/**
 * Focuses the cell editor as it appears, first scrolling the grid just enough to show the whole
 * cell clear of the sticky header (`top`) and row numbers and pinned columns (`left`). WebKit
 * reveals a focused text field's caret a frame later, `preventScroll` or not, and centres it when
 * any of the field is out of view: a cell half under the row numbers made the grid jump sideways.
 */
const FocusEditInput = Mount.make(
  "FocusEditInput",
  { args: { left: Schema.Number, top: Schema.Number } },
  (node: HTMLInputElement, { left, top }) =>
    Effect.sync(() => {
      const viewport = node.closest<HTMLElement>("[data-grid-viewport]")
      if (viewport !== null) {
        const view = viewport.getBoundingClientRect()
        const cell = node.getBoundingClientRect()
        const x = view.left + viewport.clientLeft
        const y = view.top + viewport.clientTop
        // How far to move so [start, end] shows in [min, max]; its start wins when it can't all fit.
        const by = (start: number, end: number, min: number, max: number) =>
          start < min ? start - min : end > max ? Math.min(end - max, start - min) : 0
        const dx = by(cell.left, cell.right, x + left, x + viewport.clientWidth)
        const dy = by(cell.top, cell.bottom, y + top, y + viewport.clientHeight)
        if (dx !== 0 || dy !== 0) viewport.scrollBy({ left: dx, top: dy, behavior: "instant" })
      }
      node.focus({ preventScroll: true })
    }).pipe(Effect.as(Component.noop))
)

/** Scrolls an element into its scroller as it appears: the enum value the arrow keys moved to. */
const ScrollIntoView = Mount.make(
  "ScrollIntoView",
  { args: {} },
  (node: HTMLElement) => Effect.sync(() => node.scrollIntoView({ block: "nearest" })).pipe(Effect.as(Component.noop))
)

// ---------------------------------------------------------------------------
// Definition
// ---------------------------------------------------------------------------

const relationQuery = (props: DataGridProps, model: DataGridModel, details: ObjectDetails): RelationQuery => {
  const dialect = dialectFor("postgres")
  return {
    table: { schema: props.tab.schema, name: props.tab.name },
    sort: model.sort.filter(key => details.columns.some(c => c.name === key.column)),
    filters: Object.entries(model.quickFilters).filter(([key]) => details.columns.some(c => c.name === key)).flatMap(([column, value]) => dialect.parseQuickFilter(column, value) ?? []),
    where: model.where,
    stableOrder: details.primaryKey
  }
}

const sessionOf = (queries: { readonly session: AsyncResult.AsyncResult<{ readonly sessionId: string; readonly readOnly: boolean }, unknown> }) =>
  AsyncResult.isSuccess(queries.session) ? queries.session.value : null

const DataGridDef = Html.component({
  name: "DataGrid",
  props: DataGridProps,
  model: DataGridModel,
  message: DataGridMessage,
  events: DataGridEvents,
  queries: {
    connections: { query: ListConnections, args: () => ({}) },
    session: { query: OpenSession, args: ({ props }) => ({ connectionId: props.tab.connectionId, database: props.tab.database }) },
    details: {
      query: GetObjectDetails,
      onChange: result => AsyncResult.isSuccess(result)
        ? DataGridMessage.LoadedColumns({ names: result.value.columns.map(c => c.name) }) : undefined,
      args: ({ model, props, queries }) => {
        const session = sessionOf(queries)
        return session === null ? undefined : {
          sessionId: session.sessionId,
          schema: props.tab.schema,
          name: props.tab.name,
          kind: props.tab.kind,
          signature: null,
          revision: model.revision
        }
      }
    },
    count: {
      query: CountRows,
      debounce: "200 millis",
      args: ({ model, props, queries }) => {
        const session = sessionOf(queries)
        if (session === null || !AsyncResult.isSuccess(queries.details)) return undefined
        return {
          sessionId: session.sessionId,
          sql: dialectFor("postgres").countSql(relationQuery(props, model, queries.details.value)),
          revision: model.revision
        }
      }
    },
    pages: {
      queryMany: FetchRows,
      debounce: "60 millis",
      args: ({ model, props, queries }) => {
        const session = sessionOf(queries)
        if (session === null || !AsyncResult.isSuccess(queries.details)) return []
        const query = relationQuery(props, model, queries.details.value)
        const total = totalOf(queries.count, queries.details.value)
        const inWindow = Math.max(0, Math.min(windowSize, total - model.windowStart))
        const inserts = model.staged.inserts.length
        return pagesFor(Math.max(0, model.visible.first - inserts), Math.max(0, model.visible.last - inserts), inWindow)
          .map((page) => ({
            sessionId: session.sessionId,
            sql: dialectFor("postgres").pageSql(query, model.windowStart + page * pageSize, pageSize),
            revision: model.revision
          }))
      }
    }
  }
})

type Queries = Parameters<Parameters<typeof DataGridDef.view>[0]>[0]["queries"]

/** Rows matching the current filters: the count when known, else the estimate. */
const totalOf = (count: AsyncResult.AsyncResult<number, unknown>, details: ObjectDetails): number =>
  AsyncResult.isSuccess(count) ? count.value : Math.max(0, details.rowEstimate ?? pageSize)

interface Frame {
  readonly details: ObjectDetails
  readonly session: { readonly sessionId: string; readonly readOnly: boolean }
  readonly columns: ReadonlyArray<ColumnInfo>
  readonly query: RelationQuery
  readonly total: number
  /** Rows in the grid: staged inserts, then the window's data rows. */
  readonly rowCount: number
  readonly inserts: number
  readonly editable: boolean
  readonly editBlocker: string | null
  /** The `id` of the cell editor, which the calendar is placed against. */
  readonly editInputId: string
  readonly row: (index: number) => ReadonlyArray<string | null> | undefined | "loading" | "error"
  readonly pageError: { kind: ErrorKind; message: string; detail: string | null; hint: string | null } | null
}

/** Everything the view and update derive from the Model and the query results. */
const frameOf = (props: DataGridProps, model: DataGridModel, queries: Queries): Frame | null => {
  const session = sessionOf(queries)
  if (session === null || !AsyncResult.isSuccess(queries.details)) return null
  const details = queries.details.value
  const dialect = dialectFor("postgres")
  const query = relationQuery(props, model, details)
  const total = totalOf(queries.count, details)
  const inWindow = Math.max(0, Math.min(windowSize, total - model.windowStart))
  const inserts = model.staged.inserts.length
  const columns = displayColumns(details.columns, model.order, model.hidden, model.pinned)
  const bySql = new Map(queries.pages.map((entry) => [entry.args.sql, entry.result]))
  let pageError: Frame["pageError"] = null
  for (const entry of queries.pages) {
    const error = AsyncResult.error(entry.result)
    if (Option.isSome(error)) pageError = error.value
  }
  const countError = AsyncResult.error(queries.count)
  if (pageError === null && Option.isSome(countError) && countError.value.kind === "query") pageError = countError.value
  const allColumns = details.columns
  const editBlocker = session.readOnly
    ? "This connection is read-only."
    : details.kind !== "table" && details.kind !== "partitionedTable"
    ? "Only tables can be edited."
    : details.primaryKey.length === 0
    ? "Editing needs a primary key."
    : null
  return {
    details,
    session,
    columns,
    query,
    total,
    inserts,
    rowCount: inserts + inWindow,
    editable: editBlocker === null,
    editBlocker,
    editInputId: `grid-edit-${props.tab.id.replace(/[^\w-]/g, "-")}`,
    pageError,
    row: (index) => {
      if (index < inserts) {
        const insert = model.staged.inserts[index]!
        return allColumns.map((c) => insert.values[c.name] ?? null)
      }
      const dataIndex = index - inserts
      const page = Math.floor(dataIndex / pageSize)
      const result = bySql.get(dialect.pageSql(query, model.windowStart + page * pageSize, pageSize))
      if (result === undefined || AsyncResult.isInitial(result)) return "loading"
      if (AsyncResult.isFailure(result)) return "error"
      return result.value.rows[dataIndex - page * pageSize]
    }
  }
}

/** A cell's current value: staged edit, or the fetched one. */
const cellValue = (frame: Frame, model: DataGridModel, row: ReadonlyArray<string | null>, column: ColumnInfo): string | null => {
  const index = frame.details.columns.findIndex((c) => c.name === column.name)
  const original = row[index] ?? null
  const key = keyOf(row, frame.details.columns, frame.details.primaryKey)
  if (key === null) return original
  const staged = model.staged.updates[keyId(key)]?.set
  return staged !== undefined && column.name in staged ? staged[column.name] ?? null : original
}

const widthOf = (model: DataGridModel, column: ColumnInfo) => model.widths[column.name] ?? defaultWidth(column)

/** Compact type names for the header. */
export const shortType = (dataType: string): string =>
  dataType
    .replace("timestamp with time zone", "timestamptz")
    .replace("timestamp without time zone", "timestamp")
    .replace("time with time zone", "timetz")
    .replace("time without time zone", "time")
    .replace("character varying", "varchar")
    .replace("double precision", "float8")
    .replace(/^character\b/, "char")
    .replace(/^public\./, "")

const gutterWidth = 56

// ---------------------------------------------------------------------------
// Update helpers (pure: Model in, Model out)
// ---------------------------------------------------------------------------

/** A new scroll request to `row` (and `col`), fixed to where the grid is now. */
const scrollTo = (model: DataGridModel, row: number, col: number | null): NonNullable<DataGridModel["scroll"]> => ({
  row,
  col,
  id: (model.scroll?.id ?? 0) + 1,
  first: model.visible.first,
  header: headerHeightOf(model)
})

const headerHeightOf = (model: DataGridModel) => model.showFilters ? 58 : 30

const resetView = (model: DataGridModel): DataGridModel => ({
  ...model,
  selection: null,
  editing: null,
  windowStart: 0,
  scroll: scrollTo(model, 0, null),
  visible: { first: 0, last: Math.max(30, model.visible.last - model.visible.first) }
})

/** Selects a cell; `scroll` brings it into view (keyboard moves, not clicks). */
const select = (
  model: DataGridModel,
  frame: Frame,
  row: number,
  col: number,
  extend: boolean,
  rows = false,
  scroll = true
): DataGridModel => {
  const focus = clampPosition({ row, col }, frame.rowCount, frame.columns.length)
  const selection: GridSelection = extend && model.selection !== null
    ? { ...model.selection, focus, rows: rows || model.selection.rows }
    : { anchor: focus, focus, rows, extra: [] }
  return { ...model, selection, scroll: scroll ? scrollTo(model, focus.row, focus.col) : model.scroll }
}

/** Most rows one delete stages: only loaded rows can be, and each becomes a statement. */
const maxDeleteRows = 5000

/** The loaded rows a selection covers, for deletes. A cell selection covers its rows. */
const selectedRows = (model: DataGridModel, frame: Frame) => {
  if (model.selection === null) return []
  const rows: Array<{ index: number; row: ReadonlyArray<string | null> }> = []
  for (const range of selectedRanges(model.selection)) {
    for (let index = range.top; index <= range.bottom && rows.length < maxDeleteRows; index++) {
      const row = frame.row(index)
      if (Array.isArray(row)) rows.push({ index, row })
    }
  }
  return rows
}

/** What deleting the selection would do: stage `count` rows, or restore them when all are staged already. */
const deletePlan = (model: DataGridModel, frame: Frame) => {
  let count = 0
  let allStaged = true
  for (const { index, row } of selectedRows(model, frame)) {
    if (index < frame.inserts) {
      count++
      allStaged = false
      continue
    }
    const key = keyOf(row, frame.details.columns, frame.details.primaryKey)
    if (key === null) continue
    count++
    if (!(keyId(key) in model.staged.deletes)) allStaged = false
  }
  return { count, restore: count > 0 && allStaged }
}

const rowsLabel = (count: number) => `${formatCount(count)} row${count === 1 ? "" : "s"}`

const stageValue = (model: DataGridModel, frame: Frame, rowIndex: number, column: string, value: string | null): DataGridModel => {
  if (rowIndex < frame.inserts) {
    const inserts = model.staged.inserts.map((insert, i) =>
      i === rowIndex ? { ...insert, values: { ...insert.values, [column]: value } } : insert
    )
    return { ...model, staged: { ...model.staged, inserts } }
  }
  const row = frame.row(rowIndex)
  if (!Array.isArray(row)) return model
  const key = keyOf(row, frame.details.columns, frame.details.primaryKey)
  if (key === null) return model
  const id = keyId(key)
  const index = frame.details.columns.findIndex((c) => c.name === column)
  const original = row[index] ?? null
  const existing = model.staged.updates[id]
  const set = { ...(existing?.set ?? {}) }
  if (value === original) delete set[column]
  else set[column] = value
  const updates = { ...model.staged.updates }
  if (Object.keys(set).length === 0) delete updates[id]
  else updates[id] = { key, set }
  return { ...model, staged: { ...model.staged, updates } }
}

const startEdit = (model: DataGridModel, frame: Frame, row: number, col: number): DataGridModel => {
  const column = frame.columns[col]
  const data = frame.row(row)
  if (!frame.editable || column === undefined || !Array.isArray(data) || column.generated !== null) return model
  const value = cellValue(frame, model, data, column)
  const draft = column.typeCategory === "boolean" ? booleanDraft(value, column.nullable) : value ?? ""
  return { ...model, editing: { row, column: column.name, draft, initial: draft, month: null, picking: false, option: null } }
}

/** Stages the edit's draft, unless it is unchanged; a boolean's choice stages as t, f or NULL. */
const commitEdit = (model: DataGridModel, frame: Frame): DataGridModel => {
  const editing = model.editing
  if (editing === null) return model
  if (editing.draft === editing.initial) return { ...model, editing: null }
  const boolean = frame.columns.find((c) => c.name === editing.column)?.typeCategory === "boolean"
  const value = boolean ? booleanValue(editing.draft) : editing.draft
  return { ...stageValue(model, frame, editing.row, editing.column, value), editing: null }
}

/** The choices a cell's editor lists: an enum's values, or a boolean's true, false and NULL (if nullable). */
const choicesOf = (column: ColumnInfo): ReadonlyArray<string> | null =>
  column.typeCategory === "boolean" ? booleanChoices(column.nullable) : column.enumValues

/** The choices listed under the cell editor, and which is highlighted; null when the column has none. */
const enumListOf = (model: DataGridModel, frame: Frame) => {
  const editing = model.editing
  const column = editing === null ? undefined : frame.columns.find((c) => c.name === editing.column)
  const labels = column === undefined ? null : choicesOf(column)
  if (editing === null || labels === null) return null
  const choices = enumChoices(labels, editing.draft)
  return { choices, highlighted: enumHighlight(choices, editing.draft, editing.option) }
}

/** The edit with its draft set to the highlighted enum value, if one is. */
const withEnumPick = (model: DataGridModel, frame: Frame): DataGridModel => {
  const list = enumListOf(model, frame)
  return model.editing === null || list === null || list.highlighted === null
    ? model
    : { ...model, editing: { ...model.editing, draft: list.choices[list.highlighted]! } }
}

/** Opens the form on a grid row, first committing an open cell edit. */
const openRowForm = (model: DataGridModel, frame: Frame, row: number): DataGridModel => {
  if (row < 0 || row >= frame.rowCount) return model
  const committed = model.editing === null ? model : commitEdit(model, frame)
  return { ...committed, rowForm: { open: true, row, drafts: {} }, viewerDraft: null }
}

/** The form's fields: every column, hidden ones included, in the grid's order. */
const formColumns = (model: DataGridModel, frame: Frame) => orderedColumns(frame.details.columns, model.order)

/** A field's value in the form: its draft, else the cell's current (staged or fetched) value. */
const formValue = (model: DataGridModel, frame: Frame, row: ReadonlyArray<string | null>, column: ColumnInfo): string | null => {
  const drafts = model.rowForm?.drafts ?? {}
  return column.name in drafts ? drafts[column.name] ?? null : cellValue(frame, model, row, column)
}

/** Whether the form's row is staged for delete; such a row can't be edited. */
const formRowDeleted = (model: DataGridModel, frame: Frame, rowIndex: number, row: ReadonlyArray<string | null>) => {
  if (rowIndex < frame.inserts) return false
  const key = keyOf(row, frame.details.columns, frame.details.primaryKey)
  return key !== null && keyId(key) in model.staged.deletes
}

/** Stages the form's drafts like cell edits; `close` also closes the form. */
const stageRowForm = (model: DataGridModel, frame: Frame, close = false): DataGridModel => {
  const form = model.rowForm
  if (form === null) return model
  let next = model
  for (const [column, value] of Object.entries(form.drafts)) next = stageValue(next, frame, form.row, column, value)
  return { ...next, rowForm: { ...form, drafts: {}, open: form.open && !close } }
}

/** Stages the drafts and moves the form `by` rows, selecting that row in the grid so its page loads. */
const moveRowForm = (model: DataGridModel, frame: Frame, by: number): DataGridModel => {
  const form = model.rowForm
  if (form === null || !form.open) return model
  const row = form.row + by
  if (row < 0 || row >= frame.rowCount) return model
  const staged = stageRowForm(model, frame)
  const selected = select(staged, frame, row, model.selection?.focus.col ?? 0, false, true)
  return { ...selected, rowForm: { open: true, row, drafts: {} } }
}

const copyArgs = (model: DataGridModel, frame: Frame, props: DataGridProps, format: "tsv" | "csv" | "json" | "sql", header: boolean) => {
  if (model.selection === null) return null
  const bounds = boundsOf(model.selection, frame.columns.length)
  const ranges = selectedRanges(model.selection)
  const gaps = ranges.length > 1
  const columns = frame.columns.slice(bounds.left, bounds.right + 1).map((c) => ({
    name: c.name,
    category: c.typeCategory,
    index: frame.details.columns.findIndex((all) => all.name === c.name)
  }))
  const table = { schema: props.tab.schema, name: props.tab.name }
  const loaded: Array<ReadonlyArray<string | null>> = []
  let complete = true
  for (let index = bounds.top; index <= bounds.bottom; index++) {
    if (gaps && !inRanges(ranges, index)) continue
    const row = frame.row(index)
    if (!Array.isArray(row)) {
      complete = false
      break
    }
    loaded.push(frame.details.columns.map((c) => cellValue(frame, model, row, c)))
  }
  const dataTop = Math.max(0, bounds.top - frame.inserts)
  const limit = Math.min(100_000, bounds.bottom - frame.inserts - dataTop + 1)
  // Fetched rows count from dataTop; a selection with gaps copies only its own rows.
  const pick = complete || !gaps ? null : ranges.map((range) => ({
    top: range.top - frame.inserts - dataTop,
    bottom: range.bottom - frame.inserts - dataTop
  }))
  return CopyRows.make({
    format,
    header,
    engine: "postgres",
    table,
    columns,
    rows: complete ? loaded : null,
    fetch: complete ? null : {
      sessionId: frame.session.sessionId,
      sql: dialectFor("postgres").pageSql(frame.query, model.windowStart + dataTop, limit),
      maxRows: limit
    },
    pick
  })
}

/** Most cells one paste stages: each changed row becomes a statement. */
const maxPasteCells = 20_000

/**
 * Stages pasted cells as edits. One value fills every selected cell; a block lands with its
 * top-left corner on the selection's and becomes the selection. Cells past the grid's edge are
 * dropped; generated columns, NULL into a NOT NULL column and rows not loaded are skipped.
 */
const pasteCells = (model: DataGridModel, frame: Frame, cells: ReadonlyArray<ReadonlyArray<string | null>>) => {
  const selection = model.selection
  if (selection === null) return { model, pasted: 0, skipped: 0 }
  const bounds = boundsOf(selection, frame.columns.length)
  const fill = cells.length === 1 && cells[0]!.length === 1 && !selection.rows
  const ranges = selectedRanges(selection)
  const height = fill ? bounds.bottom - bounds.top + 1 : cells.length
  const width = fill ? bounds.right - bounds.left + 1 : Math.max(...cells.map((row) => row.length))
  const left = selection.rows ? 0 : bounds.left
  let next = model
  let pasted = 0
  let skipped = 0
  for (let r = 0; r < height && bounds.top + r < frame.rowCount && pasted + skipped < maxPasteCells; r++) {
    const rowIndex = bounds.top + r
    if (fill && !inRanges(ranges, rowIndex)) continue
    const data = frame.row(rowIndex)
    for (let c = 0; c < width && left + c < frame.columns.length; c++) {
      const value = fill ? cells[0]![0] : cells[r]![c]
      if (value === undefined) continue
      const column = frame.columns[left + c]!
      const keyed = rowIndex < frame.inserts || (Array.isArray(data) && keyOf(data, frame.details.columns, frame.details.primaryKey) !== null)
      if (!keyed || column.generated !== null || (value === null && !column.nullable)) {
        skipped++
        continue
      }
      next = stageValue(next, frame, rowIndex, column.name, value)
      pasted++
    }
  }
  if (fill) return { model: { ...next, viewerDraft: null }, pasted, skipped }
  const focus = clampPosition({ row: bounds.top + height - 1, col: left + width - 1 }, frame.rowCount, frame.columns.length)
  return { model: { ...next, viewerDraft: null, selection: { anchor: { row: bounds.top, col: left }, focus, rows: false, extra: [] } }, pasted, skipped }
}

const exportName = (props: DataGridProps) => `${props.tab.schema}.${props.tab.name}`

// ---------------------------------------------------------------------------
// View fragments
// ---------------------------------------------------------------------------

const cellClasses = (kind: string) =>
  kind === "null"
    ? "italic text-null"
    : kind === "number"
    ? "justify-end text-right tabular"
    : kind === "boolean"
    ? "text-accent"
    : kind === "json" || kind === "array"
    ? "text-fg-muted"
    : kind === "bytea"
    ? "text-fg-subtle"
    : ""

const HeaderCell = DataGridDef.fragment((h, column: ColumnInfo, model: DataGridModel, frame: Frame) => {
  const sortIndex = model.sort.findIndex((s) => s.column === column.name)
  const sort = model.sort[sortIndex]
  const fk = column.foreignKey ?? foreignKeyOf(column.name, frame.details.foreignKeys)
  return h.div
    .class(
      "group relative flex h-full items-center gap-1 border-b border-r border-border bg-bg-subtle px-2 text-xs",
      model.pinned.includes(column.name) && "bg-bg-muted"
    )
    .attrs({ role: "columnheader", "aria-sort": sort === undefined ? "none" : sort.direction === "asc" ? "ascending" : "descending" })
    .on("pointerdown", ({ button }) => button === 2 ? DataGridMessage.PressedHeaderButton({ column: column.name, button }) : undefined)
    .children(
      h.button
        .class("flex min-w-0 flex-1 items-center gap-1 text-left outline-offset-[-2px]")
        .attrs({ type: "button", title: `${column.name} · ${column.dataType}${column.nullable ? "" : " · NOT NULL"}${column.comment === null ? "" : `\n${column.comment}`}` })
        .on("click", ({ shift }) => DataGridMessage.ClickedHeader({ column: column.name, shift }))
        .children(
          column.isPrimaryKey && Icon(h, icons.primaryKey, { size: 12, class: "text-warning", label: "Primary key" }),
          fk !== undefined && fk !== null && Icon(h, icons.foreignKey, { size: 12, class: "text-accent", label: "Foreign key" }),
          h.span.class("max-w-full shrink-0 truncate font-semibold text-fg").children(column.name),
          h.span.class("min-w-0 truncate font-mono text-2xs text-fg-subtle").children(shortType(column.dataType)),
          sort !== undefined && h.span.class("ml-auto flex items-center text-accent").children(
            Icon(h, sort.direction === "asc" ? icons.arrowUp : icons.arrowDown, { size: 12 }),
            model.sort.length > 1 && h.span.class("text-2xs").children(String(sortIndex + 1))
          )
        ),
      h.div
        .class("absolute inset-y-0 -right-[4px] z-10 w-[8px] cursor-col-resize hover:bg-accent/40", model.resizing?.column === column.name && "bg-accent/60")
        .attrs({ role: "separator", "aria-orientation": "vertical", "aria-label": `Resize ${column.name}` })
        .on("pointerdown", ({ x }) => DataGridMessage.PressedResizeHandle({ column: column.name, x }), { preventDefault: true, capturePointer: true })
        .on("pointermove", ({ x }) => model.resizing === null ? undefined : DataGridMessage.MovedResizeHandle({ x }))
        .on("pointerup", DataGridMessage.ReleasedResizeHandle())
        .on("dblclick", DataGridMessage.DoubleClickedResizeHandle({ column: column.name }))
    )
})

const FilterCell = DataGridDef.fragment((h, column: ColumnInfo, model: DataGridModel) =>
  h.div.class("flex h-full items-center border-b border-r border-border bg-bg px-1").children(
    h.input
      .class("h-[22px] w-full rounded-sm border border-transparent bg-bg-subtle px-1.5 font-mono text-2xs text-fg outline-none placeholder:text-fg-subtle focus:border-accent")
      .attrs({ type: "text", placeholder: "filter", "aria-label": `Filter ${column.name}`, spellcheck: "false" })
      .value(model.quickFilters[column.name] ?? "")
      .on("input", ({ value }) => DataGridMessage.UpdatedQuickFilter({ column: column.name, value }))
  )
)

const DataCell = DataGridDef.fragment((h, options: {
  readonly frame: Frame
  readonly model: DataGridModel
  readonly row: ReadonlyArray<string | null>
  readonly rowIndex: number
  readonly col: number
  readonly column: ColumnInfo
  readonly selected: boolean
  readonly focused: boolean
  /** What covers the cell when it scrolls: the sticky columns to its left and the header above. */
  readonly covered: { readonly left: number; readonly top: number }
}) => {
  const { col, column, frame, model, row, rowIndex } = options
  const value = cellValue(frame, model, row, column)
  const shown = display(value, column.typeCategory)
  const editing = model.editing !== null && model.editing.row === rowIndex && model.editing.column === column.name
  const key = rowIndex < frame.inserts ? null : keyOf(row, frame.details.columns, frame.details.primaryKey)
  const staged = key !== null && column.name in (model.staged.updates[keyId(key)]?.set ?? {})
  const fk = column.foreignKey !== null || foreignKeyOf(column.name, frame.details.foreignKeys) !== undefined
  if (editing && model.editing !== null) {
    const list = enumListOf(model, frame)
    const combobox = list === null ? {} : {
      role: "combobox",
      "aria-autocomplete": "list",
      "aria-expanded": list.choices.length > 0 ? "true" : "false",
      "aria-controls": `${frame.editInputId}-values`,
      ...(list.highlighted === null ? {} : { "aria-activedescendant": `${frame.editInputId}-value-${list.highlighted}` })
    }
    return h.input.ref(EditInput).onMount(FocusEditInput(options.covered))
      .class("h-full w-full border-2 border-accent bg-bg px-1.5 font-mono text-xs text-fg outline-none")
      .attrs({ type: "text", id: frame.editInputId, "aria-label": `Edit ${column.name}`, spellcheck: "false", autocomplete: "off", ...combobox })
      .value(model.editing.draft)
      .on("input", ({ value }) => DataGridMessage.UpdatedEditDraft({ value }))
      .on("keydown", ({ key, shift }) =>
        key === "Enter" || key === "Escape" || key === "Tab" || (choicesOf(column) !== null && (key === "ArrowDown" || key === "ArrowUp"))
          ? DataGridMessage.PressedEditKey({ key, shift })
          : undefined, { preventDefault: true })
      .on("blur", DataGridMessage.BlurredEditInput())
  }
  return h.div
    .class(
      "group/cell flex h-full items-center gap-1 overflow-hidden whitespace-nowrap border-b border-r border-border px-2 font-mono text-xs",
      cellClasses(shown.kind),
      staged && "bg-staged",
      options.selected && "bg-selection",
      options.focused && "outline-2 -outline-offset-2 outline-accent"
    )
    .on("pointerdown", ({ button, shift }) => DataGridMessage.PressedCell({ row: rowIndex, col, shift, button }))
    .on("dblclick", DataGridMessage.DoubleClickedCell({ row: rowIndex, col }))
    .children(
      h.span.class("min-w-0 flex-1 truncate", shown.kind === "number" && "text-right").children(shown.text),
      fk && value !== null &&
        h.button
          .class(
            "size-4 shrink-0 items-center justify-center rounded-sm text-accent hover:bg-accent-soft group-hover/cell:flex",
            options.focused ? "flex" : "hidden"
          )
          .attrs({ type: "button", "aria-label": `Open the ${column.name} row this references`, tabindex: "-1" })
          // On press: the cell under it re-renders on the same press, which can eat a click.
          .on("pointerdown", ({ button }) => button === 0 ? DataGridMessage.ClickedFollowForeignKey({ row: rowIndex, col }) : undefined)
          .children(Icon(h, icons.openLink, { size: 11 }))
    )
})

/** Today in the user's time zone, as the calendar takes days: midnight UTC. */
const localToday = () => {
  const now = new Date()
  return DateTime.makeUnsafe(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()))
}

const calendarStepClass =
  "flex size-6 items-center justify-center rounded-sm text-fg-muted hover:bg-bg-hover hover:text-fg disabled:opacity-40"

const timeParts = [
  { name: "hour", label: "Hours", count: 24 },
  { name: "minute", label: "Minutes", count: 60 },
  { name: "second", label: "Seconds", count: 60 }
] as const

/**
 * Selects for the hour, minute and second; picking one changes it and keeps the other two. A
 * press marks the edit as picking, so the editor losing focus to the select doesn't end it, and
 * a pick hands focus back to the editor. Enter, Tab and Escape on a select act as in the editor.
 */
const TimeSelects = DataGridDef.fragment((h, time: TimeOfDay | null) => {
  const base = time ?? { hour: 0, minute: 0, second: 0 }
  return h.div.class("flex items-center gap-1 self-start").children(
    ...timeParts.flatMap((part, index) => [
      index > 0 && h.span.class("font-mono text-xs text-fg-subtle").children(":"),
      h.select
        .class(inputClass, "h-7 w-auto pr-6 font-mono text-xs")
        .attr("aria-label", part.label)
        // Its own handler, so the popup's doesn't cancel the press that opens it.
        .on("mousedown", () => undefined)
        .on("pointerdown", ({ button }) => button === 0 ? DataGridMessage.PressedCellTimeSelect() : undefined)
        .on("change", ({ value }) => DataGridMessage.PickedCellTime({ ...base, [part.name]: Number(value) }))
        .on("keydown", ({ key, shift }) =>
          key === "Enter" || key === "Escape" || key === "Tab" ? DataGridMessage.PressedEditKey({ key, shift }) : undefined, { preventDefault: true })
        .children(
          time === null && h.option.key("none").attr("value", "").disabled(true).selected(true).children("--"),
          ...Array.from({ length: part.count }, (_, n) =>
            h.option.key(String(n)).attr("value", String(n)).selected(time !== null && time[part.name] === n)
              .children(String(n).padStart(2, "0"))
          )
        )
    ])
  )
})

/**
 * Pickers under the editor of a date, time or timestamp cell: a calendar for
 * the day, lists for the time of day, or both, by the column's type. Picking
 * changes that part of the draft and keeps the rest. An enum cell gets a list
 * of its type's values instead, and a boolean cell true, false and (if the
 * column is nullable) NULL, narrowed by what's typed; ↑ and ↓ move through
 * it, and Enter, Tab or a click takes one. The editor keeps focus (presses in
 * the popup don't take it), so typing, Enter, Tab and Escape work as before.
 */
const CellPicker = DataGridDef.fragment((h, model: DataGridModel, frame: Frame) => {
  const editing = model.editing
  const column = editing === null ? undefined : frame.columns.find((c) => c.name === editing.column)
  const picker = editing === null || column === undefined ? null : pickerOf(column.typeCategory)
  const enumList = enumListOf(model, frame)
  const open = picker !== null || (enumList !== null && enumList.choices.length > 0)
  const time = editing === null || column === undefined ? null : timeOf(editing.draft, column.typeCategory)
  const today = localToday()
  const day = editing === null ? null : dateOf(editing.draft)
  const value = day === null ? null : DateTime.makeUnsafe(`${day}T00:00:00Z`)
  const month = editing?.month ?? value ?? today
  return Popover(h, {
    key: "cell-picker",
    props: {
      open,
      anchor: frame.editInputId,
      side: "bottom",
      align: "start",
      sideOffset: 4,
      initialFocus: false,
      finalFocus: false,
      topLayer
    },
    onEmit: {
      RequestedOpen: () => undefined,
      // The editor owns closing: Enter, Tab, Escape and presses elsewhere in the grid end the edit.
      RequestedClose: () => undefined,
      Settled: () => undefined
    },
    view: (popover) =>
      h.div.class("contents").children(popover.portal(h.div)?.children(
        popover.positioner(h.div.class("z-50 data-anchor-hidden:invisible")).children(
          popover.popup(h.div.class(popupClass, "flex items-stretch gap-2", enumList === null ? "p-2" : "p-1"))
            .attr("aria-label", column === undefined ? "Picker" : `Pick a ${enumList !== null ? "value" : picker?.date === true ? "date" : "time"} for ${column.name}`)
            // Keeps focus in the cell editor, so a press here doesn't blur (and commit) it.
            .on("mousedown", () => undefined, { preventDefault: "always" })
            // Focus leaving a time select for anywhere but another one ends the edit, as the editor's blur does.
            .on("focusout", ({ within }) => within ? undefined : DataGridMessage.LeftCellPicker())
            .children(
              picker?.date === true && Calendar(h, {
                key: "cell-calendar",
                props: { value, month, today },
                onEmit: {
                  Picked: ({ date }) => DataGridMessage.PickedCellCalendarDate({ date }),
                  RequestedMonth: ({ month }) => DataGridMessage.RequestedMonthCellCalendar({ month })
                },
                view: (calendar) =>
                  calendar.root(h.div.class("flex flex-col gap-1 select-none")).children(
                    ...calendar.months.map((shown) => [
                      h.div.class("flex items-center gap-1 px-0.5").children(
                        calendar.previous(h.button.class(calendarStepClass).attrs({ type: "button", "aria-label": "Previous month", tabindex: "-1" }))
                          .children(Icon(h, icons.chevronRight, { size: 13, class: "rotate-180" })),
                        shown.heading(h.div.class("flex-1 text-center text-xs font-semibold")).children(shown.title),
                        calendar.next(h.button.class(calendarStepClass).attrs({ type: "button", "aria-label": "Next month", tabindex: "-1" }))
                          .children(Icon(h, icons.chevronRight, { size: 13 }))
                      ),
                      shown.grid(h.table.class("border-collapse")).children(
                        h.thead(
                          h.tr(
                            ...calendar.weekdays.map((weekday, index) =>
                              calendar.weekday({ element: h.th.class("h-6 w-7 text-2xs font-medium text-fg-subtle"), index })
                                .children(weekday.short.slice(0, 2))
                            )
                          )
                        ),
                        h.tbody(
                          ...shown.weeks.map((week) =>
                            h.tr(
                              ...week.map((date) =>
                                shown.cell({ element: h.td.class("p-0"), date }).children(
                                  shown.day({
                                    element: h.button.class(
                                      "flex size-7 items-center justify-center rounded-sm font-mono text-xs text-fg outline-none hover:bg-bg-hover",
                                      "data-outside-month:text-fg-subtle data-today:font-semibold data-today:text-accent",
                                      "data-selected:bg-accent data-selected:text-accent-fg data-selected:hover:bg-accent"
                                    ).attr("type", "button"),
                                    date
                                  }).children(String(DateTime.getPartUtc(date, "day")))
                                )
                              )
                            )
                          )
                        )
                      )
                    ])
                  )
              }),
              picker?.time === true && TimeSelects(h, time),
              enumList !== null && column !== undefined && EnumValues(h, enumList, frame.editInputId, column.name)
            )
        )
      ))
  })
})

/** An enum or boolean cell's choices under its editor; the highlighted one is what Enter takes. */
const EnumValues = DataGridDef.fragment((h, list: { readonly choices: ReadonlyArray<string>; readonly highlighted: number | null }, inputId: string, column: string) =>
  h.div.class("flex max-h-64 min-w-40 flex-col overflow-y-auto")
    .attrs({ id: `${inputId}-values`, role: "listbox", "aria-label": `Values of ${column}` })
    .children(
      ...list.choices.map((label, index) => {
        const highlighted = index === list.highlighted
        // A new key when it becomes highlighted, so it mounts again and scrolls into view.
        const option = h.div.key(highlighted ? `${label}\u0000highlighted` : label)
        return (highlighted ? option.onMount(ScrollIntoView({})) : option)
          .class(
            "flex h-7 shrink-0 cursor-default items-center whitespace-nowrap rounded-sm px-2 font-mono text-xs",
            highlighted ? "bg-accent text-accent-fg" : "text-fg hover:bg-bg-hover"
          )
          .attrs({ id: `${inputId}-value-${index}`, role: "option", "aria-selected": highlighted ? "true" : "false" })
          .on("click", DataGridMessage.PickedCellEnumValue({ value: label }))
          .children(label)
      })
    ))

const jsonTokenClass: Record<JsonTokenKind, string> = {
  key: "text-syntax-type",
  string: "text-syntax-string",
  number: "text-syntax-number",
  literal: "text-syntax-keyword",
  punct: "text-fg-subtle",
  plain: ""
}

/** The same box, font and wrapping for the highlight layer and the textarea over it, so they line up. */
const jsonLayer = "col-start-1 row-start-1 m-0 min-w-0 p-2 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all"

/**
 * JSON with syntax highlighting. When editable, a transparent textarea sits
 * over the highlighted text in the same grid cell; the cell grows with the
 * text and the outer box scrolls both together.
 */
const JsonEditor = DataGridDef.fragment((h, name: string, text: string, editable: boolean) => {
  // A trailing newline in a <pre> draws no line; the textarea does. Keep them the same height.
  const highlighted = h.pre.class(jsonLayer, editable && "pointer-events-none", !editable && "selectable")
    .attr("aria-hidden", editable ? "true" : "false")
    .children(
      jsonTokens(text).map((token) =>
        token.kind === "plain" ? token.text : h.span.class(jsonTokenClass[token.kind]).children(token.text)
      ),
      "\n"
    )
  return h.div.class(
    "min-h-0 flex-1 overflow-auto rounded-md border border-border bg-bg",
    editable && "focus-within:border-accent"
  ).children(
    h.div.class("grid min-h-full grid-cols-[minmax(0,1fr)]").children(
      highlighted,
      editable && h.textarea
        .class(jsonLayer, "selectable h-full resize-none overflow-hidden bg-transparent text-transparent caret-fg outline-none")
        .attrs({ "aria-label": `Value of ${name}`, spellcheck: "false", rows: "1" })
        .value(text)
        .on("input", ({ value }) => DataGridMessage.UpdatedViewerDraft({ value }))
    )
  )
})

const Viewer = DataGridDef.fragment((h, model: DataGridModel, frame: Frame) => {
  const focus = model.selection?.focus
  const column = focus === undefined ? undefined : frame.columns[focus.col]
  const row = focus === undefined ? undefined : frame.row(focus.row)
  if (column === undefined || !Array.isArray(row) || focus === undefined) {
    return h.aside.class("flex w-[360px] shrink-0 flex-col border-l border-border bg-bg-subtle").children(
      EmptyState(h, { icon: "info", title: "No cell selected", detail: "Select a cell to see its full value." })
    )
  }
  const value = cellValue(frame, model, row, column)
  const editable = frame.editable && column.generated === null
  const isJson = column.typeCategory === "json"
  const text = value === null ? "" : isJson ? prettyJson(value) : value
  return h.aside.class("flex w-[360px] shrink-0 flex-col border-l border-border bg-bg-subtle").attr("aria-label", "Cell value").children(
    h.div.class("flex h-9 items-center gap-2 border-b border-border px-3").children(
      h.span.class("truncate text-sm font-semibold").children(column.name),
      h.span.class("truncate font-mono text-2xs text-fg-subtle").children(column.dataType),
      h.span.class("flex-1"),
      IconButton(h, { icon: "copy", label: "Copy value", size: "sm" }).on("click", DataGridMessage.ClickedCopyViewerValue()),
      IconButton(h, { icon: "close", label: "Close", shortcut: "Space", size: "sm" }).on("click", DataGridMessage.ClickedCloseViewer())
    ),
    h.div.class("flex min-h-0 flex-1 flex-col gap-2 p-3").children(
      value === null && model.viewerDraft === null && h.div.class("text-xs italic text-null").children("NULL"),
      value === "" && model.viewerDraft === null && h.div.class("text-xs italic text-fg-subtle").children("Empty string"),
      isJson
        ? JsonEditor(h, column.name, model.viewerDraft ?? text, editable)
        : editable
        ? h.textarea
          .class("selectable min-h-0 flex-1 resize-none rounded-md border border-border bg-bg p-2 font-mono text-xs leading-relaxed text-fg outline-none focus:border-accent")
          .attrs({ "aria-label": `Value of ${column.name}`, spellcheck: "false" })
          .value(model.viewerDraft ?? text)
          .on("input", ({ value }) => DataGridMessage.UpdatedViewerDraft({ value }))
        : h.pre.class("selectable min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all rounded-md border border-border bg-bg p-2 font-mono text-xs leading-relaxed")
          .children(text),
      editable && h.div.class("flex gap-2").children(
        Button(h, { size: "sm" }).disabled(!column.nullable).on("click", DataGridMessage.ClickedSetNull()).children("Set NULL"),
        h.span.class("flex-1"),
        Button(h, { size: "sm", variant: "primary" }).disabled(model.viewerDraft === null)
          .on("click", DataGridMessage.ClickedSaveViewerEdit()).children("Stage change")
      ),
      !frame.editable && frame.editBlocker !== null &&
        h.p.class("flex items-center gap-1 text-2xs text-fg-subtle").children(Icon(h, icons.readOnly, { size: 11 }), frame.editBlocker)
    )
  )
})

const layoutsOf = (model: DataGridModel): TableLayouts => ({ current: captureLayout(model), views: model.views })

const ViewsDialog = DataGridDef.fragment((h, model: DataGridModel) =>
  Dialog(h, {
    key: "views", props: { open: model.viewsOpen },
    onEmit: { RequestedOpen: () => undefined, RequestedClose: () => DataGridMessage.CloseViews(), Settled: () => undefined },
    view: d => h.div.class("contents").children(d.portal(h.div.class(dialogPortalClass))?.children(
      d.backdrop(h.div.class("fixed inset-0 bg-scrim")),
      d.viewport(h.div.class("fixed inset-0 grid place-items-center p-6")).children(
        d.popup(h.div.class("flex max-h-[80vh] w-full max-w-md flex-col gap-3 rounded-xl border border-border bg-bg-elevated-solid p-5 shadow-pop")).children(
          d.title(h.h2.class("text-base font-semibold")).children("Table views"),
          d.description(h.p.class("text-xs text-fg-muted")).children("Save columns, sorting and applied filters for " + h.props.tab.name + "."),
          h.form.class("flex gap-2").on("submit", DataGridMessage.SaveView()).children(
            h.input.class(inputClass).attrs({ placeholder: "View name", "aria-label": "View name" }).value(model.viewName)
              .on("input", ({ value }) => DataGridMessage.NamedView({ name: value })),
            Button(h, { variant: "primary" }).attr("type", "submit").disabled(!model.viewName.trim() ||
              model.views.some(v => v.name === model.viewName.trim() && v.name !== model.renaming))
              .children(model.renaming ? "Rename" : "Save current")),
          h.div.class("overflow-y-auto").children(model.views.map(v =>
            h.div.key(v.name).class("flex items-center gap-1 border-t border-border py-1 text-sm").children(
              h.button.class("flex-1 truncate text-left hover:text-accent").on("click", DataGridMessage.ApplyView({ layout: v.layout })).children(v.name),
              IconButton(h, { icon: "edit", label: "Rename " + v.name }).on("click", DataGridMessage.RenameView({ name: v.name })),
              IconButton(h, { icon: "delete", label: "Delete " + v.name }).on("click", DataGridMessage.DeleteView({ name: v.name }))))),
          h.div.class("flex justify-between").children(
            Button(h, { variant: "ghost" }).on("click", DataGridMessage.ApplyView({ layout: defaults })).children("Reset layout"),
            d.close(Button(h)).children("Done"))
        )
      )
    ))
  })
)

const ReviewDialog = DataGridDef.fragment((h, model: DataGridModel, statements: ReadonlyArray<{ sql: string }>) =>
  Dialog(h, {
    key: "review",
    props: { open: model.reviewOpen },
    onEmit: { RequestedOpen: () => undefined, RequestedClose: () => DataGridMessage.RequestedCloseReview(), Settled: () => undefined },
    view: (dialog) =>
      h.div.class("contents").children(dialog.portal(h.div.class(dialogPortalClass))?.children(
        dialog.backdrop(h.div.class("motion-fade fixed inset-0 bg-scrim")),
        dialog.viewport(h.div.class("fixed inset-0 grid place-items-center p-6")).children(
          dialog.popup(h.div.class("motion-dialog flex max-h-[80vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border bg-bg-elevated-solid shadow-pop")).children(
            h.div.class("border-b border-border px-5 py-4").children(
              dialog.title(h.h2.class("text-base font-semibold")).children(`Commit ${statements.length} change${statements.length === 1 ? "" : "s"}`),
              dialog.description(h.p.class("text-xs text-fg-muted")).children(
                "These statements run in one transaction. If any fails, or changes a different number of rows than expected, nothing is saved."
              )
            ),
            h.ol.class("selectable min-h-0 flex-1 overflow-auto px-5 py-3 font-mono text-xs").children(
              statements.map((statement, index) =>
                h.li.key(String(index)).class(
                  "flex gap-3 border-b border-border py-1.5 last:border-0",
                  model.applyError?.statementIndex === index && "bg-danger-soft"
                ).children(
                  h.span.class("w-6 shrink-0 text-right text-fg-subtle").children(String(index + 1)),
                  h.code.class("whitespace-pre-wrap break-all").children(statement.sql)
                )
              )
            ),
            model.applyError !== null &&
              h.div.class("mx-5 mb-3 rounded-md border border-danger/30 bg-danger-soft").children(ErrorState(h, { error: model.applyError, compact: true })),
            production(h.props.profile ?? undefined)?.confirmEdits && h.label.class("flex items-center gap-2 px-5 py-3 text-sm text-danger").children(
              h.input.attr("type", "checkbox").checked(model.productionAcknowledged)
                .on("change", ({ checked }) => DataGridMessage.AcknowledgedProduction({ checked })),
              `Commit to Production · ${h.props.profile?.name} / ${h.props.tab.database}`
            ),
            h.div.class("flex justify-end gap-2 border-t border-border bg-bg-subtle px-5 py-3").children(
              dialog.close(Button(h, { variant: "ghost" })).children("Cancel"),
              Button(h, { variant: "primary" }).disabled(h.isRunning(ApplyEdits) ||
                (!!production(h.props.profile ?? undefined)?.confirmEdits && !model.productionAcknowledged))
                .on("click", DataGridMessage.ClickedCommit())
                .children(h.isRunning(ApplyEdits) ? "Committing…" : "Commit")
            )
          )
        )
      ))
  })
)

/** Classes for the row form's text controls: the input style, without its fixed height. */
const formFieldClass = inputClass.replace("h-7 ", "")

/** One field of the row form: the column's label and type, the control its type calls for, NULL and revert. */
const FormField = DataGridDef.fragment((h, options: {
  readonly column: ColumnInfo
  /** What the field shows: its draft, or the current value. */
  readonly value: string | null
  /** The current value without the draft, which picks the control. */
  readonly current: string | null
  readonly changed: boolean
  readonly staged: boolean
  readonly editable: boolean
  /** What an unset field of a new row gets: its default, or NULL. */
  readonly unset: "DEFAULT" | "NULL"
  readonly foreignKey: boolean
  readonly autofocus: boolean
}) => {
  const { column, value } = options
  const id = h.id("row-form", column.name)
  const typeId = h.id("row-form-type", column.name)
  const control = formInputOf(column.typeCategory, options.current)
  // JSON reads pretty-printed until it's edited; the draft keeps what was typed.
  const text = value === null ? "" : !options.changed && column.typeCategory === "json" ? prettyJson(value) : value
  const placeholder = value === null ? options.unset : "empty string"
  const tone = options.changed ? "border-accent" : options.staged ? "bg-staged" : ""
  const update = (next: string | null) => DataGridMessage.UpdatedRowFormField({ column: column.name, value: next })
  // Named by the column alone; the type line describes it.
  const shared = {
    id,
    "aria-label": column.name,
    "aria-describedby": typeId,
    spellcheck: "false",
    ...(options.autofocus ? { autofocus: "" } : {}),
    ...(options.editable ? {} : { readonly: "" })
  }
  const field = control === "boolean"
    ? h.select.class(inputClass, "w-40 pr-6 font-mono text-xs", tone).attrs({ id, "aria-label": column.name, "aria-describedby": typeId, ...(options.autofocus ? { autofocus: "" } : {}) }).disabled(!options.editable)
      .on("change", ({ value: picked }) => update(picked === "" ? null : picked))
      .children(
        h.option.key("t").attr("value", "t").selected(value === "t" || value === "true").children("true"),
        h.option.key("f").attr("value", "f").selected(value === "f" || value === "false").children("false"),
        (column.nullable || value === null) && h.option.key("null").attr("value", "").selected(value === null).children(options.unset)
      )
    : column.enumValues !== null
    ? h.select.class(inputClass, "w-56 pr-6 font-mono text-xs", tone).attrs({ id, "aria-label": column.name, "aria-describedby": typeId, ...(options.autofocus ? { autofocus: "" } : {}) }).disabled(!options.editable)
      .on("change", ({ value: picked }) => update(picked === "" ? null : picked))
      .children(
        // A value the type no longer lists still shows, so the select doesn't misreport it.
        value !== null && !column.enumValues.includes(value) && h.option.key("current").attr("value", value).selected(true).children(value),
        ...column.enumValues.map((label) => h.option.key(label).attr("value", label).selected(value === label).children(label)),
        (column.nullable || value === null) && h.option.key("null").attr("value", "").selected(value === null).children(options.unset)
      )
    : control === "multiline"
    ? h.textarea.class(formFieldClass, "selectable resize-y py-1.5 font-mono text-xs leading-relaxed placeholder:italic", tone)
      .attrs({ ...shared, rows: String(formRows(text)), placeholder })
      .value(text)
      .on("input", ({ value: typed }) => update(typed))
      // Enter is a new line here; ⌘↵ stages like Enter does in a one-line field.
      .on("keydown", ({ ctrl, key, meta }) => key === "Enter" && (meta || ctrl) ? DataGridMessage.SubmittedRowForm() : undefined, { preventDefault: true })
    : h.input.class(formFieldClass, "selectable h-7 font-mono text-xs placeholder:italic", tone, isNumeric(column.typeCategory) && "text-right tabular")
      .attrs({ ...shared, type: "text", autocomplete: "off", placeholder })
      .value(text)
      .on("input", ({ value: typed }) => update(typed))
  return h.div.key(column.name).class("grid grid-cols-[minmax(0,180px)_minmax(0,1fr)] items-start gap-3 border-b border-border py-2 last:border-0").children(
    h.label.class("flex min-w-0 flex-col gap-0.5 pt-1").attrs({ for: id, title: fieldTitle(column) }).children(
      h.span.class("flex min-w-0 items-center gap-1 text-xs font-medium text-fg").children(
        column.isPrimaryKey && Icon(h, icons.primaryKey, { size: 12, class: "shrink-0 text-warning", label: "Primary key" }),
        options.foreignKey && Icon(h, icons.foreignKey, { size: 12, class: "shrink-0 text-accent", label: "Foreign key" }),
        h.span.class("truncate").children(column.name),
        options.staged && !options.changed && h.span.class("size-1.5 shrink-0 rounded-full bg-warning").attrs({ title: "Staged, not committed", "aria-label": "Staged" })
      ),
      h.span.class("truncate font-mono text-2xs text-fg-subtle").attr("id", typeId).children(
        `${shortType(column.dataType)}${column.nullable ? "" : " · not null"}${column.generated === null ? "" : " · generated"}`
      )
    ),
    h.div.class("flex min-w-0 items-start gap-1").children(
      h.div.class("min-w-0 flex-1").children(field),
      options.editable && column.nullable && control !== "boolean" && column.enumValues === null &&
        h.button.class(
          "h-7 shrink-0 rounded-md border px-1.5 font-mono text-2xs",
          value === null ? "border-accent bg-accent-soft text-accent" : "border-border text-fg-subtle hover:bg-bg-hover hover:text-fg"
        ).attrs({
          type: "button",
          "aria-pressed": value === null ? "true" : "false",
          "aria-label": `${column.name} is NULL`,
          title: value === null ? "Set to an empty string instead" : "Set to NULL"
        }).on("click", update(value === null ? "" : null)).children("NULL"),
      options.foreignKey && value !== null && !options.changed &&
        IconButton(h, { icon: "openLink", label: `Open the ${column.name} row this references`, tooltipSide: "left" })
          .on("click", DataGridMessage.ClickedFollowForeignKeyInForm({ column: column.name })),
      options.changed &&
        IconButton(h, { icon: "discard", label: `Revert ${column.name}`, tooltipSide: "left" })
          .on("click", DataGridMessage.ClickedRevertRowFormField({ column: column.name }))
    )
  )
})

const fieldTitle = (column: ColumnInfo) =>
  [
    `${column.name} · ${column.dataType}${column.nullable ? "" : " · NOT NULL"}`,
    column.default === null ? null : `Default: ${column.default}`,
    column.generated === null ? null : `Generated: ${column.generated}`,
    column.comment
  ].filter((line) => line !== null).join("\n")

/**
 * A row as a form: every column (hidden ones too) with its full value, one
 * per line. On an editable table the fields edit like cells: changes are
 * staged with the grid's other edits and saved on commit.
 */
const RowFormDialog = DataGridDef.fragment((h, model: DataGridModel, frame: Frame) => {
  const form = model.rowForm
  // A hidden tab's modal would cover the tab in front of it; it opens again with the tab.
  const open = form !== null && form.open && h.props.active
  const rowIndex = form?.row ?? 0
  const row = frame.row(rowIndex)
  const inserted = rowIndex < frame.inserts
  const deleted = Array.isArray(row) && formRowDeleted(model, frame, rowIndex, row)
  const editable = frame.editable && !deleted
  const changes = Object.keys(form?.drafts ?? {}).length
  const key = Array.isArray(row) && !inserted ? keyOf(row, frame.details.columns, frame.details.primaryKey) : null
  const stagedSet = key === null ? {} : model.staged.updates[keyId(key)]?.set ?? {}
  const insertValues = inserted ? model.staged.inserts[rowIndex]?.values ?? {} : {}
  const columns = formColumns(model, frame)
  const firstEditable = columns.find((c) => c.generated === null)
  const title = inserted ? "New row" : `Row ${formatCount(model.windowStart + rowIndex - frame.inserts + 1)}`
  return Dialog(h, {
    key: "row-form",
    props: { open },
    onEmit: { RequestedOpen: () => undefined, RequestedClose: () => DataGridMessage.RequestedCloseRowForm(), Settled: () => undefined },
    view: (dialog) =>
      h.div.class("contents").children(dialog.portal(h.div.class(dialogPortalClass))?.children(
        dialog.backdrop(h.div.class("motion-fade fixed inset-0 bg-scrim")),
        dialog.viewport(h.div.class("fixed inset-0 grid place-items-center p-6")).children(
          dialog.popup(h.div.class("motion-dialog flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border bg-bg-elevated-solid shadow-pop")).children(
            h.form.class("flex min-h-0 flex-1 flex-col").attr("aria-label", `${title} of ${h.props.tab.name}`)
              .on("submit", DataGridMessage.SubmittedRowForm())
              .children(
                // Header
                h.div.class("flex items-center gap-3 border-b border-border px-5 py-3").children(
                  h.div.class("rounded-lg bg-accent-soft p-2 text-accent").children(Icon(h, icons.table, { size: 16 })),
                  h.div.class("min-w-0 flex-1").children(
                    dialog.title(h.h2.class("flex items-center gap-2 text-base font-semibold")).children(
                      title,
                      inserted && h.span.class("rounded-sm bg-staged-new px-1.5 text-2xs font-medium text-success").children("not saved"),
                      deleted && h.span.class("rounded-sm bg-danger-soft px-1.5 text-2xs font-medium text-danger").children("staged for delete")
                    ),
                    dialog.description(h.p.class("truncate font-mono text-xs text-fg-muted")).children(`${h.props.tab.schema}.${h.props.tab.name}`)
                  ),
                  IconButton(h, { icon: "arrowUp", label: "Previous row" }).disabled(rowIndex <= 0)
                    .on("click", DataGridMessage.ClickedPreviousFormRow()),
                  IconButton(h, { icon: "arrowDown", label: "Next row" }).disabled(rowIndex >= frame.rowCount - 1)
                    .on("click", DataGridMessage.ClickedNextFormRow()),
                  dialog.close(h.button.class("rounded-md p-1 text-fg-subtle hover:bg-bg-hover hover:text-fg").attrs({ type: "button", "aria-label": "Close" }))
                    .children(Icon(h, icons.close, { size: 16 }))
                ),
                // Fields
                !frame.editable && frame.editBlocker !== null &&
                  h.p.class("flex items-center gap-1.5 border-b border-border bg-bg-subtle px-5 py-1.5 text-2xs text-fg-muted").children(
                    Icon(h, icons.readOnly, { size: 11 }),
                    `${frame.editBlocker} The form is read-only.`
                  ),
                deleted &&
                  h.p.class("border-b border-danger/30 bg-danger-soft px-5 py-1.5 text-2xs text-danger").children(
                    "This row is staged for delete. Restore it in the grid to edit it."
                  ),
                h.div.class("min-h-0 flex-1 overflow-y-auto px-5 py-1").children(
                  row === "error"
                    ? h.p.class("py-6 text-center text-xs text-danger").attr("role", "alert").children("Couldn't load this row.")
                    : !Array.isArray(row)
                    ? Loading(h, "Loading row…")
                    : columns.map((column) => {
                      const current = cellValue(frame, model, row, column)
                      const drafts = form?.drafts ?? {}
                      return FormField(h, {
                        column,
                        value: formValue(model, frame, row, column),
                        current,
                        changed: column.name in drafts,
                        staged: column.name in stagedSet,
                        editable: editable && column.generated === null,
                        unset: inserted && !(column.name in insertValues) && (column.default !== null || column.isIdentity || column.generated !== null)
                          ? "DEFAULT"
                          : "NULL",
                        foreignKey: !inserted && (column.foreignKey !== null || foreignKeyOf(column.name, frame.details.foreignKeys) !== undefined),
                        autofocus: editable && column === firstEditable
                      })
                    })
                ),
                // Footer
                h.div.class("flex items-center gap-2 border-t border-border bg-bg-subtle px-5 py-3").children(
                  Button(h, { size: "sm", variant: "ghost" }).disabled(!Array.isArray(row))
                    .on("click", DataGridMessage.ClickedCopyFormRowAsJson())
                    .children(Icon(h, icons.copy, { size: 13 }), "Copy as JSON"),
                  h.span.class("flex-1"),
                  changes > 0 && h.span.class("text-xs text-fg-muted").attr("aria-live", "polite").children(
                    `${changes} changed field${changes === 1 ? "" : "s"}`
                  ),
                  dialog.close(Button(h, { variant: "ghost" })).children(editable ? "Cancel" : "Close"),
                  editable &&
                    Button(h, { variant: "primary" }).attrs({ type: "submit", title: "Stage the changes (Enter, or ⌘↵ in a text area). Commit them with ⌘S." })
                      .disabled(changes === 0).children("Stage changes")
                )
              )
          )
        )
      ))
  })
})

const ColumnsPanel = DataGridDef.fragment((h, model: DataGridModel, frame: Frame) => {
  const all = orderedColumns(frame.details.columns, model.order)
  return Popover(h, {
    props: { open: model.columnsOpen, sideOffset: 6, align: "end" },
    onEmit: {
      RequestedOpen: () => DataGridMessage.RequestedOpenColumns(),
      RequestedClose: () => DataGridMessage.RequestedCloseColumns(),
      Settled: () => undefined
    },
    view: (popover) =>
      h.div.class("contents").children(
        popover.trigger({ element: IconButton(h, { icon: "columns", label: "Columns", active: model.columnsOpen }) }),
        popover.portal(h.div)?.children(
          popover.positioner(h.div.class("z-50")).children(
            popover.popup(h.div.class(popupClass, "w-72 p-0")).children(
              h.div.class("flex items-center justify-between border-b border-border px-3 py-2").children(
                popover.title(h.h3.class("text-xs font-semibold")).children("Columns"),
                h.button.class("text-2xs text-accent hover:underline").attr("type", "button")
                  .on("click", DataGridMessage.ClickedResetColumns()).children("Reset")
              ),
              SortableList(h, {
                props: { items: all.map((c) => c.name) },
                onEmit: ({ from, to }) => DataGridMessage.ReorderedColumns({ from, to }),
                view: (sortableList) =>
                  sortableList.list(h.ul.class("max-h-80 overflow-y-auto p-1")).children(
                    all.map((column) =>
                      sortableList.item({
                        element: h.li.class("flex h-7 items-center gap-1.5 rounded-sm px-1 text-xs data-moving:bg-accent-soft data-[drop-position=before]:shadow-[inset_0_2px_0_var(--accent)] data-[drop-position=after]:shadow-[inset_0_-2px_0_var(--accent)]"),
                        id: column.name
                      }).children(
                        sortableList.handle({ element: h.button.class("cursor-grab rounded-sm px-0.5 text-fg-subtle hover:text-fg"), id: column.name })
                          .attr("aria-label", `Move ${column.name}`).children(Icon(h, icons.reorder, { size: 12 })),
                        h.label.class("flex min-w-0 flex-1 items-center gap-1.5").children(
                          h.input.attr("type", "checkbox").class("accent-[var(--accent)]").checked(!model.hidden.includes(column.name))
                            .on("change", DataGridMessage.ToggledColumnVisible({ column: column.name })),
                          h.span.class("truncate").children(column.name)
                        ),
                        h.button.class(
                          "rounded-sm p-0.5",
                          model.pinned.includes(column.name) ? "text-accent" : "text-fg-subtle hover:text-fg"
                        ).attrs({
                          type: "button",
                          "aria-label": model.pinned.includes(column.name) ? `Unpin ${column.name}` : `Pin ${column.name}`,
                          "aria-pressed": model.pinned.includes(column.name) ? "true" : "false"
                        }).on("click", DataGridMessage.ToggledColumnPinned({ column: column.name }))
                          .children(Icon(h, icons.pin, { size: 12 }))
                      )
                    )
                  )
              })
            )
          )
        )
      )
  })
})

const exportItems = [
  { value: "export:csv", label: "Export all rows to CSV…" },
  { value: "export:json", label: "Export all rows to JSON…" }
]

const ExportMenu = DataGridDef.fragment((h, model: DataGridModel) =>
  Menu(h, {
    key: "export",
    props: { open: model.exportOpen, items: exportItems, align: "end", topLayer },
    onEmit: {
      RequestedOpen: () => DataGridMessage.RequestedOpenExport(),
      RequestedClose: () => DataGridMessage.RequestedCloseExport(),
      Picked: ({ value }) => DataGridMessage.PickedExportItem({ value }),
      Highlighted: () => undefined,
      RequestedQuery: () => undefined,
      Settled: () => undefined
    },
    view: (exportMenu) =>
      h.div.class("contents").children(
        exportMenu.trigger({ element: IconButton(h, { icon: "download", label: "Export", active: model.exportOpen }) }),
        exportMenu.positioner(h.div.class("z-50 outline-none")).children(
          exportMenu.popup(h.div.class(popupClass, "min-w-56")).children(
            exportItems.map((item) =>
              exportMenu.item({ element: h.div.class("flex h-7 cursor-default items-center rounded-sm px-2 text-sm outline-none data-highlighted:bg-accent data-highlighted:text-accent-fg"), value: item.value })
                .children(item.label)
            )
          )
        )
      )
  })
)

interface ContextEntry {
  readonly value: string
  readonly label: string
  readonly separatorBefore?: boolean
  readonly danger?: boolean
}

const contextEntries = (model: DataGridModel, frame: Frame): ReadonlyArray<ContextEntry> => {
  const target = model.contextTarget
  if (target === null) return []
  if (target._tag === "Header") {
    const pinned = model.pinned.includes(target.column)
    return [
      { value: "sortAsc", label: "Sort ascending" },
      { value: "sortDesc", label: "Sort descending" },
      { value: "clearSort", label: "Clear sort" },
      { value: "pin", label: pinned ? "Unpin column" : "Pin column", separatorBefore: true },
      { value: "hide", label: "Hide column" },
      { value: "moveLeft", label: "Move left" },
      { value: "moveRight", label: "Move right" },
      { value: "resetWidth", label: "Reset width" },
      { value: "showAll", label: "Show all columns", separatorBefore: true }
    ]
  }
  const column = frame.columns[target.col]
  const row = frame.row(target.row)
  const loaded = Array.isArray(row)
  const fk = column === undefined ? undefined : column.foreignKey !== null ? foreignKeyOf(column.name, frame.details.foreignKeys) ?? null : foreignKeyOf(column.name, frame.details.foreignKeys)
  const isData = target.row >= frame.inserts
  return [
    { value: "copy:tsv", label: "Copy" },
    { value: "copyHeader:tsv", label: "Copy with header" },
    { value: "copy:csv", label: "Copy as CSV" },
    { value: "copy:json", label: "Copy as JSON" },
    { value: "copy:sql", label: "Copy as SQL INSERT" },
    ...(frame.editable ? [{ value: "paste", label: "Paste" }] : []),
    { value: "view", label: "Show value", separatorBefore: true },
    ...(loaded ? [{ value: "form", label: frame.editable ? "Edit row in form…" : "Open row in form…" }] : []),
    ...(frame.editable && column?.generated === null ? [{ value: "edit", label: "Edit cell" }] : []),
    ...(frame.editable && column?.nullable === true ? [{ value: "setNull", label: "Set to NULL" }] : []),
    ...(loaded && column !== undefined ? [{ value: "filterValue", label: "Filter by this value" }] : []),
    ...(fk != null && loaded && isData ? [{ value: "followFk", label: `Open referenced ${fk.refTable} row`, separatorBefore: true }] : []),
    ...(loaded && isData ? frame.details.referencedBy.slice(0, 6).map((ref, i) => ({ value: `incoming:${i}`, label: `Rows in ${ref.schema}.${ref.table} referencing this` })) : []),
    ...deleteEntry(model, frame)
  ]
}

const deleteEntry = (model: DataGridModel, frame: Frame): ReadonlyArray<ContextEntry> => {
  if (!frame.editable) return []
  const plan = deletePlan(model, frame)
  if (plan.count === 0) return []
  return [{
    value: "deleteRows",
    label: plan.restore
      ? `Restore ${plan.count === 1 ? "row" : rowsLabel(plan.count)}`
      : `Delete ${plan.count === 1 ? "row" : rowsLabel(plan.count)}`,
    separatorBefore: true,
    danger: !plan.restore
  }]
}

/** Every row of the grid, as a row selection. */
const allRows = (frame: Frame): GridSelection => ({
  anchor: { row: 0, col: 0 },
  focus: { row: frame.rowCount - 1, col: frame.columns.length - 1 },
  rows: true,
  extra: []
})

/** ⌘ on macOS, Ctrl elsewhere: on macOS Ctrl-click is a right-click. */
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)
const isModClick = ({ ctrl, meta }: { readonly ctrl: boolean; readonly meta: boolean }) => isMac ? meta : ctrl

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

const gridSeed = ({ current, views }: TableLayouts) => ({ ...current, whereDraft: current.where, views })

export const DataGridNoDeps = DataGridDef.make({
  init: ({ props }) => ({
    revision: 0,
    ...gridSeed(initialLayout(props.tab, props.layouts)),
    viewsOpen: false,
    viewName: "",
    renaming: "",
    resizing: null,
    visible: { first: 0, last: 40 },
    windowStart: 0,
    selection: null,
    scroll: null,
    editing: null,
    staged: emptyStaged,
    nextInsertId: 1,
    viewerOpen: false,
    viewerDraft: null,
    columnsOpen: false,
    exportOpen: false,
    contextOpen: false,
    contextTarget: null,
    productionAcknowledged: false,
    reviewOpen: false,
    applyError: null,
    rowForm: null
  }),
  update: {
    LoadedColumns: ($, { names }) => $.evolve({
      ...reconcileLayout($.model, names),
      views: $.model.views.map(view => ({ ...view, layout: reconcileLayout(view.layout, names) }))
    }),
    PublishLayouts: $ => $.emit(DataGridEvents.ChangedLayouts({ layouts: layoutsOf($.model) })),
    OpenViews: $ => $.evolve({ viewsOpen: true, viewName: "", renaming: "" }),
    CloseViews: $ => $.evolve({ viewsOpen: false }),
    NamedView: ($, { name }) => $.evolve({ viewName: name }),
    RenameView: ($, { name }) => $.evolve({ viewName: name, renaming: name }),
    SaveView: $ => {
      const { views, viewName, renaming } = $.model
      const name = viewName.trim()
      if (!name || views.some(v => v.name === name && name !== renaming)) return $.model
      return $.evolve({
        views: renaming ? views.map(v => v.name === renaming ? { ...v, name } : v)
          : [...views, { name, layout: captureLayout($.model) }],
        viewName: "", renaming: ""
      })
    },
    DeleteView: ($, { name }) => $.evolve({ views: $.model.views.filter(v => v.name !== name), viewName: "", renaming: "" }),
    ApplyView: ($, { layout }) => $.set({
      ...resetView($.model), ...layout, whereDraft: layout.where, viewsOpen: false, viewerOpen: false
    }),
    ClickedRefresh: ($) => $.evolve({ revision: $.model.revision + 1 }),
    UpdatedWhere: ($, { value }) => $.evolve({ whereDraft: value }),
    PressedWhereKey: ($, { key }) =>
      key === "Enter"
        ? $.set({ ...resetView($.model), where: $.model.whereDraft.trim() })
        : key === "Escape"
        ? $.evolve({ whereDraft: $.model.where }).run(focusViewport)
        : $.model,
    ClickedClearWhere: ($) => $.set({ ...resetView($.model), where: "", whereDraft: "" }),
    ClickedClearFilters: ($) => $.set({ ...resetView($.model), where: "", whereDraft: "", quickFilters: {} }),
    ToggledFilters: ($) => $.evolve({ showFilters: !$.model.showFilters }),
    UpdatedQuickFilter: ($, { column, value }) => {
      const quickFilters = { ...$.model.quickFilters }
      if (value.trim() === "") delete quickFilters[column]
      else quickFilters[column] = value
      return $.set({ ...resetView($.model), quickFilters })
    },
    ClickedHeader: ($, { column, shift }) => {
      const current = $.model.sort.find((s) => s.column === column)
      const next: "asc" | "desc" | null = current === undefined ? "asc" : current.direction === "asc" ? "desc" : null
      const others = shift ? $.model.sort.filter((s) => s.column !== column) : []
      const sort = next === null ? others : [...others, { column, direction: next }]
      return $.set({ ...resetView($.model), sort })
    },
    PressedResizeHandle: ($, { column, x }) => {
      const info = AsyncResult.isSuccess($.queries.details) ? $.queries.details.value.columns.find((c) => c.name === column) : undefined
      return info === undefined ? $.model : $.evolve({ resizing: { column, startX: x, startWidth: widthOf($.model, info) } })
    },
    MovedResizeHandle: ($, { x }) => {
      const resizing = $.model.resizing
      if (resizing === null) return $.model
      const width = Math.round(Math.max(minColumnWidth, Math.min(maxColumnWidth, resizing.startWidth + x - resizing.startX)))
      return $.evolve({ widths: { ...$.model.widths, [resizing.column]: width } })
    },
    ReleasedResizeHandle: ($) => $.evolve({ resizing: null }),
    DoubleClickedResizeHandle: ($, { column }) => {
      const { [column]: _, ...widths } = $.model.widths
      return $.evolve({ widths })
    },
    ScrolledRowsGrid: ($, { first, last }) => $.evolve({ visible: { first, last } }),
    PressedCell: ($, { button, col, row, shift }) => {
      const frame = frameOf($.props, $.model, $.queries)
      if (frame === null) return $.model
      const base = $.model.editing === null ? $.model : commitEdit($.model, frame)
      if (button === 2) {
        const inside = base.selection !== null && selectionContains(base.selection, frame.columns.length, row, col)
        const selected = inside ? base : select(base, frame, row, col, false, false, false)
        return $.set({ ...selected, contextTarget: { _tag: "Cell", row, col } })
      }
      return $.set({ ...select(base, frame, row, col, shift, false, false), viewerDraft: null }).run(focusViewport)
    },
    DoubleClickedCell: ($, { col, row }) => {
      const frame = frameOf($.props, $.model, $.queries)
      if (frame === null) return $.model
      const next = startEdit($.model, frame, row, col)
      return next.editing === null ? $.evolve({ viewerOpen: true, viewerDraft: null }) : $.set(next)
    },
    PressedRowNumber: ($, { button, mod, row, shift }) => {
      const frame = frameOf($.props, $.model, $.queries)
      if (frame === null) return $.model
      const base = $.model.editing === null ? $.model : commitEdit($.model, frame)
      if (button === 2) {
        // Right-click inside a row selection keeps it, so the menu acts on all of it.
        const inside = base.selection?.rows === true && inRanges(selectedRanges(base.selection), row)
        const rows = inside ? base : select(base, frame, row, 0, false, true, false)
        return $.set({ ...rows, contextTarget: { _tag: "Cell", row, col: 0 } })
      }
      if (mod && !shift) return $.set({ ...base, selection: toggleRow(base.selection, row), viewerDraft: null }).run(focusViewport)
      const selected = select(base, frame, row, 0, shift, true, false)
      const rows = { ...selected, selection: selected.selection === null ? null : { ...selected.selection, rows: true } }
      return $.set({ ...rows, viewerDraft: null }).run(focusViewport)
    },
    PressedGutterHeader: ($) => {
      const frame = frameOf($.props, $.model, $.queries)
      if (frame === null || frame.rowCount === 0) return $.model
      return $.set({ ...$.model, selection: allRows(frame), viewerDraft: null }).run(focusViewport)
    },
    ClickedDeleteSelectedRows: ($) => {
      const frame = frameOf($.props, $.model, $.queries)
      return frame === null || !frame.editable ? $.model : $.set(stageDeletes($.model, frame)).run(focusViewport)
    },
    ClickedClearSelection: ($) => $.evolve({ selection: null }).run(focusViewport),
    PressedHeaderButton: ($, { column }) => $.evolve({ contextTarget: { _tag: "Header", column } }),
    PressedGridKey: ($, { key, mod, shift }) => {
      const frame = frameOf($.props, $.model, $.queries)
      if (frame === null) return $.model
      const focus = $.model.selection?.focus ?? { row: 0, col: 0 }
      const page = Math.max(1, $.model.visible.last - $.model.visible.first - 1)
      const move = (row: number, col: number) => $.set({ ...select($.model, frame, row, col, shift), viewerDraft: null })
      switch (key) {
        case "ArrowDown":
          return move(mod ? frame.rowCount - 1 : focus.row + 1, focus.col)
        case "ArrowUp":
          return move(mod ? 0 : focus.row - 1, focus.col)
        case "ArrowRight":
          return move(focus.row, mod ? frame.columns.length - 1 : focus.col + 1)
        case "ArrowLeft":
          return move(focus.row, mod ? 0 : focus.col - 1)
        case "Home":
          return move(mod ? 0 : focus.row, 0)
        case "End":
          return move(mod ? frame.rowCount - 1 : focus.row, frame.columns.length - 1)
        case "PageDown":
          return move(focus.row + page, focus.col)
        case "PageUp":
          return move(focus.row - page, focus.col)
        case "Enter":
        case "F2": {
          if (key === "Enter" && shift) return $.set(openRowForm($.model, frame, focus.row))
          const next = startEdit($.model, frame, focus.row, focus.col)
          return next.editing === null ? $.evolve({ viewerOpen: true }) : $.set(next)
        }
        case " ":
          return $.evolve({ viewerOpen: !$.model.viewerOpen, viewerDraft: null })
        case "Escape":
          return $.model.viewerOpen ? $.evolve({ viewerOpen: false }) : $.evolve({ selection: null })
        case "a":
          return mod && frame.rowCount > 0 ? $.evolve({ selection: allRows(frame) }) : $.model
        case "c": {
          const command = mod ? copyArgs($.model, frame, $.props, "tsv", shift) : null
          return command === null ? $.model : $.run(command)
        }
        case "v":
          if (!mod) return $.model
          return frame.editable
            ? $.run(ReadPaste.make({}))
            : $.send(ToastProvider, toastOf("grid-paste", "Can't paste here", frame.editBlocker ?? undefined, "error"))
        case "r":
          return mod ? $.evolve({ revision: $.model.revision + 1 }) : $.model
        case "s":
          return mod && stagedCount($.model.staged) > 0 ? $.evolve({ reviewOpen: true, applyError: null }) : $.model
        case "Backspace":
        case "Delete":
          return frame.editable ? $.set(stageDeletes($.model, frame)) : $.model
        default:
          return $.model
      }
    },
    UpdatedEditDraft: ($, { value }) =>
      $.model.editing === null ? $.model : $.evolve({ editing: { ...$.model.editing, draft: value, month: null, option: null } }),
    PressedEditKey: ($, { key, shift }) => {
      const frame = frameOf($.props, $.model, $.queries)
      if (frame === null || $.model.editing === null) return $.model
      if (key === "Escape") return $.evolve({ editing: null }).run(focusViewport)
      if (key === "ArrowDown" || key === "ArrowUp") {
        const list = enumListOf($.model, frame)
        if (list === null) return $.model
        const option = moveEnumHighlight(list.choices, list.highlighted, key === "ArrowDown" ? 1 : -1)
        return $.evolve({ editing: { ...$.model.editing, option } })
      }
      // Enter and Tab take the highlighted enum value, as a pick does.
      const committed = commitEdit(withEnumPick($.model, frame), frame)
      if (key === "Tab") {
        const focus = committed.selection?.focus ?? { row: $.model.editing.row, col: 0 }
        const next = startEdit(select(committed, frame, focus.row, focus.col + (shift ? -1 : 1), false), frame, focus.row, focus.col + (shift ? -1 : 1))
        return next.editing === null ? $.set(next).run(focusViewport) : $.set(next)
      }
      const focus = committed.selection?.focus ?? { row: $.model.editing.row, col: 0 }
      return $.set(select(committed, frame, focus.row + 1, focus.col, false)).run(focusViewport)
    },
    BlurredEditInput: ($) => {
      const frame = frameOf($.props, $.model, $.queries)
      // Focus is going to a time select under the editor: the edit goes on there.
      if ($.model.editing?.picking === true) return $.model
      return frame === null ? $.model : $.set(commitEdit($.model, frame))
    },
    PressedCellTimeSelect: ($) =>
      $.model.editing === null ? $.model : $.evolve({ editing: { ...$.model.editing, picking: true } }),
    LeftCellPicker: ($) => {
      const frame = frameOf($.props, $.model, $.queries)
      // A pick already handed focus back to the editor; otherwise focus left both, so the edit ends.
      if (frame === null || $.model.editing?.picking !== true) return $.model
      return $.set(commitEdit($.model, frame))
    },
    PickedCellCalendarDate: ($, { date }) => {
      const frame = frameOf($.props, $.model, $.queries)
      const editing = $.model.editing
      const column = editing === null ? undefined : frame?.columns.find((c) => c.name === editing.column)
      if (frame === null || editing === null || column === undefined) return $.model
      const picked = { ...editing, draft: withDate(editing.draft, column.typeCategory, DateTime.formatIsoDateUtc(date)), month: null }
      // A date is done once its day is picked; a timestamp stays open for its time.
      return column.typeCategory === "date"
        ? $.set(commitEdit({ ...$.model, editing: picked }, frame)).run(focusViewport)
        : $.evolve({ editing: picked })
    },
    PickedCellTime: ($, time) => {
      const frame = frameOf($.props, $.model, $.queries)
      const editing = $.model.editing
      const column = editing === null ? undefined : frame?.columns.find((c) => c.name === editing.column)
      if (editing === null || column === undefined) return $.model
      const draft = withTime(editing.draft, column.typeCategory, time, DateTime.formatIsoDateUtc(localToday()))
      return $.evolve({ editing: { ...editing, draft, picking: false } }).run(focusEditInput)
    },
    PickedCellEnumValue: ($, { value }) => {
      const frame = frameOf($.props, $.model, $.queries)
      const editing = $.model.editing
      if (frame === null || editing === null) return $.model
      return $.set(commitEdit({ ...$.model, editing: { ...editing, draft: value } }, frame)).run(focusViewport)
    },
    RequestedMonthCellCalendar: ($, { month }) =>
      $.model.editing === null ? $.model : $.evolve({ editing: { ...$.model.editing, month } }),
    ClickedFollowForeignKey: ($, { col, row }) => {
      const frame = frameOf($.props, $.model, $.queries)
      const event = frame === null ? null : foreignKeyEvent($.props, $.model, frame, row, frame.columns[col])
      return event === null ? $.model : $.emit(event)
    },
    ClickedAddRow: ($) => {
      const frame = frameOf($.props, $.model, $.queries)
      if (frame === null || !frame.editable) return $.model
      const id = `new-${$.model.nextInsertId}`
      const next = {
        ...$.model,
        nextInsertId: $.model.nextInsertId + 1,
        staged: { ...$.model.staged, inserts: [{ id, values: {} }, ...$.model.staged.inserts] },
        scroll: scrollTo($.model, 0, null)
      }
      const firstEditable = frame.columns.findIndex((c) => !c.isIdentity && c.generated === null && c.default === null)
      const col = Math.max(0, firstEditable)
      const selected = { ...next, selection: { anchor: { row: 0, col }, focus: { row: 0, col }, rows: false, extra: [] } }
      const frameAfter = frameOf($.props, selected, $.queries)
      const editing = frameAfter === null ? selected : startEdit(selected, frameAfter, 0, col)
      return $.set(editing)
    },
    ClickedDiscardChanges: ($) => $.evolve({ staged: emptyStaged, editing: null, reviewOpen: false, applyError: null }),
    ClickedReviewChanges: ($) => {
      const frame = frameOf($.props, $.model, $.queries)
      const model = frame === null ? $.model : stageRowForm(commitEdit($.model, frame), frame, true)
      return $.set({ ...model, reviewOpen: true, applyError: null })
    },
    AcknowledgedProduction: ($, { checked }) => $.evolve({ productionAcknowledged: checked }),
    RequestedCloseReview: ($) => $.evolve({ reviewOpen: false, productionAcknowledged: false }),
    ClickedCommit: ($) => {
      const session = sessionOf($.queries)
      if (session === null || session.readOnly || $.props.profile === null || $.props.profile?.readOnly ||
          (production($.props.profile)?.confirmEdits && !$.model.productionAcknowledged)) return $.model
      const statements = stagedStatements($.model.staged, dialectFor("postgres"), { schema: $.props.tab.schema, name: $.props.tab.name })
      return statements.length === 0 ? $.evolve({ reviewOpen: false }) : $.evolve({ applyError: null, productionAcknowledged: false }).run(ApplyEdits.make({ sessionId: session.sessionId, statements }))
    },
    SucceededApplyEdits: ($, { count }) =>
      $.evolve({
        staged: emptyStaged,
        reviewOpen: false,
        applyError: null,
        revision: $.model.revision + 1,
        editing: null,
        // Deleted rows are gone after the refetch: the selection would point at the rows that moved up.
        selection: Object.keys($.model.staged.deletes).length > 0 ? null : $.model.selection,
        rowForm: Object.keys($.model.staged.deletes).length > 0 ? null : $.model.rowForm
      })
        .send(ToastProvider, toastOf("grid-commit", `Committed ${count} change${count === 1 ? "" : "s"}`)),
    FailedApplyEdits: ($, problem) => $.evolve({ applyError: problem, reviewOpen: true }),
    RequestedOpenColumns: ($) => $.evolve({ columnsOpen: true }),
    RequestedCloseColumns: ($) => $.evolve({ columnsOpen: false }),
    ToggledColumnVisible: ($, { column }) =>
      $.evolve({ hidden: $.model.hidden.includes(column) ? $.model.hidden.filter((c) => c !== column) : [...$.model.hidden, column], selection: null }),
    ToggledColumnPinned: ($, { column }) =>
      $.evolve({ pinned: $.model.pinned.includes(column) ? $.model.pinned.filter((c) => c !== column) : [...$.model.pinned, column], selection: null }),
    ReorderedColumns: ($, { from, to }) => {
      if (!AsyncResult.isSuccess($.queries.details)) return $.model
      const names = orderedColumns($.queries.details.value.columns, $.model.order).map((c) => c.name)
      const [moved] = names.splice(from, 1)
      if (moved !== undefined) names.splice(to, 0, moved)
      return $.evolve({ order: names, selection: null })
    },
    ClickedResetColumns: ($) => $.evolve({ order: [], hidden: [], pinned: [], widths: {}, selection: null }),
    RequestedOpenExport: ($) => $.evolve({ exportOpen: true }),
    RequestedCloseExport: ($) => $.evolve({ exportOpen: false }),
    PickedExportItem: ($, { value }) => {
      const frame = frameOf($.props, $.model, $.queries)
      if (frame === null) return $.evolve({ exportOpen: false })
      const format = value === "export:json" ? "json" : "csv"
      return $.evolve({ exportOpen: false }).run(ExportRows.make({
        sessionId: frame.session.sessionId,
        sql: dialectFor("postgres").selectSql(frame.query),
        format,
        defaultName: exportName($.props)
      }))
    },
    RequestedOpenContextMenu: ($) => $.evolve({ contextOpen: true }),
    RequestedCloseContextMenu: ($) => $.evolve({ contextOpen: false }),
    PickedContextMenuItem: ($, { value }) => {
      const frame = frameOf($.props, $.model, $.queries)
      const closed = { ...$.model, contextOpen: false }
      const target = $.model.contextTarget
      if (frame === null || target === null) return $.set(closed)
      if (target._tag === "Header") return $.set(headerAction(closed, frame, target.column, value))
      const [action, arg] = value.split(":")
      switch (action) {
        case "copy":
        case "copyHeader": {
          const format = arg === "csv" || arg === "json" || arg === "sql" ? arg : "tsv"
          const command = copyArgs(closed, frame, $.props, format, action === "copyHeader" || format === "csv")
          return command === null ? $.set(closed) : $.set(closed).run(command)
        }
        case "paste":
          return $.set(closed).run(ReadPaste.make({}))
        case "view":
          return $.set({ ...closed, viewerOpen: true, viewerDraft: null })
        case "form":
          return $.set(openRowForm(closed, frame, target.row))
        case "edit": {
          const next = startEdit(closed, frame, target.row, target.col)
          return $.set(next)
        }
        case "setNull": {
          const column = frame.columns[target.col]
          return column === undefined ? $.set(closed) : $.set(stageValue(closed, frame, target.row, column.name, null))
        }
        case "filterValue": {
          const column = frame.columns[target.col]
          const row = frame.row(target.row)
          if (column === undefined || !Array.isArray(row)) return $.set(closed)
          const value = cellValue(frame, closed, row, column)
          const quickFilters = { ...closed.quickFilters, [column.name]: value === null ? "null" : `=${value}` }
          return $.set({ ...resetView(closed), quickFilters, showFilters: true })
        }
        case "followFk": {
          const event = foreignKeyEvent($.props, closed, frame, target.row, frame.columns[target.col])
          return event === null ? $.set(closed) : $.set(closed).emit(event)
        }
        case "incoming": {
          const ref = frame.details.referencedBy[Number(arg)]
          const row = frame.row(target.row)
          if (ref === undefined || !Array.isArray(row)) return $.set(closed)
          const where = foreignKeyWhere(ref, row, frame.details.columns, dialectFor("postgres"), "incoming")
          return where === null ? $.set(closed) : $.set(closed).emit(DataGridEvents.RequestedOpenObject({
            target: { connectionId: $.props.tab.connectionId, database: $.props.tab.database, schema: ref.schema, name: ref.table, kind: "table", signature: null },
            view: "data",
            where
          }))
        }
        case "deleteRows":
          return $.set(stageDeletes(closed, frame))
        default:
          return $.set(closed)
      }
    },
    ClickedCloseViewer: ($) => $.evolve({ viewerOpen: false, viewerDraft: null }),
    UpdatedViewerDraft: ($, { value }) => $.evolve({ viewerDraft: value }),
    ClickedSaveViewerEdit: ($) => {
      const frame = frameOf($.props, $.model, $.queries)
      const focus = $.model.selection?.focus
      const column = focus === undefined || frame === null ? undefined : frame.columns[focus.col]
      if (frame === null || focus === undefined || column === undefined || $.model.viewerDraft === null) return $.model
      return $.set({ ...stageValue($.model, frame, focus.row, column.name, $.model.viewerDraft), viewerDraft: null })
    },
    ClickedSetNull: ($) => {
      const frame = frameOf($.props, $.model, $.queries)
      const focus = $.model.selection?.focus
      const column = focus === undefined || frame === null ? undefined : frame.columns[focus.col]
      if (frame === null || focus === undefined || column === undefined) return $.model
      return $.set({ ...stageValue($.model, frame, focus.row, column.name, null), viewerDraft: null })
    },
    ClickedCopyViewerValue: ($) => {
      const frame = frameOf($.props, $.model, $.queries)
      if (frame === null || $.model.selection === null) return $.model
      const focus = $.model.selection.focus
      const command = copyArgs({ ...$.model, selection: { anchor: focus, focus, rows: false, extra: [] } }, frame, $.props, "tsv", false)
      return command === null ? $.model : $.run(command)
    },
    ClickedOpenInConsole: ($) => {
      const frame = frameOf($.props, $.model, $.queries)
      if (frame === null) return $.model
      return $.emit(DataGridEvents.RequestedNewConsole({
        connectionId: $.props.tab.connectionId,
        database: $.props.tab.database,
        sql: `${dialectFor("postgres").selectSql(frame.query)}\nLIMIT 100;`
      }))
    },
    ClickedOpenRowForm: ($) => {
      const frame = frameOf($.props, $.model, $.queries)
      const focus = $.model.selection?.focus
      return frame === null || focus === undefined ? $.model : $.set(openRowForm($.model, frame, focus.row))
    },
    DoubleClickedRowNumber: ($, { row }) => {
      const frame = frameOf($.props, $.model, $.queries)
      return frame === null ? $.model : $.set(openRowForm($.model, frame, row))
    },
    RequestedCloseRowForm: ($) =>
      $.model.rowForm === null ? $.model : $.evolve({ rowForm: { ...$.model.rowForm, open: false, drafts: {} } }).run(focusViewport),
    UpdatedRowFormField: ($, { column, value }) => {
      const frame = frameOf($.props, $.model, $.queries)
      const form = $.model.rowForm
      const row = form === null || frame === null ? undefined : frame.row(form.row)
      const info = frame?.details.columns.find((c) => c.name === column)
      if (form === null || !form.open || frame === null || !Array.isArray(row) || info === undefined) return $.model
      const drafts = { ...form.drafts }
      // Typing a value back to what it was isn't a change.
      if (value === cellValue(frame, $.model, row, info)) delete drafts[column]
      else drafts[column] = value
      return $.evolve({ rowForm: { ...form, drafts } })
    },
    ClickedRevertRowFormField: ($, { column }) => {
      const form = $.model.rowForm
      if (form === null) return $.model
      const { [column]: _, ...drafts } = form.drafts
      return $.evolve({ rowForm: { ...form, drafts } })
    },
    ClickedPreviousFormRow: ($) => {
      const frame = frameOf($.props, $.model, $.queries)
      return frame === null ? $.model : $.set(moveRowForm($.model, frame, -1))
    },
    ClickedNextFormRow: ($) => {
      const frame = frameOf($.props, $.model, $.queries)
      return frame === null ? $.model : $.set(moveRowForm($.model, frame, 1))
    },
    SubmittedRowForm: ($) => {
      const frame = frameOf($.props, $.model, $.queries)
      if (frame === null || $.model.rowForm?.open !== true) return $.model
      return $.set(stageRowForm($.model, frame, true)).run(focusViewport)
    },
    ClickedFollowForeignKeyInForm: ($, { column }) => {
      const frame = frameOf($.props, $.model, $.queries)
      const form = $.model.rowForm
      if (frame === null || form === null) return $.model
      // The other table opens in a new tab: stage what was typed and close, so nothing is lost or left open.
      const staged = stageRowForm($.model, frame, true)
      const event = foreignKeyEvent($.props, staged, frame, form.row, frame.details.columns.find((c) => c.name === column))
      return event === null ? $.model : $.set(staged).emit(event)
    },
    ClickedCopyFormRowAsJson: ($) => {
      const frame = frameOf($.props, $.model, $.queries)
      const form = $.model.rowForm
      const row = form === null || frame === null ? undefined : frame.row(form.row)
      if (frame === null || !Array.isArray(row)) return $.model
      const columns = frame.details.columns
      return $.run(CopyRows.make({
        format: "json",
        header: false,
        engine: "postgres",
        table: { schema: $.props.tab.schema, name: $.props.tab.name },
        columns: columns.map((c, index) => ({ name: c.name, category: c.typeCategory, index })),
        rows: [columns.map((c) => formValue($.model, frame, row, c))],
        fetch: null,
        pick: null
      }))
    },
    ClickedNextWindow: ($) => $.set({ ...resetView($.model), windowStart: $.model.windowStart + windowSize }),
    ClickedPreviousWindow: ($) => $.set({ ...resetView($.model), windowStart: Math.max(0, $.model.windowStart - windowSize) }),
    CompletedCopy: ($, { format, rows }) =>
      $.send(ToastProvider, toastOf("grid-copy", `Copied ${formatCount(rows)} row${rows === 1 ? "" : "s"}`, copyLabels[format])),
    FailedCopy: ($, { message }) => $.send(ToastProvider, toastOf("grid-copy", "Couldn't copy", message, "error")),
    ReadClipboardCells: ($, { cells }) => {
      const frame = frameOf($.props, $.model, $.queries)
      if (frame === null || !frame.editable || cells.length === 0) return $.model
      const { model, pasted, skipped } = pasteCells($.model, frame, cells)
      const note = skipped === 0 ? undefined : `Skipped ${formatCount(skipped)} that can't take the value (generated, NOT NULL or not loaded)`
      return pasted === 0
        ? $.send(ToastProvider, toastOf("grid-paste", "Nothing pasted", note, "error"))
        : $.set(model).send(ToastProvider, toastOf("grid-paste", `Pasted ${formatCount(pasted)} cell${pasted === 1 ? "" : "s"}`, note))
    },
    FailedPaste: ($, { message }) => $.send(ToastProvider, toastOf("grid-paste", "Couldn't paste", message, "error")),
    CompletedExport: ($, { path, rows }) =>
      $.send(ToastProvider, toastOf("grid-export", `Exported ${formatCount(rows)} rows`, path)),
    FailedExport: ($, { message }) => $.send(ToastProvider, toastOf("grid-export", "Export failed", message, "error")),
    CancelledExport: ($) => $.model
  },
  // One document keydown listener per instance: ⌘R refreshes, ⌘S reviews staged changes.
  subscriptions: ({ model, props }) => [
    props.layouts && !props.tab.initialWhere && !model.resizing && !Equal.equals(layoutsOf(model), props.layouts) &&
      Subscription.make("layout", Stream.make(DataGridMessage.PublishLayouts())),
    props.active && HtmlSubscription.onDocument("keydown", ({ ctrl, editable, key, meta }) => {
      if (!(meta || ctrl)) return undefined
      const lower = key.toLowerCase()
      if (lower === "r" && !editable) return DataGridMessage.ClickedRefresh()
      if (lower === "s" && stagedCount(model.staged) > 0) return DataGridMessage.ClickedReviewChanges()
      return undefined
    }, { preventDefault: true })
  ],
  view: (h, model) => {
    const frame = frameOf(h.props, model, h.queries)
    if (frame === null) {
      const failure = Option.orElse(AsyncResult.error(h.queries.session), () => AsyncResult.error(h.queries.details))
      return Option.isSome(failure)
        ? ErrorState(h, { error: failure.value, retry: DataGridMessage.ClickedRefresh() })
        : Loading(h, "Loading table…")
    }
    const staged = stagedCount(model.staged)
    const statements = staged === 0 ? [] : stagedStatements(model.staged, dialectFor("postgres"), { schema: h.props.tab.schema, name: h.props.tab.name })
    const counting = !AsyncResult.isSuccess(h.queries.count) || h.queries.count.waiting
    const countExact = AsyncResult.isSuccess(h.queries.count)
    const filtered = model.where !== "" || Object.keys(model.quickFilters).length > 0
    const entries = contextEntries(model, frame)
    return h.div.class("flex h-full min-h-0 flex-col").children(
      // Toolbar
      h.div.class("flex h-10 shrink-0 items-center gap-1 border-b border-border px-2").children(
        IconButton(h, { icon: "refresh", label: "Refresh", shortcut: "⌘R" }).on("click", DataGridMessage.ClickedRefresh()),
        h.div.class("relative flex min-w-0 flex-1 items-center").children(
          h.span.class("pointer-events-none absolute left-2 font-mono text-2xs font-semibold text-fg-subtle").children("WHERE"),
          h.input.ref(WhereInput)
            .class(inputClass, "pl-14 font-mono text-xs", model.whereDraft !== model.where && "border-warning")
            .attrs({ type: "text", placeholder: "condition, e.g. created_at > now() - interval '1 day'  (Enter to apply)", "aria-label": "WHERE condition", spellcheck: "false" })
            .value(model.whereDraft)
            .on("input", ({ value }) => DataGridMessage.UpdatedWhere({ value }))
            .on("keydown", ({ key }) => key === "Enter" || key === "Escape" ? DataGridMessage.PressedWhereKey({ key }) : undefined, { preventDefault: true }),
          model.where !== "" &&
            h.button.class("absolute right-1.5 rounded-sm p-0.5 text-fg-subtle hover:text-fg").attrs({ type: "button", "aria-label": "Clear condition" })
              .on("click", DataGridMessage.ClickedClearWhere()).children(Icon(h, icons.close, { size: 13 }))
        ),
        IconButton(h, { icon: "filter", label: "Column filters", active: model.showFilters || Object.keys(model.quickFilters).length > 0 })
          .on("click", DataGridMessage.ToggledFilters()),
        !h.props.tab.initialWhere && IconButton(h, { icon: "view", label: "Table views" }).on("click", DataGridMessage.OpenViews()),
        ColumnsPanel(h, model, frame),
        frame.editable
          ? IconButton(h, { icon: "add", label: "Add row" }).on("click", DataGridMessage.ClickedAddRow())
          : h.span.class("tooltip flex size-7 items-center justify-center text-fg-subtle").attrs({ "data-tooltip": frame.editBlocker ?? "", "aria-label": frame.editBlocker ?? "" })
            .children(Icon(h, icons.readOnly, { size: 14 })),
        IconButton(h, { icon: "expand", label: frame.editable ? "Edit row in form" : "Open row in form", shortcut: "⇧↵" })
          .disabled(model.selection === null || !Array.isArray(frame.row(model.selection.focus.row)))
          .on("click", DataGridMessage.ClickedOpenRowForm()),
        ExportMenu(h, model),
        IconButton(h, { icon: "console", label: "Open in console" }).on("click", DataGridMessage.ClickedOpenInConsole()),
        SelectionBar(h, model, frame),
        h.span.class("ml-1 flex shrink-0 items-center gap-1.5 text-xs text-fg-muted tabular").attr("aria-live", "polite").children(
          counting && Spinner(h, 10),
          `${countExact ? "" : "~"}${formatCount(frame.total)} row${frame.total === 1 ? "" : "s"}${filtered ? " matching" : ""}`
        )
      ),
      frame.pageError !== null &&
        h.div.class("border-b border-danger/30 bg-danger-soft").children(ErrorState(h, { error: frame.pageError, retry: DataGridMessage.ClickedRefresh(), compact: true })),
      // Grid + viewer
      h.div.class("flex min-h-0 flex-1").children(
        // Unfiltered and empty: nothing to show. Filtered and empty: keep the grid, so
        // its header and quick-filter row stay reachable, and overlay the message.
        frame.rowCount === 0 && !filtered && frame.pageError === null && !counting
          ? h.div.class("flex-1").children(EmptyState(h, {
            icon: "table",
            title: "This table is empty",
            detail: frame.editable ? "Add a row with the + button." : undefined
          }))
          : ContextMenu(h, {
            props: { open: model.contextOpen, items: entries.map(({ label, value }) => ({ value, label })), topLayer },
            onEmit: {
              RequestedOpen: () => DataGridMessage.RequestedOpenContextMenu(),
              RequestedClose: () => DataGridMessage.RequestedCloseContextMenu(),
              Picked: ({ value }) => DataGridMessage.PickedContextMenuItem({ value }),
              Highlighted: () => undefined,
              Settled: () => undefined
            },
            view: (contextMenu) =>
              h.div.class("relative min-w-0 flex-1").children(
                contextMenu.trigger(h.div.class("absolute inset-0").attr("tabindex", "-1")).children(GridBody(h, model, frame)),
                frame.rowCount === 0 && filtered && frame.pageError === null && !counting &&
                  h.div.class("pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-center")
                    .attr("style", `top:${headerHeightOf(model)}px`).children(
                      h.div.class("pointer-events-auto").children(EmptyState(h, {
                        icon: "table",
                        title: "No rows match",
                        detail: "Change or clear the filters.",
                        actions: [Button(h, {}).on("click", DataGridMessage.ClickedClearFilters()).children("Clear filters")]
                      }))
                    ),
                CellPicker(h, model, frame),
                contextMenu.positioner(h.div.class("z-50 outline-none")).children(
                  contextMenu.popup(h.div.class(popupClass, "min-w-56")).children(
                    entries.flatMap((entry) => [
                      entry.separatorBefore === true && contextMenu.separator(h.div.class("mx-2 my-1 h-px bg-border")),
                      contextMenu.item({
                        element: h.div.class(
                          "flex h-7 cursor-default select-none items-center rounded-sm px-2 text-sm outline-none data-highlighted:bg-accent data-highlighted:text-accent-fg",
                          entry.danger === true && "text-danger"
                        ),
                        value: entry.value
                      }).children(entry.label)
                    ])
                  )
                )
              )
          }),
        model.viewerOpen && Viewer(h, model, frame)
      ),
      // Footer: window pager, staged changes
      frame.total > windowSize &&
        h.div.class("flex h-8 shrink-0 items-center gap-2 border-t border-border px-3 text-xs text-fg-muted").children(
          `Rows ${formatCount(model.windowStart + 1)}–${formatCount(Math.min(frame.total, model.windowStart + windowSize))} of ${formatCount(frame.total)}`,
          Button(h, { size: "sm" }).disabled(model.windowStart === 0).on("click", DataGridMessage.ClickedPreviousWindow()).children("Previous"),
          Button(h, { size: "sm" }).disabled(model.windowStart + windowSize >= frame.total).on("click", DataGridMessage.ClickedNextWindow()).children("Next")
        ),
      staged > 0 &&
        h.div.class("flex h-10 shrink-0 items-center gap-2 border-t border-warning/40 bg-warning-soft px-3 text-xs").attr("role", "status").children(
          Icon(h, icons.edit, { size: 14, class: "text-warning" }),
          h.span.class("font-medium").children(`${staged} staged change${staged === 1 ? "" : "s"}`),
          h.span.class("text-fg-muted").children("Not saved yet."),
          h.span.class("flex-1"),
          Button(h, { size: "sm", variant: "ghost" }).on("click", DataGridMessage.ClickedDiscardChanges()).children(Icon(h, icons.discard, { size: 13 }), "Discard"),
          Button(h, { size: "sm" }).on("click", DataGridMessage.ClickedReviewChanges()).children("Review SQL…"),
          Button(h, { size: "sm", variant: "primary" }).on("click", DataGridMessage.ClickedReviewChanges()).children("Commit ⌘S")
        ),
      ViewsDialog(h, model),
      ReviewDialog(h, model, statements),
      RowFormDialog(h, model, frame)
    )
  }
})

/** For a row selection: how many rows, and Delete (or Restore) and Clear. */
const SelectionBar = DataGridDef.fragment((h, model: DataGridModel, frame: Frame) => {
  if (model.selection === null || !model.selection.rows) return null
  const selected = rangesSize(selectedRanges(model.selection))
  const plan = deletePlan(model, frame)
  // Only loaded rows can be staged (at most 5,000 at a time).
  const partial = plan.count > 0 && plan.count < selected
  const tooltip = !frame.editable
    ? frame.editBlocker ?? ""
    : plan.count === 0
    ? "The selected rows aren't loaded yet."
    : partial
    ? `Only the ${formatCount(plan.count)} loaded rows can be deleted here. Use the console for the rest.`
    : plan.restore
    ? "Take back the staged deletes  ⌫"
    : "Stage a delete of the selected rows  ⌫"
  return h.div
    .class("ml-1 flex h-7 shrink-0 items-center gap-0.5 rounded-md border border-border bg-bg-subtle pl-2 pr-0.5 text-xs")
    .attrs({ role: "group", "aria-label": "Selected rows" })
    .children(
      h.span.class("mr-1 font-medium text-fg tabular").children(`${rowsLabel(selected)} selected`),
      Button(h, { size: "sm", variant: "ghost" })
        .class("tooltip", !plan.restore && "text-danger hover:text-danger")
        .attrs({ "data-tooltip": tooltip, "data-tooltip-side": "bottom" })
        .disabled(!frame.editable || plan.count === 0)
        .on("click", DataGridMessage.ClickedDeleteSelectedRows())
        .children(
          Icon(h, plan.restore ? icons.discard : icons.delete, { size: 13 }),
          plan.restore ? "Restore" : partial ? `Delete ${formatCount(plan.count)}` : "Delete"
        ),
      IconButton(h, { icon: "close", label: "Clear selection", shortcut: "Esc", size: "sm" })
        .on("click", DataGridMessage.ClickedClearSelection())
    )
})

const copyLabels = { tsv: "As tab-separated values", csv: "As CSV", json: "As JSON", sql: "As SQL INSERT" } as const

/** The virtualized grid: header (and quick filters), rows, and the sticky pinned columns. */
const GridBody = DataGridDef.fragment((h, model: DataGridModel, frame: Frame) => {
  const columns = frame.columns
  const widths = columns.map((c) => widthOf(model, c))
  const pinnedCount = columns.filter((c) => model.pinned.includes(c.name)).length
  const pinnedWidth = widths.slice(0, pinnedCount).reduce((a, b) => a + b, 0)
  const bounds = model.selection === null ? null : boundsOf(model.selection, columns.length)
  const rowRanges: ReadonlyArray<RowRange> | null = model.selection?.rows === true ? selectedRanges(model.selection) : null
  const focus = model.selection?.focus ?? null
  const headerHeight = headerHeightOf(model)
  const rowNumber = (index: number) =>
    index < frame.inserts ? "+" : formatCount(model.windowStart + index - frame.inserts + 1)
  const deletedRow = (row: ReadonlyArray<string | null>) => {
    const key = keyOf(row, frame.details.columns, frame.details.primaryKey)
    return key !== null && keyId(key) in model.staged.deletes
  }
  return VirtualGrid(h, {
    props: {
      rows: {
        count: frame.rowCount,
        size: 26,
        overscan: 8,
        initialCount: 40,
        firstPosition: 2,
        ...(model.scroll === null ? {} : { scrollTo: rowScroll(model.scroll) })
      },
      columns: {
        count: columns.length + 1,
        size: 120,
        sizes: [gutterWidth, ...widths],
        overscan: 2,
        initialCount: 12,
        ...(model.scroll === null || model.scroll.col === null
          ? {}
          : { scrollTo: { target: { _tag: "Index", index: model.scroll.col + 1 }, align: "nearest", id: model.scroll.id } })
      }
    },
    onEmit: {
      ScrolledRows: ({ first, last }) => DataGridMessage.ScrolledRowsGrid({ first, last }),
      ScrolledColumns: () => undefined
    },
    view: (grid) => {
      const windowColumns = grid.columns
      // Pinned columns and the row numbers: a zero-width sticky box at the start of
      // each row, so the virtual column window keeps its layout underneath.
      const stickyBox = (key: string) => h.div.key(key).class("sticky left-0 z-[2] h-full w-0 shrink-0")
      const stickyInner = () =>
        h.div.class("flex h-full bg-bg shadow-[1px_0_0_var(--border-strong)]").attr("style", `width:${gutterWidth + pinnedWidth}px`)
      const slots = Array.from({ length: pinnedCount + 1 }, (_, i) => i)
      return grid.viewport(
        h.div.ref(GridViewport)
          .class("h-full w-full overflow-auto outline-none", model.resizing !== null && "cursor-col-resize select-none")
          .attrs({ "aria-label": `${h.props.tab.name} rows`, "data-grid-viewport": "" })
          .on("keydown", ({ ctrl, editable, key, meta, shift }) =>
            // Keys typed into the cell editor or a filter belong to that field.
            !editable && (gridKeys.has(key) || ((meta || ctrl) && ["a", "c", "v", "r", "s"].includes(key.toLowerCase())))
              ? DataGridMessage.PressedGridKey({ key: key.length === 1 ? key.toLowerCase() : key, shift, mod: meta || ctrl })
              : undefined, { preventDefault: true })
      ).children(
        // `isolate`: WebKit paints z-indexed boxes in a scroller over top-layer popups (the palette, dialogs) otherwise.
        grid.grid(h.div.class("relative isolate").attr("aria-label", `${h.props.tab.schema}.${h.props.tab.name}`)).children(
          // Header
          h.div.class("sticky top-0 z-[3] flex flex-col").attr("style", `height:${headerHeight}px`).attr("role", "rowgroup").children(
            h.div.class("flex h-[30px]").attr("role", "row").children(
              stickyBox("sticky-header").children(stickyInner().children(slots.map((i) =>
                i === 0
                  ? h.div.key("g").class("tooltip h-full cursor-default border-b border-r border-border bg-bg-subtle hover:bg-bg-hover")
                    .attrs({ style: `width:${gutterWidth}px`, "data-tooltip": "Select all rows  ⌘A", "data-tooltip-side": "right", "aria-label": "Select all rows" })
                    .on("pointerdown", ({ button }) => button === 0 ? DataGridMessage.PressedGutterHeader() : undefined)
                  : h.div.key(`p${i}`).class("h-full").attr("style", `width:${widths[i - 1]}px`).children(HeaderCell(h, columns[i - 1]!, model, frame))))),
              windowColumns.map((index) =>
                grid.cell({ element: h.div.key(String(index)).class("h-full"), index }).attr("role", "columnheader").children(
                  index === 0 || index <= pinnedCount ? null : HeaderCell(h, columns[index - 1]!, model, frame)
                )
              )
            ),
            model.showFilters &&
              h.div.class("flex h-[28px]").children(
                stickyBox("sticky-filter").children(stickyInner().children(slots.map((i) =>
                  i === 0
                    ? h.div.key("g").class("flex h-full items-center justify-center border-b border-r border-border bg-bg text-fg-subtle").attr("style", `width:${gutterWidth}px`)
                      .children(Icon(h, icons.filter, { size: 11 }))
                    : h.div.key(`p${i}`).class("h-full").attr("style", `width:${widths[i - 1]}px`).children(FilterCell(h, columns[i - 1]!, model))))),
                windowColumns.map((index) =>
                  grid.cell({ element: h.div.key(String(index)).class("h-full"), index }).attr("role", "cell").children(
                    index === 0 || index <= pinnedCount ? null : FilterCell(h, columns[index - 1]!, model)
                  )
                )
              )
          ),
          grid.body(h.div).children(
            grid.rows.map((rowIndex) => {
              const row = frame.row(rowIndex)
              const loaded = Array.isArray(row)
              const inserted = rowIndex < frame.inserts
              const deleted = loaded && !inserted && deletedRow(row)
              const rowSelected = rowRanges !== null && inRanges(rowRanges, rowIndex)
              const cell = (colIndex: number) => {
                const column = columns[colIndex]!
                if (!loaded) {
                  return h.div.class("flex h-full items-center border-b border-r border-border px-2").children(
                    row === "error" ? h.span.class("text-2xs text-danger").children("—") : h.span.class("h-2 w-2/3 animate-pulse rounded-full bg-bg-muted")
                  )
                }
                return DataCell(h, {
                  frame,
                  model,
                  row,
                  rowIndex,
                  col: colIndex,
                  column,
                  selected: rowRanges !== null ? rowSelected : bounds !== null && contains(bounds, rowIndex, colIndex),
                  focused: focus !== null && focus.row === rowIndex && focus.col === colIndex,
                  // A pinned cell sits in the sticky box itself, so only the row numbers are to its left.
                  covered: { left: gutterWidth + (colIndex < pinnedCount ? 0 : pinnedWidth), top: headerHeight }
                })
              }
              return grid.row({
                element: h.div.key(String(rowIndex)).class(
                  "group/row",
                  inserted && "bg-staged-new",
                  deleted && "bg-staged-delete line-through opacity-70",
                  !inserted && !deleted && "hover:bg-bg-hover"
                ),
                index: rowIndex
              }).children(
                stickyBox("sticky-row").children(stickyInner().children(slots.map((i) =>
                  i === 0
                    ? h.div.key("g").class(
                      "flex h-full cursor-default items-center justify-end border-b border-r border-border bg-bg-subtle px-2 font-mono text-2xs text-fg-subtle tabular",
                      rowSelected && "bg-selection-strong text-fg"
                    ).attrs({
                      style: `width:${gutterWidth}px`,
                      "aria-label": `Row ${rowNumber(rowIndex)}`,
                      "aria-selected": rowSelected ? "true" : "false",
                      title: "Click to select the row, ⇧-click for a range, ⌘-click to add or remove one, double-click to open it in a form"
                    })
                      .on("pointerdown", (pointer) =>
                        DataGridMessage.PressedRowNumber({ row: rowIndex, shift: pointer.shift, mod: isModClick(pointer), button: pointer.button }))
                      .on("dblclick", DataGridMessage.DoubleClickedRowNumber({ row: rowIndex }))
                      .children(rowNumber(rowIndex))
                    : h.div.key(`p${i}`).class("h-full bg-bg").attr("style", `width:${widths[i - 1]}px`).children(cell(i - 1))))),
                windowColumns.map((index) =>
                  grid.cell({ element: h.div.key(String(index)).class("h-full"), index }).children(
                    index === 0 || index <= pinnedCount ? null : cell(index - 1)
                  )
                )
              )
            })
          )
        )
      )
    }
  })
})

/**
 * Where to scroll for a row. The kit aligns rows to the viewport's edge and
 * doesn't know about the sticky header, so a row at or above the top of the
 * window is placed by offset, just below the header. Built only from the
 * request, never the live scroll position: a request that changes shape as
 * the user scrolls is a new one to the kit, which would jump back to it.
 */
const rowScroll = ({ first: firstVisible, header: headerHeight, id, row }: NonNullable<DataGridModel["scroll"]>) => {
  const under = Math.ceil(headerHeight / 26)
  if (row > firstVisible + under) {
    return { target: { _tag: "Index" as const, index: row }, align: "nearest" as const, id }
  }
  // Offsets count from the body (below the header) and can't be negative, so the
  // first rows go to the very top by aligning their end, which the browser clamps.
  return row * 26 >= headerHeight
    ? { target: { _tag: "Offset" as const, offset: row * 26 - headerHeight }, id }
    : { target: { _tag: "Index" as const, index: row }, align: "end" as const, id }
}

const gridKeys = new Set(["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "Enter", "F2", " ", "Escape", "Backspace", "Delete"])

function headerAction(model: DataGridModel, frame: Frame, column: string, action: string): DataGridModel {
  const names = orderedColumns(frame.details.columns, model.order).map((c) => c.name)
  switch (action) {
    case "sortAsc":
    case "sortDesc":
      return { ...resetView(model), sort: [{ column, direction: action === "sortAsc" ? "asc" as const : "desc" as const }] }
    case "clearSort":
      return { ...resetView(model), sort: model.sort.filter((s) => s.column !== column) }
    case "pin":
      return { ...model, pinned: model.pinned.includes(column) ? model.pinned.filter((c) => c !== column) : [...model.pinned, column], selection: null }
    case "hide":
      return { ...model, hidden: [...model.hidden, column], selection: null }
    case "moveLeft":
    case "moveRight": {
      const index = names.indexOf(column)
      const to = action === "moveLeft" ? index - 1 : index + 1
      if (index === -1 || to < 0 || to >= names.length) return model
      names.splice(index, 1)
      names.splice(to, 0, column)
      return { ...model, order: names, selection: null }
    }
    case "resetWidth": {
      const { [column]: _, ...widths } = model.widths
      return { ...model, widths }
    }
    case "showAll":
      return { ...model, hidden: [] }
    default:
      return model
  }
}

/**
 * Stages a delete of every selected row; when all of them are staged for
 * delete already, takes those deletes back instead. Selected new rows are
 * simply dropped, and the selection moves up to where the rows below them land.
 */
function stageDeletes(model: DataGridModel, frame: Frame): DataGridModel {
  const { restore } = deletePlan(model, frame)
  const deletes = { ...model.staged.deletes }
  const dropped = new Set<string>()
  for (const { index, row } of selectedRows(model, frame)) {
    if (index < frame.inserts) {
      const id = model.staged.inserts[index]?.id
      if (id !== undefined) dropped.add(id)
      continue
    }
    const key = keyOf(row, frame.details.columns, frame.details.primaryKey)
    if (key === null) continue
    const id = keyId(key)
    if (restore) delete deletes[id]
    else deletes[id] = key
  }
  const inserts = model.staged.inserts.filter((insert) => !dropped.has(insert.id))
  return {
    ...model,
    staged: { ...model.staged, deletes, inserts },
    // Row indices shift when new rows go away; the old selection would point at other rows.
    selection: dropped.size > 0 ? null : model.selection,
    editing: null
  }
}

/** The event that opens the row a foreign-key cell points to. */
function foreignKeyEvent(props: DataGridProps, model: DataGridModel, frame: Frame, rowIndex: number, column: ColumnInfo | undefined) {
  const row = frame.row(rowIndex)
  if (column === undefined || !Array.isArray(row)) return null
  const fk = foreignKeyOf(column.name, frame.details.foreignKeys)
  const values = frame.details.columns.map((c) => cellValue(frame, model, row, c))
  if (fk !== undefined) {
    const where = foreignKeyWhere(fk, values, frame.details.columns, dialectFor("postgres"), "outgoing")
    return where === null ? null : DataGridEvents.RequestedOpenObject({
      target: { connectionId: props.tab.connectionId, database: props.tab.database, schema: fk.refSchema, name: fk.refTable, kind: "table", signature: null },
      view: "data",
      where
    })
  }
  const single = column.foreignKey
  const value = cellValue(frame, model, row, column)
  if (single === null || value === null) return null
  return DataGridEvents.RequestedOpenObject({
    target: { connectionId: props.tab.connectionId, database: props.tab.database, schema: single.schema, name: single.table, kind: "table", signature: null },
    view: "data",
    where: dialectFor("postgres").lookupWhere([{ column: single.column, value }])
  })
}

export const DataGrid = DataGridNoDeps.pipe(
  Component.provide(Layer.mergeAll(
    ListConnections.layer,
    OpenSession.layer,
    GetObjectDetails.layer,
    CountRows.layer,
    FetchRows.layer,
    CopyRows.layer,
    ReadPaste.layer,
    ExportRows.layer,
    ApplyEdits.layer
  ))
)
