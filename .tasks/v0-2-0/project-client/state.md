## Done
- `src/domain/Project.ts` (Project, ProjectIcon, ProjectIconSource, ProjectInput, DEFAULT_PROJECT_ID, PROJECT_NAME_MAX, monogram, sortProjects); `projectId` on ConnectionProfileInput, `defaultProfile(id, projectId)`, `toInput`.
- Backend: listProjects, saveProject, deleteProject, setProjectIconFromFile/Url, clearProjectIcon. Memory double with the Rust rules; demo data: Default project + "Acme Analytics" (demo-analytics, demo-reporting), icon SVG data URLs; `not-an-image` fails.
- `src/queries/Projects.ts`: ListProjects (sorted) + ProjectsTag. Not yet provided in App (project-switcher does).
- ConnectionEditor form carries projectId (DEFAULT_PROJECT_ID for new ones until project-switcher).
- Rust: `projectId` required on save/test/duplicate (`check_project`); serde default kept only so v1 files decode.
## Verified
- Project.test.ts (real projects_list JSON), BackendMemory.test.ts; pnpm typecheck + test (115); cargo test + clippy; frontend Backend driven against the bridge.
## Open
- Uncommitted (no commits per danzabrotski).
