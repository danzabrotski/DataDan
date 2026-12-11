/**
 * An object's structure: columns (type, nullability, default, PK/FK),
 * indexes, constraints, foreign keys both ways, triggers, row estimate and
 * size, enum values, and its DDL (read-only, highlighted, with Copy).
 */
import { Tabs, ToastProvider } from "effect/ui/kit"
import { Command, Component, Mount, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Layer, Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Icon } from "../../components/Icon.ts"
import { icons } from "../../components/icons.ts"
import { Badge, Button, EmptyState, ErrorState, formatBytes, formatCount, IconButton, Loading } from "../../components/ui.ts"
import { type ForeignKeyInfo, isRelation, type ObjectDetails } from "../../domain/Catalog.ts"
import { StructureTab } from "../../domain/Workspace.ts"
import { dialectFor } from "../../drivers/dialects.ts"
import { GetObjectDetails } from "../../queries/Catalog.ts"
import { OpenSession } from "../../queries/Connections.ts"
import { Clipboard } from "../../services/Platform.ts"
import { AttachEditor } from "../console/editor.ts"
import { objectIcon } from "../explorer/tree.ts"
import { OpenObjectRequest } from "../events.ts"

const Section = Schema.Literals(["columns", "indexes", "constraints", "foreignKeys", "referencedBy", "triggers", "values", "ddl"])
type Section = typeof Section.Type

export const StructureViewMessage = UiSchema.TaggedEnum({
  SelectedSectionTabs: { value: Section },
  ClickedRefresh: {},
  ClickedOpenData: {},
  ClickedCopyDdl: {},
  ClickedForeignKey: { schema: Schema.String, table: Schema.String },
  CompletedCopyDdl: {},
  FailedCopyDdl: { message: Schema.String }
})

export const StructureViewEvents = UiSchema.TaggedEnum({ RequestedOpenObject: OpenObjectRequest })

export class CopyDdl extends Command.Service<CopyDdl>()("structure/CopyDdl", {
  args: { text: Schema.String },
  success: StructureViewMessage
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const clipboard = yield* Clipboard
    return ({ text }) =>
      clipboard.writeText(text).pipe(Effect.match({
        onSuccess: () => StructureViewMessage.CompletedCopyDdl(),
        onFailure: (error) => StructureViewMessage.FailedCopyDdl({ message: error.message })
      }))
  }))
}

const StructureViewDef = Html.component({
  name: "StructureView",
  props: Schema.Struct({ tab: StructureTab, active: Schema.Boolean }),
  model: Schema.Struct({ section: Section, revision: Schema.Number }),
  message: StructureViewMessage,
  events: StructureViewEvents,
  queries: {
    session: { query: OpenSession, args: ({ props }) => ({ connectionId: props.tab.connectionId, database: props.tab.database }) },
    details: {
      query: GetObjectDetails,
      args: ({ model, props, queries }) =>
        AsyncResult.isSuccess(queries.session)
          ? {
            sessionId: queries.session.value.sessionId,
            schema: props.tab.schema,
            name: props.tab.name,
            kind: props.tab.kind,
            signature: props.tab.signature,
            revision: model.revision
          }
          : undefined
    }
  }
})

const sectionsFor = (details: ObjectDetails): ReadonlyArray<{ value: Section; label: string; count: number | null }> => {
  const relation = isRelation(details.kind)
  return [
    ...(relation ? [{ value: "columns" as const, label: "Columns", count: details.columns.length }] : []),
    ...(relation && details.indexes.length > 0 ? [{ value: "indexes" as const, label: "Indexes", count: details.indexes.length }] : []),
    ...(relation && details.constraints.length > 0 ? [{ value: "constraints" as const, label: "Constraints", count: details.constraints.length }] : []),
    ...(relation ? [{ value: "foreignKeys" as const, label: "Foreign keys", count: details.foreignKeys.length }] : []),
    ...(relation ? [{ value: "referencedBy" as const, label: "Referenced by", count: details.referencedBy.length }] : []),
    ...(relation && details.triggers.length > 0 ? [{ value: "triggers" as const, label: "Triggers", count: details.triggers.length }] : []),
    ...(details.enumValues !== null ? [{ value: "values" as const, label: "Values", count: details.enumValues.length }] : []),
    { value: "ddl" as const, label: "DDL", count: null }
  ]
}

const th = "sticky top-0 z-[1] border-b border-border bg-bg-subtle px-3 py-1.5 text-left text-2xs font-semibold uppercase tracking-wide text-fg-subtle"
const td = "border-b border-border px-3 py-1.5 align-top"

const ForeignKeyTable = StructureViewDef.fragment((h, fks: ReadonlyArray<ForeignKeyInfo>, incoming: boolean) =>
  fks.length === 0
    ? EmptyState(h, {
      icon: "foreignKey",
      title: incoming ? "Nothing references this table" : "No foreign keys",
      detail: incoming ? "No foreign key in this database points here." : "This table doesn't reference other tables."
    })
    : h.table.class("w-full border-collapse text-sm").children(
      h.thead(h.tr(
        h.th.class(th).children("Name"),
        h.th.class(th).children(incoming ? "From" : "Columns"),
        h.th.class(th).children(incoming ? "Columns" : "References"),
        h.th.class(th).children("On update"),
        h.th.class(th).children("On delete")
      )),
      h.tbody(fks.map((fk) => {
        const target = incoming ? { schema: fk.schema, table: fk.table } : { schema: fk.refSchema, table: fk.refTable }
        return h.tr.key(`${fk.schema}.${fk.table}.${fk.name}`).class("hover:bg-bg-hover").children(
          h.td.class(td, "font-mono text-xs").children(fk.name),
          h.td.class(td).children(
            incoming
              ? h.button.class("font-mono text-xs text-accent hover:underline").attr("type", "button")
                .on("click", StructureViewMessage.ClickedForeignKey(target)).children(`${fk.schema}.${fk.table}`)
              : h.span.class("font-mono text-xs").children(fk.columns.join(", "))
          ),
          h.td.class(td).children(
            incoming
              ? h.span.class("font-mono text-xs").children(`${fk.columns.join(", ")} → ${fk.refColumns.join(", ")}`)
              : h.button.class("font-mono text-xs text-accent hover:underline").attr("type", "button")
                .on("click", StructureViewMessage.ClickedForeignKey(target)).children(`${fk.refSchema}.${fk.refTable} (${fk.refColumns.join(", ")})`)
          ),
          h.td.class(td, "text-xs text-fg-muted").children(fk.onUpdate),
          h.td.class(td, "text-xs text-fg-muted").children(fk.onDelete)
        )
      }))
    )
)

const SectionBody = StructureViewDef.fragment((h, section: Section, details: ObjectDetails) => {
  switch (section) {
    case "columns":
      return h.table.class("w-full border-collapse text-sm").children(
        h.thead(h.tr(
          h.th.class(th, "w-10").children("#"),
          h.th.class(th).children("Name"),
          h.th.class(th).children("Type"),
          h.th.class(th).children("Null"),
          h.th.class(th).children("Default"),
          h.th.class(th).children("Comment")
        )),
        h.tbody(details.columns.map((column) =>
          h.tr.key(column.name).class("hover:bg-bg-hover").children(
            h.td.class(td, "text-right font-mono text-2xs text-fg-subtle tabular").children(String(column.position)),
            h.td.class(td).children(h.span.class("flex items-center gap-1.5").children(
              column.isPrimaryKey && Icon(h, icons.primaryKey, { size: 12, class: "text-warning", label: "Primary key" }),
              h.span.class("font-medium").children(column.name),
              column.foreignKey !== null &&
                h.button.class("flex items-center gap-0.5 text-2xs text-accent hover:underline").attr("type", "button")
                  .on("click", StructureViewMessage.ClickedForeignKey({ schema: column.foreignKey.schema, table: column.foreignKey.table }))
                  .children(Icon(h, icons.foreignKey, { size: 11 }), `${column.foreignKey.table}.${column.foreignKey.column}`),
              column.isIdentity && Badge(h).children("identity"),
              column.generated !== null && Badge(h).attr("title", column.generated).children("generated")
            )),
            h.td.class(td, "font-mono text-xs text-fg-muted").children(column.dataType),
            h.td.class(td, "text-xs").children(column.nullable ? h.span.class("text-fg-subtle").children("null") : h.span.class("font-medium").children("not null")),
            h.td.class(td, "max-w-64 truncate font-mono text-xs text-fg-muted").attr("title", column.default ?? "").children(column.default ?? ""),
            h.td.class(td, "max-w-80 text-xs text-fg-muted").children(column.comment ?? "")
          )
        ))
      )
    case "indexes":
      return h.table.class("w-full border-collapse text-sm").children(
        h.thead(h.tr(h.th.class(th).children("Name"), h.th.class(th).children("Columns"), h.th.class(th).children("Kind"), h.th.class(th).children("Size"), h.th.class(th).children("Definition"))),
        h.tbody(details.indexes.map((index) =>
          h.tr.key(index.name).class("hover:bg-bg-hover").children(
            h.td.class(td, "font-mono text-xs").children(index.name),
            h.td.class(td, "font-mono text-xs").children(index.columns.join(", ")),
            h.td.class(td).children(h.span.class("flex gap-1").children(
              index.isPrimary && Badge(h, "warning").children("primary"),
              index.isUnique && !index.isPrimary && Badge(h, "accent").children("unique"),
              Badge(h).children(index.method)
            )),
            h.td.class(td, "text-xs text-fg-muted tabular").children(formatBytes(index.sizeBytes)),
            h.td.class(td, "selectable font-mono text-2xs text-fg-muted").children(index.definition)
          )
        ))
      )
    case "constraints":
      return h.table.class("w-full border-collapse text-sm").children(
        h.thead(h.tr(h.th.class(th).children("Name"), h.th.class(th).children("Type"), h.th.class(th).children("Definition"))),
        h.tbody(details.constraints.map((constraint) =>
          h.tr.key(constraint.name).class("hover:bg-bg-hover").children(
            h.td.class(td, "font-mono text-xs").children(constraint.name),
            h.td.class(td).children(Badge(h, constraint.type === "primaryKey" ? "warning" : constraint.type === "foreignKey" ? "accent" : "neutral").children(constraint.type)),
            h.td.class(td, "selectable font-mono text-xs text-fg-muted").children(constraint.definition)
          )
        ))
      )
    case "foreignKeys":
      return ForeignKeyTable(h, details.foreignKeys, false)
    case "referencedBy":
      return ForeignKeyTable(h, details.referencedBy, true)
    case "triggers":
      return h.table.class("w-full border-collapse text-sm").children(
        h.thead(h.tr(h.th.class(th).children("Name"), h.th.class(th).children("When"), h.th.class(th).children("Enabled"), h.th.class(th).children("Definition"))),
        h.tbody(details.triggers.map((trigger) =>
          h.tr.key(trigger.name).class("hover:bg-bg-hover").children(
            h.td.class(td, "font-mono text-xs").children(trigger.name),
            h.td.class(td, "text-xs").children(`${trigger.timing} ${trigger.events.join(" OR ")}`),
            h.td.class(td, "text-xs").children(trigger.enabled ? "yes" : h.span.class("text-warning").children("disabled")),
            h.td.class(td, "selectable font-mono text-2xs text-fg-muted").children(trigger.definition)
          )
        ))
      )
    case "values":
      return h.ol.class("flex flex-wrap gap-2 p-4").children((details.enumValues ?? []).map((value, i) =>
        h.li.key(value).class("flex items-center gap-1.5 rounded-md border border-border px-2 py-1 font-mono text-xs").children(
          h.span.class("text-2xs text-fg-subtle").children(String(i + 1)),
          value
        )
      ))
    case "ddl":
      return h.div.class("relative h-full min-h-64").children(
        h.div.class("absolute inset-0").onMount(
          AttachEditor({ doc: details.ddl, readOnly: true, placeholder: "", completion: null, error: null, focusRequest: 0 })
            .pipe(Mount.map(() => Component.noop))
        ),
        h.div.class("absolute right-3 top-2").children(
          Button(h, { size: "sm" }).on("click", StructureViewMessage.ClickedCopyDdl()).children(Icon(h, icons.copy, { size: 12 }), "Copy DDL")
        )
      )
  }
})

const Stat = StructureViewDef.fragment((h, label: string, value: string) =>
  h.div.class("flex flex-col").children(
    h.span.class("text-2xs uppercase tracking-wide text-fg-subtle").children(label),
    h.span.class("text-sm font-medium tabular").children(value)
  )
)

export const StructureViewNoDeps = StructureViewDef.make({
  init: ({ props }) => ({ section: isRelation(props.tab.kind) ? "columns" as const : "ddl" as const, revision: 0 }),
  update: {
    SelectedSectionTabs: ($, { value }) => $.evolve({ section: value }),
    ClickedRefresh: ($) => $.evolve({ revision: $.model.revision + 1 }),
    ClickedOpenData: ($) =>
      $.emit(StructureViewEvents.RequestedOpenObject({
        target: {
          connectionId: $.props.tab.connectionId,
          database: $.props.tab.database,
          schema: $.props.tab.schema,
          name: $.props.tab.name,
          kind: $.props.tab.kind,
          signature: $.props.tab.signature
        },
        view: "data",
        where: ""
      })),
    ClickedCopyDdl: ($) => AsyncResult.isSuccess($.queries.details) ? $.run(CopyDdl.make({ text: $.queries.details.value.ddl })) : $.model,
    ClickedForeignKey: ($, { schema, table }) =>
      $.emit(StructureViewEvents.RequestedOpenObject({
        target: { connectionId: $.props.tab.connectionId, database: $.props.tab.database, schema, name: table, kind: "table", signature: null },
        view: "structure",
        where: ""
      })),
    CompletedCopyDdl: ($) => $.send(ToastProvider, { _tag: "RequestedAdd", toast: { id: "ddl", title: "Copied the DDL", type: "success", timeout: 2000 } }),
    FailedCopyDdl: ($, { message }) =>
      $.send(ToastProvider, { _tag: "RequestedAdd", toast: { id: "ddl", title: "Couldn't copy", description: message, type: "error" } })
  },
  view: (h, model) => {
    const failure = Option.orElse(AsyncResult.error(h.queries.session), () => AsyncResult.error(h.queries.details))
    if (!AsyncResult.isSuccess(h.queries.details)) {
      return Option.isSome(failure) ? ErrorState(h, { error: failure.value, retry: StructureViewMessage.ClickedRefresh() }) : Loading(h, "Loading structure…")
    }
    const details = h.queries.details.value
    const sections = sectionsFor(details)
    const section = sections.some((s) => s.value === model.section) ? model.section : sections[0]!.value
    const dialect = dialectFor("postgres")
    return h.div.class("flex h-full min-h-0 flex-col").children(
      h.header.class("flex shrink-0 items-start gap-3 border-b border-border px-4 py-3").children(
        h.div.class("mt-0.5 rounded-lg bg-accent-soft p-2 text-accent").children(Icon(h, icons[objectIcon(details.kind)], { size: 18 })),
        h.div.class("min-w-0 flex-1").children(
          h.h2.class("flex items-baseline gap-2 text-base font-semibold").children(
            h.span.class("selectable truncate").children(dialect.qualify({ schema: details.schema, name: details.name })),
            details.signature !== null && h.span.class("font-mono text-xs font-normal text-fg-muted").children(`(${details.signature})`),
            Badge(h).children(dialect.kindLabel(details.kind))
          ),
          details.comment !== null && h.p.class("selectable mt-0.5 text-xs text-fg-muted").children(details.comment),
          h.div.class("mt-2 flex flex-wrap gap-6").children(
            details.owner !== null && Stat(h, "Owner", details.owner),
            details.rowEstimate !== null && Stat(h, "Rows (estimate)", formatCount(details.rowEstimate)),
            details.totalBytes !== null && Stat(h, "Total size", formatBytes(details.totalBytes)),
            details.tableBytes !== null && Stat(h, "Table", formatBytes(details.tableBytes)),
            details.indexBytes !== null && Stat(h, "Indexes", formatBytes(details.indexBytes))
          )
        ),
        h.div.class("flex items-center gap-1").children(
          isRelation(details.kind) && Button(h, {}).on("click", StructureViewMessage.ClickedOpenData()).children(Icon(h, icons.table, { size: 13 }), "Open data"),
          IconButton(h, { icon: "refresh", label: "Refresh" }).on("click", StructureViewMessage.ClickedRefresh())
        )
      ),
      Tabs(h, {
        props: { value: section, tabs: sections.map((s) => ({ value: s.value })) },
        onEmit: {
          Selected: ({ value }) => {
            const picked = sections.find((s) => s.value === value)
            return picked === undefined ? undefined : StructureViewMessage.SelectedSectionTabs({ value: picked.value })
          }
        },
        view: (tabs) =>
          tabs.root(h.div.class("flex min-h-0 flex-1 flex-col")).children(
            tabs.list(h.div.class("relative flex shrink-0 gap-1 border-b border-border px-3")).children(
              sections.map((s) =>
                tabs.tab({
                  element: h.button.class("flex h-9 items-center gap-1.5 px-2 text-xs text-fg-muted outline-offset-[-2px] hover:text-fg data-active:text-fg"),
                  value: s.value
                }).children(s.label, s.count !== null && h.span.class("rounded-sm bg-bg-muted px-1 text-2xs tabular").children(String(s.count)))
              ),
              tabs.indicator(h.span.class("absolute -bottom-px left-(--active-tab-left) h-0.5 w-(--active-tab-width) bg-accent transition-[left,width] duration-200 motion-reduce:transition-none"))
            ),
            sections.map((s) =>
              // `isolate`: WebKit paints z-indexed boxes in a scroller over top-layer popups (the palette, dialogs) otherwise.
              tabs.panel({ element: h.div.class("isolate min-h-0 flex-1 overflow-auto"), value: s.value })?.children(SectionBody(h, s.value, details))
            )
          )
      })
    )
  }
})

export const StructureView = StructureViewNoDeps.pipe(
  Component.provide(Layer.mergeAll(OpenSession.layer, GetObjectDetails.layer, CopyDdl.layer))
)
