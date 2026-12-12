import { ToastProvider } from "effect/ui/kit"
import { Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Schema, type Scope } from "effect"
import { TestClock } from "effect/testing"
import { GetObjectDetails } from "../../queries/Catalog.ts"
import { ListConnections, OpenSession } from "../../queries/Connections.ts"
import { CountRows, FetchRows } from "../../queries/Rows.ts"
import { Backend } from "../../services/Backend.ts"
import { makeMemoryBackend } from "../../services/BackendMemory.ts"
import { demoProfiles, demoTables } from "../../services/demoData.ts"
import { Clipboard, FileDialogs } from "../../services/Platform.ts"
import { ApplyEdits, CopyRows, DataGridNoDeps, ExportRows, ReadPaste } from "./DataGrid.ts"

const tab = {
  _tag: "Data" as const,
  id: "data:users",
  connectionId: "demo-local",
  database: "sample",
  schema: "public",
  name: "users",
  kind: "table" as const,
  initialWhere: ""
}

// The real Queries and Commands, over the in-memory backend.
const DataGridTest = DataGridNoDeps.pipe(Component.provide(Layer.mergeAll(
  ListConnections.layer,
  OpenSession.layer,
  GetObjectDetails.layer,
  CountRows.layer,
  FetchRows.layer,
  CopyRows.layer,
  ReadPaste.layer,
  ExportRows.layer,
  ApplyEdits.layer
)))

const HostMessage = UiSchema.TaggedEnum({ RequestedSomething: {} })

/** The grid on a tab, under a ToastProvider, as in the app. */
const hostFor = (gridTab: typeof tab | typeof viewTab, production = false) =>
  Html.component({ name: "Host", model: Schema.Null, message: HostMessage }).make({
    init: () => null,
    update: { RequestedSomething: ($) => $.model },
    view: (h) =>
      ToastProvider(h, {
        view: () =>
          DataGridTest(h, {
            props: { tab: gridTab, active: true, ...(production && {
              profile: { ...demoProfiles[0]!, environment: { label: "Production", confirmEdits: true, confirmSql: false } }
            }) },
            onEmit: { ChangedLayouts: () => HostMessage.RequestedSomething(), RequestedOpenObject: () => HostMessage.RequestedSomething(), RequestedNewConsole: () => HostMessage.RequestedSomething() }
          })
      })
  })

const viewTab = { ...tab, id: "data:active_users", name: "active_users", kind: "view" as const }

const Host = hostFor(tab)

const users = demoTables.find((t) => t.info.name === "users")!
const firstEmail = users.row(0)[1]!
const seventhName = users.row(6)[2]!

describe("DataGrid as a Play", () => {
  it.effect("loads rows, filters on the server, and commits a staged edit atomically", (): Effect.Effect<void, unknown, Scope.Scope> => {
    const memory = makeMemoryBackend()
    const copied: Array<string> = []
    return Effect.gen(function*() {
      const play = yield* HtmlPlay.make(hostFor(tab, true), {})
      // Page and count fetches are debounced on the clock.
      yield* TestClock.adjust("500 millis")
      yield* play.expect(Locator.text("500 rows")).toExist()
      yield* play.expect(Locator.text(firstEmail)).toExist()

      // A WHERE condition runs on the server and the count follows it.
      yield* play.type(HtmlLocator.label("WHERE condition"), "id = '7'")
      yield* play.keydown(HtmlLocator.label("WHERE condition"), "Enter")
      yield* TestClock.adjust("500 millis")
      yield* play.expect(Locator.text("1 row matching")).toExist()

      // Double-click a name cell, type, Enter: the change is staged, not saved.
      yield* play.fire(Locator.text(seventhName), "dblclick", { button: 0, x: 0, y: 0, shift: false, ctrl: false, alt: false, meta: false, pointerId: -1, pointerType: "mouse" })
      yield* play.type(HtmlLocator.label("Edit name"), "Barbara Liskov")
      yield* play.keydown(HtmlLocator.label("Edit name"), "Enter")
      yield* play.expect(Locator.text("1 staged change")).toExist()
      assert.lengthOf(memory.state.appliedEdits, 0)

      yield* play.click(HtmlLocator.role("button", { name: "Review SQL…" }))
      yield* play.expect(Locator.text("UPDATE public.users SET name = 'Barbara Liskov' WHERE id = '7';")).toExist()
      yield* play.click(HtmlLocator.role("button", { name: "Cancel" }))
      assert.isEmpty(memory.state.appliedEdits)
      yield* play.expect(Locator.text("1 staged change")).toExist()
      yield* play.click(HtmlLocator.role("button", { name: "Review SQL…" }))
      yield* play.change(HtmlLocator.role("checkbox"), { checked: true })
      yield* play.click(HtmlLocator.role("button", { name: "Commit" }))
      yield* play.expect(Locator.text("1 staged change")).toBeAbsent()
      assert.deepStrictEqual(memory.state.appliedEdits, [[
        { sql: "UPDATE public.users SET name = 'Barbara Liskov' WHERE id = '7';", expectedRows: 1 }
      ]])
    }).pipe(Effect.provide(Layer.mergeAll(
      Layer.succeed(Backend, Backend.of(memory.service)),
      Clipboard.layerMemory(copied),
      FileDialogs.layerFixed(null)
    ).pipe(Layer.provideMerge(TestHost.layer()))))
  })

  it.effect("copies a NULL cell and pastes it as NULL, not an empty string", (): Effect.Effect<void, unknown, Scope.Scope> => {
    const memory = makeMemoryBackend()
    const copied: Array<string> = []
    const press = { button: 0, x: 0, y: 0, shift: false, ctrl: false, meta: false, alt: false, pointerId: 1, pointerType: "mouse" as const }
    const nullIndex = Array.from({ length: 50 }, (_, i) => i).find((i) => users.row(i)[2] === null)!
    const namedIndex = Array.from({ length: 50 }, (_, i) => i).find((i) => users.row(i)[2] !== null)!
    return Effect.gen(function*() {
      const play = yield* HtmlPlay.make(Host, {})
      yield* TestClock.adjust("500 millis")
      const showOnly = (index: number) =>
        Effect.gen(function*() {
          yield* play.type(HtmlLocator.label("WHERE condition"), `id = '${users.row(index)[0]}'`)
          yield* play.keydown(HtmlLocator.label("WHERE condition"), "Enter")
          yield* TestClock.adjust("500 millis")
          yield* play.expect(Locator.text("1 row matching")).toExist()
        })

      yield* showOnly(nullIndex)
      yield* play.fire(Locator.text("NULL"), "pointerdown", press)
      yield* play.keydown(HtmlLocator.label("users rows"), "c", { meta: true, ctrl: true })
      // A spreadsheet gets an empty field…
      assert.deepStrictEqual(copied, [""])

      // …but the grid remembers it was a NULL.
      yield* showOnly(namedIndex)
      yield* play.fire(Locator.text(users.row(namedIndex)[2]!), "pointerdown", press)
      yield* play.keydown(HtmlLocator.label("users rows"), "v", { meta: true, ctrl: true })
      yield* play.expect(Locator.text("1 staged change")).toExist()
      yield* play.click(HtmlLocator.role("button", { name: "Review SQL…" }))
      yield* play.expect(Locator.text(`UPDATE public.users SET name = NULL WHERE id = '${users.row(namedIndex)[0]}';`)).toExist()
    }).pipe(Effect.provide(Layer.mergeAll(
      Layer.succeed(Backend, Backend.of(memory.service)),
      Clipboard.layerMemory(copied),
      FileDialogs.layerFixed(null)
    ).pipe(Layer.provideMerge(TestHost.layer()))))
  })

  it.effect("selects rows with ⌘-click and stages, restores and commits their delete", (): Effect.Effect<void, unknown, Scope.Scope> => {
    const memory = makeMemoryBackend()
    const press = (modifiers: { shift?: boolean; mod?: boolean } = {}) => ({
      button: 0,
      x: 0,
      y: 0,
      shift: modifiers.shift ?? false,
      // ⌘ on macOS, Ctrl elsewhere: set both so the test runs the same on any platform.
      ctrl: modifiers.mod ?? false,
      meta: modifiers.mod ?? false,
      alt: false,
      pointerId: 1,
      pointerType: "mouse" as const
    })
    return Effect.gen(function*() {
      const play = yield* HtmlPlay.make(Host, {})
      yield* TestClock.adjust("500 millis")
      yield* play.expect(Locator.text("500 rows")).toExist()

      // Row 2, then ⌘-click rows 4 and 5: three rows with a gap.
      yield* play.fire(HtmlLocator.label("Row 2"), "pointerdown", press())
      yield* play.fire(HtmlLocator.label("Row 4"), "pointerdown", press({ mod: true }))
      yield* play.fire(HtmlLocator.label("Row 5"), "pointerdown", press({ shift: true }))
      yield* play.expect(Locator.text("3 rows selected")).toExist()
      // ⌘-click a selected row takes it out.
      yield* play.fire(HtmlLocator.label("Row 5"), "pointerdown", press({ mod: true }))
      yield* play.expect(Locator.text("2 rows selected")).toExist()

      yield* play.click(HtmlLocator.role("button", { name: "Delete" }))
      yield* play.expect(Locator.text("2 staged changes")).toExist()
      // With every selected row staged, the same button takes the deletes back.
      yield* play.click(HtmlLocator.role("button", { name: "Restore" }))
      yield* play.expect(Locator.text("2 staged changes")).toBeAbsent()
      yield* play.click(HtmlLocator.role("button", { name: "Delete" }))

      yield* play.click(HtmlLocator.role("button", { name: "Review SQL…" }))
      yield* play.click(HtmlLocator.role("button", { name: "Commit" }))
      yield* play.expect(Locator.text("2 staged changes")).toBeAbsent()
      yield* play.expect(Locator.text("2 rows selected")).toBeAbsent()
      const ids = [users.row(1)[0], users.row(3)[0]]
      assert.deepStrictEqual(memory.state.appliedEdits, [
        ids.map((id) => ({ sql: `DELETE FROM public.users WHERE id = '${id}';`, expectedRows: 1 }))
      ])
    }).pipe(Effect.provide(Layer.mergeAll(
      Layer.succeed(Backend, Backend.of(memory.service)),
      Clipboard.layerMemory([]),
      FileDialogs.layerFixed(null)
    ).pipe(Layer.provideMerge(TestHost.layer()))))
  })

  it.effect("opens a row in a form, edits fields across rows and stages them as one set of changes", (): Effect.Effect<void, unknown, Scope.Scope> => {
    const memory = makeMemoryBackend()
    const press = { button: 0, x: 0, y: 0, shift: false, ctrl: false, meta: false, alt: false, pointerId: 1, pointerType: "mouse" as const }
    return Effect.gen(function*() {
      const play = yield* HtmlPlay.make(Host, {})
      yield* TestClock.adjust("500 millis")
      yield* play.expect(Locator.text("500 rows")).toExist()

      // Double-clicking a row number opens that row in the form, every column a field.
      yield* play.fire(HtmlLocator.label("Row 2"), "dblclick", press)
      yield* play.expect(HtmlLocator.role("dialog", { name: "Row 2" })).toExist()
      yield* play.expect(HtmlLocator.label("email")).toExist()
      yield* play.type(HtmlLocator.label("name"), "Barbara Liskov")
      yield* play.expect(Locator.text("1 changed field")).toExist()

      // Moving to the next row stages what was typed, like leaving an edited cell.
      yield* play.click(HtmlLocator.role("button", { name: "Next row" }))
      yield* play.expect(Locator.text("Row 3")).toExist()
      yield* play.expect(Locator.text("1 staged change")).toExist()
      yield* play.type(HtmlLocator.label("name"), "Ken Thompson")
      yield* play.click(HtmlLocator.role("button", { name: "Stage changes" }))
      yield* play.expect(Locator.text("2 staged changes")).toExist()
      assert.lengthOf(memory.state.appliedEdits, 0)

      yield* play.click(HtmlLocator.role("button", { name: "Review SQL…" }))
      yield* play.click(HtmlLocator.role("button", { name: "Commit" }))
      yield* play.expect(Locator.text("2 staged changes")).toBeAbsent()
      assert.deepStrictEqual(memory.state.appliedEdits, [[
        { sql: `UPDATE public.users SET name = 'Barbara Liskov' WHERE id = '${users.row(1)[0]}';`, expectedRows: 1 },
        { sql: `UPDATE public.users SET name = 'Ken Thompson' WHERE id = '${users.row(2)[0]}';`, expectedRows: 1 }
      ]])
    }).pipe(Effect.provide(Layer.mergeAll(
      Layer.succeed(Backend, Backend.of(memory.service)),
      Clipboard.layerMemory([]),
      FileDialogs.layerFixed(null)
    ).pipe(Layer.provideMerge(TestHost.layer()))))
  })

  it.effect("shows a view's row in a read-only form", (): Effect.Effect<void, unknown, Scope.Scope> => {
    const memory = makeMemoryBackend()
    const press = { button: 0, x: 0, y: 0, shift: false, ctrl: false, meta: false, alt: false, pointerId: 1, pointerType: "mouse" as const }
    return Effect.gen(function*() {
      const play = yield* HtmlPlay.make(hostFor(viewTab), {})
      yield* TestClock.adjust("500 millis")
      yield* play.fire(HtmlLocator.label("Row 1"), "dblclick", press)
      yield* play.expect(HtmlLocator.role("dialog", { name: "Row 1" })).toExist()
      yield* play.expect(Locator.text("Only tables can be edited. The form is read-only.")).toExist()
      yield* play.expect(HtmlLocator.role("button", { name: "Stage changes" })).toBeAbsent()
      yield* play.expect(HtmlLocator.role("button", { name: "Close" })).toExist()
    }).pipe(Effect.provide(Layer.mergeAll(
      Layer.succeed(Backend, Backend.of(memory.service)),
      Clipboard.layerMemory([]),
      FileDialogs.layerFixed(null)
    ).pipe(Layer.provideMerge(TestHost.layer()))))
  })

  it.effect("picks a timestamp's day and time under the cell editor, keeping its zone", (): Effect.Effect<void, unknown, Scope.Scope> => {
    const memory = makeMemoryBackend()
    const createdAt = users.row(6)[3]!
    const dblclick = { button: 0, x: 0, y: 0, shift: false, ctrl: false, alt: false, meta: false, pointerId: -1, pointerType: "mouse" as const }
    return Effect.gen(function*() {
      const play = yield* HtmlPlay.make(Host, {})
      yield* TestClock.adjust("500 millis")
      yield* play.type(HtmlLocator.label("WHERE condition"), "id = '7'")
      yield* play.keydown(HtmlLocator.label("WHERE condition"), "Enter")
      yield* TestClock.adjust("500 millis")
      yield* play.expect(Locator.text("1 row matching")).toExist()

      // A text cell gets no calendar…
      yield* play.fire(Locator.text(seventhName), "dblclick", dblclick)
      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent()
      yield* play.keydown(HtmlLocator.label("Edit name"), "Escape")

      // …a timestamp gets a calendar and time selects; each pick replaces only its part.
      yield* play.fire(Locator.text(createdAt), "dblclick", dblclick)
      yield* play.expect(HtmlLocator.label("Pick a date for created_at")).toExist()
      yield* play.click(Locator.inside(Locator.tag("table"), Locator.text("15")))
      yield* play.change(HtmlLocator.label("Hours"), "9")
      yield* play.change(HtmlLocator.label("Minutes"), "5")
      yield* play.change(HtmlLocator.label("Seconds"), "30")
      yield* play.keydown(HtmlLocator.label("Edit created_at"), "Enter")
      yield* play.click(HtmlLocator.role("button", { name: "Review SQL…" }))
      // The second changed, so its fraction goes; the zone stays.
      const picked = `${createdAt.slice(0, 8)}15 09:05:30${createdAt.slice(19).replace(/^\.\d+/, "")}`
      yield* play.expect(Locator.text(`UPDATE public.users SET created_at = '${picked}' WHERE id = '7';`)).toExist()
    }).pipe(Effect.provide(Layer.mergeAll(
      Layer.succeed(Backend, Backend.of(memory.service)),
      Clipboard.layerMemory([]),
      FileDialogs.layerFixed(null)
    ).pipe(Layer.provideMerge(TestHost.layer()))))
  })

  it.effect("lists true and false under a boolean cell's editor, and NULL only when the column takes it", (): Effect.Effect<void, unknown, Scope.Scope> => {
    const events = demoTables.find((t) => t.info.name === "events")!
    const boolean = (name: string, position: number, nullable: boolean) =>
      ({ ...events.columns.find((c) => c.name === "is_test")!, name, position, nullable, default: null })
    const flags = {
      ...events,
      info: { ...events.info, name: "flags", rowEstimate: 1, comment: null },
      columns: [events.columns[0]!, boolean("done", 2, false), boolean("verified", 3, true)],
      rowCount: 1,
      row: () => ["1", "f", "t"],
      foreignKeys: [],
      ddl: ""
    }
    const memory = makeMemoryBackend({ tables: [flags] })
    const dblclick = { button: 0, x: 0, y: 0, shift: false, ctrl: false, alt: false, meta: false, pointerId: -1, pointerType: "mouse" as const }
    return Effect.gen(function*() {
      const play = yield* HtmlPlay.make(hostFor({ ...tab, id: "data:flags", schema: "public", name: "flags" }), {})
      yield* TestClock.adjust("500 millis")

      // verified is nullable: true, false and NULL; a click on NULL stages it.
      yield* play.fire(Locator.text("true"), "dblclick", dblclick)
      yield* play.expect(HtmlLocator.label("Pick a value for verified")).toExist()
      for (const label of ["true", "false", "NULL"]) yield* play.expect(HtmlLocator.role("option", { name: label })).toExist()
      yield* play.click(HtmlLocator.role("option", { name: "NULL" }))
      yield* play.expect(HtmlLocator.label("Pick a value for verified")).toBeAbsent()

      // done is NOT NULL: true and false only; ↑ moves from the cell's own value to true.
      yield* play.fire(Locator.text("false"), "dblclick", dblclick)
      yield* play.expect(HtmlLocator.label("Pick a value for done")).toExist()
      yield* play.expect(HtmlLocator.role("option", { name: "true" })).toExist()
      yield* play.expect(HtmlLocator.role("option", { name: "NULL" })).toBeAbsent()
      yield* play.keydown(HtmlLocator.label("Edit done"), "ArrowUp")
      yield* play.keydown(HtmlLocator.label("Edit done"), "Enter")
      yield* play.expect(HtmlLocator.label("Pick a value for done")).toBeAbsent()

      yield* play.click(HtmlLocator.role("button", { name: "Review SQL…" }))
      yield* play.expect(Locator.text("UPDATE public.flags SET verified = NULL, done = 't' WHERE id = '1';")).toExist()
    }).pipe(Effect.provide(Layer.mergeAll(
      Layer.succeed(Backend, Backend.of(memory.service)),
      Clipboard.layerMemory([]),
      FileDialogs.layerFixed(null)
    ).pipe(Layer.provideMerge(TestHost.layer()))))
  })

  it.effect("lists an enum cell's values under its editor; arrows and Enter or a click take one", (): Effect.Effect<void, unknown, Scope.Scope> => {
    const memory = makeMemoryBackend()
    const orders = demoTables.find((t) => t.info.name === "orders")!
    const statuses = ["pending", "paid", "shipped", "cancelled"]
    const status = orders.row(6)[2]!
    const next = statuses[(statuses.indexOf(status) + 1) % statuses.length]!
    const other = statuses.find((s) => s !== next)!
    const dblclick = { button: 0, x: 0, y: 0, shift: false, ctrl: false, alt: false, meta: false, pointerId: -1, pointerType: "mouse" as const }
    return Effect.gen(function*() {
      const play = yield* HtmlPlay.make(hostFor({ ...tab, id: "data:orders", schema: "sales", name: "orders" }), {})
      yield* TestClock.adjust("500 millis")
      yield* play.type(HtmlLocator.label("WHERE condition"), "id = '7'")
      yield* play.keydown(HtmlLocator.label("WHERE condition"), "Enter")
      yield* TestClock.adjust("500 millis")
      yield* play.expect(Locator.text("1 row matching")).toExist()

      // Every value shows, the cell's own highlighted; ↓ moves on and Enter takes it.
      yield* play.fire(Locator.text(status), "dblclick", dblclick)
      yield* play.expect(HtmlLocator.label("Pick a value for status")).toExist()
      for (const label of statuses) yield* play.expect(HtmlLocator.role("option", { name: label })).toExist()
      yield* play.keydown(HtmlLocator.label("Edit status"), "ArrowDown")
      yield* play.keydown(HtmlLocator.label("Edit status"), "Enter")
      yield* play.expect(HtmlLocator.label("Pick a value for status")).toBeAbsent()
      yield* play.click(HtmlLocator.role("button", { name: "Review SQL…" }))
      yield* play.expect(Locator.text(`UPDATE sales.orders SET status = '${next}' WHERE id = '7';`)).toExist()
      yield* play.click(HtmlLocator.role("button", { name: "Cancel" }))

      // A click takes a value too.
      yield* play.fire(Locator.text(next), "dblclick", dblclick)
      yield* play.click(HtmlLocator.role("option", { name: other }))
      yield* play.click(HtmlLocator.role("button", { name: "Review SQL…" }))
      yield* play.expect(Locator.text(`UPDATE sales.orders SET status = '${other}' WHERE id = '7';`)).toExist()
    }).pipe(Effect.provide(Layer.mergeAll(
      Layer.succeed(Backend, Backend.of(memory.service)),
      Clipboard.layerMemory([]),
      FileDialogs.layerFixed(null)
    ).pipe(Layer.provideMerge(TestHost.layer()))))
  })
  it.effect("leaves a NULL cell NULL when its editor opens and closes unchanged", (): Effect.Effect<void, unknown, Scope.Scope> => {
    const notes = {
      ...users,
      info: { ...users.info, name: "notes", rowEstimate: 1, comment: null },
      columns: [users.columns[0]!, { ...users.columns[2]!, name: "note", position: 2, nullable: true, default: null }],
      rowCount: 1,
      row: () => ["1", null],
      foreignKeys: [],
      ddl: ""
    }
    const memory = makeMemoryBackend({ tables: [notes] })
    const dblclick = { button: 0, x: 0, y: 0, shift: false, ctrl: false, alt: false, meta: false, pointerId: -1, pointerType: "mouse" as const }
    return Effect.gen(function*() {
      const play = yield* HtmlPlay.make(hostFor({ ...tab, id: "data:notes", schema: "public", name: "notes" }), {})
      yield* TestClock.adjust("500 millis")

      // Enter on the untouched editor stages nothing: the cell stays NULL, not ''.
      yield* play.fire(Locator.text("NULL"), "dblclick", dblclick)
      yield* play.keydown(HtmlLocator.label("Edit note"), "Enter")
      yield* play.expect(Locator.text("NULL")).toExist()
      yield* play.expect(Locator.text("1 staged change")).toBeAbsent()

      // Typing still stages the edit.
      yield* play.fire(Locator.text("NULL"), "dblclick", dblclick)
      yield* play.type(HtmlLocator.label("Edit note"), "hello")
      yield* play.keydown(HtmlLocator.label("Edit note"), "Enter")
      yield* play.expect(Locator.text("1 staged change")).toExist()
    }).pipe(Effect.provide(Layer.mergeAll(
      Layer.succeed(Backend, Backend.of(memory.service)),
      Clipboard.layerMemory([]),
      FileDialogs.layerFixed(null)
    ).pipe(Layer.provideMerge(TestHost.layer()))))
  })
})
