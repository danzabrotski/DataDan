---
status: DONE
priority: normal
depends_on: []
finishes_after: []
assignee: null
claimed_by: null
claimed_at: null
claimed_session: null
created: "2026-12-12T02:20:00Z"
updated: "2026-12-12T03:19:28Z"
---

# Release v0.3.0 — Everyday productivity

## Description

Build on the project switcher introduced in 0.2.0. A user can save SQL, find
frequently used objects, identify the target environment and return to a
configured table. Each child owns its feature and tests. The release task
covers integration, upgrade checks, versioning and documentation.

## Acceptance criteria

- [ ] Complete all four child tasks and test the combined workflow. Save and
  favorite a query, open it against a labeled connection, customize a table,
  switch projects and relaunch. Verify each project restores its own data.
- [ ] Upgrade a 0.2.0 profile without losing projects, connections, passwords,
  tabs or drafts. Keep the 0.1 migration working and test a fresh install.
- [ ] Verify that moving or deleting a connection leaves no dangling shortcuts
  and that project deletion clears its saved data after confirmation.
- [ ] Update README features, local storage details and release notes. Set 0.3.0
  in package.json, src-tauri/Cargo.toml, Cargo.lock and tauri.conf.json.
- [ ] Run `pnpm typecheck`, `pnpm test` and `pnpm test:rust`. In `src-tauri`,
  run `cargo clippy --all-targets -- -D warnings`. Build with
  `pnpm tauri build` and smoke-test the packaged app.

## Notes
