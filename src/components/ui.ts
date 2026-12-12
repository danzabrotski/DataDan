/**
 * The design system's stateless pieces, as view functions. Pages read like
 * markup and every visual decision lives here or in styles.css.
 */
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import type { ColorTag } from "../domain/Connection.ts"
import { errorAdvice, errorTitle, type ErrorKind } from "../domain/Errors.ts"
import { Icon } from "./Icon.ts"
import { type IconName, icons } from "./icons.ts"

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "run"
export type ButtonSize = "sm" | "md"

const buttonVariants: Record<ButtonVariant, string> = {
  primary: "bg-accent text-accent-fg hover:brightness-110 border border-transparent",
  secondary: "bg-bg text-fg border border-border-strong hover:bg-bg-hover shadow-[0_1px_0_oklch(0_0_0/0.04)]",
  ghost: "text-fg-muted hover:text-fg hover:bg-bg-hover border border-transparent",
  danger: "bg-danger text-white hover:brightness-110 border border-transparent",
  run: "bg-run text-run-fg hover:brightness-110 border border-transparent"
}

const buttonSizes: Record<ButtonSize, string> = {
  sm: "h-6 px-2 text-xs gap-1 rounded-sm",
  md: "h-7 px-3 text-sm gap-1.5 rounded-md"
}

/** A text button. Returns the builder: chain `.on("click", …)` and `.children(…)`. */
export const Button = <M>(
  h: Html.H<M>,
  options: { readonly variant?: ButtonVariant; readonly size?: ButtonSize } = {}
) =>
  h.button
    .attr("type", "button")
    .class(
      "pressable inline-flex select-none items-center justify-center whitespace-nowrap font-medium outline-offset-2",
      "disabled:opacity-45 disabled:pointer-events-none",
      buttonVariants[options.variant ?? "secondary"],
      buttonSizes[options.size ?? "md"]
    )

/**
 * Use a native tooltip inside scrolling lists so the hint can't add overflow.
 */
export const IconButton = <M>(
  h: Html.H<M>,
  options: {
    readonly icon: IconName
    readonly label: string
    readonly shortcut?: string | undefined
    readonly size?: ButtonSize
    readonly active?: boolean
    readonly tone?: "default" | "danger" | "run" | "accent"
    readonly tooltipSide?: "bottom" | "top" | "right" | "left"
    readonly nativeTooltip?: boolean
  }
) => {
  const hint = options.shortcut === undefined ? options.label : `${options.label}  ${options.shortcut}`
  return h.button
    .attrs({
      type: "button",
      "aria-label": options.label,
      ...(options.nativeTooltip ? { title: hint } : { "data-tooltip": hint, "data-tooltip-side": options.tooltipSide ?? "bottom" })
    })
    .class(
      "pressable inline-flex shrink-0 items-center justify-center rounded-md text-fg-muted",
      !options.nativeTooltip && "tooltip",
      "hover:bg-bg-hover hover:text-fg disabled:opacity-40 disabled:pointer-events-none",
      options.size === "sm" ? "size-6" : "size-7",
      options.active === true && "bg-bg-active text-fg",
      options.tone === "danger" && "hover:text-danger",
      options.tone === "run" && "text-run hover:text-run",
      options.tone === "accent" && "text-accent hover:text-accent"
    )
    .children(Icon(h, icons[options.icon], { size: options.size === "sm" ? 14 : 16 }))
}

/** Keyboard shortcut hint, e.g. Kbd(h, "⌘K"). */
export const Kbd = <M>(h: Html.H<M>, keys: string) =>
  h.kbd
    .class(
      "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-sm border border-border px-1",
      "font-sans text-2xs text-fg-subtle"
    )
    .children(keys)

export const Spinner = <M>(h: Html.H<M>, size = 14) =>
  h.span
    .class("spinner inline-block shrink-0 rounded-full border-2 border-fg-subtle/30 border-t-fg-muted")
    .attrs({ role: "progressbar", "aria-label": "Loading", style: `width:${size}px;height:${size}px` })

export const ColorDot = <M>(h: Html.H<M>, color: ColorTag, size = 8) =>
  h.span
    .class(
      "inline-block shrink-0 rounded-full",
      color === "gray" && "bg-tag-gray",
      color === "red" && "bg-tag-red",
      color === "orange" && "bg-tag-orange",
      color === "yellow" && "bg-tag-yellow",
      color === "green" && "bg-tag-green",
      color === "teal" && "bg-tag-teal",
      color === "blue" && "bg-tag-blue",
      color === "purple" && "bg-tag-purple"
    )
    .attrs({ "aria-hidden": "true", style: `width:${size}px;height:${size}px` })

export const Badge = <M>(h: Html.H<M>, tone: "neutral" | "accent" | "warning" | "danger" | "success" = "neutral") =>
  h.span.class(
    "inline-flex h-[18px] items-center gap-1 rounded-sm px-1.5 text-2xs font-medium whitespace-nowrap",
    tone === "neutral" && "bg-bg-muted text-fg-muted",
    tone === "accent" && "bg-accent-soft text-accent",
    tone === "warning" && "bg-warning-soft text-warning",
    tone === "danger" && "bg-danger-soft text-danger",
    tone === "success" && "bg-staged-new text-success"
  )

/** Classes for single-line text inputs. */
export const inputClass =
  "h-7 w-full rounded-md border border-border-strong bg-bg px-2 text-sm text-fg placeholder:text-fg-subtle " +
  "outline-none transition-[border-color,box-shadow] duration-100 focus:border-accent focus:ring-3 " +
  "focus:ring-accent-soft data-invalid:border-danger aria-invalid:border-danger disabled:opacity-50"

/** Classes for a popup list item (menus, selects, palette). */
export const itemClass =
  "flex h-7 cursor-default select-none items-center gap-2 rounded-sm px-2 text-sm outline-none " +
  "data-highlighted:bg-accent data-highlighted:text-accent-fg data-disabled:opacity-45"

/**
 * Classes for a kit dialog's portal. The kit shows the portal in the top
 * layer, but WKWebView can paint it in page order instead, under any later
 * positioned box (a dialog opened from the sidebar went under the workspace).
 * A z-index keeps it on top either way; the top layer ignores it.
 */
export const dialogPortalClass = "z-50"

/** Classes for a popup surface. */
export const popupClass = "material motion-pop rounded-lg p-1 outline-none"

/**
 * The `topLayer` prop for kit menus. Tauri's WKWebView has no Popover API, so
 * the host draws a kit popup in place, but the kit still places it against
 * the viewport unless told otherwise: a menu opened in a tab landed off by the
 * sidebar's width and the tab bar's height, past the window's edge. Drawn in
 * place on purpose, it's placed against its containing block.
 */
export const topLayer = typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.showPopover === "function"

/** An empty state: icon, one line, optional detail and action. */
export const EmptyState = <M, C extends View.Children<M> = readonly []>(
  h: Html.H<M>,
  options: {
    readonly icon: IconName
    readonly title: string
    readonly detail?: string | undefined
    readonly actions?: C | undefined
  }
) =>
  h.div
    .class("flex h-full min-h-40 flex-col items-center justify-center gap-2 p-6 text-center")
    .children(
      h.div.class("mb-1 rounded-lg bg-bg-muted p-2.5 text-fg-subtle").children(
        Icon(h, icons[options.icon], { size: 22 })
      ),
      h.p.class("text-sm font-medium text-fg").children(options.title),
      options.detail !== undefined && h.p.class("max-w-80 text-xs text-fg-muted").children(options.detail),
      options.actions !== undefined && h.div.class("mt-2 flex gap-2").children(options.actions)
    )

export interface ErrorLike {
  readonly kind: ErrorKind
  readonly message: string
  readonly detail: string | null
  readonly hint: string | null
}

/** An error state: what failed, why, what to do, and a way to retry. */
export const ErrorState = <M>(
  h: Html.H<M>,
  options: {
    readonly error: ErrorLike
    readonly retry?: M | undefined
    readonly compact?: boolean
  }
) => {
  const { error } = options
  const advice = error.hint ?? errorAdvice(error.kind)
  return h.div
    .attr("role", "alert")
    .class(
      "flex flex-col gap-1.5",
      options.compact === true ? "p-2" : "h-full min-h-40 items-center justify-center p-6 text-center"
    )
    .children(
      h.div.class("flex items-center gap-1.5 text-sm font-medium text-danger").children(
        Icon(h, icons.warning, { size: 15 }),
        errorTitle(error.kind)
      ),
      h.p.class("selectable max-w-[52ch] text-xs text-fg").children(error.message),
      error.detail !== null && h.p.class("selectable max-w-[52ch] text-xs text-fg-muted").children(error.detail),
      advice !== null && h.p.class("max-w-[52ch] text-xs text-fg-muted").children(advice),
      options.retry !== undefined &&
        Button(h, { size: "sm" }).class(options.compact === true ? "self-start" : "mt-1").on("click", options.retry)
          .children(Icon(h, icons.refresh, { size: 13 }), "Retry")
    )
}

/** A loading placeholder that appears only after a short delay (no flash on fast loads). */
export const Loading = <M>(h: Html.H<M>, label = "Loading…") =>
  h.div
    .class("delayed-reveal flex items-center gap-2 p-3 text-xs text-fg-muted")
    .attr("role", "status")
    .children(Spinner(h, 12), label)

export const formatBytes = (bytes: number | null): string => {
  if (bytes === null) return "—"
  const units = ["B", "kB", "MB", "GB", "TB"]
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

const numberFormat = new Intl.NumberFormat("en-US")

export const formatCount = (count: number): string => numberFormat.format(count)

export const formatDuration = (ms: number): string =>
  ms < 1000 ? `${Math.round(ms)} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s` :
  `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`
