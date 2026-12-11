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
updated: "2026-12-11T19:27:50Z"
---

# Projects on the frontend: domain schemas, Backend service, memory double, queries

## Description

The frontend half of the epic's `design.md` → IPC, without any UI yet.

- `src/domain/Project.ts`: `Project`, `ProjectIcon`, `ProjectIconSource`
  schemas and `DEFAULT_PROJECT_ID = "default"`. In
  `src/domain/Connection.ts`, `ConnectionProfileInput` gains `projectId`;
  `defaultProfile(id, projectId)` and `toInput` carry it.
- `src/services/Backend.ts`: `listProjects`, `saveProject`, `deleteProject`,
  `setProjectIconFromFile`, `setProjectIconFromUrl`, `clearProjectIcon`,
  through `call` like the other commands.
- `src/services/BackendMemory.ts` and `demoData.ts`: projects in the memory
  double, with the same rules as Rust (last project can't be deleted;
  deleting cascades; names unique ignoring case). Seed Default project plus
  one demo project holding a couple of connections, so dev and tests have
  something to switch between. Icon commands return a generated data URL;
  an icon URL containing `not-an-image` fails, for error-path tests.
- `src/queries/Projects.ts`: `ListProjects` with a `ProjectsTag`; commands
  that change projects invalidate it, and `ConnectionsTag` too on delete.
- Everything that builds a profile today (ConnectionEditor, duplicate,
  tests) passes a `projectId`; until `v0-2-0/project-switcher`, new
  connections use `DEFAULT_PROJECT_ID`.
- Rust: make `projectId` required on `connections_save` and
  `connections_test` (drop the fallback `v0-2-0/project-store` added).

## Acceptance criteria

- [ ] Schema tests: `Project` with and without an icon decodes from the Rust
      JSON shape (copy a real `projects_list` response into the test).
- [ ] Memory double tests: create, rename, duplicate name refused, delete
      cascades to connections, last project refused.
- [ ] `pnpm typecheck`, `pnpm test`, `pnpm test:rust` green; the app still
      works end to end through the dev bridge.

## Notes
