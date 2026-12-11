# Development tools

## Sample database

`docker-compose.yml` runs PostgreSQL 16 with SSL on (the image's self-signed
snakeoil certificate) on `localhost:54329`. On first start it loads
`initdb/01-sample.sql`:

- schemas `public`, `sales`, `inventory` and `analytics`
- tables with primary and foreign keys, enums, triggers, a sequence, views, a
  materialized view, overloaded functions and a partitioned table
- volume for the grid: `public.events` has 1M rows, `analytics.page_views` 100k,
  and `analytics.wide_metrics` has many columns

| | |
| --- | --- |
| host / port | `localhost` / `54329` |
| user / password | `datadan` / `datadan` |
| database | `sample` |
| URL | `postgres://datadan:datadan@localhost:54329/sample?sslmode=require` |

```sh
dev/db.sh up      # start it and wait until the sample data is loaded (the first start takes a while)
dev/db.sh down    # stop it; the data is kept in a Docker volume
dev/db.sh reset   # delete the volume and load the sample data again
dev/db.sh psql    # psql in the container; extra arguments are passed on
```

These credentials are for this local container only.

The Rust integration tests (`pnpm test:rust`) don't use this database: they
start their own throwaway container through testcontainers, so only Docker has
to be running.

## Dev bridge

`src-tauri/src/bin/dev_bridge.rs` serves the Rust backend (`AppCore`) over HTTP
so the UI running in an ordinary browser can talk to it. Use it to test end to
end in a browser or with browser automation, without the Tauri window. It is
built only with the `dev-bridge` feature and is never part of the app.

```sh
pnpm dev
cargo run --manifest-path src-tauri/Cargo.toml --features dev-bridge --bin datadan-dev-bridge
# open http://localhost:1420/?bridge=http://127.0.0.1:4777
```

- `POST /invoke/<command>` takes the same JSON body as the Tauri command
  (`{"request": …}` or empty) and answers with its JSON result, or status 400
  and the serialised `AppError`.
- `--port <n>` changes the port (default `4777`).
- `--data-dir <path>` keeps profiles, history and the workspace in that folder;
  by default each run uses a new temporary folder.
- `--keychain` stores passwords in the OS keychain; by default they are kept in
  memory and lost when the bridge exits.

The bridge listens on `127.0.0.1` only. It refuses requests from any browser
origin other than `http://localhost:1420` (status 403), so other web pages open
in your browser can't send it commands. Clients that send no `Origin` header,
such as `curl`, are allowed.
