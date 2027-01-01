//! «Cron» panel (T-219): jobs that run by the clock on the person's own
//! computer. At its minutes (five cron fields, local time) a job either types
//! its text into its workspace's Main, or runs a shell command in its
//! project's folder. Unlike loops (`loops.rs`) a job belongs to no console:
//! the jobs are kept in `cron.json` beside the board, so they outlive the
//! server, and they run with the page closed. Minutes that pass while the
//! server is off or the computer sleeps are not made up for.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use jiff::ZonedDateTime;
use jiff::civil::Date;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio_util::sync::CancellationToken;

use crate::{AppState, pageless, stored_board};

pub const MAX_JOBS: usize = 50;
const MAX_NAME: usize = 80;
const MAX_TEXT: usize = 4000;
/// How long a shell job may take.
const SHELL_LIMIT: Duration = Duration::from_secs(30 * 60);
/// The end of a shell job's output that is kept.
const KEEP_OUTPUT: usize = 4 * 1024;
/// After the shell ends, for what is still in the pipes; a program it left
/// behind may hold them open for good.
const DRAIN: Duration = Duration::from_millis(500);
/// How long a text waits for Main to get its answer, and how often it looks.
const ASKING_LIMIT: Duration = Duration::from_secs(5 * 60);
const ASKING_LOOK: Duration = Duration::from_secs(3);
/// The longest sleep between two looks at the clock: after the computer wakes
/// up the minute is not missed by more than this.
const LOOK: Duration = Duration::from_secs(5);
/// How far ahead a next time is looked for (29 February comes within it).
const DAYS_AHEAD: usize = 366 * 8;

// ── the schedule ───────────────────────────────────────────────

/// Five cron fields, each as a set of bits.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Schedule {
    minutes: u64,
    hours: u64,
    days: u64,
    months: u64,
    weekdays: u64,
    /// As cron has it: with both a day of the month and a weekday given, either will do.
    either_day: bool,
}

fn field(what: &str, text: &str, low: u32, high: u32) -> Result<u64, String> {
    let bad = || format!("{what}: '{text}' is not understood (use {low}-{high}, *, lists 1,2, ranges 1-5 and steps */10)");
    let number = |s: &str| {
        let plain = !s.is_empty() && s.len() <= 2 && s.bytes().all(|b| b.is_ascii_digit());
        s.parse::<u32>().ok().filter(|n| plain && (low..=high).contains(n)).ok_or_else(bad)
    };
    let mut bits = 0u64;
    for part in text.split(',') {
        let (range, step) = match part.split_once('/') {
            Some((range, step)) => (range, Some(step.parse::<u32>().ok().filter(|n| (1..=high).contains(n)).ok_or_else(bad)?)),
            None => (part, None),
        };
        let (from, to) = match range.split_once('-') {
            _ if range == "*" => (low, high),
            Some((from, to)) => (number(from)?, number(to)?),
            // `5/10`: from 5 on, every 10.
            None => (number(range)?, if step.is_some() { high } else { number(range)? }),
        };
        if from > to {
            return Err(bad());
        }
        for n in (from..=to).step_by(step.unwrap_or(1) as usize) {
            bits |= 1 << n;
        }
    }
    Ok(bits)
}

impl Schedule {
    pub fn parse(text: &str) -> Result<Self, String> {
        let fields: Vec<&str> = text.split_whitespace().collect();
        let [minutes, hours, days, months, weekdays] = fields[..] else {
            return Err("a schedule has five fields: minute hour day month weekday".into());
        };
        let week = field("weekday", weekdays, 0, 7)?;
        Ok(Self {
            minutes: field("minute", minutes, 0, 59)?,
            hours: field("hour", hours, 0, 23)?,
            days: field("day", days, 1, 31)?,
            months: field("month", months, 1, 12)?,
            // Sunday is 0 and 7.
            weekdays: (week | (week >> 7)) & 0x7f,
            either_day: !days.starts_with('*') && !weekdays.starts_with('*'),
        })
    }

    fn on(&self, date: Date) -> bool {
        let has = |bits: u64, n: i8| bits & (1 << n) != 0;
        let day = has(self.days, date.day());
        let weekday = has(self.weekdays, date.weekday().to_sunday_zero_offset());
        has(self.months, date.month()) && if self.either_day { day || weekday } else { day && weekday }
    }

    /// Whether the minute `now` is in is one of its minutes.
    pub fn due(&self, now: &ZonedDateTime) -> bool {
        self.minutes & (1 << now.minute()) != 0 && self.hours & (1 << now.hour()) != 0 && self.on(now.date())
    }

    /// Its first minute after the one `now` is in; `None` if there is none (30 February).
    pub fn next(&self, now: &ZonedDateTime) -> Option<ZonedDateTime> {
        let mut date = now.date();
        for _ in 0..DAYS_AHEAD {
            if self.on(date) {
                for hour in (0..24).filter(|h| self.hours & (1 << h) != 0) {
                    for minute in (0..60).filter(|m| self.minutes & (1 << m) != 0) {
                        let wall = date.at(hour, minute, 0, 0);
                        if wall <= now.datetime() {
                            continue;
                        }
                        // A time the clock jumps over in spring does not come that day.
                        if let Ok(at) = wall.to_zoned_datetime(now.time_zone().clone())
                            && at.datetime() == wall
                        {
                            return Some(at);
                        }
                    }
                }
            }
            date = date.tomorrow().ok()?;
        }
        None
    }
}

/// The next `count` times of `schedule`, in ms since the epoch.
pub fn next_times(schedule: &str, count: usize) -> Result<Vec<i64>, String> {
    let schedule = Schedule::parse(schedule)?;
    let mut at = ZonedDateTime::now();
    let mut times = Vec::new();
    while times.len() < count
        && let Some(next) = schedule.next(&at)
    {
        times.push(next.timestamp().as_millisecond());
        at = next;
    }
    if times.is_empty() {
        return Err("this schedule never comes".into());
    }
    Ok(times)
}

// ── the jobs ───────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    /// Types the text into the workspace's Main.
    Main,
    /// Runs the text with `sh` in the project's folder.
    Shell,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Spec {
    pub name: String,
    pub schedule: String,
    pub action: Action,
    pub text: String,
    /// The board's tab whose Main gets the text.
    #[serde(default)]
    pub workspace: String,
    #[serde(default = "yes")]
    pub enabled: bool,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Ok,
    Failed,
    /// Over its time limit, and ended.
    Timeout,
    /// The person ended it, or the server stopped.
    Stopped,
    /// No Main was running to take the text.
    NoMain,
    /// Main was asking the person something all along: typing would have answered it.
    Asking,
}

/// How a job's last run went.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Last {
    pub at_ms: u64,
    pub outcome: Outcome,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<i32>,
    /// The end of the output, or why it failed.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub output: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Job {
    pub id: String,
    pub name: String,
    pub schedule: String,
    pub action: Action,
    pub text: String,
    #[serde(default)]
    pub workspace: String,
    /// The project it was made in.
    pub folder: PathBuf,
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last: Option<Last>,
}

/// A job as the board sees it.
#[derive(Debug, Serialize)]
pub struct Shown {
    #[serde(flatten)]
    job: Job,
    running: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    next_ms: Option<i64>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Kept {
    /// The number of the newest job: an id is never used twice.
    last_id: u64,
    jobs: Vec<Job>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Refused {
    Invalid(String),
    Unknown,
    TooMany,
    /// It runs right now.
    Busy,
    /// `cron.json` cannot be read or written.
    File(String),
}

#[derive(Default)]
struct Inner {
    kept: Kept,
    running: HashMap<String, CancellationToken>,
    /// Why `cron.json` was not read. Nothing is written over it then.
    broken: Option<String>,
}

pub struct Crons {
    file: PathBuf,
    inner: Mutex<Inner>,
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn checked(mut spec: Spec) -> Result<Spec, Refused> {
    let invalid = |why: &str| Err(Refused::Invalid(why.into()));
    spec.name = spec.name.trim().to_string();
    spec.text = spec.text.trim().to_string();
    spec.schedule = spec.schedule.split_whitespace().collect::<Vec<_>>().join(" ");
    if spec.name.is_empty() || spec.name.chars().count() > MAX_NAME || spec.name.chars().any(char::is_control) {
        return invalid("the name must be one line of 1 to 80 characters");
    }
    if spec.text.is_empty() || spec.text.chars().count() > MAX_TEXT {
        return invalid("the text must be 1 to 4000 characters");
    }
    if spec.text.chars().any(|c| c.is_control() && c != '\n' && c != '\t') {
        return invalid("the text has control characters");
    }
    if spec.action == Action::Main && spec.workspace.is_empty() {
        return invalid("a text for Main needs its workspace");
    }
    next_times(&spec.schedule, 1).map_err(Refused::Invalid)?;
    Ok(spec)
}

impl Crons {
    /// The jobs kept in `file`; none if it is not there yet.
    pub fn load(file: PathBuf) -> Self {
        let mut inner = Inner::default();
        match std::fs::read(&file) {
            Ok(bytes) => match serde_json::from_slice(&bytes) {
                Ok(kept) => inner.kept = kept,
                Err(err) => inner.broken = Some(format!("{} is not understood: {err}", file.display())),
            },
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => inner.broken = Some(format!("cannot read {}: {err}", file.display())),
        }
        if let Some(why) = &inner.broken {
            tracing::warn!("cron jobs are off: {why}");
        }
        Self { file, inner: Mutex::new(inner) }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn save(&self, kept: &Kept) -> std::io::Result<()> {
        use std::io::Write;
        if let Some(dir) = self.file.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let staged = self.file.with_extension("json.pitwall-tmp");
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut out = options.open(&staged)?;
        out.write_all(&serde_json::to_vec_pretty(kept)?)?;
        out.sync_all()?;
        std::fs::rename(&staged, &self.file)
    }

    /// Changes the jobs and writes them down; if that fails nothing has changed.
    fn change<T>(&self, change: impl FnOnce(&mut Kept) -> Result<T, Refused>) -> Result<T, Refused> {
        let mut inner = self.lock();
        if let Some(why) = &inner.broken {
            return Err(Refused::File(why.clone()));
        }
        let mut kept = Kept { last_id: inner.kept.last_id, jobs: inner.kept.jobs.clone() };
        let made = change(&mut kept)?;
        self.save(&kept).map_err(|err| Refused::File(format!("cannot write {}: {err}", self.file.display())))?;
        inner.kept = kept;
        Ok(made)
    }

    /// Every job, oldest first, and why there are none if the file is broken.
    pub fn list(&self) -> (Vec<Shown>, Option<String>) {
        let inner = self.lock();
        let now = ZonedDateTime::now();
        let next = |job: &Job| Schedule::parse(&job.schedule).ok().filter(|_| job.enabled)?.next(&now);
        let shown = inner.kept.jobs.iter().map(|job| Shown {
            job: job.clone(),
            running: inner.running.contains_key(&job.id),
            next_ms: next(job).map(|at| at.timestamp().as_millisecond()),
        });
        (shown.collect(), inner.broken.clone())
    }

    pub fn add(&self, spec: Spec, folder: PathBuf) -> Result<Job, Refused> {
        let Spec { name, schedule, action, text, workspace, enabled } = checked(spec)?;
        self.change(|kept| {
            if kept.jobs.len() >= MAX_JOBS {
                return Err(Refused::TooMany);
            }
            kept.last_id += 1;
            let job = Job { id: format!("C-{}", kept.last_id), name, schedule, action, text, workspace, folder, enabled, last: None };
            kept.jobs.push(job.clone());
            Ok(job)
        })
    }

    /// Gives a job a new spec; its project and its last run stay.
    pub fn edit(&self, id: &str, spec: Spec) -> Result<Job, Refused> {
        let Spec { name, schedule, action, text, workspace, enabled } = checked(spec)?;
        self.change(|kept| {
            let job = kept.jobs.iter_mut().find(|job| job.id == id).ok_or(Refused::Unknown)?;
            *job = Job { name, schedule, action, text, workspace, enabled, ..job.clone() };
            Ok(job.clone())
        })
    }

    /// Forgets a job; one that runs is ended.
    pub fn remove(&self, id: &str) -> Result<(), Refused> {
        self.change(|kept| {
            let before = kept.jobs.len();
            kept.jobs.retain(|job| job.id != id);
            if kept.jobs.len() == before { Err(Refused::Unknown) } else { Ok(()) }
        })?;
        self.stop(id);
        Ok(())
    }

    /// Ends the job's run; false if it does not run.
    pub fn stop(&self, id: &str) -> bool {
        self.lock().running.get(id).map(CancellationToken::cancel).is_some()
    }

    fn due(&self, now: &ZonedDateTime) -> Vec<String> {
        let inner = self.lock();
        let due = |job: &&Job| job.enabled && Schedule::parse(&job.schedule).is_ok_and(|s| s.due(now));
        inner.kept.jobs.iter().filter(due).map(|job| job.id.clone()).collect()
    }

    /// Marks the job as running. A job never runs twice at once.
    fn begin(&self, id: &str, shutdown: &CancellationToken) -> Result<(Job, CancellationToken), Refused> {
        let mut inner = self.lock();
        let job = inner.kept.jobs.iter().find(|job| job.id == id).cloned().ok_or(Refused::Unknown)?;
        if inner.running.contains_key(id) {
            return Err(Refused::Busy);
        }
        let cancel = shutdown.child_token();
        inner.running.insert(job.id.clone(), cancel.clone());
        Ok((job, cancel))
    }

    fn end(&self, id: &str, last: Last) {
        self.lock().running.remove(id);
        let kept = self.change(|kept| {
            // Deleted meanwhile: nobody to tell.
            if let Some(job) = kept.jobs.iter_mut().find(|job| job.id == id) {
                job.last = Some(last);
            }
            Ok(())
        });
        if let Err(Refused::File(why)) = kept {
            tracing::warn!(%id, "the cron job's result is not kept: {why}");
        }
    }
}

// ── running ────────────────────────────────────────────────────

/// Starts a job now, whatever its schedule.
pub(crate) fn run_now(state: &Arc<AppState>, crons: &Arc<Crons>, id: &str) -> Result<(), Refused> {
    let (job, cancel) = crons.begin(id, &state.streams)?;
    let (state, crons) = (Arc::clone(state), Arc::clone(crons));
    tokio::spawn(async move {
        let at_ms = now_ms();
        let (outcome, code, output) = match job.action {
            Action::Shell => run_shell(&job.text, &job.folder, &state.env_remove, SHELL_LIMIT, &cancel).await,
            Action::Main => tell_main(&state, &job, &cancel).await,
        };
        tracing::info!(id = %job.id, ?outcome, ?code, "cron job ran");
        crons.end(&job.id, Last { at_ms, outcome, code, output });
    });
    Ok(())
}

/// Starts each job at its minutes, until the server stops.
pub(crate) async fn keep_time(state: Arc<AppState>, crons: Arc<Crons>) {
    let minute_of = |at: &ZonedDateTime| at.timestamp().as_second().div_euclid(60);
    let mut seen = minute_of(&ZonedDateTime::now());
    loop {
        let left = 60_000 - now_ms() % 60_000;
        tokio::select! {
            () = state.streams.cancelled() => return,
            () = tokio::time::sleep(Duration::from_millis(left + 20).min(LOOK)) => {}
        }
        let now = ZonedDateTime::now();
        // `!=`: a clock set back goes on from where it is.
        if minute_of(&now) == seen {
            continue;
        }
        seen = minute_of(&now);
        for id in crons.due(&now) {
            if run_now(&state, &crons, &id) == Err(Refused::Busy) {
                tracing::info!(%id, "cron job left out: its last run goes on");
            }
        }
    }
}

type Run = (Outcome, Option<i32>, String);

/// Phrases of a CLI that waits for the person's answer, as `web/src/status.ts` has them.
const ASKING: [&str; 16] = [
    "do you want to ",
    "would you like to ",
    "allow execution",
    "allow this",
    "allow command",
    "allow once",
    "allow always",
    "allow calling",
    "yes, allow",
    "yes, proceed",
    "1. yes",
    "trust this folder",
    "trust the files in this folder",
    "enter to confirm",
    "enter to select",
    "enter confirm",
];

fn asks_person(screen: &str) -> bool {
    let screen = screen.to_lowercase();
    let near = screen.lines().filter(|line| !line.trim().is_empty()).rev().take(8);
    near.into_iter().any(|line| ASKING.iter().any(|phrase| line.contains(phrase)))
}

async fn tell_main(state: &AppState, job: &Job, cancel: &CancellationToken) -> Run {
    let started = Instant::now();
    loop {
        let board = match state.projects.board_of(&job.folder) {
            Some(path) => stored_board(&path).await,
            None => Err("the board is not kept".into()),
        };
        let board = match board {
            Ok(board) => board,
            Err(err) => return (Outcome::Failed, None, err),
        };
        let main = pageless::cards(&board).into_iter().find(|card| card.main && card.tab == job.workspace);
        let live = main.and_then(|card| card.session).and_then(|id| state.sessions.get(&id)).filter(|live| !live.exited());
        let Some(live) = live else { return (Outcome::NoMain, None, String::new()) };
        let seen = Arc::clone(&live);
        let screen = tokio::task::spawn_blocking(move || seen.screen(12)).await.unwrap_or_default();
        if !asks_person(&screen) {
            // Waits its turn there if the person is typing (T-186).
            return match state.typing.message(&live, format!("[cron «{}»]: {}", job.name, job.text), true).await {
                Ok(_) => (Outcome::Ok, None, String::new()),
                Err(err) => (Outcome::Failed, None, err),
            };
        }
        if started.elapsed() >= ASKING_LIMIT {
            return (Outcome::Asking, None, String::new());
        }
        tokio::select! {
            () = cancel.cancelled() => return (Outcome::Stopped, None, String::new()),
            () = tokio::time::sleep(ASKING_LOOK) => {}
        }
    }
}

/// The end of what a command printed.
#[derive(Default)]
struct Tail(Mutex<Vec<u8>>);

impl Tail {
    async fn read(&self, mut from: impl AsyncRead + Unpin) {
        let mut chunk = [0u8; 4096];
        while let Ok(read @ 1..) = from.read(&mut chunk).await {
            let mut kept = self.0.lock().unwrap_or_else(PoisonError::into_inner);
            kept.extend_from_slice(&chunk[..read]);
            let extra = kept.len().saturating_sub(KEEP_OUTPUT);
            kept.drain(..extra);
        }
    }

    fn text(&self) -> String {
        let kept = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        // The cut may have gone through a character.
        let text = String::from_utf8_lossy(&kept);
        text.trim_start_matches('\u{fffd}').trim().to_string()
    }
}

/// Ends `child` and everything it started in its group.
async fn end_all(child: &mut tokio::process::Child) {
    #[cfg(unix)]
    if let Some(pid) = child.id() {
        use nix::sys::signal::{Signal, killpg};
        let _ = killpg(nix::unistd::Pid::from_raw(pid as i32), Signal::SIGKILL);
    }
    let _ = child.kill().await;
}

async fn run_shell(text: &str, folder: &Path, env_remove: &[std::ffi::OsString], limit: Duration, cancel: &CancellationToken) -> Run {
    if !folder.is_dir() {
        return (Outcome::Failed, None, format!("no such folder: {}", folder.display()));
    }
    let mut command = tokio::process::Command::new("sh");
    command.arg("-c").arg(text).current_dir(folder);
    for name in env_remove {
        command.env_remove(name);
    }
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(err) => return (Outcome::Failed, None, format!("sh did not start: {err}")),
    };
    let tail = Tail::default();
    let (stdout, stderr) = (child.stdout.take(), child.stderr.take());
    let (outcome, code) = {
        let reading = async {
            tokio::join!(
                async { if let Some(out) = stdout { tail.read(out).await } },
                async { if let Some(err) = stderr { tail.read(err).await } },
            );
        };
        tokio::pin!(reading);
        let mut read_all = false;
        let deadline = tokio::time::sleep(limit);
        tokio::pin!(deadline);
        let ended = loop {
            tokio::select! {
                status = child.wait() => break match status {
                    Ok(status) if status.success() => (Outcome::Ok, status.code()),
                    Ok(status) => (Outcome::Failed, status.code()),
                    Err(_) => (Outcome::Failed, None),
                },
                () = &mut reading, if !read_all => read_all = true,
                () = &mut deadline => {
                    end_all(&mut child).await;
                    break (Outcome::Timeout, None);
                }
                () = cancel.cancelled() => {
                    end_all(&mut child).await;
                    break (Outcome::Stopped, None);
                }
            }
        };
        if !read_all {
            let _ = tokio::time::timeout(DRAIN, reading).await;
        }
        ended
    };
    (outcome, code, tail.text())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str) -> ZonedDateTime {
        text.parse().unwrap()
    }

    fn next(schedule: &str, from: &str) -> String {
        Schedule::parse(schedule).unwrap().next(&at(from)).unwrap().strftime("%Y-%m-%d %H:%M %a").to_string()
    }

    fn spec(schedule: &str) -> Spec {
        Spec { name: "n".into(), schedule: schedule.into(), action: Action::Shell, text: "true".into(), workspace: String::new(), enabled: true }
    }

    #[test]
    fn a_schedule_gives_its_next_minute() {
        // 2027-01-02 is a Saturday.
        let now = "2027-01-02T10:07:30+04:00[Asia/Baku]";
        assert_eq!(next("* * * * *", now), "2027-01-02 10:08 Sat");
        assert_eq!(next("*/15 * * * *", now), "2027-01-02 10:15 Sat");
        assert_eq!(next("7 10 * * *", now), "2027-01-03 10:07 Sun", "the minute it is in has begun");
        assert_eq!(next("0 9 * * 1-5", now), "2027-01-04 09:00 Mon");
        assert_eq!(next("30 8,20 * * 7", now), "2027-01-03 08:30 Sun");
        assert_eq!(next("5/20 23 * * *", now), "2027-01-02 23:05 Sat");
        assert_eq!(next("0 0 29 2 *", now), "2028-02-29 00:00 Tue");
        // Both days given: either will do.
        assert_eq!(next("0 0 15 * 1", now), "2027-01-04 00:00 Mon");
        assert!(Schedule::parse("0 0 30 2 *").unwrap().next(&at(now)).is_none());
        // 02:30 is not on the clock that night in Berlin.
        assert_eq!(next("30 2 * * *", "2027-03-27T12:00:00+01:00[Europe/Berlin]"), "2027-03-29 02:30 Mon");

        let weekdays = Schedule::parse("0 9 * * 1-5").unwrap();
        assert!(weekdays.due(&at("2027-01-04T09:00:59+04:00[Asia/Baku]")));
        assert!(!weekdays.due(&at("2027-01-04T09:01:00+04:00[Asia/Baku]")));
        assert!(!weekdays.due(&at("2027-01-03T09:00:00+04:00[Asia/Baku]")));
    }

    #[test]
    fn a_wrong_schedule_is_refused() {
        for wrong in ["", "* * * *", "* * * * * *", "60 * * * *", "* 24 * * *", "* * 0 * *", "* * * 13 *", "* * * * 8", "5-1 * * * *", "*/0 * * * *", "+5 * * * *", "1, * * * *", "a * * * *"] {
            assert!(Schedule::parse(wrong).is_err(), "{wrong}");
        }
        assert!(matches!(checked(spec("0 0 30 2 *")), Err(Refused::Invalid(why)) if why.contains("never")));
    }

    #[test]
    fn jobs_are_kept_on_disk_and_a_broken_file_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("cron.json");
        let crons = Crons::load(file.clone());
        let first = crons.add(spec("0 9 * * *"), "/p".into()).unwrap();
        let second = crons.add(spec("* * * * *"), "/p".into()).unwrap();
        crons.edit(&first.id, Spec { enabled: false, ..spec("5 9 * * *") }).unwrap();
        crons.remove(&second.id).unwrap();
        crons.end(&first.id, Last { at_ms: 5, outcome: Outcome::Failed, code: Some(3), output: "oops".into() });

        let again = Crons::load(file.clone());
        let (jobs, broken) = again.list();
        assert_eq!((jobs.len(), broken), (1, None));
        assert_eq!((jobs[0].job.schedule.as_str(), jobs[0].job.enabled, jobs[0].next_ms), ("5 9 * * *", false, None));
        assert_eq!(jobs[0].job.last.as_ref().unwrap().code, Some(3));
        assert_eq!(again.add(spec("* * * * *"), "/p".into()).unwrap().id, "C-3", "an id is not used twice");
        assert_eq!(again.due(&ZonedDateTime::now()), ["C-3"], "one that is off is never due");

        std::fs::write(&file, "{ half").unwrap();
        let broken = Crons::load(file.clone());
        assert!(broken.list().1.is_some());
        assert!(matches!(broken.add(spec("* * * * *"), "/p".into()), Err(Refused::File(_))));
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "{ half");
    }

    #[test]
    fn a_job_does_not_run_over_itself() {
        let dir = tempfile::tempdir().unwrap();
        let crons = Crons::load(dir.path().join("cron.json"));
        let id = crons.add(spec("* * * * *"), "/p".into()).unwrap().id;
        let shutdown = CancellationToken::new();
        let (_, cancel) = crons.begin(&id, &shutdown).unwrap();
        assert_eq!(crons.begin(&id, &shutdown).unwrap_err(), Refused::Busy);
        crons.remove(&id).unwrap();
        assert!(cancel.is_cancelled(), "deleting a job ends its run");
    }

    #[tokio::test]
    async fn a_shell_job_gives_its_code_and_the_end_of_its_output() {
        let dir = tempfile::tempdir().unwrap();
        let never = CancellationToken::new();
        let run = |text: &'static str, limit: u64| run_shell(text, dir.path(), &[], Duration::from_millis(limit), &never);
        assert_eq!(run("echo out; echo err >&2; exit 3", 9000).await.1, Some(3));
        let (outcome, code, output) = run("i=0; while [ $i -lt 3000 ]; do echo line-$i; i=$((i+1)); done", 9000).await;
        assert_eq!((outcome, code), (Outcome::Ok, Some(0)));
        assert!(output.ends_with("line-2999") && output.len() <= KEEP_OUTPUT, "{} bytes", output.len());

        // What it leaves behind does not hold the job up.
        let started = Instant::now();
        assert_eq!(run("sleep 30 & echo left", 9000).await, (Outcome::Ok, Some(0), "left".into()));
        // Over the limit, all of it ends, what it started too.
        let (outcome, _, output) = run("sleep 31 & echo $!; wait", 400).await;
        assert_eq!(outcome, Outcome::Timeout);
        assert!(started.elapsed() < Duration::from_secs(8));
        tokio::time::sleep(Duration::from_millis(100)).await;
        let state = std::fs::read_to_string(format!("/proc/{output}/stat")).unwrap_or_default();
        assert!(state.is_empty() || state.contains(") Z "), "the child it started still runs: {state}");

        let stop = CancellationToken::new();
        stop.cancel();
        assert_eq!(run_shell("sleep 30", dir.path(), &[], SHELL_LIMIT, &stop).await.0, Outcome::Stopped);
        assert_eq!(run_shell("true", Path::new("/no/such"), &[], SHELL_LIMIT, &never).await.0, Outcome::Failed);
    }

    #[test]
    fn a_question_on_the_screen_is_seen() {
        assert!(asks_person("Bash command\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n"));
        assert!(!asks_person("● Done.\n\n> \n  ? for shortcuts\n"));
    }
}
