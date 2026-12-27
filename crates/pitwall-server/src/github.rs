//! The GitHub panel (D-023, D-025): each person's repos, the ones they watch,
//! and each one's last commits, open pull requests and CI runs. The data
//! comes from `gh api` on the person's own computer (their runner; in local
//! mode this server), with their own `gh` login, which they start from the
//! panel: the token never leaves it. Each person's watched list is kept in
//! `github.json` beside the board.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use pitwall_proto::{Answer, FEATURE_GITHUB, FEATURE_GITHUB_LOGIN};
use pitwall_proto::github::{self as gh, Query as GhQuery};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{AppState, Member, NO_RUNNER, reject, write_atomic};
use crate::runners;

/// The most repos watched.
pub const MAX_WATCH: usize = 30;
/// How long the runner may take to answer: a few `gh` calls side by side.
const WAIT: Duration = Duration::from_secs(45);

/// Where the watched lists are kept: beside the board.
fn file(state: &AppState) -> Option<PathBuf> {
    state.config.board.as_deref().map(|board| board.with_file_name("github.json"))
}

/// The whole of `github.json`: `{watch, members: {name: watch}}`. `watch` is
/// root's, from when the panel was only root's.
async fn stored(path: &Path) -> Value {
    let Ok(text) = tokio::fs::read_to_string(path).await else { return json!({}) };
    serde_json::from_str::<Value>(&text).ok().filter(Value::is_object).unwrap_or_else(|| json!({}))
}

/// The repos `me` watches.
fn list_of(stored: &Value, me: &Member) -> Vec<String> {
    let list = if me.is_root() { stored.get("watch") } else { stored.get("members").and_then(|m| m.get(&me.name)) };
    list.and_then(|w| serde_json::from_value::<Vec<String>>(w.clone()).ok())
        .map(|list| list.into_iter().filter(|r| gh::valid_name(r).is_ok()).take(MAX_WATCH).collect())
        .unwrap_or_default()
}

/// Sets the repos `me` watches; everyone else's stay as they are.
fn set_list(stored: &mut Value, me: &Member, watch: &[String]) {
    if me.is_root() {
        stored["watch"] = json!(watch);
        return;
    }
    if !stored.get("members").is_some_and(Value::is_object) {
        stored["members"] = json!({});
    }
    stored["members"][me.name.as_str()] = json!(watch);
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

/// `GET /api/github`: the repos the person watches.
pub(super) async fn watched(State(state): State<Arc<AppState>>, me: Member) -> Response {
    let watch = match file(&state) {
        Some(path) => list_of(&stored(&path).await, &me),
        None => Vec::new(),
    };
    Json(json!({ "watch": watch })).into_response()
}

#[derive(Debug, Deserialize)]
pub(super) struct Watch {
    watch: Vec<String>,
}

/// `PUT /api/github/watch {watch}`: the repos the person watches, in order.
pub(super) async fn set_watched(State(state): State<Arc<AppState>>, me: Member, Json(body): Json<Watch>) -> Response {
    let watch = match clean(&body.watch) {
        Ok(watch) => watch,
        Err(reason) => return reject(StatusCode::BAD_REQUEST, reason),
    };
    let Some(path) = file(&state) else { return reject(StatusCode::NOT_FOUND, "this server keeps no board, so no watched repos") };
    // Two people saving at once do not lose each other's lists.
    let _guard = state.board_lock.lock().await;
    let mut all = stored(&path).await;
    set_list(&mut all, &me, &watch);
    let bytes = serde_json::to_vec_pretty(&all).unwrap_or_default();
    if let Err(err) = write_atomic(&path, &bytes).await {
        return reject(StatusCode::INTERNAL_SERVER_ERROR, format!("cannot write {}: {err}", path.display()));
    }
    Json(json!({ "watch": watch })).into_response()
}

#[derive(Debug, Deserialize)]
pub(super) struct Where {
    /// Which of the person's runners (`host` or `k4/host`); else the latest that has `gh`.
    #[serde(default)]
    runner: Option<String>,
    /// For one repo: `owner/name`.
    #[serde(default)]
    name: Option<String>,
}

/// `GET /api/github/repos[?runner=]`: who the person is on GitHub and their
/// repos; `signed_out` or `no_gh` when there is no login to ask with.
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

/// `POST /api/github/login[?runner=]` (D-025): the person's own runner starts
/// `gh auth login`; `{state, code, url}`, the code to type on github.com.
pub(super) async fn login(State(state): State<Arc<AppState>>, me: Member, Query(at): Query<Where>) -> Response {
    ask(&state, &me, GhQuery::Login, at.runner.as_deref()).await
}

/// `GET /api/github/login[?runner=]`: how that sign-in stands.
pub(super) async fn login_state(State(state): State<Arc<AppState>>, me: Member, Query(at): Query<Where>) -> Response {
    ask(&state, &me, GhQuery::LoginState, at.runner.as_deref()).await
}

/// Asks the person's own computer; never anyone else's.
async fn ask(state: &AppState, me: &Member, query: GhQuery, runner: Option<&str>) -> Response {
    let Some(runners) = &state.runners else {
        // Local mode: this server runs on the person's computer.
        let answered = tokio::task::spawn_blocking(move || match on_path("gh") {
            Some(program) => gh::run(&program, &query),
            None => gh::without_gh(&query),
        });
        return match answered.await {
            Ok(Ok(value)) => Json(value).into_response(),
            Ok(Err(message)) => reject(StatusCode::UNPROCESSABLE_ENTITY, message),
            Err(err) => reject(StatusCode::INTERNAL_SERVER_ERROR, format!("gh failed: {err}")),
        };
    };
    let signing_in = matches!(query, GhQuery::Login | GhQuery::LoginState);
    let has = |conn: &runners::Conn, feature: &str| conn.features.iter().any(|f| f == feature);
    let can = |conn: &runners::Conn| has(conn, FEATURE_GITHUB_LOGIN) || (!signing_in && has(conn, FEATURE_GITHUB));
    let conn = match runner.filter(|r| !r.is_empty()) {
        Some(runner) => runners.pick(&me.name, Some(runner)),
        // One with gh first; else one that can say it has none.
        None => runners.pick_having(&me.name, FEATURE_GITHUB).filter(|conn| can(conn)).or_else(|| runners.pick_having(&me.name, FEATURE_GITHUB_LOGIN)),
    };
    let Some(conn) = conn else { return reject(StatusCode::CONFLICT, NO_RUNNER) };
    if !can(&conn) {
        return reject(
            StatusCode::CONFLICT,
            format!("{} köhnədir: GitHub-a qoşulmaq üçün pitwall-runner 0.1.6 lazımdır. O kompüterdə `pitwall-runner update` et, sonra runner-i yenidən başlat", conn.id),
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
