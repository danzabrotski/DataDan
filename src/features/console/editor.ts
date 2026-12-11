/**
 * CodeMirror 6, mounted on an element with an Effect UI stream mount. The
 * editor reports edits, selections and the run shortcuts; the args keep it
 * in step with the Model (text, read-only, completion schema, error range).
 * Colours come from the app's CSS variables, so it follows the theme.
 */
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete"
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands"
import { PostgreSQL, sql, type SQLNamespace } from "@codemirror/lang-sql"
import { bracketMatching, HighlightStyle, indentOnInput, syntaxHighlighting } from "@codemirror/language"
import { lintGutter, setDiagnostics } from "@codemirror/lint"
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search"
import { Compartment, EditorSelection, EditorState, Prec } from "@codemirror/state"
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  placeholder as placeholderExtension
} from "@codemirror/view"
import { tags } from "@lezer/highlight"
import { Mount, UiSchema } from "effect/ui"
import { Effect, Queue, Schema, Stream } from "effect"
import { CompletionCatalog } from "../../domain/Catalog.ts"

export const EditorEvent = UiSchema.TaggedEnum({
  Changed: { doc: Schema.String, from: Schema.Number, to: Schema.Number },
  Selected: { from: Schema.Number, to: Schema.Number },
  RequestedRun: { scope: Schema.Literals(["statement", "all"]), doc: Schema.String, from: Schema.Number, to: Schema.Number },
  RequestedExplain: { analyze: Schema.Boolean, doc: Schema.String, from: Schema.Number, to: Schema.Number }
})
export type EditorEvent = typeof EditorEvent.Type

export const ErrorRange = Schema.Struct({ from: Schema.Number, to: Schema.Number, message: Schema.String })

const theme = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "13px",
    backgroundColor: "var(--bg)",
    color: "var(--fg)"
  },
  ".cm-scroller": {
    fontFamily: "var(--font-mono)",
    lineHeight: "1.6"
  },
  ".cm-content": { caretColor: "var(--accent)", padding: "8px 0" },
  "&.cm-focused": { outline: "none" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)", borderLeftWidth: "2px" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "var(--selection-strong) !important"
  },
  ".cm-activeLine": { backgroundColor: "var(--bg-hover)" },
  ".cm-gutters": {
    backgroundColor: "var(--bg)",
    color: "var(--fg-subtle)",
    border: "none",
    paddingRight: "4px"
  },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--fg)" },
  ".cm-lineNumbers .cm-gutterElement": { minWidth: "32px", fontSize: "11px" },
  ".cm-matchingBracket": { backgroundColor: "var(--accent-soft)", outline: "none" },
  ".cm-selectionMatch": { backgroundColor: "var(--accent-soft)" },
  ".cm-placeholder": { color: "var(--fg-subtle)" },
  ".cm-tooltip": {
    border: "1px solid var(--border)",
    backgroundColor: "var(--bg-elevated-solid)",
    borderRadius: "8px",
    boxShadow: "var(--shadow-pop)",
    overflow: "hidden"
  },
  ".cm-tooltip-autocomplete > ul": { fontFamily: "var(--font-mono)", fontSize: "12px", maxHeight: "16em" },
  ".cm-tooltip-autocomplete > ul > li": { padding: "2px 8px" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--accent)", color: "var(--accent-fg)" },
  ".cm-completionDetail": { color: "var(--fg-subtle)", fontStyle: "normal", marginLeft: "8px" },
  ".cm-diagnostic-error": { borderLeftColor: "var(--danger)" },
  ".cm-lintRange-error": {
    backgroundImage: "none",
    textDecoration: "underline wavy var(--danger)",
    textUnderlineOffset: "3px",
    backgroundColor: "var(--danger-soft)"
  },
  ".cm-panels": { backgroundColor: "var(--bg-subtle)", color: "var(--fg)" },
  ".cm-searchMatch": { backgroundColor: "var(--warning-soft)" },
  ".cm-textfield": { backgroundColor: "var(--bg)", border: "1px solid var(--border-strong)", borderRadius: "4px" },
  ".cm-button": { backgroundImage: "none", backgroundColor: "var(--bg)", border: "1px solid var(--border-strong)", borderRadius: "4px" }
})

const highlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: "var(--syntax-keyword)", fontWeight: "500" },
  { tag: [tags.string, tags.special(tags.string)], color: "var(--syntax-string)" },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--syntax-number)" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "var(--syntax-comment)", fontStyle: "italic" },
  { tag: [tags.typeName, tags.standard(tags.name)], color: "var(--syntax-type)" },
  { tag: [tags.special(tags.name), tags.quote], color: "var(--fg)" },
  { tag: tags.punctuation, color: "var(--fg-muted)" }
])

/** CodeMirror's schema shape from the backend's completion catalog. */
export const completionSchema = (catalog: CompletionCatalog | null): SQLNamespace => {
  if (catalog === null) return {}
  const namespace: Record<string, Record<string, ReadonlyArray<string>>> = {}
  for (const schema of catalog.schemas) {
    const tables: Record<string, ReadonlyArray<string>> = {}
    for (const object of schema.objects) tables[object.name] = object.columns.map((c) => c.name)
    namespace[schema.name] = tables
  }
  return namespace as SQLNamespace
}

const languageFor = (catalog: CompletionCatalog | null) =>
  sql({
    dialect: PostgreSQL,
    schema: completionSchema(catalog),
    ...(catalog === null ? {} : { defaultSchema: catalog.defaultSchema })
  })

export const AttachEditor = Mount.makeStream(
  "AttachEditor",
  {
    args: {
      doc: Schema.String,
      readOnly: Schema.Boolean,
      placeholder: Schema.String,
      completion: Schema.NullOr(CompletionCatalog),
      error: Schema.NullOr(ErrorRange),
      /** Changing it moves keyboard focus into the editor. */
      focusRequest: Schema.Number
    }
  },
  (node: HTMLElement, initial, changes) =>
    Stream.callback<EditorEvent>(Effect.fnUntraced(function*(queue) {
      const language = new Compartment()
      const editable = new Compartment()
      let applying = false
      const snapshot = (view: EditorView) => {
        const range = view.state.selection.main
        return { doc: view.state.doc.toString(), from: range.from, to: range.to }
      }
      const runKeys = Prec.highest(keymap.of([
        { key: "Mod-Enter", run: (view) => (Queue.offerUnsafe(queue, EditorEvent.RequestedRun({ scope: "statement", ...snapshot(view) })), true) },
        { key: "Shift-Mod-Enter", run: (view) => (Queue.offerUnsafe(queue, EditorEvent.RequestedRun({ scope: "all", ...snapshot(view) })), true) },
        { key: "Mod-e", run: (view) => (Queue.offerUnsafe(queue, EditorEvent.RequestedExplain({ analyze: false, ...snapshot(view) })), true) },
        { key: "Shift-Mod-e", run: (view) => (Queue.offerUnsafe(queue, EditorEvent.RequestedExplain({ analyze: true, ...snapshot(view) })), true) }
      ]))
      const view = yield* Effect.acquireRelease(
        Effect.sync(() =>
          new EditorView({
            parent: node,
            state: EditorState.create({
              doc: initial.doc,
              extensions: [
                runKeys,
                lineNumbers(),
                highlightActiveLineGutter(),
                history(),
                drawSelection(),
                indentOnInput(),
                bracketMatching(),
                closeBrackets(),
                autocompletion({ activateOnTyping: true, icons: false }),
                highlightActiveLine(),
                highlightSelectionMatches(),
                lintGutter(),
                syntaxHighlighting(highlight),
                theme,
                placeholderExtension(initial.placeholder),
                language.of(languageFor(initial.completion)),
                editable.of([EditorState.readOnly.of(initial.readOnly), EditorView.editable.of(!initial.readOnly)]),
                keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...completionKeymap, indentWithTab]),
                EditorView.updateListener.of((update) => {
                  if (applying) return
                  if (update.docChanged) {
                    Queue.offerUnsafe(queue, EditorEvent.Changed(snapshot(update.view)))
                  } else if (update.selectionSet) {
                    const range = update.state.selection.main
                    Queue.offerUnsafe(queue, EditorEvent.Selected({ from: range.from, to: range.to }))
                  }
                }),
                EditorView.contentAttributes.of({ "aria-label": "SQL editor" })
              ]
            })
          })
        ),
        (view) => Effect.sync(() => view.destroy())
      )
      let last = initial
      yield* Stream.runForEach(changes, (args) =>
        Effect.sync(() => {
          applying = true
          try {
            const effects = []
            if (args.completion !== last.completion) effects.push(language.reconfigure(languageFor(args.completion)))
            if (args.readOnly !== last.readOnly) {
              effects.push(editable.reconfigure([EditorState.readOnly.of(args.readOnly), EditorView.editable.of(!args.readOnly)]))
            }
            const current = view.state.doc.toString()
            const changes = args.doc !== current ? { from: 0, to: current.length, insert: args.doc } : undefined
            if (effects.length > 0 || changes !== undefined) {
              view.dispatch({
                effects,
                ...(changes === undefined ? {} : { changes, selection: EditorSelection.cursor(Math.min(view.state.selection.main.head, args.doc.length)) })
              })
            }
            if (args.error !== last.error || changes !== undefined) {
              const length = view.state.doc.length
              view.dispatch(setDiagnostics(view.state, args.error === null ? [] : [{
                from: Math.min(args.error.from, length),
                to: Math.min(Math.max(args.error.to, args.error.from + 1), length),
                severity: "error",
                message: args.error.message
              }]))
            }
            if (args.focusRequest !== last.focusRequest) view.focus()
            last = args
          } finally {
            applying = false
          }
        })).pipe(Effect.forkScoped)
    }))
)
