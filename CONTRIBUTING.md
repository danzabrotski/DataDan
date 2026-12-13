# Contributing to DataDan

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Reporting a bug

Open an issue with:

- what you did, what you expected and what happened instead
- your OS and DataDan version, and the PostgreSQL version you connected to
- the error message, if there was one

Leave out passwords, connection strings and private data.

If you've found a security problem, such as a way to read stored passwords,
don't open a public issue. Report it privately through GitHub's
**Security → Report a vulnerability** on this repository.

## Setting up

Follow [Getting started](README.md#getting-started) and [Development](README.md#development) in the
README. In short:

```sh
pnpm install
dev/db.sh up        # sample PostgreSQL in Docker
pnpm tauri dev      # the app with hot reload
pnpm dev            # or the UI alone in a browser, on an in-memory demo backend
```

[dev/README.md](dev/README.md) describes the sample database and the dev bridge,
which lets a browser drive the real Rust backend.

## Before you open a pull request

Run the same checks as CI:

```sh
pnpm typecheck
pnpm test
cargo build --locked -p datadan-cli
cargo clippy --locked --workspace --all-targets --all-features -- -D warnings
pnpm test:rust      # needs Docker running
```

- Keep each pull request to one change, and say in the description what it
  changes and why.
- Add or update tests for what you change: Vitest for the frontend, unit tests
  or the integration tests in `src-tauri/tests/` for the backend. See the
  [CLI verification guide](docs/cli.md#building-and-verifying) for live subprocess tests.
- Update the README when a feature, shortcut or setup step changes.

## How the code is organised

The [Architecture](README.md#architecture) section of the README covers the
layout. The main rules:

- **Frontend:** all logic is in [Effect](https://effect.website) and the UI is
  in Effect UI. Every IPC payload has a Schema in `src/domain/`, and every
  response is decoded with it.
- **No engine-specific code in the UI.** SQL and engine details belong in a
  `Dialect` (`src/drivers/`) on the frontend and a `Driver` / `Session`
  (`crates/datadan-core/src/driver/`) on the backend. To add an engine, see
  [Adding a database engine](README.md#adding-a-database-engine).
- **Secrets stay in the OS keychain.** The webview never receives a stored
  password, and errors, logs and history never contain one. See
  [Credential storage](README.md#credential-storage).

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE).
