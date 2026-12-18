//! Loops (T-054, P-26): a console is sent the same command again and again,
//! on a schedule, when it goes quiet, or when a text shows in its output,
//! until a goal text shows, its count or time limit is reached, the console
//! ends, or the person stops it. Loops run in the server, so they go on while
//! the page is closed. A loop without a limit is refused.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tokio::sync::broadcast::error::TryRecvError;
use tokio_util::sync::CancellationToken;

use crate::sessions::{Event, Live, Sessions, Status};

/// Loops running at once.
pub const MAX_LOOPS: usize = 32;
pub const MAX_RUNS: u32 = 1000;
pub const MAX_SECS: u64 = 24 * 60 * 60;
/// Ended loops kept for the board to show how they ended.
const KEEP_ENDED: usize = 50;
const MAX_TEXT: usize = 4000;
const MAX_MATCH: usize = 200;
/// How often a loop looks at its console.
const TICK: Duration = Duration::from_millis(200);
/// Between the text and its Enter: agent TUIs otherwise take both as one paste.
const ENTER_DELAY: Duration = Duration::from_millis(150);
/// For an `output` trigger: the console has stopped printing this long.
const SETTLE: Duration = Duration::from_millis(400);
/// Recent output text kept to look for the goal and the trigger text in.
const WINDOW: usize = 16 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Trigger {
    /// Every `secs` seconds, the first run at once.
    Every { secs: u64 },
    /// Each time the console has worked and gone quiet.
    Idle,
    /// Each time `text` shows in the console's output.
    Output { text: String },
}

#[derive(Debug, Clone, Deserialize)]
pub struct Spec {
    pub session: String,
    /// Typed into the console, then Enter.
    pub text: String,
    pub trigger: Trigger,
    /// Done once this shows in the console's output.
    #[serde(default)]
    pub goal: Option<String>,
    #[serde(default)]
    pub max_runs: Option<u32>,
    #[serde(default)]
    pub max_secs: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    Running,
    Done,
    Stopped,
}

#[derive(Debug, Clone, Serialize)]
pub struct Info {
    pub id: String,
    pub session: String,
    pub text: String,
    pub trigger: Trigger,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub goal: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_runs: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_secs: Option<u64>,
    pub runs: u32,
    pub state: State,
    /// How it ended: `goal`, `runs`, `time`, `ended` (the console), `stopped`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub started_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_run_ms: Option<u64>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Refused {
    Invalid(String),
    NoConsole,
    TooMany,
}

struct Entry {
    info: Info,
    cancel: CancellationToken,
}

#[derive(Default)]
pub struct Loops {
    entries: Mutex<BTreeMap<u64, Entry>>,
    next: AtomicU64,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn text_field(what: &str, text: &str, max: usize) -> Result<(), Refused> {
    if text.trim().is_empty() {
        return Err(Refused::Invalid(format!("{what} is empty")));
    }
    if text.len() > max {
        return Err(Refused::Invalid(format!("{what} is longer than {max} bytes")));
    }
    if text.chars().any(char::is_control) {
        return Err(Refused::Invalid(format!("{what} must be one line, without control characters")));
    }
    Ok(())
}

/// Checks a spec; an empty goal counts as none.
fn checked(mut spec: Spec) -> Result<Spec, Refused> {
    text_field("text", &spec.text, MAX_TEXT)?;
    match &spec.trigger {
        Trigger::Every { secs } if !(1..=MAX_SECS).contains(secs) => {
            return Err(Refused::Invalid(format!("every: secs must be 1 to {MAX_SECS}")));
        }
        Trigger::Output { text } => text_field("trigger text", text, MAX_MATCH)?,
        _ => {}
    }
    spec.goal = spec.goal.filter(|goal| !goal.trim().is_empty());
    if let Some(goal) = &spec.goal {
        text_field("goal", goal, MAX_MATCH)?;
    }
    if spec.max_runs.is_none() && spec.max_secs.is_none() {
        return Err(Refused::Invalid("a loop needs a limit: max_runs, max_secs or both".into()));
    }
    if spec.max_runs.is_some_and(|runs| !(1..=MAX_RUNS).contains(&runs)) {
        return Err(Refused::Invalid(format!("max_runs must be 1 to {MAX_RUNS}")));
    }
    if spec.max_secs.is_some_and(|secs| !(1..=MAX_SECS).contains(&secs)) {
        return Err(Refused::Invalid(format!("max_secs must be 1 to {MAX_SECS}")));
    }
    Ok(spec)
}

impl Loops {
    /// Starts a loop on a live console. Needs a Tokio runtime; `shutdown`
    /// ends every loop with the server.
    pub fn start(self: &Arc<Self>, sessions: &Sessions, spec: Spec, shutdown: &CancellationToken) -> Result<Info, Refused> {
        let spec = checked(spec)?;
        let live = sessions.get(&spec.session).filter(|live| !live.exited()).ok_or(Refused::NoConsole)?;
        let mut entries = lock(&self.entries);
        if entries.values().filter(|e| e.info.state == State::Running).count() >= MAX_LOOPS {
            return Err(Refused::TooMany);
        }
        let key = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let info = Info {
            id: format!("L-{key}"),
            session: spec.session.clone(),
            text: spec.text.clone(),
            trigger: spec.trigger.clone(),
            goal: spec.goal.clone(),
            max_runs: spec.max_runs,
            max_secs: spec.max_secs,
            runs: 0,
            state: State::Running,
            reason: None,
            started_ms: now_ms(),
            last_run_ms: None,
        };
        let cancel = shutdown.child_token();
        entries.insert(key, Entry { info: info.clone(), cancel: cancel.clone() });
        let ended: Vec<u64> = entries.iter().filter(|(_, e)| e.info.state != State::Running).map(|(k, _)| *k).collect();
        for old in ended.iter().take(ended.len().saturating_sub(KEEP_ENDED)) {
            entries.remove(old);
        }
        drop(entries);
        tokio::spawn(run(Arc::clone(self), key, live, spec, cancel));
        Ok(info)
    }

    /// Every loop, oldest first.
    pub fn list(&self) -> Vec<Info> {
        lock(&self.entries).values().map(|e| e.info.clone()).collect()
    }

    /// Stops a loop; false if there is no such loop. An ended loop stays as it ended.
    pub fn stop(&self, id: &str) -> bool {
        let mut entries = lock(&self.entries);
        let Some(entry) = entries.values_mut().find(|e| e.info.id == id) else {
            return false;
        };
        if entry.info.state == State::Running {
            entry.cancel.cancel();
            entry.info.state = State::Stopped;
            entry.info.reason = Some("stopped".into());
        }
        true
    }

    fn update(&self, key: u64, change: impl FnOnce(&mut Info)) {
        if let Some(entry) = lock(&self.entries).get_mut(&key) {
            change(&mut entry.info);
        }
    }
}

/// Terminal output as plain text: escape sequences, carriage returns and
/// other control characters left out, UTF-8 split between reads kept whole.
#[derive(Default)]
struct Plain {
    carry: Vec<u8>,
    escape: Escape,
}

#[derive(Default, Clone, Copy, PartialEq, Eq)]
enum Escape {
    #[default]
    None,
    Start,
    Csi,
    Osc,
    OscEnd,
}

impl Plain {
    fn feed(&mut self, bytes: &[u8]) -> String {
        self.carry.extend_from_slice(bytes);
        let (text, rest) = match std::str::from_utf8(&self.carry) {
            Ok(text) => (text.to_string(), Vec::new()),
            Err(err) if err.error_len().is_none() => {
                let cut = err.valid_up_to();
                (String::from_utf8_lossy(&self.carry[..cut]).into_owned(), self.carry[cut..].to_vec())
            }
            Err(_) => (String::from_utf8_lossy(&self.carry).into_owned(), Vec::new()),
        };
        self.carry = rest;
        let mut out = String::with_capacity(text.len());
        for c in text.chars() {
            self.escape = match (self.escape, c) {
                (Escape::None, '\x1b') => Escape::Start,
                (Escape::None, '\n' | '\t') => {
                    out.push(c);
                    Escape::None
                }
                (Escape::None, c) if c.is_control() => Escape::None,
                (Escape::None, c) => {
                    out.push(c);
                    Escape::None
                }
                (Escape::Start, '[') => Escape::Csi,
                (Escape::Start, ']') => Escape::Osc,
                (Escape::Start, _) => Escape::None,
                (Escape::Csi, '\x40'..='\x7e') => Escape::None,
                (Escape::Csi, _) => Escape::Csi,
                (Escape::Osc, '\x07') => Escape::None,
                (Escape::Osc, '\x1b') => Escape::OscEnd,
                (Escape::Osc, _) => Escape::Osc,
                (Escape::OscEnd, _) => Escape::None,
            };
        }
        out
    }
}

fn keep(window: &mut String, text: &str) {
    window.push_str(text);
    if window.len() > WINDOW {
        let mut cut = window.len() - WINDOW;
        while !window.is_char_boundary(cut) {
            cut += 1;
        }
        window.drain(..cut);
    }
}

async fn run(loops: Arc<Loops>, key: u64, live: Arc<Live>, spec: Spec, cancel: CancellationToken) {
    let mut feed = live.attach().events;
    let mut plain = Plain::default();
    let started = Instant::now();
    // Output since the loop started (the goal) and since its last run (the trigger).
    let mut seen = String::new();
    let mut fresh = String::new();
    let mut last_run: Option<Instant> = None;
    let mut runs = 0u32;
    let reason = loop {
        tokio::select! {
            () = cancel.cancelled() => return,
            () = tokio::time::sleep(TICK) => {}
        }
        let mut ended = false;
        loop {
            match feed.try_recv() {
                Ok(Event::Data(bytes)) => {
                    let text = plain.feed(&bytes);
                    keep(&mut seen, &text);
                    keep(&mut fresh, &text);
                }
                // A replay after a server restart: output already seen, or from before the loop.
                Ok(Event::Reset(_)) => {}
                Ok(Event::Exit(_)) | Err(TryRecvError::Closed) => {
                    ended = true;
                    break;
                }
                Err(TryRecvError::Lagged(_)) => {}
                Err(TryRecvError::Empty) => break,
            }
        }
        if spec.goal.as_deref().is_some_and(|goal| seen.contains(goal)) {
            break "goal";
        }
        if ended || live.exited() {
            break "ended";
        }
        if spec.max_runs.is_some_and(|max| runs >= max) {
            break "runs";
        }
        if spec.max_secs.is_some_and(|max| started.elapsed() >= Duration::from_secs(max)) {
            break "time";
        }
        let info = live.info();
        let quiet = Duration::from_millis(info.quiet_ms);
        let since_run = last_run.map(|at| at.elapsed());
        let due = match &spec.trigger {
            Trigger::Every { secs } => since_run.is_none_or(|since| since >= Duration::from_secs(*secs)),
            // Quiet now, after output that came since the last run.
            Trigger::Idle => info.status == Status::Idle && since_run.is_none_or(|since| quiet < since),
            Trigger::Output { text } => quiet >= SETTLE && fresh.contains(text.as_str()),
        };
        if !due || cancel.is_cancelled() {
            continue;
        }
        if live.write(spec.text.clone()).is_err() {
            break "ended";
        }
        // Stopped meanwhile or not, a typed line gets its Enter: never left half sent.
        tokio::time::sleep(ENTER_DELAY).await;
        if live.write(b"\r".to_vec()).is_err() {
            break "ended";
        }
        runs += 1;
        last_run = Some(Instant::now());
        fresh.clear();
        loops.update(key, |info| {
            info.runs = runs;
            info.last_run_ms = Some(now_ms());
        });
    };
    loops.update(key, |info| {
        if info.state == State::Running {
            info.state = State::Done;
            info.reason = Some(reason.into());
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(trigger: Trigger) -> Spec {
        Spec { session: "s".into(), text: "echo hi".into(), trigger, goal: None, max_runs: Some(3), max_secs: None }
    }

    #[test]
    fn a_loop_needs_a_limit_and_sane_fields() {
        assert!(checked(spec(Trigger::Idle)).is_ok());
        let no_limit = Spec { max_runs: None, ..spec(Trigger::Idle) };
        assert!(matches!(checked(no_limit), Err(Refused::Invalid(why)) if why.contains("needs a limit")));
        assert!(checked(spec(Trigger::Every { secs: 0 })).is_err());
        assert!(checked(Spec { text: "a\nb".into(), ..spec(Trigger::Idle) }).is_err());
        assert!(checked(Spec { text: " ".into(), ..spec(Trigger::Idle) }).is_err());
        assert!(checked(spec(Trigger::Output { text: String::new() })).is_err());
        assert!(checked(Spec { max_runs: Some(MAX_RUNS + 1), ..spec(Trigger::Idle) }).is_err());
        let blank_goal = checked(Spec { goal: Some("  ".into()), ..spec(Trigger::Idle) }).unwrap();
        assert_eq!(blank_goal.goal, None);
    }

    #[test]
    fn output_is_read_as_plain_text() {
        let mut plain = Plain::default();
        assert_eq!(plain.feed(b"\x1b[1;32mstep-1\x1b[0m\r\n"), "step-1\n");
        assert_eq!(plain.feed(b"\x1b]0;title\x07d\xc3"), "d");
        assert_eq!(plain.feed(b"\xb6vr\x1b["), "övr");
        assert_eq!(plain.feed(b"2Kok"), "ok");
    }
}
