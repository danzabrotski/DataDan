import { Component } from "effect/ui"
import { HtmlScene } from "effect/ui/html/testing"
import { Locator, Story } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { AppMessage, AppNoDeps, CloseConsoleConnection, LoadWorkspace, SaveWorkspace } from "./App.ts"
import { demoProfiles } from "./services/demoData.ts"

const target = { connectionId: "demo-local", database: "sample", schema: "public", name: "users", kind: "table" as const, signature: null }

const start = () =>
  Effect.map(Story.make(AppNoDeps, {}), (s) =>
    s.keepPending("connections").subscription("loadWorkspace", AppMessage.NeededWorkspace()).resolve(LoadWorkspace, AppMessage.CompletedLoadWorkspace({ state: null })).loaded("connections", demoProfiles))

describe("App story", () => {
  it.effect("loads the workspace while it isn't loaded, so a hot reload that interrupts the load starts it again", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(AppNoDeps, {})
      // Nothing runs from init; the subscription asks for the workspace instead.
      assert.include(s.subscriptions, "loadWorkspace")
      s.keepPending("connections").subscription("loadWorkspace", AppMessage.NeededWorkspace()).expectExact(LoadWorkspace)
      s.resolve(LoadWorkspace, AppMessage.CompletedLoadWorkspace({ state: null })).loaded("connections", demoProfiles)
      assert.isTrue(s.model.loaded)
      assert.notInclude(s.subscriptions, "loadWorkspace")
    }))

  it.effect("opens objects as tabs, saves the workspace, and focuses a tab already open", () =>
    Effect.gen(function*() {
      const s = yield* start()
      s.send(AppMessage.RequestedOpenObjectExplorer({ target, view: "data", where: "" }))
        .keepPending("activeSession")
        .expectExact(SaveWorkspace)
      assert.deepStrictEqual(s.model.tabs.map((t) => t.id), ["data:demo-local:sample:public.users"])
      s.send(AppMessage.RequestedOpenObjectExplorer({ target, view: "structure", where: "" }))
        .send(AppMessage.RequestedOpenObjectExplorer({ target, view: "data", where: "" }))
      assert.strictEqual(s.model.tabs.length, 2)
      assert.strictEqual(s.model.activeTabId, "data:demo-local:sample:public.users")
      // Saving waits for the workspace to hold still (`switch`), so only the last save is left.
      s.resolve(SaveWorkspace, Component.noop)
    }))

  it.effect("opens the palette with ⌘K and a console with ⌘T, and closing a console releases its connection", () =>
    Effect.gen(function*() {
      const s = yield* start()
      s.send(AppMessage.PressedShortcut({ shortcut: "palette" }))
      assert.isTrue(s.model.paletteOpen)
      s.send(AppMessage.RequestedClosePalette())
        .send(AppMessage.PressedShortcut({ shortcut: "newConsole" }))
        .keepPending("activeSession")
      assert.deepStrictEqual(s.model.tabs.map((t) => t._tag), ["Console"])
      s.send(AppMessage.PressedShortcut({ shortcut: "closeTab" }))
      assert.lengthOf(s.model.tabs, 0)
      s.expectExact(SaveWorkspace, CloseConsoleConnection)
        .resolve(CloseConsoleConnection, Component.noop)
        .resolve(SaveWorkspace, Component.noop)
    }))

  it.effect("restores a saved workspace and clamps the sidebar width", () =>
    Effect.gen(function*() {
      const s = yield* Story.make(AppNoDeps, {})
      s.keepPending("connections").subscription("loadWorkspace", AppMessage.NeededWorkspace()).resolve(LoadWorkspace, AppMessage.CompletedLoadWorkspace({
        state: {
          version: 1,
          tabs: [{ _tag: "Console", id: "console:3", connectionId: "demo-local", database: "sample", title: "Console 3", sql: "select 1" }],
          activeTabId: "console:3",
          sidebarWidth: 9999,
          sidebarVisible: false,
          theme: "dark",
          expanded: []
        }
      }))
        .loaded("connections", demoProfiles)
        .keepPending("activeSession")
      assert.strictEqual(s.model.sidebarWidth, 520)
      assert.strictEqual(s.model.theme, "dark")
      assert.isTrue(s.model.loaded)
    }))

  it.effect("tracks a running console query for the status bar and cancels it", () =>
    Effect.gen(function*() {
      const s = yield* start()
      s.send(AppMessage.StartedQueryConsole({ tabId: "console:1", queryId: "q1", label: "select pg_sleep(9)" }))
        .send(AppMessage.Ticked({ tabId: "console:1", elapsedMs: 1200 }))
      assert.strictEqual(s.model.running["console:1"]?.elapsedMs, 1200)
      assert.isTrue(s.subscriptions.some((key) => key.startsWith("timer") && key.includes("q1")))
      s.send(AppMessage.FinishedQueryConsole({ tabId: "console:1" }))
      assert.deepStrictEqual(s.model.running, {})
    }))
})

describe("App scene", () => {
  it.effect("shows the welcome screen with the shortcut list", () =>
    Effect.gen(function*() {
      const s = yield* HtmlScene.make(AppNoDeps, {})
      s.keepPending("connections").subscription("loadWorkspace", AppMessage.NeededWorkspace()).resolve(LoadWorkspace, AppMessage.CompletedLoadWorkspace({ state: null }))
        .loaded("connections", demoProfiles)
        .expect(Locator.text("DataDan")).toExist()
        .expect(Locator.text("Search objects and actions")).toExist()
    }))
})
