//! The terminals this runner holds. They live as long as the runner, not
//! the socket: when the server goes away (a deploy restarts it), they keep
//! running and keep their recent output, and a new socket picks them up.
//!
//! Each terminal has one task, its pump, which alone sends its output to
//! the server, so frames for a terminal never overtake each other:
//!
//! - output goes into the history (the last [`HISTORY_BYTES`]) and, while
//!   there is a socket, out to the server;
//! - output that came while there was none is sent when the next socket is
//!   handed in ([`Terms::link`]), so a server that kept the session misses
//!   nothing;
//! - [`ToRunner::Replay`] sends the whole history as one frame, for a server
//!   that restarted and lost it;
//! - the exit goes out once, on the socket of the moment or the next one.

use std::collections::{BTreeMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use pitwall_proto::{HISTORY_BYTES, Held, MAX_SID_LEN, Program, Signal, ToServer, encode_frame};
use pitwall_pty::{Output, Session, Size, Spec};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

use crate::agents::Lookup;
use crate::worktree::{self, Git};

/// Terminals open at once, as on the server.
pub const MAX_SESSIONS: usize = 64;

/// How long to wait for the exit code once the terminal closes.
const EXIT_CODE_WAIT: Duration = Duration::from_millis(500);

/// How often to look for an ended process while its terminal stays open:
/// Windows keeps a pseudo console open after its process ends.
const EXIT_POLL: Duration = Duration::from_millis(500);

/// The current socket's outgoing queue.
pub type Link = mpsc::Sender<Message>;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn text(message: &ToServer) -> Message {
    Message::text(serde_json::to_string(message).expect("protocol messages serialize"))
}

enum Ctl {
    /// A new socket: send what it missed, then go live on it.
    Link(Link),
    Replay,
    Stop,
}

struct Meta {
    size: Size,
    /// `Some` once the process has ended; the code may be unknown.
    exit: Option<Option<u32>>,
}

pub struct Term {
    pub sid: String,
    agent: String,
    /// The `PITWALL_TOKEN` it was started with, for `Hello` after a reconnect.
    token: String,
    /// The folder it runs in: its worktree, or the folder it was opened in.
    folder: PathBuf,
    started_ms: u64,
    pid: Option<u32>,
    /// `None` once stopped: dropping the session ends the process.
    session: Mutex<Option<Session>>,
    meta: Mutex<Meta>,
    ctl: mpsc::UnboundedSender<Ctl>,
}

impl Term {
    pub fn pid(&self) -> Option<u32> {
        self.pid
    }

    /// The folder it runs in.
    pub fn folder(&self) -> &Path {
        &self.folder
    }

    pub fn write(&self, bytes: &[u8]) -> Result<(), String> {
        match &*lock(&self.session) {
            Some(session) => session.write(bytes).map_err(|err| err.to_string()),
            None => Err("the session has ended".into()),
        }
    }

    pub fn resize(&self, size: Size) -> Result<(), String> {
        lock(&self.meta).size = size;
        match &*lock(&self.session) {
            Some(session) => session.resize(size).map_err(|err| err.to_string()),
            None => Ok(()),
        }
    }

    pub fn signal(&self, signal: Signal) -> Result<(), String> {
        let signal = match signal {
            Signal::Interrupt => pitwall_pty::Signal::Interrupt,
            Signal::Stop => pitwall_pty::Signal::Stop,
            Signal::Continue => pitwall_pty::Signal::Continue,
        };
        match &*lock(&self.session) {
            Some(session) => session.signal(signal).map_err(|err| err.to_string()),
            None => Err("the session has ended".into()),
        }
    }

    fn held(&self) -> Held {
        let meta = lock(&self.meta);
        Held {
            sid: self.sid.clone(),
            agent: self.agent.clone(),
            pid: self.pid,
            cols: meta.size.cols,
            rows: meta.size.rows,
            started_ms: self.started_ms,
            exited: meta.exit.is_some(),
            code: meta.exit.flatten(),
            token: self.token.clone(),
        }
    }

    fn exit(&self) -> Option<Option<u32>> {
        lock(&self.meta).exit
    }

    fn try_exit_code(&self) -> Option<u32> {
        lock(&self.session).as_mut().and_then(Session::try_exit_code)
    }
}

/// What a `Start` asks for, checked.
#[derive(Debug, Clone)]
pub struct StartSpec {
    pub sid: String,
    pub agent: String,
    pub program: Program,
    pub cwd: String,
    pub size: Size,
    pub env: Vec<(String, String)>,
    pub worktree: Option<String>,
}

/// The runner's own choices for every terminal.
#[derive(Debug, Clone)]
pub struct Local {
    pub lookup: Lookup,
    /// The program for «Shell» terminals; `None`: the login shell.
    pub shell: Option<String>,
    pub home: Option<PathBuf>,
    /// Variables of the runner's environment the terminals do not get.
    pub env_remove: Vec<std::ffi::OsString>,
}

#[derive(Default)]
pub struct Terms {
    /// Locked after `starting` when both are needed.
    map: Mutex<BTreeMap<String, Arc<Term>>>,
    /// Sessions whose worktree is being made; `true` once a `Stop` came for one.
    starting: Mutex<BTreeMap<String, bool>>,
    /// The socket of the moment, handed to terminals started on it.
    link: Mutex<Option<Link>>,
}

impl Terms {
    pub fn get(&self, sid: &str) -> Option<Arc<Term>> {
        lock(&self.map).get(sid).cloned()
    }

    /// The terminals held, for `Hello`.
    pub fn held(&self) -> Vec<Held> {
        let terms: Vec<Arc<Term>> = lock(&self.map).values().cloned().collect();
        terms.iter().map(|term| term.held()).collect()
    }

    /// A new socket: every terminal sends what it missed, then goes live on it.
    pub fn link(&self, link: Link) {
        *lock(&self.link) = Some(link.clone());
        for term in lock(&self.map).values() {
            let _ = term.ctl.send(Ctl::Link(link.clone()));
        }
    }

    /// The socket is gone; output is only kept until the next one.
    pub fn unlink(&self) {
        *lock(&self.link) = None;
    }

    /// Starts a terminal, first making its worktree when it asks for one
    /// (git runs off the async threads: a first checkout can take a while).
    /// `Ok(None)`: a `Stop` came meanwhile, and nothing runs. On `Ok(Some)`
    /// the caller sends `Started`, then calls [`Terms::go_live`]. Needs a
    /// Tokio runtime.
    pub async fn open(&self, spec: StartSpec, local: &Local) -> Result<Option<Arc<Term>>, String> {
        if spec.sid.is_empty() || spec.sid.len() > MAX_SID_LEN {
            return Err(format!("session id must be 1 to {MAX_SID_LEN} bytes"));
        }
        {
            let mut starting = lock(&self.starting);
            if starting.contains_key(&spec.sid) || lock(&self.map).contains_key(&spec.sid) {
                return Err(format!("session {} already runs here", spec.sid));
            }
            starting.insert(spec.sid.clone(), false);
        }
        let prepared = match program(&spec.program, local) {
            Ok(program) => folder(&spec, local).await.map(|cwd| (program, cwd)),
            Err(err) => Err(err),
        };
        let mut starting = lock(&self.starting);
        let started = prepared.and_then(|(program, cwd)| self.spawn(&spec, program, cwd, local));
        let stopped = starting.remove(&spec.sid).unwrap_or(false);
        drop(starting);
        let term = started?;
        if stopped {
            self.stop(&spec.sid);
            return Ok(None);
        }
        Ok(Some(term))
    }

    fn spawn(&self, spec: &StartSpec, program: pitwall_pty::Program, cwd: PathBuf, local: &Local) -> Result<Arc<Term>, String> {
        let folder = cwd.clone();
        let pty_spec = Spec {
            program,
            cwd,
            size: spec.size,
            env_remove: local.env_remove.clone(),
            env: spec.env.iter().map(|(k, v)| (k.into(), v.into())).collect(),
        };
        let token = spec.env.iter().find(|(k, _)| k == "PITWALL_TOKEN").map(|(_, v)| v.clone()).unwrap_or_default();

        let mut map = lock(&self.map);
        if map.len() >= MAX_SESSIONS {
            return Err(format!("too many sessions on this computer (at most {MAX_SESSIONS}); close some first"));
        }
        let (session, output) = Session::spawn(&pty_spec).map_err(|err| err.to_string())?;
        let (ctl, ctl_rx) = mpsc::unbounded_channel();
        let term = Arc::new(Term {
            sid: spec.sid.clone(),
            agent: spec.agent.clone(),
            folder,
            token,
            started_ms: SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64),
            pid: session.pid(),
            session: Mutex::new(Some(session)),
            meta: Mutex::new(Meta { size: spec.size, exit: None }),
            ctl,
        });
        map.insert(spec.sid.clone(), Arc::clone(&term));
        drop(map);
        tokio::spawn(pump(Arc::clone(&term), output, ctl_rx));
        Ok(term)
    }

    /// After `Started` went out: the terminal's output follows it on the
    /// socket of the moment.
    pub fn go_live(&self, term: &Term) {
        if let Some(link) = lock(&self.link).clone() {
            let _ = term.ctl.send(Ctl::Link(link));
        }
    }

    /// Ends the process and forgets the terminal; one still being prepared
    /// is ended as soon as it starts. False if there is none.
    pub fn stop(&self, sid: &str) -> bool {
        let mut starting = lock(&self.starting);
        let removed = lock(&self.map).remove(sid);
        let Some(term) = removed else {
            return match starting.get_mut(sid) {
                Some(stopped) => {
                    *stopped = true;
                    true
                }
                None => false,
            };
        };
        drop(starting);
        let _ = term.ctl.send(Ctl::Stop);
        drop(lock(&term.session).take());
        true
    }

    pub fn replay(&self, sid: &str) -> bool {
        match self.get(sid) {
            Some(term) => term.ctl.send(Ctl::Replay).is_ok(),
            None => false,
        }
    }

    pub fn stop_all(&self) {
        let sids: Vec<String> = lock(&self.map).keys().cloned().collect();
        for sid in sids {
            self.stop(&sid);
        }
    }
}

/// The folder a terminal starts in: its worktree when it asks for one and
/// can have one, else `cwd` (the home folder when empty). Without git, or
/// outside a repository with a commit, the card opens in `cwd` itself: the
/// board asks every agent card for a worktree, and a folder that is not a
/// project yet must still open one (T-156).
async fn folder(spec: &StartSpec, local: &Local) -> Result<PathBuf, String> {
    let cwd = working_folder(&spec.cwd, local.home.as_deref())?;
    let Some(branch) = spec.worktree.clone() else { return Ok(cwd) };
    worktree::slug(&branch)?;
    let Ok(git) = Git::find(&local.lookup) else {
        without_worktree(&spec.sid, &spec.agent, &cwd, "git is not on this computer's PATH");
        return Ok(cwd);
    };
    let (sid, agent) = (spec.sid.clone(), spec.agent.clone());
    tokio::task::spawn_blocking(move || match worktree::usable(&git, &cwd) {
        Ok(()) => worktree::prepare(&git, &cwd, &branch),
        Err(why) => {
            without_worktree(&sid, &agent, &cwd, &why);
            Ok(cwd)
        }
    })
    .await
    .map_err(|err| format!("the runner failed: {err}"))?
}

fn without_worktree(sid: &str, agent: &str, cwd: &Path, why: &str) {
    crate::log(&format!("{sid} ({agent}) opens in {} without its own worktree: {why}", cwd.display()));
}

/// The folder a terminal starts in: `cwd`, or the home folder when empty.
fn working_folder(cwd: &str, home: Option<&Path>) -> Result<PathBuf, String> {
    let folder = if cwd.trim().is_empty() {
        home.ok_or("no folder given and this computer has no home folder")?.to_path_buf()
    } else {
        PathBuf::from(cwd)
    };
    if !folder.is_absolute() {
        return Err(format!("{cwd}: not an absolute path"));
    }
    if !folder.is_dir() {
        return Err(format!("{}: no such folder on this computer", folder.display()));
    }
    Ok(folder)
}

/// What the terminal runs, its program found on this computer.
fn program(program: &Program, local: &Local) -> Result<pitwall_pty::Program, String> {
    let (name, args): (&str, &[String]) = match program {
        Program::Shell => match &local.shell {
            Some(shell) => (shell.as_str(), &[]),
            None => return Ok(pitwall_pty::Program::Shell),
        },
        Program::Exec { argv } => match argv.split_first() {
            Some((name, args)) => (name.as_str(), args),
            None => return Err("empty command".into()),
        },
    };
    if args.iter().any(|a| a.contains('\0')) {
        return Err("an argument has a NUL byte".into());
    }
    let found = local
        .lookup
        .find(name)
        .ok_or_else(|| format!("{name}: not found on this computer's PATH"))?;
    Ok(pitwall_pty::Program::Exec {
        program: found.into_os_string(),
        args: args.iter().map(Into::into).collect(),
    })
}

/// The last [`HISTORY_BYTES`] of output, and how much there has been.
struct History {
    bytes: VecDeque<u8>,
    total: u64,
}

impl History {
    fn push(&mut self, chunk: &[u8]) {
        self.bytes.extend(chunk);
        let excess = self.bytes.len().saturating_sub(HISTORY_BYTES);
        self.bytes.drain(..excess);
        self.total += chunk.len() as u64;
    }

    /// Output since `from` (a total), as much as is still kept.
    fn since(&self, from: u64) -> Vec<u8> {
        let missed = usize::try_from(self.total.saturating_sub(from)).unwrap_or(usize::MAX);
        let start = self.bytes.len().saturating_sub(missed);
        self.bytes.range(start..).copied().collect()
    }
}

/// The terminal's one sender, until `Stop`.
async fn pump(term: Arc<Term>, mut output: Output, mut ctl: mpsc::UnboundedReceiver<Ctl>) {
    let mut history = History { bytes: VecDeque::new(), total: 0 };
    // Output up to this total went to a socket.
    let mut sent: u64 = 0;
    let mut link: Option<Link> = None;
    let mut open = true;
    let mut exit_sent = false;
    let mut poll = tokio::time::interval(EXIT_POLL);
    poll.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    loop {
        tokio::select! {
            // A `Stop` wins over output, so a stopped session reports no exit.
            biased;
            command = ctl.recv() => match command {
                Some(Ctl::Link(tx)) => {
                    let missed = history.since(sent);
                    let ok = missed.is_empty() || tx.send(Message::binary(encode_frame(&term.sid, &missed))).await.is_ok();
                    if ok {
                        sent = history.total;
                        link = Some(tx);
                    }
                }
                Some(Ctl::Replay) => {
                    if let Some(tx) = &link {
                        let all: Vec<u8> = history.bytes.iter().copied().collect();
                        if tx.send(Message::binary(encode_frame(&term.sid, &all))).await.is_ok() {
                            sent = history.total;
                        }
                    }
                }
                Some(Ctl::Stop) | None => break,
            },
            chunk = output.recv(), if open => match chunk {
                Some(chunk) => {
                    history.push(&chunk);
                    if let Some(tx) = &link {
                        if tx.send(Message::binary(encode_frame(&term.sid, &chunk))).await.is_ok() {
                            sent = history.total;
                        } else {
                            link = None;
                        }
                    }
                }
                None => {
                    open = false;
                    if term.exit().is_none() {
                        let code = exit_code(&term).await;
                        lock(&term.meta).exit = Some(code);
                    }
                }
            },
            _ = poll.tick(), if cfg!(windows) && open && term.exit().is_none() => {
                if let Some(code) = term.try_exit_code() {
                    // What the terminal printed last goes out before the exit.
                    while let Ok(chunk) = output.try_recv() {
                        history.push(&chunk);
                        if let Some(tx) = &link
                            && tx.send(Message::binary(encode_frame(&term.sid, &chunk))).await.is_ok()
                        {
                            sent = history.total;
                        }
                    }
                    lock(&term.meta).exit = Some(Some(code));
                }
            },
        }

        if !exit_sent
            && let (Some(code), Some(tx)) = (term.exit(), &link)
        {
            let exit = ToServer::Exit { sid: term.sid.clone(), code };
            exit_sent = tx.send(text(&exit)).await.is_ok();
        }
    }
}

/// The exit code once the terminal has closed; the process may take a
/// moment longer to be reaped.
async fn exit_code(term: &Term) -> Option<u32> {
    let deadline = tokio::time::Instant::now() + EXIT_CODE_WAIT;
    loop {
        if let Some(code) = term.try_exit_code() {
            return Some(code);
        }
        if tokio::time::Instant::now() >= deadline {
            return None;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(cwd: &Path, worktree: &str) -> StartSpec {
        StartSpec {
            sid: "s-1".into(),
            agent: "claude".into(),
            program: Program::Shell,
            cwd: cwd.to_str().unwrap().into(),
            size: Size { cols: 80, rows: 24 },
            env: Vec::new(),
            worktree: Some(worktree.into()),
        }
    }

    fn local(lookup: Lookup) -> Local {
        Local { lookup, shell: None, home: None, env_remove: Vec::new() }
    }

    #[tokio::test]
    async fn a_card_opens_in_its_folder_when_it_cannot_have_a_worktree() {
        let tmp = tempfile::tempdir().unwrap();
        let with_git = local(Lookup::from_env());

        let plain = tmp.path().join("plain");
        std::fs::create_dir(&plain).unwrap();
        assert_eq!(folder(&spec(&plain, "pitwall/kamil/x"), &with_git).await, Ok(plain.clone()));

        let fresh = tmp.path().join("fresh");
        std::fs::create_dir(&fresh).unwrap();
        let init = std::process::Command::new("git").args(["init", "-q"]).current_dir(&fresh).status().expect("the tests need git");
        assert!(init.success());
        assert_eq!(folder(&spec(&fresh, "pitwall/kamil/x"), &with_git).await, Ok(fresh.clone()));

        let no_git = local(Lookup::new(Some("/nonexistent".into()), Vec::new(), None));
        assert_eq!(folder(&spec(&plain, "pitwall/kamil/x"), &no_git).await, Ok(plain.clone()));

        // A branch the server must not ask for is still refused.
        assert!(folder(&spec(&plain, "main"), &with_git).await.unwrap_err().contains("must start with pitwall/"));
    }

    #[test]
    fn history_keeps_the_tail_and_knows_what_was_missed() {
        let mut history = History { bytes: VecDeque::new(), total: 0 };
        history.push(b"hello ");
        let sent = history.total;
        history.push(b"world");
        assert_eq!(history.since(sent), b"world");
        assert_eq!(history.since(0), b"hello world");
        assert_eq!(history.since(history.total), b"");

        let big = vec![b'x'; HISTORY_BYTES];
        history.push(&big);
        history.push(b"end");
        assert_eq!(history.bytes.len(), HISTORY_BYTES);
        assert!(history.since(0).ends_with(b"xxend"), "what was cut is gone");
        assert_eq!(history.since(0).len(), HISTORY_BYTES);
    }

    #[test]
    fn the_folder_must_exist_here() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(working_folder(dir.path().to_str().unwrap(), None).unwrap(), dir.path());
        assert_eq!(working_folder("", Some(dir.path())).unwrap(), dir.path());
        assert!(working_folder("relative", None).unwrap_err().contains("not an absolute path"));
        let missing = dir.path().join("missing");
        assert!(working_folder(missing.to_str().unwrap(), None).unwrap_err().contains("no such folder"));
    }

    #[test]
    fn programs_are_found_here() {
        let local = Local {
            lookup: Lookup::new(Some("/nonexistent".into()), Vec::new(), None),
            shell: None,
            home: None,
            env_remove: Vec::new(),
        };
        assert!(matches!(program(&Program::Shell, &local), Ok(pitwall_pty::Program::Shell)));
        let missing = program(&Program::Exec { argv: vec!["claude".into()] }, &local).unwrap_err();
        assert_eq!(missing, "claude: not found on this computer's PATH");
        assert_eq!(program(&Program::Exec { argv: vec![] }, &local).unwrap_err(), "empty command");
        let pwsh = Local { shell: Some("pwsh".into()), ..local };
        assert!(program(&Program::Shell, &pwsh).unwrap_err().starts_with("pwsh: not found"));
    }
}
