//! Repo cards (D-024, T-196): a workspace's repo on the board, seen through
//! the member's own clone on their own computer.
//!
//! - `GET /api/repo/status?tab=&repo=[&runner=]`: the git state of the
//!   member's clone (branch, distance from its upstream, files changed and
//!   not committed, last commits), asked of their runner ([`Ask::Repo`]);
//! - `GET /api/fs/list` and `GET /api/fs/read` with `tab` and `repo`: the
//!   same clone's files (`lib.rs` `fs_on_runner`).
//!
//! `repo` is empty for the workspace's project, else the name of one of its
//! other repos (T-190). The folder always comes from the board: the one the
//! member set for that repo (`folders[me]`), never from the page, so nobody
//! asks a runner about a path of their choosing. Only someone who sees the
//! workspace asks (its members, root and admins).

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use pitwall_proto::{Answer, Ask};
use serde::Deserialize;
use serde_json::Value;

use super::{AppState, Member, NO_RUNNER, board_view, reject, stored_board, team_board};
use crate::runners;

/// How long a repo card waits for git on the member's computer.
const WAIT: Duration = Duration::from_secs(20);

/// How long a git state is kept: the cards of one person in several tabs or
/// pages ask their runner once (T-199).
pub(crate) const KEEP: Duration = Duration::from_secs(10);

/// Git states by runner and folder, with when they were read.
#[derive(Default)]
pub(crate) struct States(Mutex<HashMap<(String, String), (Instant, Value)>>);

impl States {
    fn fresh(&self, key: &(String, String)) -> Option<Value> {
        let mut kept = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        kept.retain(|_, (at, _)| at.elapsed() < KEEP);
        kept.get(key).map(|(_, value)| value.clone())
    }

    fn keep(&self, key: (String, String), value: Value) {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).insert(key, (Instant::now(), value));
    }
}

#[derive(Deserialize)]
pub(crate) struct RepoQuery {
    /// The workspace (tab id).
    #[serde(default)]
    tab: String,
    /// Empty: the workspace's project; else one of its other repos.
    #[serde(default)]
    repo: String,
    /// Which of the member's runners (`host` or `member/host`); else the latest that has [`pitwall_proto::FEATURE_REPO`].
    #[serde(default)]
    runner: Option<String>,
    /// Read git again, not the state kept from a few seconds ago («Yenilə»).
    #[serde(default)]
    fresh: bool,
}

/// The runner a repo card's questions go to: the one the page names, else
/// the member's latest that has [`pitwall_proto::FEATURE_REPO`], else their
/// latest. Its files and its git state so come from the same computer (T-199).
fn pick(runners: &runners::Runners, me: &Member, runner: Option<&str>) -> Option<Arc<runners::Conn>> {
    match runner.filter(|r| !r.is_empty()) {
        Some(runner) => runners.pick(&me.name, Some(runner)),
        None => runners.pick_having(&me.name, pitwall_proto::FEATURE_REPO),
    }
}

/// A repo card's file question (`Ask::List` or `Ask::Read`), to the runner [`pick`] chooses.
pub(crate) async fn ask_files(state: &AppState, me: &Member, runner: Option<&str>, ask: Ask) -> Result<Answer, Response> {
    let runners = state.runners.as_ref().ok_or_else(|| reject(StatusCode::CONFLICT, NO_RUNNER))?;
    let conn = pick(runners, me, runner).ok_or_else(|| reject(StatusCode::CONFLICT, NO_RUNNER))?;
    match runners.ask_within(&conn, ask, WAIT).await {
        Ok(answer) => Ok(answer),
        Err(runners::AskError::Away) => Err(reject(StatusCode::CONFLICT, NO_RUNNER)),
        Err(runners::AskError::Timeout) => Err(reject(StatusCode::GATEWAY_TIMEOUT, "the runner did not answer in time")),
    }
}

/// Where a repo's folder is not to be had.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Missing {
    /// No such workspace, or `me` does not see it.
    Tab,
    /// The workspace has no project, or no other repo by that name.
    Repo,
    /// `me` has set no folder for it.
    Folder,
}

/// `me`'s folder for `repo` (empty: the project) of workspace `tab`, as the board keeps it.
pub(crate) fn folder_in(board: &Value, me: &Member, tab: &str, repo: &str) -> Result<String, Missing> {
    if tab.is_empty() || !board_view::sees_tab(board, me, tab) {
        return Err(Missing::Tab);
    }
    let tabs = board.pointer("/orch/tabs").and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
    let found = tabs.iter().find(|t| t.get("id").and_then(Value::as_str) == Some(tab)).ok_or(Missing::Tab)?;
    let holder = if repo.is_empty() {
        found.get("project").filter(|p| p.get("repo").and_then(Value::as_str).is_some_and(|r| !r.is_empty())).ok_or(Missing::Repo)?;
        found
    } else {
        found
            .get("repos")
            .and_then(Value::as_array)
            .and_then(|repos| repos.iter().find(|r| r.get("name").and_then(Value::as_str) == Some(repo)))
            .ok_or(Missing::Repo)?
    };
    holder
        .get("folders")
        .and_then(|folders| folders.get(&me.name))
        .and_then(Value::as_str)
        .filter(|folder| !folder.is_empty())
        .map(str::to_string)
        .ok_or(Missing::Folder)
}

/// `me`'s folder for a repo of a workspace, or the refusal that says why there is none.
pub(crate) async fn folder(state: &AppState, me: &Member, tab: &str, repo: &str) -> Result<String, Response> {
    let path = team_board(state)?;
    let board = {
        let _guard = state.board_lock.lock().await;
        stored_board(path).await.map_err(|err| reject(StatusCode::INTERNAL_SERVER_ERROR, err))?
    };
    let shown = if repo.is_empty() { "layihə".to_string() } else { format!("«{repo}»") };
    folder_in(&board, me, tab, repo).map_err(|missing| match missing {
        Missing::Tab => reject(StatusCode::FORBIDDEN, "bu workspace-i görmürsən: onun üzvü deyilsən"),
        Missing::Repo => reject(StatusCode::NOT_FOUND, format!("bu workspace-də {shown} repo-su yoxdur")),
        Missing::Folder => reject(StatusCode::NOT_FOUND, format!("bu workspace-də {shown} üçün qovluğun yoxdur: layihə panelində onu klonla və ya qovluğunu seç")),
    })
}

/// `GET /api/repo/status`: the git state of `me`'s clone of a workspace's repo.
pub(crate) async fn status(State(state): State<Arc<AppState>>, me: Member, Query(query): Query<RepoQuery>) -> Response {
    let Some(runners) = &state.runners else {
        return reject(StatusCode::NOT_FOUND, "repo kartının git hissəsi server rejimi üçündür");
    };
    let root = match folder(&state, &me, &query.tab, &query.repo).await {
        Ok(root) => root,
        Err(refused) => return refused,
    };
    let Some(conn) = pick(runners, &me, query.runner.as_deref()) else { return reject(StatusCode::CONFLICT, NO_RUNNER) };
    if !conn.features.iter().any(|f| f == pitwall_proto::FEATURE_REPO) {
        return reject(
            StatusCode::CONFLICT,
            format!("{} köhnədir: repo kartının git hissəsi pitwall-runner 0.1.5 tələb edir; `pitwall-runner update` et, sonra runner-i yenidən başlat", conn.id),
        );
    }
    let key = (conn.id.clone(), root.clone());
    if !query.fresh
        && let Some(value) = state.repo_states.fresh(&key)
    {
        return Json(value).into_response();
    }
    match runners.ask_within(&conn, Ask::Repo { root }, WAIT).await {
        Ok(Answer::Value { mut value }) => {
            // Which computer it was read on, for the card to say.
            if let Some(object) = value.as_object_mut() {
                object.insert("runner".into(), Value::String(conn.id.clone()));
            }
            state.repo_states.keep(key, value.clone());
            Json(value).into_response()
        }
        Ok(Answer::Error { message }) => reject(StatusCode::UNPROCESSABLE_ENTITY, message),
        Ok(Answer::Dirs { .. }) => reject(StatusCode::BAD_GATEWAY, "the runner answered something else"),
        Err(runners::AskError::Away) => reject(StatusCode::CONFLICT, NO_RUNNER),
        Err(runners::AskError::Timeout) => reject(StatusCode::GATEWAY_TIMEOUT, format!("git {} saniyədə cavab vermədi", WAIT.as_secs())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Role;
    use serde_json::json;

    fn person(name: &str, role: Role) -> Member {
        Member { name: name.into(), display: name.to_uppercase(), role, admin_until: None }
    }

    fn board() -> Value {
        json!({ "nodes": [], "edges": [], "orch": { "tabs": [
            { "id": "w-n", "name": "Nervis", "members": ["k4", "besir"],
              "project": { "repo": "git@github.com:Kadimoff/nervis.git", "branch": "main" },
              "folders": { "k4": "/home/k4/nervis", "besir": "C:\\code\\nervis" },
              "repos": [{ "name": "nervis-api", "repo": "git@github.com:Kadimoff/nervis-api.git", "folders": { "k4": "/home/k4/nervis-api" } }] },
            { "id": "w-empty", "name": "Boş", "members": ["besir"] }
        ] } })
    }

    #[test]
    fn a_repo_folder_is_the_one_the_member_set_on_the_board() {
        let (k4, besir, omer) = (person("k4", Role::Root), person("besir", Role::Member), person("omer", Role::Member));
        let b = board();
        assert_eq!(folder_in(&b, &k4, "w-n", ""), Ok("/home/k4/nervis".into()));
        assert_eq!(folder_in(&b, &besir, "w-n", ""), Ok("C:\\code\\nervis".into()));
        assert_eq!(folder_in(&b, &k4, "w-n", "nervis-api"), Ok("/home/k4/nervis-api".into()));
        assert_eq!(folder_in(&b, &besir, "w-n", "nervis-api"), Err(Missing::Folder));
        assert_eq!(folder_in(&b, &k4, "w-n", "other"), Err(Missing::Repo));
        assert_eq!(folder_in(&b, &besir, "w-empty", ""), Err(Missing::Repo));
        assert_eq!(folder_in(&b, &omer, "w-n", ""), Err(Missing::Tab));
        assert_eq!(folder_in(&b, &k4, "missing", ""), Err(Missing::Tab));
        assert_eq!(folder_in(&b, &k4, "", ""), Err(Missing::Tab));
    }
}
