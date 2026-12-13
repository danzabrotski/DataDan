# Visualisation design proposals

The selected scope is interactive ER diagrams, query visualisation and project
dashboards. These are proposed defaults for implementation.

## Where work lives

| Item | Owner | When its source changes |
| --- | --- | --- |
| Diagram | Connection and database | Follow a connection move. Remove its layouts on deletion. |
| Chart preset | Saved query in a project | Validate the mapping against the next result. Keep the SQL usable if mapping fails. |
| Dashboard | Project | Keep the layout when a source disappears. Offer to relink affected widgets. |
| Widget | Dashboard | Reference saved SQL by ID. Keep its own display settings and explicit database target. |

Use the workspace decoder in `src/domain/Workspace.ts` to supply empty
defaults for old saves. Keep the existing v1 migration. Test that one invalid
visualisation cannot discard older tabs and drafts. Store configuration
locally. Keep rows, credentials, parameter values, images and timers out of
the workspace. Explicit exports are separate user files.

Introduce Diagram and Dashboard tab variants. Audit `App.ts`,
`src/shell/workspace.ts`, tab titles, status bar, palette and shortcuts.
Existing tabs assume one connection. A dashboard can combine targets from
its project, so disconnecting one leaves the dashboard open. When a
connection leaves the project, invalidate its widgets and stop their jobs.
Check project membership again before execution.

## Diagrams

Use schema-qualified identities and constraint endpoints, preserving column
order. Draw each constraint once, including a composite key. Distinguish
referencing and referenced columns without guessing uniqueness. Show an
external table as a labelled neighbour until expanded. Defer expensive
details to Structure. For large schemas offer a focused starting table,
cancel obsolete loads and avoid drawing offscreen cards during navigation.
Keep schema changes outside the diagram editor.

## Charts

Keep source cells in their original text form. Parse a separate plotting
series using column metadata. Show gaps for missing line values and report
omitted points. Preserve query order and make aggregation explicit in SQL.
Never turn partial results into an apparently complete total.

Save one default preset per saved query. Keep multi-statement result settings
separate in memory. To pin a result from a batch, offer to save the executed
statement separately. Check that the saved SQL matches the plotted statement
before linking. Copy the preset into the widget so restyling one chart leaves
other views intact. Match columns by unambiguous name and compatible type.

Choose renderers during implementation using the same large fixtures.
Check offline operation, Tauri WebView compatibility, keyboard controls,
cleanup on tab close, export quality and bundle size. Use existing theme
tokens and escape text from the database in labels, tooltips and SVG.

## Dashboard refresh

- Show the query, connection, database and environment before refresh.
  Restore layout only on launch. Manual refresh is the default.
- Bind typed parameters in the driver. Start with dates, numbers and text.
  Use an inclusive start and exclusive end for date ranges. Surface missing
  bindings per widget. Keep Markdown local and disable active content.
- Use a separate backend operation with a single prepared statement, a
  read-only transaction and rollback on completion. Preserve existing
  production checks. Never use the console transaction. Test failed writes,
  multiple statements, timeouts, cancellation and pooled session cleanup.
- Bound concurrency, runtime and rows. Coalesce identical requests within
  one refresh. Ignore late results after edits or project switches. Label
  stale values with their last success and clear them on target changes.
- Limit opt-in timers to read-only connections and the visible dashboard.
  Skip overlapping runs. Stop on source or target changes and require a
  fresh opt-in. Document the need for trusted SQL and appropriate database
  privileges, since functions can have effects outside the database.
