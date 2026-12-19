//! Who is asking (`docs/server-rejimi.md` §4). In server mode every `/api/*`
//! route but login, logout and `me`, and `/ws/term`, sit behind
//! [`require_member`]: it finds the person from the `pitwall` cookie (or an
//! `Authorization: Bearer` member token, for programs) and puts a
//! [`Member`] in the request, which handlers take as an extractor. Without
//! one the request ends with 401. In local mode there is no login: every
//! request is [`Member::local`], root.
//!
//! - `POST /api/login {token}` → `{name, display, role}` and the cookie
//!   `pitwall=<token>; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=2592000`; 401 for a wrong token;
//! - `POST /api/logout` clears the cookie;
//! - `GET /api/me` → `{mode: "server", name, display, role, admin_until}`, 401 if not logged in;
//!   in local mode `{mode: "local", name: "local", display: "", role: "root"}`.

use std::sync::Arc;

use axum::Json;
use axum::extract::{FromRequestParts, Request, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

pub use crate::team::{Member, Role};
use crate::{AppState, reject};

/// The cookie that carries the token.
pub const COOKIE: &str = "pitwall";
/// How long the cookie lasts: 30 days.
const MAX_AGE_SECS: u64 = 2_592_000;

fn not_logged_in() -> Response {
    reject(StatusCode::UNAUTHORIZED, "log in first: this board asks for a member token")
}

/// The member [`require_member`] found; 401 when the route is not behind it.
impl<S: Send + Sync> FromRequestParts<S> for Member {
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        parts.extensions.get::<Member>().cloned().ok_or_else(not_logged_in)
    }
}

/// The token a request presents: `Authorization: Bearer <token>`, else the `pitwall` cookie.
pub fn presented_token(headers: &HeaderMap) -> Option<&str> {
    let bearer = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(str::trim);
    bearer.or_else(|| {
        headers
            .get_all(header::COOKIE)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .flat_map(|value| value.split(';'))
            .find_map(|pair| pair.trim().strip_prefix(COOKIE)?.strip_prefix('='))
    })
    .filter(|token| !token.is_empty())
}

/// Middleware: puts the asking [`Member`] in the request, or answers 401.
pub(crate) async fn require_member(State(state): State<Arc<AppState>>, mut request: Request, next: Next) -> Response {
    let member = match &state.team {
        None => Member::local(),
        Some(team) => match presented_token(request.headers()).and_then(|token| team.authenticate(token)) {
            Some(member) => member,
            None => return not_logged_in(),
        },
    };
    request.extensions_mut().insert(member);
    next.run(request).await
}

fn cookie(token: &str, max_age: u64) -> String {
    format!("{COOKIE}={token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age={max_age}")
}

#[derive(Deserialize)]
pub(crate) struct Login {
    token: String,
}

/// `POST /api/login {token}`: sets the cookie for a right token.
pub(crate) async fn login(State(state): State<Arc<AppState>>, Json(body): Json<Login>) -> Response {
    let Some(team) = &state.team else {
        return reject(StatusCode::NOT_FOUND, "this server runs in local mode: there is no login");
    };
    let token = body.token.trim();
    match team.authenticate(token) {
        Some(member) => {
            tracing::info!(member = %member.name, "logged in");
            (
                [(header::SET_COOKIE, cookie(token, MAX_AGE_SECS))],
                Json(json!({ "name": member.name, "display": member.display, "role": member.role })),
            )
                .into_response()
        }
        None => reject(StatusCode::UNAUTHORIZED, "wrong token"),
    }
}

/// `POST /api/logout`: clears the cookie.
pub(crate) async fn logout() -> Response {
    (StatusCode::NO_CONTENT, [(header::SET_COOKIE, cookie("", 0))]).into_response()
}

/// `GET /api/me`: who this page is logged in as.
/// The server's version, the workspace one a runner release is tagged with.
const VERSION: &str = env!("CARGO_PKG_VERSION");

pub(crate) async fn me(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    let Some(team) = &state.team else {
        return Json(json!({ "mode": "local", "name": "local", "display": "", "role": Role::Root, "version": VERSION })).into_response();
    };
    match presented_token(&headers).and_then(|token| team.authenticate(token)) {
        // `version`: the page tells a member whose runner is older (D-021).
        Some(m) => Json(json!({ "mode": "server", "name": m.name, "display": m.display, "role": m.role, "admin_until": m.admin_until, "version": VERSION }))
            .into_response(),
        None => not_logged_in(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn the_token_comes_from_bearer_or_the_cookie() {
        let mut headers = HeaderMap::new();
        assert_eq!(presented_token(&headers), None);
        headers.insert(header::COOKIE, HeaderValue::from_static("theme=dark; pitwall=pitwall_m_abc; x=1"));
        assert_eq!(presented_token(&headers), Some("pitwall_m_abc"));
        headers.insert(header::AUTHORIZATION, HeaderValue::from_static("Bearer pitwall_m_def"));
        assert_eq!(presented_token(&headers), Some("pitwall_m_def"));
        let mut other = HeaderMap::new();
        other.insert(header::COOKIE, HeaderValue::from_static("pitwallx=1; pitwall="));
        assert_eq!(presented_token(&other), None);
    }

    #[test]
    fn the_cookie_is_http_only_secure_and_strict() {
        assert_eq!(cookie("t", MAX_AGE_SECS), "pitwall=t; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=2592000");
    }
}
