## Done
- `projects.rs` (ProjectStore + `migrate`), model types, `profiles.rs` v2, project commands in app/commands/lib/dev bridge. Uncommitted (danzabrotski: no commits).
- `projectId` is optional on the wire (`#[serde(default)]`, empty = not given): falls back to the saved profile's project, else `default`.
- `projects_delete` is serialised by a mutex in AppCore.
## Verified
- `cargo test` (lib 66, tests/projects.rs 9, Docker suites) green; clippy clean with and without `--features dev-bridge`.
- 0.1 frontend `makeBackend` driven against the bridge on a v1 data folder: list, create, edit, duplicate, delete; `.bak` + `projects.json` written.
## Open
- Uncommitted: src-tauri/src/{model,profiles,projects,app,commands,lib}.rs, src/bin/dev_bridge.rs, tests/common/mod.rs, tests/projects.rs, README.md.
## Next
- project-client removes the fallback in `AppCore::resolve_project`.
