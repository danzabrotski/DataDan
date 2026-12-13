/**
 * The sidebar's schema explorer: connections → databases → schemas → object
 * kinds → objects. Children load lazily when a node expands; each level can
 * be refreshed; a filter narrows loaded objects; the whole tree works from
 * the keyboard (ARIA tree with an active descendant).
 */
import { AlertDialog, ContextMenu } from "effect/ui/kit"
import { Command, Component, UiSchema } from "effect/ui"
import { Html, HtmlCommand } from "effect/ui/html"
import { Effect, Layer, Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Icon } from "../../components/Icon.ts"
import { icons } from "../../components/icons.ts"
import { Button, ColorDot, dialogPortalClass, EmptyState, ErrorState, IconButton, inputClass, Kbd, popupClass, Spinner, topLayer } from "../../components/ui.ts"
import { DiagramTarget, ObjectTarget } from "#domain/Workspace"
import { isRelation } from "../../domain/Catalog.ts"
import type { ConnectionProfile } from "../../domain/Connection.ts"
import { dialectFor } from "../../drivers/dialects.ts"
import { ListDatabases, ListObjects, ListSchemas } from "../../queries/Catalog.ts"
import { ConnectionsTag, ListConnections, OpenSession } from "../../queries/Connections.ts"
import { Backend } from "../../services/Backend.ts"
import { Clipboard } from "../../services/Platform.ts"
import { NewConsoleRequest, OpenObjectRequest } from "../events.ts"
import { connectionNode, databaseNode, flatten, type NodeRef, nodeId, parentOf, parseNodeId, type TreeRow } from "./tree.ts"

export const ExplorerMessage = UiSchema.TaggedEnum({
  LoadedConnections: { ids: Schema.Array(Schema.String) },
  ClickedRow: { id: Schema.String },
  DoubleClickedRow: { id: Schema.String },
  PressedTreeKey: { key: Schema.String, shift: Schema.Boolean, mod: Schema.Boolean },
  FocusedTree: {},
  UpdatedFilter: { value: Schema.String },
  PressedFilterKey: { key: Schema.String },
  ClickedClearFilter: {},
  ClickedRefresh: {},
  ClickedRetry: { id: Schema.String },
  ClickedNewConnection: {},
  ToggledSystemSchemas: {},
  RightClickedRow: { id: Schema.String },
  RequestedOpenContextMenu: {},
  RequestedCloseContextMenu: {},
  PickedContextMenuItem: { value: Schema.String },
  RequestedCloseDeleteDialog: {},
  ClickedConfirmDelete: {},
  SucceededDeleteConnection: { connectionId: Schema.String },
  FailedDeleteConnection: { message: Schema.String },
  SucceededDuplicateConnection: { connectionId: Schema.String },
  FailedDuplicateConnection: { message: Schema.String }
})
export type ExplorerMessage = typeof ExplorerMessage.Type

export const ExplorerEvents = UiSchema.TaggedEnum({
  ToggledFavorite: { target: ObjectTarget },
  RequestedDiagram: DiagramTarget,
  RequestedOpenObject: OpenObjectRequest,
  RequestedNewConsole: NewConsoleRequest,
  RequestedNewConnection: {},
  RequestedEditConnection: { connectionId: Schema.String },
  ChangedExpanded: { expanded: Schema.Array(Schema.String) },
  Disconnected: { connectionId: Schema.String },
  DeletedConnection: { connectionId: Schema.String }
})
export type ExplorerEvents = typeof ExplorerEvents.Type

export const ExplorerModel = Schema.Struct({
  expanded: Schema.Array(Schema.String),
  activeId: Schema.NullOr(Schema.String),
  filter: Schema.String,
  showSystem: Schema.Boolean,
  revisions: Schema.Record(Schema.String, Schema.Number),
  contextId: Schema.NullOr(Schema.String),
  contextOpen: Schema.Boolean,
  deleting: Schema.NullOr(Schema.Struct({ connectionId: Schema.String, name: Schema.String })),
  error: Schema.NullOr(Schema.String),
  /** Connections seen so far; one that appears later (just added) expands itself. */
  knownConnections: Schema.NullOr(Schema.Array(Schema.String))
})
export type ExplorerModel = typeof ExplorerModel.Type

export const ExplorerProps = Schema.Struct({
  favorites: Schema.optionalKey(Schema.Array(Schema.String)),
  initialExpanded: Schema.Array(Schema.String),
  /** Only this project's connections are shown. */
  projectId: Schema.String,
  /** Its name, for the empty state. */
  projectName: Schema.String
})

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export class CloseSessions extends Command.Service<CloseSessions>()("explorer/CloseSessions", {
  args: { sessionIds: Schema.Array(Schema.String) },
  invalidates: () => [OpenSession]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ sessionIds }) => Effect.forEach(sessionIds, (id) => Effect.ignore(backend.closeSession(id)), { discard: true })
  }))
}

export class DeleteConnection extends Command.Service<DeleteConnection>()("explorer/DeleteConnection", {
  args: { connectionId: Schema.String },
  success: ExplorerMessage,
  invalidates: () => [ConnectionsTag, OpenSession]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ connectionId }) =>
      backend.deleteConnection(connectionId).pipe(Effect.match({
        onSuccess: () => ExplorerMessage.SucceededDeleteConnection({ connectionId }),
        onFailure: (error) => ExplorerMessage.FailedDeleteConnection({ message: error.message })
      }))
  }))
}

export class DuplicateConnection extends Command.Service<DuplicateConnection>()("explorer/DuplicateConnection", {
  args: { connectionId: Schema.String, name: Schema.String },
  success: ExplorerMessage,
  invalidates: () => [ConnectionsTag]
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ connectionId, name }) =>
      Effect.suspend(() => backend.duplicateConnection(connectionId, crypto.randomUUID(), name)).pipe(Effect.match({
        onSuccess: (profile) => ExplorerMessage.SucceededDuplicateConnection({ connectionId: profile.id }),
        onFailure: (error) => ExplorerMessage.FailedDuplicateConnection({ message: error.message })
      }))
  }))
}

export class CopyText extends Command.Service<CopyText>()("explorer/CopyText", { args: { text: Schema.String } }) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const clipboard = yield* Clipboard
    return ({ text }) => Effect.ignore(clipboard.writeText(text))
  }))
}

const ActiveRow = Html.ref("Explorer.activeRow", "div")
const TreeElement = Html.ref("Explorer.tree", "div")
const FilterInput = Html.ref("Explorer.filter", "input")

const scrollToActive = HtmlCommand.ScrollIntoView.make({ ref: ActiveRow, options: { block: "nearest" } }).pipe(Command.asNoop)
const focusTree = HtmlCommand.Focus.make({ ref: TreeElement }).pipe(Command.asNoop)

// ---------------------------------------------------------------------------
// Definition and helpers
// ---------------------------------------------------------------------------

const ExplorerDef = Html.component({
  name: "Explorer",
  props: ExplorerProps,
  model: ExplorerModel,
  message: ExplorerMessage,
  events: ExplorerEvents,
  queries: {
    connections: {
      query: ListConnections,
      args: () => ({}),
      onChange: (result) =>
        AsyncResult.isSuccess(result) ? ExplorerMessage.LoadedConnections({ ids: result.value.map((p) => p.id) }) : undefined
    },
    sessions: {
      queryMany: OpenSession,
      args: ({ model }) =>
        model.expanded.flatMap((id): ReadonlyArray<{ connectionId: string; database: string | null }> => {
          const ref = parseNodeId(id)
          if (ref?._tag === "Connection") return [{ connectionId: ref.connectionId, database: null }]
          if (ref?._tag === "Database") return [{ connectionId: ref.connectionId, database: ref.database }]
          return []
        })
    },
    databases: {
      queryMany: ListDatabases,
      args: ({ model, queries }) =>
        queries.sessions.flatMap((entry) =>
          entry.args.database === null && AsyncResult.isSuccess(entry.result)
            ? [{ sessionId: entry.result.value.sessionId, revision: model.revisions[connectionNode(entry.args.connectionId)] ?? 0 }]
            : []
        )
    },
    schemas: {
      queryMany: ListSchemas,
      args: ({ model, queries }) =>
        queries.sessions.flatMap((entry) =>
          entry.args.database !== null && AsyncResult.isSuccess(entry.result)
            ? [{
              sessionId: entry.result.value.sessionId,
              revision: model.revisions[databaseNode(entry.args.connectionId, entry.args.database)] ?? 0
            }]
            : []
        )
    },
    objects: {
      queryMany: ListObjects,
      args: ({ model, queries }) =>
        model.expanded.flatMap((id) => {
          const ref = parseNodeId(id)
          if (ref?._tag !== "Schema") return []
          const session = Option.flatMap(
            queries.sessions.get({ connectionId: ref.connectionId, database: ref.database }),
            (entry) => AsyncResult.isSuccess(entry.result) ? Option.some(entry.result.value) : Option.none()
          )
          return Option.isSome(session)
            ? [{ sessionId: session.value.sessionId, schema: ref.schema, revision: model.revisions[id] ?? 0 }]
            : []
        })
    }
  }
})

type Queries = Parameters<Parameters<typeof ExplorerDef.view>[0]>[0]["queries"]

const initial = AsyncResult.initial(true)

/** The visible rows, from the Model and the query results: the active project's connections only. */
const rowsOf = (model: ExplorerModel, queries: Queries, projectId: string): ReadonlyArray<TreeRow> => {
  const connections = AsyncResult.isSuccess(queries.connections)
    ? queries.connections.value.filter((p) => p.projectId === projectId)
    : []
  return flatten({
    connections,
    expanded: new Set(model.expanded),
    filter: model.filter,
    showSystem: model.showSystem,
    session: (connectionId, database) =>
      Option.match(queries.sessions.get({ connectionId, database }), { onNone: () => initial, onSome: (e) => e.result }),
    databases: (sessionId) =>
      Option.match(
        queries.databases.get({ sessionId, revision: revisionOf(model, queries, sessionId, "databases") }),
        { onNone: () => initial, onSome: (e) => e.result }
      ),
    schemas: (sessionId) =>
      Option.match(
        queries.schemas.get({ sessionId, revision: revisionOf(model, queries, sessionId, "schemas") }),
        { onNone: () => initial, onSome: (e) => e.result }
      ),
    objects: (sessionId, schema) => {
      const entry = queries.objects.find((e) => e.args.sessionId === sessionId && e.args.schema === schema)
      return entry === undefined ? initial : entry.result
    }
  })
}

/** The revision a session's databases or schemas query was asked with. */
const revisionOf = (model: ExplorerModel, queries: Queries, sessionId: string, kind: "databases" | "schemas"): number => {
  const entry = queries.sessions.find((e) => AsyncResult.isSuccess(e.result) && e.result.value.sessionId === sessionId &&
    (kind === "databases" ? e.args.database === null : e.args.database !== null)
  )
  if (entry === undefined) return 0
  const id = entry.args.database === null
    ? connectionNode(entry.args.connectionId)
    : databaseNode(entry.args.connectionId, entry.args.database)
  return model.revisions[id] ?? 0
}

const profileOf = (queries: Queries, connectionId: string): ConnectionProfile | undefined =>
  AsyncResult.isSuccess(queries.connections) ? queries.connections.value.find((p) => p.id === connectionId) : undefined

/** The node whose children a refresh of `id` reloads. */
const refreshTarget = (ref: NodeRef): string | null => {
  switch (ref._tag) {
    case "Connection":
    case "Database":
    case "Schema":
      return nodeId(ref)
    case "Group":
      return nodeId({ _tag: "Schema", connectionId: ref.connectionId, database: ref.database, schema: ref.schema })
    case "Object":
      return nodeId({
        _tag: "Schema",
        connectionId: ref.target.connectionId,
        database: ref.target.database,
        schema: ref.target.schema
      })
  }
}

const databaseOf = (ref: NodeRef, queries: Queries): { connectionId: string; database: string } | null => {
  switch (ref._tag) {
    case "Connection": {
      const profile = profileOf(queries, ref.connectionId)
      return profile === undefined ? null : { connectionId: ref.connectionId, database: profile.database }
    }
    case "Database":
    case "Schema":
    case "Group":
      return { connectionId: ref.connectionId, database: ref.database }
    case "Object":
      return { connectionId: ref.target.connectionId, database: ref.target.database }
  }
}

interface MenuEntry {
  readonly value: string
  readonly label: string
  readonly danger?: boolean
  readonly separatorBefore?: boolean
}

const menuFor = (ref: NodeRef | null): ReadonlyArray<MenuEntry> => {
  if (ref === null) return []
  switch (ref._tag) {
    case "Connection":
      return [
        { value: "newConsole", label: "New console" },
        { value: "refresh", label: "Refresh" },
        { value: "edit", label: "Edit connection…", separatorBefore: true },
        { value: "duplicate", label: "Duplicate" },
        { value: "copyName", label: "Copy name" },
        { value: "disconnect", label: "Disconnect", separatorBefore: true },
        { value: "delete", label: "Delete…", danger: true }
      ]
    case "Database":
    case "Schema":
      return [
        ...(ref._tag === "Schema" ? [{ value: "diagram", label: "Open diagram" }] : []),
        { value: "newConsole", label: "New console" },
        { value: "refresh", label: "Refresh" },
        { value: "copyName", label: "Copy name" }
      ]
    case "Group":
      return [{ value: "refresh", label: "Refresh" }]
    case "Object":
      return isRelation(ref.target.kind)
        ? [
          { value: "openData", label: "Open data" },
          { value: "openStructure", label: "View structure" },
          ...(ref.target.kind === "view" || ref.target.kind === "materializedView"
            ? [] : [{ value: "diagram", label: "Show related tables" }]),
          { value: "selectInConsole", label: "Query in new console" },
          { value: "copyName", label: "Copy name", separatorBefore: true },
          { value: "copyQualified", label: "Copy qualified name" }
        ]
        : [
          { value: "openStructure", label: "View structure" },
          { value: "copyName", label: "Copy name", separatorBefore: true },
          { value: "copyQualified", label: "Copy qualified name" }
        ]
  }
}

// ---------------------------------------------------------------------------
// Update slices
// ---------------------------------------------------------------------------

/** Expands or collapses a node; expanding a connection also expands its default database. */
const withExpanded = (model: ExplorerModel, expanded: ReadonlyArray<string>): ExplorerModel => ({ ...model, expanded })

const toggled = (model: ExplorerModel, queries: Queries, id: string): ExplorerModel => {
  const ref = parseNodeId(id)
  if (ref === null || ref._tag === "Object") return model
  if (model.expanded.includes(id)) return withExpanded(model, model.expanded.filter((e) => e !== id))
  const extra: Array<string> = []
  if (ref._tag === "Connection") {
    const profile = profileOf(queries, ref.connectionId)
    if (profile !== undefined) {
      const db = databaseNode(ref.connectionId, profile.database)
      if (!model.expanded.includes(db)) extra.push(db)
    }
  }
  return withExpanded(model, [...model.expanded, id, ...extra])
}

const openObject = (ref: NodeRef, view: "data" | "structure") =>
  ref._tag === "Object"
    ? ExplorerEvents.RequestedOpenObject({ target: ref.target, view, where: "" })
    : null

const TreeRowView = ExplorerDef.fragment((h, row: TreeRow, active: boolean, domId: string) => {
  const indent = `padding-left:${(row.level - 1) * 14 + 4}px`
  if (row.status !== null) {
    return h.div
      .key(row.id)
      .class("flex min-h-[26px] items-center gap-1.5 pr-2 text-xs text-fg-subtle")
      .attrs({ role: "none", style: `padding-left:${(row.level - 1) * 14 + 22}px` })
      .children(
        row.status === "loading" && Spinner(h, 11),
        row.status === "error" && row.error !== null
          ? ErrorRow(h, row)
          : h.span.class(row.status === "empty" ? "italic" : "").children(row.label)
      )
  }
  const element = active ? h.div.ref(ActiveRow) : h.div
  return element
    .key(row.id)
    .class(
      "group flex h-[26px] cursor-default items-center gap-1 rounded-md pr-1.5 text-sm",
      active ? "bg-selection text-fg" : "hover:bg-bg-hover"
    )
    .attrs({
      id: domId,
      role: "treeitem",
      "aria-level": String(row.level),
      "aria-posinset": String(row.posInSet),
      "aria-setsize": String(row.setSize),
      "aria-selected": active ? "true" : "false",
      style: indent,
      ...(row.expandable ? { "aria-expanded": row.expanded ? "true" : "false" } : {})
    })
    .on("click", ExplorerMessage.ClickedRow({ id: row.id }))
    .on("dblclick", ExplorerMessage.DoubleClickedRow({ id: row.id }))
    .on("pointerdown", ({ button }) => button === 2 ? ExplorerMessage.RightClickedRow({ id: row.id }) : undefined)
    .children(
      row.expandable
        ? h.span
          .class("flex size-4 shrink-0 items-center justify-center text-fg-subtle transition-transform duration-150",
            row.expanded && "rotate-90")
          .attr("aria-hidden", "true")
          .children(Icon(h, icons.chevronRight, { size: 12 }))
        : h.span.class("size-4 shrink-0"),
      row.icon !== null && Icon(h, icons[row.icon], {
        size: 15,
        class: row.ref?._tag === "Connection" ? "text-fg-muted" : row.ref?._tag === "Object" ? "text-accent/80" : "text-fg-subtle"
      }),
      row.color !== null && ColorDot(h, row.color, 7),
      h.span.class("min-w-0 flex-1 truncate", row.ref?._tag === "Connection" && "font-medium").children(row.label),
      row.readOnly && h.span.class("text-fg-subtle").attr("aria-label", "read-only").children(Icon(h, icons.readOnly, { size: 12 })),
      row.detail !== null && h.span.class("max-w-[45%] truncate font-mono text-2xs text-fg-subtle tabular").attr("title", row.detail).children(row.detail)
    )
})

const ErrorRow = ExplorerDef.fragment((h, row: TreeRow) =>
  h.div.class("flex min-w-0 flex-1 flex-col gap-1 py-1").children(
    h.span.class("flex items-center gap-1 text-danger").children(Icon(h, icons.warning, { size: 12 }), row.error?.message ?? "Couldn't load"),
    row.retryNodeId !== null &&
      h.button.class("self-start text-2xs font-medium text-accent hover:underline")
        .attr("type", "button")
        .on("click", ExplorerMessage.ClickedRetry({ id: row.retryNodeId }))
        .children("Retry")
  ))

const DeleteDialog = ExplorerDef.fragment((h, deleting: ExplorerModel["deleting"]) =>
  AlertDialog(h, {
    props: { open: deleting !== null },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => ExplorerMessage.RequestedCloseDeleteDialog(),
      Settled: () => undefined
    },
    view: (alertDialog) =>
      h.div.class("contents").children(alertDialog.portal(h.div.class(dialogPortalClass))?.children(
        alertDialog.backdrop(h.div.class("motion-fade fixed inset-0 bg-scrim")),
        alertDialog.viewport(h.div.class("fixed inset-0 grid place-items-center p-6")).children(
          alertDialog.popup(h.div.class("motion-dialog w-full max-w-sm rounded-xl border border-border bg-bg-elevated-solid p-5 shadow-pop")).children(
            alertDialog.title(h.h2.class("text-base font-semibold")).children(`Delete “${deleting?.name ?? ""}”?`),
            alertDialog.description(h.p.class("mt-2 text-sm text-fg-muted")).children(
              "The connection and its saved password are removed from this Mac. The database itself isn't touched."
            ),
            h.div.class("mt-5 flex justify-end gap-2").children(
              alertDialog.close(Button(h, {})).children("Cancel"),
              Button(h, { variant: "danger" }).on("click", ExplorerMessage.ClickedConfirmDelete()).children("Delete")
            )
          )
        )
      ))
  }))

export const ExplorerNoDeps = ExplorerDef.make({
  init: ({ props }) => ({
    expanded: props.initialExpanded,
    activeId: null,
    filter: "",
    showSystem: false,
    revisions: {},
    contextId: null,
    contextOpen: false,
    deleting: null,
    error: null,
    knownConnections: null
  }),
  update: {
    LoadedConnections: ($, { ids }) => {
      if ($.model.knownConnections === null) return $.evolve({ knownConnections: ids })
      const known = $.model.knownConnections
      const added = ids.filter((id) => !known.includes(id))
      if (added.length === 0) return $.evolve({ knownConnections: ids })
      const extra = added.flatMap((id) => {
        const profile = profileOf($.queries, id)
        return profile === undefined ? [connectionNode(id)] : [connectionNode(id), databaseNode(id, profile.database)]
      })
      const expanded = [...$.model.expanded, ...extra.filter((id) => !$.model.expanded.includes(id))]
      return $.evolve({ knownConnections: ids, expanded, activeId: connectionNode(added[0]!) })
        .emit(ExplorerEvents.ChangedExpanded({ expanded }))
    },
    ClickedRow: ($, { id }) => {
      const ref = parseNodeId(id)
      const next = ref !== null && ref._tag !== "Object" ? toggled($.model, $.queries, id) : $.model
      const step = $.set({ ...next, activeId: id })
      return next.expanded !== $.model.expanded ? step.emit(ExplorerEvents.ChangedExpanded({ expanded: next.expanded })) : step
    },
    DoubleClickedRow: ($, { id }) => {
      const ref = parseNodeId(id)
      if (ref?._tag !== "Object") return $.model
      const event = openObject(ref, isRelation(ref.target.kind) ? "data" : "structure")
      return event === null ? $.model : $.evolve({ activeId: id }).emit(event)
    },
    FocusedTree: ($) => {
      if ($.model.activeId !== null) return $.model
      const first = rowsOf($.model, $.queries, $.props.projectId).find((r) => r.ref !== null)
      return first === undefined ? $.model : $.evolve({ activeId: first.id })
    },
    PressedTreeKey: ($, { key, mod, shift }) => {
      const rows = rowsOf($.model, $.queries, $.props.projectId).filter((r) => r.ref !== null)
      const index = rows.findIndex((r) => r.id === $.model.activeId)
      const current = rows[index]
      const moveTo = (row: TreeRow | undefined) =>
        row === undefined ? $.model : $.evolve({ activeId: row.id }).run(scrollToActive)
      switch (key) {
        case "f":
          return current?.ref?._tag === "Object" ? $.emit(ExplorerEvents.ToggledFavorite({ target: current.ref.target })) : $.model
        case "ArrowDown":
          return moveTo(rows[Math.min(rows.length - 1, index + 1)])
        case "ArrowUp":
          return moveTo(rows[Math.max(0, index - 1)])
        case "Home":
          return moveTo(rows[0])
        case "End":
          return moveTo(rows[rows.length - 1])
        case "ArrowRight": {
          if (current === undefined) return moveTo(rows[0])
          if (current.expandable && !current.expanded) {
            const next = toggled($.model, $.queries, current.id)
            return $.set(next).emit(ExplorerEvents.ChangedExpanded({ expanded: next.expanded }))
          }
          return current.expanded ? moveTo(rows[index + 1]) : $.model
        }
        case "ArrowLeft": {
          if (current === undefined) return $.model
          if (current.expandable && current.expanded) {
            const next = toggled($.model, $.queries, current.id)
            return $.set(next).emit(ExplorerEvents.ChangedExpanded({ expanded: next.expanded }))
          }
          const parent = parentOf(rows, current.id)
          return parent === null ? $.model : moveTo(rows.find((r) => r.id === parent))
        }
        case "Enter": {
          if (current?.ref == null) return $.model
          if (current.ref._tag === "Object") {
            const view = shift || !isRelation(current.ref.target.kind) ? "structure" : "data"
            const event = openObject(current.ref, view)
            return event === null ? $.model : $.emit(event)
          }
          const next = toggled($.model, $.queries, current.id)
          return $.set(next).emit(ExplorerEvents.ChangedExpanded({ expanded: next.expanded }))
        }
        case "r":
          return mod && current?.ref != null ? refresh($.model, current.ref) : $.model
        case "Backspace":
        case "Delete": {
          if (current?.ref?._tag !== "Connection") return $.model
          const profile = profileOf($.queries, current.ref.connectionId)
          return profile === undefined ? $.model : $.evolve({ deleting: { connectionId: profile.id, name: profile.name } })
        }
        default:
          return $.model
      }
    },
    UpdatedFilter: ($, { value }) => $.evolve({ filter: value }),
    PressedFilterKey: ($, { key }) =>
      key === "Escape"
        ? $.evolve({ filter: "" })
        : key === "ArrowDown"
        ? $.run(focusTree)
        : $.model,
    ClickedClearFilter: ($) => $.evolve({ filter: "" }).run(HtmlCommand.Focus.make({ ref: FilterInput }).pipe(Command.asNoop)),
    ClickedRefresh: ($) => {
      const ref = $.model.activeId === null ? null : parseNodeId($.model.activeId)
      if (ref !== null) return refresh($.model, ref)
      // Nothing selected: refresh every expanded connection.
      const revisions = { ...$.model.revisions }
      for (const id of $.model.expanded) revisions[id] = (revisions[id] ?? 0) + 1
      return $.evolve({ revisions })
    },
    ClickedRetry: ($, { id }) => $.evolve({ revisions: { ...$.model.revisions, [id]: ($.model.revisions[id] ?? 0) + 1 } }),
    ClickedNewConnection: ($) => $.emit(ExplorerEvents.RequestedNewConnection()),
    ToggledSystemSchemas: ($) => $.evolve({ showSystem: !$.model.showSystem }),
    RightClickedRow: ($, { id }) => $.evolve({ contextId: id, activeId: id }),
    RequestedOpenContextMenu: ($) => $.model.contextId === null ? $.model : $.evolve({ contextOpen: true }),
    RequestedCloseContextMenu: ($) => $.evolve({ contextOpen: false }),
    PickedContextMenuItem: ($, { value }) => {
      const closed = { ...$.model, contextOpen: false }
      const ref = $.model.contextId === null ? null : parseNodeId($.model.contextId)
      if (ref === null) return closed
      switch (value) {
        case "favorite":
          return ref._tag === "Object" ? $.set(closed).emit(ExplorerEvents.ToggledFavorite({ target: ref.target })) : closed
        case "diagram": {
          if (ref._tag !== "Schema" && ref._tag !== "Object") return closed
          const { connectionId, database, schema } = ref._tag === "Schema" ? ref : ref.target
          return $.set(closed).emit(ExplorerEvents.RequestedDiagram({
            connectionId, database, schema, focus: ref._tag === "Object" ? ref.target.name : null
          }))
        }
        case "openData":
        case "openStructure": {
          const event = openObject(ref, value === "openData" ? "data" : "structure")
          return event === null ? closed : $.set(closed).emit(event)
        }
        case "newConsole":
        case "selectInConsole": {
          const db = databaseOf(ref, $.queries)
          if (db === null) return closed
          const profile = profileOf($.queries, db.connectionId)
          const sql = value === "selectInConsole" && ref._tag === "Object" && profile !== undefined
            ? `SELECT *\nFROM ${dialectFor(profile.engine).qualify(ref.target)}\nLIMIT 100;`
            : ""
          return $.set(closed).emit(ExplorerEvents.RequestedNewConsole({ ...db, sql }))
        }
        case "refresh":
          return refresh(closed, ref)
        case "edit":
          return ref._tag === "Connection"
            ? $.set(closed).emit(ExplorerEvents.RequestedEditConnection({ connectionId: ref.connectionId }))
            : closed
        case "duplicate": {
          if (ref._tag !== "Connection") return closed
          const profile = profileOf($.queries, ref.connectionId)
          return profile === undefined
            ? closed
            : $.set(closed).run(DuplicateConnection.make({ connectionId: profile.id, name: `${profile.name} copy` }))
        }
        case "copyName":
        case "copyQualified": {
          const text = textOf(ref, $.queries, value === "copyQualified")
          return text === null ? closed : $.set(closed).run(CopyText.make({ text }))
        }
        case "disconnect": {
          if (ref._tag !== "Connection") return closed
          const sessionIds = Array.from(new Set($.queries.sessions.flatMap((e) =>
            e.args.connectionId === ref.connectionId && AsyncResult.isSuccess(e.result) ? [e.result.value.sessionId] : []
          )))
          const expanded = closed.expanded.filter((id) => {
            const node = parseNodeId(id)
            return node === null || !("connectionId" in node) || node.connectionId !== ref.connectionId
          })
          return $.set({ ...closed, expanded })
            .run(CloseSessions.make({ sessionIds }))
            .emit(ExplorerEvents.ChangedExpanded({ expanded }), ExplorerEvents.Disconnected({ connectionId: ref.connectionId }))
        }
        case "delete": {
          if (ref._tag !== "Connection") return closed
          const profile = profileOf($.queries, ref.connectionId)
          return profile === undefined ? closed : $.set({ ...closed, deleting: { connectionId: profile.id, name: profile.name } })
        }
        default:
          return closed
      }
    },
    RequestedCloseDeleteDialog: ($) => $.evolve({ deleting: null }),
    ClickedConfirmDelete: ($) =>
      $.model.deleting === null
        ? $.model
        : $.evolve({ deleting: null }).run(DeleteConnection.make({ connectionId: $.model.deleting.connectionId })),
    SucceededDeleteConnection: ($, { connectionId }) => {
      const expanded = $.model.expanded.filter((id) => !id.includes(JSON.stringify(connectionId)))
      return $.evolve({ expanded, error: null })
        .emit(ExplorerEvents.ChangedExpanded({ expanded }), ExplorerEvents.DeletedConnection({ connectionId }))
    },
    FailedDeleteConnection: ($, { message }) => $.evolve({ error: `Couldn't delete the connection: ${message}` }),
    SucceededDuplicateConnection: ($, { connectionId }) => $.evolve({ activeId: connectionNode(connectionId), error: null }),
    FailedDuplicateConnection: ($, { message }) => $.evolve({ error: `Couldn't duplicate the connection: ${message}` })
  },
  view: (h, model) => {
    const rows = rowsOf(model, h.queries, h.props.projectId)
    const contextRef = model.contextId === null ? null : parseNodeId(model.contextId)
    const menu: MenuEntry[] = [...menuFor(contextRef)]
    if (contextRef?._tag === "Object") menu.push({
      value: "favorite", separatorBefore: true,
      label: h.props.favorites?.includes(nodeId(contextRef)) ? "Remove from Favorites (F)" : "Add to Favorites (F)"
    })
    const treeId = h.id("tree")
    const rowDomId = (id: string) => h.id("row", id)
    const activeVisible = rows.some((r) => r.id === model.activeId)
    return h.div.class("flex h-full min-h-0 flex-col").children(
      // Header: title, actions
      h.div.class("flex h-9 shrink-0 items-center gap-1 pl-3 pr-1.5").children(
        h.h2.class("flex-1 text-2xs font-semibold uppercase tracking-wide text-fg-subtle").children("Explorer"),
        IconButton(h, { icon: "refresh", label: "Refresh", shortcut: "⌘R", size: "sm" }).on("click", ExplorerMessage.ClickedRefresh()),
        IconButton(h, { icon: model.showSystem ? "hide" : "show", label: model.showSystem ? "Hide system schemas" : "Show system schemas", size: "sm" })
          .on("click", ExplorerMessage.ToggledSystemSchemas()),
        IconButton(h, { icon: "add", label: "New connection", shortcut: "⌘N", size: "sm" }).on("click", ExplorerMessage.ClickedNewConnection())
      ),
      // Filter
      h.div.class("relative shrink-0 px-2 pb-2").children(
        h.span.class("pointer-events-none absolute left-4 top-1.5 text-fg-subtle").children(Icon(h, icons.search, { size: 14 })),
        h.input.ref(FilterInput).class(inputClass, "h-7 pl-7 pr-7 bg-bg-subtle").attrs({
          type: "search",
          placeholder: "Filter objects",
          "aria-label": "Filter objects",
          spellcheck: "false",
          autocomplete: "off"
        }).value(model.filter)
          .on("input", ({ value }) => ExplorerMessage.UpdatedFilter({ value }))
          .on("keydown", ({ key }) => key === "Escape" || key === "ArrowDown" ? ExplorerMessage.PressedFilterKey({ key }) : undefined, { preventDefault: true }),
        model.filter !== "" &&
          h.button.class("absolute right-3.5 top-1.5 rounded-sm text-fg-subtle hover:text-fg")
            .attrs({ type: "button", "aria-label": "Clear filter" })
            .on("click", ExplorerMessage.ClickedClearFilter())
            .children(Icon(h, icons.close, { size: 14 }))
      ),
      model.error !== null &&
        h.p.attr("role", "alert").class("mx-2 mb-2 rounded-md bg-danger-soft px-2 py-1.5 text-xs text-danger").children(model.error),
      // Tree
      AsyncResult.match(h.queries.connections, {
        onInitial: () => h.div.class("p-3").children(Spinner(h)),
        onFailure: ({ cause }) =>
          ErrorState(h, {
            error: Option.getOrElse(AsyncResult.error(h.queries.connections), () => ({
              kind: "internal" as const,
              message: String(cause),
              detail: null,
              hint: null
            })),
            compact: true
          }),
        onSuccess: ({ value: connections }) =>
          !connections.some((p) => p.projectId === h.props.projectId)
            ? EmptyState(h, {
              icon: "connection",
              title: `No connections in ${h.props.projectName}`,
              detail: "Add a PostgreSQL connection to start browsing.",
              actions: [Button(h, { variant: "primary" }).on("click", ExplorerMessage.ClickedNewConnection()).children("New connection")]
            })
            : ContextMenu(h, {
              props: { open: model.contextOpen, items: menu.map(({ label, value }) => ({ value, label })), topLayer },
              onEmit: {
                RequestedOpen: () => ExplorerMessage.RequestedOpenContextMenu(),
                RequestedClose: () => ExplorerMessage.RequestedCloseContextMenu(),
                Picked: ({ value }) => ExplorerMessage.PickedContextMenuItem({ value }),
                Highlighted: () => undefined,
                Settled: () => undefined
              },
              view: (contextMenu) =>
                h.div.class("min-h-0 flex-1").children(
                  contextMenu.trigger(
                    h.div.ref(TreeElement)
                      .class("h-full overflow-y-auto overflow-x-hidden px-1.5 pb-3 outline-none")
                      .attrs({
                        id: treeId,
                        role: "tree",
                        "aria-label": "Database objects",
                        tabindex: "0",
                        ...(activeVisible && model.activeId !== null ? { "aria-activedescendant": rowDomId(model.activeId) } : {})
                      })
                      .on("focus", ExplorerMessage.FocusedTree())
                      .on("keydown", ({ key, meta, ctrl, shift }) =>
                        ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End", "Enter", "Delete", "Backspace"].includes(key) ||
                          (key === "f" && !meta && !ctrl) || (key === "r" && (meta || ctrl))
                          ? ExplorerMessage.PressedTreeKey({ key, shift, mod: meta || ctrl })
                          : undefined, { preventDefault: true })
                  ).children(rows.map((row) => TreeRowView(h, row, row.id === model.activeId, rowDomId(row.id)))),
                  contextMenu.positioner(h.div.class("z-50 outline-none")).children(
                    contextMenu.popup(h.div.class(popupClass, "min-w-48")).children(
                      menu.flatMap((entry) => [
                        entry.separatorBefore === true && contextMenu.separator(h.div.class("mx-2 my-1 h-px bg-border")),
                        contextMenu.item({
                          element: h.div.class(
                            "flex h-7 cursor-default select-none items-center rounded-sm px-2 text-sm outline-none",
                            "data-highlighted:bg-accent data-highlighted:text-accent-fg",
                            entry.danger === true && "text-danger"
                          ),
                          value: entry.value
                        }).children(entry.label)
                      ])
                    )
                  )
                )
            })
      }),
      // Footer hint
      h.div.class("flex shrink-0 items-center gap-1.5 border-t border-border px-3 py-1.5 text-2xs text-fg-subtle").children(
        Kbd(h, "⌘K"),
        "Search everything"
      ),
      DeleteDialog(h, model.deleting)
    )
  }
})

const textOf = (ref: NodeRef, queries: Queries, qualified: boolean): string | null => {
  switch (ref._tag) {
    case "Connection":
      return profileOf(queries, ref.connectionId)?.name ?? null
    case "Database":
      return ref.database
    case "Schema":
      return ref.schema
    case "Group":
      return null
    case "Object": {
      const profile = profileOf(queries, ref.target.connectionId)
      if (!qualified || profile === undefined) return ref.target.name
      return dialectFor(profile.engine).qualify(ref.target)
    }
  }
}

const refresh = (model: ExplorerModel, ref: NodeRef) => {
  const target = refreshTarget(ref)
  return target === null ? model : { ...model, revisions: { ...model.revisions, [target]: (model.revisions[target] ?? 0) + 1 } }
}

export const Explorer = ExplorerNoDeps.pipe(
  Component.provide(Layer.mergeAll(
    ListConnections.layer,
    OpenSession.layer,
    ListDatabases.layer,
    ListSchemas.layer,
    ListObjects.layer,
    CloseSessions.layer,
    DeleteConnection.layer,
    DuplicateConnection.layer,
    CopyText.layer
  ))
)
