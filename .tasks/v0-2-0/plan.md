# v0.2.0 plan

Each step is a child task; the start gates (`depends_on`) enforce the order.

1. `project-store` (Rust): projects, the Default project migration, the
   project commands. Keeps the 0.1 frontend working (optional `projectId`).
2. In parallel, once step 1 lands:
   - `project-icons` (Rust): icon from a file or URL, storage, data URLs.
   - `project-client` (TS): schemas, Backend, memory double, queries;
     makes `projectId` required. The icon wire shape is fixed in
     `design.md`, so it doesn't wait for `project-icons`.
3. `project-workspace` (TS): workspace v2, tabs per project, v1 migration.
4. `project-switcher` (UI): switcher, Explorer scoped to the active project,
   Project field in the connection editor, palette entries.
5. `project-icon-favicon` (Rust): a site's address as the icon URL uses the
   page's icon. Needs `project-icons` only; can run alongside steps 3–4.
6. `project-editor` (UI): create, rename, icon, delete. Needs steps 2 and 4.
7. The epic's own work:
   - version 0.2.0 in `package.json`, `src-tauri/Cargo.toml` (then
     `cargo update -p datadan` for `Cargo.lock`), `src-tauri/tauri.conf.json`;
   - `README.md`: Projects under Features; `projects.json`,
     `project-icons/` and `connections.v1.json.bak` in the app data folder
     section;
   - release notes, left in this task's `state.md` for danzabrotski to
     publish with the GitHub release;
   - the upgrade check below, then `pnpm tauri build`.

## Checks for every step

`pnpm typecheck`, `pnpm test`, `pnpm test:rust`,
`cargo clippy --all-targets -- -D warnings` (in `src-tauri/`). UI steps are
also driven in the real window, or through the dev bridge (`dev/README.md`),
against the sample database from `dev/`.

## Upgrade check (step 7)

Never against the real data folder in place. Copy
`~/Library/Application Support/com.danzabrotski.datadan` aside first, put a
0.1.0 `connections.json` and `workspace.json` with a few connections and
open tabs (data and console) in place, launch the 0.2.0 build, and check:
all connections in Default project, tabs restored, passwords still work,
`connections.v1.json.bak` present. Then restore the copy.
