---
status: DONE
priority: normal
depends_on: []
finishes_after: []
assignee: null
claimed_by: null
claimed_at: null
claimed_session: null
created: "2026-12-12T13:22:51Z"
updated: "2026-12-13T14:37:49Z"
---

# Ship DataDan CLI with the desktop app

## Description

Ship a `datadan` command in the same download as DataDan Desktop. A developer
can enable it from Settings, quit the app, inspect a database from a terminal
and pipe results into a script. Codex and Claude Code can use the same commands
and help text without MCP, a daemon or provider credentials in DataDan.

## Architecture

Build two executables in one Cargo workspace. Both depend on a Tauri-free
`datadan-core`. Desktop owns profile changes, migrations, permission settings
and shell installation. The CLI owns command parsing, output and exit codes.
The core resolves and authorizes a target, opens an independent session and
runs the requested operation through the existing engine abstraction.

See the [architecture and request flow](design.md) for module ownership,
storage consistency, SQL execution, packaging and compatibility tests.

## Acceptance criteria

### Shared core and process boundaries

- [ ] Build and test `datadan-cli` on a clean checkout without the frontend
  build, Tauri or a running app. Keep Desktop, the dev bridge and existing
  integration tests working against the same Rust implementation.
- [ ] Prove that help and completions work without a profile directory,
  listing makes no keychain calls, and denied commands never contact the
  database. No CLI invocation migrates or rewrites desktop state.
- [ ] Test a profile move, changed endpoint, revocation and deletion between
  selection and execution. A stale grant must never authorize a new target.

### Install and update

- [ ] Bundle a separate Rust executable for every desktop release target.
  Reuse the engine, TLS settings, profiles and OS keychain through a shared
  core. Open independent sessions. Running a database command with Desktop
  closed must leave it closed. `datadan app` launches or focuses Desktop.
- [ ] Settings shows the detected command, path and version. Offer install,
  repair and removal. Explain any PATH change and how to verify it in a new
  shell. Repeat operations safely, handle spaces and missing permissions,
  and never overwrite or remove an unrelated command.
- [ ] Upgrading Desktop updates the bundled CLI and preserves the shell
  command. Handle a moved or removed app without leaving a command pointing
  silently at a different installation. Document manual cleanup.

### Terminal and automation

- [ ] Provide `--version`, contextual `--help`, examples and shell completions.
  Support project and connection listing, schema and object discovery,
  `describe`, indexes, relationships, and `query` from an argument, file or
  stdin. Resolve explicit project, connection and database targets by stable
  ID or unambiguous name. Never guess from the last open tab.
- [ ] Use readable tables in a terminal. Respect `NO_COLOR`, escape terminal
  control characters in untrusted text and handle a closed pipe cleanly.
  Keep diagnostics on stderr. Document stable exit codes for usage, access,
  connection, SQL, timeout and cancellation failures.
- [ ] Give data commands a versioned `--json` contract. Emit one parseable
  result on stdout on success, a structured error on stderr and nonzero
  status on failure. Never emit prompts, progress or ANSI escapes in JSON
  mode. Preserve column order, duplicate labels, NULLs and numeric precision.
  Report row counts and truncation explicitly.

### Database access

- [ ] Require explicit per-connection opt-in for CLI access. Separate catalog
  inspection from SQL access. Enforce permissions in the shared backend for
  every invocation, including noninteractive calls. Reject unapproved
  production targets without prompting in a pipeline. Document that local
  agents inherit the invoking user's CLI access.
- [ ] Default to a single statement in a database-enforced read-only
  transaction. Reject batches and transaction control. Preserve read-only
  profiles and production safeguards. If writes are supported, require
  separate authorization and explicit confirmation of the target. Explain
  least-privilege roles and the limits of read-only SQL for functions.
- [ ] Bound connection time, query time, rows and output size. Cancel server
  work on Ctrl-C or timeout and close the session. Never retry a statement
  with an unknown outcome. Keep credentials out of arguments, diagnostics,
  JSON metadata and logs. Avoid recording SQL or rows in history by default.
  Handle a locked keychain and concurrent Desktop use without corrupting data.

### Verification and documentation

- [ ] Run the built executable in CI against disposable PostgreSQL and isolated
  profiles. Assert stdout, stderr and exit codes for success and failure.
  Cover ambiguous targets, denied access, attempted writes, malformed SQL,
  cancellation, large results, broken pipes and credential redaction.
- [ ] Smoke-test the actual packages on each supported OS. Verify signing
  where applicable, fresh install, upgrade, PATH conflicts, keychain access,
  concurrent use, removal and repair. Record results in the release checks.
- [ ] Publish installation and troubleshooting guidance, a command reference,
  JSON and exit-code compatibility rules, and copyable terminal, script,
  Codex and Claude Code examples using the sample database.

## Notes

Use the [release walkthrough](../plan.md#cli-walkthrough) as the end-to-end
test. The CLI and [dashboards](../project-dashboards/task.md) can start
independently. Whichever ships first should expose the shared bounded
read-only operation described in the design.
