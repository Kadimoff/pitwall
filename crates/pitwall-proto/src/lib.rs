//! Wire protocol between the Pitwall server and a runner (`docs/server-rejimi.md`).
//!
//! In server mode the board lives on the server, and every terminal runs on
//! the computer of the member who opened it. Each member runs `pitwall-runner`
//! there; it dials the server's WebSocket at [`PATH`] (with the member's token
//! as `Authorization: Bearer …`) and keeps that one socket open. Everything
//! about that member's terminals goes through it:
//!
//! - **Text frames** carry one JSON message each: [`ToServer`] from the
//!   runner, [`ToRunner`] from the server.
//! - **Binary frames** carry terminal bytes for one session, framed by
//!   [`encode_frame`] / [`decode_frame`]: output from the runner, typed input
//!   from the server.
//!
//! The runner keeps its terminals when the socket drops (a deploy restarts the
//! server): it dials again and lists them in [`ToServer::Hello`].

pub mod github;
pub mod github_login;

use serde::{Deserialize, Serialize};

/// Protocol version; a runner says it in [`ToServer::Hello`]. The server
/// refuses a runner with another major version, with a message to update.
pub const VERSION: u32 = 1;

/// Where runners connect, on the server's public address (`wss://…/ws/runner`).
pub const PATH: &str = "/ws/runner";

/// Output a runner keeps per session, to replay after the server restarts.
pub const HISTORY_BYTES: usize = 512 * 1024;

/// Longest session id a binary frame can carry.
pub const MAX_SID_LEN: usize = u8::MAX as usize;

/// What a session runs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Program {
    /// The member's login shell (on Windows: `%COMSPEC%`, or PowerShell if the runner prefers).
    Shell,
    /// A program looked up on the runner's `PATH`, with its arguments.
    Exec { argv: Vec<String> },
}

/// Signals for the job in a terminal's foreground.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Signal {
    Interrupt,
    Stop,
    Continue,
}

/// A session the runner still holds, listed in [`ToServer::Hello`] after a reconnect.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Held {
    pub sid: String,
    /// The catalog id it was started as (`claude`, `shell`, …).
    pub agent: String,
    pub pid: Option<u32>,
    pub cols: u16,
    pub rows: u16,
    /// Start time, milliseconds since the Unix epoch.
    pub started_ms: u64,
    /// The process has ended; `code` may still be unknown.
    pub exited: bool,
    pub code: Option<u32>,
    /// The `PITWALL_TOKEN` it was started with, so a restarted server knows
    /// the session's agent again. The server takes it only for this
    /// runner's own member, and only in its own format (`pitwall_s_…`).
    pub token: String,
}

/// A question the server asks the runner about the member's computer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Ask {
    /// The folders in `path` (absolute; empty: the member's home), for the
    /// folder picker. Answered with [`Answer::Dirs`].
    Dirs { path: String },
    /// Entries of `path` (relative) inside the project folder `root`, for the
    /// Files panel. Answered with [`Answer::Value`] in the shape of the local
    /// `GET /api/fs/list`: `{path, entries, truncated}`.
    List { root: String, path: String },
    /// A file `path` (relative) inside `root`. Answered with [`Answer::Value`]
    /// in the shape of `GET /api/fs/read`: `{path, size, text, truncated, binary}`.
    Read { root: String, path: String },
    /// `git clone` `repo` (its `branch`, else its default) into `path`, a
    /// folder under the member's home that is not there yet or is empty
    /// (D-020, T-167). A runner that has it says [`FEATURE_CLONE`] in its
    /// hello. Answered with [`Answer::Value`] `{path, cloned}`: `cloned` is
    /// false when `path` already holds a clone of `repo`.
    Clone {
        repo: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        branch: Option<String>,
        path: String,
    },
    /// What terminal `sid` changed in its folder (D-020, T-171): its branch,
    /// how far it is from the branch it came from, the files changed and not
    /// committed, and its own commits. A runner that has it says
    /// [`FEATURE_CHANGES`] in its hello. Answered with [`Answer::Value`]
    /// `{path, branch, head, base, files, files_truncated, commits}`.
    Changes { sid: String },
    /// The GitHub panel (D-023, D-025): `gh` on the member's own computer,
    /// with their own login. A runner that has `gh` says [`FEATURE_GITHUB`] in its
    /// hello. Answered with [`Answer::Value`] as [`github::answer`] shapes it.
    Github { query: github::Query },
    /// The git state of the member's own clone `root` (absolute), for a repo
    /// card on the board (D-024): its branch, how far it is from its
    /// upstream, the files changed and not committed, and its last commits.
    /// The server takes `root` from the folder the member set for the
    /// workspace's repo, never from the page. A runner that has it says
    /// [`FEATURE_REPO`] in its hello. Answered with [`Answer::Value`] in the
    /// shape of [`Ask::Changes`]' answer, plus `recent`: its last commits.
    Repo { root: String },
}

/// In [`ToServer::Hello`]`.features`: the runner answers [`Ask::Clone`].
pub const FEATURE_CLONE: &str = "clone";

/// In [`ToServer::Hello`]`.features`: the runner answers [`Ask::Changes`].
pub const FEATURE_CHANGES: &str = "changes";

/// In [`ToServer::Hello`]`.features`: the runner has `gh` and answers [`Ask::Github`].
pub const FEATURE_GITHUB: &str = "github";

/// In [`ToServer::Hello`]`.features`: the runner signs in to GitHub from the
/// board ([`github::Query::Login`]) and says itself when it has no `gh` (D-025).
pub const FEATURE_GITHUB_LOGIN: &str = "github_login";

/// In [`ToServer::Hello`]`.features`: the runner answers [`Ask::Repo`] (D-024).
pub const FEATURE_REPO: &str = "repo";

/// Whether `repo` is a repository address the runner clones: `https://`,
/// `http://`, `ssh://`, `git://` or `file://` URLs, `user@host:path`, or an
/// absolute local path. Never an option (`-…`) or a `transport::address`
/// (git's `ext::` runs commands).
pub fn valid_repo(repo: &str) -> Result<(), String> {
    let bad = |why: &str| Err(format!("{repo:?} is not a repository address: {why}"));
    if repo.is_empty() || repo.len() > 500 {
        return bad("1 to 500 characters");
    }
    if repo.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return bad("no spaces or control characters");
    }
    if repo.starts_with('-') {
        return bad("it may not start with -");
    }
    if repo.contains("::") {
        return bad("transport::address is not taken");
    }
    let lower = repo.to_ascii_lowercase();
    if ["https://", "http://", "ssh://", "git://", "file://"].iter().any(|scheme| lower.starts_with(scheme)) {
        let rest = &repo[repo.find("://").map_or(0, |i| i + 3)..];
        return if rest.is_empty() { bad("nothing after the scheme") } else { Ok(()) };
    }
    if repo.starts_with('/') || is_windows_absolute(repo) {
        return Ok(());
    }
    // scp-like: user@host:path
    if let Some((user_host, path)) = repo.split_once(':')
        && let Some((user, host)) = user_host.split_once('@')
        && !user.is_empty()
        && !host.is_empty()
        && !path.is_empty()
        && user_host.chars().all(|c| c.is_ascii_alphanumeric() || "._-@".contains(c))
    {
        return Ok(());
    }
    bad("use https://…, ssh://…, git@host:path or an absolute path")
}

fn is_windows_absolute(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() > 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && (bytes[2] == b'\\' || bytes[2] == b'/')
}

/// Whether `branch` is a branch name the runner clones: letters, digits and
/// `/ . _ -`, not starting with `-` or `.`, at most 100.
pub fn valid_branch(branch: &str) -> Result<(), String> {
    let ok = !branch.is_empty()
        && branch.len() <= 100
        && !branch.starts_with(['-', '.', '/'])
        && !branch.ends_with(['/', '.'])
        && !branch.contains("..")
        && !branch.contains("//")
        && branch.bytes().all(|b| b.is_ascii_alphanumeric() || b"/._-".contains(&b));
    if ok { Ok(()) } else { Err(format!("{branch:?} is not a branch name")) }
}

/// A folder in [`Answer::Dirs`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Dir {
    pub name: String,
    /// Absolute path on the member's computer.
    pub path: String,
    /// Has a `.git` entry: worth showing as a project.
    pub git: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Answer {
    Dirs {
        /// The folder listed, absolute.
        path: String,
        /// Its parent; `None` at a root.
        parent: Option<String>,
        dirs: Vec<Dir>,
        /// Only the first entries were listed.
        truncated: bool,
    },
    Value { value: serde_json::Value },
    /// The runner could not answer (no such folder, outside the root, …).
    Error { message: String },
}

/// Runner → server, one per text frame.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum ToServer {
    /// The first message on every connection.
    Hello {
        proto: u32,
        /// The computer's name, shown on the board; with the member's name it
        /// identifies the runner (`besir/laptop`).
        host: String,
        /// `linux`, `windows`, `macos`, …
        os: String,
        /// The member's home folder, where the folder picker starts.
        home: String,
        /// Catalog ids whose CLI the runner found on its `PATH` (`claude`, `codex`, …).
        agents: Vec<String>,
        /// Sessions it still holds from before the socket dropped.
        sessions: Vec<Held>,
        /// What it can do beyond protocol 1 ([`FEATURE_CLONE`]); an older runner sends none.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        features: Vec<String>,
    },
    /// [`ToRunner::Start`] worked.
    Started { sid: String, pid: Option<u32> },
    /// [`ToRunner::Start`] failed; the session does not exist on the runner.
    Failed { sid: String, error: String },
    /// The process ended. The runner keeps the session (and its history)
    /// until [`ToRunner::Stop`].
    Exit { sid: String, code: Option<u32> },
    /// The answer to [`ToRunner::Ask`] number `req`.
    Answer { req: u64, answer: Answer },
}

/// Server → runner, one per text frame.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum ToRunner {
    /// The answer to [`ToServer::Hello`]: whose runner this is.
    Welcome {
        member: String,
        /// `member/host`.
        runner: String,
    },
    /// Refused (bad version, unknown token …); the server closes the socket next.
    Refused { reason: String },
    /// Start a session. The runner answers [`ToServer::Started`] or [`ToServer::Failed`].
    Start {
        sid: String,
        /// The catalog id (`shell` for [`Program::Shell`]).
        agent: String,
        program: Program,
        /// Absolute folder on the member's computer.
        cwd: String,
        cols: u16,
        rows: u16,
        /// Set for the process, after the runner's own environment:
        /// `PITWALL_SESSION`, `PITWALL_TOKEN` (this session's MCP token),
        /// `PITWALL_URL` (the server's `/mcp`).
        env: Vec<(String, String)>,
        /// Run in a git worktree of `cwd` on this branch, made if missing (T-147).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        worktree: Option<String>,
    },
    Resize { sid: String, cols: u16, rows: u16 },
    Signal { sid: String, signal: Signal },
    /// End the process if it runs, and forget the session.
    Stop { sid: String },
    /// Send the session's kept output as one binary frame. The server asks
    /// for it only for sessions it did not know (it restarted).
    Replay { sid: String },
    /// A question about the member's computer; answered with [`ToServer::Answer`].
    Ask { req: u64, ask: Ask },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FrameError {
    Empty,
    /// The id is longer than the frame.
    Short,
    NotUtf8,
}

impl std::fmt::Display for FrameError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Empty => "empty frame",
            Self::Short => "frame shorter than its session id",
            Self::NotUtf8 => "session id is not UTF-8",
        })
    }
}

impl std::error::Error for FrameError {}

/// A binary frame for session `sid`: one byte with the id's length, the id,
/// then the terminal bytes.
///
/// # Panics
/// If `sid` is longer than [`MAX_SID_LEN`] bytes; the server makes short ids.
pub fn encode_frame(sid: &str, payload: &[u8]) -> Vec<u8> {
    let len = u8::try_from(sid.len()).expect("session id longer than 255 bytes");
    let mut frame = Vec::with_capacity(1 + sid.len() + payload.len());
    frame.push(len);
    frame.extend_from_slice(sid.as_bytes());
    frame.extend_from_slice(payload);
    frame
}

/// The session id and the terminal bytes of a binary frame.
pub fn decode_frame(frame: &[u8]) -> Result<(&str, &[u8]), FrameError> {
    let (&len, rest) = frame.split_first().ok_or(FrameError::Empty)?;
    let len = usize::from(len);
    if rest.len() < len {
        return Err(FrameError::Short);
    }
    let (sid, payload) = rest.split_at(len);
    let sid = std::str::from_utf8(sid).map_err(|_| FrameError::NotUtf8)?;
    Ok((sid, payload))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_plain_repository_addresses_and_branch_names_are_cloned() {
        for ok in [
            "https://github.com/Kadimoff/pitwall.git",
            "ssh://git@github.com/Kadimoff/pitwall",
            "git@github.com:Kadimoff/pitwall.git",
            "file:///srv/git/app.git",
            "/home/k4/repos/app.git",
            "C:\\code\\app",
        ] {
            assert!(valid_repo(ok).is_ok(), "{ok}");
        }
        for bad in ["", "-uhttps://x", "ext::sh -c touch% /tmp/pwned", "fd::17", "https://", "app", "../app", "git@:x", "https://x y", "a\nb"] {
            assert!(valid_repo(bad).is_err(), "{bad}");
        }
        for ok in ["main", "release/1.2", "feature_x-y"] {
            assert!(valid_branch(ok).is_ok(), "{ok}");
        }
        for bad in ["", "-b", ".x", "a..b", "a b", "x/", "a//b", "a;b"] {
            assert!(valid_branch(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn an_older_runner_says_hello_without_features() {
        let hello: ToServer = serde_json::from_value(json!({ "t": "hello", "proto": 1, "host": "h", "os": "linux", "home": "/home/me", "agents": [], "sessions": [] })).unwrap();
        assert!(matches!(hello, ToServer::Hello { ref features, .. } if features.is_empty()));
        let ask: ToRunner = serde_json::from_value(json!({ "t": "ask", "req": 3, "ask": { "kind": "clone", "repo": "/r.git", "path": "/home/me/r" } })).unwrap();
        assert_eq!(ask, ToRunner::Ask { req: 3, ask: Ask::Clone { repo: "/r.git".into(), branch: None, path: "/home/me/r".into() } });
    }

    #[test]
    fn a_repo_card_asks_for_the_git_state_of_a_folder() {
        let ask = ToRunner::Ask { req: 4, ask: Ask::Repo { root: "/home/me/nervis".into() } };
        let sent = serde_json::to_value(&ask).unwrap();
        assert_eq!(sent, json!({ "t": "ask", "req": 4, "ask": { "kind": "repo", "root": "/home/me/nervis" } }));
        assert_eq!(serde_json::from_value::<ToRunner>(sent).unwrap(), ask);
        assert_eq!(FEATURE_REPO, "repo");
    }

    #[test]
    fn a_frame_carries_its_session_and_bytes() {
        let frame = encode_frame("19b3-4", b"ls\r");
        assert_eq!(frame[0], 6);
        assert_eq!(decode_frame(&frame), Ok(("19b3-4", &b"ls\r"[..])));
        assert_eq!(decode_frame(&encode_frame("s", b"")), Ok(("s", &b""[..])));
    }

    #[test]
    fn broken_frames_are_refused() {
        assert_eq!(decode_frame(&[]), Err(FrameError::Empty));
        assert_eq!(decode_frame(&[5, b'a', b'b']), Err(FrameError::Short));
        assert_eq!(decode_frame(&[1, 0xff, b'x']), Err(FrameError::NotUtf8));
    }

    #[test]
    fn messages_are_tagged_json() {
        let start = ToRunner::Start {
            sid: "a-1".into(),
            agent: "claude".into(),
            program: Program::Exec { argv: vec!["claude".into()] },
            cwd: "/home/besir/app".into(),
            cols: 120,
            rows: 40,
            env: vec![("PITWALL_SESSION".into(), "a-1".into())],
            worktree: None,
        };
        let text = serde_json::to_value(&start).unwrap();
        assert_eq!(
            text,
            json!({
                "t": "start", "sid": "a-1", "agent": "claude",
                "program": {"kind": "exec", "argv": ["claude"]},
                "cwd": "/home/besir/app", "cols": 120, "rows": 40,
                "env": [["PITWALL_SESSION", "a-1"]],
            })
        );
        assert_eq!(serde_json::from_value::<ToRunner>(text).unwrap(), start);

        let hello: ToServer = serde_json::from_value(json!({
            "t": "hello", "proto": 1, "host": "laptop", "os": "windows", "home": "C:\\Users\\besir",
            "agents": ["claude", "codex"], "sessions": [],
        }))
        .unwrap();
        assert!(matches!(hello, ToServer::Hello { proto: 1, .. }));

        let answer = ToServer::Answer { req: 7, answer: Answer::Error { message: "no such folder".into() } };
        assert_eq!(
            serde_json::to_value(&answer).unwrap(),
            json!({"t": "answer", "req": 7, "answer": {"kind": "error", "message": "no such folder"}})
        );
        let shell = serde_json::to_value(Program::Shell).unwrap();
        assert_eq!(shell, json!({"kind": "shell"}));
    }
}
