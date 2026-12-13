import { Effect, Layer, Option, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Mount, Query, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { ToastProvider } from "effect/ui/kit"
import { DiagramCatalog } from "#domain/Catalog"
import { BackendError } from "#domain/Errors"
import { DiagramTab } from "#domain/Workspace"
import { Backend } from "#services/Backend"
import { FileDialogs, inTauri } from "#services/Platform"
import { ErrorState, Loading } from "#components/ui"
import { OpenObjectRequest } from "../events.ts"
import { Layout, DiagramLayouts } from "#domain/Diagram"
import { attachDiagram } from "./canvas.ts"

class GetDiagram extends Query.Service<GetDiagram>()("datadan/GetDiagram", {
  args: { tab: DiagramTab, revision: Schema.Number },
  success: DiagramCatalog, error: BackendError, staleTime: "Infinity", idleTimeToLive: 0
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ tab }) => Effect.gen(function*() {
      const session = yield* backend.openSession(tab.connectionId, tab.database)
      return yield* backend.diagram(session.sessionId, tab.schema)
    })
  }))
}

const Msg = UiSchema.TaggedEnum({
  Changed: { layouts: DiagramLayouts },
  Opened: OpenObjectRequest,
  Refresh: { layout: Schema.NullOr(Layout) },
  Export: { svg: Schema.String },
  Exported: {},
  Failed: { message: Schema.String }
})
const Events = UiSchema.TaggedEnum({ RequestedOpenObject: OpenObjectRequest, ChangedDiagram: { layouts: DiagramLayouts } })

class ExportDiagram extends Command.Service<ExportDiagram>()("diagram/Export", {
  args: { svg: Schema.String }, success: Msg
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const dialogs = yield* FileDialogs
    const backend = yield* Backend
    return ({ svg }) => Effect.gen(function*() {
      if (!inTauri()) {
        const link = document.createElement("a")
        link.href = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }))
        link.download = "diagram.svg"
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 1000)
        return
      }
      const path = yield* dialogs.save({ defaultPath: "diagram.svg", filters: [{ name: "SVG", extensions: ["svg"] }] })
      if (path !== null) yield* backend.writeTextFile(path, svg)
    }).pipe(Effect.match({
      onSuccess: () => Msg.Exported(),
      onFailure: e => Msg.Failed({ message: e.message })
    }))
  }))
}

const Canvas = Mount.makeStream("DiagramCanvas", {
  args: { tab: DiagramTab, catalog: DiagramCatalog, layouts: DiagramLayouts }
}, (node: HTMLElement, args) => Stream.callback<typeof Msg.Type>(Effect.fnUntraced(function*(queue) {
  const dispose = attachDiagram(node, args.tab, args.catalog, args.layouts, {
    change: layouts => Queue.offerUnsafe(queue, Msg.Changed({ layouts })),
    open: request => Queue.offerUnsafe(queue, Msg.Opened(request)),
    refresh: layout => Queue.offerUnsafe(queue, Msg.Refresh({ layout })),
    export: svg => Queue.offerUnsafe(queue, Msg.Export({ svg }))
  })
  yield* Effect.addFinalizer(() => Effect.sync(dispose))
  yield* Effect.never
})))

const Def = Html.component({
  name: "DiagramView",
  props: Schema.Struct({ tab: DiagramTab, layouts: DiagramLayouts }),
  model: Schema.Struct({ revision: Schema.Number, layout: Schema.NullOr(Layout) }),
  message: Msg, events: Events,
  queries: { catalog: { query: GetDiagram, args: ({ model, props }) => ({ tab: props.tab, revision: model.revision }) } }
})

export const DiagramView = Def.make({
  init: () => ({ revision: 0, layout: null }),
  update: {
    Changed: ($, { layouts }) => $.emit(Events.ChangedDiagram({ layouts })),
    Opened: ($, { target, view, where }) => $.emit(Events.RequestedOpenObject({ target, view, where })),
    Refresh: ($, { layout }) => $.evolve({ revision: $.model.revision + 1, layout }),
    Export: ($, { svg }) => $.run(ExportDiagram.make({ svg })),
    Exported: $ => $.model,
    Failed: ($, { message }) => $.send(ToastProvider, { _tag: "RequestedAdd",
      toast: { id: "diagram", title: "Couldn’t export diagram", description: message, type: "error" } })
  },
  view: (h, model) => {
    const result = h.queries.catalog
    if (!AsyncResult.isSuccess(result)) {
      const error = AsyncResult.error(result)
      return Option.isSome(error)
        ? ErrorState(h, { error: error.value, retry: Msg.Refresh({ layout: model.layout }) })
        : Loading(h, "Loading diagram…")
    }
    return h.div.key(String(model.revision)).class("er-diagram").onMount(
      Canvas({ tab: h.props.tab, catalog: result.value, layouts: { ...h.props.layouts, current: model.layout ?? h.props.layouts.current } })
    )
  }
}).pipe(Component.provide(Layer.mergeAll(GetDiagram.layer, ExportDiagram.layer)))
