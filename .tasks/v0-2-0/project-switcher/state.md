## Done
- `src/features/projects/ProjectSwitcher.ts` (kit Menu, radio items with check, connection counts) in the sidebar header; `src/components/ProjectIcon.ts` (img alt="" or monogram tile, 20 px / 4 px radius).
- Explorer: props `projectId`, `projectName`; only that project's connections; empty state "No connections in <project>"; App re-keys it per project (`explorer:<id>`).
- ConnectionEditor: "Project" select (`initialProjectId` = active project); App's `SavedConnectionEditor` moves tabs when the project changed.
- Palette: `activeProjectId` prop, connections of the active project only, "Switch to project: <name>" (`SwitchProject`). Welcome and ⌘T fallback count the active project only.
- Icons added: checkMark, project, image, url, upload.
## Verified
- ProjectSwitcher.play.test.ts (mouse + keyboard), Explorer scenes, editor stories, App stories (move, palette switch); typecheck + 134 tests.
- WebKit (Playwright) on the Vite page + dev bridge + dev DB: switching with data and console tabs, drafts kept, focus into menu / back to trigger on Esc and pick, light + dark screenshots. Not yet in the Tauri window itself (the epic's build check covers it).
## Open
- Uncommitted (no commits per danzabrotski).
