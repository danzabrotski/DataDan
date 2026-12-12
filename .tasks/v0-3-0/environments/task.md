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
updated: "2026-12-12T02:30:35Z"
---

# Label connection environments and confirm production writes

## Description

Extend the connection editor with an optional environment label alongside
the existing color. Make the current target clear when browsing data,
editing rows or running SQL. Offer separate production confirmations for
destructive SQL and staged edits.

## Acceptance criteria

- [ ] Support Unset, Development, Staging, Production and custom labels.
  Existing profiles default to Unset and keep their colors and behavior.
- [ ] Show the label in the Explorer, console and data tabs. Include text so
  the environment is clear without relying on color. Refresh on target change.
- [ ] When enabled for Production, confirm destructive SQL before submission.
  Cover UPDATE, DELETE, TRUNCATE and DROP in selections, single statements
  and Run All. Check the whole batch before executing its first statement.
- [ ] Show the connection, database and affected statements in the prompt.
  Cancel sends no SQL. Test comments, quoted strings and mixed batches.
- [ ] Allow an independent production confirmation for staged grid and form
  commits. Cancel preserves edits. Read-only restrictions always apply.
- [ ] Test profile persistence, both toggles and switching targets. Document
  the limits of SQL detection, including side effects inside functions.

## Notes
