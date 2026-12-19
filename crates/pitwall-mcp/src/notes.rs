//! A workspace's shared notes (D-020, T-168): agents and people write what
//! they did and what the others should know, so the agents working on one
//! project understand each other. They live in the vault, beside the tasks:
//! `<vault>/Qeydlər/<workspace>/<title>.md`, plain Markdown for Obsidian.
//!
//! - a note is only ever added to: each entry is a `### <time> · <author>`
//!   heading and its text, appended; nothing is rewritten or removed;
//! - the workspace is the board tab of the writer's card, so one
//!   workspace's notes are not seen from another;
//! - times are UTC (`2026-12-19 06:40 UTC`): the server may run anywhere.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;

/// The folder under the vault's root.
pub const DIR: &str = "Qeydlər";
/// Where notes go when the writer's workspace is not known (a person's own computer).
pub const GENERAL: &str = "umumi";
/// The longest title and entry.
pub const MAX_TITLE: usize = 120;
pub const MAX_TEXT: usize = 20_000;
/// How a heading of an entry starts.
const ENTRY: &str = "### ";

/// A note in a workspace.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NoteInfo {
    pub title: String,
    /// Its file name, `<title>.md`.
    pub file: String,
    pub updated_ms: u64,
    pub entries: usize,
}

/// One entry of a note.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Entry {
    pub note: String,
    pub at: String,
    pub author: String,
    pub text: String,
}

/// One writer at a time in the process: the board's page and every agent's
/// MCP session write through their own [`Notes`].
static WRITING: Mutex<()> = Mutex::new(());

/// The notes of every workspace, under one folder.
#[derive(Debug, Clone)]
pub struct Notes {
    root: PathBuf,
}

impl Notes {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    /// Beside the tasks folder `tasks` (`<vault>/Tapşırıqlar`): `<vault>/Qeydlər`.
    pub fn beside(tasks: &Path) -> Self {
        Self::new(tasks.parent().unwrap_or(tasks).join(DIR))
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The folder of `workspace`, after checking it is a workspace id.
    pub fn dir(&self, workspace: &str) -> Result<PathBuf, String> {
        if !crate::board::is_workspace_id(workspace) {
            return Err(format!("{workspace:?} is not a workspace"));
        }
        Ok(self.root.join(workspace))
    }

    /// Adds an entry by `author` to note `title` in `workspace`, making the
    /// note if it is new; returns the note's file name.
    pub fn write(&self, workspace: &str, author: &str, title: &str, text: &str) -> Result<String, String> {
        self.write_at(workspace, author, title, text, SystemTime::now())
    }

    pub(crate) fn write_at(&self, workspace: &str, author: &str, title: &str, text: &str, now: SystemTime) -> Result<String, String> {
        let title = title.trim();
        let text = text.trim();
        if title.is_empty() || title.chars().count() > MAX_TITLE {
            return Err(format!("a note's title is 1 to {MAX_TITLE} characters"));
        }
        if text.is_empty() || text.len() > MAX_TEXT {
            return Err(format!("an entry is 1 to {MAX_TEXT} bytes"));
        }
        let file = file_name(title).ok_or("the title has no letters or digits to name the note by")?;
        let dir = self.dir(workspace)?;
        let _one_at_a_time = WRITING.lock().unwrap_or_else(PoisonError::into_inner);
        fs::create_dir_all(&dir).map_err(|err| format!("{}: {err}", dir.display()))?;
        let path = dir.join(&file);
        let fresh = !path.exists();
        let mut out = OpenOptions::new().create(true).append(true).open(&path).map_err(|err| format!("{}: {err}", path.display()))?;
        let mut entry = String::new();
        if fresh {
            entry.push_str(&format!("# {}\n", one_line(title)));
        }
        entry.push_str(&format!("\n{ENTRY}{} · {}\n\n{}\n", utc_stamp(now), one_line(author), escaped(text)));
        out.write_all(entry.as_bytes()).map_err(|err| format!("{}: {err}", path.display()))?;
        Ok(file)
    }

    /// The notes of `workspace`, the latest changed first.
    pub fn list(&self, workspace: &str) -> Result<Vec<NoteInfo>, String> {
        let dir = self.dir(workspace)?;
        let Ok(read) = fs::read_dir(&dir) else { return Ok(Vec::new()) };
        let mut notes: Vec<NoteInfo> = read
            .flatten()
            .filter_map(|entry| {
                let file = entry.file_name().to_str()?.to_string();
                if !file.ends_with(".md") {
                    return None;
                }
                let text = fs::read_to_string(entry.path()).ok()?;
                let updated_ms = entry.metadata().ok()?.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64;
                Some(NoteInfo { title: title_of(&text, &file), entries: parse(&text, "").len(), file, updated_ms })
            })
            .collect();
        notes.sort_by(|a, b| b.updated_ms.cmp(&a.updated_ms).then_with(|| a.file.cmp(&b.file)));
        Ok(notes)
    }

    /// The latest entries of `workspace`, newest first: of every note, or,
    /// with `query`, of the notes whose title or entries hold it (any case).
    pub fn entries(&self, workspace: &str, query: Option<&str>, limit: usize) -> Result<Vec<Entry>, String> {
        let dir = self.dir(workspace)?;
        let query = query.map(str::trim).filter(|q| !q.is_empty()).map(str::to_lowercase);
        let mut all: Vec<(u64, usize, Entry)> = Vec::new();
        for note in self.list(workspace)? {
            let Ok(text) = fs::read_to_string(dir.join(&note.file)) else { continue };
            let title_hit = query.as_ref().is_some_and(|q| note.title.to_lowercase().contains(q));
            for (i, entry) in parse(&text, &note.title).into_iter().enumerate() {
                let hit = match &query {
                    None => true,
                    Some(q) => title_hit || entry.text.to_lowercase().contains(q) || entry.author.to_lowercase().contains(q),
                };
                if hit {
                    all.push((note.updated_ms, i, entry));
                }
            }
        }
        // Newest first: by time written, then by place in the note.
        all.sort_by(|a, b| b.2.at.cmp(&a.2.at).then(b.0.cmp(&a.0)).then(b.1.cmp(&a.1)));
        Ok(all.into_iter().take(limit).map(|(_, _, entry)| entry).collect())
    }
}

/// `<title>.md` with what file systems refuse taken out; letters of any
/// alphabet stay, so Obsidian shows the title as it was written.
pub fn file_name(title: &str) -> Option<String> {
    let cleaned: String = title
        .chars()
        .map(|c| if c.is_control() || "/\\:*?\"<>|#^[]".contains(c) { ' ' } else { c })
        .collect();
    let words: Vec<&str> = cleaned.split_whitespace().collect();
    let name = words.join(" ");
    let name = name.trim_matches(|c: char| c == '.' || c.is_whitespace());
    if !name.chars().any(char::is_alphanumeric) {
        return None;
    }
    let name: String = name.chars().take(80).collect();
    Some(format!("{}.md", name.trim_end()))
}

/// The note's `# title`, else its file name without `.md`.
fn title_of(text: &str, file: &str) -> String {
    text.lines()
        .find_map(|line| line.strip_prefix("# "))
        .map(|t| t.trim().to_string())
        .unwrap_or_else(|| file.trim_end_matches(".md").to_string())
}

/// The entries of a note's text, in the order written.
fn parse(text: &str, note: &str) -> Vec<Entry> {
    let mut entries: Vec<Entry> = Vec::new();
    for line in text.lines() {
        if let Some(head) = line.strip_prefix(ENTRY) {
            let (at, author) = head.split_once(" · ").unwrap_or((head, ""));
            entries.push(Entry { note: note.to_string(), at: at.trim().to_string(), author: author.trim().to_string(), text: String::new() });
        } else if let Some(entry) = entries.last_mut() {
            entry.text.push_str(line);
            entry.text.push('\n');
        }
    }
    for entry in &mut entries {
        entry.text = entry.text.trim().replace("\n\\### ", "\n### ");
        if let Some(rest) = entry.text.strip_prefix("\\### ") {
            entry.text = format!("### {rest}");
        }
    }
    entries
}

/// A line of text where a heading would start an entry is kept as text.
fn escaped(text: &str) -> String {
    text.lines().map(|line| if line.starts_with(ENTRY) { format!("\\{line}") } else { line.to_string() }).collect::<Vec<_>>().join("\n")
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// `2026-12-19 06:40 UTC`.
pub fn utc_stamp(at: SystemTime) -> String {
    let secs = at.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let (days, rest) = (secs / 86_400, secs % 86_400);
    // Days since 1970-01-01 to a civil date (Howard Hinnant's algorithm).
    let z = days as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02} {:02}:{:02} UTC", rest / 3600, rest % 3600 / 60)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn at(minutes: u64) -> SystemTime {
        // 2026-12-19 06:00 UTC, then `minutes` later.
        UNIX_EPOCH + Duration::from_secs(1_797_660_000 + minutes * 60)
    }

    #[test]
    fn times_are_utc_dates() {
        assert_eq!(utc_stamp(UNIX_EPOCH), "1970-01-01 00:00 UTC");
        assert_eq!(utc_stamp(at(40)), "2026-12-19 06:40 UTC");
        assert_eq!(utc_stamp(UNIX_EPOCH + Duration::from_secs(951_782_400)), "2000-02-29 00:00 UTC");
    }

    #[test]
    fn a_note_is_only_added_to_and_each_workspace_keeps_its_own() {
        let dir = tempfile::tempdir().unwrap();
        let notes = Notes::new(dir.path().join(DIR));
        let file = notes.write_at("ws-team", "claude@besir", "API qərarları", "POST /api/clone əlavə olundu.", at(0)).unwrap();
        assert_eq!(file, "API qərarları.md");
        notes.write_at("ws-team", "codex@omer", "API qərarları", "Ön tərəf 409-u göstərir.\n### not a heading", at(5)).unwrap();
        notes.write_at("ws-team", "Kamil (insan)", "Dizayn", "Rənglər: narıncı əsas.", at(7)).unwrap();
        notes.write_at("ws-other", "claude@k4", "Gizli", "başqa workspace", at(9)).unwrap();

        let text = fs::read_to_string(dir.path().join(DIR).join("ws-team").join("API qərarları.md")).unwrap();
        assert!(text.starts_with("# API qərarları\n\n### 2026-12-19 06:00 UTC · claude@besir\n\nPOST /api/clone əlavə olundu.\n"), "{text}");
        assert!(text.contains("POST /api/clone əlavə olundu."), "the first entry is still there");

        let listed = notes.list("ws-team").unwrap();
        assert_eq!(listed.iter().map(|n| (n.title.as_str(), n.entries)).collect::<Vec<_>>().len(), 2);
        assert_eq!(listed.iter().find(|n| n.title == "API qərarları").unwrap().entries, 2, "a heading in the text is not an entry");

        let recent = notes.entries("ws-team", None, 10).unwrap();
        assert_eq!(recent.iter().map(|e| e.author.as_str()).collect::<Vec<_>>(), ["Kamil (insan)", "codex@omer", "claude@besir"]);
        assert_eq!(recent[1].text, "Ön tərəf 409-u göstərir.\n### not a heading");
        assert!(notes.entries("ws-team", Some("gizli"), 10).unwrap().is_empty(), "another workspace's note is not found");
        let found = notes.entries("ws-team", Some("409"), 10).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(notes.entries("ws-team", Some("api QƏRAR"), 10).unwrap().len(), 2, "a title match brings its entries");
        assert_eq!(notes.entries("ws-team", None, 1).unwrap().len(), 1);
    }

    #[test]
    fn bad_titles_workspaces_and_texts_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let notes = Notes::new(dir.path());
        assert!(notes.write("../etc", "a", "t", "x").is_err());
        assert!(notes.write("ws", "a", "", "x").is_err());
        assert!(notes.write("ws", "a", "t", "   ").is_err());
        assert!(notes.write("ws", "a", "???", "x").is_err());
        assert!(notes.write("ws", "a", &"t".repeat(MAX_TITLE + 1), "x").is_err());
        assert_eq!(file_name("../../a/b: c?").as_deref(), Some("a b c.md"));
        assert_eq!(file_name("  Qərar #3: [API]  ").as_deref(), Some("Qərar 3 API.md"));
        assert!(notes.list("ws-none").unwrap().is_empty());
    }
}
