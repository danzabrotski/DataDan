/**
 * ⌘K: jump to any object of a connected database, any open tab, a
 * connection, or an action. Objects come from the completion catalogs of
 * the sessions the workspace already uses; nothing loads while it's closed.
 */
import { Dialog } from "effect/ui/kit"
import { Command, Component, UiSchema } from "effect/ui"
import { Html, HtmlCommand } from "effect/ui/html"
import { Layer, Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Icon } from "../../components/Icon.ts"
import { type IconName, icons } from "../../components/icons.ts"
import { ColorDot, dialogPortalClass, Kbd, Spinner } from "../../components/ui.ts"
import { isRelation } from "../../domain/Catalog.ts"
import type { ColorTag } from "../../domain/Connection.ts"
import { ObjectTarget, ObjectView, tabTitle, Theme, WorkspaceTab } from "../../domain/Workspace.ts"
import { GetCompletion } from "../../queries/Catalog.ts"
import { ListConnections, OpenSession } from "../../queries/Connections.ts"
import { ListProjects } from "../../queries/Projects.ts"
import { objectIcon, parseNodeId } from "../explorer/tree.ts"

export const PaletteAction = Schema.Union([
  Schema.TaggedStruct("SavedQuery", { id: Schema.String }),
  Schema.TaggedStruct("OpenObject", { target: ObjectTarget, view: ObjectView }),
  Schema.TaggedStruct("SwitchTab", { tabId: Schema.String }),
  Schema.TaggedStruct("NewConsole", { connectionId: Schema.String, database: Schema.String }),
  Schema.TaggedStruct("NewConnection", {}),
  Schema.TaggedStruct("EditConnection", { connectionId: Schema.String }),
  Schema.TaggedStruct("SetTheme", { theme: Theme }),
  Schema.TaggedStruct("ToggleSidebar", {}),
  Schema.TaggedStruct("CloseTab", {}),
  Schema.TaggedStruct("SwitchProject", { projectId: Schema.String }),
  Schema.TaggedStruct("NewProject", {}),
  Schema.TaggedStruct("EditProject", {})
])
export type PaletteAction = typeof PaletteAction.Type

export const CommandPaletteMessage = UiSchema.TaggedEnum({
  UpdatedQuery: { value: Schema.String },
  PressedKey: { key: Schema.String, shift: Schema.Boolean },
  HoveredItem: { index: Schema.Number },
  ClickedItem: { index: Schema.Number, shift: Schema.Boolean },
  RequestedCloseDialog: {}
})

export const CommandPaletteEvents = UiSchema.TaggedEnum({
  RequestedClose: {},
  Picked: { action: PaletteAction }
})

export const CommandPaletteProps = Schema.Struct({
  open: Schema.Boolean,
  /** Connections are offered from this project only; the others can be switched to. */
  activeProjectId: Schema.String,
  queries: Schema.optionalKey(Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, folder: Schema.String }))),
  tabs: Schema.Array(WorkspaceTab),
  expanded: Schema.Array(Schema.String),
  activeTabId: Schema.NullOr(Schema.String)
})

const CommandPaletteModel = Schema.Struct({ query: Schema.String, highlighted: Schema.Number })

interface Item {
  readonly id: string
  readonly section: string
  readonly label: string
  readonly detail: string
  readonly icon: IconName
  readonly color: ColorTag | null
  readonly action: PaletteAction
  /** The structure view, for objects (Shift+Enter). */
  readonly alternate: PaletteAction | null
}

/** Sessions the workspace already uses: open tabs and expanded databases. */
const contexts = (props: typeof CommandPaletteProps.Type) => {
  const seen = new Map<string, { connectionId: string; database: string | null }>()
  for (const tab of props.tabs) seen.set(`${tab.connectionId}\u0000${tab.database}`, { connectionId: tab.connectionId, database: tab.database })
  for (const id of props.expanded) {
    const ref = parseNodeId(id)
    if (ref?._tag === "Database") seen.set(`${ref.connectionId}\u0000${ref.database}`, { connectionId: ref.connectionId, database: ref.database })
  }
  return Array.from(seen.values())
}

const ActiveItem = Html.ref("CommandPalette.active", "div")
const scrollToActive = HtmlCommand.ScrollIntoView.make({ ref: ActiveItem, options: { block: "nearest" } }).pipe(Command.asNoop)

const CommandPaletteDef = Html.component({
  name: "CommandPalette",
  props: CommandPaletteProps,
  model: CommandPaletteModel,
  message: CommandPaletteMessage,
  events: CommandPaletteEvents,
  queries: {
    connections: { query: ListConnections, args: () => ({}) },
    projects: { query: ListProjects, args: () => ({}) },
    sessions: { queryMany: OpenSession, args: ({ props }) => props.open ? contexts(props) : [] },
    catalogs: {
      queryMany: GetCompletion,
      args: ({ props, queries }) =>
        props.open
          ? queries.sessions.flatMap((e) => AsyncResult.isSuccess(e.result) ? [{ sessionId: e.result.value.sessionId, revision: 0 }] : [])
          : []
    }
  },
  restore: false
})

type Queries = Parameters<Parameters<typeof CommandPaletteDef.view>[0]>[0]["queries"]

/** Scores `text` against `query`: substring beats subsequence, earlier beats later; -1 for no match. */
export const score = (text: string, query: string): number => {
  if (query === "") return 0
  const haystack = text.toLowerCase()
  const needle = query.toLowerCase()
  const at = haystack.indexOf(needle)
  if (at !== -1) return 1000 - at * 2 - (haystack.length - needle.length) * 0.1 + (at === 0 ? 200 : 0)
  let position = 0
  let gaps = 0
  for (const char of needle) {
    const found = haystack.indexOf(char, position)
    if (found === -1) return -1
    gaps += found - position
    position = found + 1
  }
  return 500 - gaps * 5 - haystack.length * 0.1
}

const itemsOf = (props: typeof CommandPaletteProps.Type, queries: Queries, query: string): ReadonlyArray<Item> => {
  const connections = AsyncResult.isSuccess(queries.connections) ? queries.connections.value : []
  const nameOf = (id: string) => connections.find((p) => p.id === id)?.name ?? "connection"
  const colorOf = (id: string) => connections.find((p) => p.id === id)?.color ?? null
  const items: Array<Item> = []
  for (const q of props.queries ?? []) items.push({
    id: "saved:" + q.id, section: "Saved Queries", label: q.name, detail: q.folder || "Saved query",
    icon: "console", color: null, action: { _tag: "SavedQuery", id: q.id }, alternate: null
  })
  for (const tab of props.tabs) {
    if (tab.id === props.activeTabId) continue
    items.push({
      id: `tab:${tab.id}`,
      section: "Open tabs",
      label: tabTitle(tab),
      detail: tab._tag === "Console" ? `Console · ${tab.database}` : `${tab.schema} · ${tab._tag.toLowerCase()}`,
      icon: tab._tag === "Console" ? "console" : tab._tag === "Diagram" ? "foreignKey" : tab._tag === "Structure" ? "structure" : objectIcon(tab.kind),
      color: colorOf(tab.connectionId),
      action: { _tag: "SwitchTab", tabId: tab.id },
      alternate: null
    })
  }
  for (const entry of queries.sessions) {
    if (!AsyncResult.isSuccess(entry.result)) continue
    const session = entry.result.value
    const catalog = Option.flatMap(
      queries.catalogs.get({ sessionId: session.sessionId, revision: 0 }),
      (e) => AsyncResult.isSuccess(e.result) ? Option.some(e.result.value) : Option.none()
    )
    if (Option.isNone(catalog)) continue
    for (const schema of catalog.value.schemas) {
      for (const object of schema.objects) {
        const target = {
          connectionId: session.connectionId,
          database: session.database,
          schema: schema.name,
          name: object.name,
          kind: object.kind,
          signature: null
        }
        items.push({
          id: `obj:${session.sessionId}:${schema.name}.${object.name}`,
          section: "Objects",
          label: object.name,
          detail: `${schema.name} · ${session.database} · ${nameOf(session.connectionId)}`,
          icon: objectIcon(object.kind),
          color: colorOf(session.connectionId),
          action: { _tag: "OpenObject", target, view: isRelation(object.kind) ? "data" : "structure" },
          alternate: { _tag: "OpenObject", target, view: "structure" }
        })
      }
    }
  }
  for (const profile of connections.filter((p) => p.projectId === props.activeProjectId)) {
    items.push({
      id: `console:${profile.id}`,
      section: "Connections",
      label: `New console on ${profile.name}`,
      detail: `${profile.host}/${profile.database}`,
      icon: "newConsole",
      color: profile.color,
      action: { _tag: "NewConsole", connectionId: profile.id, database: profile.database },
      alternate: null
    })
    items.push({
      id: `edit:${profile.id}`,
      section: "Connections",
      label: `Edit ${profile.name}`,
      detail: "Connection settings",
      icon: "edit",
      color: profile.color,
      action: { _tag: "EditConnection", connectionId: profile.id },
      alternate: null
    })
  }
  const actions: ReadonlyArray<readonly [string, IconName, PaletteAction, string]> = [
    ["New connection…", "add", { _tag: "NewConnection" }, "⌘N"],
    ["New project…", "project", { _tag: "NewProject" }, ""],
    ["Edit project…", "edit", { _tag: "EditProject" }, ""],
    ["Toggle sidebar", "sidebar", { _tag: "ToggleSidebar" }, "⌘B"],
    ["Close tab", "close", { _tag: "CloseTab" }, "⌘W"],
    ["Theme: follow the system", "systemTheme", { _tag: "SetTheme", theme: "system" }, ""],
    ["Theme: light", "light", { _tag: "SetTheme", theme: "light" }, ""],
    ["Theme: dark", "dark", { _tag: "SetTheme", theme: "dark" }, ""]
  ]
  for (const [label, icon, action, keys] of actions) {
    items.push({ id: `action:${label}`, section: "Actions", label, detail: keys, icon, color: null, action, alternate: null })
  }
  const projects = AsyncResult.isSuccess(queries.projects) ? queries.projects.value : []
  for (const project of projects) {
    if (project.id === props.activeProjectId) continue
    const count = connections.filter((p) => p.projectId === project.id).length
    items.push({
      id: `project:${project.id}`,
      section: "Projects",
      label: `Switch to project: ${project.name}`,
      detail: `${count} ${count === 1 ? "connection" : "connections"}`,
      icon: "project",
      color: null,
      action: { _tag: "SwitchProject", projectId: project.id },
      alternate: null
    })
  }
  if (query.trim() === "") {
    // Without a query: tabs, then connections and actions; objects only by search.
    return items.filter((item) => item.section !== "Objects").slice(0, 60)
  }
  return items
    .map((item) => ({ item, score: Math.max(score(item.label, query.trim()), score(`${item.detail} ${item.label}`, query.trim()) - 300) }))
    .filter((s) => s.score >= 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 60)
    .map((s) => s.item)
}

const pick = (item: Item | undefined, shift: boolean) =>
  item === undefined ? null : CommandPaletteEvents.Picked({ action: shift && item.alternate !== null ? item.alternate : item.action })

export const CommandPaletteNoDeps = CommandPaletteDef.make({
  init: () => ({ query: "", highlighted: 0 }),
  update: {
    UpdatedQuery: ($, { value }) => $.evolve({ query: value, highlighted: 0 }),
    PressedKey: ($, { key, shift }) => {
      const items = itemsOf($.props, $.queries, $.model.query)
      switch (key) {
        case "ArrowDown":
          return $.evolve({ highlighted: Math.min(items.length - 1, $.model.highlighted + 1) }).run(scrollToActive)
        case "ArrowUp":
          return $.evolve({ highlighted: Math.max(0, $.model.highlighted - 1) }).run(scrollToActive)
        case "Enter": {
          const event = pick(items[$.model.highlighted], shift)
          return event === null ? $.model : $.evolve({ query: "", highlighted: 0 }).emit(event)
        }
        default:
          return $.model
      }
    },
    HoveredItem: ($, { index }) => $.evolve({ highlighted: index }),
    ClickedItem: ($, { index, shift }) => {
      const event = pick(itemsOf($.props, $.queries, $.model.query)[index], shift)
      return event === null ? $.model : $.evolve({ query: "", highlighted: 0 }).emit(event)
    },
    RequestedCloseDialog: ($) => $.evolve({ query: "", highlighted: 0 }).emit(CommandPaletteEvents.RequestedClose())
  },
  view: (h, model) => {
    const items = itemsOf(h.props, h.queries, model.query)
    const loading = h.queries.sessions.some((e) => AsyncResult.isInitial(e.result)) ||
      h.queries.catalogs.some((e) => AsyncResult.isInitial(e.result))
    const listId = h.id("list")
    const optionId = (index: number) => h.id("option", index)
    return Dialog(h, {
      props: { open: h.props.open },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => CommandPaletteMessage.RequestedCloseDialog(),
        Settled: () => undefined
      },
      view: (dialog) =>
        h.div.class("contents").children(dialog.portal(h.div.class(dialogPortalClass))?.children(
          dialog.backdrop(h.div.class("motion-fade fixed inset-0 bg-scrim/40")),
          dialog.viewport(h.div.class("fixed inset-0 flex justify-center px-6 pt-[14vh]")).children(
            dialog.popup(h.div.class("material motion-dialog flex h-fit max-h-[60vh] w-full max-w-[620px] flex-col overflow-hidden rounded-xl"))
              .children(
                dialog.title(h.h2.class("sr-only")).children("Search"),
                h.div.class("flex items-center gap-2 border-b border-border px-3.5").children(
                  Icon(h, icons.search, { size: 16, class: "text-fg-subtle" }),
                  h.input.class("h-12 flex-1 bg-transparent text-base text-fg outline-none placeholder:text-fg-subtle")
                    .attrs({
                      type: "text",
                      placeholder: "Search tables, views, tabs and actions",
                      "aria-label": "Search",
                      role: "combobox",
                      "aria-expanded": "true",
                      "aria-controls": listId,
                      "aria-autocomplete": "list",
                      ...(items.length > 0 ? { "aria-activedescendant": optionId(model.highlighted) } : {}),
                      spellcheck: "false",
                      autocomplete: "off",
                      autofocus: ""
                    })
                    .value(model.query)
                    .on("input", ({ value }) => CommandPaletteMessage.UpdatedQuery({ value }))
                    .on("keydown", ({ key, shift }) =>
                      key === "ArrowDown" || key === "ArrowUp" || key === "Enter"
                        ? CommandPaletteMessage.PressedKey({ key, shift })
                        : undefined, { preventDefault: true }),
                  loading && Spinner(h, 12)
                ),
                h.div.class("min-h-0 flex-1 overflow-y-auto p-1.5").attrs({ id: listId, role: "listbox", "aria-label": "Results" })
                  .children(
                    items.length === 0
                      ? h.p.class("px-3 py-6 text-center text-sm text-fg-muted").children(
                        model.query === "" ? "Type to search." : `Nothing matches “${model.query}”.`
                      )
                      : items.flatMap((item, index) => {
                        const previous = items[index - 1]
                        const active = index === model.highlighted
                        const row = active ? h.div.ref(ActiveItem) : h.div
                        return [
                          (previous === undefined || previous.section !== item.section) &&
                            h.div.key(`section-${item.section}-${index}`).class("px-2.5 pb-1 pt-2.5 text-2xs font-semibold uppercase tracking-wide text-fg-subtle")
                              .attr("role", "presentation")
                              .children(item.section),
                          row.key(item.id)
                            .class(
                              "flex h-9 cursor-default items-center gap-2.5 rounded-md px-2.5 text-sm",
                              active ? "bg-accent text-accent-fg" : "text-fg"
                            )
                            .attrs({ id: optionId(index), role: "option", "aria-selected": active ? "true" : "false" })
                            .on("pointermove", CommandPaletteMessage.HoveredItem({ index }))
                            .on("click", ({ shift }) => CommandPaletteMessage.ClickedItem({ index, shift }))
                            .children(
                              Icon(h, icons[item.icon], { size: 15, class: active ? "" : "text-fg-muted" }),
                              h.span.class("min-w-0 truncate font-medium").children(item.label),
                              item.color !== null && ColorDot(h, item.color, 6),
                              h.span.class("min-w-0 flex-1 truncate text-xs", active ? "text-accent-fg/80" : "text-fg-subtle")
                                .children(item.detail),
                              active && item.alternate !== null &&
                                h.span.class("text-2xs text-accent-fg/80").children("⇧↵ structure")
                            )
                        ]
                      })
                  ),
                h.div.class("flex items-center gap-3 border-t border-border px-3.5 py-2 text-2xs text-fg-subtle").children(
                  h.span.class("flex items-center gap-1").children(Kbd(h, "↑↓"), "Move"),
                  h.span.class("flex items-center gap-1").children(Kbd(h, "↵"), "Open"),
                  h.span.class("flex items-center gap-1").children(Kbd(h, "⇧↵"), "Structure"),
                  h.span.class("flex items-center gap-1").children(Kbd(h, "esc"), "Close")
                )
              )
          )
        ))
    })
  }
})

export const CommandPalette = CommandPaletteNoDeps.pipe(
  Component.provide(Layer.mergeAll(ListConnections.layer, ListProjects.layer, OpenSession.layer, GetCompletion.layer))
)
