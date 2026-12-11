/**
 * The project switcher at the top of the sidebar: the active project's icon
 * and name, and a menu that lists every project (icon, name, connection
 * count, a check on the active one), then New, Edit and Delete project. The
 * App owns which project is active and the dialogs: the menu only asks.
 */
import { Menu } from "effect/ui/kit"
import { Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Layer, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Icon } from "../../components/Icon.ts"
import { icons } from "../../components/icons.ts"
import { itemClass, popupClass, topLayer } from "../../components/ui.ts"
import { ProjectIcon } from "../../components/ProjectIcon.ts"
import type { Project } from "../../domain/Project.ts"
import { ListConnections } from "../../queries/Connections.ts"
import { ListProjects } from "../../queries/Projects.ts"

export const ProjectSwitcherMessage = UiSchema.TaggedEnum({
  RequestedOpenMenu: {},
  RequestedCloseMenu: {},
  PickedMenuItem: { value: Schema.String }
})

export const ProjectSwitcherEvents = UiSchema.TaggedEnum({
  Picked: { projectId: Schema.String },
  RequestedNewProject: {},
  RequestedEditProject: {},
  RequestedDeleteProject: {}
})

/** The menu's action items, after the projects. */
const NEW = "action:new"
const EDIT = "action:edit"
const DELETE = "action:delete"

/** Why "Delete project…" is off when there is a single project. */
export const lastProjectReason = "The only project can't be deleted"


export const ProjectSwitcherProps = Schema.Struct({ activeProjectId: Schema.String })

const ProjectSwitcherModel = Schema.Struct({ open: Schema.Boolean })

/** "1 connection", "3 connections". */
export const connectionCount = (count: number): string => `${count} ${count === 1 ? "connection" : "connections"}`

export const ProjectSwitcherNoDeps = Html.component({
  name: "ProjectSwitcher",
  props: ProjectSwitcherProps,
  model: ProjectSwitcherModel,
  message: ProjectSwitcherMessage,
  events: ProjectSwitcherEvents,
  queries: {
    projects: { query: ListProjects, args: () => ({}) },
    connections: { query: ListConnections, args: () => ({}) }
  }
}).make({
  init: () => ({ open: false }),
  update: {
    RequestedOpenMenu: ($) => $.evolve({ open: true }),
    RequestedCloseMenu: ($) => $.evolve({ open: false }),
    PickedMenuItem: ($, { value }) => {
      const closed = $.evolve({ open: false })
      switch (value) {
        case NEW:
          return closed.emit(ProjectSwitcherEvents.RequestedNewProject())
        case EDIT:
          return closed.emit(ProjectSwitcherEvents.RequestedEditProject())
        case DELETE:
          return closed.emit(ProjectSwitcherEvents.RequestedDeleteProject())
        default:
          return value === $.props.activeProjectId ? closed : closed.emit(ProjectSwitcherEvents.Picked({ projectId: value }))
      }
    }
  },
  view: (h, model) => {
    const projects: ReadonlyArray<Project> = AsyncResult.isSuccess(h.queries.projects) ? h.queries.projects.value : []
    const connections = AsyncResult.isSuccess(h.queries.connections) ? h.queries.connections.value : []
    const active = projects.find((p) => p.id === h.props.activeProjectId) ?? null
    const countOf = (projectId: string) => connections.filter((c) => c.projectId === projectId).length
    const lastOne = projects.length <= 1
    const items = [
      ...projects.map((p) => ({ value: p.id, label: p.name, checked: p.id === h.props.activeProjectId })),
      { value: NEW, label: "New project…" },
      { value: EDIT, label: "Edit project…", disabled: active === null },
      { value: DELETE, label: "Delete project…", disabled: lastOne || active === null }
    ]
    const actionClass = (danger: boolean) => [itemClass, danger && "text-danger data-highlighted:text-accent-fg"]
    return h.div.class("shrink-0 px-2 pb-1").children(
      Menu(h, {
        props: { open: model.open, items, topLayer },
        onEmit: {
          RequestedOpen: () => ProjectSwitcherMessage.RequestedOpenMenu(),
          RequestedClose: () => ProjectSwitcherMessage.RequestedCloseMenu(),
          Picked: ({ value }) => ProjectSwitcherMessage.PickedMenuItem({ value }),
          Highlighted: () => undefined,
          RequestedQuery: () => undefined,
          Settled: () => undefined
        },
        view: (projectMenu) =>
          h.div.class("contents").children(
            projectMenu.trigger({
              element: h.button
                .class(
                  "pressable flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-left text-sm font-medium text-fg",
                  "hover:bg-bg-hover data-popup-open:bg-bg-active focus-visible:outline-2 focus-visible:outline-accent"
                )
                .attrs({ type: "button", "aria-label": active === null ? "Projects" : `Project: ${active.name}. Switch project` })
            }).children(
              active === null
                ? h.span.class("size-5 shrink-0 rounded-[4px] bg-bg-muted").attr("aria-hidden", "true")
                : ProjectIcon(h, active, { size: 20 }),
              h.span.class("min-w-0 flex-1 truncate").children(active?.name ?? "Projects"),
              h.span.class("shrink-0 text-fg-subtle").children(Icon(h, icons.chevronDown, { size: 14 }))
            ),
            projectMenu.positioner(h.div.class("z-50 outline-none")).children(
              projectMenu.popup(h.div.class(popupClass, "w-[max(var(--anchor-width),16rem)] max-w-80")).children(
                projectMenu.radioGroup(h.div.attr("aria-label", "Projects")).children(
                  projects.map((project) =>
                    projectMenu.radioItem({
                      element: h.div.class(itemClass, "h-8"),
                      value: project.id,
                      closeOnClick: true
                    }).children(
                      ProjectIcon(h, project, { size: 18 }),
                      h.span.class("min-w-0 flex-1 truncate").children(project.name),
                      h.span.class("shrink-0 text-2xs tabular-nums opacity-70").children(connectionCount(countOf(project.id))),
                      h.span.class("flex w-4 shrink-0 justify-center").children(
                        projectMenu.radioItemIndicator({ element: h.span.class("inline-flex"), value: project.id })
                          ?.children(Icon(h, icons.checkMark, { size: 14 })) ?? null
                      )
                    )
                  )
                ),
                projectMenu.separator(h.div.class("mx-2 my-1 h-px bg-border")),
                projectMenu.item({ element: h.div.class(...actionClass(false)), value: NEW }).children(
                  Icon(h, icons.add, { size: 14 }),
                  "New project…"
                ),
                projectMenu.item({ element: h.div.class(...actionClass(false)), value: EDIT }).children(
                  Icon(h, icons.edit, { size: 14 }),
                  "Edit project…"
                ),
                projectMenu.item({
                  element: h.div.class(...actionClass(!lastOne), lastOne && "h-auto py-1").attr("title", lastOne ? lastProjectReason : undefined),
                  value: DELETE
                }).children(
                  Icon(h, icons.delete, { size: 14 }),
                  h.span.class("flex flex-col").children(
                    "Delete project…",
                    lastOne && h.span.class("text-2xs text-fg-subtle").children(lastProjectReason)
                  )
                )
              )
            )
          )
      })
    )
  }
})

export const ProjectSwitcher = ProjectSwitcherNoDeps.pipe(
  Component.provide(Layer.mergeAll(ListProjects.layer, ListConnections.layer))
)
