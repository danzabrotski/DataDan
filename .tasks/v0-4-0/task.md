---
status: PAUSED
priority: normal
depends_on: []
finishes_after: []
assignee: null
claimed_by: null
claimed_at: null
claimed_session: null
created: "2026-12-12T12:49:07Z"
updated: "2026-12-12T13:27:31Z"
---

# Release v0.4.0 — Visualisation

## Description

Explore relationships in an interactive ER diagram, chart a SQL result and
pin it to a dashboard in the same project. Ship [DataDan CLI](datadan-cli/task.md)
with Desktop for terminal, script and agent use. Each feature owns its tests.
This task covers integration, upgrades, documentation and packaging.

## Acceptance criteria

- [ ] Complete all four feature tasks. Demonstrate the Sales and CLI workflows in
  [the release plan](plan.md) using the PostgreSQL sample database.
- [ ] Switch projects and relaunch. Recover open diagrams, saved charts and
  dashboards without executing saved SQL or storing result rows.
- [ ] Test a fresh install and upgrades from 0.1, 0.2 and 0.3. Preserve saved
  queries, favorites, layouts, drafts, connections and environment settings.
  Verify project deletion and connection moves with open visualisations.
- [ ] Check both themes, keyboard navigation, narrow panes, large inputs and
  cancellation in the demo backend and the desktop app.
- [ ] Update README, storage and downgrade guidance, and docs/0.4.0.md. Set
  0.4.0 in package.json, src-tauri/Cargo.toml, Cargo.lock and tauri.conf.json.
- [ ] Run the release checks in plan.md and smoke-test the packaged app.

## Notes
