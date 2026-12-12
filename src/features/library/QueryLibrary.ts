import { Effect, Schema } from "effect"
import { Command, Component, UiSchema } from "effect/ui"
import { Html, HtmlFiles } from "effect/ui/html"
import { Dialog } from "effect/ui/kit"
import { Button, IconButton, dialogPortalClass, inputClass } from "#components/ui"
import { Icon } from "#components/Icon"
import { icons } from "#components/icons"
import { isRelation } from "#domain/Catalog"
import { ConsoleTab, ObjectTarget } from "#domain/Workspace"
import { OpenObjectRequest } from "../events.ts"
import { nodeId } from "../explorer/tree.ts"
import { ConnectionProfile } from "#domain/Connection"
import { Library, SavedQuery, putQuery } from "#domain/Library"
import { FileDialogs } from "#services/Platform"
import { Backend } from "#services/Backend"

export const LibraryRequest = Schema.Struct({
  mode: Schema.Literals(["save", "open"]),
  id: Schema.String, sql: Schema.String, tabId: Schema.String
})
const Mode = Schema.Literals(["closed", "save", "open", "folder", "deleteFolder", "delete", "edit"])
const Model = Schema.Struct({
  mode: Mode, query: SavedQuery, connectionId: Schema.String, database: Schema.String,
  error: Schema.String, collapsed: Schema.Array(Schema.String)
})
const Msg = UiSchema.TaggedEnum({
  Hide: {}, SelectConsole: { id: Schema.String }, Starred: { id: Schema.String },
  Removed: { target: ObjectTarget }, OpenObject: { target: ObjectTarget },
  Toggled: { key: Schema.String },
  Picked: { mode: Mode, query: SavedQuery },
  Changed: { field: Schema.Literals(["name", "folder"]), value: Schema.String },
  SelectedConnection: { id: Schema.String }, EnteredDatabase: { database: Schema.String },
  Submitted: {}, Closed: {}, Duplicate: {}, Export: {},
  Import: {}, Chosen: { files: Schema.Array(Schema.instanceOf(File)) },
  Imported: { name: Schema.String, sql: Schema.String }, FileError: { error: Schema.String }, Exported: {}
})
const Events = UiSchema.TaggedEnum({
  RequestedHide: {}, SelectedConsole: { id: Schema.String },
  ToggledFavorite: { target: ObjectTarget }, RequestedOpenObject: OpenObjectRequest,
  Changed: { library: Library, tabId: Schema.String, saved: Schema.NullOr(SavedQuery) },
  Opened: { query: SavedQuery, connectionId: Schema.String, database: Schema.String },
  Closed: {}
})

const ReadSql = Command.make("library/ReadSql", {
  args: { file: Schema.instanceOf(File) }, mode: "switch"
}, ({ file }) => HtmlFiles.readAsText(file).pipe(Effect.match({
  onSuccess: sql => Msg.Imported({ name: file.name.replace(/\.sql$/i, ""), sql }),
  onFailure: () => Msg.FileError({ error: "Could not read the SQL file." })
})))

class WriteSql extends Command.Service<WriteSql>()("library/WriteSql", {
  args: { query: SavedQuery }, success: Msg
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const dialogs = yield* FileDialogs
    const backend = yield* Backend
    return ({ query }) => Effect.gen(function*() {
      const path = yield* dialogs.save({
        defaultPath: query.name.replace(/[\\/]/g, "_") + ".sql",
        filters: [{ name: "SQL", extensions: ["sql"] }]
      })
      if (path !== null) yield* backend.writeTextFile(path, query.sql)
    }).pipe(Effect.match({
      onSuccess: () => Msg.Exported(),
      onFailure: e => Msg.FileError({ error: e.message })
    }))
  }))
}
const blank = { id: "", folder: "", name: "", sql: "" }
const Def = Html.component({
  name: "QueryLibrary",
  props: Schema.Struct({
    visible: Schema.Boolean, consoles: Schema.Array(ConsoleTab), activeTabId: Schema.NullOr(Schema.String),
    favorites: Schema.Array(ObjectTarget),
    project: Schema.String, library: Library, connections: Schema.Array(ConnectionProfile),
    request: Schema.NullOr(LibraryRequest), target: Schema.NullOr(Schema.Struct({ connectionId: Schema.String, database: Schema.String }))
  }),
  message: Msg, model: Model, events: Events
})

const QueryLibraryBase = Def.make({
  init: ({ props }) => {
    const request = props.request
    const saved = props.library.queries.find(q => q.id === request?.id)
    return {
      mode: request?.mode ?? "closed",
      query: request?.mode === "save" ? { ...(saved ?? blank), sql: request.sql } : saved ?? blank,
      connectionId: props.target?.connectionId ?? "", database: props.target?.database ?? "",
      collapsed: [], error: ""
    }
  },
  update: {
    Hide: $ => $.emit(Events.RequestedHide()),
    SelectConsole: ($, { id }) => $.emit(Events.SelectedConsole({ id })),
    Removed: ($, { target }) => $.emit(Events.ToggledFavorite({ target })),
    OpenObject: ($, { target }) => $.emit(Events.RequestedOpenObject({
      target, view: isRelation(target.kind) ? "data" : "structure", where: ""
    })),
    Starred: ($, { id }) => {
      const queries = $.props.library.queries.map(q => q.id === id ? { ...q, favorite: !q.favorite } : q)
      return $.emit(Events.Changed({ library: { ...$.props.library, queries }, saved: null, tabId: "" }))
    },
    Toggled: ($, { key }) => $.evolve({ collapsed: $.model.collapsed.includes(key)
      ? $.model.collapsed.filter(k => k !== key) : [...$.model.collapsed, key] }),
    Picked: ($, { mode, query }) => $.evolve({
      mode, query, error: "", connectionId: $.props.target?.connectionId ?? "", database: $.props.target?.database ?? ""
    }),
    Changed: ($, { field, value }) => $.evolve({ query: { ...$.model.query, [field]: value }, error: "" }),
    SelectedConnection: ($, { id }) => $.evolve({
      connectionId: id, database: $.props.connections.find(c => c.id === id)?.database ?? ""
    }),
    EnteredDatabase: ($, { database }) => $.evolve({ database }),
    Closed: $ => $.evolve({ mode: "closed", error: "" }).emit(Events.Closed()),
    Duplicate: $ => $.evolve({ mode: "save", query: { ...$.model.query, name: $.model.query.name + " copy", favorite: false, id: "" } }),
    Export: $ => $.evolve({ error: "" }).run(WriteSql.make({ query: $.model.query })),
    Exported: $ => $.model,
    Import: $ => $.run(HtmlFiles.pick(({ files }) => Msg.Chosen({ files }), { accept: [".sql"] })),
    Chosen: ($, { files }) => files[0] ? $.run(ReadSql.make({ file: files[0] })) : $.model,
    Imported: ($, { name, sql }) => $.evolve({ mode: "save", query: { ...blank, name, sql }, error: "" }),
    FileError: ($, { error }) => $.evolve({ error }),
    Submitted: $ => {
      const { mode, query, connectionId, database } = $.model
      const { library, request, project } = $.props
      const { folders, queries } = library
      const close = () => $.evolve({
        mode: "closed", error: "",
        collapsed: mode === "folder" || mode === "save" || mode === "edit"
          ? $.model.collapsed.filter(k => k !== "saved" && k !== "folder:" + query.folder)
          : $.model.collapsed
      })
      if (mode === "open") {
        if (!database.trim() || !$.props.connections.some(c => c.id === connectionId)) return $.model
        return close().emit(Events.Opened({ query, connectionId, database }))
      }
      const change = (next: Library) => close().emit(Events.Changed({ library: next, tabId: "", saved: null }))
      if (mode === "deleteFolder") return change({
        ...library, folders: folders.filter(f => f !== query.folder), queries: queries.filter(q => q.folder !== query.folder)
      })
      if (mode === "delete") return change({ ...library, queries: queries.filter(q => q.id !== query.id) })
      const name = query.name.trim()
      if (!name) return $.evolve({ error: "Enter a name." })
      if (mode === "folder") {
        if (folders.includes(name)) return $.evolve({ error: "That folder already exists." })
        return change({ ...library, folders: [...folders, name] })
      }
      if (queries.some(q => q.name === name && q.folder === query.folder && q.id !== query.id))
        return $.evolve({ error: "That name is already in use in this folder." })
      const next = putQuery(library, project, { ...query, name })
      return close().emit(Events.Changed({ ...next, tabId: request?.tabId ?? "" }))
    }
  },
  view: (h, model) => {
    const { library, connections } = h.props
    const { mode, query, error } = model
    const deleting = mode === "delete" || mode === "deleteFolder"
    const title = { closed: "", save: query.id ? "Update saved query" : "Save query", edit: "Edit saved query",
      open: "Open query", folder: "New folder", delete: "Delete query?", deleteFolder: "Delete folder?" }[mode]
    const consoles = new Map<string, ConsoleTab[]>()
    for (const tab of h.props.consoles) {
      const group = consoles.get(tab.connectionId)
      if (group) group.push(tab)
      else consoles.set(tab.connectionId, [tab])
    }
    const expanded = (key: string) => !model.collapsed.includes(key)
    const branch = (key: string, label: string, icon: keyof typeof icons, nested = false) =>
      h.button.class(
        "flex h-[var(--tree-row-h)] min-w-0 items-center gap-1.5 rounded-md text-left hover:bg-bg-hover",
        nested ? "flex-1 pl-5" : "w-full shrink-0 pl-1 font-medium"
      ).attrs({ "aria-expanded": expanded(key) ? "true" : "false", title: label })
        .on("click", Msg.Toggled({ key })).children(
          Icon(h, expanded(key) ? icons.chevronDown : icons.chevronRight, { size: 12, class: "text-fg-muted" }),
          Icon(h, icons[icon], { size: 14, class: icon === "database" ? "text-accent" : "text-fg-muted" }),
          h.span.class("truncate").children(label)
        )
    const byFolder = (folder: string) => library.queries.filter(q => q.folder === folder)
    const rows = (folder: string | null) => (folder === null ? library.queries.filter(q => q.favorite) : byFolder(folder)).map(q =>
      h.div.key(q.id).class("flex items-center gap-1 rounded-md hover:bg-bg-hover", folder ? "pl-9" : "pl-5").children(
        h.button.class("flex h-[var(--tree-row-h)] min-w-0 flex-1 items-center gap-1.5 text-left").attr("title", q.name)
          .on("click", Msg.Picked({ mode: "open", query: q })).children(
            Icon(h, icons.console, { size: 14 }), h.span.class("truncate").children(folder === null && q.folder ? q.folder + " / " + q.name : q.name)),
        IconButton(h, { icon: "star", size: "sm", nativeTooltip: true, active: !!q.favorite,
          label: (q.favorite ? "Unfavorite " : "Favorite ") + q.name }).on("click", Msg.Starred({ id: q.id })),
        IconButton(h, { icon: "more", size: "sm", nativeTooltip: true, label: "Manage " + q.name })
          .on("click", Msg.Picked({ mode: "edit", query: q }))
      ))
    const listClass = "min-h-0 overflow-x-hidden overflow-y-auto"
    return h.div.class("contents").children(
      h.props.visible && h.aside.class(
        "flex w-[clamp(220px,21vw,320px)] min-h-0 flex-col border-l border-border bg-bg-sidebar text-xs",
        "@max-[760px]:absolute @max-[760px]:bottom-0 @max-[760px]:top-[38px] @max-[760px]:right-0 @max-[760px]:z-20 @max-[760px]:shadow-pop"
      ).attr("aria-label", "Queries").children(
        h.div.class("flex h-9 shrink-0 items-center gap-1 pl-3 pr-1.5").children(
          h.h2.class("flex-1 text-2xs font-semibold uppercase tracking-wide text-fg-subtle").children("Queries"),
          IconButton(h, { icon: "newFolder", size: "sm", tooltipSide: "left", label: "New folder" })
            .on("click", Msg.Picked({ mode: "folder", query: blank })),
          IconButton(h, { icon: "upload", size: "sm", tooltipSide: "left", label: "Import SQL" }).on("click", Msg.Import()),
          IconButton(h, { icon: "collapse", size: "sm", tooltipSide: "left", label: "Collapse queries" }).on("click", Msg.Hide())
        ),
        mode === "closed" && error && h.p.class("px-3 text-danger").attr("role", "alert").children(error),
        h.div.class("flex min-h-0 flex-1 flex-col gap-0.5 px-1.5 pb-3").children(
          (h.props.favorites.length > 0 || library.queries.some(q => q.favorite)) && h.div.class("contents").children(
            branch("favorites", "Favorites", "star"),
            expanded("favorites") && h.div.class(listClass).children(h.props.favorites.map(target => {
              const profile = connections.find(c => c.id === target.connectionId)
              const label = target.schema + "." + target.name + (target.signature === null ? "" : "(" + target.signature + ")")
              const detail = [profile?.name, target.database, target.kind].join(" · ")
              return h.div.key(nodeId({ _tag: "Object", target })).class("flex items-center rounded-md pl-5 hover:bg-bg-hover").children(
                h.button.class("flex min-w-0 flex-1 flex-col py-1 text-left").attr("title", label + " · " + detail)
                  .on("click", Msg.OpenObject({ target })).children(
                    h.span.class("w-full truncate").children(label),
                    h.span.class("w-full truncate text-2xs text-fg-muted").children(detail)),
                IconButton(h, { icon: "star", active: true, nativeTooltip: true, label: "Unfavorite " + label, size: "sm" })
                  .on("click", Msg.Removed({ target })))
            }), rows(null))
          ),
          branch("saved", "Saved Queries", expanded("saved") ? "schemaOpen" : "schema"),
          expanded("saved") && h.div.class(listClass).children(
            library.folders.length === 0 && library.queries.length === 0 &&
              h.p.class("py-1 pl-6 pr-2 text-fg-muted").children("Save a query from a console or import a .sql file."),
            library.folders.map(folder => {
              const key = "folder:" + folder
              return h.div.key(key).children(
                h.div.class("flex items-center").children(
                  branch(key, folder, expanded(key) ? "schemaOpen" : "schema", true),
                  IconButton(h, { icon: "delete", size: "sm", nativeTooltip: true, label: "Delete folder " + folder })
                    .on("click", Msg.Picked({ mode: "deleteFolder", query: { ...blank, folder } }))),
                expanded(key) && h.div.children(rows(folder))
              )
            }), rows("")
          ),
          branch("consoles", "Database Consoles", "console"),
          expanded("consoles") && h.div.class(listClass).children(
            consoles.size === 0 && h.p.class("py-1 pl-6 text-fg-muted").children("No open consoles"),
            Array.from(consoles, ([id, tabs]) => {
              const key = "connection:" + id
              const profile = connections.find(c => c.id === id)
              return h.div.key(key).children(
                h.div.class("flex").children(branch(key, profile?.name || profile?.host || id, "database", true)),
                expanded(key) && tabs.map(tab => {
                  const active = tab.id === h.props.activeTabId
                  return h.button.key(tab.id).class(
                    "flex h-[var(--tree-row-h)] w-full items-center gap-1.5 rounded-md pl-9 pr-2 text-left",
                    active ? "bg-accent-soft text-accent" : "hover:bg-bg-hover"
                  ).attrs({ "aria-current": active ? "true" : undefined, "aria-label": "Switch to " + tab.title + " · " + tab.database,
                    title: tab.title + " · " + tab.database })
                    .on("click", Msg.SelectConsole({ id: tab.id })).children(
                      Icon(h, icons.console, { size: 14 }),
                      h.span.class("flex-1 truncate").children(tab.title),
                      h.span.class("max-w-[40%] truncate text-2xs text-fg-muted").children(tab.database)
                    )
                })
              )
            })
          )
        )
      ),
      Dialog(h, {
        props: { open: mode !== "closed" },
        onEmit: { RequestedClose: () => Msg.Closed(), RequestedOpen: () => undefined, Settled: () => undefined },
        view: d => h.div.class("contents").children(d.portal(h.div.class(dialogPortalClass))?.children(
          d.backdrop(h.div.class("fixed inset-0 bg-scrim")),
          d.viewport(h.div.class("fixed inset-0 grid place-items-center p-5")).children(
            d.popup(h.div.class("w-full max-w-[440px] rounded-xl border border-border bg-bg-elevated-solid p-5 shadow-pop")).children(
              h.form.class("flex flex-col gap-3 text-sm").on("submit", Msg.Submitted()).children(
                d.title(h.h2.class("text-base font-semibold")).children(title),
                mode === "deleteFolder" && h.p.children(`Remove “${query.folder}” and all ${byFolder(query.folder).length} saved queries inside it?`),
                mode === "delete" && h.p.children(`Remove “${query.name}” from this project?`),
                mode === "open" ? h.div.class("grid gap-2").children(
                  h.p.class("truncate font-medium").children(query.name),
                  connections.length === 0 && h.p.children("Add a connection to this project to open the query."),
                  h.select.class(inputClass).attr("aria-label", "Connection").on("change", ({ value }) => Msg.SelectedConnection({ id: value }))
                    .children(connections.map(c => h.option.key(c.id).attr("value", c.id).selected(c.id === model.connectionId).children([c.name || c.host, c.environment?.label].filter(Boolean).join(" · ")))),
                  h.input.class(inputClass).attrs({ "aria-label": "Database", placeholder: "Database" }).value(model.database)
                    .on("input", ({ value }) => Msg.EnteredDatabase({ database: value }))
                ) : !deleting && h.input.class(inputClass).attrs({ "aria-label": "Name", placeholder: "Name" }).value(query.name)
                  .on("input", ({ value }) => Msg.Changed({ field: "name", value })),
                (mode === "save" || mode === "edit") && h.select.class(inputClass).attr("aria-label", "Folder")
                  .on("change", ({ value }) => Msg.Changed({ field: "folder", value })).children(
                    ["", ...library.folders].map(f => h.option.key("folder:" + f).attr("value", f).selected(f === query.folder).children(f || "No folder"))),
                !deleting && mode !== "folder" && h.pre.class("max-h-40 overflow-auto rounded-md bg-bg-subtle p-3 text-xs").children(query.sql),
                mode === "edit" && h.div.class("flex gap-2").children(
                  Button(h, { size: "sm" }).on("click", Msg.Duplicate()).children("Duplicate"),
                  Button(h, { size: "sm" }).on("click", Msg.Export()).children("Export SQL…"),
                  Button(h, { size: "sm", variant: "ghost" }).on("click", Msg.Picked({ mode: "delete", query })).children("Delete…")),
                !!error && h.p.class("text-danger").attr("role", "alert").children(error),
                h.div.class("flex justify-end gap-2").children(
                  Button(h).on("click", Msg.Closed()).children("Cancel"),
                  Button(h, { variant: deleting ? "danger" : "primary" }).attr("type", "submit")
                    .disabled(mode === "open" && (!model.database.trim() || !model.connectionId))
                    .children(deleting ? "Delete" : mode === "open" ? "Open in console" : "Save"))
              )
            )
          )
        ))
      })
    )
  }
})
export const QueryLibrary = QueryLibraryBase.pipe(Component.provide(WriteSql.layer))
