//! HTTP and WebSocket server behind `pitwall serve`.
//!
//! - `/api/sessions` starts terminal sessions that outlive the page (T-011);
//!   `GET /ws/term?session=<id>` watches one, replaying its recent output;
//! - `GET /ws/term?cmd=<agent>` opens a terminal that ends with its socket (T-002);
//! - `/api/board` keeps the board, a JSON Canvas file;
//! - `/api/tasks` shows the task board of the vault, read-only (T-014);
//! - `/mcp` serves the task tools to agents, each with its own token (T-006),
//!   and the board tools, which the board page carries out (`desk.rs`);
//! - the built web UI is served at `/`.
//!
//! There is no login for people in local mode: it listens on 127.0.0.1 only,
//! and every endpoint refuses cross-site origins, so a web page open in the
//! browser cannot start a shell or use the task tools.
//!
//! Server mode ([`Mode::Team`], `docs/server-rejimi.md`): people log in with
//! a member token (`auth.rs`, `team.rs`); every `/api/*` route but login,
//! logout and `me`, and `/ws/*`, needs it (401), and the only allowed
//! `Origin` is the public URL's (403). Each person sees their own part of the
//! board (`board_view.rs`) and has their own projects. The server never opens
//! a terminal itself: terminals run on each member's runner (`runners.rs`,
//! `GET /ws/runner`, without `Origin`), so until one is connected
//! `POST /api/sessions` answers 409, and `/ws/term?cmd=` is always 400. A
//! member sees their own terminals and those of members they share a
//! workspace with, and types only into their own; root sees all and types
//! into every agent's (not into another's shell); an admin sees all (§6).
//! Each terminal gets its own `/mcp` token (`pitwall_s_…`), as
//! `<agent>@<member>`.
//!
//! WebSocket protocol:
//! - binary frames carry terminal bytes, both ways;
//! - text frames carry JSON control messages:
//!   client → server `{"type":"resize","cols":N,"rows":N}`,
//!   server → client `{"type":"exit","code":N|null}` just before closing.
//!
//! Session API (JSON):
//! - `GET /api/fs/list?path=` and `GET /api/fs/read?path=`: a read-only view of the project
//!   folder (`tree.rs`); paths stay inside it and secret-looking files are never read. In server
//!   mode the member's runner answers, for their open project; `GET /api/fs/dirs?path=&runner=`
//!   lists the folders on their computer, for the folder picker. With `tab=&repo=` (a repo card,
//!   D-024) it is their own folder of that workspace's repo; `GET /api/repo/status?tab=&repo=`
//!   gives that clone's git state (`repo.rs`);
//! - `GET /api/agents` → `[{id, label, command, found, yolo, resume, custom}]`: the agent catalog
//!   (`agents.rs`), the shell first; it is also the list of what may be started. Agent terminals
//!   (not the shell) also get the variables in `~/.config/nvidia/agent.env` (`agent_env.rs`);
//! - `POST /api/sessions {agent, cols?, rows?, cwd?, yolo?, resume?}` → 201 with the session
//!   (`yolo`: the agent's flag for running without asking; `resume`: continue its last conversation);
//!   in server mode also `runner?`, `worktree?` and `name?` (the card's, for the branch
//!   `pitwall/<member>/<slug>`): 201, 400 (the runner's error, an agent it has not), 409 (no runner),
//!   504 (no answer in 15 s);
//! - `GET /api/sessions` → `[{id, agent, pid, status, exit_code, started_ms, quiet_ms}]`,
//!   where status is `running` (printed in the last 2.5 s), `idle` or `exited`; in server
//!   mode also `owner`, `runner`, `host` and `online`;
//! - `DELETE /api/sessions/{id}` ends the process;
//! - `POST /api/sessions/{id}/input {text, enter?}` types text, then Enter if asked;
//! - `POST /api/sessions/{id}/signal {signal: "INT"|"STOP"|"CONT"}` signals the foreground job.
//! - `POST /api/files` (an image's bytes) → 201 `{file: "files/<name>"}`, kept beside the board;
//!   `GET /api/files/{name}` serves it;
//! - `GET /api/desk` → `{asks: [{id, tool, agent, session, args}]}`: board tools agents called,
//!   for this page to carry out (waits up to 20 s for one); `POST /api/desk/{id} {ok, text}`
//!   answers one, `text` being the tool's result or why it failed;
//!
//! Task API (JSON):
//! - `GET /api/tasks` → `{tasks: [frontmatter…], problems: [text], off}`;
//!   without a task folder `off` is true and the lists are empty; problems
//!   being task files that do not parse;
//! - `GET /api/tasks/{id}` → the frontmatter and `text`, the whole file;
//!   404 if there is no such task or no task folder.
//! - `POST /api/tasks/{id}/review` `{verdict: "approve", note?}` or
//!   `{verdict: "reject", reason}`: the person at the board decides on a task
//!   in review; answers like `GET /api/tasks/{id}`. Only from the board's own
//!   page: a request without `Origin` is refused too. 404 no such task,
//!   409 not in review, 422 a rejection without a reason.

mod agent_env;
mod agents;
mod audit;
mod auth;
mod board_view;
mod cron;
mod desk;
mod files;
mod github;
mod repo;
mod limit;
mod live;
mod loops;
mod overlap;
mod projects;
mod prompt;
mod pageless;
mod runners;
mod sessions;
mod speech;
mod team;
mod usage;
pub mod tmux;
mod tree;
mod typing;
mod vault_zip;
pub mod web;

pub use auth::presented_token;
pub use team::{DEFAULT_ROOT, MIN_ROOT_TOKEN, Member, Role, Team, TeamConfig, TeamError, public_origin, root_token_problem};

use std::collections::HashSet;
use std::ffi::OsString;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::Router;
use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path as UrlPath, Query, Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use pitwall_core::{Actor, Meta, Vault, Verdict};
use pitwall_mcp::{McpConfig, SessionTokens};
use pitwall_proto::{Answer, ToRunner};
use pitwall_pty::{Output, Program, Session, Signal, Size, Spec};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sessions::{Event, Flags, Live, Sessions};
use tokio::net::TcpListener;
use tokio::sync::broadcast::error::RecvError;
use tokio_util::sync::CancellationToken;
use tower_http::services::ServeDir;

pub const DEFAULT_PORT: u16 = 7777;

/// Port of the Vite dev server (`npm --prefix web run dev`), whose pages may
/// also open terminals.
const VITE_DEV_PORT: u16 = 5173;

/// How long to wait for the exit code after the terminal closes.
const EXIT_CODE_WAIT: Duration = Duration::from_millis(500);

#[derive(Debug, Clone)]
pub struct Config {
    /// Built web UI served at `/`: this folder, or the board built into the
    /// binary when it is not a folder (S-82). `None`: no UI.
    pub web_dir: Option<PathBuf>,
    /// Working directory for terminals that do not name one.
    pub default_cwd: PathBuf,
    /// Task folder and agent tokens for `/mcp`; without them there is no `/mcp`.
    pub mcp: Option<McpConfig>,
    /// JSON Canvas file behind `/api/board`; without it the board is not kept.
    pub board: Option<PathBuf>,
}

/// How the server runs.
#[derive(Debug)]
pub enum Mode {
    /// One person on their own computer: no login, terminals open here.
    Local,
    /// A team behind a public address (D-014): logins, each person's part of
    /// the board, terminals on the members' runners.
    Team(Arc<Team>),
}

struct AppState {
    config: Config,
    /// Server mode's people; `None`: local mode.
    team: Option<Arc<Team>>,
    allowed_origins: Vec<String>,
    sessions: Arc<Sessions>,
    /// Board tools waiting for the page.
    desk: Arc<desk::Desk>,
    /// Variables of the server that terminals must not inherit.
    env_remove: Vec<OsString>,
    /// The file with variables for agent terminals, read at each start (`agent_env.rs`).
    agent_env: Option<PathBuf>,
    /// Ends sockets that watch sessions when the server shuts down.
    streams: CancellationToken,
    board_lock: tokio::sync::Mutex<()>,
    /// Server mode: the board's open sockets, told of every save (T-208).
    live: Arc<live::Live>,
    /// Repo cards' git states, kept a few seconds per runner and folder (T-199).
    repo_states: repo::States,
    /// Commands the server types into consoles again and again (T-054).
    loops: Arc<loops::Loops>,
    /// Jobs that run by the clock (T-219); `None`: in server mode, or when the board is not kept.
    crons: Option<Arc<cron::Crons>>,
    /// The repos the board works on, and the open one (T-066).
    projects: projects::Projects,
    /// What the CLIs have used, read from their logs (T-067).
    usage: Arc<usage::Usage>,
    /// The task folder `/mcp` works on; the board only reads it.
    tasks: Option<Arc<Vault>>,
    /// When `/mcp` last heard from each terminal and agent (S-46); `None`: no `/mcp`.
    mcp_seen: Option<pitwall_mcp::Seen>,
    /// How long a new terminal's CLI has to reach `/mcp` before it counts as
    /// without the board tools (`PITWALL_MCP_GRACE_MS`, 20 s).
    mcp_grace_ms: u64,
    /// Server mode: the members' runners.
    runners: Option<Arc<runners::Runners>>,
    /// Server mode: the `/mcp` tokens of the terminals on runners.
    tokens: SessionTokens,
    /// How long a runner has to start a terminal (`PITWALL_START_WAIT_MS`, 15 s).
    start_wait: Duration,
    /// Messages for agents wait while their person types (D-021, T-186).
    typing: Arc<typing::Typing>,
    /// How much other people's agents may write to an agent (D-021, T-187).
    limits: Arc<limit::Limits>,
    /// Other cards' changes, read through a short cache (D-021, T-188).
    overlaps: Arc<overlap::Overlaps>,
    /// Server mode: who wrote to someone else's terminal (D-021, T-189).
    audit: Option<Arc<audit::Audit>>,
}

/// How long a runner has to start a terminal, unless `PITWALL_START_WAIT_MS` says.
const START_WAIT_MS: u64 = 15_000;

/// Waits a test may shorten.
#[derive(Debug, Clone)]
pub struct Timing {
    /// How long a runner has to say `Started` or `Failed` (§6: 15 s,
    /// unless `PITWALL_START_WAIT_MS` says).
    pub start_wait: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        let ms = std::env::var("PITWALL_START_WAIT_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(START_WAIT_MS);
        Self { start_wait: Duration::from_millis(ms) }
    }
}

/// How long a CLI has to reach `/mcp` after it starts, unless `PITWALL_MCP_GRACE_MS` says.
const MCP_GRACE_MS: u64 = 20_000;

/// Whether the CLI of a terminal has the board tools (S-46). A request that
/// named the terminal decides. A CLI that does not name its terminal (agy,
/// codex) counts once its agent has been heard from since the terminal
/// started; one that does (claude) only by its terminal's own requests.
fn tools_of(info: &sessions::Info, seen: Option<&pitwall_mcp::Seen>, grace_ms: u64, now_ms: u64) -> sessions::Tools {
    let Some(seen) = seen else { return sessions::Tools::Off };
    let by_name = !seen.names_terminals(&info.agent) && seen.agent(&info.agent).is_some_and(|at| at >= info.started_ms);
    let heard = seen.session(&info.id).is_some() || by_name;
    if heard {
        sessions::Tools::Yes
    } else if info.adopted || now_ms.saturating_sub(info.started_ms) < grace_ms {
        sessions::Tools::Waiting
    } else {
        sessions::Tools::No
    }
}

/// Variables that Claude Code sets in its own children, and `PITWALL_TMUX`,
/// which is for this server: a trial board started from a terminal is not to
/// leave its terminals behind. When `pitwall serve` is
/// started from inside Claude Code they would reach every terminal: a
/// `claude` started there would take itself for a nested session, and the
/// session's messaging token would leak to every program on the board.
fn inherited_noise() -> Vec<OsString> {
    std::env::vars_os()
        .map(|(name, _)| name)
        .filter(|name| {
            name.to_str().is_some_and(|n| {
                n == "CLAUDECODE" || n == "PITWALL_TMUX" || n == "CLAUDE_PID" || n == "CLAUDE_EFFORT" || n.starts_with("CLAUDE_CODE_")
            })
        })
        .collect()
}

/// Serves on `listener` in local mode until `shutdown` resolves.
pub async fn serve(
    listener: TcpListener,
    config: Config,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> std::io::Result<()> {
    serve_with(listener, config, Mode::Local, shutdown).await
}

/// Serves on `listener` in `mode` until `shutdown` resolves.
pub async fn serve_with(
    listener: TcpListener,
    config: Config,
    mode: Mode,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> std::io::Result<()> {
    serve_timed(listener, config, mode, Timing::default(), shutdown).await
}

/// [`serve_with`], with `timing`.
pub async fn serve_timed(
    listener: TcpListener,
    config: Config,
    mode: Mode,
    timing: Timing,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> std::io::Result<()> {
    serve_in(listener, config, mode, timing, Sessions::default(), shutdown).await
}

/// [`serve`], with terminals that outlive the server in `tmux` (T-220). Those
/// an earlier run left are back before the first page asks.
pub async fn serve_kept(
    listener: TcpListener,
    config: Config,
    tmux: tmux::Tmux,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> std::io::Result<()> {
    serve_in(listener, config, Mode::Local, Timing::default(), Sessions::kept_in(tmux).await, shutdown).await
}

async fn serve_in(
    listener: TcpListener,
    config: Config,
    mode: Mode,
    timing: Timing,
    sessions: Sessions,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> std::io::Result<()> {
    let port = listener.local_addr()?.port();
    // MCP streams and runner sockets stay open; they must end for the graceful shutdown to finish.
    let streams = CancellationToken::new();
    let app = router_with(config, port, streams.clone(), mode, timing, sessions);
    axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            shutdown.await;
            streams.cancel();
        })
        .await
}

/// The app. `port` is the one the server listens on; pages from it, and from
/// the Vite dev server, may open terminals.
pub fn router(config: Config, port: u16) -> Router {
    router_with(config, port, CancellationToken::new(), Mode::Local, Timing::default(), Sessions::default())
}

fn router_with(mut config: Config, port: u16, streams: CancellationToken, mode: Mode, timing: Timing, sessions: Sessions) -> Router {
    let team = match mode {
        Mode::Local => None,
        Mode::Team(team) => Some(team),
    };
    let allowed_origins: Vec<String> = match &team {
        Some(team) => vec![team.origin().to_string()],
        None => [port, VITE_DEV_PORT]
            .into_iter()
            .flat_map(|p| [format!("http://127.0.0.1:{p}"), format!("http://localhost:{p}")])
            .collect(),
    };
    let web_dir = config.web_dir.clone();
    let mut mcp = config.mcp.take();
    let tasks = mcp.as_ref().map(|mcp| Arc::clone(&mcp.vault));
    // On the team server an agent's approval marks a task checked; root or an admin moves it to done (D-021).
    if let Some(vault) = &tasks {
        vault.require_person_to_approve(team.is_some());
    }
    let sessions = Arc::new(sessions);
    let desk = Arc::new(desk::Desk::default());
    let tokens = SessionTokens::default();
    let typing = Arc::new(typing::Typing::default());
    let limits = Arc::new(limit::Limits::default());
    let overlaps = Arc::new(overlap::Overlaps::default());
    let audit = team.as_ref().map(|team| audit::Audit::new(team.data_dir(), audit::WINDOW));
    if let Some(audit) = &audit {
        audit.keep_flushing(streams.clone());
    }
    let root = team.as_ref().map(|team| team.root().to_string());
    let runners = root.as_ref().map(|root| {
        let listed = mcp.as_ref().map(|mcp| mcp.agents.clone());
        runners::Runners::new(Arc::clone(&sessions), tokens.clone(), root.clone(), listed, team.clone())
    });
    if let Some(mcp) = mcp.as_mut() {
        mcp.board = Some(Arc::new(desk::DeskBoard {
            desk: Arc::clone(&desk),
            sessions: Arc::clone(&sessions),
            typing: Arc::clone(&typing),
            limits: Arc::clone(&limits),
            overlaps: Arc::clone(&overlaps),
            audit: audit.clone(),
            runners: runners.clone(),
            board: config.board.clone().filter(|_| root.is_some()),
            root,
        }));
    }
    // Agents on the members' computers reach `/mcp` at the public address.
    let mcp_public = team.as_ref().map(|team| pitwall_mcp::Public {
        tokens: tokens.clone(),
        hosts: team.origin().split_once("://").map(|(_, host)| host.to_string()).into_iter().collect(),
    });
    let crons = config.board.as_ref().filter(|_| team.is_none()).map(|board| Arc::new(cron::Crons::load(board.with_file_name("cron.json"))));
    let projects = projects::Projects::load(&config.default_cwd, config.board.clone());
    let mcp_seen = mcp.as_ref().map(|_| pitwall_mcp::Seen::default());
    let mcp_grace_ms = std::env::var("PITWALL_MCP_GRACE_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(MCP_GRACE_MS);
    let state = Arc::new(AppState {
        config,
        team,
        allowed_origins: allowed_origins.clone(),
        sessions,
        desk,
        env_remove: inherited_noise(),
        agent_env: agent_env::default_path(),
        streams: streams.clone(),
        board_lock: tokio::sync::Mutex::new(()),
        live: Arc::default(),
        repo_states: repo::States::default(),
        loops: Arc::default(),
        crons,
        projects,
        usage: Arc::default(),
        tasks,
        mcp_seen: mcp_seen.clone(),
        mcp_grace_ms,
        runners,
        tokens,
        start_wait: timing.start_wait,
        typing,
        limits,
        overlaps,
        audit,
    });
    // `router` may be called outside a runtime; nothing keeps the time there.
    if let (Some(crons), Ok(runtime)) = (&state.crons, tokio::runtime::Handle::try_current()) {
        runtime.spawn(cron::keep_time(Arc::clone(&state), Arc::clone(crons)));
    }
    // Open to all: the login screen needs these.
    let open = Router::new()
        .route("/api/login", post(auth::login))
        .route("/api/logout", post(auth::logout))
        .route("/api/me", get(auth::me));
    let guarded = Router::new()
        .route("/ws/term", get(term_ws))
        .route("/ws/runner", get(runner_ws))
        .route("/ws/board", get(board_ws))
        .route("/api/members", get(members_list).post(team::add_member))
        .route("/api/members/{name}", delete(member_remove))
        .route("/api/members/{name}/token", post(team::renew_token))
        .route("/api/members/{name}/admin", post(team::set_admin))
        .route("/api/runners/{owner}/{host}/helper", put(runner_helper))
        .route("/api/clone", post(clone_on_runner))
        .route("/api/github", get(github::watched))
        .route("/api/github/watch", put(github::set_watched))
        .route("/api/github/repos", get(github::repos))
        .route("/api/github/repo", get(github::repo))
        .route("/api/github/login", get(github::login_state).post(github::login))
        .route("/api/repo/status", get(repo::status))
        .route("/api/agents", get(list_agents))
        .route("/api/fs/list", get(fs_list))
        .route("/api/fs/read", get(fs_read))
        .route("/api/fs/dirs", get(fs_dirs))
        .route("/api/sessions", get(list_sessions).post(start_session))
        .route("/api/sessions/{id}", delete(close_session))
        .route("/api/sessions/{id}/input", post(session_input))
        .route("/api/sessions/{id}/signal", post(session_signal))
        .route("/api/audit", get(audit_log))
        .route("/api/sessions/{id}/screen", get(session_screen))
        .route("/api/sessions/{id}/changes", get(session_changes))
        .route("/api/board", get(read_board).put(write_board))
        .route("/api/files", post(upload_file).layer(DefaultBodyLimit::max(files::MAX_BYTES + 1)))
        .route("/api/files/{name}", get(read_file))
        .route("/api/tasks", get(list_tasks))
        .route("/api/tasks/{id}", get(read_task))
        .route("/api/tasks/{id}/review", post(review_task))
        .route("/api/tasks/{id}/cancel", post(cancel_task))
        .route("/api/usage", get(usage_report))
        .route("/api/speech", get(speech_status).post(speech_text).layer(DefaultBodyLimit::max(speech::MAX_BYTES + 1)))
        .route("/api/projects", get(projects_list).delete(project_close))
        .route("/api/projects/open", post(project_open))
        .route("/api/prompt", post(prompt_write))
        .route("/api/cron", get(cron_list).post(cron_add))
        .route("/api/cron/next", get(cron_next))
        .route("/api/cron/{id}", put(cron_edit).delete(cron_remove))
        .route("/api/cron/{id}/run", post(cron_run).delete(cron_stop))
        .route("/api/loops", get(loops_list).post(loop_start))
        .route("/api/loops/{id}", delete(loop_stop))
        .route("/api/docs", get(docs_list))
        .route("/api/docs/note", get(docs_read).put(docs_write))
        .route("/api/notes", get(notes_list).post(notes_write))
        .route("/api/notes/graph", get(notes_graph))
        .route("/api/vault.zip", get(vault_zip))
        .route("/api/desk", get(desk_poll))
        .route("/api/desk/{id}", post(desk_answer))
        .layer(middleware::from_fn_with_state(Arc::clone(&state), auth::require_member));
    let api = open.merge(guarded).layer(middleware::from_fn_with_state(Arc::clone(&state), same_origin_only));
    let mut app = Router::new().merge(api).with_state(state);
    if let (Some(mcp), Some(seen)) = (mcp, mcp_seen) {
        app = app.merge(pitwall_mcp::router_public(mcp, allowed_origins, streams, seen, mcp_public));
    }
    match web_dir {
        Some(dir) if dir.is_dir() => app.fallback_service(ServeDir::new(dir)),
        Some(_) if web::built_in() => app.fallback(web::serve),
        _ => app,
    }
}

/// How `agent` starts from `catalog` (a shell, or an agent in it), with its
/// yolo flag and its «continue» arguments if asked. Flags come before a
/// subcommand the resume adds (`codex <yolo> resume --last`).
fn session_program(catalog: &[agents::Agent], agent: &str, yolo: bool, resume: bool) -> Result<Program, String> {
    if agent == "shell" {
        return match (yolo, resume) {
            (true, _) => Err("'shell' has no yolo mode".into()),
            (_, true) => Err("'shell' has no conversation to continue".into()),
            _ => Ok(Program::Shell),
        };
    }
    let entry = catalog.iter().find(|a| a.id == agent).ok_or_else(|| format!("unknown agent '{agent}'"))?;
    let mut args: Vec<String> = entry.command[1..].to_vec();
    if yolo {
        args.extend(entry.yolo.clone().ok_or_else(|| format!("'{agent}' has no yolo mode"))?);
    }
    if resume {
        args.extend(entry.resume.clone().ok_or_else(|| format!("'{agent}' has no conversation to continue"))?);
    }
    Ok(Program::Exec {
        program: entry.command[0].clone().into(),
        args: args.into_iter().map(Into::into).collect(),
    })
}

/// Variables for the terminal that runs `program`: those in `agent.env` for
/// an agent, none for the shell. Read at each start, so a changed file counts
/// without a restart. The values are secrets: they go to the child only.
async fn terminal_env(state: &AppState, program: &Program) -> Vec<(OsString, OsString)> {
    match (program, &state.agent_env) {
        (Program::Exec { .. }, Some(path)) => agent_env::load(path).await,
        _ => Vec::new(),
    }
}

#[derive(Deserialize)]
struct FsQuery {
    #[serde(default)]
    path: String,
    /// Server mode: which of the member's runners (`host` or `member/host`); else the latest.
    #[serde(default)]
    runner: Option<String>,
    /// Server mode: a repo card's workspace (D-024). With it the folder is
    /// the member's own for that workspace's `repo`, not their open project.
    #[serde(default)]
    tab: Option<String>,
    /// With `tab`: empty for the workspace's project, else one of its other repos.
    #[serde(default)]
    repo: String,
}

fn fs_refused(refused: tree::Refused, path: &str) -> Response {
    use tree::Refused::*;
    match refused {
        Outside => reject(StatusCode::BAD_REQUEST, format!("{path}: outside the project")),
        Missing => reject(StatusCode::NOT_FOUND, format!("{path}: no such file or folder")),
        Secret => reject(StatusCode::FORBIDDEN, format!("{path}: looks like a secret; it is not shown")),
        NotAFile => reject(StatusCode::BAD_REQUEST, format!("{path}: not a file")),
        NotAFolder => reject(StatusCode::BAD_REQUEST, format!("{path}: not a folder")),
    }
}

/// Asks `me`'s runner (`runner`, else their latest) about their computer.
async fn ask_runner(state: &AppState, me: &Member, runner: Option<&str>, ask: pitwall_proto::Ask) -> Result<Answer, Response> {
    let conn = state
        .runners
        .as_ref()
        .and_then(|runners| runners.pick(&me.name, runner))
        .ok_or_else(|| reject(StatusCode::CONFLICT, NO_RUNNER))?;
    let runners = state.runners.as_ref().expect("picked from it");
    match runners.ask(&conn, ask).await {
        Ok(answer) => Ok(answer),
        Err(runners::AskError::Away) => Err(reject(StatusCode::CONFLICT, NO_RUNNER)),
        Err(runners::AskError::Timeout) => Err(reject(StatusCode::GATEWAY_TIMEOUT, "the runner did not answer in time")),
    }
}

/// Server mode's «Fayllar»: the member's runner looks into their open
/// project, or, for a repo card (`tab`, D-024), into their own folder of
/// that workspace's repo.
async fn fs_on_runner(state: &AppState, me: &Member, query: &FsQuery, read: bool) -> Response {
    let root = match query.tab.as_deref() {
        Some(tab) => match repo::folder(state, me, tab, &query.repo).await {
            Ok(folder) => folder,
            Err(refused) => return refused,
        },
        None => {
            let open = state.team.as_ref().and_then(|team| team.projects(&me.name)).and_then(|(_, open)| open);
            let Some(root) = open else {
                return reject(StatusCode::CONFLICT, "no project is open: open one first");
            };
            root
        }
    };
    let path = query.path.clone();
    let ask = if read { pitwall_proto::Ask::Read { root, path } } else { pitwall_proto::Ask::List { root, path } };
    let runner = query.runner.as_deref();
    // A repo card's files come from the runner its git state comes from (T-199).
    let answer = if query.tab.is_some() { repo::ask_files(state, me, runner, ask).await } else { ask_runner(state, me, runner, ask).await };
    match answer {
        Ok(Answer::Value { value }) => Json(value).into_response(),
        Ok(Answer::Error { message }) => reject(StatusCode::BAD_REQUEST, message),
        Ok(Answer::Dirs { .. }) => reject(StatusCode::BAD_GATEWAY, "the runner answered with something else"),
        Err(refused) => refused,
    }
}

#[derive(Deserialize)]
struct DirsQuery {
    /// Absolute; empty: the member's home.
    #[serde(default)]
    path: String,
    #[serde(default)]
    runner: Option<String>,
}

/// The folder picker (server mode): the folders in `path` on the member's
/// computer, `.git` ones marked.
async fn fs_dirs(State(state): State<Arc<AppState>>, me: Member, Query(query): Query<DirsQuery>) -> Response {
    if state.team.is_none() {
        return reject(StatusCode::NOT_FOUND, "the folder picker is for server mode: give the project's path");
    }
    match ask_runner(&state, &me, query.runner.as_deref(), pitwall_proto::Ask::Dirs { path: query.path }).await {
        Ok(Answer::Dirs { path, parent, dirs, truncated }) => {
            Json(json!({ "path": path, "parent": parent, "dirs": dirs, "truncated": truncated })).into_response()
        }
        Ok(Answer::Error { message }) => reject(StatusCode::BAD_REQUEST, message),
        Ok(Answer::Value { .. }) => reject(StatusCode::BAD_GATEWAY, "the runner answered with something else"),
        Err(refused) => refused,
    }
}

/// A folder of the open project, for «Fayllar».
async fn fs_list(State(state): State<Arc<AppState>>, me: Member, Query(query): Query<FsQuery>) -> Response {
    if state.team.is_some() {
        return fs_on_runner(&state, &me, &query, false).await;
    }
    let root = state.projects.folder();
    let rel = query.path.clone();
    let found = tokio::task::spawn_blocking(move || tree::resolve(&root, &rel).and_then(|dir| tree::list(&dir))).await;
    match found {
        Ok(Ok(listing)) => Json(json!({ "path": query.path, "entries": listing.entries, "truncated": listing.truncated })).into_response(),
        Ok(Err(refused)) => fs_refused(refused, &query.path),
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    }
}

/// A rough idea in, a professional prompt out (T-218): `{text, kind}` →
/// `{prompt}`. On the person's own computer only: their `claude` writes it.
async fn prompt_write(State(state): State<Arc<AppState>>, Json(ask): Json<prompt::Ask>) -> Response {
    if state.team.is_some() {
        return reject(StatusCode::NOT_FOUND, "prompts are written on a board of your own computer");
    }
    let env = match &state.agent_env {
        Some(path) => agent_env::load(path).await,
        None => Vec::new(),
    };
    let written = match prompt::cli() {
        Some(cli) => prompt::write(&cli, &ask, env, &state.env_remove).await,
        None => Err(prompt::Refused::Missing),
    };
    match written {
        Ok(prompt) => Json(json!({ "prompt": prompt })).into_response(),
        Err(prompt::Refused::Invalid(why)) => reject(StatusCode::BAD_REQUEST, why),
        Err(prompt::Refused::Missing) => reject(StatusCode::SERVICE_UNAVAILABLE, "claude is not installed on this computer"),
        Err(prompt::Refused::Busy) => reject(StatusCode::TOO_MANY_REQUESTS, "two prompts are being written already; wait for one"),
        Err(prompt::Refused::Failed(why)) => reject(StatusCode::BAD_GATEWAY, why),
    }
}

fn cron_refused(refused: cron::Refused) -> Response {
    match refused {
        cron::Refused::Invalid(why) => reject(StatusCode::BAD_REQUEST, why),
        cron::Refused::Unknown => reject(StatusCode::NOT_FOUND, "no such cron job"),
        cron::Refused::TooMany => reject(StatusCode::CONFLICT, format!("at most {} cron jobs", cron::MAX_JOBS)),
        cron::Refused::Busy => reject(StatusCode::CONFLICT, "this cron job is running"),
        cron::Refused::File(why) => reject(StatusCode::INTERNAL_SERVER_ERROR, why),
    }
}

/// The cron jobs, or the answer that there are none here (T-219).
fn crons_of(state: &AppState) -> Result<&Arc<cron::Crons>, Response> {
    state.crons.as_ref().ok_or_else(|| reject(StatusCode::NOT_FOUND, "cron jobs run on a board of your own computer"))
}

async fn cron_list(State(state): State<Arc<AppState>>) -> Response {
    match crons_of(&state) {
        Ok(crons) => {
            let (jobs, broken) = crons.list();
            Json(json!({ "jobs": jobs, "broken": broken, "folder": state.projects.folder() })).into_response()
        }
        Err(none) => none,
    }
}

/// A new job belongs to the open project.
async fn cron_add(State(state): State<Arc<AppState>>, Json(spec): Json<cron::Spec>) -> Response {
    match crons_of(&state).and_then(|crons| crons.add(spec, state.projects.folder()).map_err(cron_refused)) {
        Ok(job) => (StatusCode::CREATED, Json(job)).into_response(),
        Err(refused) => refused,
    }
}

async fn cron_edit(State(state): State<Arc<AppState>>, UrlPath(id): UrlPath<String>, Json(spec): Json<cron::Spec>) -> Response {
    match crons_of(&state).and_then(|crons| crons.edit(&id, spec).map_err(cron_refused)) {
        Ok(job) => Json(job).into_response(),
        Err(refused) => refused,
    }
}

async fn cron_remove(State(state): State<Arc<AppState>>, UrlPath(id): UrlPath<String>) -> Response {
    match crons_of(&state).and_then(|crons| crons.remove(&id).map_err(cron_refused)) {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(refused) => refused,
    }
}

/// Runs a job now; 202: it started.
async fn cron_run(State(state): State<Arc<AppState>>, UrlPath(id): UrlPath<String>) -> Response {
    match crons_of(&state).and_then(|crons| cron::run_now(&state, crons, &id).map_err(cron_refused)) {
        Ok(()) => StatusCode::ACCEPTED.into_response(),
        Err(refused) => refused,
    }
}

async fn cron_stop(State(state): State<Arc<AppState>>, UrlPath(id): UrlPath<String>) -> Response {
    match crons_of(&state) {
        Ok(crons) if crons.stop(&id) => StatusCode::NO_CONTENT.into_response(),
        Ok(_) => reject(StatusCode::NOT_FOUND, "this cron job is not running"),
        Err(none) => none,
    }
}

#[derive(Deserialize)]
struct ScheduleQuery {
    schedule: String,
}

/// When a schedule comes next, for the form: three times, or why it is wrong.
async fn cron_next(Query(query): Query<ScheduleQuery>) -> Response {
    match cron::next_times(&query.schedule, 3) {
        Ok(times) => Json(json!({ "next_ms": times })).into_response(),
        Err(why) => reject(StatusCode::BAD_REQUEST, why),
    }
}

/// The loops on the terminals `me` sees.
async fn loops_list(State(state): State<Arc<AppState>>, me: Member) -> Response {
    let mut loops = state.loops.list();
    if state.team.is_some() {
        let mates = mates_of(&state, &me).await;
        loops.retain(|each| state.sessions.get(&each.session).is_some_and(|live| access(&me, &live, &mates) != Access::None));
    }
    Json(json!({ "loops": loops })).into_response()
}

/// A loop types into its terminal: only someone who may (§6).
async fn loop_start(State(state): State<Arc<AppState>>, me: Member, Json(spec): Json<loops::Spec>) -> Response {
    if state.sessions.get(&spec.session).is_some()
        && let Err(refused) = session_for(&state, &me, &spec.session, Access::Use).await
    {
        return refused;
    }
    match state.loops.start(&state.sessions, spec, &state.streams) {
        Ok(info) => (StatusCode::CREATED, Json(info)).into_response(),
        Err(loops::Refused::Invalid(why)) => reject(StatusCode::BAD_REQUEST, why),
        Err(loops::Refused::NoConsole) => reject(StatusCode::NOT_FOUND, "no running console with that session"),
        Err(loops::Refused::TooMany) => reject(StatusCode::TOO_MANY_REQUESTS, format!("at most {} loops at once", loops::MAX_LOOPS)),
    }
}

async fn loop_stop(State(state): State<Arc<AppState>>, me: Member, UrlPath(id): UrlPath<String>) -> Response {
    let session = state.loops.list().into_iter().find(|each| each.id == id).map(|each| each.session);
    if let Some(session) = session.filter(|session| state.sessions.get(session).is_some())
        && let Err(refused) = session_for(&state, &me, &session, Access::Use).await
    {
        return refused;
    }
    if state.loops.stop(&id) {
        StatusCode::NO_CONTENT.into_response()
    } else {
        reject(StatusCode::NOT_FOUND, format!("no loop {id}"))
    }
}

/// The vault behind the «Sənədlər» panel: the task folder's parent, with the
/// folders the server writes (tasks, journal) read-only.
fn vault_of(state: &AppState) -> Option<(PathBuf, Vec<PathBuf>)> {
    let tasks = state.tasks.as_ref()?;
    let root = tasks.dir().parent()?.to_path_buf();
    let readonly = std::iter::once(tasks.dir().to_path_buf()).chain(tasks.journal().map(Path::to_path_buf)).collect();
    Some((root, readonly))
}

fn notes_refused(refusal: tree::notes::Refusal, path: &str) -> Response {
    use tree::notes::Refusal::*;
    match refusal {
        Path(refused) => fs_refused(refused, path),
        NotANote => reject(StatusCode::BAD_REQUEST, format!("{path}: not a Markdown note")),
        ReadOnly => reject(StatusCode::FORBIDDEN, format!("{path}: kept by the server (tasks, journal); read-only here")),
        TooBig => reject(StatusCode::PAYLOAD_TOO_LARGE, format!("{path}: larger than {} bytes", tree::notes::MAX_BYTES)),
        Changed(version) => (StatusCode::CONFLICT, Json(json!({ "error": format!("{path} changed since it was read"), "version": version }))).into_response(),
        Io(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

/// The folders of the vault `me` may not see: the shared notes of the
/// workspaces they are not in (T-168). Root and admins, and local mode, see all.
async fn hidden_notes(state: &AppState, me: &Member) -> Result<Vec<String>, String> {
    if state.team.is_none() || me.sees_all() {
        return Ok(Vec::new());
    }
    let Some(path) = state.config.board.as_deref() else { return Ok(Vec::new()) };
    let board = stored_board(path).await?;
    Ok(board_view::hidden_tabs(&board, me).into_iter().map(|tab| format!("{}/{tab}", pitwall_mcp::notes::DIR)).collect())
}

/// Whether the vault path `rel` lies in one of the `hidden` folders.
fn in_hidden(rel: &str, hidden: &[String]) -> bool {
    let rel = rel.trim_start_matches("./").replace('\\', "/");
    hidden.iter().any(|dir| rel == *dir || rel.starts_with(&format!("{dir}/")))
}

async fn docs_list(State(state): State<Arc<AppState>>, me: Member) -> Response {
    let Some((root, readonly)) = vault_of(&state) else {
        return Json(json!({ "notes": [], "off": true })).into_response();
    };
    let hidden = match hidden_notes(&state, &me).await {
        Ok(hidden) => hidden,
        Err(err) => return reject(StatusCode::INTERNAL_SERVER_ERROR, err),
    };
    match tokio::task::spawn_blocking(move || tree::notes::list(&root, &readonly)).await {
        Ok(Ok((mut notes, truncated))) => {
            notes.retain(|note| !in_hidden(&note.path, &hidden));
            Json(json!({ "notes": notes, "truncated": truncated })).into_response()
        }
        Ok(Err(err)) => reject(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    }
}

async fn docs_read(State(state): State<Arc<AppState>>, me: Member, Query(query): Query<FsQuery>) -> Response {
    let Some((root, readonly)) = vault_of(&state) else {
        return reject(StatusCode::NOT_FOUND, "this server has no vault");
    };
    match hidden_notes(&state, &me).await {
        Ok(hidden) if in_hidden(&query.path, &hidden) => return reject(StatusCode::NOT_FOUND, format!("{}: not found", query.path)),
        Ok(_) => {}
        Err(err) => return reject(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
    let rel = query.path.clone();
    match tokio::task::spawn_blocking(move || tree::notes::read(&root, &rel, &readonly)).await {
        Ok(Ok(note)) => Json(note).into_response(),
        Ok(Err(refusal)) => notes_refused(refusal, &query.path),
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    }
}

#[derive(Debug, Deserialize)]
struct NoteWrite {
    path: String,
    text: String,
    /// The version the edit started from.
    version: String,
}

async fn docs_write(State(state): State<Arc<AppState>>, me: Member, Json(body): Json<NoteWrite>) -> Response {
    let Some((root, readonly)) = vault_of(&state) else {
        return reject(StatusCode::NOT_FOUND, "this server has no vault");
    };
    match hidden_notes(&state, &me).await {
        Ok(hidden) if in_hidden(&body.path, &hidden) => return reject(StatusCode::NOT_FOUND, format!("{}: not found", body.path)),
        Ok(_) => {}
        Err(err) => return reject(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
    let path = body.path.clone();
    match tokio::task::spawn_blocking(move || tree::notes::write(&root, &body.path, &body.text, &body.version, &readonly)).await {
        Ok(Ok(version)) => Json(json!({ "path": path, "version": version })).into_response(),
        Ok(Err(refusal)) => notes_refused(refusal, &path),
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    }
}

/// The notes of workspace `id` if `me` may see it (`Err`: the refusal).
async fn notes_for(state: &AppState, me: &Member, id: &str) -> Result<pitwall_mcp::notes::Notes, Response> {
    let Some(tasks) = state.tasks.as_ref() else {
        return Err(reject(StatusCode::NOT_FOUND, "this server has no vault"));
    };
    let notes = pitwall_mcp::notes::Notes::beside(tasks.dir());
    if let Err(err) = notes.dir(id) {
        return Err(reject(StatusCode::BAD_REQUEST, err));
    }
    if let (Some(_), Some(path), false) = (state.team.as_ref(), state.config.board.as_deref(), me.sees_all()) {
        let board = stored_board(path).await.map_err(|err| reject(StatusCode::INTERNAL_SERVER_ERROR, err))?;
        if !board_view::sees_tab(&board, me, id) {
            return Err(reject(StatusCode::FORBIDDEN, format!("you are not in workspace {id}")));
        }
    }
    Ok(notes)
}

#[derive(Debug, Deserialize)]
struct NotesQuery {
    workspace: String,
    query: Option<String>,
}

/// `GET /api/notes?workspace=`: a workspace's shared notes and their latest entries (T-168).
async fn notes_list(State(state): State<Arc<AppState>>, me: Member, Query(query): Query<NotesQuery>) -> Response {
    let notes = match notes_for(&state, &me, &query.workspace).await {
        Ok(notes) => notes,
        Err(refused) => return refused,
    };
    let id = query.workspace.clone();
    let found = tokio::task::spawn_blocking(move || {
        let listed = notes.list(&id)?;
        let entries = notes.entries(&id, query.query.as_deref(), NOTES_SHOWN)?;
        Ok::<_, String>((listed, entries))
    })
    .await;
    match found {
        Ok(Ok((listed, entries))) => Json(json!({ "workspace": query.workspace, "notes": listed, "entries": entries })).into_response(),
        Ok(Err(err)) => reject(StatusCode::INTERNAL_SERVER_ERROR, err),
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    }
}

/// `GET /api/notes/graph?workspace=`: a workspace's brain (T-205): its
/// notes, the tasks they name and who wrote them, and the lines between
/// (`[[ ]]` links, task, author).
async fn notes_graph(State(state): State<Arc<AppState>>, me: Member, Query(query): Query<NotesQuery>) -> Response {
    let notes = match notes_for(&state, &me, &query.workspace).await {
        Ok(notes) => notes,
        Err(refused) => return refused,
    };
    let id = query.workspace.clone();
    match tokio::task::spawn_blocking(move || notes.graph(&id)).await {
        Ok(Ok(graph)) => Json(json!({ "workspace": query.workspace, "nodes": graph.nodes, "edges": graph.edges })).into_response(),
        Ok(Err(err)) => reject(StatusCode::INTERNAL_SERVER_ERROR, err),
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    }
}

/// How many entries the board's notes panel gets.
const NOTES_SHOWN: usize = 200;

#[derive(Debug, Deserialize)]
struct NoteAdd {
    workspace: String,
    title: String,
    text: String,
}

/// `POST /api/notes`: a person adds to a workspace's note, under their name.
async fn notes_write(State(state): State<Arc<AppState>>, me: Member, Json(body): Json<NoteAdd>) -> Response {
    let notes = match notes_for(&state, &me, &body.workspace).await {
        Ok(notes) => notes,
        Err(refused) => return refused,
    };
    let author = if state.team.is_some() { me.name.clone() } else { "insan".to_string() };
    let NoteAdd { workspace, title, text } = body;
    let id = workspace.clone();
    match tokio::task::spawn_blocking(move || notes.write(&id, &author, &title, &text)).await {
        Ok(Ok(file)) => {
            tracing::info!(member = %me.name, %workspace, %file, "note written");
            (StatusCode::CREATED, Json(json!({ "workspace": workspace, "file": file }))).into_response()
        }
        Ok(Err(err)) => reject(StatusCode::BAD_REQUEST, err),
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    }
}

/// `GET /api/vault.zip`: the vault for Obsidian, without the notes of
/// workspaces the asker is not in (`vault_zip.rs`).
async fn vault_zip(State(state): State<Arc<AppState>>, me: Member) -> Response {
    let Some((root, _)) = vault_of(&state) else {
        return reject(StatusCode::NOT_FOUND, "this server has no vault");
    };
    let hidden = match hidden_notes(&state, &me).await {
        Ok(hidden) => hidden,
        Err(err) => return reject(StatusCode::INTERNAL_SERVER_ERROR, err),
    };
    let made = tokio::task::spawn_blocking(move || {
        let files = vault_zip::files(&root, &hidden)?;
        vault_zip::zip(&root, &files, "pitwall-vault")
    })
    .await;
    match made {
        Ok(Ok(bytes)) => {
            tracing::info!(member = %me.name, bytes = bytes.len(), "vault zipped");
            (
                [
                    (header::CONTENT_TYPE, "application/zip"),
                    (header::CONTENT_DISPOSITION, "attachment; filename=\"pitwall-vault.zip\""),
                    (header::CACHE_CONTROL, "no-store"),
                ],
                bytes,
            )
                .into_response()
        }
        Ok(Err(vault_zip::Refusal::TooBig)) => reject(
            StatusCode::PAYLOAD_TOO_LARGE,
            format!("the vault is larger than {} files or {} MiB", vault_zip::MAX_FILES, vault_zip::MAX_BYTES >> 20),
        ),
        Ok(Err(vault_zip::Refusal::Io(err))) => reject(StatusCode::INTERNAL_SERVER_ERROR, err),
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    }
}

/// The start of a project file as text; secrets are never read.
async fn fs_read(State(state): State<Arc<AppState>>, me: Member, Query(query): Query<FsQuery>) -> Response {
    if state.team.is_some() {
        return fs_on_runner(&state, &me, &query, true).await;
    }
    let root = state.projects.folder();
    let rel = query.path.clone();
    let found = tokio::task::spawn_blocking(move || tree::resolve(&root, &rel).and_then(|file| tree::read(&file))).await;
    match found {
        Ok(Ok(text)) => Json(json!({
            "path": query.path,
            "size": text.size,
            "text": text.text,
            "truncated": text.truncated,
            "binary": text.binary,
        }))
        .into_response(),
        Ok(Err(refused)) => fs_refused(refused, &query.path),
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    }
}

/// The catalog as the board sees it: each agent, whether its CLI is on the
/// server's `PATH`, and whether it has yolo and «continue». In server mode
/// the member's runner says what is found (`?runner=`, else their latest).
async fn list_agents(State(state): State<Arc<AppState>>, me: Member, Query(query): Query<FsQuery>) -> Response {
    if let Some(runners) = &state.runners {
        let catalog = agents::team_catalog(state.config.board.as_deref()).await;
        let conn = runners.pick(&me.name, query.runner.as_deref());
        return Json(agents::listed_on(&catalog, conn.as_ref().map(|conn| conn.agents.as_slice()))).into_response();
    }
    let catalog = agents::catalog(state.config.board.as_deref()).await;
    Json(agents::listed(&catalog, std::env::var_os("PATH").as_deref())).into_response()
}

/// Server mode while none of the member's runners is connected.
const NO_RUNNER: &str = "runner qoşulu deyil: kompüterində pitwall-runner-i işə sal";

/// What a person may do with a terminal (§6).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Access {
    None,
    See,
    /// Types into it (input, resize, signals, loops) but does not close it:
    /// someone its owner let use it (`orch.grants`, D-020).
    Use,
    Write,
}

/// `me`'s access to `live`, `mates` being the members `me` shares a
/// workspace with. Their own: all; root: every agent's, but only sees
/// another's shell; an admin or a workspace mate: sees.
fn access(me: &Member, live: &Live, mates: &HashSet<String>) -> Access {
    let Some(owner) = live.owner() else {
        // A terminal of this server: local mode, where `me` is its one person.
        return if me.is_root() { Access::Write } else { Access::None };
    };
    if owner == me.name || runs_on_computer_of(live, &me.name) {
        // One's own; or one opened on one's helper computer: it is theirs to stop (D-020).
        Access::Write
    } else if me.is_root() {
        if live.agent == "shell" { Access::See } else { Access::Write }
    } else if me.sees_all() || mates.contains(owner) {
        Access::See
    } else {
        Access::None
    }
}

/// Whether `live` runs on a runner of `name`'s (a helper computer they lent, D-020).
fn runs_on_computer_of(live: &Live, name: &str) -> bool {
    live.remote().is_some_and(|remote| remote.runner.split_once('/').is_some_and(|(member, _)| member == name))
}

/// Whether the owner of terminal `id` let `me` use it (D-020): a card of
/// theirs with that session lists `me` in `orch.grants`.
async fn granted(state: &AppState, me: &Member, id: &str, live: &Live) -> bool {
    let (Some(owner), Some(path)) = (live.owner(), state.config.board.as_deref().filter(|_| state.team.is_some())) else { return false };
    match stored_board(path).await {
        Ok(board) => grants_of(&board, id, owner).iter().any(|name| *name == me.name),
        Err(_) => false,
    }
}

/// Who may use terminal `id`: the `orch.grants` of its owner's cards.
fn grants_of<'a>(board: &'a Value, id: &str, owner: &str) -> Vec<&'a str> {
    let nodes = board.get("nodes").and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
    nodes
        .iter()
        .filter_map(|node| node.get("orch"))
        .filter(|orch| orch.get("session").and_then(Value::as_str) == Some(id) && orch.get("owner").and_then(Value::as_str) == Some(owner))
        .filter_map(|orch| orch.get("grants").and_then(Value::as_array))
        .flatten()
        .filter_map(Value::as_str)
        .collect()
}

/// The members of the workspaces (board tabs) `me` is in, themself among them.
fn tab_mates(board: &Value, me: &str) -> HashSet<String> {
    let tabs = board.get("orch").and_then(|orch| orch.get("tabs")).and_then(Value::as_array);
    let mut mates = HashSet::new();
    for tab in tabs.into_iter().flatten() {
        let members: Vec<&str> = tab
            .get("members")
            .and_then(Value::as_array)
            .map(|list| list.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();
        if members.contains(&me) {
            mates.extend(members.into_iter().map(str::to_string));
        }
    }
    mates
}

/// [`tab_mates`] of `me` on the team's board; none needed in local mode or
/// for those who see all.
async fn mates_of(state: &AppState, me: &Member) -> HashSet<String> {
    let Some(path) = state.config.board.as_deref().filter(|_| state.team.is_some() && !me.sees_all()) else {
        return HashSet::new();
    };
    match stored_board(path).await {
        Ok(board) => tab_mates(&board, &me.name),
        Err(err) => {
            tracing::warn!(%err, "workspace mates unknown");
            HashSet::new()
        }
    }
}

/// The session `id` if `me` has at least `need` access to it: 404 if they
/// do not see it, 403 if they only see it.
async fn session_for(state: &AppState, me: &Member, id: &str, need: Access) -> Result<(Arc<Live>, Access), Response> {
    let missing = || reject(StatusCode::NOT_FOUND, format!("no session {id}"));
    let live = state.sessions.get(id).ok_or_else(missing)?;
    let mut has = access(me, &live, &HashSet::new());
    if has == Access::None {
        // Workspace mates are read from the board only when they decide.
        has = access(me, &live, &mates_of(state, me).await);
    }
    if has < Access::Use && need <= Access::Use && granted(state, me, id, &live).await {
        has = Access::Use;
    }
    match has {
        Access::None => Err(missing()),
        has if has < need => Err(reject(StatusCode::FORBIDDEN, format!("session {id} is not yours: you may only watch it"))),
        has => Ok((live, has)),
    }
}

/// `info` with whether its CLI has the board tools.
fn with_tools(state: &AppState, mut info: sessions::Info) -> sessions::Info {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
    info.tools = tools_of(&info, state.mcp_seen.as_ref(), state.mcp_grace_ms, now);
    info
}

fn default_cmd() -> String {
    "shell".into()
}

#[derive(Debug, Deserialize)]
struct TermQuery {
    /// Watch this session instead of starting a new terminal.
    session: Option<String>,
    #[serde(default = "default_cmd")]
    cmd: String,
    cwd: Option<PathBuf>,
    cols: Option<u16>,
    rows: Option<u16>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ClientMessage {
    Resize { cols: u16, rows: u16 },
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ServerMessage {
    Exit { code: Option<u32> },
}

fn reject(status: StatusCode, reason: impl Into<String>) -> Response {
    let reason = reason.into();
    tracing::warn!(%status, %reason, "request refused");
    (status, reason).into_response()
}

/// Browsers send Origin on WebSocket requests and on every request that can
/// change something; other local clients (CLI tools, tests) may omit it and
/// are allowed.
fn origin_allowed(state: &AppState, headers: &HeaderMap) -> Result<(), Response> {
    match headers.get(header::ORIGIN) {
        Some(origin) if !origin.to_str().is_ok_and(|o| state.allowed_origins.iter().any(|a| a == o)) => {
            Err(reject(StatusCode::FORBIDDEN, format!("origin not allowed: {origin:?}")))
        }
        _ => Ok(()),
    }
}

async fn same_origin_only(State(state): State<Arc<AppState>>, request: Request, next: Next) -> Response {
    match origin_allowed(&state, request.headers()) {
        Ok(()) => next.run(request).await,
        Err(refused) => refused,
    }
}

/// The terminal's working directory: `cwd` if given and a folder, else the open project's.
fn working_dir(state: &AppState, cwd: Option<PathBuf>) -> Result<PathBuf, Response> {
    let cwd = cwd.unwrap_or_else(|| state.projects.folder());
    if cwd.is_dir() {
        Ok(cwd)
    } else {
        Err(reject(StatusCode::BAD_REQUEST, format!("not a directory: {}", cwd.display())))
    }
}

fn size_or_default(cols: Option<u16>, rows: Option<u16>) -> Size {
    let default = Size::default();
    Size {
        cols: cols.unwrap_or(default.cols),
        rows: rows.unwrap_or(default.rows),
    }
}

async fn term_ws(
    State(state): State<Arc<AppState>>,
    me: Member,
    headers: HeaderMap,
    Query(query): Query<TermQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(refused) = origin_allowed(&state, &headers) {
        return refused;
    }

    if let Some(id) = query.session {
        let (live, access) = match session_for(&state, &me, &id, Access::See).await {
            Ok(found) => found,
            Err(refused) => return refused,
        };
        let streams = state.streams.clone();
        let keys = Arc::clone(&state.typing);
        // Typing into someone else's terminal is written down (T-189).
        let watcher = match (&state.audit, live.owner()) {
            (Some(audit), Some(owner)) if owner != me.name && access >= Access::Use => {
                Some(Watcher { audit: Arc::clone(audit), who: me.name.clone(), owner: owner.to_string(), card: card_name(&state, &id).await })
            }
            _ => None,
        };
        return ws.on_upgrade(move |socket| watch(socket, live, streams, (access >= Access::Use).then_some(keys), watcher));
    }

    if state.team.is_some() {
        return reject(StatusCode::BAD_REQUEST, "server mode opens no terminal on the server: start one with POST /api/sessions");
    }
    let catalog = agents::catalog(state.config.board.as_deref()).await;
    let Ok(program) = session_program(&catalog, &query.cmd, false, false) else {
        return reject(StatusCode::BAD_REQUEST, format!("unknown cmd '{}'", query.cmd));
    };
    let cwd = match working_dir(&state, query.cwd) {
        Ok(cwd) => cwd,
        Err(refused) => return refused,
    };
    let env = terminal_env(&state, &program).await;
    let spec = Spec {
        program,
        cwd,
        size: size_or_default(query.cols, query.rows),
        env_remove: state.env_remove.clone(),
        env,
    };
    let (session, output) = match Session::spawn(&spec) {
        Ok(started) => started,
        Err(err) => return reject(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    };
    tracing::info!(cmd = %query.cmd, pid = ?session.pid(), "terminal opened");
    ws.on_upgrade(move |socket| pump(socket, session, output))
}

/// Moves bytes between the WebSocket and the PTY until either side ends.
/// Dropping `session` at the end stops the process.
async fn pump(mut socket: WebSocket, mut session: Session, mut output: Output) {
    loop {
        tokio::select! {
            chunk = output.recv() => match chunk {
                Some(bytes) => {
                    if socket.send(Message::Binary(bytes.into())).await.is_err() {
                        break;
                    }
                }
                None => {
                    let code = session.wait_exit(EXIT_CODE_WAIT).await;
                    let exit = serde_json::to_string(&ServerMessage::Exit { code })
                        .expect("ServerMessage serializes");
                    let _ = socket.send(Message::Text(exit.into())).await;
                    let _ = socket.send(Message::Close(None)).await;
                    break;
                }
            },
            message = socket.recv() => match message {
                Some(Ok(Message::Binary(bytes))) => {
                    if session.write(bytes).is_err() {
                        break;
                    }
                }
                Some(Ok(Message::Text(text))) => match serde_json::from_str(&text) {
                    Ok(ClientMessage::Resize { cols, rows }) => {
                        if let Err(err) = session.resize(Size { cols, rows }) {
                            tracing::warn!(%err, "resize failed");
                        }
                    }
                    Err(err) => tracing::debug!(%err, "ignoring control message"),
                },
                // axum answers pings itself.
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                Some(Ok(Message::Close(_)) | Err(_)) | None => break,
            },
        }
    }
    tracing::info!(pid = ?session.pid(), "terminal closed");
}

fn exit_message(code: Option<u32>) -> Message {
    let exit = serde_json::to_string(&ServerMessage::Exit { code }).expect("ServerMessage serializes");
    Message::Text(exit.into())
}

/// Who watches someone else's terminal and may type into it, for the audit log (T-189).
struct Watcher {
    audit: Arc<audit::Audit>,
    who: String,
    owner: String,
    card: Option<String>,
}

/// The name of terminal `id`'s card on the board, if it has one.
async fn card_name(state: &AppState, id: &str) -> Option<String> {
    let board = stored_board(state.config.board.as_deref()?).await.ok()?;
    board_view::card_name_of(&board, id)
}

/// Writes down what `me` did to someone else's terminal `live` (T-189); nothing for one's own.
async fn audit(state: &AppState, me: &Member, live: &Live, make: impl FnOnce(audit::Entry) -> audit::Entry, kind: &str) {
    let (Some(log), Some(owner)) = (&state.audit, live.owner()) else { return };
    if owner == me.name {
        return;
    }
    let card = card_name(state, &live.id).await;
    log.record(make(audit::Entry::new(&me.name, &live.id, owner, kind).card(card)));
}

/// `GET /api/audit?day=YYYY-MM-DD` (D-021, T-189): that day's entries
/// (default today, UTC), newest first, and the days there are. Root and admins only.
#[derive(Debug, Deserialize)]
struct AuditQuery {
    day: Option<String>,
}

async fn audit_log(State(state): State<Arc<AppState>>, me: Member, Query(query): Query<AuditQuery>) -> Response {
    let Some(log) = &state.audit else { return reject(StatusCode::NOT_FOUND, "the audit log is kept on the team server") };
    if !me.sees_all() {
        return reject(StatusCode::FORBIDDEN, "only root and admins read the audit log");
    }
    let day = query.day.filter(|d| !d.is_empty()).unwrap_or_else(|| audit::day_of(audit::now_ms()));
    match log.read(&day) {
        Ok((entries, days)) => Json(json!({ "day": day, "entries": entries, "days": days })).into_response(),
        Err(err) => reject(StatusCode::BAD_REQUEST, err),
    }
}

/// Shows a session in one socket: its recent output first, then everything
/// new, until the process ends, the socket closes or the server stops. The
/// process keeps running when the socket goes. Without `typing` what comes
/// from the socket (input, resizes) is dropped: the terminal is someone else's.
/// With it, what the person types is noted there, so messages for the agent
/// wait until they stop (T-186).
async fn watch(mut socket: WebSocket, live: Arc<Live>, streams: CancellationToken, typing: Option<Arc<typing::Typing>>, watcher: Option<Watcher>) {
    let attached = live.attach();
    if !attached.history.is_empty() && socket.send(Message::Binary(attached.history.into())).await.is_err() {
        return;
    }
    if let Some(code) = attached.exit {
        let _ = socket.send(exit_message(code)).await;
        let _ = socket.send(Message::Close(None)).await;
        return;
    }
    let mut events = attached.events;
    loop {
        tokio::select! {
            () = streams.cancelled() => break,
            event = events.recv() => match event {
                Ok(Event::Exit(code)) => {
                    let _ = socket.send(exit_message(code)).await;
                    let _ = socket.send(Message::Close(None)).await;
                    break;
                }
                Ok(event) => {
                    if let Some(bytes) = event.bytes()
                        && socket.send(Message::Binary(bytes)).await.is_err()
                    {
                        break;
                    }
                }
                // Too slow to keep up: the page reconnects and gets the history again.
                Err(RecvError::Lagged(_)) => {
                    let frame = CloseFrame { code: 4000, reason: "fell behind; reconnect".into() };
                    let _ = socket.send(Message::Close(Some(frame))).await;
                    break;
                }
                Err(RecvError::Closed) => break,
            },
            message = socket.recv() => match message {
                Some(Ok(Message::Binary(bytes))) if let Some(keys) = &typing => {
                    keys.human(&live.id, &bytes);
                    if let Some(w) = &watcher {
                        w.audit.keys(&w.who, &live.id, &w.owner, w.card.clone(), bytes.len(), false);
                    }
                    // A local process that cannot take input has ended; a
                    // runner that is away may come back: its typing is lost.
                    if let Err(err) = live.write(bytes)
                        && live.remote().is_none()
                    {
                        tracing::debug!(%err, "input not taken");
                        break;
                    }
                }
                Some(Ok(Message::Text(text))) if typing.is_some() => match serde_json::from_str(&text) {
                    Ok(ClientMessage::Resize { cols, rows }) => {
                        if let Some(w) = &watcher {
                            w.audit.keys(&w.who, &live.id, &w.owner, w.card.clone(), 0, true);
                        }
                        live.resize(Size { cols, rows })
                    }
                    Err(err) => tracing::debug!(%err, "ignoring control message"),
                },
                Some(Ok(Message::Binary(_) | Message::Text(_))) => {}
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                Some(Ok(Message::Close(_)) | Err(_)) | None => break,
            },
        }
    }
}

#[derive(Debug, Deserialize)]
struct NewSession {
    agent: String,
    cols: Option<u16>,
    rows: Option<u16>,
    cwd: Option<PathBuf>,
    /// Start the agent with its flag for running without asking.
    #[serde(default)]
    yolo: bool,
    /// Continue the agent's most recent conversation in the working folder.
    #[serde(default)]
    resume: bool,
    /// Server mode: which of the member's runners (`host` or `member/host`); else the latest.
    #[serde(default)]
    runner: Option<String>,
    /// Server mode: in a git worktree of its own (T-153).
    #[serde(default)]
    worktree: bool,
    /// The card's name: the worktree branch is named after it.
    #[serde(default)]
    name: Option<String>,
    /// A GitHub terminal (D-022, D-025): only on the person's own computer.
    #[serde(default)]
    github: bool,
}

/// Where a GitHub terminal opens (D-022, D-025): on a computer of the
/// person's own, where their GitHub sign-in is.
const GITHUB_OWN_COMPUTER: &str = "GitHub terminalı yalnız öz kompüterində açılır: GitHub girişin oradadır";

async fn start_session(State(state): State<Arc<AppState>>, me: Member, Json(new): Json<NewSession>) -> Response {
    if state.team.is_some() {
        return start_on_runner(&state, &me, new).await;
    }
    let catalog = agents::catalog(state.config.board.as_deref()).await;
    let program = match session_program(&catalog, &new.agent, new.yolo, new.resume) {
        Ok(program) => program,
        Err(reason) => return reject(StatusCode::BAD_REQUEST, reason),
    };
    let cwd = match working_dir(&state, new.cwd) {
        Ok(cwd) => cwd,
        Err(refused) => return refused,
    };
    let env = terminal_env(&state, &program).await;
    let spec = Spec {
        program,
        cwd,
        size: size_or_default(new.cols, new.rows),
        env_remove: state.env_remove.clone(),
        // From agent.env; `start` adds PITWALL_SESSION (and ORCH_SESSION), which it cannot set.
        env,
    };
    match state.sessions.start(&new.agent, Flags { yolo: new.yolo, resumed: new.resume, github: new.github }, &spec).await {
        Ok(live) => (StatusCode::CREATED, Json(live.info())).into_response(),
        Err(err) => reject(StatusCode::SERVICE_UNAVAILABLE, err),
    }
}

/// `POST /api/sessions` in server mode: the member's runner starts it, with
/// a `/mcp` token of its own; 201 once it says `Started`, 400 with its
/// error, 504 if it says nothing in time (a later `Started` is stopped).
async fn start_on_runner(state: &AppState, me: &Member, new: NewSession) -> Response {
    let (Some(team), Some(runners)) = (&state.team, &state.runners) else {
        return reject(StatusCode::CONFLICT, NO_RUNNER);
    };
    // The member's own runner, or a helper runner someone opened to them (D-020).
    let conn = match runners.pick(&me.name, new.runner.as_deref()) {
        Some(conn) => conn,
        None => match new.runner.as_deref().filter(|id| id.contains('/')).and_then(|id| runners.get(id)) {
            Some(conn) if team.may_use_runner(&conn.id, &me.name) => conn,
            Some(conn) => return reject(StatusCode::FORBIDDEN, format!("{} sənə açıq deyil: sahibi onu köməkçi etməyib", conn.id)),
            None => return reject(StatusCode::CONFLICT, NO_RUNNER),
        },
    };
    let borrowed = conn.member != me.name;
    if new.github && borrowed {
        return reject(StatusCode::FORBIDDEN, GITHUB_OWN_COMPUTER);
    }
    let catalog = agents::team_catalog(state.config.board.as_deref()).await;
    let program = match session_program(&catalog, &new.agent, new.yolo, new.resume) {
        Ok(program) => program,
        Err(reason) => return reject(StatusCode::BAD_REQUEST, reason),
    };
    if new.agent != "shell" && !conn.agents.contains(&new.agent) {
        return reject(StatusCode::BAD_REQUEST, format!("{} bu kompüterdə tapılmadı", new.agent));
    }
    let cwd = match &new.cwd {
        Some(cwd) => cwd.to_string_lossy().into_owned(),
        // On a helper computer the member's own project folder is not there: its home is.
        None if borrowed => conn.home.clone(),
        None => team.projects(&me.name).and_then(|(_, open)| open).unwrap_or_default(),
    };
    if !projects::looks_absolute(&cwd) {
        return reject(StatusCode::BAD_REQUEST, "no folder to start in: open a project, or give cwd as a full path on your computer");
    }
    if state.sessions.of_owner(&me.name).len() >= sessions::MAX_SESSIONS {
        return reject(StatusCode::SERVICE_UNAVAILABLE, format!("too many sessions (at most {}); close some first", sessions::MAX_SESSIONS));
    }

    let sid = state.sessions.new_id();
    let worktree = new
        .worktree
        .then(|| format!("pitwall/{}/{}", me.name, runners::branch_slug(new.name.as_deref().unwrap_or_default(), &sid)));
    let token = match state.tokens.issue(runners.identity(&new.agent, &me.name), &me.name, &sid) {
        Ok(token) => token,
        Err(err) => return reject(StatusCode::INTERNAL_SERVER_ERROR, format!("cannot make a token: {err}")),
    };
    let size = size_or_default(new.cols, new.rows);
    let program = match program {
        Program::Shell => pitwall_proto::Program::Shell,
        Program::Exec { program, args } => pitwall_proto::Program::Exec {
            argv: std::iter::once(program).chain(args).map(|arg| arg.to_string_lossy().into_owned()).collect(),
        },
    };
    let env = vec![
        ("PITWALL_SESSION".to_string(), sid.clone()),
        ("PITWALL_TOKEN".to_string(), token),
        ("PITWALL_URL".to_string(), format!("{}{}", team.public_url().trim_end_matches('/'), pitwall_mcp::PATH)),
    ];
    let message = ToRunner::Start {
        sid: sid.clone(),
        agent: new.agent.clone(),
        program,
        cwd: cwd.clone(),
        cols: size.cols,
        rows: size.rows,
        env,
        worktree,
    };
    let flags = Flags { yolo: new.yolo, resumed: new.resume, github: new.github };
    let starting = runners::Starting { owner: me.name.clone(), agent: new.agent.clone(), flags, cwd, size };
    let mut answer = match conn.start(message, starting) {
        Ok(answer) => answer,
        Err(err) => {
            state.tokens.revoke_session(&sid);
            return reject(StatusCode::CONFLICT, err);
        }
    };
    let result = match tokio::time::timeout(state.start_wait, &mut answer).await {
        Ok(result) => result,
        Err(_) if conn.abandon(&sid) => {
            state.tokens.revoke_session(&sid);
            let secs = state.start_wait.as_secs_f32();
            return reject(StatusCode::GATEWAY_TIMEOUT, format!("the runner did not start {} in {secs} s", new.agent));
        }
        // The answer came as the wait ran out.
        Err(_) => answer.await,
    };
    match result {
        Ok(Ok(live)) => {
            // Whose it is and where it runs, for a restart (T-155; a helper's, D-020).
            runners.place(&live.id, &me.name, &conn.id, new.github);
            tracing::info!(sid = %live.id, agent = %live.agent, runner = %conn.id, owner = %me.name, "started on a runner");
            (StatusCode::CREATED, Json(with_tools(state, live.info()))).into_response()
        }
        Ok(Err(error)) => {
            state.tokens.revoke_session(&sid);
            reject(StatusCode::BAD_REQUEST, error)
        }
        Err(_) => {
            state.tokens.revoke_session(&sid);
            reject(StatusCode::GATEWAY_TIMEOUT, "the runner went away before it answered")
        }
    }
}

async fn list_sessions(State(state): State<Arc<AppState>>, me: Member) -> Json<Vec<sessions::Info>> {
    let all = state.sessions.all();
    let mates = if all.iter().any(|live| access(&me, live, &HashSet::new()) == Access::None) {
        mates_of(&state, &me).await
    } else {
        HashSet::new()
    };
    let list = all
        .iter()
        .filter(|live| access(&me, live, &mates) != Access::None)
        .map(|live| with_tools(&state, live.info()))
        .collect();
    Json(list)
}

async fn close_session(State(state): State<Arc<AppState>>, me: Member, UrlPath(id): UrlPath<String>) -> Response {
    let live = match session_for(&state, &me, &id, Access::Write).await {
        Ok((live, _)) => live,
        Err(refused) => return refused,
    };
    audit(&state, &me, &live, |e| e, "close").await;
    if state.sessions.remove(&id) {
        state.tokens.revoke_session(&id);
        state.typing.forget(&id);
        if let Some(runners) = &state.runners {
            runners.forget(&id);
        }
        StatusCode::NO_CONTENT.into_response()
    } else {
        reject(StatusCode::NOT_FOUND, format!("no session {id}"))
    }
}

/// A session `me` may type into and that still runs.
async fn find(state: &AppState, me: &Member, id: &str) -> Result<Arc<Live>, Response> {
    let (live, _) = session_for(state, me, id, Access::Use).await?;
    if live.exited() {
        return Err(reject(StatusCode::CONFLICT, format!("session {id} has ended")));
    }
    Ok(live)
}

#[derive(Debug, Deserialize)]
struct Input {
    text: String,
    #[serde(default)]
    enter: bool,
    /// The agent session a message comes from (`send_message`). With it, a
    /// workspace mate's agent wired to that one may be written to (D-019).
    #[serde(default)]
    from: Option<String>,
    /// Typed for the board, not by the person (a `[Pitwall]` note, a
    /// worker's first prompt). Like a message with `from`, it waits while
    /// the person types there (T-186).
    #[serde(default)]
    queue: bool,
}

async fn session_input(
    State(state): State<Arc<AppState>>,
    me: Member,
    UrlPath(id): UrlPath<String>,
    Json(input): Json<Input>,
) -> Response {
    let live = match find(&state, &me, &id).await {
        Ok(live) => live,
        Err(refused) => match input.from.as_deref() {
            Some(from) if message_allowed(&state, &me, from, &id).await => match state.sessions.get(&id) {
                Some(live) if !live.exited() => live,
                _ => return refused,
            },
            _ => return refused,
        },
    };
    // Another person's agent: within the hour's limit, and not to a card that takes none (T-187).
    if let Some(from) = input.from.as_deref()
        && let (Some(sender), Some(owner)) = (state.sessions.get(from).and_then(|s| s.owner().map(str::to_string)), live.owner())
        && sender != owner
    {
        let board = match state.config.board.as_deref() {
            Some(path) => stored_board(path).await.ok(),
            None => None,
        };
        if let Err(refusal) = state.limits.check(board.as_ref(), &sender, &id, owner) {
            let status = if refusal == limit::Refusal::Quiet { StatusCode::FORBIDDEN } else { StatusCode::TOO_MANY_REQUESTS };
            let card = board.as_ref().and_then(|b| board_view::card_name_of(b, &id)).unwrap_or_else(|| id.clone());
            return reject(status, refusal.say(&card));
        }
    }
    // A message waits while the person types there (T-186): `202 {queued}` says it waits.
    if input.from.is_some() || input.queue {
        // An agent's message to someone else's terminal is written down with its text (T-189);
        // what the page itself types there (a prompt the person wrote) only by its size.
        match input.from.as_deref() {
            Some(from) => {
                let agent = card_name(&state, from).await.unwrap_or_else(|| from.to_string());
                let text = input.text.clone();
                audit(&state, &me, &live, |e| e.agent(agent).text(&text), "message").await;
            }
            None => {
                let written = input.text.len();
                audit(&state, &me, &live, |e| e.bytes(written), "input").await;
            }
        }
        return match state.typing.message(&live, input.text, input.enter).await {
            Ok(typing::Delivery::Typed) => StatusCode::NO_CONTENT.into_response(),
            Ok(typing::Delivery::Queued { place }) => (StatusCode::ACCEPTED, Json(json!({ "queued": place }))).into_response(),
            Err(err) => reject(StatusCode::CONFLICT, err),
        };
    }
    let mut bytes = input.text.into_bytes();
    if input.enter {
        bytes.push(b'\r');
    }
    // The person's own typing is never held; it is noted.
    state.typing.human(&id, &bytes);
    let written = bytes.len();
    match live.write(bytes) {
        Ok(()) => {
            // Into someone else's terminal: how much, never what (T-189).
            audit(&state, &me, &live, |e| e.bytes(written), "input").await;
            StatusCode::NO_CONTENT.into_response()
        }
        Err(err) => reject(StatusCode::CONFLICT, err),
    }
}

/// Whether `me`'s agent `from` may type a message into another person's
/// agent `to` (D-019): both are agents (a shell never takes one), both cards
/// are on one workspace whose members have both people, and the cards are
/// wired, through an orchestrator they share or as lead and worker.
async fn message_allowed(state: &AppState, me: &Member, from: &str, to: &str) -> bool {
    let (Some(_), Some(path)) = (&state.team, state.config.board.as_deref()) else { return false };
    let (Some(sender), Some(target)) = (state.sessions.get(from), state.sessions.get(to)) else { return false };
    let Some(owner) = target.owner() else { return false };
    if sender.owner() != Some(me.name.as_str()) || sender.agent == "shell" || target.agent == "shell" || sender.exited() {
        return false;
    }
    match stored_board(path).await {
        Ok(board) => wired_mates(&board, from, to, &me.name, owner),
        Err(_) => false,
    }
}

/// The board part of [`message_allowed`].
pub(crate) fn wired_mates(board: &Value, from: &str, to: &str, me: &str, owner: &str) -> bool {
    let nodes = board.get("nodes").and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
    let edges = board.get("edges").and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
    let field = |node: &Value, key: &str| node.get("orch").and_then(|o| o.get(key)).and_then(Value::as_str).map(str::to_string);
    let card = |sid: &str| nodes.iter().find(|n| field(n, "session").as_deref() == Some(sid));
    let (Some(a), Some(b)) = (card(from), card(to)) else { return false };
    let id = |n: &Value| n.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
    let Some(tab) = field(a, "tab").filter(|t| field(b, "tab").as_deref() == Some(t.as_str())) else { return false };
    let shared = board
        .get("orch")
        .and_then(|o| o.get("tabs"))
        .and_then(Value::as_array)
        .and_then(|tabs| tabs.iter().find(|t| t.get("id").and_then(Value::as_str) == Some(tab.as_str())))
        .and_then(|t| t.get("members"))
        .and_then(Value::as_array)
        .is_some_and(|m| [me, owner].iter().all(|who| m.iter().any(|x| x.as_str() == Some(*who))));
    if !shared {
        return false;
    }
    if field(a, "lead").as_deref() == Some(id(b).as_str()) || field(b, "lead").as_deref() == Some(id(a).as_str()) {
        return true;
    }
    // The orchestrators wired to a card, or to its group.
    let hubs = |card: &Value| -> HashSet<String> {
        let ends: Vec<String> = std::iter::once(id(card)).chain(field(card, "group")).collect();
        edges
            .iter()
            .filter(|e| e.get("orch").and_then(|o| o.get("kind")).and_then(Value::as_str) == Some("wire"))
            .filter(|e| e.get("toNode").and_then(Value::as_str).is_some_and(|t| ends.iter().any(|end| end == t)))
            .filter_map(|e| e.get("fromNode").and_then(Value::as_str))
            .filter(|hub| nodes.iter().any(|n| n.get("id").and_then(Value::as_str) == Some(*hub) && field(n, "kind").as_deref() == Some("orchestrator")))
            .map(str::to_string)
            .collect()
    };
    !hubs(a).is_disjoint(&hubs(b))
}

/// Whose asks a page takes: in server mode its member's (`desk.rs`).
fn desk_member<'a>(state: &AppState, me: &'a Member) -> Option<&'a str> {
    state.team.as_ref().map(|_| me.name.as_str())
}

/// The page takes the board tools agents called (`desk.rs`).
async fn desk_poll(State(state): State<Arc<AppState>>, me: Member) -> Response {
    let asks = tokio::select! {
        asks = state.desk.poll_for(desk_member(&state, &me), desk::POLL_WAIT) => asks,
        () = state.streams.cancelled() => Vec::new(),
    };
    Json(json!({ "asks": asks })).into_response()
}

#[derive(Debug, Deserialize)]
struct DeskAnswer {
    ok: bool,
    text: String,
}

async fn desk_answer(State(state): State<Arc<AppState>>, me: Member, UrlPath(id): UrlPath<u64>, Json(answer): Json<DeskAnswer>) -> Response {
    let result = if answer.ok { Ok(answer.text) } else { Err(answer.text) };
    if state.desk.answer_for(desk_member(&state, &me), id, result) {
        StatusCode::NO_CONTENT.into_response()
    } else {
        reject(StatusCode::NOT_FOUND, "no such open request (answered, or the agent stopped waiting)")
    }
}

#[derive(Debug, Deserialize)]
struct SignalRequest {
    signal: String,
}

#[derive(Debug, Deserialize)]
struct ScreenQuery {
    lines: Option<usize>,
}

/// The bottom of a terminal's screen as text (T-068): the page reads it for
/// cards it does not show (other workspaces) to see whether they ask the person.
async fn session_screen(State(state): State<Arc<AppState>>, me: Member, UrlPath(id): UrlPath<String>, Query(query): Query<ScreenQuery>) -> Response {
    let live = match session_for(&state, &me, &id, Access::See).await {
        Ok((live, _)) => live,
        Err(refused) => return refused,
    };
    let lines = query.lines.unwrap_or(12).clamp(1, 60);
    let text = tokio::task::spawn_blocking(move || live.screen(lines)).await.unwrap_or_default();
    Json(json!({ "id": id, "text": text })).into_response()
}

async fn session_signal(
    State(state): State<Arc<AppState>>,
    me: Member,
    UrlPath(id): UrlPath<String>,
    Json(request): Json<SignalRequest>,
) -> Response {
    let signal = match request.signal.as_str() {
        "INT" => Signal::Interrupt,
        "STOP" => Signal::Stop,
        "CONT" => Signal::Continue,
        other => return reject(StatusCode::BAD_REQUEST, format!("unknown signal '{other}': use INT, STOP or CONT")),
    };
    let live = match find(&state, &me, &id).await {
        Ok(live) => live,
        Err(refused) => return refused,
    };
    if signal != Signal::Interrupt && live.remote().is_some_and(|remote| remote.windows) {
        return reject(StatusCode::BAD_REQUEST, "a terminal on Windows takes INT only, not STOP or CONT");
    }
    match live.signal(signal) {
        Ok(()) => {
            audit(&state, &me, &live, |e| e.detail(json!(request.signal)), "signal").await;
            StatusCode::NO_CONTENT.into_response()
        }
        Err(err) => reject(StatusCode::CONFLICT, err),
    }
}

fn empty_board() -> Value {
    serde_json::json!({ "nodes": [], "edges": [] })
}

/// The board's version: a hash of the file as it is on disk, quoted as an
/// HTTP entity tag; `"none"` while there is no file (T-083).
fn board_version(bytes: Option<&[u8]>) -> String {
    use std::hash::{Hash, Hasher};
    let Some(bytes) = bytes else {
        return "\"none\"".into();
    };
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    bytes.hash(&mut hasher);
    format!("\"{:016x}\"", hasher.finish())
}

/// The board file's bytes, none if there is no file yet.
async fn board_bytes(path: &Path) -> std::io::Result<Option<Vec<u8>>> {
    match tokio::fs::read(path).await {
        Ok(bytes) => Ok(Some(bytes)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err),
    }
}

/// The board, with its version in `ETag`: a page sends it back in `If-Match`
/// when it saves, so a save over a newer board is refused (T-083). In server
/// mode, the asker's view of it (`board_view.rs`). A page that already has
/// this version (`If-None-Match`) gets `304` and no body: pages ask every
/// few seconds whether someone else saved (T-157).
async fn read_board(State(state): State<Arc<AppState>>, me: Member, headers: HeaderMap) -> Response {
    if state.team.is_some() {
        return read_board_view(&state, &me, &headers).await;
    }
    let Some(path) = &state.projects.board() else {
        return Json(empty_board()).into_response();
    };
    match board_bytes(path).await {
        Ok(Some(bytes)) => {
            let version = board_version(Some(&bytes));
            if has_version(&headers, &version) {
                return not_modified(version);
            }
            match serde_json::from_slice::<Value>(&bytes) {
                Ok(board) => ([(header::ETAG, version)], Json(board)).into_response(),
                Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, format!("{} is not JSON: {err}", path.display())),
            }
        }
        Ok(None) => {
            let version = board_version(None);
            if has_version(&headers, &version) {
                return not_modified(version);
            }
            ([(header::ETAG, version)], Json(empty_board())).into_response()
        }
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, format!("cannot read {}: {err}", path.display())),
    }
}

/// Whether the page's `If-None-Match` names `version`.
fn has_version(headers: &HeaderMap, version: &str) -> bool {
    headers
        .get(header::IF_NONE_MATCH)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|tags| tags.split(',').any(|tag| tag.trim() == version))
}

fn not_modified(version: String) -> Response {
    (StatusCode::NOT_MODIFIED, [(header::ETAG, version)]).into_response()
}

/// Saves the board. It must look like JSON Canvas: an object whose `nodes`
/// and `edges` are arrays; other fields are kept as they are. With
/// `If-Match`, only over that version of the board: another tab may have
/// saved since (412, nothing written). The new version comes back in `ETag`.
async fn write_board(
    State(state): State<Arc<AppState>>,
    me: Member,
    Query(query): Query<BoardQuery>,
    headers: HeaderMap,
    Json(board): Json<Value>,
) -> Response {
    if state.team.is_some() {
        return write_board_view(&state, &me, &headers, board).await;
    }
    let folder = state.projects.folder();
    // A page of a project left since cannot write over the open project's board.
    if query.project.as_ref().is_some_and(|project| *project != folder) {
        return reject(StatusCode::CONFLICT, format!("the open project is now {}; reload the page", folder.display()));
    }
    let Some(path) = &state.projects.board_of(&folder) else {
        return reject(StatusCode::NOT_FOUND, "the board is not kept: start pitwall serve with --board");
    };
    if !is_canvas(&board) {
        return reject(StatusCode::BAD_REQUEST, NOT_A_CANVAS);
    }
    let text = serde_json::to_string_pretty(&board).expect("a Value serializes");
    let _guard = state.board_lock.lock().await;
    if let Some(wanted) = headers.get(header::IF_MATCH).and_then(|value| value.to_str().ok()) {
        let now = match board_bytes(path).await {
            Ok(bytes) => board_version(bytes.as_deref()),
            Err(err) => return reject(StatusCode::INTERNAL_SERVER_ERROR, format!("cannot read {}: {err}", path.display())),
        };
        if wanted.trim() != now && wanted.trim() != "*" {
            return reject(StatusCode::PRECONDITION_FAILED, "the board was saved elsewhere since this page read it (another tab?)");
        }
    }
    match write_atomic(path, text.as_bytes()).await {
        Ok(()) => (StatusCode::NO_CONTENT, [(header::ETAG, board_version(Some(text.as_bytes())))]).into_response(),
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, format!("cannot write {}: {err}", path.display())),
    }
}

const NOT_A_CANVAS: &str = "a board is a JSON Canvas object with `nodes` and `edges` arrays";

fn is_canvas(board: &Value) -> bool {
    ["nodes", "edges"].iter().all(|key| board.get(key).is_some_and(Value::is_array))
}

/// Server mode: the team's one board file.
fn team_board(state: &AppState) -> Result<&Path, Response> {
    state.config.board.as_deref().ok_or_else(|| reject(StatusCode::NOT_FOUND, "the board is not kept: start pitwall serve with --data"))
}

/// The board as stored; an empty one while there is no file.
async fn stored_board(path: &Path) -> Result<Value, String> {
    match board_bytes(path).await {
        Ok(Some(bytes)) => serde_json::from_slice(&bytes).map_err(|err| format!("{} is not JSON: {err}", path.display())),
        Ok(None) => Ok(empty_board()),
        Err(err) => Err(format!("cannot read {}: {err}", path.display())),
    }
}

async fn store_board(path: &Path, board: &Value) -> Result<(), String> {
    let text = serde_json::to_string_pretty(board).expect("a Value serializes");
    write_atomic(path, text.as_bytes()).await.map_err(|err| format!("cannot write {}: {err}", path.display()))
}

/// Gives `member` their own workspace on the team's board, unless they have one (§5).
pub(crate) async fn give_workspace(state: &AppState, member: &Member) -> Result<(), String> {
    let Some(path) = state.config.board.as_deref() else { return Ok(()) };
    let _guard = state.board_lock.lock().await;
    let mut board = stored_board(path).await?;
    if board_view::ensure_own_tab(&mut board, member) {
        store_board(path, &board).await?;
        state.live.saved(&board);
        tracing::info!(member = %member.name, "workspace made");
    }
    Ok(())
}

/// `GET /api/board` in server mode: what `me` sees; their workspace is made at their first visit.
async fn read_board_view(state: &AppState, me: &Member, headers: &HeaderMap) -> Response {
    let path = match team_board(state) {
        Ok(path) => path,
        Err(refused) => return refused,
    };
    let _guard = state.board_lock.lock().await;
    let mut board = match stored_board(path).await {
        Ok(board) => board,
        Err(err) => return reject(StatusCode::INTERNAL_SERVER_ERROR, err),
    };
    if board_view::ensure_own_tab(&mut board, me) {
        if let Err(err) = store_board(path, &board).await {
            return reject(StatusCode::INTERNAL_SERVER_ERROR, err);
        }
        state.live.saved(&board);
        tracing::info!(member = %me.name, "workspace made");
    }
    let view = board_view::view(&board, me);
    let version = view_version(&view);
    if has_version(headers, &version) {
        return not_modified(version);
    }
    ([(header::ETAG, version)], Json(view)).into_response()
}

/// `PUT /api/board` in server mode: `board` replaces `me`'s view; `If-Match`
/// is the version of that view, so saves by others it does not show never fail it.
async fn write_board_view(state: &AppState, me: &Member, headers: &HeaderMap, board: Value) -> Response {
    if !is_canvas(&board) {
        return reject(StatusCode::BAD_REQUEST, NOT_A_CANVAS);
    }
    let path = match team_board(state) {
        Ok(path) => path,
        Err(refused) => return refused,
    };
    let _guard = state.board_lock.lock().await;
    let mut stored = match stored_board(path).await {
        Ok(board) => board,
        Err(err) => return reject(StatusCode::INTERNAL_SERVER_ERROR, err),
    };
    board_view::ensure_own_tab(&mut stored, me);
    // A terminal card is its session's owner's (D-019), also one from before owners.
    let session_owner = |sid: &str| state.sessions.get(sid).and_then(|live| live.owner().map(str::to_string));
    board_view::stamp_owners(&mut stored, session_owner);
    if let Some(wanted) = headers.get(header::IF_MATCH).and_then(|value| value.to_str().ok()) {
        let now = view_version(&board_view::view(&stored, me));
        if wanted.trim() != now && wanted.trim() != "*" {
            return reject(StatusCode::PRECONDITION_FAILED, "the board was saved elsewhere since this page read it (another tab?)");
        }
    }
    let mut merged = board_view::apply(&stored, board, me);
    board_view::stamp_owners(&mut merged, session_owner);
    // «Mesaj qəbul etmirəm» is the card's owner's to turn on and off (T-187).
    board_view::keep_quiet(&stored, &mut merged, &me.name);
    // Who may type into a terminal, and whether it takes messages, changed: written down (T-189).
    if let Some(log) = &state.audit {
        for change in board_view::access_changes(&stored, &merged) {
            let entry = audit::Entry::new(&me.name, &change.session, &change.owner, change.kind).card(change.card).detail(change.now);
            log.record(entry);
        }
    }
    if let Err(err) = store_board(path, &merged).await {
        return reject(StatusCode::INTERNAL_SERVER_ERROR, err);
    }
    state.live.saved(&merged);
    (StatusCode::NO_CONTENT, [(header::ETAG, view_version(&board_view::view(&merged, me)))]).into_response()
}

/// `GET /ws/board` (server mode): the board live (T-208, `live.rs`). Every
/// save reaches the page at once as its person's view, and cards someone
/// drags move on the other pages while they are dragged.
async fn board_ws(State(state): State<Arc<AppState>>, me: Member, headers: HeaderMap, ws: WebSocketUpgrade) -> Response {
    if let Err(refused) = origin_allowed(&state, &headers) {
        return refused;
    }
    if state.team.is_none() {
        return reject(StatusCode::NOT_FOUND, "the board is live in server mode; a browser's tabs on a local board hear each other themselves");
    }
    let path = match team_board(&state) {
        Ok(path) => path,
        Err(refused) => return refused,
    };
    // Listening first: a save while the board is read is not missed.
    let events = state.live.listen();
    let board = {
        let _guard = state.board_lock.lock().await;
        match stored_board(path).await {
            Ok(board) => board,
            Err(err) => return reject(StatusCode::INTERNAL_SERVER_ERROR, err),
        }
    };
    let live = Arc::clone(&state.live);
    let stop = state.streams.clone();
    ws.on_upgrade(move |socket| live::serve(socket, me, live, events, board, stop))
}

/// The version of a view, leaving out each workspace's camera (`viewport`):
/// every page keeps its own, so one person moving around a shared workspace
/// is not news to the others and does not refuse their next save (T-157).
fn view_version(view: &Value) -> String {
    let mut view = view.clone();
    if let Some(tabs) = view.get_mut("orch").and_then(|o| o.get_mut("tabs")).and_then(Value::as_array_mut) {
        for tab in tabs.iter_mut().filter_map(Value::as_object_mut) {
            tab.remove("viewport");
        }
    }
    board_view::version(&view)
}

#[derive(Debug, Deserialize)]
struct UsageQuery {
    days: Option<u32>,
}

/// Whether the microphone can use Whisper here (T-106), and which model.
async fn speech_status() -> Response {
    match speech::find() {
        Ok(whisper) => Json(json!({ "engine": "whisper.cpp", "model": whisper.model_name() })).into_response(),
        Err(missing) => Json(json!({ "engine": null, "missing": missing })).into_response(),
    }
}

#[derive(Deserialize)]
struct SpeechQuery {
    lang: Option<String>,
}

/// Recorded speech in, its text out: `POST /api/speech?lang=az-AZ` with the
/// audio as the body (what the browser's recorder made, any format ffmpeg reads).
async fn speech_text(Query(query): Query<SpeechQuery>, body: Bytes) -> Response {
    let tag = query.lang.unwrap_or_else(|| "az-AZ".into());
    let Some(language) = speech::language(&tag) else {
        return reject(StatusCode::BAD_REQUEST, format!("'{tag}' is not a language"));
    };
    if body.is_empty() {
        return reject(StatusCode::BAD_REQUEST, "no audio was sent");
    }
    if body.len() > speech::MAX_BYTES {
        return reject(StatusCode::PAYLOAD_TOO_LARGE, format!("the recording may be at most {} MiB", speech::MAX_BYTES >> 20));
    }
    let whisper = match speech::find() {
        Ok(whisper) => whisper,
        Err(missing) => return reject(StatusCode::SERVICE_UNAVAILABLE, missing),
    };
    let started = std::time::Instant::now();
    match speech::transcribe(&whisper, &body, &language).await {
        Ok(text) => {
            tracing::info!(bytes = body.len(), %language, ms = started.elapsed().as_millis() as u64, "speech read");
            Json(json!({ "text": text })).into_response()
        }
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

/// What each CLI has used over the last `days` days (default 14), from its
/// own logs in the home folder (`PITWALL_USAGE_HOME`, else `ORCH_USAGE_HOME`, else `HOME`): numbers
/// only, never what was said.
async fn usage_report(State(state): State<Arc<AppState>>, Query(query): Query<UsageQuery>) -> Response {
    let Some(home) = std::env::var_os("PITWALL_USAGE_HOME")
        .or_else(|| std::env::var_os("ORCH_USAGE_HOME"))
        .or_else(|| std::env::var_os("HOME")).map(PathBuf::from) else {
        return reject(StatusCode::INTERNAL_SERVER_ERROR, "HOME is not set: the CLIs' logs cannot be found");
    };
    let days = query.days.unwrap_or(14);
    let usage = Arc::clone(&state.usage);
    let now_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
    match tokio::task::spawn_blocking(move || usage.report(&home, days, now_ms)).await {
        Ok(report) => Json(report).into_response(),
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    }
}

#[derive(Debug, Deserialize)]
struct BoardQuery {
    /// The project the page's board belongs to.
    project: Option<PathBuf>,
}

async fn projects_list(State(state): State<Arc<AppState>>, me: Member) -> Response {
    if let Some(team) = &state.team {
        let (list, open) = team.projects(&me.name).unwrap_or_default();
        return Json(projects::listing_of(&list, open.as_deref())).into_response();
    }
    Json(state.projects.list()).into_response()
}

#[derive(Debug, Deserialize)]
struct ProjectPath {
    path: PathBuf,
}

fn project_refused(refused: projects::Refused, path: &Path) -> Response {
    use projects::Refused::*;
    match refused {
        NotAbsolute => reject(StatusCode::BAD_REQUEST, format!("{}: give the full path of the folder", path.display())),
        NotAFolder => reject(StatusCode::BAD_REQUEST, format!("{}: no such folder", path.display())),
        Home => reject(StatusCode::BAD_REQUEST, "the home project (where pitwall serve started) is not closed"),
        Unknown => reject(StatusCode::NOT_FOUND, format!("{}: not on the project list", path.display())),
    }
}

async fn project_open(State(state): State<Arc<AppState>>, me: Member, Json(body): Json<ProjectPath>) -> Response {
    if let Some(team) = &state.team {
        // A folder on the member's own computer: their runner, if one is
        // connected, says whether it is there.
        let Some(path) = body.path.to_str().filter(|path| projects::looks_absolute(path)) else {
            return project_refused(projects::Refused::NotAbsolute, &body.path);
        };
        if state.runners.as_ref().is_some_and(|runners| runners.pick(&me.name, None).is_some()) {
            match ask_runner(&state, &me, None, pitwall_proto::Ask::Dirs { path: path.to_string() }).await {
                Ok(Answer::Dirs { .. }) => {}
                Ok(Answer::Error { message }) => return reject(StatusCode::BAD_REQUEST, format!("{path}: {message}")),
                Ok(Answer::Value { .. }) => return reject(StatusCode::BAD_GATEWAY, "the runner answered with something else"),
                Err(refused) => return refused,
            }
        }
        return match team.open_project(&me.name, path) {
            Ok(()) => Json(projects::info_of(path)).into_response(),
            Err(err) => team::team_refused(err),
        };
    }
    let opened = {
        let _guard = state.board_lock.lock().await;
        state.projects.open(&body.path)
    };
    match opened {
        Ok(info) => Json(info).into_response(),
        Err(refused) => project_refused(refused, &body.path),
    }
}

#[derive(Debug, Deserialize)]
struct ProjectClose {
    path: PathBuf,
    /// End the terminals on the project's board too.
    #[serde(default)]
    end: bool,
}

async fn project_close(State(state): State<Arc<AppState>>, me: Member, Query(query): Query<ProjectClose>) -> Response {
    if let Some(team) = &state.team {
        let path = query.path.to_string_lossy();
        return match team.close_project(&me.name, &path) {
            Ok(()) => {
                // With `end`, the member's terminals started in that folder end too.
                let mut ended = 0;
                if query.end {
                    for live in state.sessions.of_owner(&me.name) {
                        if live.remote().is_some_and(|remote| remote.cwd == path) && state.sessions.remove(&live.id) {
                            state.tokens.revoke_session(&live.id);
                            ended += 1;
                        }
                    }
                }
                let open = team.projects(&me.name).and_then(|(_, open)| open);
                Json(json!({ "ended": ended, "current": open.as_deref().map(projects::info_of) })).into_response()
            }
            Err(TeamError::NotFound) => project_refused(projects::Refused::Unknown, &query.path),
            Err(err) => team::team_refused(err),
        };
    }
    let closed = {
        let _guard = state.board_lock.lock().await;
        state.projects.close(&query.path)
    };
    let board = match closed {
        Ok(board) => board,
        Err(refused) => return project_refused(refused, &query.path),
    };
    let mut ended = 0;
    if query.end
        && let Some(board) = board
        && let Ok(bytes) = tokio::fs::read(&board).await
    {
        for id in projects::sessions_on(&bytes) {
            if state.sessions.remove(&id) {
                ended += 1;
            }
        }
    }
    Json(json!({ "ended": ended, "current": state.projects.list().current })).into_response()
}

/// `GET /api/members` (`team.rs`) with who is online and on which runners.
async fn members_list(State(state): State<Arc<AppState>>) -> Response {
    let listed = team::list_members(State(Arc::clone(&state))).await;
    let Some(runners) = &state.runners else { return listed };
    if listed.status() != StatusCode::OK {
        return listed;
    }
    let body = match axum::body::to_bytes(listed.into_body(), usize::MAX).await {
        Ok(body) => body,
        Err(err) => return reject(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    };
    let mut members: Vec<Value> = match serde_json::from_slice(&body) {
        Ok(members) => members,
        Err(err) => return reject(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    };
    for member in &mut members {
        let name = member.get("name").and_then(Value::as_str).unwrap_or_default().to_string();
        let on = runners.of_member(&name);
        member["online"] = json!(!on.is_empty());
        let mut listed = json!(on);
        if let (Some(team), Some(list)) = (&state.team, listed.as_array_mut()) {
            for runner in list {
                let id = runner.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
                runner["helper_for"] = json!(team.helper_for(&id));
            }
        }
        member["runners"] = listed;
    }
    Json(members).into_response()
}

#[derive(Debug, Deserialize)]
struct CloneRequest {
    repo: String,
    #[serde(default)]
    branch: Option<String>,
    /// Where on the member's computer: an absolute folder under their home.
    path: String,
    /// Which of their runners (`host` or `member/host`); else the latest.
    #[serde(default)]
    runner: Option<String>,
}

/// How long a clone may take before the page is told it did not finish.
const CLONE_WAIT: Duration = Duration::from_secs(600);

/// How long the runner may take to read what a terminal changed.
pub(crate) const CHANGES_WAIT: Duration = Duration::from_secs(20);

/// `GET /api/sessions/{id}/changes` (D-020, T-171): what the terminal changed
/// in its folder, read by its runner with git: its branch, how far it is from
/// the branch it came from, files not committed and its own commits. Whoever
/// sees the card may look.
async fn session_changes(State(state): State<Arc<AppState>>, me: Member, UrlPath(id): UrlPath<String>) -> Response {
    let (live, _) = match session_for(&state, &me, &id, Access::See).await {
        Ok(found) => found,
        Err(response) => return response,
    };
    let (Some(runners), Some(remote)) = (&state.runners, live.remote()) else {
        return reject(StatusCode::NOT_FOUND, "changes are shown for terminals that run on a runner (server mode)");
    };
    let Some(conn) = runners.get(&remote.runner) else {
        return reject(StatusCode::CONFLICT, format!("{} qoşulu deyil: terminalın kompüteri qayıdanda bax", remote.runner));
    };
    if !conn.features.iter().any(|f| f == pitwall_proto::FEATURE_CHANGES) {
        return reject(StatusCode::CONFLICT, format!("{} köhnədir və dəyişiklikləri göstərə bilmir: pitwall-runner-i yenilə", conn.id));
    }
    match runners.ask_within(&conn, pitwall_proto::Ask::Changes { sid: id.clone() }, CHANGES_WAIT).await {
        Ok(Answer::Value { mut value }) => {
            // The files other cards of its workspace change too (T-188).
            state.overlaps.note(&id, &value);
            if let Some(path) = state.config.board.as_deref()
                && let Ok(board) = stored_board(path).await
            {
                let sees = |tab: &Value| me.sees_all() || board_view::is_in(tab, &me.name);
                let others = state.overlaps.others(runners, &state.sessions, &board, &id, &value, sees).await;
                value["overlaps"] = overlap::listed(&others);
            }
            Json(value).into_response()
        }
        Ok(Answer::Error { message }) => reject(StatusCode::UNPROCESSABLE_ENTITY, message),
        Ok(Answer::Dirs { .. }) => reject(StatusCode::BAD_GATEWAY, "the runner answered something else"),
        Err(runners::AskError::Away) => reject(StatusCode::CONFLICT, format!("{} qoşulu deyil", conn.id)),
        Err(runners::AskError::Timeout) => reject(StatusCode::GATEWAY_TIMEOUT, "the runner did not answer in 20 s"),
    }
}

/// `POST /api/clone {repo, branch?, path, runner?}` (D-020, T-167): the
/// member's own runner clones a workspace's repo into a folder under their
/// home. `200 {path, cloned}`; `400` with git's or the runner's reason;
/// `409` when no runner is connected or it is too old to clone.
async fn clone_on_runner(State(state): State<Arc<AppState>>, me: Member, Json(body): Json<CloneRequest>) -> Response {
    let Some(runners) = &state.runners else { return reject(StatusCode::NOT_FOUND, "cloning is for server mode: open the folder yourself") };
    if let Err(reason) = pitwall_proto::valid_repo(body.repo.trim()) {
        return reject(StatusCode::BAD_REQUEST, reason);
    }
    let branch = body.branch.as_deref().map(str::trim).filter(|b| !b.is_empty());
    if let Some(Err(reason)) = branch.map(pitwall_proto::valid_branch) {
        return reject(StatusCode::BAD_REQUEST, reason);
    }
    let Some(conn) = runners.pick(&me.name, body.runner.as_deref()) else {
        return reject(StatusCode::CONFLICT, NO_RUNNER);
    };
    if !conn.features.iter().any(|f| f == pitwall_proto::FEATURE_CLONE) {
        return reject(StatusCode::CONFLICT, format!("{} köhnədir və klonlaya bilmir: pitwall-runner-i yenilə", conn.id));
    }
    let ask = pitwall_proto::Ask::Clone { repo: body.repo.trim().to_string(), branch: branch.map(str::to_string), path: body.path };
    match runners.ask_within(&conn, ask, CLONE_WAIT).await {
        Ok(Answer::Value { value }) => {
            tracing::info!(runner = %conn.id, member = %me.name, "cloned a workspace's repo");
            Json(value).into_response()
        }
        Ok(Answer::Error { message }) => reject(StatusCode::BAD_REQUEST, message),
        Ok(Answer::Dirs { .. }) => reject(StatusCode::BAD_GATEWAY, "the runner answered something else"),
        Err(runners::AskError::Away) => reject(StatusCode::CONFLICT, NO_RUNNER),
        Err(runners::AskError::Timeout) => reject(StatusCode::GATEWAY_TIMEOUT, "the clone did not finish in 10 minutes"),
    }
}

#[derive(Debug, Deserialize)]
struct HelperFor {
    /// Who else may open terminals on it: names, or `*` for the whole team; empty closes it.
    #[serde(rename = "for")]
    who: Vec<String>,
}

/// `PUT /api/runners/{owner}/{host}/helper {for}` (D-020): the runner's owner
/// (or root) opens their computer to others as a helper, or closes it.
async fn runner_helper(State(state): State<Arc<AppState>>, me: Member, UrlPath((owner, host)): UrlPath<(String, String)>, Json(body): Json<HelperFor>) -> Response {
    let Some(team) = &state.team else { return reject(StatusCode::NOT_FOUND, "this server runs in local mode: it has no runners") };
    if owner != me.name && !me.is_root() {
        return reject(StatusCode::FORBIDDEN, "only the runner's owner (or root) opens it to others");
    }
    if !team::is_valid_name(&owner) || host.is_empty() || host.contains('/') {
        return reject(StatusCode::BAD_REQUEST, "no such runner");
    }
    match team.set_helper(&format!("{owner}/{host}"), &body.who) {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(err) => reject(StatusCode::BAD_REQUEST, err.to_string()),
    }
}

/// `DELETE /api/members/{name}` (`team.rs`); then their runners are cut
/// off, their terminals stopped and their terminals' tokens ended.
async fn member_remove(State(state): State<Arc<AppState>>, me: Member, UrlPath(name): UrlPath<String>) -> Response {
    let removed = team::remove_member(State(Arc::clone(&state)), me, UrlPath(name.clone())).await;
    if removed.status() == StatusCode::NO_CONTENT
        && let Some(runners) = &state.runners
    {
        // Stops first: they go out before the connection is cut.
        for live in state.sessions.of_owner(&name) {
            state.sessions.remove(&live.id);
        }
        runners.detach_member(&name);
        state.tokens.revoke_member(&name);
        tracing::info!(member = %name, "runners detached, terminals stopped");
    }
    removed
}

/// `GET /ws/runner` (server mode): a member's `pitwall-runner`, with their
/// token and without `Origin` (a browser page cannot be a runner).
async fn runner_ws(State(state): State<Arc<AppState>>, me: Member, headers: HeaderMap, ws: WebSocketUpgrade) -> Response {
    let Some(runners) = state.runners.clone() else {
        return reject(StatusCode::FORBIDDEN, "runners connect to a server in server mode (pitwall serve --public-url …)");
    };
    if headers.contains_key(header::ORIGIN) {
        return reject(StatusCode::FORBIDDEN, "a runner connects without Origin; a browser page cannot be one");
    }
    let streams = state.streams.clone();
    let version = runners::runner_version(headers.get(header::USER_AGENT).and_then(|v| v.to_str().ok()));
    ws.on_upgrade(move |socket| runners.serve(socket, me, streams, version))
}

/// Keeps an image for the board in `files/` next to it: 201 with
/// `{file: "files/<name>"}`, the path the board's `file` node gives.
async fn upload_file(State(state): State<Arc<AppState>>, body: Bytes) -> Response {
    let Some(board) = &state.config.board else {
        return reject(StatusCode::NOT_FOUND, "images are kept beside the board: start pitwall serve with --board");
    };
    if body.len() > files::MAX_BYTES {
        return reject(StatusCode::PAYLOAD_TOO_LARGE, format!("an image may be at most {} MiB", files::MAX_BYTES >> 20));
    }
    let Some((ext, _)) = files::kind_of(&body) else {
        return reject(StatusCode::UNSUPPORTED_MEDIA_TYPE, "only PNG, JPEG, GIF and WebP images are taken");
    };
    let name = files::name_for(&body, ext);
    let path = board.parent().unwrap_or(Path::new("")).join(files::DIR).join(&name);
    if !tokio::fs::try_exists(&path).await.unwrap_or(false)
        && let Err(err) = write_atomic(&path, &body).await
    {
        return reject(StatusCode::INTERNAL_SERVER_ERROR, format!("cannot write {}: {err}", path.display()));
    }
    tracing::info!(%name, bytes = body.len(), "image kept");
    (StatusCode::CREATED, Json(json!({ "file": format!("{}/{name}", files::DIR) }))).into_response()
}

/// Serves a kept image. Only names `upload_file` could have made are read.
async fn read_file(State(state): State<Arc<AppState>>, UrlPath(name): UrlPath<String>) -> Response {
    let (Some(board), Some(mime)) = (&state.config.board, files::mime_of(&name)) else {
        return reject(StatusCode::NOT_FOUND, "no such image");
    };
    let path = board.parent().unwrap_or(Path::new("")).join(files::DIR).join(&name);
    match tokio::fs::read(&path).await {
        Ok(bytes) => (
            [
                (header::CONTENT_TYPE, mime),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
                (header::CACHE_CONTROL, "public, max-age=31536000, immutable"),
            ],
            bytes,
        )
            .into_response(),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => reject(StatusCode::NOT_FOUND, "no such image"),
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, format!("cannot read {}: {err}", path.display())),
    }
}

/// Writes next to `path`, then renames, so a crash never leaves half a board.
async fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent().filter(|dir| !dir.as_os_str().is_empty()) {
        tokio::fs::create_dir_all(dir).await?;
    }
    let name = path.file_name().map(|n| n.to_string_lossy()).unwrap_or_default();
    let tmp = path.with_file_name(format!(".{name}.pitwall-tmp"));
    tokio::fs::write(&tmp, bytes).await?;
    if let Err(err) = tokio::fs::rename(&tmp, path).await {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(err);
    }
    Ok(())
}

// ── tasks ──────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
struct TaskList {
    tasks: Vec<Meta>,
    problems: Vec<String>,
    /// True when this server has no task folder: the list is empty because
    /// tasks are off, not because there are none. Not an error, so the board
    /// can ask without filling the browser console with 404s.
    off: bool,
}

#[derive(Debug, Serialize)]
struct TaskText {
    #[serde(flatten)]
    meta: Meta,
    text: String,
}

/// Not logged: the board polls, and a server without tasks is normal.
fn no_tasks() -> Response {
    (StatusCode::NOT_FOUND, "this server has no task folder").into_response()
}

async fn list_tasks(State(state): State<Arc<AppState>>) -> Response {
    let Some(vault) = state.tasks.clone() else {
        return Json(TaskList { tasks: Vec::new(), problems: Vec::new(), off: true }).into_response();
    };
    match tokio::task::spawn_blocking(move || vault.list()).await {
        Ok(listing) => Json(TaskList {
            tasks: listing.tasks,
            problems: listing.problems.iter().map(ToString::to_string).collect(),
            off: false,
        })
        .into_response(),
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, format!("cannot list tasks: {err}")),
    }
}

async fn read_task(State(state): State<Arc<AppState>>, UrlPath(id): UrlPath<String>) -> Response {
    let Some(vault) = state.tasks.clone() else {
        return no_tasks();
    };
    match tokio::task::spawn_blocking(move || vault.get(&id)).await {
        Ok(Ok(task)) => Json(TaskText {
            text: task.text(),
            meta: task.meta,
        })
        .into_response(),
        Ok(Err(err @ (pitwall_core::Error::NotFound(_) | pitwall_core::Error::InvalidInput(_)))) => {
            (StatusCode::NOT_FOUND, err.to_string()).into_response()
        }
        Ok(Err(err)) => reject(StatusCode::UNPROCESSABLE_ENTITY, err.to_string()),
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, format!("cannot read the task: {err}")),
    }
}

#[derive(Debug, Deserialize)]
#[serde(tag = "verdict", rename_all = "lowercase")]
enum ReviewBody {
    Approve { note: Option<String> },
    Reject { reason: String },
}

/// The person at the board approves or rejects a task in review. It changes
/// the vault, so unlike reading it needs the board's own `Origin`: a request
/// without one (curl, an agent's script) is refused. A header can be forged,
/// so this keeps out other sites, not a determined local program.
async fn review_task(
    State(state): State<Arc<AppState>>,
    me: Member,
    headers: HeaderMap,
    UrlPath(id): UrlPath<String>,
    body: Result<Json<ReviewBody>, axum::extract::rejection::JsonRejection>,
) -> Response {
    if !headers.contains_key(header::ORIGIN) {
        return reject(StatusCode::FORBIDDEN, "a review comes from the board's own page");
    }
    // The last word on the team's work is root's and the admins' (D-021).
    if !me.sees_all() {
        return reject(StatusCode::FORBIDDEN, "only root and admins approve or reject tasks");
    }
    let Some(vault) = state.tasks.clone() else {
        return no_tasks();
    };
    let verdict = match body {
        Ok(Json(ReviewBody::Approve { note })) => Verdict::Approve {
            note: note.filter(|n| !n.trim().is_empty()),
        },
        Ok(Json(ReviewBody::Reject { reason })) => Verdict::Reject { reason },
        Err(err) => return reject(StatusCode::UNPROCESSABLE_ENTITY, err.body_text()),
    };
    match tokio::task::spawn_blocking(move || vault.review(&Actor::Human, &id, verdict)).await {
        Ok(Ok(task)) => Json(TaskText {
            text: task.text(),
            meta: task.meta,
        })
        .into_response(),
        Ok(Err(err)) => {
            let status = match &err {
                pitwall_core::Error::NotFound(_) => StatusCode::NOT_FOUND,
                pitwall_core::Error::WrongStatus { .. } => StatusCode::CONFLICT,
                pitwall_core::Error::InvalidInput(_) => StatusCode::UNPROCESSABLE_ENTITY,
                pitwall_core::Error::Forbidden(_) => StatusCode::FORBIDDEN,
                _ => StatusCode::INTERNAL_SERVER_ERROR,
            };
            reject(status, err.to_string())
        }
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, format!("cannot review the task: {err}")),
    }
}

#[derive(Debug, Deserialize)]
struct CancelBody {
    reason: String,
}

/// The person at the board cancels a task (D-021): any task not done yet,
/// with a reason. Like a review it needs the board's own `Origin`; in server
/// mode only root and admins may, as they run the team's tasks.
async fn cancel_task(
    State(state): State<Arc<AppState>>,
    me: Member,
    headers: HeaderMap,
    UrlPath(id): UrlPath<String>,
    body: Result<Json<CancelBody>, axum::extract::rejection::JsonRejection>,
) -> Response {
    if !headers.contains_key(header::ORIGIN) {
        return reject(StatusCode::FORBIDDEN, "cancelling comes from the board's own page");
    }
    if !me.sees_all() {
        return reject(StatusCode::FORBIDDEN, "only root and admins cancel tasks");
    }
    let Some(vault) = state.tasks.clone() else {
        return no_tasks();
    };
    let reason = match body {
        Ok(Json(CancelBody { reason })) => reason,
        Err(err) => return reject(StatusCode::UNPROCESSABLE_ENTITY, err.body_text()),
    };
    match tokio::task::spawn_blocking(move || vault.cancel(&Actor::Human, &id, &reason)).await {
        Ok(Ok(task)) => Json(TaskText {
            text: task.text(),
            meta: task.meta,
        })
        .into_response(),
        Ok(Err(err)) => {
            let status = match &err {
                pitwall_core::Error::NotFound(_) => StatusCode::NOT_FOUND,
                pitwall_core::Error::WrongStatus { .. } => StatusCode::CONFLICT,
                pitwall_core::Error::InvalidInput(_) => StatusCode::UNPROCESSABLE_ENTITY,
                pitwall_core::Error::Forbidden(_) => StatusCode::FORBIDDEN,
                _ => StatusCode::INTERNAL_SERVER_ERROR,
            };
            reject(status, err.to_string())
        }
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, format!("cannot cancel the task: {err}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A shared tab: Bəşir's and Ömər's agents wired to one orchestrator,
    /// Ömər's second agent in a group wired to it, a loose card, and a card
    /// on Bəşir's own tab.
    fn wired_board() -> Value {
        let card = |id: &str, sid: &str, tab: &str, more: Value| {
            let mut orch = json!({ "kind": "terminal", "tab": tab, "session": sid });
            for (k, v) in more.as_object().unwrap() {
                orch[k] = v.clone();
            }
            json!({ "id": id, "type": "text", "orch": orch })
        };
        let wire = |id: &str, from: &str, to: &str| json!({ "id": id, "fromNode": from, "toNode": to, "orch": { "kind": "wire" } });
        json!({
            "nodes": [
                { "id": "hub", "type": "text", "orch": { "kind": "orchestrator", "tab": "ws-team" } },
                card("b1", "s-b1", "ws-team", json!({})),
                card("o1", "s-o1", "ws-team", json!({})),
                { "id": "g", "type": "group", "orch": { "kind": "group", "tab": "ws-team" } },
                card("o2", "s-o2", "ws-team", json!({ "group": "g" })),
                card("loose", "s-loose", "ws-team", json!({})),
                card("w", "s-w", "ws-team", json!({ "lead": "b1" })),
                card("own", "s-own", "ws-besir", json!({})),
            ],
            "edges": [
                wire("e1", "hub", "b1"),
                wire("e2", "hub", "o1"),
                wire("e3", "hub", "g"),
                { "id": "e4", "fromNode": "loose", "toNode": "b1", "orch": { "kind": "arrow" } },
            ],
            "orch": { "tabs": [
                { "id": "ws-team", "members": ["besir", "omer"] },
                { "id": "ws-besir", "members": ["besir"] },
            ] },
        })
    }

    #[test]
    fn only_the_owners_cards_say_who_may_use_a_terminal() {
        let board = json!({ "nodes": [
            { "id": "a", "orch": { "kind": "terminal", "session": "s1", "owner": "besir", "grants": ["omer", "ali"] } },
            { "id": "b", "orch": { "kind": "terminal", "session": "s1", "owner": "omer", "grants": ["omer", "kamil"] } },
            { "id": "c", "orch": { "kind": "terminal", "session": "s2", "owner": "besir", "grants": ["kamil"] } },
            { "id": "d", "orch": { "kind": "note", "owner": "besir" } },
        ] });
        assert_eq!(grants_of(&board, "s1", "besir"), ["omer", "ali"], "a card someone else made for Bəşir's terminal grants nothing");
        assert_eq!(grants_of(&board, "s2", "besir"), ["kamil"]);
        assert!(grants_of(&board, "s3", "besir").is_empty());
        assert!(Access::See < Access::Use && Access::Use < Access::Write, "using is less than owning: a user cannot close it");
    }

    #[test]
    fn a_message_goes_only_along_wires_on_a_shared_workspace() {
        let board = wired_board();
        assert!(wired_mates(&board, "s-b1", "s-o1", "besir", "omer"), "one orchestrator");
        assert!(wired_mates(&board, "s-b1", "s-o2", "besir", "omer"), "through the group it is in");
        assert!(wired_mates(&board, "s-w", "s-b1", "omer", "besir"), "a worker and its lead");
        assert!(!wired_mates(&board, "s-loose", "s-b1", "omer", "besir"), "an arrow is not a wire");
        assert!(!wired_mates(&board, "s-own", "s-o1", "besir", "omer"), "another workspace");
        assert!(!wired_mates(&board, "s-b1", "s-o1", "besir", "kamil"), "the target's owner is not on the workspace");
        assert!(!wired_mates(&board, "s-b1", "s-missing", "besir", "omer"), "no card");

        let mut alone = board.clone();
        alone["orch"]["tabs"][0]["members"] = json!(["besir"]);
        assert!(!wired_mates(&alone, "s-b1", "s-o1", "besir", "omer"), "not shared any more");
    }

    fn terminal(id: &str, agent: &str, started_ms: u64) -> sessions::Info {
        sessions::Info {
            adopted: false,
            id: id.into(),
            agent: agent.into(),
            pid: None,
            status: sessions::Status::Idle,
            exit_code: None,
            yolo: false,
            resumed: false,
            github: false,
            started_ms,
            quiet_ms: 0,
            tools: sessions::Tools::Off,
            owner: None,
            runner: None,
            host: None,
            online: None,
        }
    }

    #[test]
    fn a_terminal_has_the_board_tools_once_its_cli_is_heard_from() {
        use sessions::Tools::{No, Off, Waiting, Yes};
        let seen = pitwall_mcp::Seen::default();
        let codex = terminal("c0", "codex", 1_000);
        assert_eq!(tools_of(&codex, None, 20_000, 2_000), Off, "no `/mcp` on this server");
        assert_eq!(tools_of(&codex, Some(&seen), 20_000, 2_000), Waiting, "a CLI asks for its tools as it starts");
        assert_eq!(tools_of(&codex, Some(&seen), 20_000, 30_000), No);
        // codex does not name its terminal: its token counts, but only after the terminal started.
        seen.record_at("codex", None, 500);
        assert_eq!(tools_of(&codex, Some(&seen), 20_000, 30_000), No, "heard from before this terminal started");
        seen.record_at("codex", None, 1_200);
        assert_eq!(tools_of(&codex, Some(&seen), 20_000, 30_000), Yes);
        // claude names its terminal: another claude terminal's requests do not count for this one.
        let claude = terminal("a1", "claude", 1_000);
        seen.record_at("claude", Some("b2"), 1_500);
        assert_eq!(tools_of(&claude, Some(&seen), 20_000, 30_000), No);
        seen.record_at("claude", Some("a1"), 1_600);
        assert_eq!(tools_of(&claude, Some(&seen), 20_000, 30_000), Yes);
    }

    fn args(agent: &str, yolo: bool) -> Vec<String> {
        args_with(agent, yolo, false)
    }

    fn args_with(agent: &str, yolo: bool, resume: bool) -> Vec<String> {
        match session_program(&agents::builtin(), agent, yolo, resume).unwrap() {
            Program::Exec { args, .. } => args.iter().map(|a| a.to_string_lossy().into_owned()).collect(),
            Program::Shell => vec!["<shell>".into()],
        }
    }

    #[test]
    fn yolo_adds_each_agents_own_flag() {
        assert_eq!(args("claude", true), ["--dangerously-skip-permissions"]);
        assert_eq!(args("agy", true), ["--dangerously-skip-permissions"]);
        assert_eq!(args("codex", true), ["--dangerously-bypass-approvals-and-sandbox"]);
    }

    #[test]
    fn without_yolo_agents_start_plain() {
        for agent in ["claude", "agy", "codex"] {
            assert!(args(agent, false).is_empty(), "{agent}");
        }
        assert_eq!(args("shell", false), ["<shell>"]);
    }

    #[test]
    fn a_shell_or_unknown_agent_has_no_yolo() {
        assert_eq!(session_program(&agents::builtin(), "shell", true, false).err().unwrap(), "'shell' has no yolo mode");
        assert!(session_program(&agents::builtin(), "bash", true, false).is_err());
    }

    #[test]
    fn resume_continues_each_agents_last_conversation() {
        assert_eq!(args_with("claude", false, true), ["--continue"]);
        assert_eq!(args_with("agy", false, true), ["--continue"]);
        assert_eq!(args_with("codex", false, true), ["resume", "--last"]);
        // Flags first: codex takes its own after the subcommand only.
        assert_eq!(args_with("codex", true, true), ["--dangerously-bypass-approvals-and-sandbox", "resume", "--last"]);
        assert_eq!(args_with("claude", true, true), ["--dangerously-skip-permissions", "--continue"]);
        assert_eq!(session_program(&agents::builtin(), "shell", false, true).err().unwrap(), "'shell' has no conversation to continue");
    }

    #[test]
    fn the_catalog_starts_more_agents_with_their_documented_flags() {
        assert_eq!(args_with("gemini", true, true), ["--yolo", "--resume", "latest"]);
        assert_eq!(args_with("qwen", true, true), ["--yolo", "--continue"]);
        assert_eq!(args_with("cursor", true, false), ["--force"]);
        assert_eq!(args_with("goose", false, true), ["session", "--resume"]);
        assert_eq!(args_with("aider", true, false), ["--yes-always"]);
        assert_eq!(session_program(&agents::builtin(), "opencode", true, false).err().unwrap(), "'opencode' has no yolo mode");
        match session_program(&agents::builtin(), "cursor", false, false).unwrap() {
            Program::Exec { program, .. } => assert_eq!(program, "cursor-agent"),
            Program::Shell => panic!("cursor is not a shell"),
        }
        assert!(session_program(&agents::builtin(), "rm", false, false).is_err(), "not in the catalog");
    }
}
