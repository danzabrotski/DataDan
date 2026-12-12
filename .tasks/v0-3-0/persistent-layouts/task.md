---
status: DONE
priority: normal
depends_on: []
finishes_after: []
assignee: null
claimed_by: null
claimed_at: null
claimed_session: null
created: "2026-12-12T02:20:16Z"
updated: "2026-12-12T02:33:08Z"
---

# Remember table layouts and save named views

## Description

Restore the last grid configuration for each connection, database, schema
and table or view. Let users switch between named configurations such as
“Active users” and “Failed payments”. These views are local grid settings
and do not create database objects.

## Acceptance criteria

- [ ] Restore column order, widths, visibility, pins, multi-column sorting,
  quick filters and applied WHERE conditions after closing and reopening
  a table or relaunching. Show when restored filters are active.
- [ ] Save, apply, rename and delete named views. Reset restores the default
  layout and clears filters without deleting named views.
- [ ] Keep foreign-key navigation conditions temporary. Opening a related row
  shows the intended target without overwriting the regular table filters.
- [ ] Ignore dropped columns, show new columns and let users clear an invalid
  WHERE condition after schema changes. Never persist rows or staged edits
  as part of a layout.
- [ ] Test same-named tables in different schemas and connections, project
  switching, connection moves and deletion, and older workspaces without
  layouts. Preserve paged loading on the million-row sample table.

## Notes
