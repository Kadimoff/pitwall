//! A workspace's shared notes (D-020, T-168): agents and people write what
//! they did and what the others should know, so the agents working on one
//! project understand each other. They live in the vault, beside the tasks:
//! `<vault>/Qeydlər/<workspace>/<title>.md`, plain Markdown for Obsidian.
//!
//! - a note is only ever added to: each entry is a `### <time> · <author>`
//!   heading and its text, appended; nothing is rewritten or removed;
//! - the workspace is the board tab of the writer's card, so one
//!   workspace's notes are not seen from another;
//! - times are UTC (`2026-12-19 06:40 UTC`): the server may run anywhere;
//! - the notes are a brain (T-205): `[[title]]` in an entry links to another
//!   note, as in Obsidian; [`Notes::graph`] gives the notes, the tasks they
//!   name and the ones who wrote them, and the lines between.

use std::collections::{BTreeMap, BTreeSet};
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

/// A node of a workspace's brain (T-205): a note, a task notes name
/// (`T-012`), someone who wrote in a note, or a note linked to that is not
/// written yet.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct GraphNode {
    /// `note:<file>`, `task:T-012`, `author:<name>` or `missing:<title>`.
    pub id: String,
    /// `note`, `task`, `author` or `missing`.
    pub kind: &'static str,
    pub label: String,
    /// A note's entries; 0 for the others.
    pub entries: usize,
    pub updated_ms: u64,
    /// How many lines meet it.
    pub degree: usize,
}

/// A line of the brain: `link` (`[[ ]]` from one note to another), `task`
/// (a note names a task) or `author` (someone wrote in a note).
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub struct GraphEdge {
    pub from: String,
    pub to: String,
    pub kind: &'static str,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Graph {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
}

/// One note, whole, with what links to it and what it links to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NoteRead {
    pub title: String,
    pub file: String,
    pub entries: Vec<Entry>,
    /// Titles it links to with `[[ ]]`, as written; those not written yet too.
    pub links_out: Vec<String>,
    /// Titles of the notes that link to it.
    pub links_in: Vec<String>,
    /// Tasks it names.
    pub tasks: Vec<String>,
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

    /// Every note of `workspace` with its text, the latest changed first.
    fn texts(&self, workspace: &str) -> Result<Vec<(NoteInfo, String)>, String> {
        let dir = self.dir(workspace)?;
        Ok(self.list(workspace)?.into_iter().filter_map(|note| fs::read_to_string(dir.join(&note.file)).ok().map(|text| (note, text))).collect())
    }

    /// The brain of `workspace` (T-205): its notes, the tasks they name, the
    /// ones who wrote them, and the lines between them.
    pub fn graph(&self, workspace: &str) -> Result<Graph, String> {
        let notes = self.texts(workspace)?;
        let by_name = names(notes.iter().map(|(n, _)| n));
        let mut nodes: BTreeMap<String, GraphNode> = BTreeMap::new();
        let mut edges: BTreeSet<GraphEdge> = BTreeSet::new();
        let node = |id: String, kind: &'static str, label: String| GraphNode { id, kind, label, entries: 0, updated_ms: 0, degree: 0 };
        for (note, text) in &notes {
            let id = format!("note:{}", note.file);
            nodes.insert(id.clone(), GraphNode { entries: note.entries, updated_ms: note.updated_ms, ..node(id.clone(), "note", note.title.clone()) });
            let entries = parse(text, &note.title);
            let body: String = entries.iter().map(|e| e.text.as_str()).collect::<Vec<_>>().join("\n");
            for target in wiki_links(&body) {
                let to = match by_name.get(&target.to_lowercase()) {
                    Some(file) => format!("note:{file}"),
                    None => {
                        let missing = format!("missing:{}", target.to_lowercase());
                        nodes.entry(missing.clone()).or_insert_with(|| node(missing.clone(), "missing", target.clone()));
                        missing
                    }
                };
                if to != id {
                    edges.insert(GraphEdge { from: id.clone(), to, kind: "link" });
                }
            }
            for task in task_ids(&format!("{}\n{body}", note.title)) {
                let to = format!("task:{task}");
                nodes.entry(to.clone()).or_insert_with(|| node(to.clone(), "task", task.clone()));
                edges.insert(GraphEdge { from: id.clone(), to, kind: "task" });
            }
            for author in entries.iter().map(|e| e.author.as_str()).filter(|a| !a.is_empty()).collect::<BTreeSet<_>>() {
                let to = format!("author:{author}");
                nodes.entry(to.clone()).or_insert_with(|| node(to.clone(), "author", author.to_string()));
                edges.insert(GraphEdge { from: id.clone(), to, kind: "author" });
            }
        }
        for edge in &edges {
            for end in [&edge.from, &edge.to] {
                if let Some(n) = nodes.get_mut(end) {
                    n.degree += 1;
                }
            }
        }
        Ok(Graph { nodes: nodes.into_values().collect(), edges: edges.into_iter().collect() })
    }

    /// The note called `title` (any case, or its file name), whole.
    pub fn read(&self, workspace: &str, title: &str) -> Result<NoteRead, String> {
        let notes = self.texts(workspace)?;
        let file = self.find(&notes, workspace, title)?;
        let by_name = names(notes.iter().map(|(n, _)| n));
        let (note, text) = notes.iter().find(|(n, _)| n.file == file).ok_or("the note went away")?;
        let entries = parse(text, &note.title);
        let body = |entries: &[Entry]| entries.iter().map(|e| e.text.as_str()).collect::<Vec<_>>().join("\n");
        let own = body(&entries);
        let mut links_out: Vec<String> = Vec::new();
        for target in wiki_links(&own) {
            let shown = by_name.get(&target.to_lowercase()).and_then(|f| notes.iter().find(|(n, _)| &n.file == f)).map_or(target.clone(), |(n, _)| n.title.clone());
            if !links_out.contains(&shown) && shown != note.title {
                links_out.push(shown);
            }
        }
        let links_in = notes
            .iter()
            .filter(|(other, _)| other.file != note.file)
            .filter(|(other, text)| wiki_links(&body(&parse(text, &other.title))).iter().any(|t| by_name.get(&t.to_lowercase()) == Some(&note.file)))
            .map(|(other, _)| other.title.clone())
            .collect();
        Ok(NoteRead { title: note.title.clone(), file: note.file.clone(), links_out, links_in, tasks: task_ids(&format!("{}\n{own}", note.title)), entries })
    }

    /// Links note `from` to note `to`: an entry `→ [[to]]` in `from`, by
    /// `author`, with why. Both must be written already, so a mistyped title
    /// makes no empty note.
    pub fn link(&self, workspace: &str, author: &str, from: &str, to: &str, why: Option<&str>) -> Result<(String, String), String> {
        let notes = self.texts(workspace)?;
        let from = self.find(&notes, workspace, from)?;
        let to = self.find(&notes, workspace, to)?;
        if from == to {
            return Err("a note is not linked to itself".into());
        }
        let title = |file: &str| notes.iter().find(|(n, _)| n.file == file).map(|(n, _)| n.title.clone()).unwrap_or_default();
        let (from, to) = (title(&from), title(&to));
        let why = why.map(str::trim).filter(|w| !w.is_empty());
        let text = match why {
            Some(why) => format!("→ [[{to}]] — {why}"),
            None => format!("→ [[{to}]]"),
        };
        self.write(workspace, author, &from, &text)?;
        Ok((from, to))
    }

    /// The file of the note called `title`, or why there is none, with the
    /// titles that come close.
    fn find(&self, notes: &[(NoteInfo, String)], workspace: &str, title: &str) -> Result<String, String> {
        let wanted = title.trim().to_lowercase();
        if let Some(file) = names(notes.iter().map(|(n, _)| n)).get(&wanted) {
            return Ok(file.clone());
        }
        let close: Vec<&str> = notes.iter().map(|(n, _)| n.title.as_str()).filter(|t| !wanted.is_empty() && (t.to_lowercase().contains(&wanted) || wanted.contains(&t.to_lowercase()))).take(5).collect();
        Err(if close.is_empty() {
            format!("No note «{}» in workspace {workspace}: list_notes gives the titles.", title.trim())
        } else {
            format!("No note «{}» in workspace {workspace}. Did you mean: {}?", title.trim(), close.join(", "))
        })
    }
}

/// A note's names, lower case, to its file: its title, and its file name
/// without `.md` (what Obsidian links by).
fn names<'a>(notes: impl Iterator<Item = &'a NoteInfo>) -> BTreeMap<String, String> {
    let mut by_name = BTreeMap::new();
    for note in notes {
        by_name.entry(note.title.to_lowercase()).or_insert_with(|| note.file.clone());
        by_name.entry(note.file.trim_end_matches(".md").to_lowercase()).or_insert_with(|| note.file.clone());
    }
    by_name
}

/// The notes `[[ ]]` links to, in order, once each: `[[a|shown]]` and
/// `[[a#part]]` are links to `a`.
pub fn wiki_links(text: &str) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("[[") {
        rest = &rest[start + 2..];
        let Some(end) = rest.find("]]") else { break };
        let inner = &rest[..end];
        rest = &rest[end + 2..];
        if inner.contains('\n') || inner.contains("[[") {
            continue;
        }
        let target = inner.split(['|', '#']).next().unwrap_or("").trim();
        if !target.is_empty() && !found.iter().any(|f| f.eq_ignore_ascii_case(target)) {
            found.push(target.to_string());
        }
    }
    found
}

/// The tasks a text names, `T-012`, in order, once each.
pub fn task_ids(text: &str) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i + 2 < chars.len() {
        let starts = chars[i] == 'T' && chars[i + 1] == '-' && (i == 0 || !chars[i - 1].is_alphanumeric());
        if starts {
            let digits: String = chars[i + 2..].iter().take_while(|c| c.is_ascii_digit()).collect();
            let after = chars.get(i + 2 + digits.len());
            if digits.len() >= 3 && !after.is_some_and(|c| c.is_alphanumeric()) {
                let id = format!("T-{digits}");
                if !found.contains(&id) {
                    found.push(id);
                }
                i += 2 + digits.len();
                continue;
            }
        }
        i += 1;
    }
    found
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
    fn links_and_tasks_are_read_out_of_the_text() {
        assert_eq!(wiki_links("bax [[API qərarları]], [[Dizayn|rənglər]] və [[api qərarları#409]]; [[ ]] [[yarım"), ["API qərarları", "Dizayn"]);
        assert_eq!(task_ids("T-012: login, T-12 deyil, XT-013 deyil, T-0140 və T-012 yenə"), ["T-012", "T-0140"]);
    }

    #[test]
    fn the_brain_is_the_notes_their_tasks_and_writers_and_the_lines_between() {
        let dir = tempfile::tempdir().unwrap();
        let notes = Notes::new(dir.path().join(DIR));
        notes.write_at("ws-team", "claude@besir", "API qərarları", "T-012 üçün POST /api/clone. Dizayna bax: [[Dizayn]].", at(0)).unwrap();
        notes.write_at("ws-team", "codex@omer", "Dizayn", "Rənglər. [[Yoxdur hələ]]", at(5)).unwrap();
        notes.write_at("ws-team", "claude@besir", "T-012: login", "Bitdi.", at(7)).unwrap();
        notes.write_at("ws-other", "claude@k4", "Gizli", "[[Dizayn]] T-099", at(9)).unwrap();

        let graph = notes.graph("ws-team").unwrap();
        let ids: Vec<&str> = graph.nodes.iter().map(|n| n.id.as_str()).collect();
        assert_eq!(
            ids,
            [
                "author:claude@besir",
                "author:codex@omer",
                "missing:yoxdur hələ",
                "note:API qərarları.md",
                "note:Dizayn.md",
                "note:T-012 login.md",
                "task:T-012",
            ]
        );
        let has = |from: &str, to: &str, kind: &str| graph.edges.iter().any(|e| e.from == from && e.to == to && e.kind == kind);
        assert!(has("note:API qərarları.md", "note:Dizayn.md", "link"));
        assert!(has("note:Dizayn.md", "missing:yoxdur hələ", "link"));
        assert!(has("note:API qərarları.md", "task:T-012", "task"));
        assert!(has("note:T-012 login.md", "task:T-012", "task"), "a title names its task too");
        assert!(has("note:T-012 login.md", "author:claude@besir", "author"));
        assert!(!ids.iter().any(|id| id.contains("Gizli") || id.contains("T-099") || id.contains("k4")), "another workspace's notes are not in it");
        let degree = |id: &str| graph.nodes.iter().find(|n| n.id == id).unwrap().degree;
        assert_eq!(degree("note:API qərarları.md"), 3);
        assert_eq!(degree("task:T-012"), 2);
        assert_eq!(notes.graph("ws-none").unwrap(), Graph::default());

        let read = notes.read("ws-team", "dizayn").unwrap();
        assert_eq!(read.title, "Dizayn");
        assert_eq!(read.links_out, ["Yoxdur hələ"]);
        assert_eq!(read.links_in, ["API qərarları"]);
        assert_eq!(read.entries.len(), 1);
        assert!(notes.read("ws-team", "Gizli").unwrap_err().contains("list_notes"));
        assert!(notes.read("ws-team", "API").unwrap_err().contains("API qərarları"), "a close title is offered");

        let (from, to) = notes.link("ws-team", "codex@omer", "t-012: login", "api qərarları", Some("endpoint orada")).unwrap();
        assert_eq!((from.as_str(), to.as_str()), ("T-012: login", "API qərarları"));
        assert_eq!(notes.read("ws-team", "API qərarları").unwrap().links_in, ["T-012: login"]);
        assert!(notes.read("ws-team", "T-012: login").unwrap().entries.last().unwrap().text.contains("→ [[API qərarları]] — endpoint orada"));
        assert!(notes.link("ws-team", "a", "Dizayn", "Yoxdur hələ", None).is_err(), "a note not written yet is not linked to");
        assert!(notes.link("ws-team", "a", "Dizayn", "dizayn", None).is_err());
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
