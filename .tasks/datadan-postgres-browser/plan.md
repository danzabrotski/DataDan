# Build order

Two tracks after the contract is fixed: the Rust backend (delegated to a subagent, then reviewed) and the
frontend (main thread). Each step ends type-checked / tested.

1. **Contract.** design.md (done), `src/domain/*.ts` Schemas = IPC source of truth.
2. **Rename + tooling.** productName/window title/README → DataDan; tsconfig strict +
   `exactOptionalPropertyTypes`; Vite: Tailwind, unplugin-icons (Solar), Effect UI DevTools; pin the
   Effect UI snapshot ref (since replaced: `effect/ui` from `effect@4.2.1`, 2026-12-11); remove
   template assets.
3. **Rust backend** (subagent, parallel with 4–9): driver traits, Postgres driver (TLS modes, pool,
   catalog, DDL, cursor queries, cancel, timeout, notices, transaction state), keyring, profiles,
   history, workspace, export; integration tests with testcontainers; `dev/` sample database + SSL
   Postgres via docker compose.
4. **Services.** `Backend` (Tauri invoke + Schema decode, typed `BackendError`) with `layerTauri` and
   `layerMemory`; `Clipboard`, `Files`; service tests.
5. **Dialect.** Postgres quoting/literals, page/count/edit SQL, statement splitter, URL parser; unit tests.
6. **Design system.** tokens (light/dark), fonts, `Icon`, Button/IconButton/Field/menus/dialog styles.
7. **Shell.** App root: sidebar + tabs + status bar, theme, workspace restore, global shortcuts.
8. **Connections.** list, editor dialog (URL paste, SSL, CA file, read-only, test), duplicate, delete.
9. **Explorer.** lazy tree (connection → db → schema → kinds → objects), filter, refresh, keyboard nav;
   object details tab (columns, indexes, constraints, FKs both ways, triggers, size, DDL + copy).
10. **Grid.** VirtualGrid + paged queries, sort, quick filters + WHERE, resize/reorder/hide/pin,
    type-aware cells, cell viewer, selection + copy formats, export, FK navigation.
11. **Editing.** staged edits/inserts/deletes, SQL preview, atomic commit, read-only guard.
12. **Console.** CodeMirror mount, run current/selection/all, result tabs, error position highlight,
    EXPLAIN view, cancel, history panel, autocomplete from `catalog_completion`.
13. **Palette.** ⌘K over objects, tabs and actions.
14. **Tests.** Story/Scene/Play for connection editor, tree, grid, console, palette; service tests.
15. **Verify.** against Postgres in Docker: scripted checks of every acceptance criterion, keychain
    grep check, `pnpm tauri build` on macOS.
16. **Docs.** README (setup, dev, build, architecture, driver interface, credential model);
    design review in design.md against ui-ux-pro-max + apple-design checklists.
