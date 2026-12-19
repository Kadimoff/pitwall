//! How much another person's agents may write to an agent (D-021, T-187):
//! at most [`PER_HOUR`] messages an hour from one member's agents to one
//! terminal, and none at all to a card whose owner turned on «Mesaj qəbul
//! etmirəm» (`orch.quiet`). One's own agents are not limited.

use std::collections::{HashMap, VecDeque};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde_json::Value;

/// Messages one member's agents may send one terminal of another person's in an hour.
pub const PER_HOUR: usize = 30;
const WINDOW: Duration = Duration::from_secs(3600);

/// Why a message to another person's agent is refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// Its owner takes no messages from other people's agents there.
    Quiet,
    /// The hour's messages are used up; the next may go after this long.
    TooMany(Duration),
}

impl Refusal {
    /// What the agent is told, `card` naming the terminal.
    pub fn say(&self, card: &str) -> String {
        match self {
            Refusal::Quiet => format!("«{card}» takes no messages from other people's agents: its owner turned that off on the card"),
            Refusal::TooMany(after) => format!(
                "«{card}» belongs to someone else, and your team's agents sent it {PER_HOUR} messages in the last hour; the next may go in {} min",
                after.as_secs().div_ceil(60).max(1)
            ),
        }
    }
}

#[derive(Default)]
pub struct Limits {
    /// When each member's agents wrote to each terminal: (member, session).
    sent: Mutex<HashMap<(String, String), VecDeque<Instant>>>,
}

impl Limits {
    /// Whether `sender`'s agents may write to terminal `to` of `owner`'s now;
    /// counts the message when they may. One's own terminal is never limited.
    pub fn check(&self, board: Option<&Value>, sender: &str, to: &str, owner: &str) -> Result<(), Refusal> {
        if sender == owner {
            return Ok(());
        }
        if board.is_some_and(|board| quiet(board, to, owner)) {
            return Err(Refusal::Quiet);
        }
        let now = Instant::now();
        let mut sent = self.sent.lock().unwrap_or_else(PoisonError::into_inner);
        sent.retain(|_, times| {
            while times.front().is_some_and(|at| now.duration_since(*at) >= WINDOW) {
                times.pop_front();
            }
            !times.is_empty()
        });
        let times = sent.entry((sender.to_string(), to.to_string())).or_default();
        if times.len() >= PER_HOUR {
            let oldest = *times.front().expect("full");
            return Err(Refusal::TooMany(WINDOW.saturating_sub(now.duration_since(oldest))));
        }
        times.push_back(now);
        Ok(())
    }
}

/// Whether `owner` turned off other people's agents' messages to terminal
/// `sid`: a card of theirs with it has `orch.quiet`.
pub fn quiet(board: &Value, sid: &str, owner: &str) -> bool {
    board.get("nodes").and_then(Value::as_array).is_some_and(|nodes| {
        nodes.iter().filter_map(|node| node.get("orch")).any(|orch| {
            orch.get("session").and_then(Value::as_str) == Some(sid)
                && orch.get("owner").and_then(Value::as_str) == Some(owner)
                && orch.get("quiet").and_then(Value::as_bool) == Some(true)
        })
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn another_members_agents_send_one_terminal_thirty_an_hour() {
        let limits = Limits::default();
        for _ in 0..PER_HOUR {
            assert_eq!(limits.check(None, "besir", "s-k4", "k4"), Ok(()));
        }
        let refused = limits.check(None, "besir", "s-k4", "k4").unwrap_err();
        assert!(matches!(refused, Refusal::TooMany(after) if after > Duration::from_secs(3500)), "{refused:?}");
        assert!(refused.say("claude 1").contains("30 messages in the last hour"), "{}", refused.say("claude 1"));
        assert_eq!(limits.check(None, "omer", "s-k4", "k4"), Ok(()), "each member counts apart");
        assert_eq!(limits.check(None, "besir", "s-k4-2", "k4"), Ok(()), "and each terminal");
        for _ in 0..100 {
            assert_eq!(limits.check(None, "k4", "s-k4", "k4"), Ok(()), "one's own agents are not limited");
        }
    }

    #[test]
    fn a_quiet_card_takes_no_message_from_another_persons_agents() {
        let board = json!({ "nodes": [
            { "id": "a", "orch": { "kind": "terminal", "session": "s-k4", "owner": "k4", "quiet": true } },
            { "id": "b", "orch": { "kind": "terminal", "session": "s-b", "owner": "besir", "quiet": false } },
            { "id": "c", "orch": { "kind": "terminal", "session": "s-b", "owner": "omer", "quiet": true } },
        ] });
        let limits = Limits::default();
        assert_eq!(limits.check(Some(&board), "besir", "s-k4", "k4"), Err(Refusal::Quiet));
        assert_eq!(limits.check(Some(&board), "k4", "s-k4", "k4"), Ok(()), "the owner's own agents still write");
        assert_eq!(limits.check(Some(&board), "k4", "s-b", "besir"), Ok(()), "a card someone else made does not quiet it");
        assert!(Refusal::Quiet.say("claude 1").contains("takes no messages"));
    }
}
