import { DevToolsVite } from "@effect/ui-devtools/node"
import tailwindcss from "@tailwindcss/vite"
import process from "node:process"
import Icons from "unplugin-icons/vite"
import { defineConfig } from "vitest/config"
import { solarIconCompiler } from "./build/solarIconCompiler.ts"

const host = process.env["TAURI_DEV_HOST"]

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [
    tailwindcss(),
    Icons({ compiler: solarIconCompiler }),
    // Dev only: Effect UI inspector overlay + MCP server at http://127.0.0.1:4774/mcp.
    DevToolsVite.plugin({ dispatch: true, overlay: { position: "BottomRight", exclude: ["Ticked"] } })
  ],
  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    ...(host ? { hmr: { protocol: "ws", host, port: 1421 } } : {}),
    // 3. tell Vite to ignore watching `src-tauri`
    watch: { ignored: ["**/src-tauri/**"] }
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    // Tauri uses Chromium on Windows and WebKit on macOS and Linux
    target: process.env["TAURI_ENV_PLATFORM"] === "windows" ? "chrome105" : "safari15",
    minify: !process.env["TAURI_ENV_DEBUG"] ? ("oxc" as const) : false,
    sourcemap: !!process.env["TAURI_ENV_DEBUG"]
  },
  test: {
    include: ["src/**/*.test.ts", "build/**/*.test.ts"]
  }
}))
