//! The task store: a folder of `T-NNN.md` files and the transitions between
//! their statuses, with the rules from the format's table.

use std::fs;
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};

use crate::doc::{TaskDoc, yaml_id_list, yaml_quoted_list, yaml_str};
use crate::error::{Error, Result};
use crate::globs;
use crate::model::{Actor, Meta, Role, Status, is_valid_agent_name, owner_matches};

/// Maximum length of a task's «Kontekst» section, in characters.
pub const CONTEXT_LIMIT: usize = 3000;

const RESULT_SECTION: &str = "Nəticə";
const CRITERIA_SECTION: &str = "Meyar";
const JOURNAL_SECTION: &str = "Agent qeydləri";
const REVIEW_SECTION: &str = "Review";

/// A task file: its frontmatter, plus the text for everything else.
#[derive(Debug, Clone)]
pub struct Task {
    pub meta: Meta,
    doc: TaskDoc,
}

impl Task {
    /// A section's content, e.g. `section("Meyar")`.
    pub fn section(&self, name: &str) -> Option<&str> {
        self.doc.section(name)
    }

    /// The whole file.
    pub fn text(&self) -> String {
        self.doc.render()
    }
}

/// Every task's frontmatter, plus the files that could not be read.
#[derive(Debug, Default)]
pub struct Listing {
    pub tasks: Vec<Meta>,
    pub problems: Vec<Error>,
}

/// What `create` needs; the rest of the frontmatter is filled in.
#[derive(Debug, Clone)]
pub struct NewTask {
    pub title: String,
    pub role: Role,
    pub owner: Option<String>,
    pub files: Vec<String>,
    pub depends_on: Vec<String>,
    pub phase: Option<u32>,
    /// The «Tapşırıq» section.
    pub task: String,
    /// The «Meyar» checklist, one item per entry.
    pub criteria: Vec<String>,
    /// The «Kontekst» section, at most [`CONTEXT_LIMIT`] characters.
    pub context: String,
    /// The board workspace (tab id) it belongs to, so agents of other
    /// workspaces do not take it. None: any workspace.
    pub workspace: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    Approve { note: Option<String> },
    Reject { reason: String },
}

type Clock = Box<dyn Fn() -> String + Send + Sync>;

/// Proof that the caller holds the vault's write lock.
type Locked<'a> = MutexGuard<'a, ()>;

/// The task folder (`obsidian/Tapşırıqlar`). Safe to share between threads:
/// changes are serialized, and each file is replaced atomically.
pub struct Vault {
    dir: PathBuf,
    journal: Option<PathBuf>,
    write_lock: Mutex<()>,
    /// Local date and time, `YYYY-MM-DD HH:MM`.
    now: Clock,
    /// Whether only a person moves a task to done: an agent's approval then
    /// marks the task checked and leaves it in review (server mode, D-021).
    person_approves: AtomicBool,
}

impl Vault {
    pub fn open(dir: impl Into<PathBuf>) -> Result<Self> {
        let dir = dir.into();
        if !dir.is_dir() {
            let message = format!("no task folder at {}", dir.display());
            return Err(io::Error::new(io::ErrorKind::NotFound, message).into());
        }
        Ok(Self {
            dir,
            journal: None,
            write_lock: Mutex::new(()),
            now: Box::new(|| jiff::ZonedDateTime::now().strftime("%Y-%m-%d %H:%M").to_string()),
            person_approves: AtomicBool::new(false),
        })
    }

    /// Leaves the last word on work in review to a person: an agent that
    /// approves marks the task checked (`reviewed_by`) and it stays in
    /// review until root or an admin approves it. The team server turns this
    /// on (D-021); locally an agent's approval still moves a task to done.
    pub fn require_person_to_approve(&self, on: bool) {
        self.person_approves.store(on, Ordering::Relaxed);
    }

    pub fn person_approves(&self) -> bool {
        self.person_approves.load(Ordering::Relaxed)
    }

    /// Replaces the source of today's date (`YYYY-MM-DD`), e.g. in tests. The
    /// journal then reads the time of day as `00:00`.
    pub fn with_clock(self, today: impl Fn() -> String + Send + Sync + 'static) -> Self {
        self.with_time(today)
    }

    /// Replaces the clock, e.g. in tests: `now` gives the local date and time
    /// as `YYYY-MM-DD HH:MM`.
    pub fn with_time(mut self, now: impl Fn() -> String + Send + Sync + 'static) -> Self {
        self.now = Box::new(now);
        self
    }

    /// Also notes every transition in the day's journal file in `dir`
    /// (`YYYY-MM-DD.md`, section «Agent qeydləri»), creating it if needed.
    pub fn with_journal(mut self, dir: impl Into<PathBuf>) -> Self {
        self.journal = Some(dir.into());
        self
    }

    pub fn journal(&self) -> Option<&Path> {
        self.journal.as_deref()
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// All tasks in ID order. Reads only the frontmatter of each file.
    pub fn list(&self) -> Listing {
        let mut listing = Listing::default();
        let entries = match fs::read_dir(&self.dir) {
            Ok(entries) => entries,
            Err(err) => {
                listing.problems.push(err.into());
                return listing;
            }
        };
        let mut ids: Vec<(u64, String)> = entries
            .filter_map(|entry| entry.ok()?.file_name().to_str().and_then(id_from_file_name))
            .collect();
        ids.sort();
        for (_, id) in ids {
            match self.read_meta(&id) {
                Ok(meta) => listing.tasks.push(meta),
                Err(err) => listing.problems.push(err),
            }
        }
        listing
    }

    pub fn get(&self, id: &str) -> Result<Task> {
        self.read_task(id)
    }

    /// New task in `todo`, with the next free ID. Planners and people only.
    pub fn create(&self, actor: &Actor, new: NewTask) -> Result<Task> {
        if !(*actor == Actor::Human || actor.has_role(Role::Planner)) {
            return Err(Error::Forbidden("only a planner or a person can create tasks".into()));
        }
        let new = validate_new(new)?;

        let guard = self.lock();
        for dep in &new.depends_on {
            if !self.path(dep)?.exists() {
                return Err(Error::InvalidInput(format!("depends_on names an unknown task: {dep}")));
            }
        }
        let id = self.next_id()?;
        let path = self.path(&id)?;
        if path.exists() {
            let message = format!("{} already exists", path.display());
            return Err(io::Error::new(io::ErrorKind::AlreadyExists, message).into());
        }
        write_atomic(&path, &render_new(&id, &new, &self.today()))?;
        let task = self.read_task(&id)?;
        self.note(&guard, actor, &task);
        Ok(task)
    }

    /// `todo` → `in_progress`. The owner (an owner without a member, `claude`,
    /// is every member's agent of that kind, `claude@besir`), or with no owner an agent with the
    /// task's role; dependencies must be done, and no task in progress may
    /// share files with this one.
    pub fn claim(&self, actor: &Actor, id: &str) -> Result<Task> {
        let Actor::Agent { name, roles } = actor else {
            return Err(Error::Forbidden("only an agent can claim a task".into()));
        };
        check_agent_name(name)?;

        let guard = self.lock();
        let mut task = self.read_task(id)?;
        expect_status(&task, Status::Todo, "claim")?;
        match &task.meta.owner {
            Some(owner) if !owner_matches(owner, name) => {
                return Err(Error::Forbidden(format!("{id} belongs to {owner}")));
            }
            None if !roles.contains(&task.meta.role) => {
                return Err(Error::Forbidden(format!("{id} needs the {} role", task.meta.role)));
            }
            _ => {}
        }

        let pending: Vec<String> = task
            .meta
            .depends_on
            .iter()
            .filter(|dep| !matches!(self.read_meta(dep), Ok(meta) if meta.status.is_settled()))
            .cloned()
            .collect();
        if !pending.is_empty() {
            return Err(Error::Blocked { id: id.into(), pending });
        }

        let active = self.list().tasks.into_iter().filter(|other| other.status == Status::InProgress);
        for other in active.filter(|other| other.id != id) {
            for mine in &task.meta.files {
                if let Some(theirs) = other.files.iter().find(|theirs| globs::overlap(mine, theirs)) {
                    return Err(Error::FilesConflict {
                        id: id.into(),
                        other: other.id,
                        mine: mine.clone(),
                        theirs: theirs.clone(),
                    });
                }
            }
        }

        task.doc.set_key("status", Status::InProgress.as_str());
        task.doc.set_key("claimed_by", name);
        self.commit(&guard, actor, task)
    }

    /// `in_progress` → `review`, writing `result` as the «Nəticə» section and
    /// ticking the «Meyar» items numbered in `met` (from 1). Only the agent
    /// that claimed the task.
    pub fn finish(&self, actor: &Actor, id: &str, result: &str, met: &[usize]) -> Result<Task> {
        let Actor::Agent { name, .. } = actor else {
            return Err(Error::Forbidden("only the agent working on a task can finish it".into()));
        };
        let result = result.trim();
        if result.is_empty() {
            return Err(Error::InvalidInput("the result («Nəticə») is empty".into()));
        }

        let guard = self.lock();
        let mut task = self.read_task(id)?;
        expect_status(&task, Status::InProgress, "finish")?;
        if task.meta.claimed_by.as_deref() != Some(name) {
            let holder = task.meta.claimed_by.as_deref().unwrap_or("nobody");
            return Err(Error::Forbidden(format!("{id} is claimed by {holder}")));
        }
        task.doc.check_items(CRITERIA_SECTION, met).map_err(Error::InvalidInput)?;
        task.doc.set_section(RESULT_SECTION, result);
        task.doc.set_key("status", Status::Review.as_str());
        self.commit(&guard, actor, task)
    }

    /// `review` → `done` (approve) or back to `todo` (reject, with a reason).
    /// Reviewers and people; never the agent that did the work.
    pub fn review(&self, actor: &Actor, id: &str, verdict: Verdict) -> Result<Task> {
        if !(*actor == Actor::Human || actor.has_role(Role::Reviewer)) {
            return Err(Error::Forbidden("only a reviewer or a person can review".into()));
        }
        if let Verdict::Reject { reason } = &verdict
            && reason.trim().is_empty()
        {
            return Err(Error::InvalidInput("a rejection needs a reason".into()));
        }

        let guard = self.lock();
        let mut task = self.read_task(id)?;
        expect_status(&task, Status::Review, "review")?;
        if let Actor::Agent { name, .. } = actor
            && task.meta.claimed_by.as_deref() == Some(name)
        {
            return Err(Error::Forbidden(format!("{name} cannot review its own work")));
        }

        let today = self.today();
        let who = actor.label();
        match verdict {
            Verdict::Approve { note } if self.person_approves() && *actor != Actor::Human => {
                task.doc.set_key("reviewed_by", who);
                let note = note.map(|n| format!(" — {}", one_line(&n))).unwrap_or_default();
                task.doc.append_to_section(
                    REVIEW_SECTION,
                    &format!("- {today} · {who}: yoxladı, qəbulu insanındır{note}"),
                );
            }
            Verdict::Approve { note } => {
                task.doc.set_key("status", Status::Done.as_str());
                let note = note.map(|n| format!(" — {}", one_line(&n))).unwrap_or_default();
                task.doc
                    .append_to_section(REVIEW_SECTION, &format!("- {today} · {who}: qəbul edildi{note}"));
            }
            Verdict::Reject { reason } => {
                task.doc.set_key("status", Status::Todo.as_str());
                task.doc.set_key("claimed_by", "");
                // A new round: an earlier agent's check no longer stands.
                if task.meta.reviewed_by.is_some() {
                    task.doc.set_key("reviewed_by", "");
                }
                let reason = one_line(&reason);
                task.doc
                    .append_to_section(REVIEW_SECTION, &format!("- {today} · {who}: rədd edildi — {reason}"));
            }
        }
        self.commit(&guard, actor, task)
    }

    /// `todo`, `in_progress` or `review` → `cancelled`, with a reason (D-021).
    /// A person may cancel any of them; a planner only a task nobody has
    /// taken yet. The reason goes to the «Review» section.
    pub fn cancel(&self, actor: &Actor, id: &str, reason: &str) -> Result<Task> {
        let planner = actor.has_role(Role::Planner);
        if !(*actor == Actor::Human || planner) {
            return Err(Error::Forbidden("only a planner or a person can cancel a task".into()));
        }
        let reason = one_line(reason);
        if reason.is_empty() {
            return Err(Error::InvalidInput("cancelling needs a reason".into()));
        }

        let guard = self.lock();
        let mut task = self.read_task(id)?;
        match task.meta.status {
            Status::Todo => {}
            Status::InProgress | Status::Review if *actor == Actor::Human => {}
            Status::InProgress | Status::Review => {
                return Err(Error::Forbidden(format!(
                    "{id} is {}: an agent cancels only a task in todo; ask the person",
                    task.meta.status
                )));
            }
            status @ (Status::Done | Status::Cancelled) => {
                return Err(Error::WrongStatus { id: id.into(), status, action: "cancel", needed: Status::Todo });
            }
        }
        task.doc.set_key("status", Status::Cancelled.as_str());
        let today = self.today();
        let who = actor.label();
        task.doc
            .append_to_section(REVIEW_SECTION, &format!("- {today} · {who}: ləğv edildi — {reason}"));
        self.commit(&guard, actor, task)
    }

    /// `in_progress` → `todo`, when an agent is stuck. People only.
    pub fn release(&self, actor: &Actor, id: &str, reason: Option<&str>) -> Result<Task> {
        if *actor != Actor::Human {
            return Err(Error::Forbidden("only a person can take a task back from an agent".into()));
        }

        let guard = self.lock();
        let mut task = self.read_task(id)?;
        expect_status(&task, Status::InProgress, "release")?;
        task.doc.set_key("status", Status::Todo.as_str());
        task.doc.set_key("claimed_by", "");
        let today = self.today();
        let reason = reason.map(|r| format!(" — {}", one_line(r))).unwrap_or_default();
        task.doc
            .append_to_section(REVIEW_SECTION, &format!("- {today} · insan: geri qaytarıldı{reason}"));
        self.commit(&guard, actor, task)
    }

    /// Local date and time of day, from one reading of the clock.
    fn now(&self) -> (String, String) {
        let now = (self.now)();
        match now.split_once(' ') {
            Some((date, time)) => (date.into(), time.into()),
            None => (now, "00:00".into()),
        }
    }

    fn today(&self) -> String {
        self.now().0
    }

    fn lock(&self) -> Locked<'_> {
        // The lock guards no data, so a panic elsewhere cannot leave it inconsistent.
        self.write_lock.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The file for `id`. Refuses anything that is not a task ID, so an ID
    /// from an agent cannot point outside the folder.
    fn path(&self, id: &str) -> Result<PathBuf> {
        if !is_valid_id(id) {
            return Err(Error::InvalidInput(format!("'{id}' is not a task ID like T-001")));
        }
        Ok(self.dir.join(format!("{id}.md")))
    }

    fn next_id(&self) -> Result<String> {
        let mut max = 0;
        for entry in fs::read_dir(&self.dir)? {
            if let Some((n, _)) = entry?.file_name().to_str().and_then(id_from_file_name) {
                max = max.max(n);
            }
        }
        Ok(format!("T-{:03}", max + 1))
    }

    fn read_task(&self, id: &str) -> Result<Task> {
        let path = self.path(id)?;
        let text = fs::read_to_string(&path).map_err(|err| not_found(err, id))?;
        let doc = TaskDoc::parse(&text).map_err(|reason| Error::Invalid { path: path.clone(), reason })?;
        let meta = parse_meta(&doc.frontmatter(), &path, id)?;
        Ok(Task { meta, doc })
    }

    fn read_meta(&self, id: &str) -> Result<Meta> {
        let path = self.path(id)?;
        let file = fs::File::open(&path).map_err(|err| not_found(err, id))?;
        let invalid = |reason: &str| Error::Invalid {
            path: path.clone(),
            reason: reason.into(),
        };
        let mut lines = BufReader::new(file).lines();
        if lines.next().transpose()?.as_deref().map(str::trim_end) != Some("---") {
            return Err(invalid("the file must start with a `---` frontmatter line"));
        }
        let mut front = Vec::new();
        for line in lines {
            let line = line?;
            if line.trim_end() == "---" {
                return parse_meta(&front.join("\n"), &path, id);
            }
            front.push(line);
        }
        Err(invalid("the frontmatter has no closing `---` line"))
    }

    /// Writes a transition and notes it in the journal.
    fn commit(&self, guard: &Locked, actor: &Actor, task: Task) -> Result<Task> {
        let task = self.save(task)?;
        self.note(guard, actor, &task);
        Ok(task)
    }

    /// Stamps `updated` and writes the task.
    fn save(&self, mut task: Task) -> Result<Task> {
        task.doc.set_key("updated", &self.today());
        let path = self.path(&task.meta.id)?;
        write_atomic(&path, &task.doc.render())?;
        task.meta = parse_meta(&task.doc.frontmatter(), &path, &task.meta.id)?;
        Ok(task)
    }

    /// Adds `- HH:MM · who · T-00X → status — title` to the day's journal.
    /// Takes the write lock's guard, so concurrent transitions cannot lose
    /// each other's lines. The task file is the record: when the journal
    /// cannot be written, the transition stands and the failure is logged.
    fn note(&self, _locked: &Locked, actor: &Actor, task: &Task) {
        let Some(dir) = &self.journal else {
            return;
        };
        let (date, time) = self.now();
        let meta = &task.meta;
        let line = format!(
            "- {time} · {} · {} → {} — {}",
            actor.label(),
            meta.id,
            meta.status.as_str(),
            one_line(&meta.title)
        );
        let path = dir.join(format!("{date}.md"));
        if let Err(err) = append_to_journal(&path, &date, &line) {
            tracing::error!(id = %meta.id, path = %path.display(), "cannot write the journal: {err}");
        }
    }
}

fn append_to_journal(path: &Path, date: &str, line: &str) -> Result<()> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            format!("---\ntags: [jurnal]\n---\n# {date}\n\n## {JOURNAL_SECTION}\n")
        }
        Err(err) => return Err(err.into()),
    };
    let mut doc = TaskDoc::parse(&text).map_err(|reason| Error::Invalid {
        path: path.to_path_buf(),
        reason,
    })?;
    doc.append_to_section(JOURNAL_SECTION, line);
    write_atomic(path, &doc.render())
}

/// Writes a temporary file next to `path`, then renames it over `path`, so
/// readers (Obsidian, other tools) never see a half-written file.
fn write_atomic(path: &Path, text: &str) -> Result<()> {
    let name = path.file_name().map(|n| n.to_string_lossy()).unwrap_or_default();
    let tmp = path.with_file_name(format!(".{name}.pitwall-tmp"));
    let written = (|| {
        let mut file = fs::File::create(&tmp)?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        fs::rename(&tmp, path)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    Ok(written?)
}

fn not_found(err: io::Error, id: &str) -> Error {
    if err.kind() == io::ErrorKind::NotFound {
        Error::NotFound(id.into())
    } else {
        err.into()
    }
}

fn parse_meta(yaml: &str, path: &Path, id: &str) -> Result<Meta> {
    let meta: Meta = serde_saphyr::from_str(yaml).map_err(|err| Error::Invalid {
        path: path.to_path_buf(),
        reason: err.to_string(),
    })?;
    if meta.id != id {
        return Err(Error::Invalid {
            path: path.to_path_buf(),
            reason: format!("id {} does not match the file name", meta.id),
        });
    }
    Ok(meta)
}

fn expect_status(task: &Task, needed: Status, action: &'static str) -> Result<()> {
    if task.meta.status == needed {
        Ok(())
    } else {
        Err(Error::WrongStatus {
            id: task.meta.id.clone(),
            status: task.meta.status,
            action,
            needed,
        })
    }
}

fn check_agent_name(name: &str) -> Result<()> {
    if is_valid_agent_name(name) {
        Ok(())
    } else {
        Err(Error::InvalidInput(format!("'{name}' is not a valid agent name")))
    }
}

/// `T-` followed by digits.
fn is_valid_id(id: &str) -> bool {
    id.strip_prefix("T-")
        .is_some_and(|n| !n.is_empty() && n.len() <= 9 && n.bytes().all(|b| b.is_ascii_digit()))
}

fn id_from_file_name(name: &str) -> Option<(u64, String)> {
    let id = name.strip_suffix(".md")?;
    if !is_valid_id(id) {
        return None;
    }
    Some((id[2..].parse().ok()?, id.to_string()))
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn validate_new(mut new: NewTask) -> Result<NewTask> {
    let invalid = |message: String| Err(Error::InvalidInput(message));

    new.title = new.title.trim().to_string();
    if new.title.is_empty() || new.title.contains('\n') {
        return invalid("the title must be one non-empty line".into());
    }
    new.owner = new.owner.map(|o| o.trim().to_string()).filter(|o| !o.is_empty());
    if let Some(owner) = &new.owner {
        check_agent_name(owner)?;
    }
    new.workspace = new.workspace.map(|w| w.trim().to_string()).filter(|w| !w.is_empty());
    if let Some(workspace) = &new.workspace {
        let fine = workspace.len() <= 64 && workspace.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
        if !fine {
            return invalid(format!("the workspace must be a board tab id (letters, digits, - and _): {workspace}"));
        }
    }
    for pattern in &new.files {
        globs::validate(pattern).map_err(Error::InvalidInput)?;
    }
    for dep in &new.depends_on {
        if !is_valid_id(dep) {
            return invalid(format!("'{dep}' in depends_on is not a task ID like T-001"));
        }
    }
    if new.task.trim().is_empty() {
        return invalid("the task («Tapşırıq») is empty".into());
    }
    if new.criteria.is_empty() {
        return invalid("a task needs at least one criterion («Meyar»)".into());
    }
    for criterion in &new.criteria {
        if criterion.trim().is_empty() || criterion.contains('\n') {
            return invalid("each criterion must be one non-empty line".into());
        }
    }
    let len = new.context.chars().count();
    if len > CONTEXT_LIMIT {
        return Err(Error::ContextTooLong { len, max: CONTEXT_LIMIT });
    }
    Ok(new)
}

/// The task template from `obsidian/Şablonlar/Tapşırıq.md`, filled in.
fn render_new(id: &str, new: &NewTask, today: &str) -> String {
    let criteria: String = new.criteria.iter().map(|c| format!("- [ ] {}\n", c.trim())).collect();
    format!(
        "---
id: {id}
title: {title}
status: todo
role: {role}
owner: {owner}
claimed_by:\x20
files: {files}
depends_on: {depends_on}
phase: {phase}
created: {today}
updated: {today}
tags: [tapşırıq]
{workspace}---
## Tapşırıq
{task}

## Meyar
{criteria}
## Kontekst
{context}

## Nəticə


## Review

",
        title = yaml_str(&new.title),
        role = new.role,
        owner = new.owner.as_deref().unwrap_or(""),
        files = yaml_quoted_list(&new.files),
        depends_on = yaml_id_list(&new.depends_on),
        phase = new.phase.map(|p| p.to_string()).unwrap_or_default(),
        task = new.task.trim(),
        context = new.context.trim(),
        workspace = new.workspace.as_deref().map(|w| format!("workspace: {w}\n")).unwrap_or_default(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task(vault: &Vault, title: &str, owner: Option<&str>) -> String {
        let planner = Actor::agent("claude", [Role::Planner]);
        let new = NewTask {
            title: title.into(),
            role: Role::Backend,
            owner: owner.map(String::from),
            files: vec![format!("{title}/**")],
            depends_on: vec![],
            phase: None,
            task: "Do it.".into(),
            criteria: vec!["works".into()],
            context: String::new(),
            workspace: None,
        };
        vault.create(&planner, new).unwrap().meta.id
    }

    #[test]
    fn where_a_person_has_the_last_word_an_agents_approval_marks_the_task_checked() {
        let dir = tempfile::tempdir().unwrap();
        let vault = Vault::open(dir.path()).unwrap();
        vault.require_person_to_approve(true);
        let worker = Actor::agent("claude", [Role::Backend]);
        let agy = Actor::agent("agy", [Role::Reviewer]);
        let codex = Actor::agent("codex", [Role::Reviewer]);

        let id = task(&vault, "work", None);
        vault.claim(&worker, &id).unwrap();
        vault.finish(&worker, &id, "done", &[1]).unwrap();
        // The worker still cannot approve its own work.
        assert!(matches!(vault.review(&worker, &id, Verdict::Approve { note: None }), Err(Error::Forbidden(_))));

        let checked = vault.review(&agy, &id, Verdict::Approve { note: Some("tests pass".into()) }).unwrap();
        assert_eq!(checked.meta.status, Status::Review, "an agent's approval leaves it in review");
        assert_eq!(checked.meta.reviewed_by.as_deref(), Some("agy"));
        assert!(checked.section("Review").unwrap().contains("agy: yoxladı, qəbulu insanındır — tests pass"));
        assert_eq!(vault.get(&id).unwrap().meta.reviewed_by.as_deref(), Some("agy"), "it reads back");

        // A rejection still sends it back, and the check goes with it.
        let back = vault.review(&codex, &id, Verdict::Reject { reason: "no docs".into() }).unwrap();
        assert_eq!(back.meta.status, Status::Todo);
        assert_eq!(back.meta.reviewed_by, None);

        vault.claim(&worker, &id).unwrap();
        vault.finish(&worker, &id, "docs too", &[]).unwrap();
        vault.review(&agy, &id, Verdict::Approve { note: None }).unwrap();
        // The person's approval moves it to done.
        let done = vault.review(&Actor::Human, &id, Verdict::Approve { note: None }).unwrap();
        assert_eq!(done.meta.status, Status::Done);

        // Without the rule (local mode) an agent's approval is the last word, as before.
        vault.require_person_to_approve(false);
        let other = task(&vault, "other", None);
        vault.claim(&worker, &other).unwrap();
        vault.finish(&worker, &other, "done", &[]).unwrap();
        let approved = vault.review(&agy, &other, Verdict::Approve { note: None }).unwrap();
        assert_eq!(approved.meta.status, Status::Done);
        assert_eq!(approved.meta.reviewed_by, None);
        assert!(!approved.text().contains("reviewed_by"), "the file gains no key it does not need");
    }

    #[test]
    fn a_cancelled_task_is_taken_by_nobody_and_frees_what_depends_on_it() {
        let dir = tempfile::tempdir().unwrap();
        let vault = Vault::open(dir.path()).unwrap();
        let planner = Actor::agent("claude", [Role::Planner]);
        let worker = Actor::agent("codex", [Role::Backend]);

        let old = task(&vault, "old", None);
        let after = NewTask {
            title: "after".into(),
            role: Role::Backend,
            owner: None,
            files: vec!["after/**".into()],
            depends_on: vec![old.clone()],
            phase: None,
            task: "Do it.".into(),
            criteria: vec!["works".into()],
            context: String::new(),
            workspace: None,
        };
        let after = vault.create(&planner, after).unwrap().meta.id;
        assert!(matches!(vault.claim(&worker, &after), Err(Error::Blocked { .. })), "its dependency is still todo");

        assert!(matches!(vault.cancel(&planner, &old, "  "), Err(Error::InvalidInput(_))), "a reason is needed");
        assert!(matches!(vault.cancel(&worker, &old, "why"), Err(Error::Forbidden(_))), "a worker cannot cancel");
        let cancelled = vault.cancel(&planner, &old, "done by\nanother task").unwrap();
        assert_eq!(cancelled.meta.status, Status::Cancelled);
        assert!(cancelled.section("Review").unwrap().contains("claude: ləğv edildi — done by another task"));
        assert!(cancelled.text().contains("status: cancelled"));
        // It reads back from the file, and nobody takes it.
        assert_eq!(vault.get(&old).unwrap().meta.status, Status::Cancelled);
        assert!(matches!(vault.claim(&worker, &old), Err(Error::WrongStatus { .. })));
        assert!(matches!(vault.cancel(&Actor::Human, &old, "again"), Err(Error::WrongStatus { .. })));
        // What depended on it may go ahead.
        assert_eq!(vault.claim(&worker, &after).unwrap().meta.status, Status::InProgress);

        // A planner cancels only what nobody has taken; a person anything open.
        assert!(matches!(vault.cancel(&planner, &after, "stop"), Err(Error::Forbidden(_))));
        assert_eq!(vault.cancel(&Actor::Human, &after, "stop").unwrap().meta.status, Status::Cancelled);
    }

    #[test]
    fn a_members_agent_claims_as_itself() {
        let dir = tempfile::tempdir().unwrap();
        let vault = Vault::open(dir.path()).unwrap();
        let besir = Actor::agent("claude@besir", [Role::Backend]);
        let omer = Actor::agent("claude@omer", [Role::Backend]);

        // `owner: claude` is any member's claude.
        let any = task(&vault, "any", Some("claude"));
        let claimed = vault.claim(&besir, &any).unwrap();
        assert_eq!(claimed.meta.claimed_by.as_deref(), Some("claude@besir"));
        assert!(matches!(vault.finish(&omer, &any, "done", &[]), Err(Error::Forbidden(_))), "only the one that claimed it");
        assert_eq!(vault.finish(&besir, &any, "done", &[1]).unwrap().meta.status, Status::Review);
        assert!(matches!(vault.review(&besir, &any, Verdict::Approve { note: None }), Err(Error::Forbidden(_))));

        // `owner: claude@besir` is Bəşir's claude only.
        let mine = task(&vault, "mine", Some("claude@besir"));
        assert!(matches!(vault.claim(&omer, &mine), Err(Error::Forbidden(_))));
        assert!(matches!(vault.claim(&Actor::agent("claude", [Role::Backend]), &mine), Err(Error::Forbidden(_))));
        assert_eq!(vault.claim(&besir, &mine).unwrap().meta.claimed_by.as_deref(), Some("claude@besir"));
        // The name is written as it is and reads back.
        assert_eq!(vault.get(&mine).unwrap().meta.claimed_by.as_deref(), Some("claude@besir"));
    }
}
