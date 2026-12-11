/**
 * A project's icon: its image (a `data:` URL, PNG or SVG, shown through
 * `<img>` so an SVG's scripts never run), or a monogram tile with the first
 * letter of its name. Decorative: the name is always shown next to it.
 */
import type { Html } from "effect/ui/html"
import { monogram } from "../domain/Project.ts"

export interface ProjectIconOptions {
  /** Side in px; 20 when omitted. */
  readonly size?: number
}

export const ProjectIcon = <M>(
  h: Html.H<M>,
  project: { readonly name: string; readonly icon: { readonly dataUrl: string } | null },
  options: ProjectIconOptions = {}
) => {
  const size = options.size ?? 20
  const box = `width:${size}px;height:${size}px;border-radius:${Math.max(3, Math.round(size / 5))}px`
  return project.icon === null
    ? h.span
      .class("inline-flex shrink-0 select-none items-center justify-center bg-bg-muted font-semibold leading-none text-fg-muted")
      .attrs({ "aria-hidden": "true", "data-project-monogram": "", style: `${box};font-size:${Math.round(size * 0.55)}px` })
      .children(monogram(project.name))
    : h.img
      .class("inline-block shrink-0 select-none object-contain")
      .attrs({ src: project.icon.dataUrl, alt: "", draggable: "false", style: box })
}
