## Done
- All 7 children DONE. Version 0.2.0 in package.json, Cargo.toml/Cargo.lock (`cargo update -p datadan`), tauri.conf.json; bundle Info.plist reads 0.2.0.
- README: Projects under Features, Workspace per project, data folder lists projects.json, project-icons/, connections.v1.json.bak; architecture tree.
## Verified
- pnpm typecheck; pnpm test 143/143; pnpm test:rust green; clippy -D warnings with and without dev-bridge.
- Upgrade (0.1.0 connections.json v1 + workspace.json v1 in a scratch folder, NOT the real data folder): via the 0.2.0 backend + frontend (keychain bridge, WebKit): both connections in Default project, data + console tabs restored, keychain passwords worked (rows loaded, console ran), .bak identical to the original. The built DataDan.app launched with HOME set to a scratch home holding the same fixture: migration ran at startup.
- `pnpm tauri build`: DataDan.app built; the DMG step failed: the terminal lacks Automation permission to control Finder (System Settings > Privacy & Security > Automation).
## Open
- All work uncommitted (danzabrotski: no commits). New: src-tauri/src/{projects,icons,favicon}.rs, src-tauri/tests/projects.rs, src/domain/Project(.test).ts, src/domain/Workspace.test.ts, src/queries/Projects.ts, src/components/ProjectIcon.ts, src/features/projects/, src/services/BackendMemory.test.ts; 29 modified files.
- Not driven in the Tauri window itself (WebKit via the dev bridge instead); a quick look in `pnpm tauri dev` is worth it.
## Next (danzabrotski)
- Review and commit; grant Finder automation and rerun `pnpm tauri build` for the DMG; publish the release with the notes below.

## Release notes (draft)
## DataDan 0.2.0: Projects

Group your connections into projects and switch between them from the top of the sidebar.

### New

- **Projects.** A switcher at the top of the sidebar shows the active project's icon and name. The Explorer and the command palette (⌘K) list only that project's connections, and each project keeps its own open tabs, active tab and expanded tree, console drafts included. Switching back is instant: open sessions stay connected while you work in another project.
- **Project icons.** Give a project an icon from an image file (PNG, JPEG, GIF, WebP, ICO or SVG, up to 2 MB) or from an address. Paste a website's address and DataDan uses the site's own icon. The image is copied once, so it works offline and nothing is fetched again at launch. Projects without an icon show their first letter.
- **Project editor.** Create, rename, set or remove the icon from the switcher menu or ⌘K ("New project…", "Edit project…", "Switch to project: …").
- **Move connections between projects** with the new Project field in the connection editor. The connection's open tabs move with it.
- **Delete a project** with its connections and their saved passwords, after a confirmation that says how many connections it holds. The last project can't be deleted.

### Upgrading from 0.1

Nothing to do. On the first launch every existing connection goes into a project named **Default project**, your open tabs are restored there, and saved passwords keep working. The original `connections.json` is kept as `connections.v1.json.bak` in the app data folder. A new install starts with an empty Default project, so you can add a connection right away.

### Under the hood

- New files in the app data folder: `projects.json` and `project-icons/`. `connections.json` and `workspace.json` move to version 2.
- Icons are fetched by the Rust backend over http or https only, with a 10 s timeout, at most 5 redirects and a 2 MB limit, and are shown as `data:` URLs, so the content security policy is unchanged.
