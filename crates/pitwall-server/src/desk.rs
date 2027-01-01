//! The desk between agents and the board page (T-046).
//!
//! An agent's board tool (`pitwall-mcp`'s `board.rs`) becomes an *ask*: the page
//! open in the browser takes it with a long poll (`GET /api/desk`), carries
//! it out (places a card, types a message, shows a question) and answers
//! (`POST /api/desk/{id}`); the answer is the tool's result. Each ask goes to
//! one page only, so two open tabs never start the same agent twice. With no
//! page open the tool says so at once.
//!
//! `read_terminal` asks the page only which session a card name stands for,
//! then reads the screen here, from the session's recent output, so it works
//! for cards the page is not showing.
//!
//! In server mode each member has their own pages: an ask goes to the page
//! of the member whose terminal made the call (the session's owner; else the
//! member in the agent's name, `claude@besir`; else root), and «the board is
//! not open» means that member's.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use pitwall_mcp::{Board, BoardCaller, BoardFuture};
use serde::Serialize;
use serde_json::{Value, json};
use tokio::sync::{Notify, oneshot};

use crate::sessions::Sessions;

/// How long a page's poll waits for an ask before answering with none.
pub const POLL_WAIT: Duration = Duration::from_secs(20);

/// A page that has not polled for this long is taken as gone.
const PAGE_GONE: Duration = Duration::from_secs(8);

/// How long an agent waits for the page to carry out an ask.
const ASK_TIMEOUT: Duration = Duration::from_secs(45);

/// Questions left for one person's closed page, at most (T-175).
const MAX_LEFT: usize = 20;

/// The desk tool that carries a line for the Thread (T-179).
pub const THREAD_NOTE: &str = "thread_note";

/// Thread lines kept for one person's closed page, at most; older ones drop.
const MAX_NOTES: usize = 100;

/// What an agent hears when its question is left for a closed page.
pub const LEFT: &str = "The person's board page is closed: your question waits for them and shows under the bell when they open it; their answer is typed into your terminal as `[insan]: …`. Carry on with what does not depend on it.";

/// What an agent hears when its reply is left for a closed page (T-210).
pub const REPLY_LEFT: &str = "The person's board page is closed: your reply waits and shows in the Thread when they open it.";

/// What an agent hears when it says what it is doing and no page shows it (T-213).
pub const SAY_UNSEEN: &str = "nobody is watching the board now";

/// How long a `say` waits for the page: the agent should not stand still for it.
const SAY_TIMEOUT: Duration = Duration::from_secs(5);

/// What an agent hears when the page took too long.
const NO_ANSWER: &str = "the board did not answer in time: is its page still open?";

/// What an agent hears when no page of its person is open and the server cannot answer for it.
const NOT_OPEN: &str = "the board is not open in a browser: ask the person to open Pitwall's page, then try again";

/// Lines `read_terminal` gives without being told, and at most.
const SCREEN_LINES: usize = 60;
const SCREEN_LINES_MAX: usize = 200;

/// One board call, as the page sees it.
#[derive(Debug, Clone, Serialize)]
pub struct Ask {
    pub id: u64,
    pub tool: String,
    /// The calling agent's name.
    pub agent: String,
    /// Its terminal session, if its client said.
    pub session: Option<String>,
    pub args: Value,
}

struct Open {
    ask: Ask,
    /// Whose pages may take it; `None`: any (local mode).
    member: Option<String>,
    taken: bool,
    reply: oneshot::Sender<Result<String, String>>,
}

/// The pages of one member (or, in local mode, all pages).
#[derive(Default)]
struct Pages {
    /// Polls waiting now; while one waits a page is there.
    polling: usize,
    last_poll: Option<Instant>,
}

#[derive(Default)]
struct Inner {
    next: u64,
    open: VecDeque<Open>,
    pages: HashMap<Option<String>, Pages>,
}

#[derive(Default)]
pub struct Desk {
    inner: Mutex<Inner>,
    changed: Notify,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Counts a poll as waiting until it is dropped (answered or cancelled).
struct Polling<'a>(&'a Desk, Option<String>);

impl Drop for Polling<'_> {
    fn drop(&mut self) {
        let mut inner = lock(&self.0.inner);
        let pages = inner.pages.entry(self.1.take()).or_default();
        pages.polling -= 1;
        pages.last_poll = Some(Instant::now());
    }
}

impl Desk {
    /// Whether a page of `member` (server mode; `None`: any page) is open.
    pub fn page_open(&self, member: Option<&str>) -> bool {
        Self::page_there(&lock(&self.inner), member)
    }

    fn page_there(inner: &Inner, member: Option<&str>) -> bool {
        inner
            .pages
            .get(&member.map(str::to_string))
            .is_some_and(|pages| pages.polling > 0 || pages.last_poll.is_some_and(|at| at.elapsed() < PAGE_GONE))
    }

    /// Hands `tool` to a page of `member` (server mode; `None`: any page)
    /// and waits for its answer.
    pub async fn ask_for(&self, member: Option<&str>, caller: &BoardCaller, tool: &str, args: Value, timeout: Duration) -> Result<String, String> {
        let (reply, answer) = oneshot::channel();
        let id = {
            let mut inner = lock(&self.inner);
            if !Self::page_there(&inner, member) {
                return Err(NOT_OPEN.into());
            }
            inner.next += 1;
            let id = inner.next;
            let ask = Ask {
                id,
                tool: tool.into(),
                agent: caller.agent.clone(),
                session: caller.session.clone(),
                args,
            };
            inner.open.push_back(Open { ask, member: member.map(str::to_string), taken: false, reply });
            id
        };
        self.changed.notify_waiters();
        match tokio::time::timeout(timeout, answer).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err("the board dropped the request".into()),
            Err(_) => {
                lock(&self.inner).open.retain(|open| open.ask.id != id);
                Err(NO_ANSWER.into())
            }
        }
    }

    /// Leaves `tool` for a page of `member` that opens later, without
    /// waiting for its answer (T-175): a question asked at night is seen in
    /// the morning. At most [`MAX_LEFT`] wait for one person.
    pub fn leave_for(&self, member: Option<&str>, caller: &BoardCaller, tool: &str, args: Value) -> Result<(), String> {
        {
            let mut inner = lock(&self.inner);
            let waiting = inner.open.iter().filter(|open| !open.taken && open.member.as_deref() == member && open.ask.tool == tool).count();
            if waiting >= MAX_LEFT {
                return Err(format!("{waiting} questions already wait for the person: carry on, and ask again once they have answered"));
            }
            inner.next += 1;
            let id = inner.next;
            // Nobody waits for the page's answer: the person answers in the terminal.
            let (reply, _) = oneshot::channel();
            let ask = Ask { id, tool: tool.into(), agent: caller.agent.clone(), session: caller.session.clone(), args };
            inner.open.push_back(Open { ask, member: member.map(str::to_string), taken: false, reply });
        }
        self.changed.notify_waiters();
        Ok(())
    }

    /// Leaves a line for the Thread of `member`'s next page (T-179): what an
    /// agent said while the page was closed. Nobody waits for it; past
    /// [`MAX_NOTES`] the oldest is dropped, as the message itself was delivered.
    pub fn note_for(&self, member: Option<&str>, caller: &BoardCaller, args: Value) {
        self.line_for(member, caller, THREAD_NOTE, args);
    }

    /// Leaves `tool` for the next page of `member` as [`Self::note_for`] does:
    /// at most [`MAX_NOTES`] of the same tool wait, the oldest dropped.
    fn line_for(&self, member: Option<&str>, caller: &BoardCaller, tool: &str, args: Value) {
        {
            let mut inner = lock(&self.inner);
            inner.next += 1;
            let id = inner.next;
            let (reply, _) = oneshot::channel();
            let ask = Ask { id, tool: tool.into(), agent: caller.agent.clone(), session: caller.session.clone(), args };
            inner.open.push_back(Open { ask, member: member.map(str::to_string), taken: false, reply });
            let mine = |open: &Open| !open.taken && open.member.as_deref() == member && open.ask.tool == tool;
            while inner.open.iter().filter(|open| mine(open)).count() > MAX_NOTES {
                let Some(oldest) = inner.open.iter().position(mine) else { break };
                inner.open.remove(oldest);
            }
        }
        self.changed.notify_waiters();
    }

    /// The asks for `member` (server mode; `None`: all) no page has taken
    /// yet, waiting up to `wait` for one; they are this page's now. Empty
    /// when the wait runs out.
    pub async fn poll_for(&self, member: Option<&str>, wait: Duration) -> Vec<Ask> {
        let member = member.map(str::to_string);
        lock(&self.inner).pages.entry(member.clone()).or_default().polling += 1;
        let _polling = Polling(self, member.clone());
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            // Registered before looking, so an ask made in between still wakes us.
            let changed = self.changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            {
                let mut inner = lock(&self.inner);
                let fresh: Vec<Ask> = inner
                    .open
                    .iter_mut()
                    .filter(|open| !open.taken && open.member == member)
                    .map(|open| {
                        open.taken = true;
                        open.ask.clone()
                    })
                    .collect();
                if !fresh.is_empty() {
                    return fresh;
                }
            }
            if tokio::time::timeout_at(deadline, changed).await.is_err() {
                return Vec::new();
            }
        }
    }

    /// The answer of a page of `member` to ask `id`. False if there is no
    /// such open ask for them.
    pub fn answer_for(&self, member: Option<&str>, id: u64, result: Result<String, String>) -> bool {
        let open = {
            let mut inner = lock(&self.inner);
            let Some(index) = inner.open.iter().position(|open| open.ask.id == id && open.member.as_deref() == member) else {
                return false;
            };
            inner.open.remove(index)
        };
        open.is_some_and(|open| open.reply.send(result).is_ok())
    }
}

/// The board tools, carried out through the desk and the sessions.
pub struct DeskBoard {
    pub desk: Arc<Desk>,
    pub sessions: Arc<Sessions>,
    /// A message waits while its terminal's person types (T-186).
    pub typing: Arc<crate::typing::Typing>,
    /// How much other people's agents may write to an agent (T-187).
    pub limits: Arc<crate::limit::Limits>,
    /// Other cards' changes, read through a short cache (T-188).
    pub overlaps: Arc<crate::overlap::Overlaps>,
    /// Server mode: who wrote to someone else's terminal (T-189).
    pub audit: Option<Arc<crate::audit::Audit>>,
    /// Server mode: root's name, whose pages take the asks of agents
    /// without a member. `None`: local mode, any page takes any ask.
    pub root: Option<String>,
    /// Server mode: the board file, so an agent's workspace is known from
    /// its card without a page open (T-168).
    pub board: Option<std::path::PathBuf>,
    /// Server mode: the runners, to read what a card changed (T-172).
    pub runners: Option<Arc<crate::runners::Runners>>,
}

impl DeskBoard {
    /// Whose pages take `caller`'s asks: the owner of its terminal, else the
    /// member in its name (`claude@besir`), else root. `None` in local mode.
    fn member_of(&self, caller: &BoardCaller) -> Option<String> {
        let root = self.root.as_ref()?;
        let owner = caller.session.as_deref().and_then(|id| self.sessions.get(id)).and_then(|live| live.owner().map(str::to_string));
        let named = caller.agent.split_once('@').map(|(_, member)| member.to_string());
        Some(owner.or(named).unwrap_or_else(|| root.clone()))
    }
}

impl DeskBoard {
    /// `card_changes {name}` (T-172): the card is found in the caller's own
    /// tab in the board file, so no page needs to be open, and its runner
    /// reads what it changed.
    async fn card_changes(&self, caller: &BoardCaller, args: &Value) -> Result<String, String> {
        let name = args.get("name").and_then(Value::as_str).map(str::trim).filter(|n| !n.is_empty()).ok_or("give the card's name, as board_status shows it")?;
        let (Some(runners), Some(path)) = (self.runners.as_ref(), self.board.as_deref()) else {
            return Err("a card's changes are shown in server mode, where cards run on the members' runners".into());
        };
        let mine = caller.session.as_deref().ok_or("you have no card on the board")?;
        let bytes = tokio::fs::read(path).await.map_err(|err| format!("cannot read the board: {err}"))?;
        let board: Value = serde_json::from_slice(&bytes).map_err(|err| format!("cannot read the board: {err}"))?;
        let tab = crate::board_view::tab_of_session(&board, mine).ok_or("your card is not on the board")?;
        let sid = crate::board_view::session_named(&board, &tab, name).ok_or_else(|| format!("no card «{name}» with a terminal in your workspace; board_status lists them"))?;
        let live = self.sessions.get(&sid).ok_or_else(|| format!("«{name}» has no running process"))?;
        let remote = live.remote().ok_or_else(|| format!("«{name}» does not run on a runner"))?;
        let conn = runners.get(&remote.runner).ok_or_else(|| format!("«{name}» runs on {}, which is not connected now", remote.runner))?;
        if !conn.features.iter().any(|f| f == pitwall_proto::FEATURE_CHANGES) {
            return Err(format!("«{name}» runs on {}, whose pitwall-runner is too old to tell; its owner should update it", conn.id));
        }
        match runners.ask_within(&conn, pitwall_proto::Ask::Changes { sid: sid.clone() }, crate::CHANGES_WAIT).await {
            Ok(pitwall_proto::Answer::Value { mut value }) => {
                // The files other cards of this workspace change too (T-188); the caller is in it.
                self.overlaps.note(&sid, &value);
                let others = self.overlaps.others(runners, &self.sessions, &board, &sid, &value, |_| true).await;
                value["overlaps"] = crate::overlap::listed(&others);
                Ok(describe_changes(name, &value))
            }
            Ok(pitwall_proto::Answer::Error { message }) => Err(message),
            Ok(pitwall_proto::Answer::Dirs { .. }) => Err("the runner answered something else".into()),
            Err(crate::runners::AskError::Away) => Err(format!("{} is not connected now", conn.id)),
            Err(crate::runners::AskError::Timeout) => Err(format!("{} did not answer in 20 s", conn.id)),
        }
    }
}

impl DeskBoard {
    /// `board_status`, `read_terminal` and `send_message` from the board file
    /// and the sessions, while the caller's person has no page open (T-173).
    async fn pageless(&self, caller: &BoardCaller, tool: &str, args: &Value) -> Result<String, String> {
        use crate::pageless::{self, Card};
        // Without its card in the board file (not saved yet, or no terminal), only the page can tell.
        let path = self.board.as_deref().ok_or(NOT_OPEN)?;
        let mine = caller.session.as_deref().ok_or(NOT_OPEN)?;
        let bytes = tokio::fs::read(path).await.map_err(|_| NOT_OPEN)?;
        let board: Value = serde_json::from_slice(&bytes).map_err(|_| NOT_OPEN)?;
        let me = pageless::card_of(&board, mine).ok_or(NOT_OPEN)?;
        let named = |key: &str| -> Result<Card, String> {
            let name = args.get(key).and_then(Value::as_str).unwrap_or_default();
            pageless::card_named(&board, &me.tab, name)
                .ok_or_else(|| format!("no card named «{name}» in workspace «{}»; board_status lists them", pageless::tab_name(&board, &me.tab)))
        };
        let running = |card: &Card| card.session.as_deref().and_then(|sid| self.sessions.get(sid)).filter(|live| !live.exited());
        match tool {
            "board_status" => Ok(pageless::describe(&board, &me, |card| match running(card).map(|live| live.info().status) {
                Some(crate::sessions::Status::Running) => "working",
                Some(crate::sessions::Status::Idle) => "ready",
                _ => "ended",
            })),
            "read_terminal" => {
                let card = named("name")?;
                let live = running(&card).ok_or_else(|| format!("«{}» has no running process", card.name))?;
                let lines = args.get("lines").and_then(Value::as_u64).map_or(SCREEN_LINES, |n| (n as usize).clamp(1, SCREEN_LINES_MAX));
                let screen = live.screen(lines);
                Ok(if screen.is_empty() { "(the screen is empty)".into() } else { screen })
            }
            "send_message" => {
                let card = named("to")?;
                if !pageless::may_talk(&board, &me, &card) {
                    return Err(format!("«{}» is not wired to you: messages go along the flow (board_status says whom you may message)", card.name));
                }
                let live = running(&card).ok_or_else(|| format!("«{}» has no running process", card.name))?;
                // Another person's agent (D-019): both are agents and both people are in the workspace.
                let sender = self.sessions.get(mine).and_then(|s| s.owner().map(str::to_string));
                if let (Some(sender), Some(owner)) = (sender.as_deref(), live.owner())
                    && sender != owner
                {
                    let sid = card.session.as_deref().unwrap_or_default();
                    if me.agent == "shell" || card.agent == "shell" || !crate::wired_mates(&board, mine, sid, sender, owner) {
                        return Err(format!("«{}» is another person's terminal you may not type into", card.name));
                    }
                    // Within the hour's limit, and not to a card that takes none (T-187).
                    self.limits.check(Some(&board), sender, sid, owner).map_err(|refusal| refusal.say(&card.name))?;
                }
                let text = args.get("text").and_then(Value::as_str).unwrap_or_default();
                let line = pageless::message(&me.name, text).ok_or("the message is empty")?;
                // To someone else's terminal: written down with its text (T-189).
                if let (Some(log), Some(owner), Some(sender)) = (&self.audit, live.owner(), sender.as_deref())
                    && owner != sender
                {
                    log.record(crate::audit::Entry::new(sender, &live.id, owner, "message").agent(me.name.clone()).card(Some(card.name.clone())).text(&line));
                }
                let delivery = self.typing.message(&live, line.clone(), true).await?;
                tracing::info!(from = %me.name, to = %card.name, ?delivery, "message without a page");
                // Their Threads show it when their pages open (T-179).
                let shown = line.trim_start_matches(&format!("[{}]: ", me.name)).to_string();
                let at = now_ms();
                let note = serde_json::json!({ "from": me.name, "to": card.name, "text": shown, "at": at });
                let from_member = self.member_of(caller);
                self.desk.note_for(from_member.as_deref(), caller, note.clone());
                if let Some(owner) = live.owner()
                    && from_member.as_deref() != Some(owner)
                {
                    self.desk.note_for(Some(owner), caller, note);
                }
                Ok(match delivery {
                    crate::typing::Delivery::Typed => format!("Sent to «{}».", card.name),
                    crate::typing::Delivery::Queued { place } => format!("Queued for «{}»: its person is typing there; it is typed once they stop ({place} waiting).", card.name),
                })
            }
            _ => Err(format!("{tool} waits for the person's board page")),
        }
    }
}

/// Milliseconds since the Unix epoch, as the page counts time.
fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// What a card changed, as `Ask::Changes` answers it, in a few lines for an agent.
pub fn describe_changes(name: &str, changes: &Value) -> String {
    let text = |key: &str| changes.get(key).and_then(Value::as_str);
    let mut out = format!("«{name}»");
    match (text("branch"), text("head")) {
        (Some(branch), Some(head)) => out += &format!(" · branch {branch} ({head})"),
        (Some(branch), None) => out += &format!(" · branch {branch}, no commits yet"),
        (None, Some(head)) => out += &format!(" · detached at {head}"),
        (None, None) => out += " · no commits yet",
    }
    let base = changes.get("base").filter(|b| b.is_object());
    let base_name = base.and_then(|b| b.get("name")).and_then(Value::as_str);
    if let (Some(base), Some(base_name)) = (base, base_name) {
        let count = |key: &str| base.get(key).and_then(Value::as_u64).unwrap_or(0);
        out += &format!(" · {} ahead, {} behind {base_name}", count("ahead"), count("behind"));
    }
    if let Some(path) = text("path") {
        out += &format!("\nFolder: {path}");
    }
    let files = changes.get("files").and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
    if files.is_empty() {
        out += "\nNothing uncommitted.";
    } else {
        let more = if changes.get("files_truncated").and_then(Value::as_bool) == Some(true) { "+" } else { "" };
        out += &format!("\nNot committed ({}{more}):", files.len());
        for file in files {
            let path = file.get("path").and_then(Value::as_str).unwrap_or("?");
            let mark = match file.get("status").and_then(Value::as_str) {
                Some("added") => "A",
                Some("deleted") => "D",
                Some("renamed") => "R",
                Some("untracked") => "?",
                Some("conflict") => "!",
                _ => "M",
            };
            out += &format!("\n  {mark} {path}");
            if let (Some(added), Some(removed)) = (file.get("added").and_then(Value::as_u64), file.get("removed").and_then(Value::as_u64)) {
                out += &format!("  +{added} -{removed}");
            }
            if file.get("staged").and_then(Value::as_bool) == Some(true) {
                out += "  (staged)";
            }
        }
    }
    let commits = changes.get("commits").and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
    let own = changes.get("commits_own").and_then(Value::as_bool) == Some(true);
    match (commits.is_empty(), own, base_name) {
        (true, true, Some(base)) => out += &format!("\nNo commits of its own since {base} yet."),
        (true, _, _) => out += "\nNo commits yet.",
        (false, true, Some(base)) => out += &format!("\nIts commits since {base} ({}):", commits.len()),
        (false, _, _) => out += &format!("\nLast commits ({}):", commits.len()),
    }
    for commit in commits {
        let field = |key: &str| commit.get(key).and_then(Value::as_str).unwrap_or("");
        out += &format!("\n  {} {} ({})", field("hash"), field("subject"), field("author"));
    }
    // Other cards of the workspace that change the same files (T-188).
    let overlaps = changes.get("overlaps").and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
    if !overlaps.is_empty() {
        out += "\nSame files as other cards in this workspace (agree who changes what):";
        for overlap in overlaps {
            let path = overlap.get("path").and_then(Value::as_str).unwrap_or("?");
            let by: Vec<String> = overlap
                .get("others")
                .and_then(Value::as_array)
                .map_or(&[][..], Vec::as_slice)
                .iter()
                .map(|other| {
                    let card = other.get("card").and_then(Value::as_str).unwrap_or("?");
                    match other.get("owner").and_then(Value::as_str) {
                        Some(owner) => format!("«{card}» ({owner})"),
                        None => format!("«{card}»"),
                    }
                })
                .collect();
            out += &format!("\n  {path} — {}", by.join(", "));
        }
    }
    out
}

/// What the caller's card changed, as a note under its task's result (T-178).
/// Lists are cut short: the note is for people and agents to read.
pub fn changes_note(changes: &Value) -> String {
    const FILES: usize = 20;
    const COMMITS: usize = 10;
    let text = |key: &str| changes.get(key).and_then(Value::as_str);
    let mut lines = vec!["**Kartın dəyişiklikləri** (server `finish_task` anında kartın qovluğundan oxudu):".to_string()];
    let base = changes.get("base").filter(|b| b.is_object());
    let base_name = base.and_then(|b| b.get("name")).and_then(Value::as_str);
    let mut branch = match (text("branch"), text("head")) {
        (Some(branch), Some(head)) => format!("- Branch `{branch}` (`{head}`)"),
        (Some(branch), None) => format!("- Branch `{branch}`, hələ commit yoxdur"),
        (None, Some(head)) => format!("- Branch-siz, `{head}` üstündə"),
        (None, None) => "- Hələ commit yoxdur".to_string(),
    };
    if let (Some(base), Some(name)) = (base, base_name) {
        let count = |key: &str| base.get(key).and_then(Value::as_u64).unwrap_or(0);
        branch += &format!(", `{name}`-dən {} irəli, {} geri", count("ahead"), count("behind"));
    }
    lines.push(branch);
    let files = changes.get("files").and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
    if files.is_empty() {
        lines.push("- Commit olunmamış dəyişiklik yoxdur".into());
    } else {
        let more = if changes.get("files_truncated").and_then(Value::as_bool) == Some(true) { "+" } else { "" };
        let shown: Vec<String> = files
            .iter()
            .take(FILES)
            .map(|file| {
                let path = file.get("path").and_then(Value::as_str).unwrap_or("?");
                let mark = match file.get("status").and_then(Value::as_str) {
                    Some("added") => "A",
                    Some("deleted") => "D",
                    Some("renamed") => "R",
                    Some("untracked") => "?",
                    Some("conflict") => "!",
                    _ => "M",
                };
                match (file.get("added").and_then(Value::as_u64), file.get("removed").and_then(Value::as_u64)) {
                    (Some(added), Some(removed)) => format!("`{mark} {path}` +{added} −{removed}"),
                    _ => format!("`{mark} {path}`"),
                }
            })
            .collect();
        let rest = files.len().saturating_sub(FILES);
        let tail = if rest > 0 { format!(" və daha {rest}") } else { String::new() };
        lines.push(format!("- Commit olunmamış ({}{more}): {}{tail}", files.len(), shown.join(", ")));
    }
    let commits = changes.get("commits").and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
    if !commits.is_empty() {
        let own = changes.get("commits_own").and_then(Value::as_bool) == Some(true);
        let head = match (own, base_name) {
            (true, Some(base)) => format!("- Öz commit-ləri (`{base}`-dən sonra, {}):", commits.len()),
            _ => format!("- Son commit-lər ({}):", commits.len()),
        };
        lines.push(head);
        for commit in commits.iter().take(COMMITS) {
            let field = |key: &str| commit.get(key).and_then(Value::as_str).unwrap_or("");
            lines.push(format!("  - `{}` {}", field("hash"), field("subject")));
        }
    }
    lines.join("\n")
}

impl DeskBoard {
    /// The changes of the caller's own card, for `finish_task` (T-178): only
    /// in server mode, from a runner new enough to tell. Never asks a page.
    async fn own_changes(&self, caller: &BoardCaller) -> Result<String, String> {
        let runners = self.runners.as_ref().ok_or("local mode")?;
        let sid = caller.session.clone().ok_or("no card")?;
        let live = self.sessions.get(&sid).ok_or("no running process")?;
        let remote = live.remote().ok_or("not on a runner")?;
        let conn = runners.get(&remote.runner).ok_or("its runner is not connected")?;
        if !conn.features.iter().any(|f| f == pitwall_proto::FEATURE_CHANGES) {
            return Err("its runner is too old to tell".into());
        }
        match runners.ask_within(&conn, pitwall_proto::Ask::Changes { sid }, OWN_CHANGES_WAIT).await {
            Ok(pitwall_proto::Answer::Value { value }) => Ok(changes_note(&value)),
            Ok(pitwall_proto::Answer::Error { message }) => Err(message),
            Ok(pitwall_proto::Answer::Dirs { .. }) => Err("the runner answered something else".into()),
            Err(_) => Err("the runner did not answer".into()),
        }
    }
}

/// How long the server waits for a card's changes when its task is handed in.
const OWN_CHANGES_WAIT: Duration = Duration::from_secs(8);

impl Board for DeskBoard {
    fn call(&self, caller: BoardCaller, tool: &'static str, args: Value) -> BoardFuture<'_> {
        Box::pin(async move {
            if tool == "card_changes" {
                return self.card_changes(&caller, &args).await;
            }
            if tool == "own_changes" {
                return self.own_changes(&caller).await;
            }
            let member = self.member_of(&caller);
            let member = member.as_deref();
            // Its person's page is closed: the server answers what it can (T-173).
            if matches!(tool, "board_status" | "read_terminal" | "send_message") && self.board.is_some() && !self.desk.page_open(member) {
                return self.pageless(&caller, tool, &args).await;
            }
            // A question waits for the page instead (T-175).
            if tool == "ask_human" && !self.desk.page_open(member) {
                let asked = args.get("question").and_then(Value::as_str).is_some_and(|q| !q.trim().is_empty());
                if !asked {
                    return Err("the question is empty".into());
                }
                self.desk.leave_for(member, &caller, tool, args)?;
                tracing::info!(agent = %caller.agent, "a question waits for a closed page");
                return Ok(LEFT.into());
            }
            // A reply waits too, with the time it was said (T-210).
            if tool == "reply" && !self.desk.page_open(member) {
                let mut args = args;
                args["at"] = json!(now_ms());
                self.desk.line_for(member, &caller, tool, args);
                return Ok(REPLY_LEFT.into());
            }
            // What it is doing now is live news: with no page to show it, it is dropped (T-213).
            if tool == "say" {
                return match self.desk.ask_for(member, &caller, tool, args, SAY_TIMEOUT).await {
                    Err(why) if why == NOT_OPEN || why == NO_ANSWER => Ok(SAY_UNSEEN.into()),
                    said => said,
                };
            }
            if tool != "read_terminal" {
                return self.desk.ask_for(member, &caller, tool, args, ASK_TIMEOUT).await;
            }
            let lines = args
                .get("lines")
                .and_then(Value::as_u64)
                .map_or(SCREEN_LINES, |n| (n as usize).clamp(1, SCREEN_LINES_MAX));
            let name = args.get("name").cloned().unwrap_or(Value::Null);
            let session = self.desk.ask_for(member, &caller, "resolve", json!({ "name": name }), ASK_TIMEOUT).await?;
            let live = self
                .sessions
                .get(session.trim())
                .ok_or("that card has no running process")?;
            let screen = live.screen(lines);
            Ok(if screen.is_empty() { "(the screen is empty)".into() } else { screen })
        })
    }

    fn workspace(&self, caller: BoardCaller) -> BoardFuture<'_> {
        Box::pin(async move {
            if let (Some(path), Some(session)) = (self.board.as_deref(), caller.session.as_deref()) {
                let board = tokio::fs::read(path).await.ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
                if let Some(tab) = board.as_ref().and_then(|board| crate::board_view::tab_of_session(board, session)) {
                    return Ok(tab);
                }
            }
            let member = self.member_of(&caller);
            self.desk.ask_for(member.as_deref(), &caller, "workspace", json!({}), ASK_TIMEOUT).await
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn caller() -> BoardCaller {
        BoardCaller {
            agent: "claude".into(),
            session: Some("1-1".into()),
        }
    }

    #[tokio::test]
    async fn on_the_server_an_agents_workspace_is_its_cards_tab_without_a_page() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("board.canvas");
        let board = json!({"nodes": [
            {"id": "a", "type": "text", "text": "", "orch": {"kind": "terminal", "tab": "ws-besir", "session": "1-1"}},
            {"id": "b", "type": "text", "text": "", "orch": {"kind": "terminal", "tab": "ws-omer", "session": "2-2"}},
        ], "edges": []});
        std::fs::write(&path, board.to_string()).unwrap();
        let desk = DeskBoard {
            desk: Arc::new(Desk::default()),
            sessions: Arc::new(Sessions::default()),
            typing: Arc::default(),
            limits: Arc::default(),
            overlaps: Arc::default(),
            audit: None,
            root: Some("k4".into()),
            board: Some(path),
            runners: None,
        };
        assert_eq!(desk.workspace(caller()).await.as_deref(), Ok("ws-besir"));
        // A terminal with no card asks the page, and there is none.
        let stray = BoardCaller { agent: "claude".into(), session: Some("9-9".into()) };
        assert!(desk.workspace(stray).await.unwrap_err().contains("not open"));
    }

    #[tokio::test]
    async fn a_question_asked_with_the_page_closed_waits_for_it() {
        let desk = DeskBoard { desk: Arc::new(Desk::default()), sessions: Arc::new(Sessions::default()), typing: Arc::default(), limits: Arc::default(), overlaps: Arc::default(), audit: None, root: Some("k4".into()), board: None, runners: None };
        let asked = desk.call(caller(), "ask_human", json!({ "question": "Hansı branch?", "options": ["main", "dev"] })).await;
        assert_eq!(asked.as_deref(), Ok(LEFT), "the agent hears at once that it waits");
        assert!(desk.call(caller(), "ask_human", json!({ "question": "  " })).await.unwrap_err().contains("empty"));

        // At most 20 wait for one person.
        for n in 1..20 {
            assert_eq!(desk.call(caller(), "ask_human", json!({ "question": format!("sual {n}") })).await.as_deref(), Ok(LEFT));
        }
        let full = desk.call(caller(), "ask_human", json!({ "question": "bir də" })).await.unwrap_err();
        assert!(full.contains("20 questions already wait"), "{full}");

        // The page that opens later takes them, as any ask; its answer goes nowhere and is fine.
        let member = desk.member_of(&caller());
        let asks = desk.desk.poll_for(member.as_deref(), Duration::from_millis(50)).await;
        assert_eq!(asks.len(), 20);
        assert_eq!((asks[0].tool.as_str(), asks[0].args["question"].as_str()), ("ask_human", Some("Hansı branch?")));
        assert_eq!(asks[0].session.as_deref(), Some("1-1"));
        desk.desk.answer_for(member.as_deref(), asks[0].id, Ok("shown".into()));
        assert!(desk.desk.poll_for(member.as_deref(), Duration::from_millis(20)).await.is_empty(), "each is taken once");
    }

    #[tokio::test]
    async fn a_reply_said_with_the_page_closed_waits_with_its_time() {
        let desk = DeskBoard { desk: Arc::new(Desk::default()), sessions: Arc::new(Sessions::default()), typing: Arc::default(), limits: Arc::default(), overlaps: Arc::default(), audit: None, root: Some("k4".into()), board: None, runners: None };
        let before = now_ms();
        for n in 0..(MAX_NOTES + 1) {
            let said = desk.call(caller(), "reply", json!({ "text": format!("cavab {n}"), "suggestions": ["Davam et"] })).await;
            assert_eq!(said.as_deref(), Ok(REPLY_LEFT));
        }
        // Replies do not take the questions' places.
        assert_eq!(desk.call(caller(), "ask_human", json!({ "question": "hə?" })).await.as_deref(), Ok(LEFT));

        let member = desk.member_of(&caller());
        let asks = desk.desk.poll_for(member.as_deref(), Duration::from_millis(50)).await;
        let replies: Vec<&Ask> = asks.iter().filter(|a| a.tool == "reply").collect();
        assert_eq!(replies.len(), MAX_NOTES);
        assert_eq!(replies[0].args["text"], "cavab 1", "the oldest dropped");
        assert_eq!(replies[0].args["suggestions"], json!(["Davam et"]));
        assert_eq!(replies[0].session.as_deref(), Some("1-1"));
        assert!(replies[0].args["at"].as_u64().unwrap() >= before);
    }

    #[tokio::test]
    async fn a_say_goes_to_an_open_page_and_is_dropped_without_one() {
        let desk = DeskBoard { desk: Arc::new(Desk::default()), sessions: Arc::new(Sessions::default()), typing: Arc::default(), limits: Arc::default(), overlaps: Arc::default(), audit: None, root: Some("k4".into()), board: None, runners: None };
        let member = desk.member_of(&caller());
        let say = |text: &str| desk.call(caller(), "say", json!({ "text": text }));

        // Nobody is there: no error, and nothing waits for the page that opens later.
        assert_eq!(say("App.tsx oxuyuram").await.as_deref(), Ok(SAY_UNSEEN));
        assert!(desk.desk.poll_for(member.as_deref(), Duration::from_millis(20)).await.is_empty());

        // The page is open now: it gets the line as an ask, and its answer is the agent's.
        let page = async {
            let asks = desk.desk.poll_for(member.as_deref(), Duration::from_secs(2)).await;
            assert_eq!(asks.len(), 1);
            assert_eq!((asks[0].tool.as_str(), &asks[0].args), ("say", &json!({ "text": "testlər keçdi" })));
            assert_eq!(asks[0].session.as_deref(), Some("1-1"));
            desk.desk.answer_for(member.as_deref(), asks[0].id, Ok("shown on the board".into()));
        };
        let (said, ()) = tokio::join!(say("testlər keçdi"), page);
        assert_eq!(said.as_deref(), Ok("shown on the board"));
    }

    #[tokio::test]
    async fn a_say_the_page_never_answers_is_no_error_and_does_not_stay() {
        let desk = DeskBoard { desk: Arc::new(Desk::default()), sessions: Arc::new(Sessions::default()), typing: Arc::default(), limits: Arc::default(), overlaps: Arc::default(), audit: None, root: Some("k4".into()), board: None, runners: None };
        let member = desk.member_of(&caller());
        // A page that closed a moment ago still counts as open.
        assert!(desk.desk.poll_for(member.as_deref(), Duration::from_millis(20)).await.is_empty());
        assert_eq!(desk.call(caller(), "say", json!({ "text": "build gedir" })).await.as_deref(), Ok(SAY_UNSEEN));
        assert!(desk.desk.poll_for(member.as_deref(), Duration::from_millis(20)).await.is_empty());
    }

    #[tokio::test]
    async fn thread_notes_wait_apart_from_questions_and_the_oldest_drop() {
        let desk = Desk::default();
        let caller = caller();
        for n in 0..(MAX_NOTES + 5) {
            desk.note_for(Some("besir"), &caller, json!({ "from": "İşçi 1", "to": "Planner", "text": format!("mesaj {n}"), "at": n }));
        }
        desk.leave_for(Some("besir"), &caller, "ask_human", json!({ "question": "hə?" })).expect("notes do not count against questions");
        let asks = desk.poll_for(Some("besir"), Duration::from_millis(50)).await;
        let notes: Vec<&Ask> = asks.iter().filter(|a| a.tool == THREAD_NOTE).collect();
        assert_eq!(notes.len(), MAX_NOTES);
        assert_eq!(notes[0].args["text"], "mesaj 5", "the oldest five dropped");
        assert_eq!(asks.iter().filter(|a| a.tool == "ask_human").count(), 1);
        assert!(desk.poll_for(Some("omer"), Duration::from_millis(20)).await.is_empty(), "another person's page gets none");
    }

    #[test]
    fn a_cards_changes_make_a_short_note_for_its_task() {
        let changes = json!({ "branch": "pitwall/besir/isci-1", "head": "abc1234", "base": { "name": "main", "ahead": 2, "behind": 1 },
            "files": [{ "path": "src/lib.rs", "status": "modified", "added": 10, "removed": 2 }, { "path": "yeni.txt", "status": "untracked" }],
            "files_truncated": false,
            "commits": [{ "hash": "abc1234", "subject": "Kart: lib.rs", "author": "Bəşir", "at_ms": 1 }], "commits_own": true });
        let note = changes_note(&changes);
        assert!(note.starts_with("**Kartın dəyişiklikləri**"), "{note}");
        assert!(note.contains("- Branch `pitwall/besir/isci-1` (`abc1234`), `main`-dən 2 irəli, 1 geri"), "{note}");
        assert!(note.contains("- Commit olunmamış (2): `M src/lib.rs` +10 −2, `? yeni.txt`"), "{note}");
        assert!(note.contains("- Öz commit-ləri (`main`-dən sonra, 1):\n  - `abc1234` Kart: lib.rs"), "{note}");
        assert!(!note.lines().any(|l| l.starts_with('#')), "no headings: they would split the task note's sections\n{note}");

        let many: Vec<Value> = (0..25).map(|n| json!({ "path": format!("f{n}.rs"), "status": "modified" })).collect();
        let note = changes_note(&json!({ "branch": "dev", "files": many, "files_truncated": true, "commits": [] }));
        assert!(note.contains("- Branch `dev`, hələ commit yoxdur"), "{note}");
        assert!(note.contains("(25+)") && note.contains("`M f19.rs` və daha 5") && !note.contains("f20.rs"), "{note}");
        assert!(!note.contains("commit-lər"), "{note}");
    }

    #[test]
    fn a_cards_changes_read_in_a_few_lines() {
        let changes = json!({
            "path": "/home/besir/app/.pitwall/worktrees/isci", "branch": "pitwall/besir/isci", "head": "abc1234",
            "base": { "name": "main", "ahead": 2, "behind": 1 },
            "files": [
                { "path": "src/app.rs", "status": "modified", "staged": false, "added": 12, "removed": 3 },
                { "path": "src/new.rs", "status": "added", "staged": true, "added": 40, "removed": 0 },
                { "path": "docs/q.md", "status": "untracked", "staged": false, "added": null, "removed": null }
            ],
            "files_truncated": false,
            "commits": [{ "hash": "abc1234", "subject": "Kart: yeni modul", "author": "Bəşir", "at_ms": 1 }],
            "commits_own": true
        });
        assert_eq!(
            describe_changes("işçi", &changes),
            "«işçi» · branch pitwall/besir/isci (abc1234) · 2 ahead, 1 behind main\n\
             Folder: /home/besir/app/.pitwall/worktrees/isci\n\
             Not committed (3):\n  M src/app.rs  +12 -3\n  A src/new.rs  +40 -0  (staged)\n  ? docs/q.md\n\
             Its commits since main (1):\n  abc1234 Kart: yeni modul (Bəşir)"
        );
        let clean = json!({ "path": "/r", "branch": "main", "head": "fff0000", "base": null, "files": [], "files_truncated": false, "commits": [], "commits_own": false });
        assert_eq!(describe_changes("x", &clean), "«x» · branch main (fff0000)\nFolder: /r\nNothing uncommitted.\nNo commits yet.");
    }

    #[tokio::test]
    async fn a_cards_changes_need_server_mode_and_a_name() {
        let desk = DeskBoard { desk: Arc::new(Desk::default()), sessions: Arc::new(Sessions::default()), typing: Arc::default(), limits: Arc::default(), overlaps: Arc::default(), audit: None, root: None, board: None, runners: None };
        let local = desk.call(caller(), "card_changes", json!({ "name": "işçi" })).await.unwrap_err();
        assert!(local.contains("server mode"), "{local}");
        let nameless = desk.call(caller(), "card_changes", json!({ "name": "  " })).await.unwrap_err();
        assert!(nameless.contains("card's name"), "{nameless}");
    }

    #[test]
    fn a_card_is_found_by_its_name_in_its_tab_only() {
        let board = json!({ "nodes": [
            { "id": "a", "orch": { "kind": "terminal", "tab": "ws-besir", "name": "İşçi 1", "session": "1-1" } },
            { "id": "b", "orch": { "kind": "terminal", "tab": "ws-omer", "name": "gizli", "session": "2-2" } },
            { "id": "c", "orch": { "kind": "terminal", "tab": "ws-besir", "name": "boş" } }
        ] });
        assert_eq!(crate::board_view::session_named(&board, "ws-besir", "  İşçi 1 ").as_deref(), Some("1-1"));
        assert_eq!(crate::board_view::session_named(&board, "ws-besir", "işçi 1").as_deref(), Some("1-1"), "İ and i are one letter here");
        assert_eq!(crate::board_view::session_named(&board, "ws-besir", "gizli"), None);
        assert_eq!(crate::board_view::session_named(&board, "ws-besir", "boş"), None);
    }

    #[tokio::test]
    async fn without_a_page_an_ask_fails_at_once() {
        let desk = Desk::default();
        let err = desk.ask_for(None, &caller(), "board_status", json!({}), ASK_TIMEOUT).await.unwrap_err();
        assert!(err.contains("not open"), "{err}");
    }

    #[tokio::test]
    async fn a_page_takes_an_ask_once_and_its_answer_is_the_result() {
        let desk = Arc::new(Desk::default());
        let page = {
            let desk = Arc::clone(&desk);
            tokio::spawn(async move {
                let asks = desk.poll_for(None, Duration::from_secs(5)).await;
                assert_eq!(asks.len(), 1);
                assert_eq!(asks[0].tool, "send_message");
                assert_eq!(asks[0].session.as_deref(), Some("1-1"));
                // A second page sees nothing: the ask is taken.
                assert!(desk.poll_for(None, Duration::from_millis(50)).await.is_empty());
                assert!(desk.answer_for(None, asks[0].id, Ok("sent".into())));
                assert!(!desk.answer_for(None, asks[0].id, Ok("again".into())));
            })
        };
        // Let the page start polling.
        tokio::time::sleep(Duration::from_millis(50)).await;
        let result = desk.ask_for(None, &caller(), "send_message", json!({"to": "x"}), ASK_TIMEOUT).await;
        assert_eq!(result.as_deref(), Ok("sent"));
        page.await.unwrap();
    }

    #[tokio::test]
    async fn an_unanswered_ask_times_out_and_is_forgotten() {
        let desk = Arc::new(Desk::default());
        let poller = {
            let desk = Arc::clone(&desk);
            tokio::spawn(async move { desk.poll_for(None, Duration::from_secs(5)).await })
        };
        tokio::time::sleep(Duration::from_millis(50)).await;
        let err = desk
            .ask_for(None, &caller(), "spawn_agent", json!({}), Duration::from_millis(100))
            .await
            .unwrap_err();
        assert!(err.contains("in time"), "{err}");
        let taken = poller.await.unwrap();
        assert!(!desk.answer_for(None, taken[0].id, Ok("late".into())));
    }

    #[tokio::test]
    async fn a_page_that_stopped_polling_is_gone() {
        let desk = Desk::default();
        lock(&desk.inner).pages.entry(None).or_default().last_poll = Some(Instant::now() - PAGE_GONE - Duration::from_secs(1));
        assert!(desk.ask_for(None, &caller(), "board_status", json!({}), ASK_TIMEOUT).await.is_err());
    }

    #[tokio::test]
    async fn each_member_takes_only_their_own_asks() {
        let desk = Arc::new(Desk::default());
        let besir = BoardCaller { agent: "claude@besir".into(), session: None };
        // Ömər's page is open, Bəşir's is not: Bəşir's agent hears so at once.
        let omer_page = {
            let desk = Arc::clone(&desk);
            tokio::spawn(async move { desk.poll_for(Some("omer"), Duration::from_millis(300)).await })
        };
        tokio::time::sleep(Duration::from_millis(50)).await;
        let err = desk.ask_for(Some("besir"), &besir, "board_status", json!({}), ASK_TIMEOUT).await.unwrap_err();
        assert!(err.contains("not open"), "{err}");

        let besir_page = {
            let desk = Arc::clone(&desk);
            tokio::spawn(async move {
                let asks = desk.poll_for(Some("besir"), Duration::from_secs(5)).await;
                assert_eq!(asks.len(), 1);
                assert!(!desk.answer_for(Some("omer"), asks[0].id, Ok("not mine".into())), "another member cannot answer it");
                assert!(desk.answer_for(Some("besir"), asks[0].id, Ok("done".into())));
            })
        };
        tokio::time::sleep(Duration::from_millis(50)).await;
        let result = desk.ask_for(Some("besir"), &besir, "board_status", json!({}), ASK_TIMEOUT).await;
        assert_eq!(result.as_deref(), Ok("done"));
        besir_page.await.unwrap();
        assert!(omer_page.await.unwrap().is_empty(), "Ömər's page saw none of it");
    }
}
