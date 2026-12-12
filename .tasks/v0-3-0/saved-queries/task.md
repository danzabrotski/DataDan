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
updated: "2026-12-12T02:25:27Z"
---

# Save and organize SQL queries by project

## Description

Add a Saved Queries section to the Explorer. Keep each named SQL document
in the project independently of open console drafts and connection history.
Give it a stable ID so renaming or moving it preserves favorites.

## Acceptance criteria

- [ ] Save from the console or a history entry. Reopen, edit and explicitly
  save changes. Keep unsaved drafts separate from saved SQL.
- [ ] Create folders, move queries between them, rename, duplicate and delete
  queries. Confirm deletion of a nonempty folder with the affected count.
- [ ] Find a query by name in ⌘K. Opening it never executes SQL. Show the
  selected connection and database and allow changing both before running.
- [ ] Import and export UTF-8 .sql files. Show file errors without losing edits.
- [ ] Test persistence after closing tabs and restarting, project isolation,
  and opening a query after the original connection has been removed.

## Notes
