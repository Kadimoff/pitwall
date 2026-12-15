//! Usage (T-067, P-31): how much each CLI has used, read from its own local
//! logs. Only numbers are read and returned, never what was said.
//!
//! - Claude Code: `~/.claude/projects/**/*.jsonl`, the `usage` of each
//!   assistant message. A message is written on several lines with the same
//!   usage, so it is counted once (by `message.id` and `requestId`).
//! - Codex: `~/.codex/sessions/**/*.jsonl`, the `token_count` events. Their
//!   totals add up over a session, so the differences are counted; their
//!   `rate_limits` give the limits and when they reset.
//! - agy: `~/.gemini/antigravity-cli/history.jsonl`, prompts only: its token
//!   counts are not kept in an open format.
//!
//! Usage comes back in hours; the page groups them into its own local days.
//! Files are cached, and a file that grew is read on from where it was left.

use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::File;
use std::hash::{Hash, Hasher};
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

const HOUR_MS: i64 = 3_600_000;
const DAY_MS: i64 = 24 * HOUR_MS;
/// Claude's usage limit is counted over five hours from a block's first message.
const WINDOW_MS: i64 = 5 * HOUR_MS;
pub const MAX_DAYS: u32 = 90;
const CLAUDE_DIR: &str = ".claude/projects";
const CODEX_DIR: &str = ".codex/sessions";
const AGY_HISTORY: &str = ".gemini/antigravity-cli/history.jsonl";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct Tokens {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    /// Answers (Claude, Codex) or prompts (agy).
    pub messages: u64,
}

impl Tokens {
    fn add(&mut self, other: &Tokens) {
        self.input += other.input;
        self.output += other.output;
        self.cache_read += other.cache_read;
        self.cache_write += other.cache_write;
        self.messages += other.messages;
    }
}

#[derive(Debug, Serialize)]
pub struct Hour {
    /// The hour's start, in ms since the epoch.
    pub h: i64,
    #[serde(flatten)]
    pub tokens: Tokens,
}

/// Claude's current five-hour block, worked out from the log (an estimate).
#[derive(Debug, Serialize)]
pub struct Window {
    pub started_ms: i64,
    pub resets_ms: i64,
    pub tokens: Tokens,
}

#[derive(Debug, Clone, Serialize)]
pub struct Limit {
    pub used_percent: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window_minutes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resets_ms: Option<i64>,
}

/// Codex's limits as its last log event gave them.
#[derive(Debug, Clone, Serialize)]
pub struct Limits {
    pub primary: Option<Limit>,
    pub secondary: Option<Limit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan: Option<String>,
    pub seen_ms: i64,
}

#[derive(Debug, Serialize)]
pub struct AgentUsage {
    pub agent: &'static str,
    /// Whether the log gives token counts (agy's gives prompts only).
    pub tokens: bool,
    /// Whether the CLI's log is there at all.
    pub found: bool,
    pub hours: Vec<Hour>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window: Option<Window>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limits: Option<Limits>,
}

#[derive(Debug, Serialize)]
pub struct Report {
    pub since_ms: i64,
    pub now_ms: i64,
    pub agents: Vec<AgentUsage>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Claude,
    Codex,
    Agy,
}

/// What one file gave so far, and where reading it stopped.
#[derive(Debug, Default)]
struct Parsed {
    offset: u64,
    /// Claude: (message key, time, tokens), each message once per file.
    claude: Vec<(u64, i64, Tokens)>,
    claude_keys: HashSet<u64>,
    /// Codex: (time, tokens added since the event before).
    codex: Vec<(i64, Tokens)>,
    codex_total: Option<Tokens>,
    limits: Option<Limits>,
    /// agy: prompt times.
    agy: Vec<i64>,
}

#[derive(Default)]
pub struct Usage {
    files: Mutex<HashMap<PathBuf, Parsed>>,
}

/// Milliseconds since the epoch of an RFC 3339 time such as
/// `2026-12-14T18:25:02.603Z` or `…+04:00`.
fn iso_ms(text: &str) -> Option<i64> {
    let b = text.as_bytes();
    if b.len() < 19 || b[4] != b'-' || b[7] != b'-' || !matches!(b[10], b'T' | b' ') {
        return None;
    }
    let num = |from: usize, to: usize| -> Option<i64> { text.get(from..to)?.parse().ok() };
    let (y, mo, d) = (num(0, 4)?, num(5, 7)?, num(8, 10)?);
    let (h, mi, s) = (num(11, 13)?, num(14, 16)?, num(17, 19)?);
    let mut rest = &text[19..];
    let mut ms = 0;
    if let Some(frac) = rest.strip_prefix('.') {
        let digits = frac.bytes().take_while(u8::is_ascii_digit).count();
        let first3: String = frac[..digits].chars().chain("000".chars()).take(3).collect();
        ms = first3.parse().ok()?;
        rest = &frac[digits..];
    }
    let offset_min = match rest {
        "Z" | "z" | "" => 0,
        _ => {
            let sign = match rest.as_bytes()[0] {
                b'+' => 1,
                b'-' => -1,
                _ => return None,
            };
            let hh: i64 = rest.get(1..3)?.parse().ok()?;
            let mm: i64 = rest.get(rest.len() - 2..)?.parse().ok()?;
            sign * (hh * 60 + mm)
        }
    };
    // Days from 1970-01-01 to the civil date (Howard Hinnant's algorithm).
    let y = if mo <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (mo + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(((days * 24 + h) * 60 + mi - offset_min) * 60_000 + s * 1000 + ms)
}

#[derive(Deserialize)]
struct ClaudeLine {
    #[serde(rename = "type")]
    kind: Option<String>,
    timestamp: Option<String>,
    #[serde(rename = "requestId")]
    request_id: Option<String>,
    message: Option<ClaudeMessage>,
}

#[derive(Deserialize)]
struct ClaudeMessage {
    id: Option<String>,
    usage: Option<ClaudeUsage>,
}

#[derive(Deserialize)]
struct ClaudeUsage {
    #[serde(default)]
    input_tokens: u64,
    #[serde(default)]
    output_tokens: u64,
    #[serde(default)]
    cache_creation_input_tokens: u64,
    #[serde(default)]
    cache_read_input_tokens: u64,
}

#[derive(Deserialize)]
struct CodexLine {
    timestamp: Option<String>,
    payload: Option<CodexPayload>,
}

#[derive(Deserialize)]
struct CodexPayload {
    #[serde(rename = "type")]
    kind: Option<String>,
    info: Option<CodexInfo>,
    rate_limits: Option<CodexLimits>,
}

#[derive(Deserialize)]
struct CodexInfo {
    total_token_usage: Option<CodexTokens>,
}

#[derive(Deserialize, Clone, Copy)]
struct CodexTokens {
    #[serde(default)]
    input_tokens: u64,
    #[serde(default)]
    cached_input_tokens: u64,
    #[serde(default)]
    cache_write_input_tokens: u64,
    #[serde(default)]
    output_tokens: u64,
}

#[derive(Deserialize)]
struct CodexLimits {
    primary: Option<CodexLimit>,
    secondary: Option<CodexLimit>,
    plan_type: Option<String>,
}

#[derive(Deserialize)]
struct CodexLimit {
    used_percent: Option<f64>,
    window_minutes: Option<u64>,
    /// Seconds since the epoch.
    resets_at: Option<i64>,
    /// Older logs: seconds from the event.
    resets_in_seconds: Option<i64>,
}

#[derive(Deserialize)]
struct AgyLine {
    timestamp: Option<i64>,
}

fn limit_of(raw: Option<CodexLimit>, at_ms: i64) -> Option<Limit> {
    let raw = raw?;
    Some(Limit {
        used_percent: raw.used_percent?,
        window_minutes: raw.window_minutes,
        resets_ms: raw.resets_at.map(|s| s * 1000).or(raw.resets_in_seconds.map(|s| at_ms + s * 1000)),
    })
}

impl Parsed {
    fn take(&mut self, kind: Kind, line: &[u8], at: u64) {
        match kind {
            Kind::Claude => {
                // Most lines are prompts and tool output: skip them before parsing.
                if !contains(line, "\"usage\"") || !contains(line, "\"assistant\"") {
                    return;
                }
                let Ok(row) = serde_json::from_slice::<ClaudeLine>(line) else { return };
                let (Some("assistant"), Some(ts), Some(message)) = (row.kind.as_deref(), row.timestamp.as_deref().and_then(iso_ms), row.message) else {
                    return;
                };
                let Some(usage) = message.usage else { return };
                let mut hasher = DefaultHasher::new();
                match (&message.id, &row.request_id) {
                    (None, None) => at.hash(&mut hasher),
                    (id, request) => (id, request).hash(&mut hasher),
                }
                let key = hasher.finish();
                if self.claude_keys.insert(key) {
                    let tokens = Tokens {
                        input: usage.input_tokens,
                        output: usage.output_tokens,
                        cache_read: usage.cache_read_input_tokens,
                        cache_write: usage.cache_creation_input_tokens,
                        messages: 1,
                    };
                    self.claude.push((key, ts, tokens));
                }
            }
            Kind::Codex => {
                if !contains(line, "\"token_count\"") {
                    return;
                }
                let Ok(row) = serde_json::from_slice::<CodexLine>(line) else { return };
                let (Some(ts), Some(payload)) = (row.timestamp.as_deref().and_then(iso_ms), row.payload) else { return };
                if payload.kind.as_deref() != Some("token_count") {
                    return;
                }
                if let Some(total) = payload.info.and_then(|info| info.total_token_usage) {
                    let total = Tokens {
                        input: total.input_tokens.saturating_sub(total.cached_input_tokens),
                        output: total.output_tokens,
                        cache_read: total.cached_input_tokens,
                        cache_write: total.cache_write_input_tokens,
                        messages: 0,
                    };
                    let before = self.codex_total.unwrap_or_default();
                    // A total below the one before starts over (a new count).
                    let restarted = total.input < before.input || total.output < before.output || total.cache_read < before.cache_read;
                    let base = if restarted { Tokens::default() } else { before };
                    let added = Tokens {
                        input: total.input - base.input,
                        output: total.output - base.output,
                        cache_read: total.cache_read - base.cache_read,
                        cache_write: total.cache_write.saturating_sub(base.cache_write),
                        messages: 1,
                    };
                    if added.input + added.output + added.cache_read + added.cache_write > 0 {
                        self.codex.push((ts, added));
                    }
                    self.codex_total = Some(total);
                }
                if let Some(raw) = payload.rate_limits
                    && self.limits.as_ref().is_none_or(|seen| seen.seen_ms <= ts)
                {
                    self.limits = Some(Limits {
                        primary: limit_of(raw.primary, ts),
                        secondary: limit_of(raw.secondary, ts),
                        plan: raw.plan_type,
                        seen_ms: ts,
                    });
                }
            }
            Kind::Agy => {
                if let Ok(AgyLine { timestamp: Some(ts) }) = serde_json::from_slice(line) {
                    self.agy.push(ts);
                }
            }
        }
    }
}

/// Whether the line holds `needle`. `str` search is std's own (fast even in
/// a debug build); a line that is not UTF-8 is not JSON either.
fn contains(line: &[u8], needle: &str) -> bool {
    std::str::from_utf8(line).is_ok_and(|text| text.contains(needle))
}

fn modified_ms(path: &Path) -> Option<(u64, i64)> {
    let meta = std::fs::metadata(path).ok()?;
    let ms = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis() as i64;
    Some((meta.len(), ms))
}

/// The `.jsonl` files under `dir` changed since `since_ms`.
fn logs_under(dir: &Path, since_ms: i64, depth: usize, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else { continue };
        let path = entry.path();
        if kind.is_dir() && depth > 0 {
            logs_under(&path, since_ms, depth - 1, out);
        } else if kind.is_file()
            && path.extension().is_some_and(|ext| ext == "jsonl")
            && modified_ms(&path).is_some_and(|(_, ms)| ms >= since_ms)
        {
            out.push(path);
        }
    }
}

/// Reads on from where `parsed` stopped; only whole lines are taken.
fn read_on(path: &Path, kind: Kind, parsed: &mut Parsed) {
    let Some((len, _)) = modified_ms(path) else { return };
    if len < parsed.offset {
        *parsed = Parsed::default();
    }
    if len == parsed.offset {
        return;
    }
    let Ok(mut file) = File::open(path) else { return };
    if file.seek(SeekFrom::Start(parsed.offset)).is_err() {
        return;
    }
    let mut reader = BufReader::with_capacity(1 << 16, file);
    let mut line = Vec::new();
    loop {
        line.clear();
        match reader.read_until(b'\n', &mut line) {
            Ok(0) | Err(_) => break,
            Ok(n) if line.last() == Some(&b'\n') => {
                let at = parsed.offset;
                parsed.take(kind, &line, at);
                parsed.offset += n as u64;
            }
            // A line still being written: read it next time.
            Ok(_) => break,
        }
    }
}

fn hours_of(points: impl Iterator<Item = (i64, Tokens)>, since_ms: i64, now_ms: i64) -> Vec<Hour> {
    let mut hours: BTreeMap<i64, Tokens> = BTreeMap::new();
    for (ts, tokens) in points.filter(|(ts, _)| *ts >= since_ms && *ts <= now_ms + HOUR_MS) {
        hours.entry(ts.div_euclid(HOUR_MS) * HOUR_MS).or_default().add(&tokens);
    }
    hours.into_iter().map(|(h, tokens)| Hour { h, tokens }).collect()
}

/// Claude's five-hour block that holds `now_ms`, if one does: a block starts
/// at the hour of the first message after the block before has ended.
fn window_of(mut points: Vec<(i64, Tokens)>, now_ms: i64) -> Option<Window> {
    points.sort_by_key(|(ts, _)| *ts);
    let mut block: Option<Window> = None;
    for (ts, tokens) in points {
        if ts > now_ms {
            break;
        }
        match &mut block {
            Some(window) if ts < window.resets_ms => window.tokens.add(&tokens),
            _ => {
                let started_ms = ts.div_euclid(HOUR_MS) * HOUR_MS;
                block = Some(Window { started_ms, resets_ms: started_ms + WINDOW_MS, tokens });
            }
        }
    }
    block.filter(|window| now_ms < window.resets_ms)
}

impl Usage {
    /// Usage over the last `days` days, read from the logs under `home`.
    pub fn report(&self, home: &Path, days: u32, now_ms: i64) -> Report {
        let days = days.clamp(1, MAX_DAYS);
        let since_ms = now_ms - i64::from(days) * DAY_MS;
        let mut files = self.files.lock().unwrap_or_else(PoisonError::into_inner);
        let mut seen: HashSet<PathBuf> = HashSet::new();
        let mut read = |paths: Vec<PathBuf>, kind: Kind, files: &mut HashMap<PathBuf, Parsed>| -> Vec<PathBuf> {
            for path in &paths {
                read_on(path, kind, files.entry(path.clone()).or_default());
                seen.insert(path.clone());
            }
            paths
        };

        // Read every log first, then add up.
        let claude_dir = home.join(CLAUDE_DIR);
        let mut claude_paths = Vec::new();
        logs_under(&claude_dir, since_ms.min(now_ms - DAY_MS), 4, &mut claude_paths);
        let claude_paths = read(claude_paths, Kind::Claude, &mut files);
        let codex_dir = home.join(CODEX_DIR);
        let mut codex_paths = Vec::new();
        logs_under(&codex_dir, since_ms, 5, &mut codex_paths);
        let codex_paths = read(codex_paths, Kind::Codex, &mut files);
        let agy_file = home.join(AGY_HISTORY);
        let agy_found = agy_file.is_file();
        let agy_paths = if agy_found { read(vec![agy_file], Kind::Agy, &mut files) } else { Vec::new() };
        files.retain(|path, _| seen.contains(path));

        let parsed = |paths: &[PathBuf]| paths.iter().filter_map(|path| files.get(path)).collect::<Vec<&Parsed>>();
        let mut keys = HashSet::new();
        let claude_points: Vec<(i64, Tokens)> = parsed(&claude_paths)
            .into_iter()
            .flat_map(|p| p.claude.iter())
            .filter(|(key, _, _)| keys.insert(*key))
            .map(|(_, ts, tokens)| (*ts, *tokens))
            .collect();
        let codex = parsed(&codex_paths);
        let limits = codex.iter().filter_map(|p| p.limits.clone()).max_by_key(|limits| limits.seen_ms);
        let codex_points = codex.iter().flat_map(|p| p.codex.iter().copied());
        let agy_points = parsed(&agy_paths)
            .into_iter()
            .flat_map(|p| p.agy.iter())
            .map(|ts| (*ts, Tokens { messages: 1, ..Tokens::default() }));

        let agents = vec![
            AgentUsage {
                agent: "claude",
                tokens: true,
                found: claude_dir.is_dir(),
                hours: hours_of(claude_points.iter().copied(), since_ms, now_ms),
                window: window_of(claude_points, now_ms),
                limits: None,
            },
            AgentUsage {
                agent: "codex",
                tokens: true,
                found: codex_dir.is_dir(),
                hours: hours_of(codex_points, since_ms, now_ms),
                window: None,
                limits,
            },
            AgentUsage {
                agent: "agy",
                tokens: false,
                found: agy_found,
                hours: hours_of(agy_points, since_ms, now_ms),
                window: None,
                limits: None,
            },
        ];
        Report { since_ms, now_ms, agents }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::time::{Duration, SystemTime};

    const NOW: i64 = 1_797_333_600_000; // 2026-12-15T11:20:00Z

    fn iso(ms: i64) -> String {
        // Enough for tests: back from ms to RFC 3339 by searching the day.
        let secs = ms.div_euclid(1000);
        let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
        let z = days + 719_468;
        let era = z.div_euclid(146_097);
        let doe = z - era * 146_097;
        let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let d = doy - (153 * mp + 2) / 5 + 1;
        let m = if mp < 10 { mp + 3 } else { mp - 9 };
        let y = yoe + era * 400 + i64::from(m <= 2);
        format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", rem / 3600, rem % 3600 / 60, rem % 60, ms.rem_euclid(1000))
    }

    fn claude_line(id: &str, ts: i64, input: u64, output: u64) -> String {
        format!(
            r#"{{"type":"assistant","timestamp":"{}","requestId":"r-{id}","message":{{"id":"{id}","content":[{{"type":"text","text":"secret words"}}],"usage":{{"input_tokens":{input},"output_tokens":{output},"cache_creation_input_tokens":10,"cache_read_input_tokens":100}}}}}}"#,
            iso(ts)
        ) + "\n"
    }

    fn codex_line(ts: i64, input: u64, cached: u64, output: u64) -> String {
        format!(
            r#"{{"timestamp":"{}","type":"event_msg","payload":{{"type":"token_count","info":{{"total_token_usage":{{"input_tokens":{input},"cached_input_tokens":{cached},"output_tokens":{output},"total_tokens":0}}}},"rate_limits":{{"primary":{{"used_percent":42.5,"window_minutes":300,"resets_at":{}}},"secondary":null,"plan_type":"plus"}}}}}}"#,
            iso(ts),
            (NOW + 3_600_000) / 1000
        ) + "\n"
    }

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn agent<'a>(report: &'a Report, name: &str) -> &'a AgentUsage {
        report.agents.iter().find(|a| a.agent == name).unwrap()
    }

    fn sum(agent: &AgentUsage) -> Tokens {
        let mut total = Tokens::default();
        agent.hours.iter().for_each(|h| total.add(&h.tokens));
        total
    }

    #[test]
    fn times_are_read_as_utc_milliseconds() {
        assert_eq!(iso_ms("2026-12-15T11:20:00Z"), Some(NOW));
        assert_eq!(iso_ms("2026-12-15T11:20:00.250Z"), Some(NOW + 250));
        assert_eq!(iso_ms("2026-12-15T15:20:00+04:00"), Some(NOW));
        assert_eq!(iso_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(iso(NOW), "2026-12-15T11:20:00.000Z");
        assert_eq!(iso_ms("not a time"), None);
    }

    #[test]
    fn claude_counts_each_message_once_and_its_window() {
        let home = tempfile::tempdir().unwrap();
        let t = NOW - 2 * HOUR_MS; // 09:20, the block runs 09:00–14:00
        let mut text = String::new();
        text += &claude_line("m1", t, 5, 50);
        text += &claude_line("m1", t, 5, 50); // the same message on a second line
        text += &claude_line("m2", t + 60_000, 7, 70);
        text += "{\"type\":\"user\",\"message\":{\"content\":\"no usage here\"}}\n";
        text += &claude_line("old", NOW - 30 * DAY_MS, 1000, 1000); // outside 14 days
        write(&home.path().join(".claude/projects/p/s.jsonl"), &text);
        // The same message in a resumed session's file is not counted again.
        write(&home.path().join(".claude/projects/p/s/subagents/a.jsonl"), &claude_line("m2", t + 60_000, 7, 70));

        let report = Usage::default().report(home.path(), 14, NOW);
        let claude = agent(&report, "claude");
        assert!(claude.found && claude.tokens);
        assert_eq!(sum(claude), Tokens { input: 12, output: 120, cache_read: 200, cache_write: 20, messages: 2 });
        let window = claude.window.as_ref().unwrap();
        assert_eq!(window.started_ms, NOW - 2 * HOUR_MS - 20 * 60_000);
        assert_eq!(window.resets_ms, window.started_ms + WINDOW_MS);
        assert_eq!(window.tokens.messages, 2);
        let json = serde_json::to_string(&report).unwrap();
        assert!(!json.contains("secret"), "what was said never leaves: {json}");
    }

    #[test]
    fn a_window_that_has_ended_is_not_shown() {
        let points = vec![(NOW - 6 * HOUR_MS, Tokens { messages: 1, ..Tokens::default() })];
        assert!(window_of(points, NOW).is_none());
        let fresh = vec![
            (NOW - 6 * HOUR_MS, Tokens { messages: 1, ..Tokens::default() }),
            (NOW - 30 * 60_000, Tokens { messages: 1, ..Tokens::default() }),
        ];
        let window = window_of(fresh, NOW).unwrap();
        assert_eq!(window.tokens.messages, 1, "a new block after the old one ended");
        assert_eq!(window.started_ms, (NOW - 30 * 60_000).div_euclid(HOUR_MS) * HOUR_MS);
    }

    #[test]
    fn codex_counts_what_each_event_added_and_keeps_the_last_limits() {
        let home = tempfile::tempdir().unwrap();
        let t = NOW - HOUR_MS;
        let mut text = String::from("{\"type\":\"session_meta\",\"payload\":{\"cwd\":\"/x\"}}\n");
        text += &codex_line(t, 1000, 800, 50);
        text += &codex_line(t + 1000, 1000, 800, 50); // nothing new
        text += &codex_line(t + 2000, 3000, 2000, 150);
        write(&home.path().join(".codex/sessions/2026/12/15/rollout-a.jsonl"), &text);

        let report = Usage::default().report(home.path(), 14, NOW);
        let codex = agent(&report, "codex");
        assert_eq!(sum(codex), Tokens { input: 1000, output: 150, cache_read: 2000, cache_write: 0, messages: 2 });
        let limits = codex.limits.as_ref().unwrap();
        let primary = limits.primary.as_ref().unwrap();
        assert_eq!(primary.used_percent, 42.5);
        assert_eq!(primary.resets_ms, Some((NOW + 3_600_000) / 1000 * 1000));
        assert_eq!(limits.plan.as_deref(), Some("plus"));
    }

    #[test]
    fn agy_gives_prompts_only_and_missing_logs_are_marked() {
        let home = tempfile::tempdir().unwrap();
        let line = |ts: i64| format!("{{\"display\":\"a prompt\",\"timestamp\":{ts},\"conversationId\":\"c\"}}\n");
        write(&home.path().join(AGY_HISTORY), &(line(NOW - 1000) + &line(NOW - 2000) + &line(NOW - 40 * DAY_MS)));
        let report = Usage::default().report(home.path(), 14, NOW);
        let agy = agent(&report, "agy");
        assert!(agy.found && !agy.tokens);
        assert_eq!(sum(agy).messages, 2);
        assert!(!agent(&report, "claude").found && agent(&report, "claude").hours.is_empty());
        assert!(!agent(&report, "codex").found);
    }

    #[test]
    fn a_growing_log_is_read_on_and_old_files_are_not_read() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join(".claude/projects/p/s.jsonl");
        write(&path, &claude_line("m1", NOW - 60_000, 1, 1));
        let usage = Usage::default();
        assert_eq!(sum(agent(&usage.report(home.path(), 1, NOW), "claude")).messages, 1);

        // Half a line: not taken until it is whole.
        let next = claude_line("m2", NOW - 30_000, 1, 1);
        let (head, tail) = next.split_at(next.len() / 2);
        let mut file = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        file.write_all(head.as_bytes()).unwrap();
        assert_eq!(sum(agent(&usage.report(home.path(), 1, NOW), "claude")).messages, 1);
        file.write_all(tail.as_bytes()).unwrap();
        assert_eq!(sum(agent(&usage.report(home.path(), 1, NOW), "claude")).messages, 2);
        assert_eq!(usage.files.lock().unwrap()[&path].claude.len(), 2);

        // A file last changed before the period is not opened at all.
        let old = home.path().join(".codex/sessions/2026/10/01/rollout-old.jsonl");
        write(&old, &codex_line(NOW - 60_000, 10, 0, 10));
        let then = SystemTime::UNIX_EPOCH + Duration::from_millis((NOW - 20 * DAY_MS) as u64);
        File::options().write(true).open(&old).unwrap().set_modified(then).unwrap();
        assert_eq!(sum(agent(&usage.report(home.path(), 14, NOW), "codex")).messages, 0);
        assert!(!usage.files.lock().unwrap().contains_key(&old));
    }
}
