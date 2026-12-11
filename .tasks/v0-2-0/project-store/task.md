---
status: DONE
priority: normal
depends_on: []
finishes_after: []
assignee: null
claimed_by: null
claimed_at: null
claimed_session: null
created: "2026-12-11T19:02:28Z"
updated: "2026-12-11T19:16:09Z"
---

# Projects in the Rust backend: store, Default project migration, commands

## Description

Add projects to the Rust backend (`src-tauri/src/`). The shapes and rules are
in the epic's `design.md` (sections Storage, IPC, Product decisions); this
task implements them, except the icon commands, which are
`v0-2-0/project-icons`. `Project.icon` exists in the model and is always
`null` here.

- `model.rs`: `Project`, `ProjectInput { id, name }`, the request structs;
  `ConnectionProfileInput` gains `project_id` (`projectId` on the wire).
- New `projects.rs`: `ProjectStore` over `<app_data_dir>/projects.json`,
  built like `ProfileStore` in `profiles.rs` (mutex, `fsutil::atomic_write`,
  a damaged file is a Storage error with a hint).
- `profiles.rs`: file version 2; read v1 too. The migration into the
  `default` project, with the one-time `connections.v1.json.bak`, runs once
  when `AppCore` is built (`app.rs`), before any command is served. It also
  gives a fresh data folder its Default project and repairs a `projectId`
  that names a missing project.
- `app.rs`, `commands.rs`, `lib.rs` (invoke handler) and the dev bridge
  (`src/bin/dev_bridge.rs`): `projects_list`, `projects_save`,
  `projects_delete`. `connections_save`, `connections_test` and
  `connections_duplicate` check that `projectId` names a project; duplicate
  keeps the source's project.
- Until `v0-2-0/project-client` lands, the frontend sends no `projectId`:
  accept it as optional (`#[serde(default)]`), falling back to the existing
  profile's project, else `default`. `project-client` makes it required.
- `projects_delete`: refuses the last project (InvalidInput with a hint);
  closes the sessions of its connections, deletes their keychain secrets and
  profiles, then the project. Connections go first, so a crash part-way
  never leaves a connection in a missing project (the startup repair covers
  what remains).

## Acceptance criteria

- [ ] Unit tests: a v1 file migrates into Default project; the `.bak` is
      written once; running the migration twice changes nothing; a fresh
      folder gets one Default project; a dangling `projectId` is repaired;
      renaming keeps `id` and `createdAt`; name rules (empty, over 64 chars,
      duplicate ignoring case); deleting the last project is refused;
      deleting a project removes its profiles and their secrets.
- [ ] `connections_save` with an unknown `projectId` is InvalidInput.
- [ ] `pnpm test:rust` and `cargo clippy --all-targets -- -D warnings` clean,
      with and without `--features dev-bridge`.
- [ ] The 0.1 frontend still works against this backend (dev bridge or
      `pnpm tauri dev`): connections listed, created, edited, deleted.

## Notes
