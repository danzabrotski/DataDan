---
status: DONE
priority: normal
depends_on: [v0-2-0/project-store]
finishes_after: []
assignee: null
claimed_by: null
claimed_at: null
claimed_session: null
created: "2026-12-11T19:02:28Z"
updated: "2026-12-11T19:27:43Z"
---

# Project icons from an image file or a URL (Rust)

## Description

The Rust side of project icons, as the epic's `design.md` → Icons describes:
commands `project_icon_set_file { projectId, path }`,
`project_icon_set_url { projectId, url }` and
`project_icon_clear { projectId }`, each returning the `Project`; and
`Project.icon` filled in by `projects_list`.

- Dependencies: `reqwest` (default features off; `native-tls`, like the
  Postgres client) and `image` (only the png, jpeg, gif, webp and ico
  features), plus a small XML parser for the SVG check (`roxmltree` or
  similar). Note the release binary's size before and after in the `done`
  message.
- New `icons.rs`: sniff the type from the bytes, decode, fit into 128×128
  keeping the aspect ratio, write PNG to
  `<app_data_dir>/project-icons/<projectId>.png` (SVG: check it parses with
  an `<svg>` root, store as `.svg` unchanged), with `fsutil::atomic_write`.
  `projects.json` records `icon: { file, source }`; `projects_list` turns the
  file into `dataUrl`. A failed set leaves the previous icon untouched.
- URL fetch: http and https only; no credentials in the URL; 10 s timeout;
  at most 5 redirects; the 2 MB cap is enforced while reading the body, not
  after; User-Agent `DataDan/<version>`. An HTML response is an error whose
  hint says to use the image's own address; `v0-2-0/project-icon-favicon`
  then makes it look for the page's icon first.
- Errors are `AppError`s written for people: unreachable, timed out, not an
  image, unsupported format, too large, file not found.
- `projects_delete` (from `v0-2-0/project-store`) also removes the icon file.
- Register the commands in `lib.rs` and the dev bridge.

## Acceptance criteria

- [ ] Unit tests on fixtures: PNG, JPEG, transparent PNG, GIF, WebP, ICO and
      SVG are accepted (raster stored as PNG at most 128×128, SVG as-is); a
      3 MB file, an HTML page, a truncated PNG and an SVG that isn't XML are
      rejected with the right error kind, and the existing icon stays.
- [ ] URL tests against a local HTTP server in the test (`tiny_http` as a
      dev-dependency): image 200, HTML page, 404, a response slower than the
      timeout, a body over 2 MB cut off, a redirect chain over the limit.
- [ ] `projects_list` returns `icon.dataUrl` for a project with an icon;
      `project_icon_clear` and `projects_delete` remove the file.
- [ ] `pnpm test:rust` and clippy clean; binary size change noted.

## Notes
