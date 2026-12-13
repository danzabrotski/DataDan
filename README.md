<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="112" alt="DataDan icon">

# DataDan

**A fast desktop client for PostgreSQL, built with Tauri, Rust and Effect.**

[![CI](https://github.com/danzabrotski/datadan/actions/workflows/ci.yml/badge.svg)](https://github.com/danzabrotski/datadan/actions/workflows/ci.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri&logoColor=white)](https://tauri.app)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-supported-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org)
[![Effect](https://img.shields.io/badge/built%20with-Effect-black)](https://effect.website)

[Features](#features) · [Getting started](#getting-started) · [CLI](docs/cli.md) · [Development](#development) · [Architecture](#architecture) · [Contributing](#contributing)

</div>

<br>

![DataDan showing the schema explorer and a million-row table in the data grid](docs/screenshot.png)

DataDan is a desktop app for browsing, editing and querying databases. It
supports PostgreSQL today. The UI and the backend reach the database only
through engine interfaces, so other engines can be added without changes to the
UI. Million-row tables scroll smoothly, and passwords never leave the OS
keychain.

## Features

[What changed in 0.3.0](docs/0.3.0.md)

### Projects

- Group connections into projects. A switcher at the top of the sidebar shows
  the active project's icon and name; the Explorer and ⌘K list only its
  connections, and each project keeps its own open tabs, so switching back
  brings them all back, console drafts included. Open sessions stay connected
  while you're in another project.
- Give a project an icon from an image file (PNG, JPEG, GIF, WebP, ICO or SVG,
  up to 2 MB) or from an address. A website's address uses the site's own
  icon. DataDan keeps a copy, so the icon works offline and nothing is fetched
  again at launch.
- Move a connection to another project from its editor; its open tabs move
  with it. Deleting a project deletes its connections and their saved
  passwords, after a confirmation that says how many there are.
- Connections from 0.1 are in a project named **Default project**, created on
  the first launch of 0.2. A new install starts with it too.

### Saved queries and favorites

- Choose **Save query…** in a console or **+** next to a history entry.
  Saved Queries belongs to the current project. Use **+** to create a folder,
  the import button for a UTF-8 `.sql` file, or **…** on a query to rename,
  move, duplicate, export or delete it.
- Open a query from the sidebar or ⌘K. Check the connection and database
  and choose **Open in console**. This creates a draft. Run it when ready,
  and use **Save query…** to update the saved copy.
- Star a saved query, or select an object in the Explorer and press **F**
  or use its context menu. Favorites appear above Saved Queries. Object
  favorites follow a connection between projects. Saved SQL stays in the
  project where you saved it, even if you delete the connection.

### Connections

- Create, edit, duplicate, delete and test connections.
- Pick an SSL mode (`disable`, `prefer`, `require`, `verify-ca` or
  `verify-full`) with an optional CA file, set a connect timeout, or make the
  connection read-only.
- Paste a `postgres://` URL or libpq `key=value` settings to fill in the form.
- Pick Development, Staging, Production or a custom environment. The
  Explorer and tab bar show the label. Existing connections start unset.
- Production has two independent confirmations, both initially on. The
  console checks the selected statements or the entire batch before starting
  and previews detected writes. The grid asks you to acknowledge the target
  when reviewing staged edits, including edits from a row form.
  SQL detection uses keywords and can miss side effects inside functions
  or dynamic SQL. Use database permissions or a read-only connection to
  enforce access restrictions.
- Passwords are stored only in the OS keychain.

### Terminal and automation

In **Settings → DataDan CLI**, install the bundled `datadan` command. Give
a saved connection catalog or read-only SQL access in the connection editor.
Then quit Desktop and run `datadan connections list --json`. See the
[CLI guide](docs/cli.md) for shell setup, examples and the JSON contract.

### Schema explorer

The tree goes from connection to databases and schemas, then to tables, views,
materialized views, functions, sequences and enum types. It loads lazily, can be
refreshed and filtered, and works entirely from the keyboard.

### Structure

Each table shows its columns with primary and foreign key markers, indexes,
constraints, foreign keys in both directions, triggers, row estimate and sizes.
Its DDL is read-only and has a Copy button.

### Data grid

- The grid is virtualized and paged. It fetches 200 rows per page, and only for
  the visible range, so million-row tables scroll smoothly.
- Sort by several columns (shift-click adds a key). Filter each column with
  quick filters such as `>10`, `!=x`, `null`, `!null` or a substring, or write
  a raw `WHERE`.
- Resize, reorder, hide and pin columns. DataDan remembers these choices,
  sorting, quick filters and the applied WHERE condition for each table or
  view. **Table views** saves named layouts and lets you restore, rename
  or delete them. **Reset layout** clears the current filters and layout
  while keeping named views. Following a foreign key uses a temporary filter.
- Cells display values by type and tell NULL apart from an empty string. That
  covers numbers, booleans, timestamps, JSON, arrays, bytea and UUIDs, and long
  text opens in a value viewer.
- Copy rows as TSV, CSV, JSON or `INSERT` statements, export all rows to CSV or
  JSON, and follow foreign keys in either direction.
- Click a row number to select the row. ⇧-click selects a range, ⌘-click
  (Ctrl-click on Windows and Linux) adds or removes a single row, and the
  corner cell or ⌘A selects all. The toolbar shows how many rows are selected,
  with Delete (⌫) to stage their deletes and Restore to take them back.

### Row form

Open a row as a form with ⇧↵, a double-click on its row number, the toolbar's
expand button, or "Open row in form…" in the context menu. The form lists every
column, hidden ones too, with its type, key markers and full value. It tells
NULL apart from an empty string, shows booleans as a picker, and puts long text
and JSON in text areas.

On editable tables the fields edit like cells. Enter stages them (⌘↵ in a text
area), ↑ and ↓ in the header step to the neighbouring row and stage what you
typed, and Esc discards. Views and read-only connections get a read-only form,
and Copy as JSON copies the row.

### Editing

Tables with a primary key support inline edits, inserts and deletes. DataDan
stages the changes, previews them as SQL and commits them in one transaction.
If any statement changes a different number of rows than expected, the whole
transaction rolls back. Read-only connections can't write.

### SQL console

- CodeMirror 6 with PostgreSQL highlighting and completion for schemas, tables
  and columns.
- ⌘↵ runs the statement under the cursor (or the selection), and ⇧⌘↵ runs
  everything.
- Each statement gets its own result tab with row count, duration and notices.
  Errors are underlined where they occur.
- `EXPLAIN` and `EXPLAIN ANALYZE` show as a plan tree.
- Cancel a query with ⌘., see the transaction state and commit or roll back,
  and search each connection's query history.

### Workspace

Each project's tabs and expanded tree nodes, the active project, the sidebar
width and the theme are restored on relaunch.
Light and dark themes follow the system, and ⌘K opens a command palette with
every object, tab and action.

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| ⌘K | Command palette |
| ⌘T | New console |
| ⌘W | Close tab |
| ⌘1…⌘9, ⇧⌘[ ⇧⌘], ⌃Tab | Switch tabs |
| ⌘B | Toggle sidebar |
| ⌘N | New connection |
| ⌘R | Refresh the grid or tree |
| ⌘↵ / ⇧⌘↵ | Run statement / run all |
| ⌘E / ⇧⌘E | Explain / explain analyze |
| ⌘. or Esc | Cancel the running query |
| ⌘S | Review and commit staged edits |

In the data grid

| Shortcut | Action |
| --- | --- |
| Enter or F2 | Edit the cell |
| Space | Open the value viewer |
| ⌘C / ⌘V | Copy / paste |
| ⌘A | Select all |
| Arrow keys | Move between cells |
| ⇧↵ | Open the row in a form |
| ⌫ or Delete | Stage a delete of the selected rows, or restore them if already staged |

## Getting started

You need

- Node 22 or newer and pnpm 11
- Rust 1.90 or newer (stable)
- Docker, for the sample database and the backend's integration tests
- The [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS,
  which means the Xcode command line tools on macOS. On Linux you also need
  `libssl-dev`, `libsecret-1-dev` and WebKitGTK.

Then clone the repository, start the sample database and run the app.

```sh
git clone https://github.com/danzabrotski/datadan.git
cd datadan
pnpm install
dev/db.sh up        # PostgreSQL 16 with SSL on localhost:54329, sample data (1M-row public.events)
pnpm tauri dev      # the app, with hot reload
```

To connect to the sample database, use user `datadan`, password `datadan` and
database `sample` on `localhost` port `54329`, or paste this URL into the
connection dialog.

```
postgres://datadan:datadan@localhost:54329/sample?sslmode=require
```

`dev/db.sh down`, `reset` and `psql` manage the database. See
[dev/README.md](dev/README.md) for what the sample data contains.

### Build

```sh
pnpm tauri build    # macOS: target/release/bundle/macos/DataDan.app and a .dmg
```

## Development

```sh
pnpm tauri dev      # the app, with hot reload
pnpm dev            # the UI alone in a browser, on an in-memory demo backend
pnpm typecheck      # tsc, strict + exactOptionalPropertyTypes
pnpm test           # Vitest: services, dialect, Story/Scene/Play component tests
pnpm test:rust      # cargo test: unit tests + integration tests against PostgreSQL in Docker (testcontainers)
```

`pnpm dev` also starts the Effect UI DevTools overlay and its MCP server at
`http://127.0.0.1:4774/mcp`, for inspecting messages and Model diffs.

### Testing end to end in a browser

A development-only HTTP bridge lets the UI in a browser drive the real Rust
backend without the app window. It is never bundled into the app.

```sh
cargo run --manifest-path src-tauri/Cargo.toml --features dev-bridge --bin datadan-dev-bridge
# then open http://localhost:1420/?bridge=http://127.0.0.1:4777
```

The bridge keeps passwords in memory and uses a temporary data folder, unless
you pass `--keychain` and `--data-dir <path>`. [dev/README.md](dev/README.md)
lists all of its options.

## Architecture

```
src/                       Effect UI frontend (TypeScript)
  main.ts                  entry: mounts App, provides platform Layers (Tauri IPC, clipboard, dialogs)
  App.ts                   root: sidebar, tabs, status bar, palette, workspace save/restore, shortcuts
  domain/                  Effect Schemas for every IPC payload, the workspace and errors
  drivers/                 engine dialects: Dialect.ts (interface) + postgres/PostgresDialect.ts
  services/                Backend (IPC, Schema-decoded, typed BackendError) + in-memory double; Platform
  queries/                 Query.Service definitions (sessions, catalog, rows, counts, history)
  components/              design system: tokens are in styles.css; Icon (Solar), buttons, states
  features/                projects (switcher, editor), explorer, connections, grid, structure, console, palette
  shell/                   tab bar, status bar, pure workspace operations (tabs per project)
crates/datadan-cli/        terminal commands, completions, JSON v1 and subprocess tests
src-tauri/src/             Desktop lifecycle, installation, icons, history and workspace
  app.rs                   AppCore: every command's logic, independent of Tauri
  commands.rs              thin #[tauri::command] wrappers
  cli_install.rs           per-user command installation and ownership checks
  icons.rs, favicon.rs     project icon fetching, rendering and storage
crates/datadan-core/src/   shared model, errors, storage, grants and bounded operations
  driver/mod.rs            Driver + Session traits (the engine boundary)
  driver/postgres/         tokio-postgres driver: TLS modes, pools, catalog, DDL, cursors, cancel, notices
  secrets.rs               OS keychain (keyring) behind a SecretStore trait
  projects.rs              projects + the startup migration into Default project
  profiles.rs              saved connection metadata and target-bound CLI permissions
dev/                       docker-compose PostgreSQL with SSL, sample data, db.sh
```

All application logic is written with Effect. Services are `Context.Service`s
provided as Layers, failures are typed (`BackendError` with a `kind`), and the
UI decodes every IPC response with its Schema before using it. Components follow
the Elm architecture, with a Schema-typed Model and messages, pure `update` and
`view` functions, side effects as Commands and data as Queries. Queries are
cached and shared, and the server cancels them once nothing needs them.

### Adding a database engine

The UI never writes SQL or names an engine directly. To add an engine

1. On the frontend, implement `Dialect` (`src/drivers/Dialect.ts`). It covers
   identifier quoting, literals, the grid's page and count SQL, edit
   statements, the statement splitter, URL parsing and how the explorer groups
   object kinds. Register it in `src/drivers/dialects.ts` and add the engine to
   `Engine` in `src/domain/Connection.ts`.
2. On the backend, implement `Driver` and `Session`
   (`crates/datadan-core/src/driver/mod.rs`) in `crates/datadan-core/src/driver/<engine>/`, and
   route the engine in `driver_for`.

The IPC contract (`src/domain/*.ts` ↔ `crates/datadan-core/src/model.rs`) is
engine-neutral. Connection profiles carry a `transport` union, with only
`Direct` today, so SSH tunnels can be added later without migrating saved
profiles.

## Credential storage

- Passwords are stored only in the OS secure store (macOS Keychain, Windows
  Credential Manager or the Linux Secret Service), under the service
  `com.danzabrotski.datadan` and the account `connection:<id>`.
- The app data folder holds `projects.json` with the projects,
  `project-icons/` with a copy of each project's icon (PNG or SVG),
  `connections.json` with profile metadata only, `workspace.json` with each
  project's tabs, saved SQL, favorites and table layouts, and query history in
  `history/<id>.jsonl`. The first launch of 0.2 keeps the 0.1
  `connections.json` as `connections.v1.json.bak`. The history redacts
  `PASSWORD '…'` literals and connection strings. Console drafts, saved queries
  and filters are stored as plain text exactly as entered. Keep secrets out of
  them. Environment labels and confirmation settings live in `connections.json`.
- The webview never receives a stored password. Saving sends a
  `PasswordChange` (`Keep`, `Set` or `Clear`), and connecting sends only the
  connection id, so Rust reads the keychain itself. In the UI the password is a
  `Schema.Redacted` value, so the message log and DevTools show `<redacted>`.
  The app uses no localStorage or IndexedDB.
- Errors are built from the server's error fields and never contain the
  connection string or password. Logs record only command names, durations and
  error kinds.
- Deleting a connection deletes its keychain item, its history and its open
  sessions. Deleting a project does so for each of its connections.

You can check this on macOS. Save a connection, then run these two commands.

```sh
security find-generic-password -s com.danzabrotski.datadan -a connection:<id>
grep -r <password> ~/Library/Application\ Support/com.danzabrotski.datadan
```

The first shows the keychain item, which Keychain Access also lists under the
same service. The second finds nothing.

## Contributing

Bug reports, ideas and pull requests are welcome.
[CONTRIBUTING.md](CONTRIBUTING.md) covers setup, the checks to run before a pull
request, and how the code is organised.

## License

DataDan is released under the [MIT License](LICENSE). Copyright © 2026 Dan
Zabrotski.
