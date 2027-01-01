//! MCP server with the six task tools (`create_task`, `list_tasks`,
//! `get_task`, `claim_task`, `finish_task`, `review_task`) and the board
//! tools (`board.rs`: `board_status`, `spawn_agent`, `stop_agent`,
//! `send_message`, `open_web`, `ask_human`, `reply`, `say`, `read_terminal`)
//! over Streamable HTTP at `/mcp`.
//!
//! Every request must carry `Authorization: Bearer <token>`. The token names
//! the agent and its roles ([`Agents`]); the roles decide which tools the
//! agent sees and may call (`obsidian/Plan/Rollar.md`), and `pitwall-core`
//! checks the rules of each transition. In server mode a terminal on a
//! member's runner has a token of its own ([`SessionTokens`]), which names
//! the agent `<agent>@<member>` and its terminal.

mod agents;
mod board;
pub mod notes;
mod session_tokens;
mod tools;

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::Router;
use axum::extract::{Request, State};
use axum::http::{StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use pitwall_core::Vault;
use rmcp::transport::streamable_http_server::session::local::LocalSessionManager;
use rmcp::transport::streamable_http_server::{StreamableHttpServerConfig, StreamableHttpService};
use tokio_util::sync::CancellationToken;

pub use agents::{Agent, Agents, default_path, default_roles, tools_for};
pub use board::{Board, BoardCaller, BoardFuture, OLD_SESSION_HEADER, SESSION_HEADER};
pub use session_tokens::{SESSION_TOKEN_PREFIX, SessionTokens, is_session_token, member_agent};

/// Where the MCP endpoint is served.
pub const PATH: &str = "/mcp";

/// What the MCP endpoint needs.
#[derive(Clone)]
pub struct McpConfig {
    pub vault: Arc<Vault>,
    pub agents: Agents,
    /// Carries out the board tools; `None`: they answer that they are off.
    pub board: Option<Arc<dyn Board>>,
}

impl fmt::Debug for McpConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("McpConfig")
            .field("tasks", &self.vault.dir())
            .field("agents", &self.agents)
            .field("board", &self.board.is_some())
            .finish()
    }
}

/// When `/mcp` last heard from each terminal and each agent (S-46): a CLI
/// with Pitwall's server in its settings talks to it as soon as it starts, so
/// a terminal never heard from has no board tools. Only claude sends its
/// terminal (`X-Pitwall-Session`); the others are known by their token.
#[derive(Clone, Default)]
pub struct Seen(Arc<Mutex<SeenTimes>>);

#[derive(Default)]
struct SeenTimes {
    sessions: HashMap<String, u64>,
    agents: HashMap<String, u64>,
    /// Agents whose requests name their terminal.
    naming: HashSet<String>,
}

impl Seen {
    /// Notes a request from `agent`, in `session` if it said.
    pub fn record(&self, agent: &str, session: Option<&str>) {
        self.record_at(agent, session, now_ms());
    }

    /// [`Seen::record`] at a given time, ms since the epoch.
    pub fn record_at(&self, agent: &str, session: Option<&str>, at: u64) {
        let mut times = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        times.agents.insert(agent.to_string(), at);
        if let Some(session) = session {
            times.sessions.insert(session.to_string(), at);
            times.naming.insert(agent.to_string());
        }
    }

    /// Whether this agent's requests have named their terminal: then only
    /// its terminal's own requests say that terminal has the tools.
    pub fn names_terminals(&self, agent: &str) -> bool {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).naming.contains(agent)
    }

    /// The last request that said it came from this terminal, ms since the epoch.
    pub fn session(&self, id: &str) -> Option<u64> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).sessions.get(id).copied()
    }

    /// The last request with this agent's token, ms since the epoch.
    pub fn agent(&self, name: &str) -> Option<u64> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).agents.get(name).copied()
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// What server mode adds to `/mcp`.
#[derive(Debug, Clone, Default)]
pub struct Public {
    /// The tokens of the terminals on members' runners.
    pub tokens: SessionTokens,
    /// `Host` names taken besides the loopback ones: the public address's
    /// (`pitwall.example.com`, or `host:port`).
    pub hosts: Vec<String>,
}

/// The `/mcp` route. Requests with an `Origin` header must come from one of
/// `allowed_origins`, and the `Host` must be a loopback name (against DNS
/// rebinding). Cancelling `shutdown` closes open sessions and streams.
pub fn router(config: McpConfig, allowed_origins: Vec<String>, shutdown: CancellationToken) -> Router {
    router_seen(config, allowed_origins, shutdown, Seen::default())
}

/// [`router`], noting each admitted request in `seen`.
pub fn router_seen(config: McpConfig, allowed_origins: Vec<String>, shutdown: CancellationToken, seen: Seen) -> Router {
    router_public(config, allowed_origins, shutdown, seen, None)
}

/// [`router_seen`] for server mode with `public`: session tokens are taken
/// too, and so is the public address as `Host`.
pub fn router_public(
    config: McpConfig,
    allowed_origins: Vec<String>,
    shutdown: CancellationToken,
    seen: Seen,
    public: Option<Public>,
) -> Router {
    let McpConfig { vault, agents, board } = config;
    let mut http = StreamableHttpServerConfig::default();
    let mut tokens = None;
    if let Some(public) = public {
        let mut hosts = http.allowed_hosts.clone();
        hosts.extend(public.hosts);
        http = http.with_allowed_hosts(hosts);
        tokens = Some(public.tokens);
    }
    let http = http
        .with_allowed_origins(allowed_origins)
        .enforce_origin_validation()
        .with_cancellation_token(shutdown);
    let service = StreamableHttpService::new(
        move || Ok(tools::TaskTools::new(Arc::clone(&vault), board.clone())),
        Arc::new(LocalSessionManager::default()),
        http,
    );
    let auth = Auth { agents, seen, tokens };
    Router::new()
        .route_service(PATH, service)
        .layer(middleware::from_fn_with_state(Arc::new(auth), authenticate))
}

struct Auth {
    agents: Agents,
    seen: Seen,
    /// Server mode's session tokens.
    tokens: Option<SessionTokens>,
}

/// Admits a request only with a known agent's token, and records the agent
/// on the request for the tools (and in [`Seen`]). A session token also
/// says the agent's terminal; a header cannot say otherwise.
async fn authenticate(State(auth): State<Arc<Auth>>, mut request: Request, next: Next) -> Response {
    let Auth { agents, seen, tokens } = &*auth;
    let token = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(bearer_token);
    let by_session = token
        .filter(|token| token.starts_with(SESSION_TOKEN_PREFIX))
        .and_then(|token| tokens.as_ref()?.authenticate(token));
    if let Some((agent, session)) = by_session {
        seen.record(&agent.name, Some(&session));
        request.extensions_mut().insert(agent);
        request.extensions_mut().insert(board::CallerSession(session));
        return next.run(request).await;
    }
    let Some(agent) = token.and_then(|token| agents.authenticate(token)) else {
        let reason = if token.is_some() { "unknown agent token" } else { "missing agent token" };
        tracing::warn!(reason, "MCP request refused");
        return (
            StatusCode::UNAUTHORIZED,
            [(header::WWW_AUTHENTICATE, "Bearer")],
            format!("{reason}: send `Authorization: Bearer <token>` from agents.yaml"),
        )
            .into_response();
    };
    request.extensions_mut().insert(agent.clone());
    // The terminal the agent runs in, for the board tools: optional.
    // The new header first; one left unexpanded (`${PITWALL_SESSION}`) does not parse, so the old one may still say.
    let session = [board::SESSION_HEADER, board::OLD_SESSION_HEADER].into_iter().find_map(|name| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .and_then(board::session_id)
    });
    seen.record(&agent.name, session.as_deref());
    if let Some(session) = session {
        request.extensions_mut().insert(board::CallerSession(session));
    }
    next.run(request).await
}

fn bearer_token(value: &str) -> Option<&str> {
    let (scheme, token) = value.trim().split_once(' ')?;
    let token = token.trim();
    (scheme.eq_ignore_ascii_case("bearer") && !token.is_empty()).then_some(token)
}

#[cfg(test)]
mod tests {
    use super::{Seen, bearer_token};

    #[test]
    fn seen_keeps_the_last_request_by_terminal_and_by_agent() {
        let seen = Seen::default();
        assert_eq!(seen.agent("claude"), None);
        seen.record_at("claude", Some("ab-12"), 100);
        seen.record_at("codex", None, 150);
        seen.record_at("claude", None, 200);
        assert_eq!(seen.session("ab-12"), Some(100), "a request without the header leaves the terminal's time");
        assert_eq!(seen.agent("claude"), Some(200));
        assert_eq!(seen.agent("codex"), Some(150));
        assert_eq!(seen.session("cd-34"), None);
        assert!(seen.names_terminals("claude"));
        assert!(!seen.names_terminals("codex"));
        // Clones share the store: the server reads what the middleware wrote.
        seen.clone().record_at("agy", Some("cd-34"), 300);
        assert_eq!(seen.session("cd-34"), Some(300));
    }

    #[test]
    fn reads_bearer_tokens() {
        assert_eq!(bearer_token("Bearer abc"), Some("abc"));
        assert_eq!(bearer_token("bearer  abc "), Some("abc"));
        assert_eq!(bearer_token("Basic abc"), None);
        assert_eq!(bearer_token("Bearer"), None);
        assert_eq!(bearer_token("Bearer "), None);
    }
}
