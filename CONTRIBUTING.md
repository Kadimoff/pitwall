# Contributing to Pitwall

Thanks for wanting to help. Pitwall is young, so issues that say "this confused me" are as useful
as pull requests.

## Set up

Requirements: Linux, Rust 1.89+, Node.js 20.19+ or 22.12+.

```sh
git clone https://github.com/Kadimoff/pitwall && cd pitwall
npm --prefix web ci
npm --prefix web run build
cargo run -p pitwall-cli -- serve --local      # http://127.0.0.1:7777
```

For work on the board, run the Vite dev server next to it: `npm --prefix web run dev`
(http://127.0.0.1:5173, it talks to the server on 7777).

## Before you open a pull request

```sh
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
npm --prefix web run build                      # type check + bundle
npm --prefix web run e2e                        # Playwright, about 10 minutes
```

- The e2e chain needs Chromium once: `npx playwright install chromium`. It builds nothing itself:
  run `npm --prefix web run build`, then `cargo build -p pitwall-cli`, and neither while it runs.
  The built board is compiled into the binary (`crates/pitwall-server/build.rs`), and the
  `embedded` scenario checks that copy, so build pitwall after the board.
- The scenarios pass `--web-dir web/dist`, so a fresh `npm run build` shows in all the others
  without building pitwall again. To build without the board (as CI does), set
  `PITWALL_WEB_DIST` to a folder that isn't there.
- Each scenario in [`web/e2e`](web/e2e) starts its own server on its own port with a throwaway
  board and vault, so it never touches a board you have open. Run one with
  `node web/e2e/<name>.mjs`, a few with `node web/e2e/run.mjs <name> <name>`.
- A new behaviour on the board gets a Playwright step, and you look at its screenshot
  (`/tmp/orch-e2e-shots/<name>/`). A scenario that only passes on its second try is reported as
  FLAKY: please fix it rather than ignore it.
- The README pictures come from `node web/e2e/showcase.mjs` (stand-in agents, no tokens spent).

## Where things are

| Path | What |
|---|---|
| `crates/pitwall-core` | task model, status transitions, the Markdown vault |
| `crates/pitwall-pty` | terminal sessions |
| `crates/pitwall-mcp` | MCP task and board tools |
| `crates/pitwall-server` | HTTP and WebSocket server, loops, usage, projects |
| `crates/pitwall-cli` | the `pitwall` command |
| `web/src` | the board (React, @xyflow/react, xterm.js) |
| `docs/texniki-sənəd.md` | the full technical document (Azerbaijani) |

## Style

- Rust: `cargo clippy -D warnings` clean, no `unsafe`. Comments say why, not what.
- TypeScript: the build's type check must pass.
- Keep a change to one thing, and update `docs/texniki-sənəd.md` when behaviour changes.
- Never commit tokens, keys or personal paths. Agent tokens live in `~/.config/pitwall/agents.yaml`.

## The interface language

The board and the vault are in Azerbaijani today. An English UI (and a way to add more languages)
is the biggest open item. If you'd like to take it on, open an issue first so we can agree on how
strings are kept.

## Working with agents

Pitwall is built with agents on its own board. If you use one too, point it at
[`AGENTS.md`](AGENTS.md): it explains how agents take, finish and review tasks here.

## License

By contributing you agree that your contribution is licensed under both the
[MIT](LICENSE-MIT) and [Apache-2.0](LICENSE-APACHE) licenses, like the rest of the project.
