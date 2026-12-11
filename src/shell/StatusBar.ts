/**
 * The status bar: the active tab's connection, database and server, the
 * console's transaction state, and a running query's timer with Cancel.
 */
import type { Html } from "effect/ui/html"
import { Icon } from "../components/Icon.ts"
import { icons } from "../components/icons.ts"
import { ColorDot, formatDuration, Spinner } from "../components/ui.ts"
import type { ConnectionProfile, SessionInfo } from "../domain/Connection.ts"
import type { TransactionStatus } from "../domain/Result.ts"
import { dialectFor } from "../drivers/dialects.ts"

const transactionLabel: Record<TransactionStatus, string> = {
  idle: "Auto-commit",
  inTransaction: "In transaction",
  failed: "Transaction failed — roll back"
}

export const StatusBar = <M>(h: Html.H<M>, options: {
  readonly profile: ConnectionProfile | null
  readonly database: string | null
  readonly session: SessionInfo | null
  readonly sessionPending: boolean
  readonly transaction: TransactionStatus | null
  readonly running: { readonly label: string; readonly elapsedMs: number } | null
  readonly onCancel: M | null
  readonly tabCount: number
}) =>
  h.footer
    .class("col-span-2 flex h-[var(--statusbar-h)] items-center gap-3 border-t border-border bg-bg-sidebar px-3 text-2xs text-fg-muted")
    .attr("aria-label", "Status")
    .children(
      options.profile === null
        ? h.span.children(options.tabCount === 0 ? "Ready" : "No connection")
        : h.span.class("flex min-w-0 items-center gap-1.5").children(
          ColorDot(h, options.profile.color, 7),
          h.span.class("truncate font-medium text-fg").children(options.profile.name),
          h.span.class("text-fg-subtle").children("·"),
          Icon(h, icons.database, { size: 11 }),
          h.span.class("truncate").children(options.database ?? options.profile.database),
          options.profile.readOnly &&
            h.span.class("flex items-center gap-0.5 text-warning").children(Icon(h, icons.readOnly, { size: 11 }), "read-only")
        ),
      options.profile !== null &&
        h.span.class("flex items-center gap-1.5 text-fg-subtle").children(
          options.sessionPending
            ? [Spinner(h, 9), "Connecting…"]
            : options.session === null
            ? "Not connected"
            : `${dialectFor(options.profile.engine).displayName} ${options.session.serverVersion.split(" ")[0]} · ${options.session.user}`
        ),
      h.span.class("flex-1"),
      options.transaction !== null &&
        h.span.class(
          "flex items-center gap-1 rounded-sm px-1.5 py-px",
          options.transaction === "inTransaction" && "bg-warning-soft text-warning",
          options.transaction === "failed" && "bg-danger-soft text-danger"
        ).attr("aria-live", "polite").children(transactionLabel[options.transaction]),
      options.running !== null &&
        h.span.class("flex items-center gap-1.5 text-fg").attr("role", "status").children(
          Spinner(h, 10),
          h.span.class("tabular").children(`Running ${formatDuration(options.running.elapsedMs)}`),
          options.onCancel !== null &&
            h.button.class("flex items-center gap-0.5 rounded-sm px-1 text-danger hover:bg-danger-soft").attrs({ type: "button" })
              .on("click", options.onCancel)
              .children(Icon(h, icons.cancel, { size: 11 }), "Cancel")
        )
    )
