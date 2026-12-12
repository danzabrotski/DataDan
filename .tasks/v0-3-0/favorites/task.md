---
status: DONE
priority: normal
depends_on: [v0-3-0/saved-queries]
finishes_after: []
assignee: null
claimed_by: null
claimed_at: null
claimed_session: null
created: "2026-12-12T02:20:16Z"
updated: "2026-12-12T02:26:55Z"
---

# Favorite database objects and saved queries

## Description

Add a collapsible Favorites section above the active project’s Explorer tree.
Reuse the existing object and saved query open actions. Distinguish objects
by connection, database, schema, kind, name and signature where applicable.

## Acceptance criteria

- [ ] Add and remove favorites from Explorer objects and saved queries using
  mouse or keyboard. Repeated actions never create duplicate entries.
- [ ] Open the original object or query from Favorites. Show enough context
  to distinguish identical names across connections and schemas.
- [ ] Switch projects and restart. Only the active project’s favorites appear.
  Query renames and folder moves preserve the link.
- [ ] Move object favorites with their connection. Remove references to deleted
  connections or queries. Allow removal of unavailable objects while offline.
- [ ] Cover identity, cleanup and persistence with tests and verify keyboard
  navigation in the Explorer.

## Notes
