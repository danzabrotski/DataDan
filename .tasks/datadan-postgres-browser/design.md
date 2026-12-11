# DataDan design decisions

Decisions taken before writing code (2026-12-10). Changes go here with a date.

## Stack

| Concern | Choice | Why |
| --- | --- | --- |
| Shell | Tauri 2 (kept) | Native window, small bundle, Rust backend for secrets and drivers. |
| Frontend | Effect UI (`effect/ui`, `effect/ui/kit`, from `effect@4.2.x`) + `@effect/ui-devtools` from npm, same version as `effect`. Moved off the pkg.pr.new `@effect/ui@9a74c82` snapshot on 2026-12-11, when Effect UI shipped in `effect` | Required. Elm-style components, Commands/Queries as values, Story/Scene/Play tests. |
| App logic | Effect v4 (`effect@4.2.x`): `Context.Service` + Layers, `Schema.TaggedError`, Schema-decoded IPC | Required. |
| Styling | Tailwind v4 with `@theme` tokens, light/dark via `prefers-color-scheme` + manual override | Kit is headless; data attributes map to Tailwind variants. |
| Icons | `unplugin-icons` + `@iconify-json/solar`, compiled to raw SVG strings, rendered by one `Icon` view function | Required. Solar "linear" weight for chrome, "bold" for state markers. No other icon source. |
| SQL editor | **CodeMirror 6** (`@codemirror/lang-sql` PostgreSQL dialect, schema completion) mounted with `Mount.makeStream` | ~150 kB vs Monaco's ~3 MB and web-worker setup; first-class Postgres dialect and schema-aware completion; easy theming via CSS variables. |
| Rust Postgres client | `tokio-postgres` + `deadpool-postgres` (pool per session) + `postgres-native-tls` | Mature async client, cancel tokens, notices via the connection future. native-tls maps cleanly onto the five libpq SSL modes (`danger_accept_invalid_certs` / `_hostnames`) and uses the OS trust store (Keychain on macOS) for `verify-full`. |
| Secrets | `keyring` crate v3 (`apple-native`, `windows-native`, `sync-secret-service`) behind Tauri commands | Keychain / Credential Manager / Secret Service. Service `com.danzabrotski.datadan`, account `connection:<id>`. |
| Files | `tauri-plugin-dialog` (save/open dialogs), `tauri-plugin-clipboard-manager` (copy) | Reliable in WKWebView; no secrets involved. |
| Tests | Vitest + `@effect/vitest` (services, Story/Scene/Play); Rust integration tests with `testcontainers` (Postgres 16) | Required. |

## Design system

Ran `ui-ux-pro-max --design-system "database client developer tool desktop data grid" --density 9 --variance 2 --motion 3`:
pattern *App Shell (sidebar + filterable data table + detail panel)*, style *Minimalism & Swiss*,
dark-first slate palette with a green "run" accent, JetBrains Mono + IBM Plex Sans.

Applied with apple-design adjustments:

- **Style:** Swiss minimal + macOS materials. Flat, 1px hairline borders, no decorative shadows;
  depth only for floating layers (popovers, dialogs, palette): translucent material
  (`backdrop-filter: blur(20px) saturate(180%)`) + a soft shadow, solid fallback under
  `prefers-reduced-transparency`. Sidebar is a heavier material than the content.
- **Fonts:** UI text uses the **system font stack** (`-apple-system, BlinkMacSystemFont, "Segoe UI Variable", system-ui`)
  instead of IBM Plex Sans — apple-design: "default to the platform's system font"; it ships optical
  sizing and feels native in a desktop shell. Data cells, SQL and DDL use **JetBrains Mono Variable**,
  bundled via `@fontsource-variable/jetbrains-mono` (no remote fonts, CSP stays `self`). Tabular numerals on.
- **Type scale (dense tool):** 11 / 12 / 13 (base) / 15 / 20 px; size-specific tracking (+0.01em at 11px, 0 at 13, −0.01em at 20).
  Line-height 1.35 in chrome, 1.5 in prose.
- **Palette (OKLCH tokens, three layers):** primitives (`--gray-0..12`, `--blue-*`, `--green-*`, `--red-*`,
  `--amber-*`) → semantic (`--bg`, `--bg-sidebar`, `--bg-elevated`, `--fg`, `--fg-muted`, `--border`,
  `--accent` (blue, selection/focus, macOS convention), `--run` (green), `--danger`, `--warning`,
  `--null` (muted italic), `--selection`) → component (`--grid-row-h`, `--grid-header-bg`, …).
  Light and dark are both first-class; theme follows the system with a manual override.
  All text pairs checked ≥ 4.5:1 (AA); muted text ≥ 4.5:1 on its own surface.
- **Connection colour tags:** 8 tags (gray, red, orange, yellow, green, teal, blue, purple), shown as a
  dot in tree, tabs and status bar; never the only signal (name always shown).
- **Density:** 26px grid rows, 28px tree rows, 32px toolbars, 8px spacing base (4/8/12/16/24).
- **Motion:** subtle. Critically damped feel: popovers/menus 140ms ease-out in, 100ms out, scale 0.97→1
  from `--transform-origin` (anchored to the trigger); dialogs 180ms; tabs indicator slides 200ms.
  All enter/exit use CSS transitions on the kit's `data-starting-style` / `data-ending-style`
  (never `@keyframes`), so every animation reverses from its current value when interrupted
  (interrupt-ui rule 1). Closing overlays get `pointer-events: none` immediately. Spinner is the only
  keyframe animation. `prefers-reduced-motion: reduce` → opacity cross-fades only, no scale/slide.
- **Feedback:** press feedback on pointer-down (`:active` scale 0.98, 80ms); hover 120ms.
- **States:** every async view has loading (skeleton rows / spinner after 150ms), empty (icon + one line +
  action) and error (message, detail, Retry) states. Errors are written for people: what failed, why,
  and what to do.

## Architecture

```
src/
  main.ts                 entry: mounts App, provides platform layers only
  App.ts                  root: workspace (tabs, sidebar, theme), global shortcuts, status bar
  domain/                 Schemas shared by everything: Connection, Catalog, Result, Query, Workspace, Errors
  drivers/                Engine-specific *pure* code behind the `Dialect` interface
    Dialect.ts            interface: quoting, literals, page/count SQL, edit SQL, statement splitter, URL parsing, tree layout
    postgres/             PostgresDialect implementation
  services/               Context.Service + Layers: Backend (Tauri IPC, Schema-decoded), Clipboard, Files, Clock-based helpers
                          each with `layerTauri` and an in-memory `layerMemory` test double
  queries/                Query.Service definitions (catalog, details, table pages, counts, history)
  components/             design-system view functions (Button, IconButton, Field, Menu styles, Icon, EmptyState, ErrorState…)
  features/
    connections/          connection list + editor dialog (form, URL paste, test)
    explorer/             schema tree sidebar + object details/DDL
    grid/                 data grid (VirtualGrid), cell renderers, copy/export, FK navigation, staged edits
    console/              SQL console (CodeMirror mount), result tabs, EXPLAIN view, history
    palette/              command palette (⌘K)
    shell/                tabs bar, status bar, theme
src-tauri/src/
  lib.rs                  Tauri setup, plugin registration, command handler list
  commands.rs             #[tauri::command] wrappers: decode request, call core, map errors
  error.rs                AppError (serialised, never carries secrets)
  secrets.rs              keyring wrapper (SecretStore trait + OS impl + in-memory impl for tests)
  profiles.rs             connections.json (metadata only) in app data dir
  history.rs              per-connection query history (JSONL), password literals redacted
  workspace.rs            workspace.json (tabs/layout)
  export.rs               streaming CSV/JSON export to a file
  driver/mod.rs           Driver + Session traits (engine-agnostic), shared result types
  driver/postgres/        PostgresDriver: connect (TLS modes), pool, catalog SQL, DDL, query/cursor, cancel, notices
```

**Engine boundary.** Engine-specific code lives only in `src/drivers/<engine>/` (TS, pure functions) and
`src-tauri/src/driver/<engine>/` (Rust). The UI talks to `Backend` (engine-agnostic IPC) and asks
`Dialect` (chosen by `profile.engine`) for any SQL text or engine vocabulary. Adding MySQL means a
`MysqlDialect`, a Rust `MysqlDriver`, and a new literal in `Engine`.

**Connection model.** `ConnectionProfile.transport` is a tagged union, `Direct` only in v1, so
`SshTunnel { host, port, user, auth }` can be added without touching profiles already saved.

**Sessions.** A session is (connection, database): Postgres connects per database, so expanding another
database in the tree opens another session. Each session has a deadpool pool (max 4) for catalog and grid
queries, plus one dedicated connection per console tab (session state, transactions, notices, cancel).
Read-only profiles connect with `default_transaction_read_only=on` *and* every write path
(`edits_apply`, console DML on a read-only session) is refused in Rust before reaching the server.

**Secrets.** The webview never receives a stored password. Saving sends `PasswordChange`
(`Keep | Set(value) | Clear`); `Set` goes straight to the keyring. Connecting sends only the connection
id; Rust reads the keyring. Test-connection of an edited profile sends `Set` only if the user typed a
password. The password field is `Schema.Redacted` in the Model, messages and Command args, so the Effect UI
message log, DevTools and history snapshots never hold it, and the form is a leaf component. Rust errors
are built from server error fields and never include the connection string. `connections.json`,
`history/*.jsonl` and `workspace.json` hold no secrets (history redacts `PASSWORD '…'` literals).
No webview localStorage/IndexedDB is used.

**Results.** Values travel as Postgres **text format** (`string | null`) plus per-column type metadata
(`typeName`, `category`). Text output is canonical (exact numerics, timestamptz with offset, arrays,
`\x` bytea hex, json), and round-trips into UPDATE/INSERT literals. Grid pages are `LIMIT/OFFSET` over a
stable order (primary key, else ctid) built by the dialect; console SELECTs run through a cursor
(`DECLARE … FETCH maxRows+1`) so an unbounded query never streams more than `maxRows`.

**Grid.** `VirtualGrid` from the kit (exact sizes, both axes windowed). Rows are fetched in pages of 200 by a
`queryMany` entry derived from the visible range (`ScrolledRows`), so scrolling to row 900k fetches only that
page. 1M rows × 26px = 26M px, under the 33.5M px layout limit; above 1.2M rows the grid shows windows of
1.2M rows with a window switcher. Pinned columns and the row-number gutter render in a zero-width
`position: sticky` overlay at the start of each row, so the virtual column window is untouched.

**Console statements.** The dialect splits the editor text into statements with offsets (aware of
quotes, dollar quotes, comments). The console runs them one by one through `query_run`; a server error
position (1-based, relative to the statement) plus the offset gives the editor range to highlight.
Transaction state is tracked per console connection in Rust (`idle | inTransaction | failed`).

## IPC contract

The TS Schemas in `src/domain/*.ts` are the source of truth; Rust serde structs mirror them with
`#[serde(rename_all = "camelCase")]`. Every command takes one argument named `request` (an object) and
returns `Result<T, AppError>`. Tagged unions use `_tag`.

| Command | Request | Response |
| --- | --- | --- |
| `connections_list` | – | `ConnectionProfile[]` |
| `connections_save` | `{ profile: ConnectionProfileInput, password: PasswordChange }` | `ConnectionProfile` |
| `connections_duplicate` | `{ id, newId, name }` | `ConnectionProfile` (secret copied in Rust) |
| `connections_delete` | `{ id }` | `null` (profile, keychain item, history, open sessions removed) |
| `connections_test` | `{ profile: ConnectionProfileInput, password: PasswordChange }` | `TestResult { serverVersion, latencyMs, tls }` |
| `session_open` | `{ connectionId, database: string \| null }` | `SessionInfo` |
| `session_close` | `{ sessionId }` | `null` |
| `catalog_databases` | `{ sessionId }` | `DatabaseInfo[]` |
| `catalog_schemas` | `{ sessionId }` | `SchemaInfo[]` |
| `catalog_objects` | `{ sessionId, schema }` | `ObjectInfo[]` |
| `catalog_details` | `{ sessionId, schema, name, kind, signature: string \| null }` | `ObjectDetails` |
| `catalog_completion` | `{ sessionId }` | `CompletionCatalog` |
| `query_run` | `{ sessionId, queryId, sql, maxRows, timeoutMs, target: { _tag: "Pool" } \| { _tag: "Console", consoleId } }` | `QueryResult` |
| `query_cancel` | `{ queryId }` | `boolean` |
| `console_transaction` | `{ sessionId, consoleId, action: "commit" \| "rollback" }` | `TransactionStatus` |
| `console_close` | `{ sessionId, consoleId }` | `null` |
| `edits_apply` | `{ sessionId, statements: { sql, expectedRows: number \| null }[] }` | `{ affectedRows: number[] }` |
| `history_list` | `{ connectionId, search: string \| null, limit }` | `HistoryEntry[]` |
| `history_clear` | `{ connectionId }` | `null` |
| `workspace_load` | – | `unknown` JSON or `null` |
| `workspace_save` | `{ state: unknown }` | `null` |
| `export_query` | `{ sessionId, sql, format: "csv" \| "json", path }` | `{ rows }` |
| `file_write_text` | `{ path, content }` | `null` |

`AppError` = `{ kind, message, detail, hint, code, position, statementIndex }` where `kind` ∈
`auth | unreachable | timeout | tls | tlsRequired | databaseNotFound | query | cancelled | readOnly |
notConnected | connectionLost | secretStore | storage | invalidInput | internal`. The TS side decodes it into
`BackendError` with a human message per kind.

## Changes during implementation (2026-12-10)

- **Pinned columns:** rendered in a zero-width `position: sticky` box at the start of each row (and of the
  header), on top of the virtual column window, so `VirtualGrid`'s windowing is untouched.
- **Sticky header vs. scrolling:** the kit aligns rows to the viewport edge and doesn't know the header, so a
  row near the top is placed by offset (or `align: "end"` for the first rows); mouse clicks never scroll.
- **Tab contents** are all rendered (inactive ones `hidden`) rather than `keepAlive`, so their props stay fresh
  (`active` gates each tab's document shortcuts). Every tab has a failure fallback with the cause and
  "Reload tab".
- **Tooltips** are CSS (`data-tooltip`, delayed 600 ms, never block clicks) instead of kit `Tooltip`s, which
  would need Model state per icon button.
- **SSL mode** and console limit use native `<select>`s: on macOS they open the native menu.
- **Dev HTTP bridge** (`--features dev-bridge`): serves `AppCore` to the Vite page so the real backend can be
  driven end to end in a headless browser. Never bundled.
- **Tauri crates/npm versions** pinned to the same minors (2.12 / dialog 2.8): Tauri 2.13 needs a newer Rust
  than the 1.90 toolchain.

## Design review (2026-12-10)

Reviewed against ui-ux-pro-max (Quick Reference §1–§3, pro-rules checklist adapted to desktop) and
apple-design, on screenshots of every screen in light and dark (headless Chromium) and against the real
PostgreSQL 16 sample database.

### ui-ux-pro-max

| Area | Check | Result |
| --- | --- | --- |
| Accessibility | Text contrast ≥ 4.5:1 | Measured from the OKLCH tokens: light fg 17.3, muted 6.8 (6.2 on sidebar), subtle 5.0–5.5, NULL 4.85, accent 5.0, danger 5.4, warning 5.0, success 4.5; dark fg 15.0, muted 8.0, subtle 5.6–6.2, NULL 4.7, accent 6.1. White on accent 5.0, white on run 4.5. Hairline borders (1.3:1) are decorative; inputs use `--border-strong` and a focus ring. |
| | Keyboard | Tree (ARIA tree, active descendant, arrows/Home/End/Enter/⇧Enter/⌘R/Delete), grid (arrows, ⌘arrows, PageUp/Down, Enter/F2 edit, Space viewer, ⌘C/⌘A, Delete stages), palette (combobox + listbox), tabs (`role=tablist`), every action reachable from ⌘K. |
| | Focus | 2 px accent `:focus-visible` ring everywhere; grid focus cell outlined; editor focus from "Show in editor". |
| | Names/roles | Icon buttons have `aria-label` + tooltip; decorative icons `aria-hidden`; kit parts supply dialog/menu/tab ARIA; status bar and running timer are `role=status`/`aria-live`. |
| Interaction | Feedback on press | `.pressable` scales to 0.97 on `:active` (80 ms); hover 120 ms. |
| | Loading / empty / error | Spinner after 150 ms (no flash); skeleton cells while a page loads; empty states with an action; every error shows title, server message, detail, advice/hint and Retry. |
| | Destructive actions | Delete connection uses an AlertDialog (focus on Cancel); edits are staged and previewed; EXPLAIN ANALYZE of a write is refused outside a transaction. |
| Performance | Large lists | Grid and result tables are virtualized on both axes; pages fetched only for the visible range and cancelled on the server when no longer needed; 1M-row table scrolled to row 500,001 fetching one page. |
| Style | Consistency | One icon set (Solar, linear for chrome, bold only for the Run glyph), 16/14/12 px icon sizes, one radius scale, one popup material, semantic tokens only. No emoji. |
| Typography | Scale and tracking | System UI font (11/12/13/15/20 px), JetBrains Mono for data and SQL with tabular numerals; size-specific tracking. 13 px base is the macOS standard for dense tools (below the web 16 px guideline on purpose). |
| Animation | Timing, reduced motion | 80–180 ms, exits faster than entries, transform/opacity only; reduced motion → opacity only, spinner slowed. |
| Forms | Labels and errors | Visible labels, errors under the field after the first submit, SSL mode explained under the select, URL paste confirms what it filled. |
| Desktop adaptations | n/a | 44 pt touch targets and 375 px breakpoints don't apply to a desktop data tool (min window 960×600); controls are 24–28 px as in native macOS apps. |

### apple-design

| Principle | How it's applied |
| --- | --- |
| Response | Press feedback on pointer-down; grid cells select on `pointerdown`; FK links act on press. |
| Interruptibility | All enter/exit motion is CSS transitions on the kit's `data-starting-style` / `data-ending-style` (never keyframes), so closing a menu mid-open reverses from where it is; closing overlays stop catching pointer events at once; no `isAnimating` guards anywhere. |
| Spatial consistency | Popovers and menus scale from `--transform-origin` (their trigger); dialogs rise 6 px and fade, and leave the same way. |
| Materials & depth | Sidebar is a heavier surface than the content; floating layers use translucent material (blur 20 px, saturate 180 %) with a soft shadow; solid under `prefers-reduced-transparency`, bordered under `prefers-contrast: more`. |
| Typography | Platform font for chrome, tight tracking only on the 20 px title, looser leading in prose than in chrome. |
| Reduced motion | `prefers-reduced-motion: reduce` swaps scale/slide for cross-fades and keeps state colour changes. |
| Familiarity | macOS conventions: overlay title bar with traffic lights, ⌘ shortcuts, native selects and menu bar (with ⌘W/⌘T/⌘N left to the app), context menus everywhere. |
| Agency / forgiveness | Edits are reversible until committed (Discard), commits are atomic, and confirmations are kept for the one irreversible act (deleting a connection). |

### Interruptibility pass (interrupt-ui)

| Where | Interrupted by | Result |
| --- | --- | --- |
| Context menus, Export menu, Columns popover | Escape / outside click while opening | Reverses from the current opacity/scale (transition on `data-ending-style`); no jump. |
| Dialogs (connection, review, delete, palette) | Close while opening | Same; the kit holds the element until the transition ends, then unmounts. |
| Tab switch, theme toggle | Repeated quickly | State changes on the click; no animation gates input. |
| Running query | Cancel mid-run, run again | Run is disabled while a statement runs on the same connection (the server can't run two); Cancel is always available (button, ⌘., Esc, status bar). |

Not checked with a real pointer on a real Mac display: momentum/rubber-banding (no gesture-driven surfaces
in v1) and the exact feel of WKWebView scrolling at 120 Hz.
