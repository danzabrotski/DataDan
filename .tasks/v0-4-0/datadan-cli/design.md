# DataDan CLI architecture

The desktop app and the CLI share Rust code and saved configuration. Each
process owns its own connections and transactions. Closing Desktop must
leave a running CLI query unaffected. Only `datadan app` launches Desktop.

## Workspace and dependency direction

```text
Cargo.toml                         workspace members, release profile
Cargo.lock                         shared dependency resolution
crates/datadan-core/src/
  model.rs, error.rs               domain types and typed failures
  projects.rs, profiles.rs         existing stores and configuration snapshot
  secrets.rs, fsutil.rs            OS keychain and storage primitives
  access.rs                        target resolution and CLI permissions
  operations.rs                    catalog and bounded read-only operations
  driver/mod.rs, driver/postgres/  Driver, Session, RunControl, PostgreSQL
crates/datadan-cli/src/
  main.rs, args.rs                 runtime, signals, clap, help, completions
  commands/                        project, connection, catalog, query, app
  output/                          terminal tables and JSON v1
  error.rs                         public error codes and process exit status
src-tauri/src/
  app.rs, commands.rs              desktop lifecycle, sessions and Tauri IPC
  cli_install.rs                   detect, install, repair and remove command
  bin/dev_bridge.rs                development adapter only
```

Both binaries depend on the core. Keep Tauri, WebView, shell installation
and frontend build scripts outside the CLI dependency graph. Keep clap,
terminal formatting and process exits out of the core. Keep PostgreSQL SQL,
TLS, type conversion and cancellation inside the driver.

Extract common modules from `src-tauri/src` in place of copying them.
Preserve `datadan_lib` imports with re-exports during migration. Split the
stored icon reference from icon fetching and rendering so reading a project
does not pull desktop image processing into the CLI. Keep workspace, history,
console sessions and icon downloads in Desktop. Check the existing dev
bridge and `src-tauri/tests` after each extraction.

## From shell to database

Example invocation using the sample database and an approved connection ID
stored in `DD_CONNECTION` by the caller.

```sh
datadan describe sales.orders --connection "$DD_CONNECTION" --json
```

1. Parse arguments into a typed command. Help, version and completion
   generation exit before opening storage. Commands return typed results to
   the renderer. Only `main` chooses the process exit status.
2. Resolve the same OS app data directory as Desktop for
   `com.danzabrotski.datadan`. Inject the path and `SecretStore` in tests.
   Read projects and profiles without calling `AppCore::new`, which runs
   `projects::migrate`. For older formats requiring migration, direct the
   user to open Desktop. Reject corrupt or unsupported versions unchanged.
3. Resolve the connection within its project and use its saved database
   unless an explicitly authorized database was requested. Reject ambiguous
   names. For listing, return approved metadata only. Desktop's current
   `connections_list` probes the keychain for every profile, so provide a
   metadata-only operation instead.
4. Check the requested operation in the core. Only after approval, fetch
   `connection:<id>` through `KeyringSecretStore` on a blocking worker.
   Never serialize `Secret`. Recheck target and permission after a slow
   keychain lookup, before opening a session and before dispatch.
5. Open a process-local session through `driver_for(engine)` using the
   approved profile and TLS settings. For `describe`, use `Session::details`
   with an `ObjectRef`. Project indexes and relationships from the same
   catalog types. Never build catalog SQL from CLI strings.
6. Finish or cancel the operation, close the session and render the bounded
   result. Scripts and agents use this same path. There is no desktop IPC
   dependency, shared pool, background listener or AI-specific privilege.

## Permissions and concurrent access

Desktop controls two separate actions. Installing the shell command grants
no database access. The connection editor controls CLI access with three
proposed levels, disabled by default, catalog only, or catalog and read-only
SQL. Expose these through the existing typed frontend Backend and Rust
commands. No CLI flag can raise the level.

Persist grants against stable IDs and the approved target settings. Invalidate
approval on a project move, endpoint, user, database, TLS or environment
change. Duplicates start disabled. Treat an unknown or missing grant as
disabled. Restrict catalog calls to approved databases, including discovery.
Document what metadata can disclose, such as names and view definitions.

Use a shared interprocess lock for short configuration reads and an exclusive
lock for Desktop profile, grant and migration changes. Existing store mutexes
only coordinate threads in one process. Retain atomic file replacement.
Check that the profile and grant still match on every read, including after
an interrupted update. Bound lock waits and release locks before keychain
prompts, network I/O and query execution. Reject changed snapshots rather
than silently switching targets. Revocation blocks subsequent operations.
It cannot recall rows or stop a statement already dispatched by another
process. Use least-privilege database roles for enforcement beyond the CLI.

## Query execution and cancellation

Introduce a shared `Session::query_read_only` operation for the CLI and
dashboard refresh. Accept SQL, bound parameters, row and byte limits, a
deadline and `RunControl`. Keep CLI grants and dashboard permissions
separate. Leave the desktop console's batch and transaction behavior intact.

- Use one connection for the entire operation. Start a read-only transaction,
  set a local statement timeout, prepare one statement and reject transaction
  control, batches and unsupported operations. Never fall back to the
  general console runner. Always roll back and discard a connection whose
  cleanup fails. Database privileges still matter for side-effecting functions.
- Fetch incrementally. Stop at the first row over budget, mark truncation
  and count only returned rows. Bound input and encoded output as well.
  Fail clearly when even one row cannot fit. Never emit half a JSON document
  because of a configured limit.
- Route Ctrl-C and deadline expiry through `RunControl::cancel`. Bound the
  cleanup wait, close the session and distinguish interruption from timeout.
  Apply deadlines to catalog reads as well. Skip console history and never
  replay a statement automatically.

## Stable automation contract

Map core types to explicit CLI response types. Desktop IPC changes must not
silently change command output. For example, this proposed v1 response
preserves duplicate labels, SQL NULL and a number above JavaScript's safe
integer range.

```json
{"version":1,"columns":[{"name":"n","type":"int8"},{"name":"n","type":"text"}],"rows":[["9007199254740993",null]],"rowCount":1,"truncated":false}
```

Keep cells as database text or JSON null. Map `AppError` and argument errors
to stable public codes and sanitized messages. Include a safe hint or
SQLSTATE when available. Never dump raw driver details. Test the actual
binary's stdout, stderr and exit status against versioned fixtures. Additive
fields are compatible. Removing fields or changing their meaning requires
an explicit contract version change.

## Packaging and verification

1. Move the release profile and lockfile to the workspace root. Update
   `.github/workflows/ci.yml`, Cargo cache paths, ignore rules, package
   scripts and release version checks. Keep Desktop as the default Tauri
   target. Verify `cargo build --locked -p datadan-cli` with no frontend
   artifacts. Check `cargo tree -p datadan-cli` for desktop dependencies.
2. Build the CLI for the requested target before packaging Desktop. Stage
   the target-specific executable under `src-tauri/binaries/` and configure
   Tauri `bundle.externalBin`. Keep generated executables out of Git.
   Ensure a clean dev build and backend tests need no prebuilt sidecar.
   Check packaged CLI version, architecture and signing before release.
3. Keep the internal executable `datadan-cli` distinct from Desktop's
   `datadan`. Expose the public `datadan` command through a user-owned link
   on Unix or a launcher in a user bin directory on Windows. Resolve the
   bundled file from the installed app location. Check ownership and target
   before replacing or removing a link. Test paths with spaces and package
   formats with temporary mount paths. Never link into a temporary mount.
4. Test the core with temporary stores, a recording secret store and a fake
   driver. Exercise the real subprocess against disposable PostgreSQL.
   Include concurrent profile edits and cancellation of a long query.
   Verify package lifecycle and actual keychain access using the signed
   binaries on supported systems. Follow the [release walkthrough](../plan.md#cli-walkthrough).
