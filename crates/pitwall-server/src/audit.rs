//! Who wrote to someone else's terminal, and when (D-021, T-189). On the
//! team server every write to a terminal that is not the writer's own goes
//! to `<data>/audit/<YYYY-MM-DD>.jsonl` (UTC days), one JSON object a line:
//! typing and resizing from a page, `/input`, a signal, closing it, an
//! agent's message; and changes to a card's grants and «Mesaj qəbul
//! etmirəm». What a person types is never kept, only how many bytes; an
//! agent's message is kept, as its Thread shows it anyway. A page's typing
//! comes in keystroke by keystroke, so it is gathered into one entry a
//! minute per person and terminal. Files older than [`KEEP_DAYS`] are removed.

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value;

/// How long the files are kept.
pub const KEEP_DAYS: i64 = 30;
/// A page's typing into one terminal is one entry per this long.
pub const WINDOW: Duration = Duration::from_secs(60);
/// The most entries `/api/audit` gives for a day, the newest.
pub const MAX_LISTED: usize = 1000;
/// An agent's message is kept up to this many characters.
const MAX_TEXT: usize = 4000;

/// One entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize)]
pub struct Entry {
    /// When (for gathered typing: when it began).
    pub at_ms: u64,
    /// The member who did it.
    pub who: String,
    /// For a message: the agent card that sent it (its name, or the session).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    /// The terminal (session id).
    pub terminal: String,
    /// Its card's name, when the board has it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card: Option<String>,
    /// Whose terminal it is.
    pub owner: String,
    /// `keys` (a page's typing, gathered), `input` (`/input`), `message`
    /// (an agent's), `signal`, `close`, `grants` or `quiet`.
    pub kind: String,
    /// Bytes written (`keys`, `input`, `message`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bytes: Option<u64>,
    /// Resizes gathered with the typing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resizes: Option<u64>,
    /// An agent's message as typed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// What changed: the signal, the new grants, quiet on or off.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<Value>,
    /// Typing still being gathered (only in `/api/audit`, never in a file).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub open: bool,
}

impl Entry {
    pub fn new(who: &str, terminal: &str, owner: &str, kind: &str) -> Self {
        Self {
            at_ms: now_ms(),
            who: who.to_string(),
            agent: None,
            terminal: terminal.to_string(),
            card: None,
            owner: owner.to_string(),
            kind: kind.to_string(),
            bytes: None,
            resizes: None,
            text: None,
            detail: None,
            open: false,
        }
    }

    pub fn bytes(mut self, n: usize) -> Self {
        self.bytes = Some(n as u64);
        self
    }

    pub fn text(mut self, text: &str) -> Self {
        self.text = Some(text.chars().take(MAX_TEXT).collect());
        self.bytes = Some(text.len() as u64);
        self
    }

    pub fn agent(mut self, agent: impl Into<String>) -> Self {
        self.agent = Some(agent.into());
        self
    }

    pub fn card(mut self, card: Option<String>) -> Self {
        self.card = card;
        self
    }

    pub fn detail(mut self, detail: Value) -> Self {
        self.detail = Some(detail);
        self
    }
}

/// Typing being gathered for one person and terminal.
struct Gathering {
    entry: Entry,
    started: SystemTime,
}

pub struct Audit {
    dir: PathBuf,
    window: Duration,
    gathering: Mutex<HashMap<(String, String), Gathering>>,
    /// Writes to the files, one at a time; the day files were last cleaned up on.
    files: Mutex<Option<i64>>,
}

impl Audit {
    /// The log in `<data>/audit`, typing gathered per `window`.
    pub fn new(data: &Path, window: Duration) -> Arc<Self> {
        Arc::new(Self { dir: data.join("audit"), window, gathering: Mutex::default(), files: Mutex::default() })
    }

    /// Writes what the gathering windows that have run their time hold; every
    /// few seconds, so the last burst of typing is written too.
    pub fn keep_flushing(self: &Arc<Self>, stop: tokio_util::sync::CancellationToken) {
        let audit = Arc::clone(self);
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(audit.window.min(Duration::from_secs(15)).max(Duration::from_millis(50)));
            loop {
                tokio::select! {
                    () = stop.cancelled() => {
                        audit.flush(true);
                        break;
                    }
                    _ = tick.tick() => audit.flush(false),
                }
            }
        });
    }

    /// Writes `entry` now.
    pub fn record(&self, entry: Entry) {
        let audit_dir = self.dir.clone();
        let mut files = self.files.lock().unwrap_or_else(PoisonError::into_inner);
        let today = day_number(entry.at_ms);
        if *files != Some(today) {
            remove_old(&audit_dir, today);
            *files = Some(today);
        }
        if let Err(err) = append(&audit_dir, &entry) {
            tracing::warn!(%err, "cannot write the audit log");
        }
    }

    /// A page typed `bytes` bytes (or resized, `resize`) into someone else's terminal.
    pub fn keys(&self, who: &str, terminal: &str, owner: &str, card: Option<String>, bytes: usize, resize: bool) {
        let done = {
            let mut gathering = self.gathering.lock().unwrap_or_else(PoisonError::into_inner);
            let key = (who.to_string(), terminal.to_string());
            let expired = gathering.get(&key).is_some_and(|g| g.started.elapsed().unwrap_or_default() >= self.window);
            let done = if expired { gathering.remove(&key).map(|g| g.entry) } else { None };
            let g = gathering.entry(key).or_insert_with(|| Gathering {
                entry: Entry { bytes: Some(0), resizes: Some(0), ..Entry::new(who, terminal, owner, "keys").card(card) },
                started: SystemTime::now(),
            });
            *g.entry.bytes.get_or_insert(0) += bytes as u64;
            if resize {
                *g.entry.resizes.get_or_insert(0) += 1;
            }
            done
        };
        if let Some(entry) = done {
            self.record(tidy(entry));
        }
    }

    /// Writes the windows that have run their time; with `all`, every one.
    fn flush(&self, all: bool) {
        let done: Vec<Entry> = {
            let mut gathering = self.gathering.lock().unwrap_or_else(PoisonError::into_inner);
            let expired: Vec<(String, String)> =
                gathering.iter().filter(|(_, g)| all || g.started.elapsed().unwrap_or_default() >= self.window).map(|(k, _)| k.clone()).collect();
            expired.into_iter().filter_map(|k| gathering.remove(&k)).map(|g| g.entry).collect()
        };
        for entry in done {
            self.record(tidy(entry));
        }
    }

    /// Day `day`'s entries, newest first, with the typing still being
    /// gathered when it is today; and the days there are files for.
    pub fn read(&self, day: &str) -> Result<(Vec<Entry>, Vec<String>), String> {
        let number = parse_day(day).ok_or_else(|| format!("«{day}» is not a day: use YYYY-MM-DD"))?;
        let mut entries: Vec<Entry> = match std::fs::read_to_string(self.dir.join(format!("{day}.jsonl"))) {
            Ok(text) => text.lines().filter_map(|line| serde_json::from_str(line).ok()).collect(),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(err) => return Err(format!("cannot read the audit log: {err}")),
        };
        if number == day_number(now_ms()) {
            let gathering = self.gathering.lock().unwrap_or_else(PoisonError::into_inner);
            entries.extend(gathering.values().map(|g| Entry { open: true, ..tidy(g.entry.clone()) }));
        }
        entries.sort_by_key(|e| std::cmp::Reverse(e.at_ms));
        entries.truncate(MAX_LISTED);
        let mut days: Vec<String> = std::fs::read_dir(&self.dir)
            .map(|dir| dir.filter_map(|e| e.ok()?.file_name().into_string().ok()?.strip_suffix(".jsonl").filter(|d| parse_day(d).is_some()).map(str::to_string)).collect())
            .unwrap_or_default();
        days.sort_unstable_by(|a, b| b.cmp(a));
        Ok((entries, days))
    }
}

/// Leaves out what a gathered entry did not do (no resizes, no bytes).
fn tidy(mut entry: Entry) -> Entry {
    entry.resizes = entry.resizes.filter(|n| *n > 0);
    entry.bytes = entry.bytes.filter(|n| *n > 0);
    entry
}

fn append(dir: &Path, entry: &Entry) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let path = dir.join(format!("{}.jsonl", day_of(entry.at_ms)));
    let mut options = std::fs::OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    let mut line = serde_json::to_vec(entry).map_err(std::io::Error::other)?;
    line.push(b'\n');
    file.write_all(&line)
}

/// Removes the files of days more than [`KEEP_DAYS`] before `today`.
fn remove_old(dir: &Path, today: i64) {
    let Ok(listing) = std::fs::read_dir(dir) else { return };
    for file in listing.flatten() {
        let name = file.file_name();
        let Some(day) = name.to_str().and_then(|n| n.strip_suffix(".jsonl")).and_then(parse_day) else { continue };
        if today - day > KEEP_DAYS {
            match std::fs::remove_file(file.path()) {
                Ok(()) => tracing::info!(file = ?name, "old audit log removed"),
                Err(err) => tracing::warn!(file = ?name, %err, "cannot remove an old audit log"),
            }
        }
    }
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// Days since 1970-01-01 (UTC) of a time in ms.
fn day_number(ms: u64) -> i64 {
    (ms / 86_400_000) as i64
}

/// `YYYY-MM-DD` (UTC) of a time in ms.
pub fn day_of(ms: u64) -> String {
    let (y, m, d) = civil(day_number(ms));
    format!("{y:04}-{m:02}-{d:02}")
}

/// Days since 1970-01-01 of `YYYY-MM-DD`, if it is one.
fn parse_day(day: &str) -> Option<i64> {
    let mut parts = day.split('-');
    let (y, m, d) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() || y.len() != 4 || m.len() != 2 || d.len() != 2 {
        return None;
    }
    let (y, m, d): (i64, u32, u32) = (y.parse().ok()?, m.parse().ok()?, d.parse().ok()?);
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let number = days_from_civil(y, m, d);
    (civil(number) == (y, m, d)).then_some(number)
}

/// The civil date of a day number (Howard Hinnant's algorithm).
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let mp = i64::from(if m > 2 { m - 3 } else { m + 9 });
    let doy = (153 * mp + 2) / 5 + i64::from(d) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn days_are_read_and_written_as_utc_dates() {
        assert_eq!(day_of(0), "1970-01-01");
        assert_eq!(day_of(1_797_638_400_000), "2026-12-19");
        assert_eq!(parse_day("2026-12-19"), Some(1_797_638_400_000 / 86_400_000));
        assert_eq!(parse_day("2024-02-29").map(civil), Some((2024, 2, 29)));
        for bad in ["2026-02-30", "2026-13-01", "26-12-19", "2026-12-19x", "../etc", ""] {
            assert_eq!(parse_day(bad), None, "{bad}");
        }
    }

    #[test]
    fn typing_is_gathered_and_the_text_is_never_kept() {
        let dir = tempfile::tempdir().unwrap();
        let audit = Audit::new(dir.path(), Duration::from_millis(200));
        audit.keys("k4", "s-1", "besir", Some("Bəşir claude".into()), 3, false);
        audit.keys("k4", "s-1", "besir", None, 4, false);
        audit.keys("k4", "s-1", "besir", None, 0, true);
        let today = day_of(now_ms());
        let (entries, _) = audit.read(&today).unwrap();
        assert_eq!(entries.len(), 1, "{entries:?}");
        assert!(entries[0].open, "still being gathered");
        assert_eq!((entries[0].bytes, entries[0].resizes, entries[0].card.as_deref()), (Some(7), Some(1), Some("Bəşir claude")));
        assert!(!dir.path().join("audit").exists(), "nothing written while it gathers");

        std::thread::sleep(Duration::from_millis(250));
        audit.flush(false);
        let text = std::fs::read_to_string(dir.path().join(format!("audit/{today}.jsonl"))).unwrap();
        assert_eq!(text.lines().count(), 1);
        let written: Value = serde_json::from_str(text.lines().next().unwrap()).unwrap();
        assert_eq!(written["kind"], "keys");
        assert_eq!(written["bytes"], 7);
        assert!(written.get("text").is_none() && written.get("open").is_none(), "{written}");

        // An agent's message keeps its text.
        audit.record(Entry::new("besir", "s-2", "k4", "message").agent("Bəşir claude").text("[Bəşir claude]: salam"));
        let (entries, days) = audit.read(&today).unwrap();
        assert_eq!(entries[0].text.as_deref(), Some("[Bəşir claude]: salam"));
        assert_eq!(days, std::slice::from_ref(&today));
        assert!(audit.read("bad").is_err());
    }

    #[test]
    fn files_older_than_thirty_days_are_removed() {
        let dir = tempfile::tempdir().unwrap();
        let logs = dir.path().join("audit");
        std::fs::create_dir_all(&logs).unwrap();
        let today = day_number(now_ms());
        let name = |days_ago: i64| {
            let (y, m, d) = civil(today - days_ago);
            format!("{y:04}-{m:02}-{d:02}.jsonl")
        };
        for days_ago in [1, 30, 31, 90] {
            std::fs::write(logs.join(name(days_ago)), "{}\n").unwrap();
        }
        std::fs::write(logs.join("notes.txt"), "kept").unwrap();
        let audit = Audit::new(dir.path(), WINDOW);
        audit.record(Entry::new("k4", "s-1", "besir", "close").detail(json!(null)));
        assert!(logs.join(name(1)).exists() && logs.join(name(30)).exists());
        assert!(!logs.join(name(31)).exists() && !logs.join(name(90)).exists());
        assert!(logs.join("notes.txt").exists(), "only its own files");
    }
}
