//! Runners (server mode, `docs/server-rejimi.md` §7): each member's
//! `pitwall-runner` keeps one WebSocket to `/ws/runner`, and every terminal
//! of theirs runs through it.
//!
//! A runner says `Hello` first: its computer, the agents it found, and the
//! terminals it still holds. Its id is `member/host`; a new connection with
//! the same id takes the old one's place. The server pings every 20 s and
//! drops a runner it has not heard from in 60 s. Terminals stay when their
//! runner goes (`online: false`) and are bound again when it comes back; a
//! terminal the server does not know (it restarted) is taken in, its token
//! with it, and its output replayed.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::extract::ws::{CloseFrame, Message, WebSocket};
use pitwall_core::{Role, is_valid_agent_name};
use pitwall_mcp::{Agent, Agents, SessionTokens, default_roles, member_agent};
use pitwall_proto::{Answer, Ask, Held, ToRunner, ToServer, VERSION, decode_frame, encode_frame};
use pitwall_pty::Size;
use serde::Serialize;
use tokio::sync::{mpsc, oneshot};
use tokio_util::sync::CancellationToken;

use crate::Member;
use crate::sessions::{Flags, Live, Remote, RemoteStart, Sessions, Wire};

/// How often the server pings a runner.
pub const PING_EVERY: Duration = Duration::from_secs(20);

/// A runner not heard from for this long is taken as gone.
pub const SILENCE: Duration = Duration::from_secs(60);

/// How long a new connection has to say `Hello`.
const HELLO_WAIT: Duration = Duration::from_secs(10);

/// How long a question about the member's computer may take.
pub const ASK_WAIT: Duration = Duration::from_secs(15);

/// Messages queued for one runner before it counts as not keeping up.
const OUTBOX: usize = 1024;

/// Longest computer name taken.
const MAX_HOST: usize = 64;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn text(message: &ToRunner) -> Message {
    Message::Text(serde_json::to_string(message).expect("protocol messages serialize").into())
}

/// A computer name as a runner id may carry it: printable, no `/`.
fn valid_host(host: &str) -> bool {
    !host.trim().is_empty() && host.len() <= MAX_HOST && !host.chars().any(|c| c == '/' || c.is_control())
}

/// A session id as this server makes them (`sessions::Sessions::new_id`).
fn valid_sid(sid: &str) -> bool {
    !sid.is_empty() && sid.len() <= 64 && sid.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
}

/// What a session about to start on a runner will be, once it has.
pub struct Starting {
    /// Who it is for: the member who opened it, also on someone else's helper runner (D-020).
    pub owner: String,
    pub agent: String,
    pub flags: Flags,
    pub cwd: String,
    pub size: Size,
}

struct PendingStart {
    starting: Starting,
    reply: oneshot::Sender<Result<Arc<Live>, String>>,
}

/// One runner's connection.
pub struct Conn {
    /// `member/host`.
    pub id: String,
    pub member: String,
    pub host: String,
    pub os: String,
    pub home: String,
    /// Catalog ids whose CLI it found.
    pub agents: Vec<String>,
    /// What it can do beyond protocol 1 (`clone`, T-167).
    pub features: Vec<String>,
    /// Its version, from its User-Agent (T-180).
    pub version: Option<String>,
    pub connected_ms: u64,
    serial: u64,
    out: mpsc::Sender<Message>,
    /// Ends this connection (a newer one took its place, or its member left).
    kick: CancellationToken,
    starts: Mutex<HashMap<String, PendingStart>>,
    asks: Mutex<HashMap<u64, oneshot::Sender<Answer>>>,
}

impl Conn {
    fn send(&self, message: Message) -> Result<(), String> {
        self.out.try_send(message).map_err(|err| match err {
            mpsc::error::TrySendError::Full(_) => "the runner is not keeping up".to_string(),
            mpsc::error::TrySendError::Closed(_) => "the runner is not connected".to_string(),
        })
    }

    pub fn windows(&self) -> bool {
        self.os == "windows"
    }

    /// Sends `Start`; the answer comes back through the returned receiver
    /// once the runner says `Started` or `Failed`. Dropped if the runner goes.
    pub fn start(&self, message: ToRunner, starting: Starting) -> Result<oneshot::Receiver<Result<Arc<Live>, String>>, String> {
        let ToRunner::Start { sid, .. } = &message else {
            return Err("not a start".into());
        };
        let (reply, answer) = oneshot::channel();
        lock(&self.starts).insert(sid.clone(), PendingStart { starting, reply });
        if let Err(err) = self.send(text(&message)) {
            lock(&self.starts).remove(sid);
            return Err(err);
        }
        Ok(answer)
    }

    /// Gives up waiting for `sid` to start; false if the answer came meanwhile.
    pub fn abandon(&self, sid: &str) -> bool {
        lock(&self.starts).remove(sid).is_some()
    }
}

/// What the board is told about a runner.
#[derive(Debug, Clone, Serialize)]
pub struct RunnerInfo {
    pub id: String,
    pub host: String,
    pub os: String,
    pub home: String,
    pub agents: Vec<String>,
    /// What it can do beyond protocol 1: `clone` (T-167).
    pub features: Vec<String>,
    /// `0.1.2`, from its User-Agent; `None` for one that did not say (T-180).
    pub version: Option<String>,
    pub connected_ms: u64,
}

/// A runner's version from its User-Agent (`pitwall-runner/0.1.2`), if it
/// says one: short, and only letters, digits, `.`, `-` and `+` (T-180).
pub fn runner_version(user_agent: Option<&str>) -> Option<String> {
    let version = user_agent?.trim().strip_prefix("pitwall-runner/")?;
    let fine = !version.is_empty() && version.len() <= 32 && version.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'+'));
    fine.then(|| version.to_string())
}

#[derive(Debug)]
pub enum AskError {
    /// No runner of the member is connected.
    Away,
    /// It did not answer in time.
    Timeout,
}

#[derive(Default)]
struct Inner {
    conns: BTreeMap<String, Arc<Conn>>,
    /// Sessions stopped while their runner was away: `Stop` goes out when it is back.
    stops: HashMap<String, HashSet<String>>,
}

/// The connected runners.
pub struct Runners {
    inner: Mutex<Inner>,
    serial: AtomicU64,
    next_req: AtomicU64,
    sessions: Arc<Sessions>,
    tokens: SessionTokens,
    /// Root's name: root's agents keep their plain name.
    root: String,
    /// `agents.yaml`: roles for agents the default roles do not list.
    agents: Option<Agents>,
    /// Who opened the terminals on helper runners (D-020), kept across restarts.
    team: Option<Arc<crate::team::Team>>,
    me: Weak<Runners>,
}

impl Runners {
    pub fn new(sessions: Arc<Sessions>, tokens: SessionTokens, root: String, agents: Option<Agents>, team: Option<Arc<crate::team::Team>>) -> Arc<Self> {
        Arc::new_cyclic(|me| Self {
            inner: Mutex::default(),
            serial: AtomicU64::new(1),
            next_req: AtomicU64::new(1),
            sessions,
            tokens,
            root,
            agents,
            team,
            me: me.clone(),
        })
    }

    fn wire(&self) -> Weak<dyn Wire> {
        self.me.clone()
    }

    /// The task identity of `agent` started by `member`: `claude@besir` (root:
    /// `claude`), with the agent's default roles, else those `agents.yaml`
    /// gives it.
    pub fn identity(&self, agent: &str, member: &str) -> Agent {
        let roles: Vec<Role> = match default_roles(agent) {
            Some(roles) => roles.to_vec(),
            None => self
                .agents
                .as_ref()
                .and_then(|agents| agents.agents().find(|a| a.name == agent).map(|a| a.roles.clone()))
                .unwrap_or_default(),
        };
        Agent {
            name: member_agent(agent, member, member == self.root),
            roles,
        }
    }

    pub fn get(&self, id: &str) -> Option<Arc<Conn>> {
        lock(&self.inner).conns.get(id).cloned()
    }

    /// `member`'s runner: `wanted` (`host` or `member/host`) if given, else
    /// the one that connected last.
    pub fn pick(&self, member: &str, wanted: Option<&str>) -> Option<Arc<Conn>> {
        let inner = lock(&self.inner);
        match wanted.filter(|w| !w.is_empty()) {
            Some(wanted) => {
                let id = if wanted.contains('/') { wanted.to_string() } else { format!("{member}/{wanted}") };
                inner.conns.get(&id).filter(|conn| conn.member == member).cloned()
            }
            None => inner
                .conns
                .values()
                .filter(|conn| conn.member == member)
                .max_by_key(|conn| (conn.connected_ms, conn.serial))
                .cloned(),
        }
    }

    /// `member`'s latest runner that says `feature`, else their latest (to
    /// say it is too old).
    pub fn pick_having(&self, member: &str, feature: &str) -> Option<Arc<Conn>> {
        let inner = lock(&self.inner);
        let mine = || inner.conns.values().filter(|conn| conn.member == member);
        mine()
            .filter(|conn| conn.features.iter().any(|f| f == feature))
            .max_by_key(|conn| (conn.connected_ms, conn.serial))
            .or_else(|| mine().max_by_key(|conn| (conn.connected_ms, conn.serial)))
            .cloned()
    }

    /// `member`'s connected runners.
    pub fn of_member(&self, member: &str) -> Vec<RunnerInfo> {
        lock(&self.inner)
            .conns
            .values()
            .filter(|conn| conn.member == member)
            .map(|conn| RunnerInfo {
                id: conn.id.clone(),
                host: conn.host.clone(),
                os: conn.os.clone(),
                home: conn.home.clone(),
                agents: conn.agents.clone(),
                features: conn.features.clone(),
                version: conn.version.clone(),
                connected_ms: conn.connected_ms,
            })
            .collect()
    }

    /// Ends `member`'s connections (they left the team); their token no
    /// longer lets the runner back in.
    pub fn detach_member(&self, member: &str) {
        lock(&self.inner).stops.retain(|runner, _| !runner.starts_with(&format!("{member}/")));
        self.cut_off(member);
    }

    /// Closes `member`'s runner connections (their token was renewed) without
    /// stopping a terminal: a runner comes back only with the new token, and
    /// takes its terminals back then. How many were closed.
    pub fn cut_off(&self, member: &str) -> usize {
        let inner = lock(&self.inner);
        let mine: Vec<&Arc<Conn>> = inner.conns.values().filter(|conn| conn.member == member).collect();
        for conn in &mine {
            conn.kick.cancel();
        }
        mine.len()
    }

    /// Notes that terminal `sid` is `owner`'s and runs on `runner`, so after
    /// a restart only that runner takes it back (T-155), and whether it is
    /// root's GitHub terminal (D-022), so it is marked again.
    pub fn place(&self, sid: &str, owner: &str, runner: &str, github: bool) {
        let Some(team) = self.team.as_ref() else { return };
        let placed = crate::team::Placed { owner: owner.to_string(), runner: runner.to_string(), github };
        if let Err(err) = team.place(sid, placed) {
            tracing::warn!(%err, %sid, "whose a terminal is and where it runs is not kept");
        }
    }

    /// Forgets where terminal `sid` runs: its card was closed.
    pub fn forget(&self, sid: &str) {
        if let Some(team) = self.team.as_ref()
            && let Err(err) = team.forget(|noted, _| noted == sid)
        {
            tracing::warn!(%err, %sid, "a closed terminal's note is not dropped");
        }
    }

    /// The process of `live` ended: its token ends with it (T-155).
    fn ended(&self, live: &Live, code: Option<u32>) {
        live.finish(code);
        self.tokens.revoke_session(&live.id);
    }

    /// Asks `conn`'s runner about the member's computer.
    pub async fn ask(&self, conn: &Conn, ask: Ask) -> Result<Answer, AskError> {
        self.ask_within(conn, ask, ASK_WAIT).await
    }

    /// [`Self::ask`], waiting up to `wait` (a clone takes minutes).
    pub async fn ask_within(&self, conn: &Conn, ask: Ask, wait: Duration) -> Result<Answer, AskError> {
        let req = self.next_req.fetch_add(1, Ordering::Relaxed);
        let (reply, answer) = oneshot::channel();
        lock(&conn.asks).insert(req, reply);
        if conn.send(text(&ToRunner::Ask { req, ask })).is_err() {
            lock(&conn.asks).remove(&req);
            return Err(AskError::Away);
        }
        match tokio::time::timeout(wait, answer).await {
            Ok(Ok(answer)) => Ok(answer),
            Ok(Err(_)) => Err(AskError::Away),
            Err(_) => {
                lock(&conn.asks).remove(&req);
                Err(AskError::Timeout)
            }
        }
    }

    /// Serves one runner's socket until it closes, a newer connection of the
    /// same runner replaces it, its member leaves, or `shutdown` (the server stops).
    pub async fn serve(self: Arc<Self>, mut socket: WebSocket, member: Member, shutdown: CancellationToken, version: Option<String>) {
        let hello = tokio::time::timeout(HELLO_WAIT, async {
            loop {
                match socket.recv().await {
                    Some(Ok(Message::Text(text))) => return serde_json::from_str::<ToServer>(&text).ok(),
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                    _ => return None,
                }
            }
        })
        .await
        .ok()
        .flatten();
        let Some(ToServer::Hello { proto, host, os, home, agents, sessions: held, features }) = hello else {
            let _ = socket.send(text(&ToRunner::Refused { reason: "the first message must be hello".into() })).await;
            let _ = socket.send(Message::Close(None)).await;
            return;
        };
        if proto != VERSION {
            let reason = format!("this server speaks runner protocol {VERSION}, the runner {proto}: update pitwall-runner");
            tracing::warn!(member = %member.name, %host, proto, "runner refused: protocol");
            let _ = socket.send(text(&ToRunner::Refused { reason })).await;
            let _ = socket.send(Message::Close(None)).await;
            return;
        }
        if !valid_host(&host) {
            let reason = format!("the computer's name must be 1 to {MAX_HOST} characters, without '/'");
            let _ = socket.send(text(&ToRunner::Refused { reason })).await;
            let _ = socket.send(Message::Close(None)).await;
            return;
        }

        let (out, mut outbox) = mpsc::channel(OUTBOX);
        let conn = Arc::new(Conn {
            id: format!("{}/{host}", member.name),
            member: member.name.clone(),
            host,
            os,
            home,
            agents,
            features,
            version,
            connected_ms: now_ms(),
            serial: self.serial.fetch_add(1, Ordering::Relaxed),
            out,
            kick: CancellationToken::new(),
            starts: Mutex::default(),
            asks: Mutex::default(),
        });
        let welcome = ToRunner::Welcome { member: member.name.clone(), runner: conn.id.clone() };
        if socket.send(text(&welcome)).await.is_err() {
            return;
        }
        let stops = {
            let mut inner = lock(&self.inner);
            if let Some(old) = inner.conns.insert(conn.id.clone(), Arc::clone(&conn)) {
                old.kick.cancel();
            }
            inner.stops.remove(&conn.id).unwrap_or_default()
        };
        tracing::info!(runner = %conn.id, os = %conn.os, agents = ?conn.agents, held = held.len(), "runner connected");
        self.take_in(&conn, &member, held, &stops);

        let mut ping = tokio::time::interval_at(tokio::time::Instant::now() + PING_EVERY, PING_EVERY);
        let mut heard = Instant::now();
        let why = loop {
            tokio::select! {
                () = shutdown.cancelled() => break "the server stops",
                () = conn.kick.cancelled() => {
                    // What was queued (stops) goes out first.
                    while let Ok(message) = outbox.try_recv() {
                        if socket.send(message).await.is_err() {
                            break;
                        }
                    }
                    let frame = CloseFrame { code: 4001, reason: "replaced or detached".into() };
                    let _ = socket.send(Message::Close(Some(frame))).await;
                    break "replaced or detached";
                }
                message = outbox.recv() => match message {
                    Some(message) => {
                        if socket.send(message).await.is_err() {
                            break "the connection broke";
                        }
                    }
                    None => break "no more to send",
                },
                _ = ping.tick() => {
                    if heard.elapsed() >= SILENCE {
                        break "silent for 60 s";
                    }
                    if socket.send(Message::Ping(Vec::new().into())).await.is_err() {
                        break "the connection broke";
                    }
                }
                message = socket.recv() => match message {
                    Some(Ok(Message::Text(text))) => {
                        heard = Instant::now();
                        match serde_json::from_str::<ToServer>(&text) {
                            Ok(message) => self.on_message(&conn, &member, message),
                            Err(err) => tracing::debug!(runner = %conn.id, %err, "message not understood"),
                        }
                    }
                    Some(Ok(Message::Binary(frame))) => {
                        heard = Instant::now();
                        self.on_output(&conn, &frame);
                    }
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => heard = Instant::now(),
                    Some(Ok(Message::Close(_)) | Err(_)) | None => break "the runner closed the connection",
                },
            }
        };
        {
            let mut inner = lock(&self.inner);
            if inner.conns.get(&conn.id).is_some_and(|now| now.serial == conn.serial) {
                inner.conns.remove(&conn.id);
            }
        }
        tracing::info!(runner = %conn.id, why, "runner disconnected");
    }

    /// The terminals a runner holds as it connects: known ones are bound to
    /// it again; unknown ones (the server restarted) are taken in, with their
    /// token, and their output replayed; ones stopped while it was away are
    /// stopped. Known ones it no longer holds have ended.
    fn take_in(&self, conn: &Conn, member: &Member, held: Vec<Held>, stops: &HashSet<String>) {
        let mut listed = HashSet::new();
        for held in held {
            listed.insert(held.sid.clone());
            if stops.contains(&held.sid) {
                let _ = conn.send(text(&ToRunner::Stop { sid: held.sid }));
                continue;
            }
            if let Some(live) = self.sessions.get(&held.sid) {
                if live.remote().is_some_and(|r| r.runner == conn.id) {
                    if held.exited {
                        self.ended(&live, held.code);
                    }
                } else {
                    tracing::warn!(runner = %conn.id, sid = %held.sid, "a runner listed another runner's session; left alone");
                }
                continue;
            }
            if !valid_sid(&held.sid) || !is_valid_agent_name(&held.agent) {
                tracing::warn!(runner = %conn.id, sid = %held.sid, "a held session with a bad id or agent; left alone");
                continue;
            }
            // A terminal noted as running elsewhere is not this runner's to take: session
            // ids are easy to guess, and the card's input would go to this runner (T-155).
            // On someone else's helper runner it stays the one who opened it (D-020).
            let placed = self.team.as_ref().and_then(|team| team.placed(&held.sid));
            let owner = match &placed {
                Some(placed) if placed.runner != conn.id => {
                    tracing::warn!(runner = %conn.id, sid = %held.sid, runs_on = %placed.runner, "a runner listed a terminal that runs on another runner: refused");
                    continue;
                }
                Some(placed) => placed.owner.clone(),
                None => member.name.clone(),
            };
            let start = RemoteStart {
                id: held.sid.clone(),
                agent: held.agent.clone(),
                // Only what was noted: a runner cannot make a terminal a GitHub one (D-022).
                flags: Flags { github: placed.as_ref().is_some_and(|placed| placed.github), ..Flags::default() },
                pid: held.pid,
                size: Size { cols: held.cols, rows: held.rows },
                started_ms: Some(held.started_ms),
                remote: Remote::new(owner.clone(), conn.id.clone(), conn.host.clone(), String::new(), conn.windows(), self.wire()),
            };
            let live = match self.sessions.insert_remote(start) {
                Ok(live) => live,
                Err(err) => {
                    tracing::warn!(runner = %conn.id, sid = %held.sid, %err, "a held session not taken in");
                    continue;
                }
            };
            let identity = self.identity(&held.agent, &owner);
            // An ended terminal's token is not taken back.
            if !held.exited && !held.token.is_empty() && !self.tokens.restore(&held.token, identity, &owner, &held.sid) {
                tracing::warn!(runner = %conn.id, sid = %held.sid, "a held session's token was not taken");
            }
            if placed.is_none() && !held.exited {
                // From before terminals were noted: noted now, for the next restart.
                self.place(&held.sid, &owner, &conn.id, false);
            }
            live.await_replay();
            if held.exited {
                self.ended(&live, held.code);
            }
            let _ = conn.send(text(&ToRunner::Replay { sid: held.sid }));
            tracing::info!(runner = %conn.id, sid = %live.id, "held session taken in");
        }
        for live in self.sessions.of_runner(&conn.id) {
            if !listed.contains(&live.id) && !live.exited() {
                tracing::info!(runner = %conn.id, sid = %live.id, "the runner no longer holds it: ended");
                self.ended(&live, None);
            }
        }
        // Its whole list is known now: notes of terminals it no longer holds are old.
        if let Some(team) = self.team.as_ref()
            && let Err(err) = team.forget(|sid, placed| placed.runner == conn.id && !listed.contains(sid))
        {
            tracing::warn!(%err, runner = %conn.id, "old notes of terminals are not dropped");
        }
    }

    fn on_message(&self, conn: &Conn, _member: &Member, message: ToServer) {
        match message {
            ToServer::Started { sid, pid } => {
                let Some(pending) = lock(&conn.starts).remove(&sid) else {
                    if self.sessions.get(&sid).is_none() {
                        // Started after the server stopped waiting (504): no card will have it.
                        tracing::info!(runner = %conn.id, %sid, "started too late: stopped");
                        let _ = conn.send(text(&ToRunner::Stop { sid: sid.clone() }));
                        self.tokens.revoke_session(&sid);
                    }
                    return;
                };
                let Starting { owner, agent, flags, cwd, size } = pending.starting;
                let start = RemoteStart {
                    id: sid.clone(),
                    agent,
                    flags,
                    pid,
                    size,
                    started_ms: None,
                    remote: Remote::new(owner, conn.id.clone(), conn.host.clone(), cwd, conn.windows(), self.wire()),
                };
                match self.sessions.insert_remote(start) {
                    Ok(live) => {
                        if pending.reply.send(Ok(live)).is_err() {
                            // The request went away meanwhile.
                            self.sessions.remove(&sid);
                            self.tokens.revoke_session(&sid);
                        }
                    }
                    Err(err) => {
                        let _ = conn.send(text(&ToRunner::Stop { sid }));
                        let _ = pending.reply.send(Err(err));
                    }
                }
            }
            ToServer::Failed { sid, error } => {
                if let Some(pending) = lock(&conn.starts).remove(&sid) {
                    let _ = pending.reply.send(Err(error));
                }
            }
            ToServer::Exit { sid, code } => {
                if let Some(live) = self.bound(conn, &sid) {
                    self.ended(&live, code);
                }
            }
            ToServer::Answer { req, answer } => {
                if let Some(reply) = lock(&conn.asks).remove(&req) {
                    let _ = reply.send(answer);
                }
            }
            ToServer::Hello { .. } => tracing::debug!(runner = %conn.id, "a second hello; ignored"),
        }
    }

    /// The session `sid` if it runs on this runner: a runner never writes
    /// into another's.
    fn bound(&self, conn: &Conn, sid: &str) -> Option<Arc<Live>> {
        self.sessions.get(sid).filter(|live| live.remote().is_some_and(|r| r.runner == conn.id))
    }

    fn on_output(&self, conn: &Conn, frame: &[u8]) {
        match decode_frame(frame) {
            Ok((sid, bytes)) => match self.bound(conn, sid) {
                Some(live) => live.feed(bytes),
                None => tracing::debug!(runner = %conn.id, %sid, "output for no session of this runner"),
            },
            Err(err) => tracing::debug!(runner = %conn.id, %err, "a broken frame"),
        }
    }
}

impl Wire for Runners {
    fn online(&self, runner: &str) -> bool {
        lock(&self.inner).conns.contains_key(runner)
    }

    fn send(&self, runner: &str, message: ToRunner) -> Result<(), String> {
        let mut inner = lock(&self.inner);
        match inner.conns.get(runner) {
            Some(conn) => conn.send(text(&message)),
            None => {
                if let ToRunner::Stop { sid } = message {
                    inner.stops.entry(runner.to_string()).or_default().insert(sid);
                    return Ok(());
                }
                Err("the runner of this terminal is not connected".into())
            }
        }
    }

    fn input(&self, runner: &str, sid: &str, bytes: &[u8]) -> Result<(), String> {
        let conn = self.get(runner).ok_or("the runner of this terminal is not connected")?;
        conn.send(Message::Binary(encode_frame(sid, bytes).into()))
    }
}

/// A git branch name part for a card named `name`: lowercase letters,
/// digits and `-` (Azerbaijani letters as their plain kin), at most 40,
/// never starting or ending with `-`; `fallback` (a session id) if nothing is left.
pub fn branch_slug(name: &str, fallback: &str) -> String {
    let mut slug = String::new();
    // `İ` lowers to `i` and a combining dot (U+0307), which is dropped.
    for c in name.chars().flat_map(char::to_lowercase).filter(|&c| c != '\u{307}') {
        let c = match c {
            'ə' => 'e',
            'ı' => 'i',
            'ö' => 'o',
            'ü' => 'u',
            'ş' => 's',
            'ç' => 'c',
            'ğ' => 'g',
            c if c.is_ascii_lowercase() || c.is_ascii_digit() => c,
            _ => '-',
        };
        if c == '-' && (slug.is_empty() || slug.ends_with('-')) {
            continue;
        }
        slug.push(c);
        if slug.len() >= 40 {
            break;
        }
    }
    let slug = slug.trim_matches('-');
    if slug.is_empty() { branch_slug(fallback, "session") } else { slug.to_string() }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_runner_says_its_version_in_its_user_agent() {
        use super::runner_version;
        assert_eq!(runner_version(Some("pitwall-runner/0.1.2")).as_deref(), Some("0.1.2"));
        assert_eq!(runner_version(Some(" pitwall-runner/1.0.0-rc.1+abc ")).as_deref(), Some("1.0.0-rc.1+abc"));
        for bad in [None, Some("curl/8.0"), Some("pitwall-runner/"), Some("pitwall-runner/0.1 <b>"), Some("pitwall-runner/0.1.2\u{7}")] {
            assert_eq!(runner_version(bad), None, "{bad:?}");
        }
        assert_eq!(runner_version(Some(&format!("pitwall-runner/{}", "9".repeat(33)))), None, "too long");
    }

    use super::*;

    #[test]
    fn a_branch_slug_is_a_safe_ref_part() {
        assert_eq!(branch_slug("Bəşir-in claude 1", "x"), "besir-in-claude-1");
        assert_eq!(branch_slug("İşçi 1", "x"), "isci-1");
        assert_eq!(branch_slug("  ..--Ömər çay/ağ..lock ", "x"), "omer-cay-ag-lock");
        assert_eq!(branch_slug("-leading", "x"), "leading");
        assert_eq!(branch_slug("???", "19b3a-4"), "19b3a-4");
        assert_eq!(branch_slug("", ""), "session");
        assert_eq!(branch_slug(&"a".repeat(80), "x").len(), 40);
        for name in ["a..b", "x@{y}", "-x-", "a b", "a~b^c:d", "İstanbul"] {
            let slug = branch_slug(name, "s-1");
            assert!(!slug.is_empty() && !slug.starts_with('-') && !slug.ends_with('-') && !slug.contains(".."), "{name} → {slug}");
            assert!(slug.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'), "{name} → {slug}");
        }
    }

    #[test]
    fn host_and_session_ids_are_checked() {
        assert!(valid_host("laptop"));
        assert!(valid_host("DESKTOP-7Q2"));
        assert!(!valid_host(""));
        assert!(!valid_host("a/b"));
        assert!(!valid_host(&"h".repeat(65)));
        assert!(valid_sid("19b3a1c-4"));
        assert!(!valid_sid("../x"));
        assert!(!valid_sid(""));
    }
}
