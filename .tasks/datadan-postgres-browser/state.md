## Done (uncommitted: the repo is not a git repo yet)
- Frontend (Effect UI from effect 4.2.1): App shell, Explorer, ConnectionEditor, DataGrid, StructureView, SqlConsole, CommandPalette; Backend service + memory double; Postgres dialect.
- Rust backend: driver traits + Postgres driver, keychain secrets, profiles/history/workspace, export, macOS menu, dev HTTP bridge. dev/ sample DB (1M rows, SSL).
- Release prep: README, CONTRIBUTING, MIT LICENSE, GitHub Actions CI; .gitignore keeps build output, target/, node_modules and local agent skills out.
## Verified (2026-12-11)
- tsc clean; vitest 104/104; clippy -D warnings clean; lockfile frozen-install OK.
- Earlier: cargo test 51 unit + 3 Docker integration suites; E2E against real PG16 (SSL, 1M-row grid, FK follow, staged edits, console cancel/EXPLAIN, keychain-only secrets); pnpm tauri build produces a launching DataDan.app.
- Public-release audit: no secrets or personal paths in the 123 files git would commit; screenshot shows sample data only.
## Open
- Owner: git init, first commit, push to github.com/danzabrotski/datadan (decide whether .tasks/ is published).
- Not verified by hand in the real window: full keyboard pass and drag interactions.
- Dev DB container (dev/db.sh) may still be running.
