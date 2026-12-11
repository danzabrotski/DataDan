/**
 * Renders a Solar icon (from unplugin-icons, compiled to data by
 * build/solarIconCompiler.ts) with Effect UI's SVG builders. Icons are
 * decorative by default (`aria-hidden`); pass `label` for a standalone one.
 */
import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"

export interface IconNode {
  readonly tag: string
  readonly attrs: Readonly<Record<string, string>>
  readonly children: ReadonlyArray<IconNode>
}

export interface IconData {
  readonly name: string
  readonly viewBox: string
  readonly nodes: ReadonlyArray<IconNode>
}

export interface IconOptions {
  /** Size in px; 16 when omitted. */
  readonly size?: number | undefined
  readonly class?: string | undefined
  /** An accessible name, for an icon that stands alone. */
  readonly label?: string | undefined
}

const shape = <M>(h: Html.H<M>, node: IconNode): View.Content<M> | null => {
  const attrs = node.attrs
  switch (node.tag) {
    case "path":
      return h.path.attrs(attrs)
    case "circle":
      return h.circle.attrs(attrs)
    case "rect":
      return h.rect.attrs(attrs)
    case "ellipse":
      return h.ellipse.attrs(attrs)
    case "line":
      return h.line.attrs(attrs)
    case "polyline":
      return h.polyline.attrs(attrs)
    case "polygon":
      return h.polygon.attrs(attrs)
    case "g":
      return h.g.attrs(attrs).children(node.children.map((child) => shape(h, child)))
    default:
      return null
  }
}

export const Icon = <M>(h: Html.H<M>, icon: IconData, options: IconOptions = {}) => {
  const size = String(options.size ?? 16)
  const attrs: Record<string, string> = {
    viewBox: icon.viewBox,
    width: size,
    height: size,
    focusable: "false",
    "data-icon": icon.name,
    ...(options.label === undefined ? { "aria-hidden": "true" } : { role: "img", "aria-label": options.label })
  }
  return h.svg
    .class("shrink-0", options.class)
    .attrs(attrs)
    .children(icon.nodes.map((node) => shape(h, node)))
}
