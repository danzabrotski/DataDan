---
status: DONE
priority: normal
depends_on: []
finishes_after: []
assignee: null
claimed_by: null
claimed_at: null
claimed_session: null
created: "2026-12-12T12:49:19Z"
updated: "2026-12-13T15:15:22Z"
---

# Interactive ER diagrams

## Description

Open a schema or a table and explore its foreign keys in a diagram tab.
Organize the diagram locally and jump from a table to its data or structure.

## Acceptance criteria

- [x] Offer Open diagram from a schema and Show related tables from a table.
  Open the whole schema or focus on that table and its direct neighbours.
- [x] Show qualified names, columns, types and key markers. Select an edge to
  highlight both ends and the ordered column pairs. Cover composite keys,
  self-references, multiple paths between two tables and cross-schema links.
- [x] Auto-arrange tables on first open. Pan, zoom, fit, search, drag, and
  expand or hide neighbours. Provide keyboard access to relationships and
  actions to open Data and Structure.
- [x] Save named layouts including visible tables, positions and viewport.
  Refresh metadata while preserving manual placement. Handle removed tables,
  missing privileges, empty schemas and disconnected sessions.
- [x] Export the full visible graph as PNG or SVG, including offscreen nodes.
  Moving a card only changes the diagram layout.
- [x] Test graph construction, layout restoration and navigation. Verify on a
  large fixture that opening a schema avoids a full details request per table.

## Notes
