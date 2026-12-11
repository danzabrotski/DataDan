/**
 * Platform services: the clipboard and native file dialogs. Tauri layers for
 * the app, browser/memory layers for plain-browser dev and tests.
 */
import { readText as tauriReadText, writeText as tauriWriteText } from "@tauri-apps/plugin-clipboard-manager"
import { open as tauriOpen, save as tauriSave } from "@tauri-apps/plugin-dialog"
import { Context, Effect, Layer, Schema } from "effect"

export class PlatformError extends Schema.TaggedError<PlatformError>()("PlatformError", {
  operation: Schema.String,
  message: Schema.String
}) {}

const platformError = (operation: string) => (cause: unknown) =>
  new PlatformError({ operation, message: cause instanceof Error ? cause.message : String(cause) })

export class Clipboard extends Context.Service<Clipboard, {
  writeText(text: string): Effect.Effect<void, PlatformError>
  readText(): Effect.Effect<string, PlatformError>
}>()("datadan/services/Clipboard") {
  static readonly layerTauri = Layer.succeed(Clipboard, Clipboard.of({
    writeText: (text) => Effect.tryPromise({ try: () => tauriWriteText(text), catch: platformError("copy") }),
    readText: () => Effect.tryPromise({ try: () => tauriReadText(), catch: platformError("paste") })
  }))
  static readonly layerBrowser = Layer.succeed(Clipboard, Clipboard.of({
    writeText: (text) => Effect.tryPromise({ try: () => navigator.clipboard.writeText(text), catch: platformError("copy") }),
    readText: () => Effect.tryPromise({ try: () => navigator.clipboard.readText(), catch: platformError("paste") })
  }))
  /** Records what was copied; pasting reads the last of it. */
  static readonly layerMemory = (copied: Array<string>) =>
    Layer.succeed(Clipboard, Clipboard.of({
      writeText: (text) => Effect.sync(() => void copied.push(text)),
      readText: () => Effect.sync(() => copied.at(-1) ?? "")
    }))
}

export interface FileFilter {
  readonly name: string
  readonly extensions: ReadonlyArray<string>
}

export class FileDialogs extends Context.Service<FileDialogs, {
  /** The chosen path, or null when the person cancelled. */
  save(options: { readonly defaultPath: string; readonly filters: ReadonlyArray<FileFilter> }): Effect.Effect<string | null, PlatformError>
  open(options: { readonly title: string; readonly filters: ReadonlyArray<FileFilter> }): Effect.Effect<string | null, PlatformError>
}>()("datadan/services/FileDialogs") {
  static readonly layerTauri = Layer.succeed(FileDialogs, FileDialogs.of({
    save: ({ defaultPath, filters }) =>
      Effect.tryPromise({
        try: () => tauriSave({ defaultPath, filters: filters.map((f) => ({ name: f.name, extensions: [...f.extensions] })) }),
        catch: platformError("save dialog")
      }),
    open: ({ filters, title }) =>
      Effect.tryPromise({
        try: () =>
          tauriOpen({ title, multiple: false, directory: false, filters: filters.map((f) => ({ name: f.name, extensions: [...f.extensions] })) }),
        catch: platformError("open dialog")
      }).pipe(Effect.map((path) => (typeof path === "string" ? path : null)))
  }))
  /** Answers every dialog with a fixed path (null = cancelled). */
  static readonly layerFixed = (path: string | null) =>
    Layer.succeed(FileDialogs, FileDialogs.of({ save: () => Effect.succeed(path), open: () => Effect.succeed(path) }))
}

/** Whether the page runs inside the Tauri shell. */
export const inTauri = (): boolean => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window
