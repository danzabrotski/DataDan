import { assert, describe, it } from "@effect/vitest"
import { Effect, Fiber, Redacted } from "effect"
import { defaultProfile } from "../domain/Connection.ts"
import { DEFAULT_PROJECT_ID } from "../domain/Project.ts"
import { makeBackend } from "./Backend.ts"
import { makeMemoryBackend } from "./BackendMemory.ts"

interface Call {
  readonly command: string
  readonly args: Record<string, unknown> | undefined
}

/** A fake `invoke`: records calls and answers from a table. */
const fakeInvoke = (answers: Record<string, (args: Record<string, unknown> | undefined) => unknown>) => {
  const calls: Array<Call> = []
  const invoke = (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args })
    const answer = answers[command]
    if (answer === undefined) return Promise.reject(new Error(`no fake for ${command}`))
    try {
      return Promise.resolve(answer(args))
    } catch (error) {
      return Promise.reject(error)
    }
  }
  return { invoke, calls }
}

const profile = { ...defaultProfile("c1", DEFAULT_PROJECT_ID), name: "Local" }

describe("Backend over Tauri IPC", () => {
  it.effect("wraps arguments in `request` and unwraps the password only on the wire", () =>
    Effect.gen(function*() {
      const { calls, invoke } = fakeInvoke({
        connections_save: () => ({ ...profile, hasPassword: true, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" })
      })
      const backend = makeBackend(invoke)
      const saved = yield* backend.saveConnection(profile, { _tag: "Set", value: Redacted.make("s3cret") })
      assert.strictEqual(saved.hasPassword, true)
      assert.deepStrictEqual(calls[0], {
        command: "connections_save",
        args: { request: { profile, password: { _tag: "Set", value: "s3cret" } } }
      })
    }))

  it.effect("calls argument-less commands without a request", () =>
    Effect.gen(function*() {
      const { calls, invoke } = fakeInvoke({ connections_list: () => [] })
      const backend = makeBackend(invoke)
      assert.deepStrictEqual(yield* backend.listConnections, [])
      assert.deepStrictEqual(calls[0], { command: "connections_list", args: undefined })
    }))

  it.effect("turns the backend's AppError into a typed BackendError", () =>
    Effect.gen(function*() {
      const { invoke } = fakeInvoke({
        connections_test: () => {
          throw {
            kind: "auth",
            message: "password authentication failed for user \"app\"",
            detail: null,
            hint: null,
            code: "28P01",
            position: null,
            statementIndex: null
          }
        }
      })
      const backend = makeBackend(invoke)
      const error = yield* Effect.flip(backend.testConnection(profile, { _tag: "Keep" }))
      assert.strictEqual(error._tag, "BackendError")
      assert.strictEqual(error.kind, "auth")
      assert.strictEqual(error.code, "28P01")
      assert.strictEqual(error.command, "connections_test")
    }))

  it.effect("rejects an answer that doesn't match the Schema", () =>
    Effect.gen(function*() {
      const { invoke } = fakeInvoke({ query_run: () => ({ queryId: "q", rows: "not an array" }) })
      const backend = makeBackend(invoke)
      const error = yield* Effect.flip(
        backend.runQuery({ sessionId: "s", queryId: "q", sql: "select 1", maxRows: 10, timeoutMs: 0, target: { _tag: "Pool" } })
      )
      assert.strictEqual(error.kind, "internal")
      assert.match(error.message, /Unexpected response from query_run/)
    }))

  it.effect("keeps unknown failures readable", () =>
    Effect.gen(function*() {
      const { invoke } = fakeInvoke({ session_open: () => { throw "boom" } })
      const backend = makeBackend(invoke)
      const error = yield* Effect.flip(backend.openSession("c1", null))
      assert.strictEqual(error.kind, "internal")
      assert.strictEqual(error.message, "boom")
    }))
})

describe("memory backend (the test double)", () => {
  it.effect("keeps passwords out of profiles, like the keychain", () =>
    Effect.gen(function*() {
      const { service, state } = makeMemoryBackend({ profiles: [] })
      yield* service.saveConnection(profile, { _tag: "Set", value: Redacted.make("pw") })
      const [listed] = yield* service.listConnections
      assert.strictEqual(listed?.hasPassword, true)
      assert.notInclude(JSON.stringify(listed), "pw\"")
      assert.strictEqual(state.secrets.get("c1"), "pw")
      yield* service.saveConnection(profile, { _tag: "Clear" })
      assert.isFalse(state.secrets.has("c1"))
    }))

  it.effect("copies the secret when duplicating and removes it when deleting", () =>
    Effect.gen(function*() {
      const { service, state } = makeMemoryBackend({ profiles: [] })
      yield* service.saveConnection(profile, { _tag: "Set", value: Redacted.make("pw") })
      yield* service.duplicateConnection("c1", "c2", "Local copy")
      assert.strictEqual(state.secrets.get("c2"), "pw")
      yield* service.deleteConnection("c1")
      assert.isFalse(state.secrets.has("c1"))
      assert.isFalse(state.profiles.has("c1"))
    }))

  it.live("cancels a running pg_sleep", () =>
    Effect.gen(function*() {
      const { service } = makeMemoryBackend()
      const session = yield* service.openSession("demo-local", null)
      const fiber = yield* Effect.forkChild(
        service.runQuery({
          sessionId: session.sessionId,
          queryId: "q1",
          sql: "select pg_sleep(30)",
          maxRows: 1,
          timeoutMs: 0,
          target: { _tag: "Console", consoleId: "k" }
        })
      )
      yield* Effect.sleep("30 millis")
      assert.isTrue(yield* service.cancelQuery("q1"))
      const error = yield* Effect.flip(Fiber.join(fiber))
      assert.strictEqual(error.kind, "cancelled")
    }), { timeout: 5000 })
})
