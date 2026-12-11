## Done
- `icons.rs`: sniff (PNG/JPEG/GIF/WebP/ICO/SVG/HTML), decode with limits (8192 px, 128 MB), fit to 128 px → PNG; SVG checked with roxmltree; `fetch` (http/https, no credentials, 10 s, 5 redirects via custom policy, 2 MB cap on Content-Length and while reading, UA `DataDan/<version>`); `IconStore` in `project-icons/`.
- `projects.json` records `icon: { file, source }` (`#[serde(default)]`); `projects_list` builds `dataUrl`. Commands `project_icon_set_file/url/clear` in app, commands, lib, dev bridge. `projects_delete` removes the icon file.
- Deps: reqwest 0.13 (native-tls only), image 0.25 (png,jpeg,gif,webp,ico), roxmltree, base64; dev-dep tiny_http.
- Release binary: 8,006,240 → 9,975,520 bytes (+1.97 MB).
## Verified
- icons unit tests (formats, transparency, rejects, local HTTP server: 200, HTML, 404, timeout, 3 MB cut off, 6 redirects) and tests/projects.rs icon cases; full `cargo test`; clippy both feature sets.
## Open
- All uncommitted (danzabrotski: no commits): src-tauri/src/icons.rs, projects.rs, app.rs, model.rs, commands.rs, lib.rs, bin/dev_bridge.rs, Cargo.toml/lock, tests/projects.rs, README.md.
## Next
- project-icon-favicon: replace the HTML error in `AppCore::project_icon_set_url` with the page-icon lookup.
