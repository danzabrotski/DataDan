---
status: DONE
priority: normal
depends_on: [v0-2-0/project-client]
finishes_after: []
assignee: null
claimed_by: null
claimed_at: null
claimed_session: null
created: "2026-12-11T19:02:28Z"
updated: "2026-12-11T19:33:27Z"
---

# Per-project workspace: each project remembers its own tabs

## Description

Workspace v2, as the epic's `design.md` → Storage describes: per project
`tabs`, `activeTabId` and `expanded`; global `activeProjectId`, `theme`,
`sidebarWidth`, `sidebarVisible`. Rust keeps the file opaque; the frontend
owns the schema and its migration.

- `src/domain/Workspace.ts`: the v2 schema; decoding accepts v1 and turns it
  into v2 with everything under `default`. An `activeProjectId` that no
  longer exists falls back to the first project.
- `src/shell/workspace.ts` and `src/App.ts`: the shell works on the active
  project's tabs. A switch message stores the current project's tabs,
  active tab and expanded nodes in the map and loads the target's (empty
  when it has none). Open sessions are left alone. Saving to disk stays
  debounced as today.
- A pure `moveConnectionTabs(state, connectionId, from, to)` for
  `v0-2-0/project-switcher`: a connection moved to another project takes
  its open tabs (console SQL included) with it.
- Deleting a project drops its entry; deleting a connection closes its tabs
  in whichever project holds them.

## Acceptance criteria

- [ ] Unit tests: v1 → v2 keeps tabs, active tab and expanded nodes under
      `default`; switching away and back keeps console SQL drafts and the
      active tab; a deleted active project falls back; `moveConnectionTabs`.
- [ ] A `workspace.json` saved by 0.1.0 opens with the same tabs.
- [ ] `pnpm typecheck` and `pnpm test` green.

## Notes
