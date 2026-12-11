## Done
- `src-tauri/src/favicon.rs`: `candidates(html, page_url)` (link rel icon / apple-touch-icon[-precomposed], `<base href>`, entities; largest raster by `sizes` (apple-touch without sizes = 180), then SVG, then `/favicon.ico`; http(s) only, deduped, max 5) and `icon_for_page` (each through `icons::fetch` + `prepare`; total budget 2× the timeout; none usable → `html_page_error` + detail).
- `AppCore::project_icon_set_url` uses it for HTML responses; the icon source stays the address entered.
## Verified
- favicon unit tests (ordering, apple-touch, base/entities/schemes; local server: apple-touch, several sizes → largest, broken candidate skipped, /favicon.ico only, no icon → page error + hint); tests/projects.rs site case; clippy both ways.
## Open
- Uncommitted (no commits per danzabrotski). Real-site check happens in project-editor's real-window pass.
