import { Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Schema, type Scope } from "effect"
import type { Project } from "../../domain/Project.ts"
import { ListProjects } from "../../queries/Projects.ts"
import { Backend } from "../../services/Backend.ts"
import { makeMemoryBackend } from "../../services/BackendMemory.ts"
import { DEMO_PROJECT_ID, demoProjects } from "../../services/demoData.ts"
import { FileDialogs } from "../../services/Platform.ts"
import {
  ClearProjectIcon,
  DeleteProject,
  DeleteProjectDialogNoDeps,
  deleteConsequence,
  PickIconFile,
  PreviewProjectIcon,
  ProjectEditorNoDeps,
  SaveProject,
  SetProjectIcon
} from "./ProjectEditor.ts"

const Editor = ProjectEditorNoDeps.pipe(Component.provide(Layer.mergeAll(
  SaveProject.layer,
  SetProjectIcon.layer,
  PreviewProjectIcon.layer,
  ClearProjectIcon.layer,
  PickIconFile.layer,
  ListProjects.layer
)))
const DeleteDialog = DeleteProjectDialogNoDeps.pipe(Component.provide(DeleteProject.layer))

const HostMessage = UiSchema.TaggedEnum({ Reported: { what: Schema.String } })
const HostModel = Schema.Struct({ reported: Schema.Array(Schema.String) })

/** Renders the editor (or the delete dialog) open, and lists what it reported. */
const hostFor = (view: "editor" | "delete", project: Project | null, connectionCount = 0) =>
  Html.component({ name: "Host", model: HostModel, message: HostMessage }).make({
    init: () => ({ reported: [] }),
    update: { Reported: ($, { what }) => $.evolve({ reported: [...$.model.reported, what] }) },
    view: (h, model) =>
      h.div.children(
        view === "editor"
          ? Editor(h, {
            props: { open: true, initialProject: project },
            onEmit: {
              Saved: ({ created, projectId }) => HostMessage.Reported({ what: `saved ${created ? "new" : "existing"} ${projectId}` }),
              RequestedClose: () => HostMessage.Reported({ what: "closed" })
            }
          })
          : DeleteDialog(h, {
            props: { open: true, project, connectionCount },
            onEmit: {
              Deleted: ({ projectId }) => HostMessage.Reported({ what: `deleted ${projectId}` }),
              RequestedClose: () => HostMessage.Reported({ what: "closed" })
            }
          }),
        h.p.children(`reported: ${model.reported.join(", ")}`)
      )
  })

const run = <A, E>(
  memory: ReturnType<typeof makeMemoryBackend>,
  pickedFile: string | null,
  effect: Effect.Effect<A, E, Scope.Scope | TestHost.TestHost | Backend | FileDialogs>
) =>
  effect.pipe(Effect.provide(Layer.mergeAll(
    Layer.succeed(Backend, Backend.of(memory.service)),
    FileDialogs.layerFixed(pickedFile)
  ).pipe(Layer.provideMerge(TestHost.layer()))))

const acme = demoProjects.find((p) => p.id === DEMO_PROJECT_ID)!

describe("ProjectEditor as a Play", () => {
  it.effect("a new project shows the chosen icon at once and stores exactly that icon", () => {
    const memory = makeMemoryBackend()
    return run(memory, "/Users/me/Pictures/shop-logo.png", Effect.gen(function*() {
      const play = yield* HtmlPlay.make(hostFor("editor", null), {})
      yield* play.expect(HtmlLocator.role("heading", { name: "New project" })).toExist()
      yield* play.type(HtmlLocator.label("Name"), "Shop")
      yield* play.click(HtmlLocator.role("button", { name: "Choose file…" }))
      yield* play.expect(Locator.text("From shop-logo.png")).toExist()
      // The preview is the image itself, before the project exists.
      yield* play.expect(Locator.attr("src", /^data:image\//)).toExist()
      yield* play.expect(Locator.attr("data-project-monogram")).toBeAbsent()
      assert.strictEqual(memory.state.projects.size, 2)
      yield* play.click(HtmlLocator.role("button", { name: "Create project" }))
      const shop = Array.from(memory.state.projects.values()).find((p) => p.name === "Shop")
      assert.isDefined(shop)
      assert.deepStrictEqual(shop?.icon?.source, { _tag: "File", fileName: "shop-logo.png" })
      yield* play.expect(Locator.text(`reported: saved new ${shop!.id}`)).toExist()
    }))
  })

  it.effect("shows the backend's duplicate-name error under the name", () => {
    const memory = makeMemoryBackend()
    return run(memory, null, Effect.gen(function*() {
      const play = yield* HtmlPlay.make(hostFor("editor", null), {})
      yield* play.type(HtmlLocator.label("Name"), "acme analytics")
      yield* play.click(HtmlLocator.role("button", { name: "Create project" }))
      yield* play.expect(Locator.text("A project named \"acme analytics\" already exists.")).toExist()
      yield* play.expect(Locator.text("Choose another name.")).toExist()
      yield* play.expect(HtmlLocator.label("Name")).toHaveAttribute("aria-invalid", "true")
      assert.strictEqual(memory.state.projects.size, 2)
      // An empty name never reaches the backend.
      yield* play.type(HtmlLocator.label("Name"), "   ")
      yield* play.click(HtmlLocator.role("button", { name: "Create project" }))
      yield* play.expect(Locator.text("Enter a project name.")).toExist()
    }))
  })

  it.effect("an icon URL that fails shows the error and its hint; the icon stays", () => {
    const memory = makeMemoryBackend()
    return run(memory, null, Effect.gen(function*() {
      const play = yield* HtmlPlay.make(hostFor("editor", acme), {})
      yield* play.expect(HtmlLocator.role("heading", { name: "Edit project" })).toExist()
      yield* play.expect(Locator.text("From https://acme.example/logo.svg")).toExist()
      yield* play.click(HtmlLocator.role("button", { name: "From URL…" }))
      yield* play.type(HtmlLocator.label("Image or website address"), "https://acme.example/not-an-image")
      yield* play.click(HtmlLocator.role("button", { name: "Fetch" }))
      yield* play.expect(Locator.text("That address is a web page, not an image.")).toExist()
      yield* play.expect(Locator.text("Use the address of the image itself: right-click the image and copy its address.")).toExist()
      assert.deepStrictEqual(memory.state.projects.get(DEMO_PROJECT_ID)?.icon, acme.icon)

      // A good address replaces the icon at once, and Remove icon clears it.
      yield* play.type(HtmlLocator.label("Image or website address"), "https://acme.example/new.png")
      yield* play.click(HtmlLocator.role("button", { name: "Fetch" }))
      yield* play.expect(Locator.text("From https://acme.example/new.png")).toExist()
      yield* play.click(HtmlLocator.role("button", { name: "Remove icon" }))
      assert.isNull(memory.state.projects.get(DEMO_PROJECT_ID)?.icon)
      // Renaming keeps the project.
      yield* play.type(HtmlLocator.label("Name"), "Acme")
      yield* play.click(HtmlLocator.role("button", { name: "Save" }))
      yield* play.expect(Locator.text(`reported: saved existing ${DEMO_PROJECT_ID}`)).toExist()
      assert.strictEqual(memory.state.projects.get(DEMO_PROJECT_ID)?.name, "Acme")
    }))
  })

  it.effect("a new project's icon that can't be used fails at once, before anything is created", () => {
    const memory = makeMemoryBackend()
    return run(memory, "/tmp/not-an-image.txt", Effect.gen(function*() {
      const play = yield* HtmlPlay.make(hostFor("editor", null), {})
      yield* play.type(HtmlLocator.label("Name"), "Side")
      yield* play.click(HtmlLocator.role("button", { name: "Choose file…" }))
      yield* play.expect(Locator.text("That address is a web page, not an image.")).toExist()
      assert.strictEqual(memory.state.projects.size, 2)
      // A URL previews too, and its error shows under the field.
      yield* play.click(HtmlLocator.role("button", { name: "From URL…" }))
      yield* play.type(HtmlLocator.label("Image or website address"), "https://example.com/not-an-image")
      yield* play.click(HtmlLocator.role("button", { name: "Fetch" }))
      yield* play.expect(HtmlLocator.label("Image or website address")).toHaveAttribute("aria-invalid", "true")
      yield* play.type(HtmlLocator.label("Image or website address"), "https://example.com/logo.png")
      yield* play.click(HtmlLocator.role("button", { name: "Fetch" }))
      yield* play.expect(Locator.text("From https://example.com/logo.png")).toExist()
      yield* play.click(HtmlLocator.role("button", { name: "Create project" }))
      const side = Array.from(memory.state.projects.values()).find((p) => p.name === "Side")
      assert.deepStrictEqual(side?.icon?.source, { _tag: "Url", url: "https://example.com/logo.png" })
      yield* play.expect(Locator.text(`reported: saved new ${side!.id}`)).toExist()
    }))
  })
})

describe("DeleteProjectDialog as a Play", () => {
  it("says what goes with the project", () => {
    assert.strictEqual(deleteConsequence(2), "Its 2 connections and their saved passwords will be deleted. This can't be undone.")
    assert.strictEqual(deleteConsequence(1), "Its 1 connection and its saved password will be deleted. This can't be undone.")
    assert.strictEqual(deleteConsequence(0), "It has no connections. This can't be undone.")
  })

  it.effect("shows the connection count and deletes the project with its connections", () => {
    const memory = makeMemoryBackend()
    return run(memory, null, Effect.gen(function*() {
      const play = yield* HtmlPlay.make(hostFor("delete", acme, 2), {})
      yield* play.expect(HtmlLocator.role("heading", { name: "Delete “Acme Analytics”?" })).toExist()
      yield* play.expect(Locator.text("Its 2 connections and their saved passwords will be deleted. This can't be undone.")).toExist()
      yield* play.click(HtmlLocator.role("button", { name: "Delete project" }))
      yield* play.expect(Locator.text(`reported: deleted ${DEMO_PROJECT_ID}`)).toExist()
      assert.isFalse(memory.state.projects.has(DEMO_PROJECT_ID))
      assert.isFalse(Array.from(memory.state.profiles.values()).some((p) => p.projectId === DEMO_PROJECT_ID))
      assert.isFalse(memory.state.secrets.has("demo-analytics"))
    }))
  })

  it.effect("shows the backend's refusal", () => {
    const memory = makeMemoryBackend({ projects: [demoProjects[0]!] })
    return run(memory, null, Effect.gen(function*() {
      const play = yield* HtmlPlay.make(hostFor("delete", demoProjects[0]!, 1), {})
      yield* play.click(HtmlLocator.role("button", { name: "Delete project" }))
      yield* play.expect(Locator.text("The last project can't be deleted.")).toExist()
    }))
  })
})
