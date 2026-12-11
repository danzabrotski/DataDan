# v0.2.0 design: projects

Decisions taken while planning (2026-12-11). Changes go here with a date.
The 0.1 design (stack, design system, architecture) is in
`.tasks/datadan-postgres-browser/design.md` and still applies.

## Product decisions (danzabrotski, 2026-12-11)

- One project is active at a time, chosen from a switcher at the top of the
  sidebar. The Explorer shows only that project's connections.
- Each project remembers its own open tabs, active tab and expanded Explorer
  nodes.
- Image icons, from a file or a URL, are for projects only. Connections keep
  their colour dot.
- Connections that have no project go into a project named "Default project".

## Decisions made in planning (open to change)

- **A fresh install gets a "Default project" too**, so the switcher is never
  empty and New connection works straight away. There is always at least one
  project: the last one can't be deleted.
- **A connection belongs to exactly one project** (`projectId`). Moving it
  means changing its project in the connection editor; its open tabs move
  with it.
- **Deleting a project deletes its connections** and their keychain
  passwords, after a confirmation that names the project and how many
  connections it holds. Their sessions are closed first. Rejected: refusing
  to delete a project that still has connections, which forces moving them
  one by one.
- **Switching projects keeps open sessions alive.** They idle out as today
  (`OpenSession` `idleTimeToLive`, 30 minutes), so switching back is instant.
  The other project's tabs are unmounted, not hidden.
- **No project colour.** The icon, or a monogram tile (first letter of the
  name), identifies a project.

## Storage

- `<app_data_dir>/projects.json`:
  `{ version: 1, projects: [{ id, name, icon, createdAt, updatedAt }] }`,
  owned by a `ProjectStore` built like `ProfileStore`.
- The Default project has the fixed id `default`. Others get a UUID v4. The
  migration finds Default by id, not by name, so a renamed Default is never
  duplicated.
- `connections.json` goes to `version: 2`; each profile gains `projectId`.
  On startup, before any command is served:
  1. read the file (v1 or v2);
  2. if a profile has no `projectId`, or one naming a missing project, find
     or create the `default` project and assign it;
  3. write `projects.json` first, then `connections.json` v2;
  4. on the v1 → v2 step only, keep the original as
     `connections.v1.json.bak` (written once, never overwritten).
  Running it again changes nothing. A fresh folder gets the Default project
  in the same step.
- `workspace.json` goes to `version: 2`:
  `{ version: 2, activeProjectId, theme, sidebarWidth, sidebarVisible,
  projects: { [projectId]: { tabs, activeTabId, expanded } } }`. A v1 file
  becomes the `default` entry. Rust keeps the file opaque; the frontend owns
  the schema and the migration.

## Icons

- Stored as a copy in `<app_data_dir>/project-icons/<projectId>.png` (or
  `.svg`). The original file or URL is read once. It works offline, the
  original may move, and DataDan never hotlinks: no request at each launch,
  nothing for a third party to track.
- Accepted: PNG, JPEG, GIF, WebP, ICO, SVG; at most 2 MB in. The type is
  sniffed from the bytes. Raster images are decoded with the `image` crate,
  fitted into 128×128 keeping the aspect ratio, and stored as PNG: decoding
  also proves the bytes are an image. SVG is stored as-is once it parses as
  XML with an `<svg>` root; it is only ever shown through `<img>`, where its
  scripts don't run.
- From a URL: fetched by Rust (`reqwest` with `native-tls`); http and https
  only; 10 s timeout; at most 5 redirects; the 2 MB cap is enforced while
  reading.
- A URL that returns an HTML page uses the page's icon
  (`v0-2-0/project-icon-favicon`): `<link rel="icon">` or
  `rel="apple-touch-icon"`, the largest raster first, then SVG, else
  `/favicon.ico` at the origin, through the same checks and limits. A page
  with no icon is an error whose hint says to use the image's own address.
- From a file: the frontend picks the path with the dialog plugin; Rust
  reads it.
- On the wire: `Project.icon` is `null` or
  `{ dataUrl, source: { _tag: "File", fileName } | { _tag: "Url", url } }`.
  `dataUrl` is built from the stored file when projects are listed, so the
  CSP stays `img-src 'self' data:`, unchanged.
- An icon is removed with its project. A failed set leaves the previous icon.
- 2026-12-11 (danzabrotski: the icon didn't show while creating a project):
  the New project dialog previews the icon at once (`project_icon_preview`)
  and, once the project is created, stores exactly that preview
  (`project_icon_set_data`) instead of fetching again. A bad icon fails
  before anything is created.

## IPC

| Command | Request | Returns |
| --- | --- | --- |
| `projects_list` | none | `Project[]` |
| `projects_save` | `{ project: { id, name } }` | `Project`; inserts or renames. Name trimmed, 1–64 characters, unique ignoring case |
| `projects_delete` | `{ id }` | nothing; refuses the last project; deletes its connections, their secrets and sessions, and its icon |
| `project_icon_set_file` | `{ projectId, path }` | `Project` |
| `project_icon_set_url` | `{ projectId, url }` | `Project` |
| `project_icon_clear` | `{ projectId }` | `Project` |
| `project_icon_preview` | `{ input: { _tag: "File", path } \| { _tag: "Url", url } }` | `ProjectIcon`; reads and checks, stores nothing (added 2026-12-11) |
| `project_icon_set_data` | `{ projectId, icon: ProjectIcon }` | `Project`; stores a previewed icon, its bytes checked again (added 2026-12-11) |
| `connections_save`, `connections_test`, `connections_duplicate` | the profile gains `projectId`, which must name a project | unchanged; duplicate keeps the source's project |

## UI

- **Switcher** in the sidebar header, above the Explorer: the active
  project's icon (20 px, 4 px radius) and name, and a chevron. Its menu (kit
  Menu): the projects, each with icon, name, connection count and a check on
  the active one; then "New project…", "Edit project…", "Delete project…".
- **Project editor** dialog: Name; Icon with a preview, "Choose file…",
  "From URL…" (inline field and Fetch), "Remove icon". Delete has its own
  confirmation, reached from the switcher menu.
- **Connection editor**: a "Project" select, set to the active project for a
  new connection.
- **Command palette**: "Switch to project: <name>", "New project…",
  "Edit project…".
