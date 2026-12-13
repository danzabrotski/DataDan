## Delivered

Schema and table explorer actions open an interactive diagram tab. The PostgreSQL driver fetches columns and keys in bulk. Current and named layouts persist with the workspace. SVG export includes all visible tables, even outside the viewport.

## Verification

- pnpm test passed all 164 tests, including the mounted 500-table fixture with one diagram request and no details calls.
- pnpm build passed with the Vite bundle size warning.
- cargo test --workspace --locked passed, including the PostgreSQL catalog fixture.
- The native save dialog and the release Sales walkthrough were not manually exercised.
