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
//! There is no login for people: local mode listens on 127.0.0.1 only, and
//! every endpoint refuses cross-site origins, so a web page open in the
//! browser cannot start a shell or use the task tools.
//!
//! WebSocket protocol:
//! - binary frames carry terminal bytes, both ways;
//! - text frames carry JSON control messages:
//!   client → server `{"type":"resize","cols":N,"rows":N}`,
//!   server → client `{"type":"exit","code":N|null}` just before closing.
//!
//! Session API (JSON):
//! - `GET /api/fs/list?path=` and `GET /api/fs/read?path=`: a read-only view of the project
//!   folder (`tree.rs`); paths stay inside it and secret-looking files are never read;
//! - `GET /api/agents` → `[{id, label, command, found, yolo, resume, custom}]`: the agent catalog
//!   (`agents.rs`), the shell first; it is also the list of what may be started;
//! - `POST /api/sessions {agent, cols?, rows?, cwd?, yolo?, resume?}` → 201 with the session
//!   (`yolo`: the agent's flag for running without asking; `resume`: continue its last conversation);
//! - `GET /api/sessions` → `[{id, agent, pid, status, exit_code, started_ms, quiet_ms}]`,
//!   where status is `running` (printed in the last 2.5 s), `idle` or `exited`;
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

mod agents;
mod desk;
mod files;
mod loops;
mod projects;
mod sessions;
mod speech;
mod usage;
mod tree;
pub mod web;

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
use axum::routing::{delete, get, post};
use pitwall_core::{Actor, Meta, Vault, Verdict};
use pitwall_mcp::McpConfig;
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

struct AppState {
    config: Config,
    allowed_origins: Vec<String>,
    sessions: Arc<Sessions>,
    /// Board tools waiting for the page.
    desk: Arc<desk::Desk>,
    /// Variables of the server that terminals must not inherit.
    env_remove: Vec<OsString>,
    /// Ends sockets that watch sessions when the server shuts down.
    streams: CancellationToken,
    board_lock: tokio::sync::Mutex<()>,
    /// Commands the server types into consoles again and again (T-054).
    loops: Arc<loops::Loops>,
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
    } else if now_ms.saturating_sub(info.started_ms) < grace_ms {
        sessions::Tools::Waiting
    } else {
        sessions::Tools::No
    }
}

/// Variables that Claude Code sets in its own children. When `pitwall serve` is
/// started from inside Claude Code they would reach every terminal: a
/// `claude` started there would take itself for a nested session, and the
/// session's messaging token would leak to every program on the board.
fn inherited_noise() -> Vec<OsString> {
    std::env::vars_os()
        .map(|(name, _)| name)
        .filter(|name| {
            name.to_str().is_some_and(|n| {
                n == "CLAUDECODE" || n == "CLAUDE_PID" || n == "CLAUDE_EFFORT" || n.starts_with("CLAUDE_CODE_")
            })
        })
        .collect()
}

/// Serves on `listener` until `shutdown` resolves.
pub async fn serve(
    listener: TcpListener,
    config: Config,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> std::io::Result<()> {
    let port = listener.local_addr()?.port();
    // MCP streams stay open; they must end for the graceful shutdown to finish.
    let streams = CancellationToken::new();
    let app = router_with(config, port, streams.clone());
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
    router_with(config, port, CancellationToken::new())
}

fn router_with(mut config: Config, port: u16, streams: CancellationToken) -> Router {
    let allowed_origins: Vec<String> = [port, VITE_DEV_PORT]
        .into_iter()
        .flat_map(|p| [format!("http://127.0.0.1:{p}"), format!("http://localhost:{p}")])
        .collect();
    let web_dir = config.web_dir.clone();
    let mut mcp = config.mcp.take();
    let tasks = mcp.as_ref().map(|mcp| Arc::clone(&mcp.vault));
    let sessions = Arc::new(Sessions::default());
    let desk = Arc::new(desk::Desk::default());
    if let Some(mcp) = mcp.as_mut() {
        mcp.board = Some(Arc::new(desk::DeskBoard {
            desk: Arc::clone(&desk),
            sessions: Arc::clone(&sessions),
        }));
    }
    let projects = projects::Projects::load(&config.default_cwd, config.board.clone());
    let mcp_seen = mcp.as_ref().map(|_| pitwall_mcp::Seen::default());
    let mcp_grace_ms = std::env::var("PITWALL_MCP_GRACE_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(MCP_GRACE_MS);
    let state = Arc::new(AppState {
        config,
        allowed_origins: allowed_origins.clone(),
        sessions,
        desk,
        env_remove: inherited_noise(),
        streams: streams.clone(),
        board_lock: tokio::sync::Mutex::new(()),
        loops: Arc::default(),
        projects,
        usage: Arc::default(),
        tasks,
        mcp_seen: mcp_seen.clone(),
        mcp_grace_ms,
    });
    let api = Router::new()
        .route("/api/agents", get(list_agents))
        .route("/api/fs/list", get(fs_list))
        .route("/api/fs/read", get(fs_read))
        .route("/api/sessions", get(list_sessions).post(start_session))
        .route("/api/sessions/{id}", delete(close_session))
        .route("/api/sessions/{id}/input", post(session_input))
        .route("/api/sessions/{id}/signal", post(session_signal))
        .route("/api/sessions/{id}/screen", get(session_screen))
        .route("/api/board", get(read_board).put(write_board))
        .route("/api/files", post(upload_file).layer(DefaultBodyLimit::max(files::MAX_BYTES + 1)))
        .route("/api/files/{name}", get(read_file))
        .route("/api/tasks", get(list_tasks))
        .route("/api/tasks/{id}", get(read_task))
        .route("/api/tasks/{id}/review", post(review_task))
        .route("/api/usage", get(usage_report))
        .route("/api/speech", get(speech_status).post(speech_text).layer(DefaultBodyLimit::max(speech::MAX_BYTES + 1)))
        .route("/api/projects", get(projects_list).delete(project_close))
        .route("/api/projects/open", post(project_open))
        .route("/api/loops", get(loops_list).post(loop_start))
        .route("/api/loops/{id}", delete(loop_stop))
        .route("/api/docs", get(docs_list))
        .route("/api/docs/note", get(docs_read).put(docs_write))
        .route("/api/desk", get(desk_poll))
        .route("/api/desk/{id}", post(desk_answer))
        .layer(middleware::from_fn_with_state(Arc::clone(&state), same_origin_only));
    let mut app = Router::new().route("/ws/term", get(term_ws)).merge(api).with_state(state);
    if let (Some(mcp), Some(seen)) = (mcp, mcp_seen) {
        app = app.merge(pitwall_mcp::router_seen(mcp, allowed_origins, streams, seen));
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

#[derive(Deserialize)]
struct FsQuery {
    #[serde(default)]
    path: String,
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

/// A folder of the open project, for «Fayllar».
async fn fs_list(State(state): State<Arc<AppState>>, Query(query): Query<FsQuery>) -> Response {
    let root = state.projects.folder();
    let rel = query.path.clone();
    let found = tokio::task::spawn_blocking(move || tree::resolve(&root, &rel).and_then(|dir| tree::list(&dir))).await;
    match found {
        Ok(Ok(listing)) => Json(json!({ "path": query.path, "entries": listing.entries, "truncated": listing.truncated })).into_response(),
        Ok(Err(refused)) => fs_refused(refused, &query.path),
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    }
}

async fn loops_list(State(state): State<Arc<AppState>>) -> Response {
    Json(json!({ "loops": state.loops.list() })).into_response()
}

async fn loop_start(State(state): State<Arc<AppState>>, Json(spec): Json<loops::Spec>) -> Response {
    match state.loops.start(&state.sessions, spec, &state.streams) {
        Ok(info) => (StatusCode::CREATED, Json(info)).into_response(),
        Err(loops::Refused::Invalid(why)) => reject(StatusCode::BAD_REQUEST, why),
        Err(loops::Refused::NoConsole) => reject(StatusCode::NOT_FOUND, "no running console with that session"),
        Err(loops::Refused::TooMany) => reject(StatusCode::TOO_MANY_REQUESTS, format!("at most {} loops at once", loops::MAX_LOOPS)),
    }
}

async fn loop_stop(State(state): State<Arc<AppState>>, UrlPath(id): UrlPath<String>) -> Response {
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

async fn docs_list(State(state): State<Arc<AppState>>) -> Response {
    let Some((root, readonly)) = vault_of(&state) else {
        return Json(json!({ "notes": [], "off": true })).into_response();
    };
    match tokio::task::spawn_blocking(move || tree::notes::list(&root, &readonly)).await {
        Ok(Ok((notes, truncated))) => Json(json!({ "notes": notes, "truncated": truncated })).into_response(),
        Ok(Err(err)) => reject(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    }
}

async fn docs_read(State(state): State<Arc<AppState>>, Query(query): Query<FsQuery>) -> Response {
    let Some((root, readonly)) = vault_of(&state) else {
        return reject(StatusCode::NOT_FOUND, "this server has no vault");
    };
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

async fn docs_write(State(state): State<Arc<AppState>>, Json(body): Json<NoteWrite>) -> Response {
    let Some((root, readonly)) = vault_of(&state) else {
        return reject(StatusCode::NOT_FOUND, "this server has no vault");
    };
    let path = body.path.clone();
    match tokio::task::spawn_blocking(move || tree::notes::write(&root, &body.path, &body.text, &body.version, &readonly)).await {
        Ok(Ok(version)) => Json(json!({ "path": path, "version": version })).into_response(),
        Ok(Err(refusal)) => notes_refused(refusal, &path),
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    }
}

/// The start of a project file as text; secrets are never read.
async fn fs_read(State(state): State<Arc<AppState>>, Query(query): Query<FsQuery>) -> Response {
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
/// server's `PATH`, and whether it has yolo and «continue».
async fn list_agents(State(state): State<Arc<AppState>>) -> Response {
    let catalog = agents::catalog(state.config.board.as_deref()).await;
    Json(agents::listed(&catalog, std::env::var_os("PATH").as_deref())).into_response()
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
    headers: HeaderMap,
    Query(query): Query<TermQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(refused) = origin_allowed(&state, &headers) {
        return refused;
    }

    if let Some(id) = query.session {
        let Some(live) = state.sessions.get(&id) else {
            return reject(StatusCode::NOT_FOUND, format!("no session {id}"));
        };
        let streams = state.streams.clone();
        return ws.on_upgrade(move |socket| watch(socket, live, streams));
    }

    let catalog = agents::catalog(state.config.board.as_deref()).await;
    let Ok(program) = session_program(&catalog, &query.cmd, false, false) else {
        return reject(StatusCode::BAD_REQUEST, format!("unknown cmd '{}'", query.cmd));
    };
    let cwd = match working_dir(&state, query.cwd) {
        Ok(cwd) => cwd,
        Err(refused) => return refused,
    };
    let spec = Spec {
        program,
        cwd,
        size: size_or_default(query.cols, query.rows),
        env_remove: state.env_remove.clone(),
        env: Vec::new(),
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

/// Shows a session in one socket: its recent output first, then everything
/// new, until the process ends, the socket closes or the server stops. The
/// process keeps running when the socket goes.
async fn watch(mut socket: WebSocket, live: Arc<Live>, streams: CancellationToken) {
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
                Ok(Event::Data(bytes)) => {
                    if socket.send(Message::Binary(bytes)).await.is_err() {
                        break;
                    }
                }
                Ok(Event::Exit(code)) => {
                    let _ = socket.send(exit_message(code)).await;
                    let _ = socket.send(Message::Close(None)).await;
                    break;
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
                Some(Ok(Message::Binary(bytes))) => {
                    if live.write(bytes).is_err() {
                        break;
                    }
                }
                Some(Ok(Message::Text(text))) => match serde_json::from_str(&text) {
                    Ok(ClientMessage::Resize { cols, rows }) => live.resize(Size { cols, rows }),
                    Err(err) => tracing::debug!(%err, "ignoring control message"),
                },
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
}

async fn start_session(State(state): State<Arc<AppState>>, Json(new): Json<NewSession>) -> Response {
    let catalog = agents::catalog(state.config.board.as_deref()).await;
    let program = match session_program(&catalog, &new.agent, new.yolo, new.resume) {
        Ok(program) => program,
        Err(reason) => return reject(StatusCode::BAD_REQUEST, reason),
    };
    let cwd = match working_dir(&state, new.cwd) {
        Ok(cwd) => cwd,
        Err(refused) => return refused,
    };
    let spec = Spec {
        program,
        cwd,
        size: size_or_default(new.cols, new.rows),
        env_remove: state.env_remove.clone(),
        // `start` adds PITWALL_SESSION (and ORCH_SESSION).
        env: Vec::new(),
    };
    match state.sessions.start(&new.agent, Flags { yolo: new.yolo, resumed: new.resume }, &spec) {
        Ok(live) => (StatusCode::CREATED, Json(live.info())).into_response(),
        Err(err) => reject(StatusCode::SERVICE_UNAVAILABLE, err),
    }
}

async fn list_sessions(State(state): State<Arc<AppState>>) -> Json<Vec<sessions::Info>> {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
    let mut list = state.sessions.list();
    for info in &mut list {
        info.tools = tools_of(info, state.mcp_seen.as_ref(), state.mcp_grace_ms, now);
    }
    Json(list)
}

async fn close_session(State(state): State<Arc<AppState>>, UrlPath(id): UrlPath<String>) -> Response {
    if state.sessions.remove(&id) {
        StatusCode::NO_CONTENT.into_response()
    } else {
        reject(StatusCode::NOT_FOUND, format!("no session {id}"))
    }
}

fn find(state: &AppState, id: &str) -> Result<Arc<Live>, Response> {
    let live = state
        .sessions
        .get(id)
        .ok_or_else(|| reject(StatusCode::NOT_FOUND, format!("no session {id}")))?;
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
}

async fn session_input(
    State(state): State<Arc<AppState>>,
    UrlPath(id): UrlPath<String>,
    Json(input): Json<Input>,
) -> Response {
    let live = match find(&state, &id) {
        Ok(live) => live,
        Err(refused) => return refused,
    };
    let mut bytes = input.text.into_bytes();
    if input.enter {
        bytes.push(b'\r');
    }
    match live.write(bytes) {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(err) => reject(StatusCode::CONFLICT, err),
    }
}

/// The page takes the board tools agents called (`desk.rs`).
async fn desk_poll(State(state): State<Arc<AppState>>) -> Response {
    let asks = tokio::select! {
        asks = state.desk.poll(desk::POLL_WAIT) => asks,
        () = state.streams.cancelled() => Vec::new(),
    };
    Json(json!({ "asks": asks })).into_response()
}

#[derive(Debug, Deserialize)]
struct DeskAnswer {
    ok: bool,
    text: String,
}

async fn desk_answer(State(state): State<Arc<AppState>>, UrlPath(id): UrlPath<u64>, Json(answer): Json<DeskAnswer>) -> Response {
    let result = if answer.ok { Ok(answer.text) } else { Err(answer.text) };
    if state.desk.answer(id, result) {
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
async fn session_screen(State(state): State<Arc<AppState>>, UrlPath(id): UrlPath<String>, Query(query): Query<ScreenQuery>) -> Response {
    let Some(live) = state.sessions.get(&id) else {
        return reject(StatusCode::NOT_FOUND, format!("no session {id}"));
    };
    let lines = query.lines.unwrap_or(12).clamp(1, 60);
    let text = tokio::task::spawn_blocking(move || live.screen(lines)).await.unwrap_or_default();
    Json(json!({ "id": id, "text": text })).into_response()
}

async fn session_signal(
    State(state): State<Arc<AppState>>,
    UrlPath(id): UrlPath<String>,
    Json(request): Json<SignalRequest>,
) -> Response {
    let signal = match request.signal.as_str() {
        "INT" => Signal::Interrupt,
        "STOP" => Signal::Stop,
        "CONT" => Signal::Continue,
        other => return reject(StatusCode::BAD_REQUEST, format!("unknown signal '{other}': use INT, STOP or CONT")),
    };
    let live = match find(&state, &id) {
        Ok(live) => live,
        Err(refused) => return refused,
    };
    match live.signal(signal) {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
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
/// when it saves, so a save over a newer board is refused (T-083).
async fn read_board(State(state): State<Arc<AppState>>) -> Response {
    let Some(path) = &state.projects.board() else {
        return Json(empty_board()).into_response();
    };
    match board_bytes(path).await {
        Ok(Some(bytes)) => match serde_json::from_slice::<Value>(&bytes) {
            Ok(board) => ([(header::ETAG, board_version(Some(&bytes)))], Json(board)).into_response(),
            Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, format!("{} is not JSON: {err}", path.display())),
        },
        Ok(None) => ([(header::ETAG, board_version(None))], Json(empty_board())).into_response(),
        Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, format!("cannot read {}: {err}", path.display())),
    }
}

/// Saves the board. It must look like JSON Canvas: an object whose `nodes`
/// and `edges` are arrays; other fields are kept as they are. With
/// `If-Match`, only over that version of the board: another tab may have
/// saved since (412, nothing written). The new version comes back in `ETag`.
async fn write_board(
    State(state): State<Arc<AppState>>,
    Query(query): Query<BoardQuery>,
    headers: HeaderMap,
    Json(board): Json<Value>,
) -> Response {
    let folder = state.projects.folder();
    // A page of a project left since cannot write over the open project's board.
    if query.project.as_ref().is_some_and(|project| *project != folder) {
        return reject(StatusCode::CONFLICT, format!("the open project is now {}; reload the page", folder.display()));
    }
    let Some(path) = &state.projects.board_of(&folder) else {
        return reject(StatusCode::NOT_FOUND, "the board is not kept: start pitwall serve with --board");
    };
    let is_canvas = ["nodes", "edges"].iter().all(|key| board.get(key).is_some_and(Value::is_array));
    if !is_canvas {
        return reject(StatusCode::BAD_REQUEST, "a board is a JSON Canvas object with `nodes` and `edges` arrays");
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

async fn projects_list(State(state): State<Arc<AppState>>) -> Response {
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

async fn project_open(State(state): State<Arc<AppState>>, Json(body): Json<ProjectPath>) -> Response {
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

async fn project_close(State(state): State<Arc<AppState>>, Query(query): Query<ProjectClose>) -> Response {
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
    headers: HeaderMap,
    UrlPath(id): UrlPath<String>,
    body: Result<Json<ReviewBody>, axum::extract::rejection::JsonRejection>,
) -> Response {
    if !headers.contains_key(header::ORIGIN) {
        return reject(StatusCode::FORBIDDEN, "a review comes from the board's own page");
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

#[cfg(test)]
mod tests {
    use super::*;

    fn terminal(id: &str, agent: &str, started_ms: u64) -> sessions::Info {
        sessions::Info {
            id: id.into(),
            agent: agent.into(),
            pid: None,
            status: sessions::Status::Idle,
            exit_code: None,
            yolo: false,
            resumed: false,
            started_ms,
            quiet_ms: 0,
            tools: sessions::Tools::Off,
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
