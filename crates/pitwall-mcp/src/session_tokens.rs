//! Session tokens (server mode, `docs/server-rejimi.md` §6): each terminal
//! a member's runner starts gets a token of its own, `pitwall_s_<64 hex>`,
//! in `PITWALL_TOKEN`. It names the agent `<agent>@<member>` (root's agents
//! go by `<agent>`) and the terminal it runs in, so the board tools know the
//! caller's card without a header. The server keeps the tokens in memory
//! only; after a restart the runner hands each one back (`Held.token`).

use std::io;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use crate::agents::{Agent, constant_time_eq};

/// Every session token starts with this.
pub const SESSION_TOKEN_PREFIX: &str = "pitwall_s_";

/// Hex digits after the prefix: 32 random bytes.
const HEX_LEN: usize = 64;

/// Whether `token` is in the session token format.
pub fn is_session_token(token: &str) -> bool {
    token
        .strip_prefix(SESSION_TOKEN_PREFIX)
        .is_some_and(|hex| hex.len() == HEX_LEN && hex.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
}

/// The task name of `agent` (`claude`) started by `member`: `claude@besir`,
/// or `claude` for root.
pub fn member_agent(agent: &str, member: &str, is_root: bool) -> String {
    if is_root { agent.to_string() } else { format!("{agent}@{member}") }
}

struct Entry {
    token: String,
    agent: Agent,
    member: String,
    session: String,
}

/// The session tokens in force. Clones share them. Its `Debug` output never
/// shows a token.
#[derive(Clone, Default)]
pub struct SessionTokens(Arc<Mutex<Vec<Entry>>>);

impl std::fmt::Debug for SessionTokens {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SessionTokens").field("count", &self.lock().len()).finish()
    }
}

impl SessionTokens {
    fn lock(&self) -> MutexGuard<'_, Vec<Entry>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A fresh token for `agent`, working in `session`, which `member` started.
    pub fn issue(&self, agent: Agent, member: &str, session: &str) -> io::Result<String> {
        let mut bytes = [0u8; 32];
        getrandom::fill(&mut bytes).map_err(io::Error::other)?;
        let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        let token = format!("{SESSION_TOKEN_PREFIX}{hex}");
        self.lock().push(Entry {
            token: token.clone(),
            agent,
            member: member.into(),
            session: session.into(),
        });
        Ok(token)
    }

    /// Takes back a token a runner kept for `session` (the server restarted).
    /// Refused when it is not in the token format or another session, or
    /// another member, holds it; true if it is (now) this session's.
    pub fn restore(&self, token: &str, agent: Agent, member: &str, session: &str) -> bool {
        if !is_session_token(token) {
            return false;
        }
        let mut entries = self.lock();
        if let Some(held) = entries.iter().find(|e| constant_time_eq(e.token.as_bytes(), token.as_bytes())) {
            return held.member == member && held.session == session;
        }
        entries.push(Entry {
            token: token.into(),
            agent,
            member: member.into(),
            session: session.into(),
        });
        true
    }

    /// The agent holding `token`, and its terminal. Compares against every
    /// token in constant time.
    pub fn authenticate(&self, token: &str) -> Option<(Agent, String)> {
        let entries = self.lock();
        let mut found = None;
        for entry in entries.iter() {
            if constant_time_eq(entry.token.as_bytes(), token.as_bytes()) {
                found = Some((entry.agent.clone(), entry.session.clone()));
            }
        }
        found
    }

    /// Ends the token of `session` (it was stopped).
    pub fn revoke_session(&self, session: &str) {
        self.lock().retain(|entry| entry.session != session);
    }

    /// Ends every token of `member`'s terminals (they left the team).
    pub fn revoke_member(&self, member: &str) {
        self.lock().retain(|entry| entry.member != member);
    }

    /// How many tokens are in force.
    pub fn len(&self) -> usize {
        self.lock().len()
    }

    pub fn is_empty(&self) -> bool {
        self.lock().is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pitwall_core::Role;

    fn claude(name: &str) -> Agent {
        Agent {
            name: name.into(),
            roles: vec![Role::Backend],
        }
    }

    #[test]
    fn a_token_names_its_agent_and_terminal() {
        let tokens = SessionTokens::default();
        let token = tokens.issue(claude("claude@besir"), "besir", "a-1").unwrap();
        assert!(is_session_token(&token), "{token}");
        let (agent, session) = tokens.authenticate(&token).unwrap();
        assert_eq!((agent.name.as_str(), session.as_str()), ("claude@besir", "a-1"));
        assert!(tokens.authenticate("pitwall_s_nope").is_none());
        tokens.revoke_session("a-1");
        assert!(tokens.authenticate(&token).is_none());
        assert!(tokens.is_empty());
    }

    #[test]
    fn a_kept_token_comes_back_only_for_its_own_member_and_terminal() {
        let tokens = SessionTokens::default();
        let token = format!("{SESSION_TOKEN_PREFIX}{}", "ab".repeat(32));
        assert!(!tokens.restore("pitwall_m_0123", claude("claude@besir"), "besir", "a-1"), "a member token is not a session token");
        assert!(!tokens.restore(&format!("{SESSION_TOKEN_PREFIX}{}", "AB".repeat(32)), claude("x"), "besir", "a-1"));
        assert!(tokens.restore(&token, claude("claude@besir"), "besir", "a-1"));
        assert!(tokens.restore(&token, claude("claude@besir"), "besir", "a-1"), "again: the same");
        assert!(!tokens.restore(&token, claude("claude@omer"), "omer", "b-1"), "another member cannot take it");
        assert_eq!(tokens.authenticate(&token).unwrap().0.name, "claude@besir");
        tokens.revoke_member("besir");
        assert!(tokens.authenticate(&token).is_none());
    }

    #[test]
    fn root_agents_keep_their_plain_name() {
        assert_eq!(member_agent("claude", "besir", false), "claude@besir");
        assert_eq!(member_agent("claude", "k4", true), "claude");
    }
}
