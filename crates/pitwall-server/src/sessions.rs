//! Terminal sessions that outlive the browser page.
//!
//! Each session runs until it exits or is deleted. Its recent output is kept,
//! so a page that comes back (after a refresh, or in another tab) sees the
//! screen it left. Any number of sockets may watch a session. Its process
//! finds its own id in `PITWALL_SESSION` (and, here, `ORCH_SESSION`, the old
//! name that agent configs from before the rename read), for the board tools.
//!
//! A session runs in one of two places, behind the same [`Live`]:
//! - **local**: on a PTY of this server (local mode), or, where the person
//!   wants terminals to outlive the server, in a tmux of its own (`tmux.rs`);
//! - **remote**: on a member's runner (server mode, `runners.rs`). Input,
//!   resizes, signals and stops go to the runner through whichever socket
//!   it has now ([`Wire`]); its output and exit come back to [`Live::feed`]
//!   and [`Live::finish`]. While the runner is away the session stays,
//!   `online: false`, and typing into it fails.

use std::collections::{BTreeMap, VecDeque};
use std::num::NonZeroU16;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use pitwall_proto::ToRunner;
use pitwall_pty::{Output, Session, Signal, Size, Spec};
use serde::Serialize;
use tokio::sync::broadcast;

use crate::tmux::{self, Kept, Tmux};

/// Output kept per session for pages that attach later.
pub const HISTORY_BYTES: usize = 512 * 1024;

/// A session that printed within this window counts as running, not idle.
const ACTIVE_WINDOW: Duration = Duration::from_millis(2500);

/// Events queued per watcher before it falls behind and is dropped.
const EVENT_BUFFER: usize = 1024;

/// How long to wait for the exit code once the terminal closes.
const EXIT_CODE_WAIT: Duration = Duration::from_millis(500);

/// Sessions running at once (in server mode: per member), so a stuck page
/// cannot start processes forever.
pub const MAX_SESSIONS: usize = 64;

/// How long after a runner came back its replayed output may still arrive
/// (see [`Live::await_replay`]).
const REPLAY_WINDOW: Duration = Duration::from_secs(5);

/// What a terminal's screen starts over from: a full reset.
const RESET: &[u8] = b"\x1bc";

#[derive(Debug, Clone)]
pub enum Event {
    Data(Bytes),
    /// The whole history again, in place of what came before (a runner's
    /// replay after the server restarted): a watcher starts its screen over.
    Reset(Bytes),
    Exit(Option<u32>),
}

impl Event {
    /// The bytes to send a watching terminal for this event; none for an exit.
    pub fn bytes(&self) -> Option<Bytes> {
        match self {
            Self::Data(bytes) => Some(bytes.clone()),
            Self::Reset(bytes) => Some([RESET, bytes].concat().into()),
            Self::Exit(_) => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Running,
    Idle,
    Exited,
}

/// Whether a terminal's CLI has the board tools (S-46): it has talked to
/// `/mcp` since it started.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Tools {
    Yes,
    /// Started a moment ago: a CLI asks `/mcp` for its tools as it starts.
    Waiting,
    No,
    /// The server has no `/mcp` (no task folder).
    Off,
}

#[derive(Debug, Clone, Serialize)]
pub struct Info {
    pub id: String,
    pub agent: String,
    pub pid: Option<u32>,
    pub status: Status,
    pub exit_code: Option<u32>,
    /// Started with the agent's flag for running without asking.
    pub yolo: bool,
    /// Started to continue the agent's last conversation.
    pub resumed: bool,
    /// A GitHub terminal (D-022); left out when not.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub github: bool,
    /// Start time, milliseconds since the Unix epoch.
    pub started_ms: u64,
    /// Milliseconds since the last output.
    pub quiet_ms: u64,
    /// Whether it has the board tools; `/api/sessions` fills it in.
    pub tools: Tools,
    /// From an earlier run of the server (`tmux.rs`): whether its CLI has the
    /// board tools was known to that run only.
    #[serde(skip)]
    pub adopted: bool,
    /// Server mode: the member who started it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
    /// Server mode: the runner it runs on (`besir/laptop`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runner: Option<String>,
    /// Server mode: that runner's computer.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    /// Server mode: whether its runner is connected now.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub online: Option<bool>,
}

struct State {
    history: VecDeque<u8>,
    /// The terminal's size now, to replay `history` onto a screen.
    size: Size,
    last_output: Instant,
    /// `Some` once the process has ended; the code may be unknown.
    exit: Option<Option<u32>>,
}

/// How a session was asked to start, beyond its program.
#[derive(Debug, Clone, Copy, Default)]
pub struct Flags {
    pub yolo: bool,
    pub resumed: bool,
    /// A GitHub terminal (D-022): on its owner's own computer, with their GitHub sign-in.
    pub github: bool,
}

/// How remote sessions reach their runner: through whichever socket it has
/// now. `runners.rs` implements it.
pub trait Wire: Send + Sync {
    /// Whether the runner is connected.
    fn online(&self, runner: &str) -> bool;
    /// Sends a message; fails while the runner is away or not keeping up.
    /// A [`ToRunner::Stop`] for a runner that is away goes out when it is back.
    fn send(&self, runner: &str, message: ToRunner) -> Result<(), String>;
    /// Typed input for session `sid`.
    fn input(&self, runner: &str, sid: &str, bytes: &[u8]) -> Result<(), String>;
}

/// Where a remote session runs.
pub struct Remote {
    /// The member who started it.
    pub owner: String,
    /// `member/host`.
    pub runner: String,
    pub host: String,
    /// The folder it was started in, on the member's computer.
    pub cwd: String,
    /// The runner is on Windows: no stop or continue signals there.
    pub windows: bool,
    wire: Weak<dyn Wire>,
    /// While a replay may still come (see [`Live::await_replay`]): the
    /// output since the runner came back, and until when.
    replay: Mutex<Option<(Vec<u8>, Instant)>>,
}

impl Remote {
    pub fn new(owner: String, runner: String, host: String, cwd: String, windows: bool, wire: Weak<dyn Wire>) -> Self {
        Self { owner, runner, host, cwd, windows, wire, replay: Mutex::new(None) }
    }

    fn send(&self, message: ToRunner) -> Result<(), String> {
        let wire = self.wire.upgrade().ok_or("the server is stopping")?;
        wire.send(&self.runner, message)
    }
}

enum Backend {
    /// `None` once stopped: dropping the session ends the process.
    Local(Mutex<Option<Session>>),
    Kept(Kept),
    Remote(Remote),
}

pub struct Live {
    pub id: String,
    pub agent: String,
    pub flags: Flags,
    started_ms: u64,
    pid: Option<u32>,
    adopted: bool,
    backend: Backend,
    state: Mutex<State>,
    events: broadcast::Sender<Event>,
}

/// Recent output, whether the process has ended, and a feed of what comes
/// next, taken together so nothing falls between them.
pub struct Attached {
    pub history: Vec<u8>,
    pub exit: Option<Option<u32>>,
    pub events: broadcast::Receiver<Event>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn to_proto(signal: Signal) -> pitwall_proto::Signal {
    match signal {
        Signal::Interrupt => pitwall_proto::Signal::Interrupt,
        Signal::Stop => pitwall_proto::Signal::Stop,
        Signal::Continue => pitwall_proto::Signal::Continue,
    }
}

/// What a runner that is away answers.
const AWAY: &str = "the runner of this terminal is not connected";

impl Live {
    fn new(id: String, agent: String, flags: Flags, started_ms: u64, pid: Option<u32>, size: Size, backend: Backend) -> Self {
        let (events, _) = broadcast::channel(EVENT_BUFFER);
        Self {
            id,
            agent,
            flags,
            started_ms,
            pid,
            adopted: false,
            backend,
            state: Mutex::new(State {
                history: VecDeque::new(),
                size,
                last_output: Instant::now(),
                exit: None,
            }),
            events,
        }
    }

    pub fn info(&self) -> Info {
        let state = lock(&self.state);
        let quiet = state.last_output.elapsed();
        let status = match state.exit {
            Some(_) => Status::Exited,
            None if quiet < ACTIVE_WINDOW => Status::Running,
            None => Status::Idle,
        };
        let remote = self.remote();
        Info {
            id: self.id.clone(),
            agent: self.agent.clone(),
            adopted: self.adopted,
            pid: self.pid,
            status,
            exit_code: state.exit.flatten(),
            yolo: self.flags.yolo,
            resumed: self.flags.resumed,
            github: self.flags.github,
            started_ms: self.started_ms,
            quiet_ms: quiet.as_millis() as u64,
            tools: Tools::Off,
            owner: remote.map(|r| r.owner.clone()),
            runner: remote.map(|r| r.runner.clone()),
            host: remote.map(|r| r.host.clone()),
            online: remote.map(|_| self.online()),
        }
    }

    /// Where it runs, if on a runner.
    pub fn remote(&self) -> Option<&Remote> {
        match &self.backend {
            Backend::Remote(remote) => Some(remote),
            Backend::Local(_) | Backend::Kept(_) => None,
        }
    }

    /// The member who started it; `None` for a local session.
    pub fn owner(&self) -> Option<&str> {
        self.remote().map(|r| r.owner.as_str())
    }

    /// Whether its process can be reached now: always for a local session.
    pub fn online(&self) -> bool {
        match &self.backend {
            Backend::Local(_) | Backend::Kept(_) => true,
            Backend::Remote(remote) => remote.wire.upgrade().is_some_and(|wire| wire.online(&remote.runner)),
        }
    }

    pub fn attach(&self) -> Attached {
        let state = lock(&self.state);
        Attached {
            history: state.history.iter().copied().collect(),
            exit: state.exit,
            events: self.events.subscribe(),
        }
    }

    /// Typed input. Fails once the process has ended, or while its runner is away.
    pub fn write(&self, bytes: impl Into<Vec<u8>>) -> Result<(), String> {
        match &self.backend {
            Backend::Local(session) => match &*lock(session) {
                Some(session) => session.write(bytes).map_err(|err| err.to_string()),
                None => Err("the session has ended".into()),
            },
            Backend::Kept(_) if self.exited() => Err("the session has ended".into()),
            Backend::Kept(kept) => {
                let bytes = bytes.into();
                if tmux::is_reply(&bytes) { Ok(()) } else { kept.write(&bytes) }
            }
            Backend::Remote(remote) => {
                if self.exited() {
                    return Err("the session has ended".into());
                }
                let wire = remote.wire.upgrade().ok_or("the server is stopping")?;
                wire.input(&remote.runner, &self.id, &bytes.into())
            }
        }
    }

    /// The screen as text, from its recent output: the bottom `lines` rows,
    /// trailing blank rows left out.
    pub fn screen(&self, lines: usize) -> String {
        let (history, size) = {
            let state = lock(&self.state);
            (state.history.iter().copied().collect::<Vec<u8>>(), state.size)
        };
        let cells = |n: u16| NonZeroU16::new(n).unwrap_or(NonZeroU16::MIN);
        let mut parser = vt100::Parser::new(cells(size.rows), cells(size.cols), 0);
        parser.process(&history);
        let contents = parser.screen().contents();
        let rows: Vec<&str> = contents.lines().map(str::trim_end).collect();
        let end = rows.iter().rposition(|row| !row.is_empty()).map_or(0, |i| i + 1);
        rows[end.saturating_sub(lines)..end].join("\n")
    }

    pub fn resize(&self, size: Size) {
        lock(&self.state).size = size;
        let result = match &self.backend {
            Backend::Local(session) => match &*lock(session) {
                Some(session) => session.resize(size).map_err(|err| err.to_string()),
                None => Ok(()),
            },
            Backend::Kept(_) if self.exited() => Ok(()),
            Backend::Kept(kept) => kept.resize(size),
            Backend::Remote(remote) => remote.send(ToRunner::Resize { sid: self.id.clone(), cols: size.cols, rows: size.rows }),
        };
        if let Err(err) = result {
            tracing::warn!(id = %self.id, %err, "resize failed");
        }
    }

    pub fn signal(&self, signal: Signal) -> Result<(), String> {
        match &self.backend {
            Backend::Local(session) => match &*lock(session) {
                Some(session) => session.signal(signal).map_err(|err| err.to_string()),
                None => Err("the session has ended".into()),
            },
            Backend::Kept(_) if self.exited() => Err("the session has ended".into()),
            Backend::Kept(kept) => kept.signal(signal),
            Backend::Remote(remote) => {
                if !self.online() {
                    return Err(AWAY.into());
                }
                remote.send(ToRunner::Signal { sid: self.id.clone(), signal: to_proto(signal) })
            }
        }
    }

    pub fn exited(&self) -> bool {
        lock(&self.state).exit.is_some()
    }

    /// Output that came: into the history and out to watchers.
    pub(crate) fn push(&self, bytes: Bytes) {
        let mut state = lock(&self.state);
        state.history.extend(bytes.iter());
        let excess = state.history.len().saturating_sub(HISTORY_BYTES);
        state.history.drain(..excess);
        state.last_output = Instant::now();
        // Sent under the lock, so `attach` never sees a chunk twice or not at all.
        let _ = self.events.send(Event::Data(bytes));
    }

    /// The whole history, in place of the one kept.
    pub(crate) fn replace(&self, bytes: &[u8]) {
        let mut state = lock(&self.state);
        let start = bytes.len().saturating_sub(HISTORY_BYTES);
        state.history = bytes[start..].iter().copied().collect();
        state.last_output = Instant::now();
        let _ = self.events.send(Event::Reset(Bytes::copy_from_slice(&bytes[start..])));
    }

    /// The process ended; the first call counts.
    pub fn finish(&self, code: Option<u32>) {
        let mut state = lock(&self.state);
        if state.exit.is_some() {
            return;
        }
        state.exit = Some(code);
        let _ = self.events.send(Event::Exit(code));
        drop(state);
        tracing::info!(id = %self.id, agent = %self.agent, ?code, "session ended");
    }

    /// Output from the session's runner.
    ///
    /// A runner that comes back sends what its terminals printed while it
    /// was away, then their new output; a session this server did not know
    /// (it restarted) also gets one frame with all the output the runner
    /// keeps, asked for with `Replay`. Frames carry no mark of which is
    /// which, but the replay always ends with everything sent since the
    /// runner came back: while one may come, a frame that does takes the
    /// history's place instead of adding to it, so nothing shows twice.
    pub fn feed(&self, bytes: &[u8]) {
        if let Some(remote) = self.remote() {
            let mut replay = lock(&remote.replay);
            if replay.as_ref().is_some_and(|(_, until)| Instant::now() >= *until) {
                *replay = None;
            }
            if let Some((since, _)) = replay.as_mut() {
                if bytes.ends_with(since) {
                    *since = bytes.to_vec();
                    drop(replay);
                    self.replace(bytes);
                    return;
                }
                since.extend_from_slice(bytes);
                if since.len() > pitwall_proto::HISTORY_BYTES {
                    // Longer than any replay: it is not coming.
                    *replay = None;
                }
            }
        }
        self.push(Bytes::copy_from_slice(bytes));
    }

    /// A replay of this session's output was asked for: see [`Live::feed`].
    pub fn await_replay(&self) {
        if let Some(remote) = self.remote() {
            *lock(&remote.replay) = Some((Vec::new(), Instant::now() + REPLAY_WINDOW));
        }
    }

    /// Ends the process; watchers get the exit event.
    fn stop(&self) {
        match &self.backend {
            Backend::Local(session) => {
                let session = lock(session).take();
                drop(session);
            }
            Backend::Kept(_) if self.exited() => {}
            Backend::Kept(kept) => {
                kept.end();
                self.finish(None);
            }
            Backend::Remote(remote) => {
                if let Err(err) = remote.send(ToRunner::Stop { sid: self.id.clone() }) {
                    tracing::warn!(id = %self.id, %err, "stop not sent");
                }
                self.finish(None);
            }
        }
    }
}

/// Copies terminal output into the history and out to watchers, then records
/// the exit once the terminal closes.
async fn pump(live: Arc<Live>, mut output: Output) {
    while let Some(chunk) = output.recv().await {
        live.push(Bytes::from(chunk));
    }
    let Backend::Local(session) = &live.backend else { return };
    let deadline = Instant::now() + EXIT_CODE_WAIT;
    let code = loop {
        let code = lock(session).as_mut().and_then(Session::try_exit_code);
        if code.is_some() || Instant::now() >= deadline {
            break code;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    };
    live.finish(code);
}

/// A remote session as it is put in the table.
pub struct RemoteStart {
    pub id: String,
    pub agent: String,
    pub flags: Flags,
    pub pid: Option<u32>,
    pub size: Size,
    /// Its start, ms since the epoch; `None`: now.
    pub started_ms: Option<u64>,
    pub remote: Remote,
}

pub struct Sessions {
    live: Mutex<BTreeMap<String, Arc<Live>>>,
    /// Differs between server runs, so a board saved by an earlier run never
    /// reattaches to an unrelated session.
    run: u64,
    next: AtomicU64,
    /// Where local terminals run when they are to outlive the server.
    tmux: Option<Tmux>,
}

impl Default for Sessions {
    fn default() -> Self {
        Self {
            live: Mutex::new(BTreeMap::new()),
            run: now_ms(),
            next: AtomicU64::new(1),
            tmux: None,
        }
    }
}

impl Sessions {
    /// A session id no session of this or an earlier run of the server has.
    pub fn new_id(&self) -> String {
        format!("{:x}-{}", self.run, self.next.fetch_add(1, Ordering::Relaxed))
    }

    /// With terminals in `tmux`, and those an earlier run left there back in
    /// place, each with its screen.
    pub async fn kept_in(tmux: Tmux) -> Self {
        let mut sessions = Self::default();
        sessions.tmux = Some(tmux.clone());
        for found in tmux.left().await {
            match tmux.attach(&found.id).await {
                Ok(opened) => {
                    tracing::info!(id = %found.id, agent = %found.agent, pid = opened.pid, "session found again");
                    sessions.insert_kept(&tmux, found, opened, true);
                }
                Err(err) => tracing::warn!(id = %found.id, %err, "cannot attach to a terminal left in tmux"),
            }
        }
        sessions
    }

    fn insert_kept(&self, tmux: &Tmux, found: tmux::Found, opened: tmux::Opened, adopted: bool) -> Arc<Live> {
        let tmux::Found { id, agent, flags, started_ms } = found;
        let (kept, commands) = Kept::new(tmux.clone(), id.clone(), opened.pid);
        let mut live = Live::new(id.clone(), agent, flags, started_ms, Some(opened.pid), opened.size, Backend::Kept(kept));
        live.adopted = adopted;
        live.push(Bytes::copy_from_slice(&opened.screen));
        let live = Arc::new(live);
        lock(&self.live).insert(id, Arc::clone(&live));
        tokio::spawn(tmux::keep(Arc::clone(&live), tmux.clone(), opened, commands));
        live
    }

    /// Starts `spec` as a new session on this server. Needs a Tokio runtime.
    pub async fn start(&self, agent: &str, flags: Flags, spec: &Spec) -> Result<Arc<Live>, String> {
        let id = self.new_id();
        let mut spec = spec.clone();
        spec.env.push(("PITWALL_SESSION".into(), id.clone().into()));
        spec.env.push(("ORCH_SESSION".into(), id.clone().into()));
        if let Some(tmux) = &self.tmux {
            if lock(&self.live).len() >= MAX_SESSIONS {
                return Err(format!("too many sessions (at most {MAX_SESSIONS}); close some first"));
            }
            let started_ms = now_ms();
            let opened = tmux.open(&id, agent, flags, started_ms, &spec).await?;
            tracing::info!(%id, %agent, yolo = flags.yolo, resumed = flags.resumed, pid = opened.pid, "session started in tmux");
            return Ok(self.insert_kept(tmux, tmux::Found { id, agent: agent.into(), flags, started_ms }, opened, false));
        }
        let mut live = lock(&self.live);
        if live.len() >= MAX_SESSIONS {
            return Err(format!("too many sessions (at most {MAX_SESSIONS}); close some first"));
        }
        let (session, output) = Session::spawn(&spec).map_err(|err| err.to_string())?;
        let pid = session.pid();
        let session = Arc::new(Live::new(
            id.clone(),
            agent.into(),
            flags,
            now_ms(),
            pid,
            spec.size,
            Backend::Local(Mutex::new(Some(session))),
        ));
        live.insert(id.clone(), Arc::clone(&session));
        drop(live);
        tokio::spawn(pump(Arc::clone(&session), output));
        tracing::info!(%id, %agent, yolo = flags.yolo, resumed = flags.resumed, ?pid, "session started");
        Ok(session)
    }

    /// Puts a session that runs on a runner in the table. Fails if the id is
    /// taken, or its member has [`MAX_SESSIONS`] already.
    pub fn insert_remote(&self, start: RemoteStart) -> Result<Arc<Live>, String> {
        let mut live = lock(&self.live);
        if live.contains_key(&start.id) {
            return Err(format!("session {} exists", start.id));
        }
        let owned = live.values().filter(|l| l.owner() == Some(start.remote.owner.as_str())).count();
        if owned >= MAX_SESSIONS {
            return Err(format!("too many sessions (at most {MAX_SESSIONS}); close some first"));
        }
        let RemoteStart { id, agent, flags, pid, size, started_ms, remote } = start;
        let runner = remote.runner.clone();
        let session = Arc::new(Live::new(
            id.clone(),
            agent,
            flags,
            started_ms.unwrap_or_else(now_ms),
            pid,
            size,
            Backend::Remote(remote),
        ));
        live.insert(id.clone(), Arc::clone(&session));
        tracing::info!(%id, agent = %session.agent, %runner, ?pid, "remote session in place");
        Ok(session)
    }

    pub fn get(&self, id: &str) -> Option<Arc<Live>> {
        lock(&self.live).get(id).cloned()
    }

    pub fn all(&self) -> Vec<Arc<Live>> {
        lock(&self.live).values().cloned().collect()
    }

    /// The sessions on `runner` (`member/host`).
    pub fn of_runner(&self, runner: &str) -> Vec<Arc<Live>> {
        self.all().into_iter().filter(|l| l.remote().is_some_and(|r| r.runner == runner)).collect()
    }

    /// The sessions `member` started.
    pub fn of_owner(&self, member: &str) -> Vec<Arc<Live>> {
        self.all().into_iter().filter(|l| l.owner() == Some(member)).collect()
    }

    /// Ends the process and forgets the session. False if there is none.
    pub fn remove(&self, id: &str) -> bool {
        let removed = lock(&self.live).remove(id);
        match removed {
            Some(session) => {
                session.stop();
                tracing::info!(%id, "session closed");
                true
            }
            None => false,
        }
    }
}

impl Drop for Sessions {
    /// Local processes end with the server; those in tmux go on there, and
    /// remote ones on their runner, for the next run to find.
    fn drop(&mut self) {
        for session in lock(&self.live).values() {
            if matches!(session.backend, Backend::Local(_)) {
                session.stop();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Away;

    impl Wire for Away {
        fn online(&self, _: &str) -> bool {
            false
        }
        fn send(&self, _: &str, _: ToRunner) -> Result<(), String> {
            Err(AWAY.into())
        }
        fn input(&self, _: &str, _: &str, _: &[u8]) -> Result<(), String> {
            Err(AWAY.into())
        }
    }

    fn remote(wire: &Arc<dyn Wire>) -> Arc<Live> {
        let sessions = Sessions::default();
        let start = RemoteStart {
            id: "a-1".into(),
            agent: "claude".into(),
            flags: Flags::default(),
            pid: Some(7),
            size: Size::default(),
            started_ms: Some(5),
            remote: Remote::new("besir".into(), "besir/laptop".into(), "laptop".into(), "/home/besir/app".into(), false, Arc::downgrade(wire)),
        };
        sessions.insert_remote(start).unwrap()
    }

    fn history(live: &Live) -> String {
        String::from_utf8(live.attach().history).unwrap()
    }

    #[test]
    fn a_remote_session_says_where_it_runs() {
        let wire: Arc<dyn Wire> = Arc::new(Away);
        let live = remote(&wire);
        let info = serde_json::to_value(live.info()).unwrap();
        assert_eq!(info["owner"], "besir");
        assert_eq!(info["runner"], "besir/laptop");
        assert_eq!(info["host"], "laptop");
        assert_eq!(info["online"], false);
        assert_eq!(info["started_ms"], 5);
        assert!(live.write("x").unwrap_err().contains("not connected"));
        live.finish(Some(3));
        live.finish(Some(4));
        assert_eq!(live.info().exit_code, Some(3), "the first exit counts");
        assert_eq!(live.write("x").unwrap_err(), "the session has ended");
    }

    #[test]
    fn a_replay_takes_the_place_of_what_came_before_it() {
        let wire: Arc<dyn Wire> = Arc::new(Away);
        // The runner's missed output, then new output, then the replay of all of it.
        let live = remote(&wire);
        live.await_replay();
        let mut events = live.attach().events;
        live.feed(b"missed ");
        live.feed(b"new ");
        live.feed(b"before restart: missed new ");
        assert_eq!(history(&live), "before restart: missed new ");
        live.feed(b"after");
        assert_eq!(history(&live), "before restart: missed new after");
        assert!(matches!(events.try_recv(), Ok(Event::Reset(_))), "the first frame may be the replay");
        assert!(matches!(events.try_recv(), Ok(Event::Data(_))));
        match events.try_recv() {
            Ok(event @ Event::Reset(_)) => assert!(event.bytes().unwrap().starts_with(RESET)),
            other => panic!("not a reset: {other:?}"),
        }

        // The replay first: what comes after adds to it.
        let live = remote(&wire);
        live.await_replay();
        live.feed(b"all of it ");
        live.feed(b"then this");
        assert_eq!(history(&live), "all of it then this");

        // Without a replay asked for, nothing is taken for one.
        let live = remote(&wire);
        live.feed(b"ab");
        live.feed(b"ab");
        assert_eq!(history(&live), "abab");
    }
}
