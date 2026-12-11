/**
 * A console result in a read-only virtualized grid: type-aware cells,
 * column resizing, cell/row selection with the keyboard and mouse, copy as
 * TSV/CSV/JSON/INSERT and export to CSV/JSON.
 */
import { ContextMenu, ToastProvider, VirtualGrid } from "effect/ui/kit"
import { Command, Component, UiSchema } from "effect/ui"
import { Html, HtmlCommand } from "effect/ui/html"
import { Effect, Layer, Schema } from "effect"
import { popupClass, topLayer } from "../../components/ui.ts"
import { ResultColumn, Row } from "../../domain/Result.ts"
import { dialectFor } from "../../drivers/dialects.ts"
import { Backend } from "../../services/Backend.ts"
import { Clipboard, FileDialogs } from "../../services/Platform.ts"
import { boundsOf, clampPosition, contains, display, formatRows, maxColumnWidth, minColumnWidth } from "../grid/model.ts"

const Position = Schema.Struct({ row: Schema.Number, col: Schema.Number })

export const ResultTableMessage = UiSchema.TaggedEnum({
  ScrolledRowsGrid: { first: Schema.Number },
  PressedCell: { row: Schema.Number, col: Schema.Number, shift: Schema.Boolean, button: Schema.Number },
  PressedRowNumber: { row: Schema.Number, shift: Schema.Boolean },
  PressedKey: { key: Schema.String, shift: Schema.Boolean, mod: Schema.Boolean },
  PressedResizeHandle: { col: Schema.Number, x: Schema.Number },
  MovedResizeHandle: { x: Schema.Number },
  ReleasedResizeHandle: {},
  RequestedOpenContextMenu: {},
  RequestedCloseContextMenu: {},
  PickedContextMenuItem: { value: Schema.String },
  CompletedCopy: { rows: Schema.Number },
  FailedCopy: { message: Schema.String },
  CompletedExport: { path: Schema.String },
  FailedExport: { message: Schema.String },
  CancelledExport: {}
})

export const ResultTableProps = Schema.Struct({
  columns: Schema.Array(ResultColumn),
  rows: Schema.Array(Row),
  /** The name to use in INSERT statements and export file names. */
  name: Schema.String
})
type ResultTableProps = typeof ResultTableProps.Type

const ResultTableModel = Schema.Struct({
  selection: Schema.NullOr(Schema.Struct({ anchor: Position, focus: Position, rows: Schema.Boolean })),
  widths: Schema.Record(Schema.String, Schema.Number),
  resizing: Schema.NullOr(Schema.Struct({ col: Schema.Number, startX: Schema.Number, startWidth: Schema.Number })),
  contextOpen: Schema.Boolean,
  /**
   * The last keyboard move's scroll, with the first visible row when it was made: the request is
   * built from it alone, so clicks and later scrolling can't change it and make the grid redo it.
   */
  scroll: Schema.NullOr(Schema.Struct({ row: Schema.Number, col: Schema.Number, id: Schema.Number, first: Schema.Number })),
  firstVisible: Schema.Number
})
type ResultTableModel = typeof ResultTableModel.Type

export class CopyText extends Command.Service<CopyText>()("results/CopyText", {
  args: { text: Schema.String, rows: Schema.Number },
  success: ResultTableMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const clipboard = yield* Clipboard
    return ({ rows, text }) =>
      clipboard.writeText(text).pipe(Effect.match({
        onSuccess: () => ResultTableMessage.CompletedCopy({ rows }),
        onFailure: (error) => ResultTableMessage.FailedCopy({ message: error.message })
      }))
  }))
}

export class SaveText extends Command.Service<SaveText>()("results/SaveText", {
  args: { text: Schema.String, defaultPath: Schema.String, extension: Schema.String },
  success: ResultTableMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    const dialogs = yield* FileDialogs
    return ({ defaultPath, extension, text }) =>
      Effect.gen(function*() {
        const path = yield* dialogs.save({ defaultPath, filters: [{ name: extension.toUpperCase(), extensions: [extension] }] })
        if (path === null) return ResultTableMessage.CancelledExport()
        yield* backend.writeTextFile(path, text)
        return ResultTableMessage.CompletedExport({ path })
      }).pipe(Effect.catch((error) => Effect.succeed(ResultTableMessage.FailedExport({ message: error.message }))))
  }))
}

const Viewport = Html.ref("ResultTable.viewport", "div")
const focusViewport = HtmlCommand.Focus.make({ ref: Viewport, options: { preventScroll: true } }).pipe(Command.asNoop)

const widthOf = (model: ResultTableModel, column: ResultColumn, index: number) =>
  model.widths[String(index)] ??
    Math.max(
      column.category === "integer" || column.category === "numeric" || column.category === "float" ? 100 : 160,
      Math.min(260, column.name.length * 8 + 40)
    )

const gutter = 52

const toast = (title: string, description?: string, type = "success") => ({
  _tag: "RequestedAdd" as const,
  toast: { id: "results", title, type, timeout: 2500, ...(description === undefined ? {} : { description }) }
})

const copyCommand = (props: ResultTableProps, model: ResultTableModel, format: "tsv" | "csv" | "json" | "sql", header: boolean) => {
  if (model.selection === null) return null
  const bounds = boundsOf(model.selection, props.columns.length)
  const columns = props.columns.slice(bounds.left, bounds.right + 1).map((c) => ({ name: c.name, category: c.category }))
  const rows = props.rows.slice(bounds.top, bounds.bottom + 1).map((row) => row.slice(bounds.left, bounds.right + 1))
  const text = formatRows(format, columns, rows, { header, dialect: dialectFor("postgres"), table: { schema: "public", name: props.name } })
  return CopyText.make({ text, rows: rows.length })
}

const exportCommand = (props: ResultTableProps, format: "csv" | "json") =>
  SaveText.make({
    text: formatRows(format, props.columns.map((c) => ({ name: c.name, category: c.category })), props.rows, {
      header: true,
      dialect: dialectFor("postgres"),
      table: { schema: "public", name: props.name }
    }),
    defaultPath: `${props.name}.${format}`,
    extension: format
  })

const menuItems = [
  { value: "copy:tsv", label: "Copy" },
  { value: "copyHeader:tsv", label: "Copy with header" },
  { value: "copy:csv", label: "Copy as CSV" },
  { value: "copy:json", label: "Copy as JSON" },
  { value: "copy:sql", label: "Copy as SQL INSERT" },
  { value: "export:csv", label: "Export all to CSV…" },
  { value: "export:json", label: "Export all to JSON…" }
]

const keys = new Set(["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "Escape"])

export const ResultTableNoDeps = Html.component({
  name: "ResultTable",
  props: ResultTableProps,
  model: ResultTableModel,
  message: ResultTableMessage,
  restore: false
}).make({
  init: () => ({ selection: null, widths: {}, resizing: null, contextOpen: false, scroll: null, firstVisible: 0 }),
  update: {
    ScrolledRowsGrid: ($, { first }) => $.evolve({ firstVisible: first }),
    PressedCell: ($, { button, col, row, shift }) => {
      if (button === 2 && $.model.selection !== null && contains(boundsOf($.model.selection, $.props.columns.length), row, col)) {
        return $.model
      }
      const focus = { row, col }
      const selection = shift && $.model.selection !== null
        ? { ...$.model.selection, focus }
        : { anchor: focus, focus, rows: false }
      return $.evolve({ selection }).run(focusViewport)
    },
    PressedRowNumber: ($, { row, shift }) => {
      const focus = { row, col: 0 }
      const selection = shift && $.model.selection !== null
        ? { anchor: $.model.selection.anchor, focus, rows: true }
        : { anchor: focus, focus, rows: true }
      return $.evolve({ selection }).run(focusViewport)
    },
    PressedKey: ($, { key, mod, shift }) => {
      const rows = $.props.rows.length
      const cols = $.props.columns.length
      if (rows === 0 || cols === 0) return $.model
      if (mod && key === "c") {
        const command = copyCommand($.props, $.model, "tsv", shift)
        return command === null ? $.model : $.run(command)
      }
      if (mod && key === "a") {
        return $.evolve({ selection: { anchor: { row: 0, col: 0 }, focus: { row: rows - 1, col: cols - 1 }, rows: true } })
      }
      if (key === "Escape") return $.evolve({ selection: null })
      const focus = $.model.selection?.focus ?? { row: 0, col: 0 }
      const delta: Record<string, readonly [number, number]> = {
        ArrowDown: [mod ? rows : 1, 0],
        ArrowUp: [mod ? -rows : -1, 0],
        ArrowRight: [0, mod ? cols : 1],
        ArrowLeft: [0, mod ? -cols : -1],
        PageDown: [20, 0],
        PageUp: [-20, 0],
        Home: [0, -cols],
        End: [0, cols]
      }
      const [dr, dc] = delta[key] ?? [0, 0]
      const next = clampPosition({ row: focus.row + dr, col: focus.col + dc }, rows, cols)
      const selection = shift && $.model.selection !== null
        ? { ...$.model.selection, focus: next }
        : { anchor: next, focus: next, rows: false }
      const scroll = { row: next.row, col: next.col, id: ($.model.scroll?.id ?? 0) + 1, first: $.model.firstVisible }
      return $.evolve({ selection, scroll })
    },
    PressedResizeHandle: ($, { col, x }) => {
      const column = $.props.columns[col]
      return column === undefined ? $.model : $.evolve({ resizing: { col, startX: x, startWidth: widthOf($.model, column, col) } })
    },
    MovedResizeHandle: ($, { x }) => {
      const r = $.model.resizing
      if (r === null) return $.model
      const width = Math.round(Math.max(minColumnWidth, Math.min(maxColumnWidth, r.startWidth + x - r.startX)))
      return $.evolve({ widths: { ...$.model.widths, [String(r.col)]: width } })
    },
    ReleasedResizeHandle: ($) => $.evolve({ resizing: null }),
    RequestedOpenContextMenu: ($) => $.evolve({ contextOpen: true }),
    RequestedCloseContextMenu: ($) => $.evolve({ contextOpen: false }),
    PickedContextMenuItem: ($, { value }) => {
      const [action, format] = value.split(":")
      const closed = { ...$.model, contextOpen: false }
      if (action === "export") return $.set(closed).run(exportCommand($.props, format === "json" ? "json" : "csv"))
      const command = copyCommand(
        $.props,
        $.model,
        format === "csv" || format === "json" || format === "sql" ? format : "tsv",
        action === "copyHeader" || format === "csv"
      )
      return command === null ? $.set(closed) : $.set(closed).run(command)
    },
    CompletedCopy: ($, { rows }) => $.send(ToastProvider, toast(`Copied ${rows} row${rows === 1 ? "" : "s"}`)),
    FailedCopy: ($, { message }) => $.send(ToastProvider, toast("Couldn't copy", message, "error")),
    CompletedExport: ($, { path }) => $.send(ToastProvider, toast("Exported", path)),
    FailedExport: ($, { message }) => $.send(ToastProvider, toast("Export failed", message, "error")),
    CancelledExport: ($) => $.model
  },
  view: (h, model) => {
    const { columns, rows } = h.props
    const widths = columns.map((c, i) => widthOf(model, c, i))
    const bounds = model.selection === null ? null : boundsOf(model.selection, columns.length)
    const focus = model.selection?.focus ?? null
    const { scroll } = model
    return ContextMenu(h, {
      props: { open: model.contextOpen, items: menuItems, topLayer },
      onEmit: {
        RequestedOpen: () => ResultTableMessage.RequestedOpenContextMenu(),
        RequestedClose: () => ResultTableMessage.RequestedCloseContextMenu(),
        Picked: ({ value }) => ResultTableMessage.PickedContextMenuItem({ value }),
        Highlighted: () => undefined,
        Settled: () => undefined
      },
      view: (contextMenu) =>
        h.div.class("relative h-full min-h-0").children(
          contextMenu.trigger(h.div.class("absolute inset-0").attr("tabindex", "-1")).children(
            VirtualGrid(h, {
              props: {
                rows: {
                  count: rows.length,
                  size: 26,
                  overscan: 8,
                  initialCount: 30,
                  firstPosition: 2,
                  ...(scroll === null
                    ? {}
                    : {
                      // Rows near the top are placed below the sticky header, which the kit doesn't know about.
                      scrollTo: scroll.row > scroll.first + 1
                        ? { target: { _tag: "Index", index: scroll.row }, align: "nearest", id: scroll.id }
                        : scroll.row >= 2
                        ? { target: { _tag: "Offset", offset: scroll.row * 26 - 28 }, id: scroll.id }
                        : { target: { _tag: "Index", index: scroll.row }, align: "end", id: scroll.id }
                    })
                },
                columns: {
                  count: columns.length + 1,
                  size: 120,
                  sizes: [gutter, ...widths],
                  overscan: 2,
                  initialCount: 10,
                  ...(scroll === null ? {} : { scrollTo: { target: { _tag: "Index", index: scroll.col + 1 }, align: "nearest", id: scroll.id } })
                }
              },
              onEmit: { ScrolledRows: ({ first }) => ResultTableMessage.ScrolledRowsGrid({ first }), ScrolledColumns: () => undefined },
              view: (grid) =>
                grid.viewport(
                  h.div.ref(Viewport).class("h-full w-full overflow-auto outline-none", model.resizing !== null && "cursor-col-resize select-none")
                    .attr("aria-label", "Result rows")
                    .on("keydown", ({ ctrl, editable, key, meta, shift }) =>
                      !editable && (keys.has(key) || ((meta || ctrl) && (key === "c" || key === "a")))
                        ? ResultTableMessage.PressedKey({ key, shift, mod: meta || ctrl })
                        : undefined, { preventDefault: true })
                ).children(
                  // `isolate`: WebKit paints z-indexed boxes in a scroller over top-layer popups (the palette, dialogs) otherwise.
                  grid.grid(h.div.class("isolate")).children(
                    h.div.class("sticky top-0 z-[3] flex h-[28px]").attr("role", "row").children(
                      h.div.key("sticky").class("sticky left-0 z-[2] h-full w-0 shrink-0").children(
                        h.div.class("h-full border-b border-r border-border bg-bg-subtle").attr("style", `width:${gutter}px`)
                      ),
                      grid.columns.map((index) =>
                        grid.cell({ element: h.div.key(String(index)).class("h-full"), index }).attr("role", "columnheader").children(
                          index === 0 ? null : h.div.class("relative flex h-full items-center gap-1 border-b border-r border-border bg-bg-subtle px-2 text-xs").children(
                            h.span.class("max-w-full shrink-0 truncate font-semibold").children(columns[index - 1]!.name),
                            h.span.class("min-w-0 truncate font-mono text-2xs text-fg-subtle").children(columns[index - 1]!.typeName),
                            h.div.class("absolute inset-y-0 -right-[4px] z-10 w-[8px] cursor-col-resize hover:bg-accent/40")
                              .attrs({ role: "separator", "aria-label": `Resize ${columns[index - 1]!.name}` })
                              .on("pointerdown", ({ x }) => ResultTableMessage.PressedResizeHandle({ col: index - 1, x }), { preventDefault: true, capturePointer: true })
                              .on("pointermove", ({ x }) => model.resizing === null ? undefined : ResultTableMessage.MovedResizeHandle({ x }))
                              .on("pointerup", ResultTableMessage.ReleasedResizeHandle())
                          )
                        )
                      )
                    ),
                    grid.body(h.div).children(
                      grid.rows.map((rowIndex) => {
                        const row = rows[rowIndex]!
                        const rowSelected = bounds !== null && model.selection?.rows === true && rowIndex >= bounds.top && rowIndex <= bounds.bottom
                        return grid.row({ element: h.div.key(String(rowIndex)).class("hover:bg-bg-hover"), index: rowIndex }).children(
                          h.div.key("sticky").class("sticky left-0 z-[2] h-full w-0 shrink-0").children(
                            h.div.class(
                              "flex h-full items-center justify-end border-b border-r border-border bg-bg-subtle px-2 font-mono text-2xs text-fg-subtle tabular",
                              rowSelected && "bg-selection-strong text-fg"
                            ).attr("style", `width:${gutter}px`)
                              .on("pointerdown", ({ shift }) => ResultTableMessage.PressedRowNumber({ row: rowIndex, shift }))
                              .children(String(rowIndex + 1))
                          ),
                          grid.columns.map((index) => {
                            if (index === 0) return grid.cell({ element: h.div.key("0").class("h-full"), index })
                            const col = index - 1
                            const shown = display(row[col] ?? null, columns[col]!.category)
                            return grid.cell({ element: h.div.key(String(index)).class("h-full"), index }).children(
                              h.div.class(
                                "flex h-full items-center overflow-hidden whitespace-nowrap border-b border-r border-border px-2 font-mono text-xs",
                                shown.kind === "null" && "italic text-null",
                                shown.kind === "number" && "justify-end tabular",
                                shown.kind === "boolean" && "text-accent",
                                (shown.kind === "json" || shown.kind === "array") && "text-fg-muted",
                                bounds !== null && contains(bounds, rowIndex, col) && "bg-selection",
                                focus !== null && focus.row === rowIndex && focus.col === col && "outline-2 -outline-offset-2 outline-accent"
                              )
                                .attr("title", shown.truncated ? (row[col] ?? "").slice(0, 2000) : "")
                                .on("pointerdown", ({ button, shift }) => ResultTableMessage.PressedCell({ row: rowIndex, col, shift, button }))
                                .children(h.span.class("truncate").children(shown.text))
                            )
                          })
                        )
                      })
                    )
                  )
                )
            })
          ),
          contextMenu.positioner(h.div.class("z-50 outline-none")).children(
            contextMenu.popup(h.div.class(popupClass, "min-w-52")).children(
              menuItems.flatMap((item, i) => [
                i === 5 && contextMenu.separator(h.div.class("mx-2 my-1 h-px bg-border")),
                contextMenu.item({
                  element: h.div.class("flex h-7 cursor-default select-none items-center rounded-sm px-2 text-sm outline-none data-highlighted:bg-accent data-highlighted:text-accent-fg"),
                  value: item.value
                }).children(item.label)
              ])
            )
          )
        )
    })
  }
})

export const ResultTable = ResultTableNoDeps.pipe(Component.provide(Layer.mergeAll(CopyText.layer, SaveText.layer)))
