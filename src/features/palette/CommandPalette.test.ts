import { Story } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import type { SessionInfo } from "../../domain/Connection.ts"
import { DEFAULT_PROJECT_ID } from "../../domain/Project.ts"
import { DEMO_PROJECT_ID, demoProfiles, demoProjects } from "../../services/demoData.ts"
import { CommandPaletteEvents, CommandPaletteMessage, CommandPaletteNoDeps, score } from "./CommandPalette.ts"

const session: SessionInfo = { sessionId: "s1", connectionId: "demo-local", database: "sample", serverVersion: "16", user: "u", readOnly: false }
const catalog = {
  defaultSchema: "public",
  schemas: [
    { name: "public", objects: [{ name: "users", kind: "table" as const, columns: [] }, { name: "user_stats", kind: "view" as const, columns: [] }] },
    { name: "sales", objects: [{ name: "orders", kind: "table" as const, columns: [] }] }
  ]
}
const tab = { _tag: "Console" as const, id: "console:1", connectionId: "demo-local", database: "sample", title: "Console 1", sql: "" }
const props = { queries: [{ name: "Quarterly report", id: "q", folder: "" }], open: true, activeProjectId: DEFAULT_PROJECT_ID, tabs: [tab], expanded: [], activeTabId: null }

describe("score", () => {
  it("ranks a prefix over a substring over a subsequence, and rejects non-matches", () => {
    assert.isAbove(score("orders", "ord"), score("old_orders", "ord"))
    assert.isAbove(score("old_orders", "ord"), score("o_r_d", "ord"))
    assert.isAtLeast(score("o_r_d", "ord"), 0)
    assert.strictEqual(score("users", "xyz"), -1)
  })
})

describe("CommandPalette story", () => {
  const start = () =>
    Effect.map(Story.make(CommandPaletteNoDeps, props), (s) =>
      s.loaded("connections", demoProfiles)
        .loaded("projects", demoProjects)
        .loaded("sessions", { connectionId: "demo-local", database: "sample" }, session)
        .loaded("catalogs", { sessionId: "s1", revision: 0 }, catalog))

  it.effect("finds a saved query by name", () =>
    Effect.gen(function*() {
      const s = yield* start()
      s.send(CommandPaletteMessage.UpdatedQuery({ value: "quarterly" }))
        .send(CommandPaletteMessage.PressedKey({ key: "Enter", shift: false }))
        .emitted(CommandPaletteEvents.Picked({ action: { _tag: "SavedQuery", id: "q" } }))
    }))

  it.effect("opens the best match, or its structure with Shift+Enter", () =>
    Effect.gen(function*() {
      const s = yield* start()
      const target = { connectionId: "demo-local", database: "sample", schema: "sales", name: "orders", kind: "table" as const, signature: null }
      s.send(CommandPaletteMessage.UpdatedQuery({ value: "ordrs" }))
        .send(CommandPaletteMessage.PressedKey({ key: "Enter", shift: false }))
        .emitted(CommandPaletteEvents.Picked({ action: { _tag: "OpenObject", target, view: "data" } }))
      s.send(CommandPaletteMessage.UpdatedQuery({ value: "orders" }))
        .send(CommandPaletteMessage.PressedKey({ key: "Enter", shift: true }))
        .emitted(CommandPaletteEvents.Picked({ action: { _tag: "OpenObject", target, view: "structure" } }))
    }))

  it.effect("switches to an open tab and runs actions", () =>
    Effect.gen(function*() {
      const s = yield* start()
      s.send(CommandPaletteMessage.UpdatedQuery({ value: "console 1" }))
        .send(CommandPaletteMessage.PressedKey({ key: "Enter", shift: false }))
        .emitted(CommandPaletteEvents.Picked({ action: { _tag: "SwitchTab", tabId: "console:1" } }))
        .send(CommandPaletteMessage.UpdatedQuery({ value: "theme: dark" }))
        .send(CommandPaletteMessage.PressedKey({ key: "Enter", shift: false }))
        .emitted(CommandPaletteEvents.Picked({ action: { _tag: "SetTheme", theme: "dark" } }))
    }))

  it.effect("switches project, and offers only the active project's connections", () =>
    Effect.gen(function*() {
      const s = yield* start()
      s.send(CommandPaletteMessage.UpdatedQuery({ value: "switch to project" }))
        .send(CommandPaletteMessage.PressedKey({ key: "Enter", shift: false }))
        .emitted(CommandPaletteEvents.Picked({ action: { _tag: "SwitchProject", projectId: DEMO_PROJECT_ID } }))
      // "Analytics replica" is in the demo project, not the active Default project: Enter
      // finds nothing to pick (an emitted event left unacknowledged would fail the next step).
      s.send(CommandPaletteMessage.UpdatedQuery({ value: "edit analytics replica" }))
        .send(CommandPaletteMessage.PressedKey({ key: "Enter", shift: false }))
        .send(CommandPaletteMessage.UpdatedQuery({ value: "" }))
      s.send(CommandPaletteMessage.UpdatedQuery({ value: "edit local dev" }))
        .send(CommandPaletteMessage.PressedKey({ key: "Enter", shift: false }))
        .emitted(CommandPaletteEvents.Picked({ action: { _tag: "EditConnection", connectionId: "demo-local" } }))
    }))
})
