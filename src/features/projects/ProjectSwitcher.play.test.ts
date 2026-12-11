import { Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, it } from "@effect/vitest"
import { Effect, Layer, Schema, type Scope } from "effect"
import { DEFAULT_PROJECT_ID } from "../../domain/Project.ts"
import { ListConnections } from "../../queries/Connections.ts"
import { ListProjects } from "../../queries/Projects.ts"
import { Backend } from "../../services/Backend.ts"
import { makeMemoryBackend } from "../../services/BackendMemory.ts"
import { DEMO_PROJECT_ID, demoProjects } from "../../services/demoData.ts"
import { lastProjectReason, ProjectSwitcherNoDeps } from "./ProjectSwitcher.ts"

const Switcher = ProjectSwitcherNoDeps.pipe(Component.provide(Layer.mergeAll(ListProjects.layer, ListConnections.layer)))

const HostMessage = UiSchema.TaggedEnum({ PickedProject: { projectId: Schema.String }, Requested: { what: Schema.String } })

/** Owns the active project, as the App does. */
const Host = Html.component({ name: "Host", model: Schema.Struct({ active: Schema.String, requested: Schema.String }), message: HostMessage }).make({
  init: () => ({ active: DEFAULT_PROJECT_ID, requested: "" }),
  update: {
    PickedProject: ($, { projectId }) => $.evolve({ active: projectId }),
    Requested: ($, { what }) => $.evolve({ requested: what })
  },
  view: (h, model) =>
    h.div.children(
      Switcher(h, {
        props: { activeProjectId: model.active },
        onEmit: {
          Picked: ({ projectId }) => HostMessage.PickedProject({ projectId }),
          RequestedNewProject: () => HostMessage.Requested({ what: "new" }),
          RequestedEditProject: () => HostMessage.Requested({ what: "edit" }),
          RequestedDeleteProject: () => HostMessage.Requested({ what: "delete" })
        }
      }),
      h.p.attr("data-testid", "active").children(`active: ${model.active}`),
      h.p.children(`requested: ${model.requested}`)
    )
})

const provide = <A, E>(effect: Effect.Effect<A, E, Scope.Scope | TestHost.TestHost | Backend>) =>
  effect.pipe(Effect.provide(Layer.succeed(Backend, Backend.of(makeMemoryBackend().service)).pipe(Layer.provideMerge(TestHost.layer()))))

const trigger = HtmlLocator.role("button", { name: "Project: Default project. Switch project" })

describe("ProjectSwitcher as a Play", () => {
  it.effect("asks for the project dialogs; Delete is off, with the reason, for the last project", () =>
    Effect.gen(function*() {
      const memory = makeMemoryBackend()
      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Host, {})
        yield* play.click(trigger)
        yield* play.click(HtmlLocator.role("menuitem", { name: /New project/ }))
        yield* play.expect(Locator.text("requested: new")).toExist()
        yield* play.click(trigger)
        yield* play.click(HtmlLocator.role("menuitem", { name: /Delete project/ }))
        yield* play.expect(Locator.text("requested: delete")).toExist()
      }).pipe(Effect.provide(Layer.succeed(Backend, Backend.of(memory.service)).pipe(Layer.provideMerge(TestHost.layer()))))

      const single = makeMemoryBackend({ projects: [demoProjects[0]!] })
      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Host, {})
        yield* play.click(trigger)
        yield* play.expect(HtmlLocator.role("menuitem", { name: /Delete project/ })).toHaveAttribute("aria-disabled", "true")
        yield* play.expect(Locator.text(lastProjectReason)).toExist()
        yield* play.click(HtmlLocator.role("menuitem", { name: /Delete project/ }))
        yield* play.expect(Locator.text("requested: ")).toExist()
      }).pipe(Effect.provide(Layer.succeed(Backend, Backend.of(single.service)).pipe(Layer.provideMerge(TestHost.layer()))))
    }))

  it.effect("shows the active project and lists every project with its connection count", () =>
    provide(Effect.gen(function*() {
      const play = yield* HtmlPlay.make(Host, {})
      yield* play.expect(trigger).toExist()
      yield* play.click(trigger)
      yield* play.expect(HtmlLocator.role("menuitemradio", { name: /Default project/ })).toHaveAttribute("aria-checked", "true")
      yield* play.expect(HtmlLocator.role("menuitemradio", { name: /Acme Analytics/ })).toHaveAttribute("aria-checked", "false")
      yield* play.expect(Locator.text("2 connections")).toExist()
      yield* play.expect(Locator.text("1 connection")).toExist()
      yield* play.click(HtmlLocator.role("menuitemradio", { name: /Acme Analytics/ }))
      yield* play.expect(Locator.text(`active: ${DEMO_PROJECT_ID}`)).toExist()
      yield* play.expect(HtmlLocator.role("button", { name: "Project: Acme Analytics. Switch project" })).toExist()
    })))

  // Focus itself moves in the kit's DOM mount, which TestHost records but doesn't run:
  // that focus lands on the item and returns to the trigger is checked in a browser.
  it.effect("works from the keyboard: arrows open it, arrows and Enter pick, Esc closes", () =>
    provide(Effect.gen(function*() {
      const play = yield* HtmlPlay.make(Host, {})
      yield* play.focus(trigger)
      yield* play.keydown(trigger, "ArrowDown")
      yield* play.expect(HtmlLocator.role("menu")).toExist()
      yield* play.expect(HtmlLocator.role("menuitemradio", { name: /Default project/ })).toHaveAttribute("data-highlighted", "")
      yield* play.keydown(HtmlLocator.role("menuitemradio", { name: /Default project/ }), "Escape")
      yield* play.expect(HtmlLocator.role("menu")).toBeAbsent()

      // (Enter and Space on a button arrive as a click, which the first test covers.)
      // ArrowUp opens on the last item.
      yield* play.keydown(trigger, "ArrowUp")
      yield* play.expect(HtmlLocator.role("menuitem", { name: /Delete project/ })).toHaveAttribute("data-highlighted", "")
      yield* play.keydown(HtmlLocator.role("menuitem", { name: /Delete project/ }), "Home")
      yield* play.expect(HtmlLocator.role("menuitemradio", { name: /Default project/ })).toHaveAttribute("data-highlighted", "")
      yield* play.keydown(HtmlLocator.role("menuitemradio", { name: /Default project/ }), "ArrowDown")
      yield* play.expect(HtmlLocator.role("menuitemradio", { name: /Acme Analytics/ })).toHaveAttribute("data-highlighted", "")
      yield* play.keydown(HtmlLocator.role("menuitemradio", { name: /Acme Analytics/ }), "Enter")
      yield* play.expect(Locator.text(`active: ${DEMO_PROJECT_ID}`)).toExist()
      yield* play.expect(HtmlLocator.role("menu")).toBeAbsent()
      yield* play.expect(HtmlLocator.role("button", { name: "Project: Acme Analytics. Switch project" })).toExist()
    })))
})
