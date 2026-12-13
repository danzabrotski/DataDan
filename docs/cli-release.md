# CLI package verification

Run the **CLI package checks** workflow from the release commit for
the macOS app, Windows MSI and Debian package. It builds packages on
native runners, invokes the included executable and tests installer logic
in temporary directories. Packaging checks are separate from publishing.

## Local results on December 12, 2026

| Check | Result |
| --- | --- |
| Standalone CLI build and dependency tree | Passed on Apple silicon. No Tauri, WebView, reqwest or image dependency |
| Workspace Clippy, dev bridge and Rust tests | Passed with Docker, including grant invalidation, changed profiles during keychain lookup, cursor limits and bound parameters |
| Desktop frontend | Typecheck, production build and 158 tests passed |
| CLI subprocess with sample PostgreSQL 16 | Passed using temporary profiles and in-memory secrets. Verified catalog, stdin, files, SQLSTATE, row and byte limits, server cancellation and closed pipes |
| macOS app | Debug and release bundles built. Desktop and CLI were arm64, CLI reported 0.3.0. The CLI passed strict ad hoc signature verification. A temporary link under a path with spaces passed version, help, completions, listing, denied writes and wrong-database checks. Configuration stayed unchanged |
| Temporary installer paths | Repeated installation, in-place replacement, move, repair, removal, spaces and conflicts passed in Rust tests |
| OS keychain | A temporary macOS home returned a sanitized keychain error. Successful retrieval with signed binaries remains unverified |
| Distribution signing, notarization and installed lifecycle | Pending on native release systems |
| Windows and Linux packages, Intel/universal macOS | Workflow added. No native results recorded here |

## Before publishing a signed build

Use a clean test login for each supported target and record OS, package,
architecture, version, signing identity and results. Keep credentials and
query rows out of release logs.

1. Install the actual artifact in a permanent location with spaces. Check
   both executables. Compare architectures with `lipo -archs` on macOS,
   `file` on Linux, or `dumpbin /headers` on Windows. On macOS verify
   `codesign --verify --deep --strict DataDan.app` and inspect both
   identities with `codesign -dv --verbose=4`. Check notarization with
   `spctl --assess --type execute DataDan.app`. On Windows inspect
   `Get-AuthenticodeSignature` for both binaries and the installer.
2. Run `node build/check-packaged-cli.mjs <path-to-packaged-cli>` from the
   matching checkout. Check the version against Desktop. Verify Settings
   refuses temporary mounts, handles a non-writable bin folder and leaves
   unrelated files and links intact. Check an earlier PATH conflict.
3. Install twice through Settings. Open a new shell and verify command
   resolution. Follow the [sample walkthrough](cli.md#sample-walkthrough)
   with a real password stored in the OS keychain. Test a locked keychain,
   a denied production profile, and a write attempt. Ensure no Desktop
   process launches for a CLI query. Verify `datadan app` opens Desktop.
4. Start a slow CLI query, then quit Desktop. Confirm it completes. Repeat
   with Ctrl-C and check the backend stops working. Revoke a grant during
   a keychain lookup and verify no session opens.
5. Upgrade in place, repeat version and query checks, then move Desktop
   and use Repair. Remove twice and confirm the saved profile still works
   in Desktop. Test manual cleanup after uninstall.
