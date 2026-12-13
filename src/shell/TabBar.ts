/**
 * The workspace tab strip, which doubles as the window's title bar (the
 * macOS overlay title bar puts the traffic lights over its left end when
 * the sidebar is hidden).
 */
import type { Html } from "effect/ui/html"
import { Icon } from "../components/Icon.ts"
import { type IconName, icons } from "../components/icons.ts"
import { ColorDot, IconButton, Spinner } from "../components/ui.ts"
import type { ColorTag } from "../domain/Connection.ts"
import { type Theme, tabTitle, type WorkspaceTab } from "../domain/Workspace.ts"
import { objectIcon } from "../features/explorer/tree.ts"

const tabIcon = (tab: WorkspaceTab): IconName =>
  tab._tag === "Console" ? "console" : tab._tag === "Diagram" ? "foreignKey" : tab._tag === "Structure" ? "structure" : objectIcon(tab.kind)

const nextTheme: Record<Theme, Theme> = { system: "light", light: "dark", dark: "system" }
const themeIcon: Record<Theme, IconName> = { system: "systemTheme", light: "light", dark: "dark" }
const themeLabel: Record<Theme, string> = {
  system: "Theme: follows the system",
  light: "Theme: light",
  dark: "Theme: dark"
}

export const TabBar = <M>(h: Html.H<M>, options: {
  readonly tabs: ReadonlyArray<WorkspaceTab>
  readonly activeTabId: string | null
  readonly sidebarVisible: boolean
  readonly queriesVisible: boolean
  readonly running: Readonly<Record<string, unknown>>
  readonly environmentOf: (connectionId: string) => string | undefined
  readonly colorOf: (connectionId: string) => ColorTag | null
  readonly onSelect: (id: string) => M
  readonly onClose: (id: string) => M
  readonly onToggleSidebar: M
  readonly onToggleQueries: M
  readonly onNewConsole: M
  readonly onOpenPalette: M
  readonly onSettings: M
  readonly theme: Theme
  readonly onPickTheme: (theme: Theme) => M
}) =>
  h.div
    .class("col-span-2 flex min-w-0 items-stretch border-b border-border bg-bg-subtle", !options.sidebarVisible && "pl-[78px]")
    .attr("data-tauri-drag-region", "")
    .children(
      h.div.class("flex items-center px-1.5").children(
        IconButton(h, {
          icon: "sidebar",
          label: options.sidebarVisible ? "Hide sidebar" : "Show sidebar",
          shortcut: "⌘B",
          size: "sm"
        }).on("click", options.onToggleSidebar)
      ),
      h.div
        .class("flex min-w-0 items-stretch overflow-x-auto [scrollbar-width:none]")
        .attrs({ role: "tablist", "aria-label": "Open tabs" })
        .children(options.tabs.map((tab) => {
          const active = tab.id === options.activeTabId
          const environment = options.environmentOf(tab.connectionId)
          const color = options.colorOf(tab.connectionId)
          const running = tab.id in options.running
          const title = tabTitle(tab)
          return h.div.key(tab.id).class(
            "group relative flex min-w-[120px] max-w-[220px] items-center border-r border-border",
            active ? "bg-bg text-fg" : "text-fg-muted hover:bg-bg-hover hover:text-fg"
          ).children(
            active && h.span.class("absolute inset-x-0 top-0 h-[2px] bg-accent").attr("aria-hidden", "true"),
            h.button
              .class("flex h-full min-w-0 flex-1 items-center gap-1.5 pl-3 pr-1 text-left text-xs outline-offset-[-2px]")
              .attrs({
                type: "button",
                role: "tab",
                id: h.id("tab", tab.id),
                "aria-selected": active ? "true" : "false",
                "aria-controls": h.id("panel", tab.id),
                title: tab._tag === "Console" || tab._tag === "Diagram" ? `${title} · ${tab.database}` : `${tab.schema}.${tab.name} · ${tab.database}`,
                tabindex: active ? "0" : "-1"
              })
              .on("click", options.onSelect(tab.id))
              .on("mousedown", ({ button }) => button === 1 ? options.onClose(tab.id) : undefined)
              .children(
                running ? Spinner(h, 11) : Icon(h, icons[tabIcon(tab)], { size: 13, class: active ? "text-accent" : "" }),
                environment && h.span.class("max-w-24 shrink-0 truncate rounded bg-bg-subtle px-1 text-2xs",
                  environment.toLowerCase() === "production" && "text-danger").attr("title", environment).children(environment),
                color !== null && ColorDot(h, color, 6),
                h.span.class("truncate", tab._tag === "Structure" && "italic").children(title)
              ),
            h.button
              .class(
                "mr-1 flex size-5 shrink-0 items-center justify-center rounded-sm text-fg-subtle hover:bg-bg-active hover:text-fg",
                active ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
              )
              .attrs({ type: "button", "aria-label": `Close ${title}`, tabindex: "-1" })
              .on("click", options.onClose(tab.id))
              .children(Icon(h, icons.close, { size: 12 }))
          )
        })),
      h.div.class("min-w-6 flex-1").attr("data-tauri-drag-region", ""),
      h.div.class("flex items-center gap-0.5 px-1.5").children(
        IconButton(h, { icon: "newConsole", label: "New console", shortcut: "⌘T", size: "sm", tooltipSide: "left" }).on("click", options.onNewConsole),
        IconButton(h, {
          icon: "queries", label: options.queriesVisible ? "Hide queries" : "Show queries",
          active: options.queriesVisible, size: "sm", tooltipSide: "left"
        }).attr("aria-expanded", options.queriesVisible ? "true" : "false").on("click", options.onToggleQueries),
        IconButton(h, { icon: "search", label: "Search", shortcut: "⌘K", size: "sm", tooltipSide: "left" }).on("click", options.onOpenPalette),
        IconButton(h, { icon: "tuning", label: "Settings", size: "sm", tooltipSide: "left" }).on("click", options.onSettings),
        IconButton(h, { icon: themeIcon[options.theme], label: themeLabel[options.theme], size: "sm", tooltipSide: "left" })
          .on("click", options.onPickTheme(nextTheme[options.theme]))
      )
    )
