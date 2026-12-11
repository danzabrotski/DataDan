---
status: DONE
priority: normal
depends_on: [v0-2-0/project-workspace]
finishes_after: []
assignee: null
claimed_by: null
claimed_at: null
claimed_session: null
created: "2026-12-11T19:02:28Z"
updated: "2026-12-11T19:42:55Z"
---

# Project switcher in the sidebar; Explorer and connection editor scoped to the active project

## Description

The UI that makes projects visible (epic `design.md` → UI). Creating,
editing and deleting projects is `v0-2-0/project-editor`; this task lists
and switches.

- New `src/features/projects/ProjectSwitcher.ts` (Effect UI, kit Menu) in
  the sidebar header above the Explorer: icon (20 px, 4 px radius; a
  monogram tile with the first letter of the name when there is no icon) +
  name + chevron. The menu lists projects: icon, name, connection count, a
  check on the active one. Choosing one sends the switch from
  `v0-2-0/project-workspace`.
- A `ProjectIcon` view in `src/components/` for the image or the monogram,
  reused by the editor. `<img alt="">`, since the name is always shown next
  to it.
- Explorer: only connections whose `projectId` is the active project; empty
  state "No connections in <project>" with New connection.
- ConnectionEditor: a "Project" select, set to the active project for a new
  connection. Saving with another project moves the connection, with its
  tabs (`moveConnectionTabs`).
- Command palette: a "Switch to project: <name>" entry per other project.
- Follow the 0.1 design system (`.tasks/datadan-postgres-browser/design.md`):
  tokens from `styles.css`, menu motion and keyboard rules.

## Acceptance criteria

- [ ] Story/Scene/Play tests: switching changes the Explorer list and the
      tabs; a new connection lands in the active project; moving a
      connection through the editor moves its tabs; palette switch.
- [ ] Keyboard: the menu opens from the keyboard, arrows and Enter pick,
      Esc closes, focus returns to the trigger.
- [ ] Checked in the real window (`pnpm tauri dev`, dev DB from `dev/`):
      switching back and forth with open data and console tabs, light and
      dark theme.
- [ ] `pnpm typecheck` and `pnpm test` green.

## Notes
