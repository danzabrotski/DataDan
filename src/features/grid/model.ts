/**
 * The data grid's pure logic: which columns show in which order, which
 * pages a scroll position needs, selections, copy formats, how a value is
 * displayed, and staged edits turned into SQL. No Effect UI here, so all of
 * it is unit-tested directly.
 */
import type { ColumnInfo, ForeignKeyInfo, TypeCategory } from "../../domain/Catalog.ts"
import type { Cell, EditStatement, Row } from "../../domain/Result.ts"
import type { ColumnValue, Dialect, TableRef } from "../../drivers/Dialect.ts"

export const pageSize = 200
/** Rows one window of the grid holds: 1.2M × 26px stays under the browsers' ~33M px layout limit. */
export const windowSize = 1_200_000

// ---------------------------------------------------------------------------
// Columns
// ---------------------------------------------------------------------------

/** Visible columns: pinned first (in pin order), then the rest in the chosen order. */
export const displayColumns = (
  columns: ReadonlyArray<ColumnInfo>,
  order: ReadonlyArray<string>,
  hidden: ReadonlyArray<string>,
  pinned: ReadonlyArray<string>
): ReadonlyArray<ColumnInfo> => {
  const byName = new Map(columns.map((c) => [c.name, c]))
  const ordered = [
    ...order.flatMap((name) => byName.get(name) ?? []),
    ...columns.filter((c) => !order.includes(c.name))
  ]
  const visible = ordered.filter((c) => !hidden.includes(c.name))
  const pinnedColumns = pinned.flatMap((name) => visible.find((c) => c.name === name) ?? [])
  return [...pinnedColumns, ...visible.filter((c) => !pinned.includes(c.name))]
}

/** All columns in the chosen order, hidden ones included (for the columns panel). */
export const orderedColumns = (columns: ReadonlyArray<ColumnInfo>, order: ReadonlyArray<string>): ReadonlyArray<ColumnInfo> => {
  const byName = new Map(columns.map((c) => [c.name, c]))
  return [...order.flatMap((name) => byName.get(name) ?? []), ...columns.filter((c) => !order.includes(c.name))]
}

const widthByCategory: Partial<Record<TypeCategory, number>> = {
  boolean: 84,
  integer: 104,
  float: 120,
  numeric: 124,
  money: 116,
  uuid: 300,
  date: 112,
  time: 112,
  timestamp: 184,
  timestamptz: 212,
  interval: 132,
  json: 280,
  array: 200,
  bytea: 180,
  network: 140,
  enum: 120
}

export const defaultWidth = (column: ColumnInfo): number => {
  const byType = widthByCategory[column.typeCategory] ?? 200
  // Leave room for the header label.
  return Math.max(byType, Math.min(260, column.name.length * 8 + 52))
}

export const minColumnWidth = 48
export const maxColumnWidth = 1200

export const isNumeric = (category: TypeCategory): boolean =>
  category === "integer" || category === "float" || category === "numeric" || category === "money"

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

/** The pages covering rows first..last of the window, one page of overscan each way. */
export const pagesFor = (first: number, last: number, total: number): ReadonlyArray<number> => {
  if (total <= 0) return []
  const lastPage = Math.floor((total - 1) / pageSize)
  const from = Math.max(0, Math.floor(Math.max(0, first) / pageSize) - (first % pageSize < 40 ? 1 : 0))
  const to = Math.min(lastPage, Math.floor(Math.max(first, last) / pageSize) + (last % pageSize > pageSize - 40 ? 1 : 0))
  const pages: Array<number> = []
  for (let page = from; page <= to && pages.length < 8; page++) pages.push(page)
  return pages
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

export interface Position {
  readonly row: number
  readonly col: number
}

/** Rows top..bottom, both included. */
export interface RowRange {
  readonly top: number
  readonly bottom: number
}

export interface Selection {
  readonly anchor: Position
  readonly focus: Position
  /** Whole rows (from the row-number gutter). */
  readonly rows: boolean
  /** With `rows`: more rows picked with ⌘-click, besides anchor..focus. */
  readonly extra?: ReadonlyArray<RowRange>
}

export interface Bounds {
  readonly top: number
  readonly bottom: number
  readonly left: number
  readonly right: number
}

export const boundsOf = (selection: Selection, columnCount: number): Bounds => ({
  top: Math.min(selection.anchor.row, selection.focus.row),
  bottom: Math.max(selection.anchor.row, selection.focus.row),
  left: selection.rows ? 0 : Math.min(selection.anchor.col, selection.focus.col),
  right: selection.rows ? columnCount - 1 : Math.max(selection.anchor.col, selection.focus.col)
})

export const contains = (bounds: Bounds, row: number, col: number): boolean =>
  row >= bounds.top && row <= bounds.bottom && col >= bounds.left && col <= bounds.right

export const clampPosition = (position: Position, rowCount: number, columnCount: number): Position => ({
  row: Math.max(0, Math.min(rowCount - 1, position.row)),
  col: Math.max(0, Math.min(columnCount - 1, position.col))
})

/** Sorted, with overlapping and touching ranges merged. */
export const normalizeRanges = (ranges: ReadonlyArray<RowRange>): ReadonlyArray<RowRange> => {
  const sorted = [...ranges].sort((a, b) => a.top - b.top)
  const merged: Array<RowRange> = []
  for (const range of sorted) {
    const last = merged[merged.length - 1]
    if (last !== undefined && range.top <= last.bottom + 1) {
      merged[merged.length - 1] = { top: last.top, bottom: Math.max(last.bottom, range.bottom) }
    } else {
      merged.push(range)
    }
  }
  return merged
}

/** The rows a selection touches: anchor..focus, plus the ⌘-picked rows of a row selection. */
export const selectedRanges = (selection: Selection): ReadonlyArray<RowRange> =>
  normalizeRanges([
    ...(selection.rows ? selection.extra ?? [] : []),
    { top: Math.min(selection.anchor.row, selection.focus.row), bottom: Math.max(selection.anchor.row, selection.focus.row) }
  ])

export const inRanges = (ranges: ReadonlyArray<RowRange>, row: number): boolean =>
  ranges.some((range) => row >= range.top && row <= range.bottom)

export const rangesSize = (ranges: ReadonlyArray<RowRange>): number =>
  ranges.reduce((sum, range) => sum + range.bottom - range.top + 1, 0)

/** Whether a cell is in the selection. */
export const selectionContains = (selection: Selection, columnCount: number, row: number, col: number): boolean =>
  selection.rows ? inRanges(selectedRanges(selection), row) : contains(boundsOf(selection, columnCount), row, col)

/**
 * ⌘-click on a row number: adds the row to a row selection, or takes it out.
 * Taking out the last row leaves nothing selected. The cursor stays next to
 * the row that was taken out, so ⇧-click extends from there.
 */
export const toggleRow = (
  selection: Selection | null,
  row: number
): Selection & { readonly extra: ReadonlyArray<RowRange> } | null => {
  const point = { row, col: 0 }
  if (selection === null || !selection.rows) return { anchor: point, focus: point, rows: true, extra: [] }
  const all = selectedRanges(selection)
  if (!inRanges(all, row)) return { anchor: point, focus: point, rows: true, extra: all }
  const rest = all.flatMap((range): ReadonlyArray<RowRange> =>
    row < range.top || row > range.bottom
      ? [range]
      : [
        ...(range.top < row ? [{ top: range.top, bottom: row - 1 }] : []),
        ...(row < range.bottom ? [{ top: row + 1, bottom: range.bottom }] : [])
      ]
  )
  const below = rest.find((range) => range.top === row + 1)
  const above = rest.find((range) => range.bottom === row - 1)
  const active = below ?? above ?? rest[rest.length - 1]
  if (active === undefined) return null
  const [anchorRow, focusRow] = active === below ? [active.bottom, active.top] : [active.top, active.bottom]
  return {
    anchor: { row: anchorRow, col: 0 },
    focus: { row: focusRow, col: 0 },
    rows: true,
    extra: rest.filter((range) => range !== active)
  }
}

// ---------------------------------------------------------------------------
// Display
// ---------------------------------------------------------------------------

export type CellKind = "null" | "empty" | "text" | "number" | "boolean" | "json" | "bytea" | "array" | "time" | "uuid"

export interface Display {
  readonly kind: CellKind
  readonly text: string
  /** The value was shortened for the cell. */
  readonly truncated: boolean
}

const maxCellChars = 300

const kindOf = (category: TypeCategory): CellKind => {
  switch (category) {
    case "integer":
    case "float":
    case "numeric":
    case "money":
      return "number"
    case "boolean":
      return "boolean"
    case "json":
      return "json"
    case "bytea":
      return "bytea"
    case "array":
      return "array"
    case "date":
    case "time":
    case "timestamp":
    case "timestamptz":
    case "interval":
      return "time"
    case "uuid":
      return "uuid"
    default:
      return "text"
  }
}

/** How a text-format value shows in one grid cell. */
export const display = (value: Cell, category: TypeCategory): Display => {
  if (value === null) return { kind: "null", text: "NULL", truncated: false }
  if (value === "") return { kind: "empty", text: "", truncated: false }
  const kind = kindOf(category)
  if (kind === "boolean") return { kind, text: value === "t" ? "true" : value === "f" ? "false" : value, truncated: false }
  if (kind === "bytea" && value.startsWith("\\x")) {
    const bytes = (value.length - 2) / 2
    const preview = value.slice(0, 2 + 32)
    return { kind, text: `${preview}${bytes > 16 ? "…" : ""} (${bytes} B)`, truncated: bytes > 16 }
  }
  const singleLine = value.includes("\n") ? value.replace(/\s*\n\s*/g, " ⏎ ") : value
  return singleLine.length > maxCellChars
    ? { kind, text: `${singleLine.slice(0, maxCellChars)}…`, truncated: true }
    : { kind, text: singleLine, truncated: singleLine !== value }
}

/** A JSON value pretty-printed, or the text unchanged when it isn't JSON. */
export const prettyJson = (value: string): string => {
  try {
    return JSON.stringify(JSON.parse(value), null, 2)
  } catch {
    return value
  }
}

export type JsonTokenKind = "key" | "string" | "number" | "literal" | "punct" | "plain"

export interface JsonToken {
  readonly kind: JsonTokenKind
  readonly text: string
}

/** Above this many characters the viewer shows JSON unhighlighted, to keep typing responsive. */
export const maxHighlightChars = 200_000

const jsonTokenPattern =
  /("(?:[^"\\\n]|\\.)*"?)|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|(true|false|null)\b|([{}[\],:])|(\s+|[^"\s{}[\],:]+)/y

const keyColon = /\s*:/y

/**
 * Splits JSON text (possibly invalid, as while it's being edited) into
 * highlightable tokens. Concatenating the tokens' text gives back the input.
 * Object keys are told apart from string values by the `:` that follows them.
 */
export const jsonTokens = (text: string): ReadonlyArray<JsonToken> => {
  if (text.length > maxHighlightChars) return [{ kind: "plain", text }]
  const tokens: Array<JsonToken> = []
  const push = (kind: JsonTokenKind, part: string) => {
    const last = tokens[tokens.length - 1]
    if (last !== undefined && last.kind === kind && (kind === "plain" || kind === "punct")) {
      tokens[tokens.length - 1] = { kind, text: last.text + part }
    } else {
      tokens.push({ kind, text: part })
    }
  }
  let index = 0
  while (index < text.length) {
    jsonTokenPattern.lastIndex = index
    const match = jsonTokenPattern.exec(text)
    if (match === null) {
      push("plain", text.slice(index, index + 1))
      index += 1
      continue
    }
    const [whole, string, number, literal, punct] = match
    index += whole.length
    if (string !== undefined) {
      keyColon.lastIndex = index
      push(keyColon.test(text) ? "key" : "string", whole)
    } else if (number !== undefined) push("number", whole)
    else if (literal !== undefined) push("literal", whole)
    else if (punct !== undefined) push("punct", whole)
    else push("plain", whole)
  }
  return tokens
}

// ---------------------------------------------------------------------------
// Row form
// ---------------------------------------------------------------------------

export type FormInput = "boolean" | "multiline" | "line"

/** Values longer than this get a text area in the row form. */
const maxLineChars = 80

/**
 * Which control edits a column in the row form. Decided from the value as it
 * was when the form opened, not the draft, so typing never swaps the control
 * (and its focus) out from under the caret.
 */
export const formInputOf = (category: TypeCategory, value: Cell): FormInput =>
  category === "boolean"
    ? "boolean"
    : category === "json" || category === "xml" || category === "array" ||
        (value !== null && (value.length > maxLineChars || value.includes("\n")))
    ? "multiline"
    : "line"

/** How many lines a text area shows for a value: 3 to 12. */
export const formRows = (text: string): number => Math.min(12, Math.max(3, text.split("\n").length))

// ---------------------------------------------------------------------------
// Copy formats
// ---------------------------------------------------------------------------

export type CopyFormat = "tsv" | "csv" | "json" | "sql"

const tsvCell = (cell: Cell) => cell === null ? "" : cell.replace(/[\t\n\r]/g, " ")

const csvCell = (cell: Cell) =>
  cell === null ? "" : /[",\n\r]/.test(cell) || cell !== cell.trim() ? `"${cell.replaceAll("\"", "\"\"")}"` : cell

const jsonValue = (cell: Cell, category: TypeCategory): unknown => {
  if (cell === null) return null
  switch (category) {
    case "boolean":
      return cell === "t" || cell === "true"
    case "integer":
    case "float": {
      const n = Number(cell)
      return Number.isFinite(n) && Number.isSafeInteger(Math.trunc(n)) ? n : cell
    }
    case "json":
      try {
        return JSON.parse(cell)
      } catch {
        return cell
      }
    default:
      return cell
  }
}

export interface FormatColumn {
  readonly name: string
  readonly category: TypeCategory
}

/** Rows in a copy format. TSV and CSV include a header row when `header` is set. */
export const formatRows = (
  format: CopyFormat,
  columns: ReadonlyArray<FormatColumn>,
  rows: ReadonlyArray<ReadonlyArray<Cell>>,
  options: { readonly header: boolean; readonly dialect: Dialect; readonly table: TableRef }
): string => {
  switch (format) {
    case "tsv":
      return [
        ...(options.header ? [columns.map((c) => c.name).join("\t")] : []),
        ...rows.map((row) => row.map(tsvCell).join("\t"))
      ].join("\n")
    case "csv":
      return [
        ...(options.header ? [columns.map((c) => csvCell(c.name)).join(",")] : []),
        ...rows.map((row) => row.map(csvCell).join(","))
      ].join("\n")
    case "json":
      return JSON.stringify(
        rows.map((row) => Object.fromEntries(columns.map((c, i) => [c.name, jsonValue(row[i] ?? null, c.category)]))),
        null,
        2
      )
    case "sql":
      return options.dialect.insertRowsSql(options.table, columns, rows)
  }
}

// ---------------------------------------------------------------------------
// Paste
// ---------------------------------------------------------------------------

/**
 * Cells from tab-separated text, as the grid's copy or a spreadsheet writes it.
 * A field in double quotes may hold tabs and newlines (`""` is a quote), like a
 * spreadsheet's multi-line cell; one trailing newline doesn't add a row. The
 * text `NULL` is a NULL, so NULLs copied from other database tools paste as NULLs.
 */
export const parseTsv = (text: string): Array<Array<Cell>> => {
  const source = text.replace(/\r\n?/g, "\n").replace(/\n$/, "")
  const rows: Array<Array<Cell>> = []
  let row: Array<Cell> = []
  let i = 0
  const push = (field: string, quoted: boolean) => row.push(!quoted && field === "NULL" ? null : field)
  while (i <= source.length) {
    if (source[i] === "\"") {
      let field = ""
      let j = i + 1
      while (j < source.length && !(source[j] === "\"" && source[j + 1] !== "\"")) {
        field += source[j]
        j += source[j] === "\"" ? 2 : 1
      }
      // A quoted field ends at its closing quote, right before a tab, a newline or the end.
      const after = source[j + 1]
      if (j < source.length && (after === undefined || after === "\t" || after === "\n")) {
        push(field, true)
        i = j + 1
      } else {
        const end = source.slice(i).search(/[\t\n]/)
        const next = end === -1 ? source.length : i + end
        push(source.slice(i, next), false)
        i = next
      }
    } else {
      const end = source.slice(i).search(/[\t\n]/)
      const next = end === -1 ? source.length : i + end
      push(source.slice(i, next), false)
      i = next
    }
    if (source[i] === "\n" || i >= source.length) {
      rows.push(row)
      row = []
    }
    i++
  }
  return rows
}

// ---------------------------------------------------------------------------
// Staged edits
// ---------------------------------------------------------------------------

export interface StagedUpdate {
  readonly key: ReadonlyArray<ColumnValue>
  readonly set: Readonly<Record<string, Cell>>
}

export interface StagedInsert {
  readonly id: string
  readonly values: Readonly<Record<string, Cell>>
}

export interface Staged {
  readonly updates: Readonly<Record<string, StagedUpdate>>
  readonly inserts: ReadonlyArray<StagedInsert>
  readonly deletes: Readonly<Record<string, ReadonlyArray<ColumnValue>>>
}

export const emptyStaged: Staged = { updates: {}, inserts: [], deletes: {} }

export const stagedCount = (staged: Staged): number =>
  Object.keys(staged.updates).filter((key) => !(key in staged.deletes)).length +
  staged.inserts.length +
  Object.keys(staged.deletes).length

/** The primary-key values of a row, or null when the key isn't fully known. */
export const keyOf = (
  row: Row,
  columns: ReadonlyArray<{ readonly name: string }>,
  primaryKey: ReadonlyArray<string>
): ReadonlyArray<ColumnValue> | null => {
  if (primaryKey.length === 0) return null
  const key: Array<ColumnValue> = []
  for (const column of primaryKey) {
    const index = columns.findIndex((c) => c.name === column)
    const value = row[index]
    if (index === -1 || value === undefined || value === null) return null
    key.push({ column, value })
  }
  return key
}

export const keyId = (key: ReadonlyArray<ColumnValue>): string => JSON.stringify(key.map((k) => k.value))

/** The statements that apply the staged changes, in the order they run. */
export const stagedStatements = (staged: Staged, dialect: Dialect, table: TableRef): ReadonlyArray<EditStatement> => [
  ...Object.entries(staged.updates)
    .filter(([id, update]) => !(id in staged.deletes) && Object.keys(update.set).length > 0)
    .map(([, update]) => ({
      sql: dialect.updateSql(table, Object.entries(update.set).map(([column, value]) => ({ column, value })), update.key),
      expectedRows: 1
    })),
  ...Object.values(staged.deletes).map((key) => ({ sql: dialect.deleteSql(table, key), expectedRows: 1 })),
  ...staged.inserts.map((insert) => ({
    sql: dialect.insertSql(table, Object.entries(insert.values).map(([column, value]) => ({ column, value }))),
    expectedRows: 1
  }))
]

// ---------------------------------------------------------------------------
// Foreign keys
// ---------------------------------------------------------------------------

/** The outgoing foreign key a column belongs to (as its first column), if any. */
export const foreignKeyOf = (column: string, foreignKeys: ReadonlyArray<ForeignKeyInfo>): ForeignKeyInfo | undefined =>
  foreignKeys.find((fk) => fk.columns[0] === column)

/** The condition selecting the rows a foreign key points to, or null when a key column is NULL. */
export const foreignKeyWhere = (
  fk: ForeignKeyInfo,
  row: Row,
  columns: ReadonlyArray<{ readonly name: string }>,
  dialect: Dialect,
  direction: "outgoing" | "incoming"
): string | null => {
  const sources = direction === "outgoing" ? fk.columns : fk.refColumns
  const targets = direction === "outgoing" ? fk.refColumns : fk.columns
  const values: Array<ColumnValue> = []
  for (let i = 0; i < sources.length; i++) {
    const index = columns.findIndex((c) => c.name === sources[i])
    const value = row[index]
    if (index === -1 || value === undefined || value === null) return null
    values.push({ column: targets[i]!, value })
  }
  return dialect.lookupWhere(values)
}

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

/**
 * The labels an enum cell's editor lists: all of them while the draft is empty
 * or names one, else those containing it (case ignored), in the type's order.
 */
export const enumChoices = (labels: ReadonlyArray<string>, draft: string): ReadonlyArray<string> => {
  if (draft === "" || labels.includes(draft)) return labels
  const needle = draft.toLowerCase()
  return labels.filter((label) => label.toLowerCase().includes(needle))
}

/**
 * The highlighted choice: the one the user moved to (`moved`, an index into
 * `choices`), else the one the draft names, else the first match of a typed
 * draft. Null when nothing is highlighted, so Enter keeps the draft as typed.
 */
export const enumHighlight = (choices: ReadonlyArray<string>, draft: string, moved: number | null): number | null => {
  if (choices.length === 0) return null
  if (moved !== null) return Math.min(Math.max(moved, 0), choices.length - 1)
  const named = choices.indexOf(draft)
  return named !== -1 ? named : draft === "" ? null : 0
}

/** The highlight after an arrow key: `by` steps from the current one, wrapping around. */
export const moveEnumHighlight = (choices: ReadonlyArray<string>, current: number | null, by: 1 | -1): number | null => {
  if (choices.length === 0) return null
  if (current === null) return by === 1 ? 0 : choices.length - 1
  return (current + by + choices.length) % choices.length
}

// ---------------------------------------------------------------------------
// Booleans
// ---------------------------------------------------------------------------

/** The choices a boolean cell's editor lists, like an enum's: true and false, and NULL when the column takes it. */
export const booleanChoices = (nullable: boolean): ReadonlyArray<string> =>
  nullable ? ["true", "false", "NULL"] : ["true", "false"]

/** A boolean cell's value as its editor's draft: the label of its choice, or empty for a NULL the column doesn't take. */
export const booleanDraft = (value: string | null, nullable: boolean): string =>
  value === null ? (nullable ? "NULL" : "") : value === "t" ? "true" : value === "f" ? "false" : value

/** A boolean editor's draft as the value to stage: t, f or NULL for a choice (or an empty draft), else as typed. */
export const booleanValue = (draft: string): string | null => {
  const word = draft.trim().toLowerCase()
  return word === "true" ? "t" : word === "false" ? "f" : word === "null" || word === "" ? null : draft
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

/** The pickers a cell editor shows under it: a calendar, a time of day, both or neither. */
export const pickerOf = (category: TypeCategory): { readonly date: boolean; readonly time: boolean } | null => {
  switch (category) {
    case "date":
      return { date: true, time: false }
    case "timestamp":
    case "timestamptz":
      return { date: true, time: true }
    case "time":
      return { date: false, time: true }
    default:
      return null
  }
}

const leadingDate = /^(\s*)(\d{4})-(\d{2})-(\d{2})/

/** The calendar day a value starts with, as `YYYY-MM-DD`, or null when it starts with no valid date. */
export const dateOf = (text: string): string | null => {
  const match = leadingDate.exec(text)
  if (match === null) return null
  const [, , year, month, day] = match
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)))
  return date.getUTCMonth() === Number(month) - 1 && date.getUTCDate() === Number(day) ? `${year}-${month}-${day}` : null
}

/**
 * A value with its day changed to `date` (`YYYY-MM-DD`), keeping its time and
 * zone. A value with no date to change becomes that day at midnight.
 */
export const withDate = (text: string, category: TypeCategory, date: string): string => {
  if (dateOf(text) !== null) return text.replace(leadingDate, (_, space: string) => `${space}${date}`)
  return category === "timestamp" ? `${date} 00:00:00` : category === "timestamptz" ? `${date} 00:00:00+00` : date
}

export interface TimeOfDay {
  readonly hour: number
  readonly minute: number
  readonly second: number
}

/** Where a value's time is: after its date for a timestamp, at the start for a time. */
const timePattern = (category: TypeCategory) =>
  category === "time"
    ? /^(\s*)(\d{1,2}):(\d{2})(?::(\d{2}))?/
    : /^(\s*\d{4}-\d{2}-\d{2}[ T])(\d{1,2}):(\d{2})(?::(\d{2}))?/

/** The time of day a time or timestamp value holds, or null when it holds none. */
export const timeOf = (text: string, category: TypeCategory): TimeOfDay | null => {
  const match = timePattern(category).exec(text)
  if (match === null) return null
  const time = { hour: Number(match[2]), minute: Number(match[3]), second: Number(match[4] ?? 0) }
  return time.hour < 24 && time.minute < 60 && time.second < 60 ? time : null
}

const pad = (n: number) => String(n).padStart(2, "0")

export const formatTime = (time: TimeOfDay): string => `${pad(time.hour)}:${pad(time.minute)}:${pad(time.second)}`

/**
 * A value with its time of day changed, keeping its date, fraction of a
 * second and zone. A new second drops the old fraction. A timestamp with no
 * date takes `today` (`YYYY-MM-DD`).
 */
export const withTime = (text: string, category: TypeCategory, time: TimeOfDay, today: string): string => {
  const match = timePattern(category).exec(text)
  if (match !== null) {
    const rest = text.slice(match[0].length)
    const secondChanged = Number(match[4] ?? 0) !== time.second
    return `${match[1]}${formatTime(time)}${secondChanged ? rest.replace(/^\.\d+/, "") : rest}`
  }
  if (category === "time") return formatTime(time)
  return `${dateOf(text) ?? today} ${formatTime(time)}${category === "timestamptz" ? "+00" : ""}`
}
