---
status: DONE
priority: normal
depends_on: []
finishes_after: []
assignee: null
claimed_by: null
claimed_at: null
claimed_session: null
created: "2026-12-10T17:29:29Z"
updated: "2026-12-11T16:50:52Z"
---

# DataDan: production-grade desktop database browser (PostgreSQL first)

## Description

Build **DataDan**, a professional, production-grade desktop app for connecting
to databases and browsing their data quickly and comfortably. The first release
supports **PostgreSQL only**. The architecture must still make other engines
easy to add later, through a driver/dialect interface with no Postgres-specific
code in the UI.

### Starting point

The repo is a fresh **Tauri 2 + Vite + vanilla TypeScript** scaffold (`src/`,
`src-tauri/`, `index.html`, pnpm). Keep Tauri as the desktop shell. Rename the
product from `data-dan` to `DataDan` (`productName`, window title, README) and
replace the template content (`src/main.ts`, `src/styles.css`, template assets,
README).

### Required stack

- **Effect** (v4, which Effect UI builds on) for all application logic:
  services as `Context.Service` + Layers, typed errors, Schema for every
  boundary (IPC payloads, stored connection profiles, query results). Follow
  the project skill `.claude/skills/effect-ts`.
- **Effect UI** (`effect/ui`, `effect/ui/html`, `effect/ui/kit`, shipped in
  `effect` 4.2+, plus `@effect/ui-devtools` from npm) for the whole frontend.
  Follow `.claude/skills/effect-ui`. Its `references/setup.md` → "Add to an
  existing project" covers this Vite/Tauri case. Effect UI is marked
  experimental, so read the installed guides
  (`node_modules/effect/ai-docs/src/90_ui/<topic>/LLMS.md`) and the kit
  components' JSDoc (`node_modules/effect/src/ui/kit/<Name>.ts`) before writing
  code. The installed docs win over the skill.
- **Icons:** `unplugin-icons` with the **Solar** set (`@iconify-json/solar`),
  wired into Vite. Use no other icon sources and no inline ad-hoc SVGs for UI
  icons.
- **Design:** the UI must look and feel like a polished, native-quality
  professional tool. Before designing or building any screen, apply the project
  design skills: `.claude/skills/ui-ux-pro-max` (choose a style, palette and
  font pairing suited to a dense developer/data tool), `.claude/skills/apple-design`
  (restraint, materials and depth, typography, spring motion, reduced motion),
  plus `design-system` (token architecture), `interrupt-ui` (every animation
  interruptible) and `animation-vocabulary` as needed.

### Product scope (v1)

1. **Connection manager**
   - Create, edit, duplicate, delete and test PostgreSQL connections: name,
     color tag, host, port, database, user, password, SSL mode (disable /
     prefer / require / verify-ca / verify-full, with an optional CA cert
     file), connect timeout, and optional read-only mode.
   - Paste/parse a `postgres://` connection URL.
   - "Test connection" shows the server version and latency, or a clear,
     actionable error (auth failed, host unreachable, SSL required, and so on).
2. **Secure credential storage**
   - Secrets (passwords and any future tokens) are stored **only** in the OS
     secure store: macOS Keychain, Windows Credential Manager, Linux Secret
     Service. Use a Rust-side keyring (e.g. the `keyring` crate, or a
     maintained Tauri plugin built on it) behind Tauri commands.
   - Non-secret profile metadata may live in the app data dir as
     Schema-validated JSON. It must never contain a secret.
   - Secrets never reach logs, error messages, the webview's persistent
     storage (localStorage/IndexedDB) or crash output. The frontend gets a
     secret only when it has to, ideally never: the Rust side resolves it when
     it opens the connection.
   - Deleting a connection removes its keychain entry.
3. **Database driver (Rust side)**
   - Connect from the Tauri backend with an async Postgres client
     (`tokio-postgres`/`sqlx` with TLS), using a connection pool per open
     connection. Expose typed Tauri commands. On the TS side, wrap them in an
     Effect service with Schema-decoded results and tagged errors.
   - Cancel running queries (`pg_cancel_backend` / the cancel token) and
     enforce a timeout.
4. **Schema explorer**
   - A sidebar tree: connection → databases → schemas → tables / views /
     materialized views / functions / sequences / enum types. It loads lazily,
     can be refreshed, and has a filter box.
   - Object details: columns (type, nullability, default, PK/FK markers),
     indexes, constraints, foreign keys (both directions), triggers, row
     estimate and size, and the DDL (read-only, with copy).
5. **Data grid**
   - Open a table or view into a virtualized grid that stays smooth on
     100k+ rows and wide tables. Use server-side pagination or keyset
     streaming, never loading everything.
   - Sort by column, filter (a per-column quick filter plus a raw `WHERE`
     box), resize / reorder / hide columns, pin columns, show the row count.
   - Type-aware cell rendering: NULL distinct from an empty string, booleans,
     numbers right-aligned, timestamps with time zone, json/jsonb pretty
     viewer, arrays, bytea as hex preview, uuid, long text truncated with an
     expand view.
   - Select cells and rows and copy them as TSV, CSV, JSON or SQL `INSERT`.
     Export the current result to CSV or JSON.
   - Follow a foreign key value to the referenced row.
6. **SQL console**
   - A query editor per connection (CodeMirror 6 or Monaco, mounted through an
     Effect UI `Mount`) with PostgreSQL syntax highlighting and autocomplete
     of schemas, tables and columns.
   - Run the statement under the cursor, the selection, or all statements.
     Multiple result tabs, plus row count, duration and notices/errors with
     the position highlighted in the editor.
   - `EXPLAIN` / `EXPLAIN ANALYZE` output shown readably.
   - Per-connection query history, searchable and persisted locally with no
     secrets.
7. **Editing (guarded)**
   - Inline cell edit, row insert, row delete on tables with a primary key.
     Changes are staged and previewed as SQL, then committed in one
     transaction or discarded. Disabled entirely for read-only connections.
8. **App shell and UX**
   - Native-feeling window: sidebar, tabbed workspace (data tabs and console
     tabs), status bar (connection, server version, transaction state, running
     query timer with a cancel button).
   - Light and dark themes following the system, with design tokens.
   - Keyboard-first: command palette (⌘K / Ctrl+K) to jump to any object or
     action, shortcuts for run, cancel, new console, close tab and refresh,
     full keyboard navigation of the tree and grid.
   - Every async operation has loading, empty and error states. Errors are
     human-readable and offer a retry. Accessible (focus rings, ARIA from the
     kit, contrast AA), and respects reduced motion.
   - Restore open tabs and layout on relaunch, without secrets.

### Out of scope for v1

Other database engines, cloud sync, SSH tunnels (design the connection model
so they can be added), schema-altering GUI (ALTER/CREATE dialogs), ER diagrams.

## Acceptance criteria

- [x] `pnpm tauri dev` launches **DataDan** (named so in the window title, app
      bundle and README); `pnpm tauri build` produces a working bundle on macOS.
- [x] The frontend is built entirely with Effect UI components. App logic uses
      Effect services/Layers with typed errors, and every IPC boundary is
      decoded with Schema. `tsc` passes in strict mode with no `any` escapes.
- [x] All UI icons come from `unplugin-icons` with the Solar collection.
- [x] Connections can be created, edited, tested, duplicated and deleted
      against a real PostgreSQL (14+), including SSL `require` and a
      wrong-password case with a clear error.
- [x] Passwords are stored in the OS keychain and in no file, log or webview
      storage. Verified by grepping the app data dir and logs after saving
      a connection, and by checking Keychain Access on macOS. Deleting a
      connection removes its keychain item.
- [x] The schema tree, object details and DDL work on a sample database with
      multiple schemas, views, materialized views, enums and FKs.
- [x] The data grid scrolls a 1M-row table smoothly (paged/streamed) and
      supports sort, filter, column resize/hide, copy in the listed formats,
      CSV/JSON export and FK navigation.
- [x] The SQL console runs single, selected and multiple statements, shows
      errors with their position, can cancel a long `pg_sleep`, keeps
      history, and autocompletes table and column names.
- [x] Staged edits preview their SQL and commit atomically. Read-only
      connections reject all writes.
- [x] Light and dark themes, a command palette and keyboard shortcuts work.
      Animations are interruptible and honor reduced motion. A design review
      against the ui-ux-pro-max and apple-design checklists is recorded in
      `design.md`.
- [x] Tests: Effect service tests (Layers with test doubles), Effect UI
      Story/Scene/Play tests for the key components, and an integration test
      of the Rust driver against a Postgres started in Docker/testcontainers.
- [x] README documents setup, development, build, the architecture (the
      driver interface for future engines) and the credential-storage model.

## Notes

- The repo is not yet a git repository; initialize it (ask the owner first) before the
  first commit.
- Record stack and design decisions (style/palette/fonts chosen, editor choice,
  Rust Postgres client, keyring approach) in `design.md`, and the build order
  in `plan.md`, before writing code.
