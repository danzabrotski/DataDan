## Implemented

- Shared Cargo workspace and Tauri-free core. Desktop continues to own migrations, password changes, history, connection editing and shell installation.
- Target-bound CLI grants, configuration locks, repeated authorization checks, independent catalog sessions and a bounded, parameterized PostgreSQL read-only cursor with cancellation.
- Terminal commands, JSON v1 projections and fixtures, shell completions, user-owned launchers, Settings and connection editor controls.
- Target-aware Tauri packaging, isolated PostgreSQL CI and a native package workflow. See docs/cli.md and docs/cli-release.md.

## Verified locally

- 158 frontend tests, typecheck and production frontend build passed.
- Workspace Clippy with warnings denied and all 106 Rust tests passed with Docker and the sample PostgreSQL 16 database. Live CLI tests used temporary profiles and in-memory secrets.
- Standalone locked CLI build and dependency tree passed. Built the macOS arm64 debug and release apps and checked the bundled command.
- Left the version at 0.3.0 pending the coordinated release bump. No changes to the user's shell, real profiles or stored credentials.

## Remaining release verification

Run CLI package checks on native Windows, Linux and macOS runners. Verify signed installer lifecycle, app launch/focus and OS keychain access on clean test accounts, following docs/cli-release.md. The local macOS executable had an ad hoc signature. A temporary macOS home produced a sanitized keychain error. No distribution credentials were used.
