import { Effect, Schema } from "effect"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Dialog } from "effect/ui/kit"
import { Button, dialogPortalClass } from "../components/ui.ts"
import { Backend, CliAction, CliStatus } from "../services/Backend.ts"

const Message = UiSchema.TaggedEnum({
  Requested: { action: CliAction },
  Completed: { status: CliStatus },
  Failed: { message: Schema.String },
  Closed: {}
})
const Events = UiSchema.TaggedEnum({ Closed: {} })

class ManageCli extends Command.Service<ManageCli>()("settings/ManageCli", {
  args: { action: CliAction },
  success: Message,
  mode: "queue"
}) {
  static readonly layer = this.toLayer(Effect.gen(function*() {
    const backend = yield* Backend
    return ({ action }) => backend.manageCli(action).pipe(Effect.match({
      onSuccess: (status) => Message.Completed({ status }),
      onFailure: ({ message }) => Message.Failed({ message })
    }))
  }))
}

export const CliSettings = Html.component({
  name: "CliSettings",
  props: Schema.Struct({}),
  model: Schema.Struct({ status: Schema.NullOr(CliStatus), error: Schema.NullOr(Schema.String) }),
  message: Message,
  events: Events
}).make({
  init: ($) => $.set({ status: null, error: null }).run(ManageCli.make({ action: "status" })),
  update: {
    Requested: ($, { action }) => $.evolve({ error: null }).run(ManageCli.make({ action })),
    Completed: ($, { status }) => $.evolve({ status }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Closed: ($) => $.emit(Events.Closed())
  },
  view: (h, { status, error }) => {
    const busy = h.isRunning(ManageCli)
    const owned = status?.state === "installed" || status?.state === "moved"
    return Dialog(h, {
      props: { open: true },
      onEmit: { RequestedOpen: () => undefined, RequestedClose: () => Message.Closed(), Settled: () => undefined },
      view: (dialog) => h.div.class("contents").children(dialog.portal(h.div.class(dialogPortalClass))?.children(
        dialog.backdrop(h.div.class("motion-fade fixed inset-0 bg-scrim")),
        dialog.viewport(h.div.class("fixed inset-0 grid place-items-center overflow-y-auto p-6")).children(
          dialog.popup(h.div.class("motion-dialog grid w-full max-w-[510px] gap-4 rounded-xl border border-border bg-bg-elevated-solid p-5 text-sm shadow-pop")).children(
            dialog.title(h.h2.class("text-base font-semibold")).children("Settings · DataDan CLI"),
            dialog.description(h.p.class("text-fg-muted")).children(
              "Use datadan in your terminal with Desktop closed. Grant access separately in each connection’s settings."
            ),
            status && h.div.class("grid gap-2 rounded-lg border border-border bg-bg-subtle p-3 text-xs").children(
              h.div.class("flex items-center justify-between font-medium").children(
                { installed: "Installed", moved: "App moved or missing", absent: "Not installed", conflict: "Path already in use" }[status.state],
                status.version ? "Bundled v" + status.version : "Bundled CLI unavailable"
              ),
              h.code.class("select-text break-all").children(status.path),
              status.detected && status.detected !== status.path && h.p.class("break-all text-warning").children(
                "Desktop finds another datadan first on PATH at ", status.detected
              ),
              status.state === "conflict" && h.p.class("text-warning").children("DataDan won’t replace this command."),
              status.state === "moved" && h.p.children("Repair will point the command to this installation."),
              !status.version && h.p.children("Open the packaged app from a permanent installation folder.")
            ),
            status && h.p.class("select-text break-words text-xs text-fg-muted").children(
              !status.onPath && "Add " + status.directory + " to your PATH if needed. ",
              "DataDan leaves PATH unchanged. In a new shell, run ", h.code.children("datadan --version"), " to verify."
            ),
            error && h.p.class("text-xs text-danger").attr("role", "alert").children(error),
            h.div.class("flex justify-end gap-2").children(
              owned && Button(h, {}).disabled(busy).on("click", Message.Requested({ action: "remove" })).children("Remove"),
              status && status.state !== "conflict" && Button(h, {}).disabled(busy || !status.version)
                .on("click", Message.Requested({ action: owned ? "repair" : "install" })).children(owned ? "Repair" : "Install"),
              Button(h, {}).on("click", Message.Closed()).children("Done")
            )
          )
        )
      ))
    })
  }
}).pipe(Component.provide(ManageCli.layer))
