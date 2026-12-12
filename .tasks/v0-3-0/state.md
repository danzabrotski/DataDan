## Done
Implemented all four features. Updated package, Rust and Tauri versions to 0.3.0. Updated README and docs/0.3.0.md.
## Verified
- TypeScript, 154 frontend tests, 100 Rust tests including Docker, Clippy with warnings denied, git diff --check.
- App tests cover a 0.2 workspace, project switching, target selection, query favorites, layout restoration and deletion cleanup.
- Packaged DataDan.app reported version 0.3.0. Launched with a temporary home and verified successful workspace, project and connection loading.
## Open
- DMG packaging deferred per user. Finder denied Apple events during bundle_dmg.sh. No distribution or publishing performed.
- Uncommitted on main, including .tasks/v0-3-0/state.md and the following files.
README.md
package.json
src-tauri/Cargo.lock
src-tauri/Cargo.toml
src-tauri/src/model.rs
src-tauri/src/profiles.rs
src-tauri/tauri.conf.json
src-tauri/tests/common/mod.rs
src-tauri/tests/projects.rs
src/App.test.ts
src/App.ts
src/components/icons.ts
src/domain/Connection.ts
src/domain/Workspace.ts
src/drivers/postgres/PostgresDialect.test.ts
src/drivers/postgres/PostgresDialect.ts
src/features/connections/ConnectionEditor.test.ts
src/features/connections/ConnectionEditor.ts
src/features/console/SqlConsole.test.ts
src/features/console/SqlConsole.ts
src/features/explorer/Explorer.test.ts
src/features/explorer/Explorer.ts
src/features/explorer/tree.ts
src/features/grid/DataGrid.play.test.ts
src/features/grid/DataGrid.ts
src/features/palette/CommandPalette.test.ts
src/features/palette/CommandPalette.ts
src/features/projects/ProjectEditor.ts
src/shell/TabBar.ts
.tasks/v0-3-0/environments/log.md
.tasks/v0-3-0/environments/state.md
.tasks/v0-3-0/environments/task.md
.tasks/v0-3-0/favorites/log.md
.tasks/v0-3-0/favorites/state.md
.tasks/v0-3-0/favorites/task.md
.tasks/v0-3-0/log.md
.tasks/v0-3-0/persistent-layouts/log.md
.tasks/v0-3-0/persistent-layouts/state.md
.tasks/v0-3-0/persistent-layouts/task.md
.tasks/v0-3-0/saved-queries/log.md
.tasks/v0-3-0/saved-queries/state.md
.tasks/v0-3-0/saved-queries/task.md
.tasks/v0-3-0/task.md
docs/0.3.0.md
src/Workspace.play.test.ts
src/domain/Layout.test.ts
src/domain/Layout.ts
src/domain/Library.test.ts
src/domain/Library.ts
src/features/library/QueryLibrary.ts
