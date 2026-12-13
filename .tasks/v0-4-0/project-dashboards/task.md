---
status: TODO
priority: normal
depends_on: [v0-4-0/query-visualisation]
finishes_after: []
assignee: null
claimed_by: null
claimed_at: null
claimed_session: null
created: "2026-12-12T12:49:20Z"
updated: "2026-12-12T12:49:57Z"
---

# Project dashboards

## Description

Build project dashboards from saved queries. Pin a console chart, combine it
with other widgets and use shared filters to refresh a report. Let users
inspect every query and its target before running it.

## Acceptance criteria

- [ ] Create, rename, duplicate, find and delete dashboards in the current
  project. Open from the sidebar or command palette. Restore tabs on relaunch.
- [ ] Pin a chart from the console or add a saved query. Choose a connection
  and database, show the environment and open the source SQL in a draft.
  Prompt to save unsaved SQL before pinning.
- [ ] Arrange chart, KPI, table and Markdown widgets. Drag, resize, remove and
  reposition by keyboard. Persist layout and display settings per dashboard.
- [ ] Map a shared date range and typed parameters to query inputs. Show which
  widgets respond. Bind values in the driver and report invalid inputs before
  refresh. Cover date boundaries and time zones.
- [ ] Refresh one widget or all. Show loading, last success, stale data,
  truncation, errors, cancellation and retry independently. A failed widget
  leaves unrelated widgets usable.
- [ ] Run one statement per data source in an isolated read-only transaction.
  Offer opt-in timed refresh on read-only connections for the visible dashboard.
  Stop on switch, close or disconnect. Reopening requires explicit refresh.
- [ ] Test broken sources, edited SQL, reconnects, blocked writes, overlapping
  refreshes and project isolation. Never silently substitute a database.

## Notes
