# DataDan 0.4.0 · Visualisation

Explore the schema, answer a question in SQL and keep the answer on a
dashboard. Each feature also works on its own.

| Start here | First useful result | Next action |
| --- | --- | --- |
| [Explorer → Diagram](er-diagrams/task.md) | See how orders relate to users and items | Follow a link, inspect columns or open a table |
| [Console → Chart](query-visualisation/task.md) | See daily revenue as a line | Save the query and pin the chart |
| [Sidebar → Dashboards](project-dashboards/task.md) | See revenue, order count and recent orders together | Change the date range or open the source SQL |
| [Settings → DataDan CLI](datadan-cli/task.md) | Inspect a table with Desktop closed | Pipe a read-only query into a script |

## Delivery order

1. **Interactive ER diagrams.** Add an engine-neutral graph response in
   `src/domain/Catalog.ts` and the Rust model. Fetch columns and ordered key
   pairs in bulk in the PostgreSQL catalog driver. Wire the session, commands,
   dev bridge, Backend, memory fixtures and catalog queries. Add the diagram
   tab, Explorer actions, canvas, saved layouts and image export. Verify a
   cross-schema edge and layout restore before expanding to large schemas.
2. **Query visualisation.** This can start independently of diagrams.
   Build a pure mapping from `QueryResult` to plot data and a shared chart
   component. Add the toggle and settings to `SqlConsole.ts`, then extend
   `SavedQuery` and its save flow. Exercise the same renderer at console
   and widget sizes. Share image export via `src/services/Platform.ts`.
3. **Project dashboards.** Reuse the chart component and saved query IDs
   from step 2. Start with one pinned chart and manual refresh through a
   dedicated read-only execution path. Add the dashboard library, grid,
   KPI, table and notes, then typed filters, cancellation and timed refresh.
   Test target changes and failures before enabling the timer.
4. **DataDan CLI.** Can start independently of the visualisation features.
   Share the Rust backend and test the command contract before bundling
   the executable with Desktop. Verify shell installation on each target.
5. **Integration and release.** Run both walkthroughs, upgrade fixtures and
   release checks. Update versions and docs together when shipping.

See [design decisions](design.md) for ownership, refresh and rendering rules.

## Sales walkthrough

Use the sample database from `dev/initdb/01-sample.sql`.

1. Open a diagram from `sales.orders`. Find the incoming reference from
   `sales.order_items` and outgoing reference to `public.users`. Expand
   `sales.shipments` and inspect both columns of the link to `inventory.stock`.
   Move a card, save the layout and export the diagram.
2. Run this query in a console and switch to Chart.

   ```sql
   SELECT day, revenue
   FROM analytics.daily_revenue
   ORDER BY day;
   ```

   Expect a line with day on the horizontal axis. Check a tooltip against
   the table. Lower the row limit and rerun to check the partial result
   warning. Restore the limit, save as Daily revenue and pin it to Sales.
3. Add an Orders KPI using `SELECT sum(orders) FROM analytics.daily_revenue`
   and a recent orders table. Resize the chart. Bind the same date inputs
   to the chart and KPI queries using the following predicate before any
   ordering clause. Check the start date is included and the end excluded.

   ```sql
   WHERE day >= $1::date AND day < $2::date
   ```

4. Rename the revenue query, verify the link survives, then remove a mapped
   column. Only that widget should ask for repair. Restore the mapping.
   Switch projects during refresh and relaunch. Check the saved layout,
   dashboard and chart settings. Confirm no saved SQL runs until requested.

## CLI walkthrough

1. Install the packaged app and enable the CLI in Settings. Allow catalog
   access for the sample connection only. Quit Desktop and open a new shell.
2. Check `datadan --version` against Desktop. Use `datadan connections list
   --json` to select the sample connection. Describe `sales.orders` and
   verify its foreign key to `public.users`. Check that a query is denied.
3. Enable read-only SQL for that connection and quit Desktop again. Pipe
   `SELECT day, revenue FROM analytics.daily_revenue ORDER BY day LIMIT 1`
   into the query command. Parse the JSON in a script. Verify a write fails
   and an unapproved connection remains inaccessible.
4. Upgrade Desktop, repeat the version and query checks, then remove the
   shell command. Verify the desktop connection still works.

## Release checks

- Exercise demo fixtures, PostgreSQL integration tests and the packaged app.
  Include a composite FK, duplicate column labels, NULLs, a failed widget,
  a cancelled export, a moved connection and a deleted source query.
- Compare opening a large schema, plotting a large result and refreshing
  several widgets against the existing grid and console. Record catalog
  request count, render time and peak simultaneous queries. Verify the
  rest of the workspace remains responsive.
- Check a fresh install and old workspace fixtures, including one with a
  production connection. Confirm drafts, environment prompts and saved SQL
  still work. Verify no data rows are present in the saved workspace.
- Run with Docker available for the backend tests.

  ```sh
  pnpm typecheck
  pnpm test
  pnpm build
  cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --all-features -- -D warnings
  pnpm test:rust
  pnpm tauri build
  ```
