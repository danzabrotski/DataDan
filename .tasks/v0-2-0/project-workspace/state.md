## Done
- `src/domain/Workspace.ts`: v2 `WorkspaceState` (activeProjectId, theme, sidebar, `projects: { [id]: ProjectWorkspace }`), `WorkspaceStateV1`, `migrateWorkspaceV1`, `decodeWorkspace` (v2, else v1 → v2 under `default`, else null).
- `src/shell/workspace.ts`: `ProjectTabs`, `switchProject`, `dropProject`, `reconcileProjects`, `moveConnectionTabs` (tabs + expanded nodes; renumbers clashing consoles), `closeConnectionEverywhere`, `allWorkspaces`, `allTabs`.
- App: model `activeProjectId` + `projectWorkspaces` (others); LoadWorkspace also lists projects and reconciles; `PickedProject` switch (drops `running` of unmounted tabs; sessions/transactions kept); save writes v2; console numbers global; deleting a connection closes its tabs everywhere.
## Verified
- workspace.test.ts, Workspace.test.ts (a 0.1.0 workspace.json), App story tests; pnpm typecheck + test (125).
## Open
- Uncommitted (no commits per danzabrotski). Explorer must be re-keyed per project (project-switcher).
