//! `pitwall-runner`: a team member's terminals for a Pitwall server.
//!
//! In server mode the board lives on the server, and every terminal runs on
//! the computer of the member who opened it. This program runs there: it
//! dials the server's `/ws/runner` with the member's token, opens the
//! terminals the server asks for on local pseudo-terminals, streams their
//! output, and keeps them through a dropped connection
//! (`docs/server-rejimi.md` §6–7, protocol in `pitwall-proto`).
//!
//! It also sets up the agent CLIs to reach the server's task tools
//! ([`connect`]), with the session token each terminal gets in
//! `PITWALL_TOKEN`.

pub mod agents;
pub mod bridge;
pub mod changes;
pub mod clone;
pub mod config;
pub mod connect;
pub mod fs;
pub mod link;
pub mod repo;
pub mod terms;
pub mod update;
pub mod worktree;

/// A line on the runner's stderr. Never give it a token.
pub fn log(message: &str) {
    eprintln!("pitwall-runner: {message}");
}
