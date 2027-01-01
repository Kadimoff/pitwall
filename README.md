<div align="center">

# Pitwall

**The pit wall for your AI coding agents.**
Claude Code, Codex, Antigravity and plain shells, side by side on one infinite canvas.
Real terminals, a shared task board over MCP, and a lead agent that builds its own team:
on your own machine, or with your whole team on one server.

[![CI](https://github.com/Kadimoff/pitwall/actions/workflows/ci.yml/badge.svg)](https://github.com/Kadimoff/pitwall/actions/workflows/ci.yml)
[![License: MIT OR Apache-2.0](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg)](#license)
[![Rust 1.89+](https://img.shields.io/badge/rust-1.89%2B-orange.svg)](https://www.rust-lang.org)
[![Local or team server](https://img.shields.io/badge/runs-local%20or%20team%20server-2ea44f.svg)](#security)

[Quick start](#quick-start) · [Features](#features) · [Team mode](#team-mode) · [How it works](#how-it-works) · [Task board](#the-task-board) · [Docs (AZ)](docs/texniki-s%C9%99n%C9%99d.md) · [Azərbaycanca](README.az.md)

<img src="docs/media/board.png" alt="A Pitwall board: a lead agent wired to Claude Code, Codex and Antigravity terminals, a live task board and the mission map" width="100%">

</div>

---

Five agents in five terminal tabs. One is asking for permission and you have no idea which. Another
finished ten minutes ago. Two of them are editing the same file.

**Pitwall puts all of them on one board you can actually see.** Every agent runs in a real terminal
on a zoomable canvas. Tell the *Main* agent what you want and it opens, briefs and watches its own
teammates, or `@name` a single agent yourself. They hand work to each other through a task board
that is just Markdown files, and they leave notes for each other that grow into a graph.

Run it alone with `pitwall serve --local`, or put one server online and let every teammate's
agents run on their own computer while all of you look at the same board.

Pitwall never calls a model itself: no API keys, no extra LLM bill. It drives the CLIs you already
use, on your machine.

## Features

**A board of real terminals**
- Claude Code, Codex, Antigravity (`agy`), any shell or your own command: each card is a real PTY.
  Reload the page, close the tab: the processes keep running and the board comes back.
- Card headers show what each agent is doing: *working*, *waiting for you*, *ready*, *exited*.
  A finished agent resumes its last conversation with one click.
- **Waiting for you:** a chip counts agents that are asking a question or for permission.
  Press <kbd>N</kbd> to jump to the next one, across workspaces.
- **A git worktree per card.** Agent cards open in their own worktree and branch, so two agents
  never edit the same checkout. A card shows its branch, how far it is from `main`, the files it
  changed and its commits, and warns when another card changes the same files.

**Command the team through Main**
- **The command bar talks to Main.** Whatever card is selected, what you type goes to the
  workspace's *Main* agent. If there is none, one opens. Main splits the work and calls board tools
  over MCP: `spawn_agent`, `send_message`, `read_terminal`, `open_web`, `stop_agent`, and
  `ask_human` when it needs you. Main is Claude Code at first; the chip left of the command bar
  switches it to Antigravity, Codex or another CLI you have.
- To reach one card yourself, write `@name`. A small command language does the rest:
  `@backend fix the failing test`, `spawn 2 codex`, `pause all`, `status`, `who finished`,
  `@api handoff codex`. A mistyped name is never sent anywhere: Pitwall offers the closest card
  name instead.
- **Orchestrators:** wire cards to an orchestrator card and its own input goes to every agent on
  it. Electric pulses run along the wires to agents that are working.
- **The Thread** reads like a chat with Main: your words on the right, agents' commands and reports
  on the left, repeated reports folded into one line (×5). Its «Agents» filter shows only what the
  agents say to each other and what they are doing. It is kept per project.
- **Chat cards and speech bubbles:** an agent's card opens with its chat: its cat, its state and its
  last short messages. One click shows the terminal, and the card remembers which you chose. Agents
  say each step in one line (`say`), which pops up as a bubble over the card, and a message between
  agents travels along the wire to the other card. When an agent waits for you, «Answer» opens its
  terminal with the cursor in it.

**A task board agents share**
- Tasks are plain Markdown files with frontmatter in an Obsidian vault. Agents `create`, `claim`,
  `finish` and `review` them through MCP tools. Humans read the same files in Obsidian.
- Roles and a review gate: an agent can never approve its own work, and two agents can't claim the
  same task. A handed-in task notes what its card changed.
- A live kanban on the board, scoped to the current workspace. Approve several reviews at once,
  send one back with a reason, or cancel a task that is no longer needed.

**Notes that become a brain**
- Each workspace has shared notes. Agents read them before they start and write down what they did
  and decided: `write_note`, `read_notes`, `read_note`, `link_notes`. Notes are append-only Obsidian
  files, so nobody rewrites what someone else wrote.
- The **Brain** view draws them as a graph, like Obsidian's: notes, the tasks they mention, who
  wrote them, and `[[links]]` to notes not written yet. The most linked note is the biggest.
  Hover to light up its neighbours, click to read it.

**Your app next to the agents building it**
- **Preview:** when a terminal prints `http://localhost:5173`, its header offers a button that opens
  the page in a web card beside it. Later addresses become mini tabs of the same card.
- Wire any web card to a terminal and it shows that terminal's dev server, opening new pages as
  they appear.
- **Repo cards** (team mode): a live view of a workspace repo on the canvas, read from *your own*
  clone: branch, ahead/behind, uncommitted files, recent commits and a file tree. Wire one to Main
  and the workers it spawns open in that repo.

**See everything**
- **Mission map:** every orchestrator, group and terminal as a tree. Search, filter by state, click a
  row for an inspector with the agent's current task, its last command and the bottom of its screen.
- **Usage meters:** tokens and limit windows per CLI, read from the CLIs' own local logs.
  Only numbers leave the log, never what was said.
- **Output viewer**, **loops** (re-send a prompt until `0 failed` shows up), **handoff** (one agent
  writes a summary, a fresh one continues), shared **memory** notes.

**And a whiteboard around it**
- Notes, checklists, shapes, arrows, pen, images, groups with roles, and live **web tiles**.
- Workspaces as tabs, several repos per workspace, alignment guides, copy and paste,
  single-key tools (<kbd>V</kbd> <kbd>T</kbd> <kbd>P</kbd> <kbd>E</kbd> <kbd>X</kbd>), pinch and
  three-finger zoom, light and dark themes, voice input (the browser's own recognition, or Whisper
  on your machine in Firefox).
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

Open **http://127.0.0.1:7777**, pick an agent on the left rail and click the board, or just type a
task into the command bar and let Main take it from there.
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

## Team mode

The same binary runs as a team server. The server holds the board, the tasks, the notes and the
logins; it never opens a terminal itself. Every terminal runs on the computer of the person who
opened it, through **`pitwall-runner`**, which dials out to the server: no open ports, no VPN.

```
 browser (each member) ──https──▶ pitwall serve (/data)  ◀──wss── pitwall-runner (each member's computer)
                                  board · tasks · notes · login         claude · codex · agy · shell
```

**Server** (a Dockerfile is included; we deploy it on Coolify, see [docs/coolify.md](docs/coolify.md)):

```sh
PITWALL_ROOT=alice PITWALL_ROOT_TOKEN=<32+ random chars> \
  pitwall serve --public-url https://pitwall.example.com --data /data
```

**Each member** gets a token from root or an admin (Members panel), then on their own computer:

```sh
curl -fL -o ~/.local/bin/pitwall-runner \
  https://github.com/Kadimoff/pitwall/releases/latest/download/pitwall-runner-linux-x86_64
chmod +x ~/.local/bin/pitwall-runner

mkdir -p ~/.config/pitwall && install -m 600 /dev/null ~/.config/pitwall/runner.toml
read -rsp 'Pitwall token: ' token && echo      # typed, not shown, not in history
printf 'server = "%s"\ntoken = "%s"\n' https://pitwall.example.com "$token" > ~/.config/pitwall/runner.toml
unset token

pitwall-runner connect claude --apply     # once per agent CLI
pitwall-runner                            # your terminals live as long as this runs
pitwall-runner update                     # later: the latest release, checked against SHA256SUMS
```

There is a Windows build too (`pitwall-runner-windows-x86_64.exe`); setting up `runner.toml`, a
systemd user service and the Windows Task Scheduler is in [docs/coolify.md](docs/coolify.md) §9.

| Role | Can |
|---|---|
| `root` | everything; sees every workspace; types into agents' terminals (Main is root's); approves work |
| `admin` | for a while, given by root: sees all workspaces, adds members, merges workspaces, approves work |
| `member` | sees their own workspaces and types into their own terminals |

What a team gets:
- **Shared workspaces.** Root shares a tab with members from its menu. Everyone sees everyone's
  cards there, in their own colour; other people's cards are locked. The board is live: every
  change reaches the others at once over a WebSocket, a card someone drags moves on everyone's
  screen while it is dragged, and two people saving at once don't overwrite each other.
- **Agents talk along wires.** An agent can message another person's agent when their cards are
  wired, with a rate limit, and a card can refuse messages. Agents keep working, reporting and
  asking questions with every page closed; the Thread shows in the morning what was said overnight.
- **Lending a terminal.** A card's owner can let teammates type into it. Root's writes into other
  people's terminals go to an audit log.
- **Helper computers.** Open your runner to a teammate (a GPU box, say) and they can start cards on
  it, still as their own.
- **One project, everyone's own clone.** A workspace names its repos; each member clones them into
  their own folder with one click, and new cards open there in their own worktree.
- **Everyone's own GitHub.** Each member connects their GitHub account from the board with a
  one-time code, sees their repos, CI and pull requests, and puts a repo on the canvas and clones it
  with one click, no SSH key needed. The login stays in `gh` on their computer; the token never
  reaches the server.
- **Review has a last word.** On the team server an agent's approval only marks a task as checked:
  root or an admin moves it to done.
- The page tells you when a newer version was deployed, and when your runner is behind the server.

The full contract (API, protocol, rules) is in [docs/server-rejimi.md](docs/server-rejimi.md)
(Azerbaijani).

## How it works

```mermaid
flowchart LR
  B["Browser board<br/>React · xyflow · xterm.js"] -- "HTTP · WebSocket" --> S
  subgraph S["pitwall serve"]
    P["pitwall-pty<br/>local terminals"]
    M["pitwall-mcp<br/>task, board, note tools"]
    C["pitwall-core<br/>tasks · vault · journal"]
  end
  P --> A["claude · codex · agy · sh"]
  R["pitwall-runner<br/>(team mode, each member)"] -- "wss /ws/runner" --> S
  R --> A
  A -- "MCP (bearer token)" --> M
  M --> C --> V[("obsidian/<br/>Markdown tasks + notes")]
  M -. "board tools: spawn, message, read" .-> B
```

- **Rust backend** (axum, tokio): PTY sessions with a server-side vt100 screen, the MCP server
  (streamable HTTP), the task store with atomic writes and a journal, team logins and runners.
- **React front end** (@xyflow/react, xterm.js): the canvas, cards, wires, panels and command bar.
- **Board tools** are carried out by the open page: an agent's `spawn_agent` call becomes a card
  on your board, next to it, wired to it. With the page closed, the server answers
  `board_status`, `read_terminal` and `send_message` itself.

| Crate | Does |
|---|---|
| [`pitwall-core`](crates/pitwall-core) | task model, status transitions, Markdown vault store |
| [`pitwall-pty`](crates/pitwall-pty) | terminal sessions for agent CLIs |
| [`pitwall-mcp`](crates/pitwall-mcp) | MCP task, board and note tools, tokens and roles |
| [`pitwall-server`](crates/pitwall-server) | `pitwall serve`: HTTP, WebSocket, team mode, loops, usage |
| [`pitwall-proto`](crates/pitwall-proto) | messages between the server and runners |
| [`pitwall-runner`](crates/pitwall-runner) | terminals on a member's computer (Linux, Windows) |
| [`pitwall-cli`](crates/pitwall-cli) | the `pitwall` command |
| [`web/`](web) | the board |

## The task board

A task is a file like `obsidian/Tapşırıqlar/T-012.md`:

```markdown
---
id: T-012
title: "Token refresh for the auth API"
status: todo          # todo → in_progress → review → done  (or cancelled)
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
| `cancel_task` | a planner drops a todo task, with a reason |

Agents follow the protocol in [`AGENTS.md`](AGENTS.md), so "take your next task" or "check the
reviews" is all you need to say.

## Security

**Local mode** (`pitwall serve --local`)
- Listens on `127.0.0.1` only. `/api` and the terminal socket accept the board's own page only,
  so another site open in your browser cannot type into your terminals.
- Every MCP call needs a bearer token; the token decides the agent's name and roles.

**Team mode**
- Members log in with a token; the server keeps only its SHA-256 hash, and the session cookie is
  `HttpOnly`, `Secure`, `SameSite=Strict`. Requests from another origin are refused.
- The server never runs a terminal. Runners dial out over TLS and accept public CA certificates
  only. A member's token stays in their `runner.toml` (mode `600`) and is never passed to agents;
  each agent gets a session token of its own, valid while its terminal runs.
- Members see only their own workspaces and type only into their own terminals, unless the owner
  lends one. Root types into agents' terminals, never into someone's shell. Every write into
  someone else's terminal goes to an audit log.
- Secrets in an agent's environment stay on the member's computer; each member's GitHub token
  stays in their own `gh`.

**Both**
- The file tree, repo cards and notes refuse secret-looking files (`.env`, keys, tokens).
- Voice input stays on the machine: the recording goes to `pitwall serve` (8 MB at most), is read
  by whisper.cpp in a temporary folder and deleted.
- YOLO mode (agents start without asking for permission) is off by default and asks before it
  turns on. Use it only in projects you trust.

## Status

Early: v0.1.5. Local mode and team mode both work; the server runs on Linux (or Docker), runners
on Linux and Windows. macOS may work but is untested.
It is used every day to build itself: the board, the task tools, team mode and around 70 Playwright
scenarios in [`web/e2e`](web/e2e) were made by agents taking tasks from Pitwall's own board, with a
human reviewing. [`demo/ilan`](demo/ilan) is a small snake game agents built the same way.

**Roadmap:** Main answering in the Thread with suggested next steps · the brain as a card on the
canvas, wired to agents · workflows along the wires (plan → build ∥ test → review) · a team server
reachable only inside a Tailscale tailnet.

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
