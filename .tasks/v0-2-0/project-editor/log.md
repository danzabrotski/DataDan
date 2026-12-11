## 2026-12-11T19:02:28Z agent s:4E174811-368A-4110-903D-B35791480F56
new: TODO

## 2026-12-11T19:02:29Z agent s:4E174811-368A-4110-903D-B35791480F56
dep add: v0-2-0/project-switcher, v0-2-0/project-icons

## 2026-12-11T19:42:55Z agent s:26B85CDB-7D2D-4846-9C10-4EB2AEB8F4B3
claim: TODO → IN_PROGRESS

## 2026-12-11T19:48:50Z agent s:26B85CDB-7D2D-4846-9C10-4EB2AEB8F4B3
done: IN_PROGRESS → DONE
Project editor (create/rename/icon from file or URL/remove) and delete confirmation; switcher and palette entries; App wiring. Checked in WebKit via a keychain bridge, incl. real URLs and keychain cleanup. Uncommitted per danzabrotski. Docs: README Features is the epic's.

## 2026-12-11T20:09:58Z agent s:26B85CDB-7D2D-4846-9C10-4EB2AEB8F4B3
Fix (danzabrotski in chat: dialog scrolled sideways): the Icon fieldset grew to its one-line hint's width (fieldset min-inline-size: min-content). Fieldset and body min-w-0, hint wraps, body no longer a scroll container; URL input min-w-0 flex-1. Checked in WebKit: nothing wider than the 440 px dialog with long URLs and errors. Uncommitted.

## 2026-12-11T20:15:42Z agent s:26B85CDB-7D2D-4846-9C10-4EB2AEB8F4B3
Fix (danzabrotski in chat: icon didn't show in New project): new commands project_icon_preview / project_icon_set_data (Rust, bridge, Backend, memory double); the create flow previews file/URL icons at once and stores that preview on create. Tests: tests/projects.rs, icons data-URL round trip, ProjectEditor Plays. Checked in WebKit with https://speekl.ai. Uncommitted.
