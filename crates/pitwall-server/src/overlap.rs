//! Cards of one workspace changing the same file (D-021, T-188). A card's
//! changes come with the other agent cards of its tab that change one of its
//! files too: not committed, or committed on its branch since it left the
//! base. Paths are from each repository's top folder; two cards are one
//! project when their runners name the same `origin` (`owner/name`), or when
//! one of them cannot say (an older runner, no remote).
//!
//! The other cards' changes are read through a short cache, so panels that
//! ask every few seconds do not send each runner a stream of questions.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use pitwall_proto::{Answer, Ask, FEATURE_CHANGES};
use serde::Serialize;
use serde_json::{Value, json};

use crate::runners::Runners;
use crate::sessions::Sessions;

/// How long another card's changes are taken as they were read.
pub const FRESH: Duration = Duration::from_secs(15);
/// How long a runner has to say what another card changed.
const OTHER_WAIT: Duration = Duration::from_secs(5);

/// Another card that changes a file too.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Other {
    pub card: String,
    /// Its terminal's owner (a member's name).
    pub owner: Option<String>,
}

#[derive(Default)]
pub struct Overlaps {
    /// Per session: when its changes were last asked for, and the answer (`None`: none yet, or it failed).
    seen: Mutex<HashMap<String, (Instant, Option<Value>)>>,
}

impl Overlaps {
    /// Notes what a card's own reading found, for the other panels.
    pub fn note(&self, sid: &str, changes: &Value) {
        self.seen.lock().unwrap_or_else(PoisonError::into_inner).insert(sid.to_string(), (Instant::now(), Some(changes.clone())));
    }

    /// What terminal `sid` changed, read again only when the last reading is
    /// older than [`FRESH`]. While one reading is on its way the others take
    /// what was there before.
    async fn changes_of(&self, runners: &Runners, sessions: &Sessions, sid: &str) -> Option<Value> {
        {
            let mut seen = self.seen.lock().unwrap_or_else(PoisonError::into_inner);
            let now = Instant::now();
            seen.retain(|_, (at, _)| now.duration_since(*at) < FRESH * 8);
            match seen.get_mut(sid) {
                Some((at, value)) if now.duration_since(*at) < FRESH => return value.clone(),
                Some((at, _)) => *at = now,
                None => {
                    seen.insert(sid.to_string(), (now, None));
                }
            }
        }
        let live = sessions.get(sid).filter(|live| !live.exited())?;
        let conn = runners.get(&live.remote()?.runner)?;
        let value = match conn.features.iter().any(|f| f == FEATURE_CHANGES) {
            true => match runners.ask_within(&conn, Ask::Changes { sid: sid.to_string() }, OTHER_WAIT).await {
                Ok(Answer::Value { value }) => Some(value),
                _ => None,
            },
            false => None,
        };
        if let Some(entry) = self.seen.lock().unwrap_or_else(PoisonError::into_inner).get_mut(sid) {
            entry.1.clone_from(&value);
        }
        value
    }

    /// The files of `own` (terminal `sid`'s changes) that other agent cards of
    /// its tab change too. Empty when `sees_tab` says the viewer is not in it.
    pub async fn others(
        self: &Arc<Self>,
        runners: &Arc<Runners>,
        sessions: &Arc<Sessions>,
        board: &Value,
        sid: &str,
        own: &Value,
        sees_tab: impl Fn(&Value) -> bool,
    ) -> BTreeMap<String, Vec<Other>> {
        let mut out: BTreeMap<String, Vec<Other>> = BTreeMap::new();
        let Some(tab) = crate::board_view::tab_of_session(board, sid) else { return out };
        let tabs = board.get("orch").and_then(|o| o.get("tabs")).and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
        if !tabs.iter().find(|t| t.get("id").and_then(Value::as_str) == Some(tab.as_str())).is_some_and(&sees_tab) {
            return out;
        }
        let mine = files_of(own);
        if mine.is_empty() {
            return out;
        }
        let cards: Vec<(String, String, Option<String>)> = board
            .get("nodes")
            .and_then(Value::as_array)
            .map_or(&[][..], Vec::as_slice)
            .iter()
            .filter_map(|node| node.get("orch"))
            .filter(|orch| orch.get("kind").and_then(Value::as_str) == Some("terminal") && orch.get("tab").and_then(Value::as_str) == Some(tab.as_str()))
            .filter(|orch| orch.get("agent").and_then(Value::as_str) != Some("shell"))
            .filter_map(|orch| {
                let session = orch.get("session").and_then(Value::as_str).filter(|s| *s != sid)?;
                let name = orch.get("name").and_then(Value::as_str).unwrap_or(session);
                Some((session.to_string(), name.to_string(), orch.get("owner").and_then(Value::as_str).map(str::to_string)))
            })
            .collect();
        // Read side by side: one runner slow to answer holds up only its own card.
        let mut reading = tokio::task::JoinSet::new();
        for (n, (session, _, _)) in cards.iter().enumerate() {
            let (overlaps, runners, sessions, session) = (Arc::clone(self), Arc::clone(runners), Arc::clone(sessions), session.clone());
            reading.spawn(async move { (n, overlaps.changes_of(&runners, &sessions, &session).await) });
        }
        let mut read: Vec<Option<Value>> = vec![None; cards.len()];
        while let Some(done) = reading.join_next().await {
            if let Ok((n, value)) = done {
                read[n] = value;
            }
        }
        for ((_, name, owner), theirs) in cards.into_iter().zip(read) {
            let Some(theirs) = theirs else { continue };
            if !same_project(own, &theirs) {
                continue;
            }
            for path in mine.intersection(&files_of(&theirs)) {
                out.entry(path.clone()).or_default().push(Other { card: name.clone(), owner: owner.clone() });
            }
        }
        out
    }
}

/// The files a card changes: not committed, and committed on its branch since the base.
fn files_of(changes: &Value) -> BTreeSet<String> {
    let listed = |key: &str| changes.get(key).and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
    let open = listed("files").iter().filter_map(|f| f.get("path").and_then(Value::as_str));
    let committed = listed("branch_files").iter().filter_map(Value::as_str);
    open.chain(committed).map(str::to_string).collect()
}

/// Whether two cards work on one project: the same `origin`, or one cannot say.
fn same_project(a: &Value, b: &Value) -> bool {
    let repo = |v: &Value| v.get("repo").and_then(Value::as_str).map(str::to_string);
    match (repo(a), repo(b)) {
        (Some(a), Some(b)) => a == b,
        _ => true,
    }
}

/// The overlaps as the page and agents get them: `[{path, others: [{card, owner}]}]`, by path.
pub fn listed(others: &BTreeMap<String, Vec<Other>>) -> Value {
    Value::Array(others.iter().map(|(path, by)| json!({ "path": path, "others": by })).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cards_files_are_its_open_and_branch_files() {
        let changes = json!({ "files": [{ "path": "a.rs" }, { "path": "b.rs" }], "branch_files": ["b.rs", "c.rs"] });
        assert_eq!(files_of(&changes).into_iter().collect::<Vec<_>>(), ["a.rs", "b.rs", "c.rs"]);
        assert!(files_of(&json!({ "files": [] })).is_empty(), "an older runner says no branch files");
    }

    #[test]
    fn one_project_by_origin_or_when_one_cannot_say() {
        let at = |repo: Option<&str>| json!({ "repo": repo });
        assert!(same_project(&at(Some("kadimoff/nervis")), &at(Some("kadimoff/nervis"))));
        assert!(!same_project(&at(Some("kadimoff/nervis")), &at(Some("kadimoff/pitwall"))));
        assert!(same_project(&at(None), &at(Some("kadimoff/nervis"))));
        assert!(same_project(&json!({}), &json!({})));
    }
}
