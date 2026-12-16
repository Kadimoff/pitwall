//! Terminal sessions that outlive the browser page.
//!
//! Each session runs on its own PTY until it exits or is deleted. Its recent
//! output is kept, so a page that comes back (after a refresh, or in another
//! tab) sees the screen it left. Any number of sockets may watch a session.
//! Its process finds its own id in `PITWALL_SESSION` (and `ORCH_SESSION`, the
//! old name that agent configs from before the rename read), for the board tools.

use std::collections::{BTreeMap, VecDeque};
use std::num::NonZeroU16;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use pitwall_pty::{Output, Session, Signal, Size, Spec};
use serde::Serialize;
use tokio::sync::broadcast;

/// Output kept per session for pages that attach later.
pub const HISTORY_BYTES: usize = 512 * 1024;

/// A session that printed within this window counts as running, not idle.
const ACTIVE_WINDOW: Duration = Duration::from_millis(2500);

/// Events queued per watcher before it falls behind and is dropped.
const EVENT_BUFFER: usize = 1024;

/// How long to wait for the exit code once the terminal closes.
const EXIT_CODE_WAIT: Duration = Duration::from_millis(500);

/// Sessions running at once, so a stuck page cannot start processes forever.
pub const MAX_SESSIONS: usize = 64;

#[derive(Debug, Clone)]
pub enum Event {
    Data(Bytes),
    Exit(Option<u32>),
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
    /// Start time, milliseconds since the Unix epoch.
    pub started_ms: u64,
    /// Milliseconds since the last output.
    pub quiet_ms: u64,
    /// Whether it has the board tools; `/api/sessions` fills it in.
    pub tools: Tools,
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
}

pub struct Live {
    pub id: String,
    pub agent: String,
    pub flags: Flags,
    started: SystemTime,
    pid: Option<u32>,
    /// `None` once stopped: dropping the session ends the process.
    session: Mutex<Option<Session>>,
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

impl Live {
    pub fn info(&self) -> Info {
        let state = lock(&self.state);
        let quiet = state.last_output.elapsed();
        let status = match state.exit {
            Some(_) => Status::Exited,
            None if quiet < ACTIVE_WINDOW => Status::Running,
            None => Status::Idle,
        };
        Info {
            id: self.id.clone(),
            agent: self.agent.clone(),
            pid: self.pid,
            status,
            exit_code: state.exit.flatten(),
            yolo: self.flags.yolo,
            resumed: self.flags.resumed,
            started_ms: self.started.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64),
            quiet_ms: quiet.as_millis() as u64,
            tools: Tools::Off,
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

    /// Typed input. Fails once the process has ended.
    pub fn write(&self, bytes: impl Into<Vec<u8>>) -> Result<(), String> {
        match &*lock(&self.session) {
            Some(session) => session.write(bytes).map_err(|err| err.to_string()),
            None => Err("the session has ended".into()),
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
        if let Some(session) = &*lock(&self.session)
            && let Err(err) = session.resize(size)
        {
            tracing::warn!(id = %self.id, %err, "resize failed");
        }
    }

    pub fn signal(&self, signal: Signal) -> Result<(), String> {
        match &*lock(&self.session) {
            Some(session) => session.signal(signal).map_err(|err| err.to_string()),
            None => Err("the session has ended".into()),
        }
    }

    pub fn exited(&self) -> bool {
        lock(&self.state).exit.is_some()
    }

    /// Ends the process; watchers get the exit event from the pump.
    fn stop(&self) {
        let session = lock(&self.session).take();
        drop(session);
    }
}

/// Copies terminal output into the history and out to watchers, then records
/// the exit once the terminal closes.
async fn pump(live: Arc<Live>, mut output: Output) {
    while let Some(chunk) = output.recv().await {
        let bytes = Bytes::from(chunk);
        let mut state = lock(&live.state);
        state.history.extend(bytes.iter());
        let excess = state.history.len().saturating_sub(HISTORY_BYTES);
        state.history.drain(..excess);
        state.last_output = Instant::now();
        // Sent under the lock, so `attach` never sees a chunk twice or not at all.
        let _ = live.events.send(Event::Data(bytes));
    }

    let deadline = Instant::now() + EXIT_CODE_WAIT;
    let code = loop {
        let code = lock(&live.session).as_mut().and_then(Session::try_exit_code);
        if code.is_some() || Instant::now() >= deadline {
            break code;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    };
    let mut state = lock(&live.state);
    state.exit = Some(code);
    let _ = live.events.send(Event::Exit(code));
    drop(state);
    tracing::info!(id = %live.id, agent = %live.agent, ?code, "session ended");
}

pub struct Sessions {
    live: Mutex<BTreeMap<String, Arc<Live>>>,
    /// Differs between server runs, so a board saved by an earlier run never
    /// reattaches to an unrelated session.
    run: u64,
    next: AtomicU64,
}

impl Default for Sessions {
    fn default() -> Self {
        let run = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
        Self {
            live: Mutex::new(BTreeMap::new()),
            run,
            next: AtomicU64::new(1),
        }
    }
}

impl Sessions {
    /// Starts `spec` as a new session. Needs a Tokio runtime.
    pub fn start(&self, agent: &str, flags: Flags, spec: &Spec) -> Result<Arc<Live>, String> {
        let mut live = lock(&self.live);
        if live.len() >= MAX_SESSIONS {
            return Err(format!("too many sessions (at most {MAX_SESSIONS}); close some first"));
        }
        let id = format!("{:x}-{}", self.run, self.next.fetch_add(1, Ordering::Relaxed));
        let mut spec = spec.clone();
        spec.env.push(("PITWALL_SESSION".into(), id.clone().into()));
        spec.env.push(("ORCH_SESSION".into(), id.clone().into()));
        let (session, output) = Session::spawn(&spec).map_err(|err| err.to_string())?;
        let (events, _) = broadcast::channel(EVENT_BUFFER);
        let session = Arc::new(Live {
            id: id.clone(),
            agent: agent.into(),
            flags,
            started: SystemTime::now(),
            pid: session.pid(),
            session: Mutex::new(Some(session)),
            state: Mutex::new(State {
                history: VecDeque::new(),
                size: spec.size,
                last_output: Instant::now(),
                exit: None,
            }),
            events,
        });
        live.insert(id.clone(), Arc::clone(&session));
        drop(live);
        tokio::spawn(pump(Arc::clone(&session), output));
        tracing::info!(%id, %agent, yolo = flags.yolo, resumed = flags.resumed, pid = ?session.pid, "session started");
        Ok(session)
    }

    pub fn get(&self, id: &str) -> Option<Arc<Live>> {
        lock(&self.live).get(id).cloned()
    }

    pub fn list(&self) -> Vec<Info> {
        let live: Vec<_> = lock(&self.live).values().cloned().collect();
        live.iter().map(|session| session.info()).collect()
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
    fn drop(&mut self) {
        for session in lock(&self.live).values() {
            session.stop();
        }
    }
}
