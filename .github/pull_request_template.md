## What and why

<!-- What does this change, and what problem does it solve? Link the issue if there is one. -->

## How it was checked

- [ ] `cargo test --workspace`
- [ ] `cargo clippy --workspace --all-targets -- -D warnings`
- [ ] `npm --prefix web run build`
- [ ] `npm --prefix web run e2e` (or the scenarios this touches: `node web/e2e/run.mjs <name>`)
- [ ] A new behaviour on the board has a Playwright step, and I looked at its screenshot
