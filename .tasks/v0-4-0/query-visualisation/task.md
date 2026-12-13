---
status: TODO
priority: normal
depends_on: []
finishes_after: []
assignee: null
claimed_by: null
claimed_at: null
claimed_session: null
created: "2026-12-12T12:49:20Z"
updated: "2026-12-12T12:49:57Z"
---

# Query visualisation

## Description

Switch a console result between Table and Chart. Suggest a chart from the
result types, let the user adjust it, then save the configuration with the SQL.
Provide the same chart renderer and validation for dashboard widgets.

## Acceptance criteria

- [ ] Toggle Table and Chart independently per result without running SQL
  again. Preserve EXPLAIN, notices, errors and results from other statements.
- [ ] Suggest line for dates and numbers, bar for categories and numbers, and
  scatter for numeric pairs. Support line, area, bar, scatter, pie and donut.
  Allow axis, series and group selection, with stacking where applicable.
- [ ] Support tooltips, legend toggles, zoom, fullscreen, PNG/SVG export and
  copying an image. Preserve access to exact values through the table.
- [ ] Show when the row limit truncated the result, including on export. Keep
  NULL distinct from zero. Explain empty or incompatible results, ambiguous
  columns and values outside the supported plotting range.
- [ ] Explicitly save the chart settings with the saved query. On rerun, restore
  compatible mappings or prompt for replacement columns. Keep draft changes
  separate and preserve chart settings on rename, move and duplication.
- [ ] Test type suggestions, mapping, persistence, multiple result tabs, large
  results and export. Check that no raw rows enter workspace.json.

## Notes
