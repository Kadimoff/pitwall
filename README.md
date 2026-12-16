<div align="center">

# Pitwall

**The pit wall for your AI coding agents.**
Claude Code, Codex, Antigravity and plain shells, side by side on one infinite canvas.
Real terminals, a shared task board over MCP, and a lead agent that builds its own team.

[![CI](https://github.com/Kadimoff/pitwall/actions/workflows/ci.yml/badge.svg)](https://github.com/Kadimoff/pitwall/actions/workflows/ci.yml)
[![License: MIT OR Apache-2.0](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg)](#license)
[![Rust 1.89+](https://img.shields.io/badge/rust-1.89%2B-orange.svg)](https://www.rust-lang.org)
[![Local-first](https://img.shields.io/badge/runs-127.0.0.1%20only-2ea44f.svg)](#security)

[Quick start](#quick-start) · [Features](#features) · [How it works](#how-it-works) · [Task board](#the-task-board) · [Docs (AZ)](docs/texniki-s%C9%99n%C9%99d.md) · [Azərbaycanca](README.az.md)

<img src="docs/media/board.png" alt="A Pitwall board: a lead agent wired to Claude Code, Codex and Antigravity terminals, a live task board and the mission map" width="100%">

</div>

---

Five agents in five terminal tabs. One is asking for permission and you have no idea which. Another
finished ten minutes ago. Two of them are editing the same file.

**Pitwall puts all of them on one board you can actually see.** Every agent runs in a real terminal
on a zoomable canvas. Wire them to an orchestrator and send one command to the whole team, or
`@name` a single agent. They hand work to each other through a task board that is just Markdown
files, and a lead agent can spawn, brief, watch and stop its own teammates.

Pitwall never calls a model itself: no API keys, no extra LLM bill. It drives the CLIs you already
use, on your machine.

## Features

**A board of real terminals**
- Claude Code, Codex, Antigravity (`agy`), any shell or your own command: each card is a real PTY on
  the server. Reload the page, close the tab: the processes keep running and the board comes back.
- Card headers show what each agent is doing: *working*, *waiting for you*, *ready*, *exited*.
  A finished agent resumes its last conversation with one click.
- **Waiting for you:** a chip counts agents that are asking a question or for permission.
  Press <kbd>N</kbd> to jump to the next one, across workspaces.

**Command the whole team**
- Draw a wire from cards to an **orchestrator**: what you type goes to every agent on it.
  Electric pulses run along the wires to agents that are working.
- A small command language: `@backend fix the failing test`, `spawn 2 codex`, `pause all`,
  `status`, `who finished`, `@api handoff codex`. A mistyped name is never sent anywhere: Pitwall
  offers the closest card name instead.
- **A lead agent builds the team.** Type a task with nothing selected and a *Main* agent opens. It
  splits the work and calls board tools over MCP: `spawn_agent`, `send_message`, `read_terminal`,
  `open_web`, `stop_agent`, and `ask_human` when it needs you. Main is Claude Code at first; the
  chip left of the command bar switches it to Antigravity, Codex or another CLI you have.

**A task board agents share**
- Tasks are plain Markdown files with frontmatter in an Obsidian vault. Agents `create`, `claim`,
  `finish` and `review` them through MCP tools. Humans read the same files in Obsidian.
- Roles and a review gate: an agent can never approve its own work. Two agents can't claim the
  same task.
- A live kanban on the board, scoped to the current workspace.

**See everything**
- **Mission map:** every orchestrator, group and terminal as a tree. Search, filter by state, click a
  row for an inspector with the agent's current task, its last command and the bottom of its screen.
- **Usage meters:** tokens and limit windows per CLI, read from the CLIs' own local logs.
  Only numbers leave the log, never what was said.
- **Output viewer**, **loops** (re-send a prompt until `0 failed` shows up), **handoff** (one agent
  writes a summary, a fresh one continues), shared **memory** notes.

**And a whiteboard around it**
- Notes, checklists, shapes, arrows, pen, images, groups with roles, and live **web tiles** to
  watch your dev server next to the agents building it.
- Workspaces as tabs, several repos (each with its own board), alignment guides, copy and paste,
  single-key tools (<kbd>V</kbd> <kbd>T</kbd> <kbd>P</kbd> <kbd>E</kbd> <kbd>X</kbd>), light and
  dark themes, voice input (the browser's own recognition, or Whisper on your machine in Firefox).
- The board is a [JSON Canvas](https://jsoncanvas.org) file, so it opens in Obsidian too.

<table>
<tr>
<td width="50%"><img src="docs/media/mission.png" alt="Mission map with the inspector open"></td>
<td width="50%"><img src="docs/media/tasks.png" alt="The live task board"></td>
</tr>
<tr>
<td align="center"><sub>Mission map and inspector</sub></td>
<td align="center"><sub>Live task board, straight from Markdown files</sub></td>
</tr>
</table>

## Quick start

Requirements: Linux, Rust 1.89+, Node.js 20.19+ or 22.12+, and the agent CLIs you want to run
(`claude`, `codex`, `agy`) on your `PATH`.

```sh
git clone https://github.com/Kadimoff/pitwall && cd pitwall
npm --prefix web ci && npm --prefix web run build      # the board UI
cargo run --release -p pitwall-cli -- serve --local    # http://127.0.0.1:7777
```

Open **http://127.0.0.1:7777**, pick an agent on the left rail and click the board.
To work on another repo, open it from the home screen (the house icon): new terminals start in
that folder and it gets a board of its own.

> [!NOTE]
> Start `pitwall serve` from a normal terminal, not from inside an agent. The interface speaks
> English or Azerbaijani: it follows your browser's language, and Settings (the gear, top right)
> lets you pick one.

### Connect agents to the task board

With the server running, connect each CLI once. Without `--apply` the command only prints what it
would change.

```sh
pitwall connect claude --apply     # Claude Code
pitwall connect codex --apply      # Codex
pitwall connect agy --apply        # Antigravity CLI
```

Tokens are generated into `~/.config/pitwall/agents.yaml` (mode `600`) and never written to the
repo or the vault. Then tell an agent on the board: *"take your next task"*.

### Voice input

The microphone in the command bar uses the browser's speech recognition where there is one
(Chrome, Edge, Safari). Firefox and LibreWolf have none, so `pitwall serve` reads the audio itself
with [whisper.cpp](https://github.com/ggml-org/whisper.cpp), on your machine, nothing sent out:

```sh
scripts/install-whisper.sh          # builds whisper-cli, downloads the small model (~470 MB)
scripts/install-whisper.sh medium   # better Azerbaijani, ~1.5 GB and slower
```

It needs `git`, `cmake`, a C++ compiler, `curl` and `ffmpeg`, and installs into
`~/.local/share/pitwall/whisper`. Restart `pitwall serve` afterwards. Speak, pause, and the words
appear in the field (the small model takes about 10 s on 4 cores). Settings → *Speech
recognition* picks the engine; `PITWALL_WHISPER_CLI`, `PITWALL_WHISPER_MODEL` and `PITWALL_FFMPEG`
point at your own copies.

### Install

```sh
npm --prefix web ci && npm --prefix web run build      # first: the board goes into the binary
cargo install --path crates/pitwall-cli                # installs `pitwall` (and `orch`, its old name)
cd ~/code/my-app
pitwall init                                           # the task folders and the agents' rules
pitwall serve --local
```

The built board is compiled into the binary, so an installed `pitwall` serves it from any folder.
A `web/dist` folder next to where it runs (or `--web-dir`) wins, which keeps `npm run build`
changes visible without building pitwall again. `pitwall init` makes `obsidian/Tapşırıqlar`,
`obsidian/Jurnal` and a short rules note for the agents; it never writes over a file that is there.

## How it works

```mermaid
flowchart LR
  B["Browser board<br/>React · xyflow · xterm.js"] -- "HTTP · WebSocket" --> S
  subgraph S["pitwall serve (127.0.0.1)"]
    P["pitwall-pty<br/>terminal sessions"]
    M["pitwall-mcp<br/>task + board tools"]
    C["pitwall-core<br/>tasks · vault · journal"]
  end
  P --> A["claude · codex · agy · sh"]
  A -- "MCP (bearer token)" --> M
  M --> C --> V[("obsidian/<br/>Markdown tasks")]
  M -. "board tools: spawn, message, read" .-> B
```

- **Rust backend** (axum, tokio): PTY sessions with a server-side vt100 screen, the MCP server
  (streamable HTTP), the task store with atomic writes and a journal.
- **React front end** (@xyflow/react, xterm.js): the canvas, cards, wires, panels and command bar.
- **Board tools** are carried out by the open page: an agent's `spawn_agent` call becomes a card
  on your board, next to it, wired to it.

| Crate | Does |
|---|---|
| [`pitwall-core`](crates/pitwall-core) | task model, status transitions, Markdown vault store |
| [`pitwall-pty`](crates/pitwall-pty) | terminal sessions for agent CLIs |
| [`pitwall-mcp`](crates/pitwall-mcp) | MCP task and board tools, tokens and roles |
| [`pitwall-server`](crates/pitwall-server) | `pitwall serve`: HTTP, WebSocket, loops, usage |
| [`pitwall-cli`](crates/pitwall-cli) | the `pitwall` command |
| [`web/`](web) | the board |

## The task board

A task is a file like `obsidian/Tapşırıqlar/T-012.md`:

```markdown
---
id: T-012
title: "Token refresh for the auth API"
status: todo          # todo → in_progress → review → done
role: backend         # planner | reviewer | frontend | backend
owner: codex
claimed_by:
files: ["crates/api/src/auth.rs", "crates/api/tests/auth.rs"]   # the only paths it may write
depends_on: [T-010]
---
## Tapşırıq            <!-- task -->
Add token refresh to the auth API.
## Meyar               <!-- criteria -->
- [ ] an expired token is refreshed once, then refused
- [ ] cargo test passes
## Kontekst
## Nəticə              <!-- result, written by finish_task -->
## Review
```

(The section names in the file are Azerbaijani, like the rest of the vault for now; the task
panel shows them as Task, Criteria, Context and Result in the English interface.)

| Tool | Does |
|---|---|
| `list_tasks`, `get_task` | what's on the board |
| `create_task` | a planner breaks work down |
| `claim_task` | take the next task you may do (one agent per task) |
| `finish_task` | write the result, tick the criteria met, send to review |
| `review_task` | approve or reject, never your own |

Agents follow the protocol in [`AGENTS.md`](AGENTS.md), so "take your next task" or "check the
reviews" is all you need to say.

## Security

- Listens on `127.0.0.1` only. `/api` and the terminal socket accept the board's own page only,
  so another site open in your browser cannot type into your terminals.
- Every MCP call needs a bearer token; the token decides the agent's name and roles.
- The file tree and notes panel refuse secret-looking files (`.env`, keys, tokens).
- Voice input stays on the machine: the recording goes to `pitwall serve` (8 MB at most), is read
  by whisper.cpp in a temporary folder and deleted.
- YOLO mode (agents start without asking for permission) is off by default and asks before it
  turns on. Use it only in projects you trust.

## Status

Early: v0.1, local mode, Linux first (macOS may work but is untested; Windows is not supported yet).
It is used every day to build itself: the board, the task tools and 54 Playwright scenarios in
[`web/e2e`](web/e2e) were made by agents taking tasks from Pitwall's own board, with a human
reviewing. [`demo/ilan`](demo/ilan) is a small snake game agents built the same way.

**Roadmap:** workflows along the wires
(plan → build ∥ test → review) · git worktree per task · team mode with a shared board and
runners on each member's machine.

## Contributing

Issues and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

```sh
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
npm --prefix web run build
npm --prefix web run e2e     # Playwright; needs `npx playwright install chromium`
```

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or [MIT license](LICENSE-MIT)
at your option.

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in
Pitwall by you, as defined in the Apache-2.0 license, shall be dual licensed as above, without any
additional terms or conditions.

Copyright © 2026 Gadim Gadimov.
