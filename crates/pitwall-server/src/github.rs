//! The GitHub panel (D-022, D-023): root's repos, the ones root watches, and
//! each one's last commits, open pull requests and CI runs. The data comes
//! from `gh api` on root's own computer (root's runner; in local mode this
//! server), with root's own `gh` login: the token never leaves it. The
//! watched list is kept in `github.json` beside the board.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use pitwall_proto::Answer;
use pitwall_proto::github::{self as gh, Query as GhQuery};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{AppState, Member, NO_RUNNER, reject, write_atomic};
use crate::runners;

/// The most repos watched.
pub const MAX_WATCH: usize = 30;
/// How long the runner may take to answer: a few `gh` calls side by side.
const WAIT: Duration = Duration::from_secs(45);
const ROOT_ONLY: &str = "GitHub paneli yalnız root-undur";

/// Where the watched list is kept: beside the board.
fn file(state: &AppState) -> Option<PathBuf> {
    state.config.board.as_deref().map(|board| board.with_file_name("github.json"))
}

async fn load(path: &Path) -> Vec<String> {
    let Ok(text) = tokio::fs::read_to_string(path).await else { return Vec::new() };
    serde_json::from_str::<Value>(&text)
        .ok()
        .and_then(|v| v.get("watch").cloned())
        .and_then(|w| serde_json::from_value::<Vec<String>>(w).ok())
        .map(|list| list.into_iter().filter(|r| gh::valid_name(r).is_ok()).take(MAX_WATCH).collect())
        .unwrap_or_default()
}

/// `watch` checked, without repeats (GitHub names ignore case), at most [`MAX_WATCH`].
pub fn clean(watch: &[String]) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = Vec::new();
    for repo in watch.iter().map(|r| r.trim()) {
        gh::valid_name(repo)?;
        if !out.iter().any(|r| r.eq_ignore_ascii_case(repo)) {
            out.push(repo.to_string());
        }
    }
    if out.len() > MAX_WATCH {
        return Err(format!("ən çox {MAX_WATCH} repo izlənir"));
    }
    Ok(out)
}

/// `GET /api/github`: the repos root watches. Root only.
pub(super) async fn watched(State(state): State<Arc<AppState>>, me: Member) -> Response {
    if !me.is_root() {
        return reject(StatusCode::FORBIDDEN, ROOT_ONLY);
    }
    let watch = match file(&state) {
        Some(path) => load(&path).await,
        None => Vec::new(),
    };
    Json(json!({ "watch": watch })).into_response()
}

#[derive(Debug, Deserialize)]
pub(super) struct Watch {
    watch: Vec<String>,
}

/// `PUT /api/github/watch {watch}`: the repos root watches, in order. Root only.
pub(super) async fn set_watched(State(state): State<Arc<AppState>>, me: Member, Json(body): Json<Watch>) -> Response {
    if !me.is_root() {
        return reject(StatusCode::FORBIDDEN, ROOT_ONLY);
    }
    let watch = match clean(&body.watch) {
        Ok(watch) => watch,
        Err(reason) => return reject(StatusCode::BAD_REQUEST, reason),
    };
    let Some(path) = file(&state) else { return reject(StatusCode::NOT_FOUND, "this server keeps no board, so no watched repos") };
    let bytes = serde_json::to_vec_pretty(&json!({ "watch": watch })).unwrap_or_default();
    if let Err(err) = write_atomic(&path, &bytes).await {
        return reject(StatusCode::INTERNAL_SERVER_ERROR, format!("cannot write {}: {err}", path.display()));
    }
    Json(json!({ "watch": watch })).into_response()
}

#[derive(Debug, Deserialize)]
pub(super) struct Where {
    /// Which of root's runners (`host` or `k4/host`); else the latest that has `gh`.
    #[serde(default)]
    runner: Option<String>,
    /// For one repo: `owner/name`.
    #[serde(default)]
    name: Option<String>,
}

/// `GET /api/github/repos[?runner=]`: who root is on GitHub and root's repos.
pub(super) async fn repos(State(state): State<Arc<AppState>>, me: Member, Query(at): Query<Where>) -> Response {
    ask(&state, &me, GhQuery::Repos, at.runner.as_deref()).await
}

/// `GET /api/github/repo?name=owner/name[&runner=]`: one repo, its last
/// commits, open pull requests and CI runs. Also how the panel checks a repo
/// before it is watched.
pub(super) async fn repo(State(state): State<Arc<AppState>>, me: Member, Query(at): Query<Where>) -> Response {
    let name = at.name.as_deref().map(str::trim).unwrap_or_default().to_string();
    if let Err(reason) = gh::valid_name(&name) {
        return reject(StatusCode::BAD_REQUEST, reason);
    }
    ask(&state, &me, GhQuery::Repo { repo: name }, at.runner.as_deref()).await
}

async fn ask(state: &AppState, me: &Member, query: GhQuery, runner: Option<&str>) -> Response {
    if !me.is_root() {
        return reject(StatusCode::FORBIDDEN, ROOT_ONLY);
    }
    let Some(runners) = &state.runners else {
        // Local mode: this server runs on root's computer.
        let Some(program) = on_path("gh") else { return reject(StatusCode::CONFLICT, "bu kompüterdə gh yoxdur: GitHub CLI-ı quraşdır və `gh auth login` işlət") };
        return match tokio::task::spawn_blocking(move || gh::run(&program, &query)).await {
            Ok(Ok(value)) => Json(value).into_response(),
            Ok(Err(message)) => reject(StatusCode::UNPROCESSABLE_ENTITY, message),
            Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, format!("gh failed: {err}")),
        };
    };
    let conn = match runner.filter(|r| !r.is_empty()) {
        Some(runner) => runners.pick(&me.name, Some(runner)),
        None => runners.pick_having(&me.name, pitwall_proto::FEATURE_GITHUB),
    };
    let Some(conn) = conn else { return reject(StatusCode::CONFLICT, NO_RUNNER) };
    if !conn.features.iter().any(|f| f == pitwall_proto::FEATURE_GITHUB) {
        return reject(
            StatusCode::CONFLICT,
            format!("{}-də GitHub yoxdur: o kompüterdə gh quraşdır (`gh auth login`) və pitwall-runner 0.1.4-dən köhnədirsə `pitwall-runner update` et, sonra runner-i yenidən başlat", conn.id),
        );
    }
    match runners.ask_within(&conn, pitwall_proto::Ask::Github { query }, WAIT).await {
        Ok(Answer::Value { value }) => Json(value).into_response(),
        Ok(Answer::Error { message }) => reject(StatusCode::UNPROCESSABLE_ENTITY, message),
        Ok(Answer::Dirs { .. }) => reject(StatusCode::BAD_GATEWAY, "the runner answered something else"),
        Err(runners::AskError::Away) => reject(StatusCode::CONFLICT, NO_RUNNER),
        Err(runners::AskError::Timeout) => reject(StatusCode::GATEWAY_TIMEOUT, format!("GitHub {} saniyədə cavab vermədi", WAIT.as_secs())),
    }
}

fn on_path(name: &str) -> Option<PathBuf> {
    let paths = std::env::var_os("PATH")?;
    std::env::split_paths(&paths).map(|dir| dir.join(name)).find(|p| p.is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_watched_list_is_checked_and_has_no_repeats() {
        let list = |names: &[&str]| names.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(clean(&list(&["Kadimoff/pitwall", " kadimoff/Pitwall ", "a/b"])).unwrap(), ["Kadimoff/pitwall", "a/b"]);
        assert!(clean(&list(&["not a repo"])).is_err());
        let many: Vec<String> = (0..=MAX_WATCH).map(|i| format!("o/r{i}")).collect();
        assert!(clean(&many).is_err());
    }
}
