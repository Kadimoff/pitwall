//! MCP server with the six task tools (`create_task`, `list_tasks`,
//! `get_task`, `claim_task`, `finish_task`, `review_task`) and the board
//! tools (`board.rs`: `board_status`, `spawn_agent`, `stop_agent`,
//! `send_message`, `open_web`, `ask_human`, `read_terminal`) over Streamable
//! HTTP at `/mcp`.
//!
//! Every request must carry `Authorization: Bearer <token>`. The token names
//! the agent and its roles ([`Agents`]); the roles decide which tools the
//! agent sees and may call (`obsidian/Plan/Rollar.md`), and `pitwall-core`
//! checks the rules of each transition.

mod agents;
mod board;
mod tools;

use std::fmt;
use std::sync::Arc;

use axum::Router;
use axum::extract::{Request, State};
use axum::http::{StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use pitwall_core::Vault;
use rmcp::transport::streamable_http_server::session::local::LocalSessionManager;
use rmcp::transport::streamable_http_server::{StreamableHttpServerConfig, StreamableHttpService};
use tokio_util::sync::CancellationToken;

pub use agents::{Agent, Agents, default_path, tools_for};
pub use board::{Board, BoardCaller, BoardFuture, OLD_SESSION_HEADER, SESSION_HEADER};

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

/// The `/mcp` route. Requests with an `Origin` header must come from one of
/// `allowed_origins`, and the `Host` must be a loopback name (against DNS
/// rebinding). Cancelling `shutdown` closes open sessions and streams.
pub fn router(config: McpConfig, allowed_origins: Vec<String>, shutdown: CancellationToken) -> Router {
    let McpConfig { vault, agents, board } = config;
    let http = StreamableHttpServerConfig::default()
        .with_allowed_origins(allowed_origins)
        .enforce_origin_validation()
        .with_cancellation_token(shutdown);
    let service = StreamableHttpService::new(
        move || Ok(tools::TaskTools::new(Arc::clone(&vault), board.clone())),
        Arc::new(LocalSessionManager::default()),
        http,
    );
    Router::new()
        .route_service(PATH, service)
        .layer(middleware::from_fn_with_state(Arc::new(agents), authenticate))
}

/// Admits a request only with a known agent's token, and records the agent
/// on the request for the tools.
async fn authenticate(State(agents): State<Arc<Agents>>, mut request: Request, next: Next) -> Response {
    let token = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(bearer_token);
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
    use super::bearer_token;

    #[test]
    fn reads_bearer_tokens() {
        assert_eq!(bearer_token("Bearer abc"), Some("abc"));
        assert_eq!(bearer_token("bearer  abc "), Some("abc"));
        assert_eq!(bearer_token("Basic abc"), None);
        assert_eq!(bearer_token("Bearer"), None);
        assert_eq!(bearer_token("Bearer "), None);
    }
}
