# DataDan CLI

The Desktop download includes a separate `datadan-cli` executable. The public
command is `datadan`. Each invocation opens its own session. Desktop can stay
closed, and quitting it leaves a running CLI query alone. Only `datadan app`
launches Desktop. There is no listener, MCP server or AI provider account.

## Install and verify

1. Put Desktop in its permanent location. On macOS, copy the app out of the
   disk image. On Linux use an installed package such as deb or RPM.
   A temporary AppImage mount cannot provide a durable link.
2. Choose **Settings** in the title bar, then **DataDan CLI → Install**.
   This creates a link in `~/.local/bin` on macOS/Linux or a launcher at
   `%USERPROFILE%\.local\bin\datadan.cmd` on Windows. It grants no database access.
3. Settings shows the path, bundled version and any conflicting command
   detected on Desktop's PATH. Desktop leaves your shell files alone.
   If necessary, put the directory first on your user PATH. In Bash or zsh,
   add the following line to your shell startup file.

   ```sh
   export PATH="$HOME/.local/bin:$PATH"
   ```

   On Windows, add the directory shown in Settings to **Environment Variables
   → User variables → Path**. Open a new terminal. Check `command -v datadan`
   on Unix or `where.exe datadan` on Windows. Run `datadan --version` and
   compare it with Desktop. A shell alias or the Desktop executable itself
   can take precedence. Check the resolved path before running automation.
4. Edit a connection, select **DataDan CLI access** and save. New and
   duplicated connections start **Disabled**. **Catalog only** can reveal
   object and column names, relationships, defaults, indexes, view and
   routine definitions. **Catalog and read-only SQL** also allows reading
   rows. Use a separate saved connection for each approved database.

An in-place update replaces the bundled executable. After moving Desktop,
choose **Repair** in the new installation to point the managed command there.
**Remove** leaves profiles and permissions intact. To revoke access, set it
to **Disabled** even if you already removed the shell command. DataDan refuses
to replace a path it cannot identify as its own. If Desktop is gone, inspect
`readlink "$HOME/.local/bin/datadan"` or
`Get-Content "$env:USERPROFILE\.local\bin\datadan.cmd"` in PowerShell.
Delete only the link or launcher you have confirmed points to the removed
DataDan installation. Leave any unrelated file alone.

## Sample walkthrough

Start the [sample database](../dev/README.md) with `dev/db.sh up`. Save
the connection in Desktop as **Sample** under **Default project**. Choose
**Catalog only**, quit Desktop, then run these commands in a POSIX shell.

```sh
datadan projects list
datadan connections list --project "Default project" --json
DD_CONNECTION=$(datadan connections list -p "Default project" --json |
  jq -er '[.connections[] | select(.name == "Sample")] | select(length == 1) | .[0].id') || exit 1

datadan schemas -c "$DD_CONNECTION"
datadan objects sales -c "$DD_CONNECTION"
datadan describe sales.orders -c "$DD_CONNECTION"
datadan indexes sales.orders -c "$DD_CONNECTION"
datadan relationships sales.orders -c "$DD_CONNECTION" --json
```

Check the outgoing link to `public.users`. A query should still fail with
exit 3. Use `datadan app`, change the grant to **Catalog and read-only SQL**,
save and quit. Try the following script with jq installed.

```sh
result=$(printf '%s\n' 'SELECT day, revenue FROM analytics.daily_revenue ORDER BY day LIMIT 1' |
  datadan query --connection "$DD_CONNECTION" --database sample --json) || exit $?
printf '%s\n' "$result" | jq -e 'select(.version == 1 and .truncated == false) | .rows[0]'
```

For sensitive SQL, use a file or stdin. Shell history and process listings
may expose positional arguments. Never supply passwords or connection URLs.
The CLI skips Desktop history and writes no SQL or results to disk. Database
servers and the programs you pipe into may log them.

### Codex and Claude Code

Local agents inherit the invoking OS user's access. Review permissions and
the agent's own data handling before allowing it to run commands. The same
CLI works in either tool. Example prompts follow.

**Codex**

> Run `datadan connections list --json`. Use the unique Sample connection ID.
> Run `datadan describe sales.orders -c ID --json` with that ID. Explain the
> outgoing foreign key to public.users. Stop if access is denied.

**Claude Code**

> Use `datadan query --help` and the ID of the Sample connection. Pipe
> `SELECT day, revenue FROM analytics.daily_revenue ORDER BY day LIMIT 1`
> to `datadan query -c ID --json`. Check version and truncation, then report
> the date and revenue. Do not change any permissions.

## Command reference

| Command | Result |
| --- | --- |
| `projects list` | Projects with approved connections |
| `connections list [-p PROJECT]` | IDs, names, project IDs, databases and grants without keychain lookups |
| `schemas` | Schema names and system flags |
| `objects SCHEMA` | Objects with kind and routine signature |
| `describe SCHEMA.NAME` | Columns, primary key, indexes, relationships and DDL |
| `indexes SCHEMA.NAME` | Index definitions, columns and uniqueness |
| `relationships SCHEMA.NAME` | Incoming and outgoing keys with ordered column pairs |
| `query [SQL]` or `query --file PATH` | One read-only statement. Omit SQL or use `-` for stdin |
| `app` | Open the associated Desktop installation |
| `completions SHELL` | Print a script for bash, zsh, fish, elvish or powershell |

Add `--help` to any command for its options. For Bash, use
`source <(datadan completions bash)`. For zsh, save the output of
`datadan completions zsh` as `_datadan` in a directory on `$fpath` before
initializing completions.

All live operations require `--connection/-c`. Use an ID or exact name,
scoped with `--project/-p` if necessary. Ambiguous matches fail. The
optional `--database/-d` must equal the saved database name. Tabs and
other databases on the server never determine the target. For routines
and enums use `--kind function|procedure|enum`. Pass the exact identity
arguments from `objects` via `--signature` for overloaded routines.

The overall database deadline defaults to 30 seconds. Set `--timeout-ms`
from 1 to 300000. Connecting is capped at 10 seconds or a shorter saved
timeout. Query input is UTF-8 up to 1 MiB. `--max-rows` defaults to 1000
and permits 1–10000. `--max-bytes` caps the entire encoded result at up to
8 MiB by default. Lists have a 10000 item ceiling. If metadata or the first
row cannot fit, the command fails before printing data. Ctrl-C requests
server cancellation. There is a short cleanup period and no automatic retry.

### Scope of a grant

Grants are specific to the saved connection, project and target settings.
Changing projects, server, user, database, TLS, environment or read-only
mode disables access. Password changes on an existing profile also clear
the grant. Save and reopen the editor to approve the new settings. Revocation
blocks new operations. It cannot recall returned data or stop work already
dispatched in another process.

CLI access is explicit even for production. Desktop's console and grid
confirmations remain separate. CLI calls run unattended, so keep production
disabled unless you intend to give local programs that access. Queries
support cursor-compatible SELECT, VALUES, TABLE and read-only WITH statements.
PostgreSQL enforces a read-only transaction which is rolled back. Batches,
writes and transaction control are refused. Read-only mode still permits
functions that perform external actions or acquire locks. Use least-privilege
roles, restrict function execution, and configure TLS verification in Desktop.

## Automation contract v1

Each successful data command with `--json` emits one UTF-8 document on
stdout, with `version`, `rowCount` and `truncated`. Lists use their command
name as the array key. Describe counts columns. Query results are positional,
so duplicate labels, exact database text and SQL null survive.

```json
{"version":1,"columns":[{"name":"n","type":"int8"},{"name":"n","type":"text"}],"rows":[["9007199254740993",null]],"rowCount":1,"truncated":false}
```

Failures leave stdout empty and emit a single error on stderr, for example

```json
{"version":1,"error":{"code":"sql","message":"The database rejected the statement or object lookup.","sqlstate":"42601"}}
```

| Exit | Stable codes |
| --- | --- |
| 0 | Success, including an intentional downstream pipe close |
| 1 | `configuration`, `io`, `desktop`, `internal` |
| 2 | `usage`, `ambiguous`, `output_limit` |
| 3 | `access` |
| 4 | `keychain`, `connection` |
| 5 | `sql` |
| 6 | `timeout` |
| 130 | `cancelled` |

Branch on codes and version. Messages may change and SQLSTATE may be null.
Ignore extra fields. Removing fields or changing semantics requires a new
version. Terminal tables use escaped control characters and no ANSI styling,
including when `NO_COLOR` is set.

If configuration fails, open an up-to-date Desktop to check or migrate
profiles. The CLI never upgrades them. For keychain errors, unlock the
OS keychain in your login session and allow the installed CLI access.
For a connection error, verify network, role and TLS in Desktop. Never work
around an access error with a different target.

## Building and verifying

`cargo build --locked -p datadan-cli` needs Rust and platform TLS/keyring
libraries only. Use `pnpm tauri build` to stage the CLI and package Desktop
together. Use the same target flag as usual, including macOS universal.
The workspace, Desktop, Tauri and package versions must match.

CI sets `DATADAN_TEST_PORT` to an isolated PostgreSQL 16 service with the
sample schema, trust authentication and the default postgres user/database.
Run `cargo test --locked -p datadan-cli` with this variable to exercise live
commands. Debug builds support `DATADAN_DEV_DATA_DIR` for isolated profiles
and empty in-memory secrets. Release builds ignore it. Set
`DATADAN_TEST_KEYCHAIN=1` to exercise the OS provider in a prepared test
login. See [package release checks](cli-release.md).
