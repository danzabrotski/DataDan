/**
 * Entry: mounts the App and provides platform Layers only.
 *
 * - Inside Tauri the Backend talks to Rust over IPC.
 * - In a plain browser (vite dev without Tauri) it is the in-memory demo
 *   backend, so the UI can be developed and inspected alone.
 * - In dev builds, `?bridge=http://127.0.0.1:4777` uses the dev HTTP bridge
 *   (`cargo run --features dev-bridge --bin datadan-dev-bridge`): the real
 *   Rust backend without the window, for end-to-end tests in a browser.
 */
import "./styles.css"
import { BrowserHost } from "effect/ui/html"
import { Effect, Layer } from "effect"
import { App } from "./App.ts"
import { Backend, type Invoke } from "./services/Backend.ts"
import { layerMemory } from "./services/BackendMemory.ts"
import { Clipboard, FileDialogs, inTauri } from "./services/Platform.ts"

const bridgeInvoke = (base: string): Invoke => async (command, args) => {
  const response = await fetch(`${base}/invoke/${command}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(args ?? {})
  })
  const body: unknown = await response.json()
  if (!response.ok) throw body
  return body
}

const devBridge = (): Layer.Layer<Backend | Clipboard | FileDialogs> | null => {
  if (!import.meta.env.DEV) return null
  const params = new URLSearchParams(window.location.search)
  const bridge = params.get("bridge")
  if (bridge === null) return null
  return Layer.mergeAll(
    Backend.layerInvoke(bridgeInvoke(bridge)),
    Clipboard.layerBrowser,
    FileDialogs.layerFixed(params.get("savePath"))
  )
}

const platform = inTauri()
  ? Layer.mergeAll(Backend.layerTauri, Clipboard.layerTauri, FileDialogs.layerTauri)
  : devBridge() ?? Layer.mergeAll(layerMemory({ latencyMs: 40 }), Clipboard.layerBrowser, FileDialogs.layerFixed(null))

const root = document.getElementById("root")
if (root === null) throw new Error("index.html has no #root element")

Layer.launch(BrowserHost.mount(App, {}, root).pipe(Layer.provide(platform))).pipe(Effect.runFork)
