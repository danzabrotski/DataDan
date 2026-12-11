---
status: DONE
priority: low
depends_on: [v0-2-0/project-icons]
finishes_after: []
assignee: null
claimed_by: null
claimed_at: null
claimed_session: null
created: "2026-12-11T19:02:21Z"
updated: "2026-12-11T19:30:18Z"
---

# Project icon from a website's favicon when the URL is a page

## Description

Builds on `v0-2-0/project-icons` (see the epic's `design.md` → Icons),
which makes an icon URL that returns an HTML page an error with a hint to
use the image's own address. People will often paste their app's or
company's site instead, so: when the response is HTML, find the page's
icon (`<link rel="icon">`, `rel="apple-touch-icon"`; prefer the largest
raster, then SVG), falling back to `/favicon.ico` at the origin, and use it
through the same validation and storage as any icon URL.

## Acceptance criteria

- [ ] Works for a page with `apple-touch-icon`, a page with only
      `/favicon.ico`, and a page with several sized `rel="icon"` links
      (largest chosen).
- [ ] A page with no icon still gives the error and hint from `project-icons`.
- [ ] The same limits apply to the page fetch (timeout, 2 MB cap, redirects).

## Notes
