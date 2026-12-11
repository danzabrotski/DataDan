---
status: PAUSED
priority: normal
depends_on: []
finishes_after: []
assignee: danzabrotski
claimed_by: null
claimed_at: null
claimed_session: null
created: "2026-12-11T19:02:28Z"
updated: "2026-12-11T20:03:06Z"
---

# Release v0.2.0: projects

## Description

v0.2.0 adds **projects** to DataDan. A project is a named group of
connections with an optional image icon. One project is active at a time: a
switcher at the top of the sidebar shows its icon and name, the Explorer lists
only its connections, and each project keeps its own open tabs.

Users upgrading from 0.1.x keep every connection: the ones without a project
go into a project named **Default project**, created on the first launch of
0.2.0.

The parts are the child tasks. Decisions they share are in this task's
`design.md`, the order and checks in `plan.md`. Once the children are done,
the epic has its own work left: set the version to 0.2.0 (`package.json`,
`src-tauri/Cargo.toml` + `Cargo.lock`, `src-tauri/tauri.conf.json`), add
projects to `README.md` (Features, and the files in the app data folder), and
write the release notes.

## Acceptance criteria

- [ ] All child tasks DONE.
- [ ] Upgrade: a 0.1.0 data folder (`connections.json` v1 + `workspace.json` v1)
      opened by the 0.2.0 build has every connection in "Default project",
      the same tabs restored there, and every keychain password still works.
- [ ] A fresh data folder starts with one empty "Default project"; a
      connection can be added without creating a project first.
- [ ] The version reads 0.2.0 in `package.json`, `Cargo.toml`/`Cargo.lock`,
      `tauri.conf.json` and the macOS About panel.
- [ ] README describes projects, project icons and the new data files.
- [ ] `pnpm typecheck`, `pnpm test`, `pnpm test:rust`,
      `cargo clippy --all-targets -- -D warnings` clean; `pnpm tauri build`
      produces an app that launches.

## Notes

- 2026-12-11, danzabrotski (in chat): projects appear through a **project
  switcher** (one active project, tabs per project), not as grouped headers
  in the sidebar. Image icons (from a file or a URL) are for **projects
  only**; connections keep their colour dot.
- 2026-12-11, agent: danzabrotski (in chat, 2026-12-11): don't commit; leave all v0.2.0 work uncommitted in the working tree for review.
