---
status: DONE
priority: normal
depends_on: [v0-2-0/project-switcher, v0-2-0/project-icons]
finishes_after: []
assignee: null
claimed_by: null
claimed_at: null
claimed_session: null
created: "2026-12-11T19:02:28Z"
updated: "2026-12-11T19:48:50Z"
---

# Project editor dialog: create, rename, set icon from file or URL, delete

## Description

Create, edit and delete projects (epic `design.md` → UI, Icons, Product
decisions).

- New `src/features/projects/ProjectEditor.ts` (kit Dialog): Name (required,
  at most 64 characters; the backend's duplicate-name error shown under the
  field). Icon: a preview (the `ProjectIcon` view from
  `v0-2-0/project-switcher`), "Choose file…" (dialog plugin `open` with
  the filters png, jpg, jpeg, gif, webp, ico, svg), "From URL…" (an inline
  field with Fetch; a spinner after 150 ms; the error and its hint under the
  field), "Remove icon". Creating saves the name first, then sets the icon.
- The switcher menu gains "New project…", "Edit project…", "Delete
  project…". A new project becomes the active one.
- Delete confirmation: `Delete "<name>"?` with "Its N connections and their
  saved passwords will be deleted. This can't be undone." Not offered for
  the last project (the menu item is disabled with the reason). After a
  delete, switch to the first remaining project.
- Command palette: "New project…", "Edit project…".

## Acceptance criteria

- [ ] Scene tests on the memory backend: create with an icon from a file;
      icon URL error shown with its hint; duplicate name error; delete
      shows the connection count; delete unavailable for the last project.
- [ ] Real window: icon from a local PNG, an SVG, an https image URL; a
      site's address uses its favicon; a page without an icon and an offline
      URL give readable errors; the icon survives a restart; deleting a project removes its connections and
      their keychain items (`security find-generic-password -s
      com.danzabrotski.datadan -a connection:<id>` finds nothing).
- [ ] `pnpm typecheck` and `pnpm test` green.

## Notes
