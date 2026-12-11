## Done
- `src/features/projects/ProjectEditor.ts`: ProjectEditor (kit Dialog: name ≤ 64 with backend errors under it; icon preview, Choose file… with the image filters, From URL… inline field + Fetch with a 150 ms delayed spinner, Remove icon; creating saves the name, then the pending icon; an icon failure after creating keeps the dialog on the new project) and DeleteProjectDialog (AlertDialog with the connection count). Commands SaveProject, SetProjectIcon, ClearProjectIcon, PickIconFile, DeleteProject.
- Switcher menu: New / Edit / Delete project… (Delete disabled with the reason for the last project). App: dialogs, new project becomes active, delete falls back to the first remaining project. Palette: New project…, Edit project….
## Verified
- ProjectEditor.play.test.ts (create with file icon, duplicate name, URL error + hint, icon failure after create, delete count + cascade, last-project refusal), switcher Plays, App stories; typecheck + 143 tests.
- WebKit + keychain bridge: PNG file, SVG file, https SVG URL, github.com → its icon, example.com → page error + hint, nonexistent.invalid → unreachable; icon after a bridge restart; delete removed the connection, its keychain item (security find-generic-password finds nothing) and the icon file.
## Open
- Uncommitted (no commits per danzabrotski). Not checked in the Tauri window itself; the epic's build check covers it.
