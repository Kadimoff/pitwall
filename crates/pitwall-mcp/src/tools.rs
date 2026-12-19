//! The six task tools, and the board tools (`board.rs`). Each call acts as
//! the agent whose token came with the HTTP request; an agent sees and may
//! call only the tools its roles grant.

use std::sync::Arc;

use axum::http::request::Parts;
use pitwall_core::{Meta, NewTask, Role, Status, Task, Vault, Verdict};
use rmcp::handler::server::common::{AsRequestContext, FromContextPart};
use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::tool::ToolCallContext;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{
    CacheScope, CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Extensions, Implementation,
    ListToolsResult, PaginatedRequestParams, ResultType, ServerCapabilities, ServerConfig, Tool,
};
use rmcp::service::RequestContext;
use rmcp::{ErrorData, RoleServer, ServerHandler, tool, tool_router};
use schemars::JsonSchema;
use serde::Deserialize;

use crate::agents::Agent;
use crate::board::{Board, Session};
use crate::notes::{GENERAL, Notes};

#[derive(Debug, Deserialize, JsonSchema)]
struct WriteNoteArgs {
    /// The note's title: a topic others will look for, e.g. «API qərarları», «T-012: login». At most 120 characters.
    title: String,
    /// What to add, in Markdown. `[[Another note]]` links to that note, as in Obsidian; name tasks as `T-012`.
    text: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct ReadNoteArgs {
    /// The note's title (any case), as list_notes gives it.
    title: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct LinkNotesArgs {
    /// The note the link is written in.
    from: String,
    /// The note it links to.
    to: String,
    /// Why they belong together, in a few words. Optional.
    why: Option<String>,
}

#[derive(Debug, Default, Deserialize, JsonSchema)]
struct ReadNotesArgs {
    /// Only entries of notes whose title or text holds this (any case). Omit for the latest of all.
    query: Option<String>,
    /// How many entries, 1 to 100 (default 20).
    limit: Option<usize>,
}

const INSTRUCTIONS: &str = "Task board of this project, and the board of terminals you run on. You see only the tools \
your roles allow. Work on a task: claim_task, write only to its `files`, then finish_task. \
Lead a team (planner): when the person shares a plan, propose the tasks and the agents for them and get a yes; \
then create_task, and spawn_agent each worker with prompt «T-0XX-i götür». Decide your workers' questions and \
permission requests yourself (read_terminal, send_message); ask_human only what the person must decide. \
Your workspace keeps shared notes the team's agents and people read, its brain: read_notes (or read_note for one, \
whole) before you start work, and write_note when you finish (what you did, decided or found, and what the others \
should know); link what belongs together with [[Note title]] in the text or link_notes.";

#[derive(Clone)]
pub(crate) struct TaskTools {
    vault: Arc<Vault>,
    notes: Arc<Notes>,
    pub(crate) board: Option<Arc<dyn Board>>,
    tool_router: ToolRouter<Self>,
}

/// The agent behind the current request, put there by the auth middleware.
pub(crate) struct Caller(pub(crate) Agent);

fn caller(extensions: &Extensions) -> Option<Agent> {
    extensions.get::<Parts>()?.extensions.get::<Agent>().cloned()
}

impl<C: AsRequestContext> FromContextPart<C> for Caller {
    fn from_context_part(context: &mut C) -> Result<Self, ErrorData> {
        caller(&context.as_request_context().extensions)
            .map(Caller)
            .ok_or_else(|| ErrorData::invalid_request("no agent identity on this request", None))
    }
}

#[derive(Debug, Clone, Copy, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
enum StatusArg {
    Todo,
    InProgress,
    Review,
    Done,
    Cancelled,
}

impl From<StatusArg> for Status {
    fn from(status: StatusArg) -> Self {
        match status {
            StatusArg::Todo => Self::Todo,
            StatusArg::InProgress => Self::InProgress,
            StatusArg::Review => Self::Review,
            StatusArg::Done => Self::Done,
            StatusArg::Cancelled => Self::Cancelled,
        }
    }
}

#[derive(Debug, Clone, Copy, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum RoleArg {
    Planner,
    Reviewer,
    Frontend,
    Backend,
}

impl From<RoleArg> for Role {
    fn from(role: RoleArg) -> Self {
        match role {
            RoleArg::Planner => Self::Planner,
            RoleArg::Reviewer => Self::Reviewer,
            RoleArg::Frontend => Self::Frontend,
            RoleArg::Backend => Self::Backend,
        }
    }
}

#[derive(Debug, Clone, Copy, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum VerdictArg {
    Approve,
    Reject,
}

#[derive(Debug, Default, Deserialize, JsonSchema)]
struct ListTasksArgs {
    /// Only tasks in this status.
    status: Option<StatusArg>,
    /// Only tasks for this role.
    role: Option<RoleArg>,
    /// Only tasks reserved for this agent.
    owner: Option<String>,
    /// Only tasks of this board workspace (and those of none). Omit: your
    /// workspace, when you run on the board; `all`: every workspace.
    workspace: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct TaskIdArgs {
    /// Task ID, e.g. T-001.
    id: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct CreateTaskArgs {
    /// Short, one line.
    title: String,
    /// Role whose agents may claim it.
    role: RoleArg,
    /// Only this agent may claim it.
    owner: Option<String>,
    /// Paths or globs the worker may write, as narrow as possible (e.g. `web/src/**`).
    files: Vec<String>,
    /// Task IDs that must be done first.
    #[serde(default)]
    depends_on: Vec<String>,
    /// Plan phase.
    phase: Option<u32>,
    /// What to do.
    task: String,
    /// Acceptance criteria, one checkable item each.
    criteria: Vec<String>,
    /// What the worker needs to know, and which files to read. At most 3000 characters.
    context: String,
    /// Board workspace (tab id) it belongs to; agents of other workspaces do
    /// not take it as their next task. Omit: yours, when you run on the board.
    workspace: Option<String>,
}

#[derive(Debug, Default, Deserialize, JsonSchema)]
struct ClaimTaskArgs {
    /// Task to take. Omit to take your next task.
    id: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct FinishTaskArgs {
    /// Task ID, e.g. T-001.
    id: String,
    /// Markdown: what changed, how to check it, what is left.
    result: String,
    /// Numbers of the Meyar items you met, from 1 (e.g. [1, 3]); they get ticked.
    #[serde(default)]
    met: Vec<usize>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct ReviewTaskArgs {
    /// Task ID, e.g. T-001.
    id: String,
    /// approve: done. reject: back to todo.
    verdict: VerdictArg,
    /// Required to reject: what is missing. Optional when approving.
    note: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
struct CancelTaskArgs {
    /// Task ID, e.g. T-001.
    id: String,
    /// Why it is dropped, e.g. «T-161 did this work». Required.
    reason: String,
}

type ToolResult = Result<String, String>;

/// Runs a vault operation off the async runtime: it reads and writes files
/// and may wait for the vault's lock.
async fn blocking<T: Send + 'static>(op: impl FnOnce() -> pitwall_core::Result<T> + Send + 'static) -> Result<T, String> {
    match tokio::task::spawn_blocking(op).await {
        Ok(result) => result.map_err(|err| err.to_string()),
        Err(err) => Err(format!("internal error: {err}")),
    }
}

#[tool_router]
impl TaskTools {
    pub(crate) fn new(vault: Arc<Vault>, board: Option<Arc<dyn Board>>) -> Self {
        // Without a board (`pitwall mcp` over stdio) its tools are not offered at all.
        let tool_router = match board {
            Some(_) => Self::tool_router() + Self::board_router(),
            None => Self::tool_router(),
        };
        Self {
            notes: Arc::new(Notes::beside(vault.dir())),
            vault,
            board,
            tool_router,
        }
    }

    /// The workspace whose notes the caller reads and writes: its card's tab;
    /// without a board (stdio), the general one.
    async fn notes_workspace(&self, agent: &Agent, session: Option<String>) -> Result<String, String> {
        let Some(board) = self.board.as_ref() else { return Ok(GENERAL.into()) };
        let id = board.workspace(crate::BoardCaller { agent: agent.name.clone(), session }).await?;
        let id = id.trim();
        if crate::board::is_workspace_id(id) { Ok(id.to_string()) } else { Err(format!("the board named no workspace ({id:?})")) }
    }

    #[tool(
        description = "Add to your workspace's shared notes, its brain (an Obsidian vault the team's agents and people read): what you did, decided or found, and what the others should know. The note with this title gets a new entry under your name and the time, or is made; nothing is ever overwritten. Write one when you finish a task. Link other notes with [[Their title]] and name tasks as T-012: the board draws the brain from these.",
        annotations(read_only_hint = false, destructive_hint = false)
    )]
    async fn write_note(&self, Caller(agent): Caller, Session(session): Session, Parameters(args): Parameters<WriteNoteArgs>) -> ToolResult {
        let workspace = self.notes_workspace(&agent, session).await?;
        let notes = Arc::clone(&self.notes);
        let author = agent.name.clone();
        let place = workspace.clone();
        let file = tokio::task::spawn_blocking(move || notes.write(&place, &author, &args.title, &args.text))
            .await
            .map_err(|err| format!("internal error: {err}"))??;
        tracing::info!(agent = %agent.name, %workspace, %file, "note written");
        Ok(format!("Added to «{}» in workspace {workspace}.", file.trim_end_matches(".md")))
    }

    #[tool(
        description = "Read your workspace's shared notes, newest entries first: all of them, or those whose note title or text holds `query`. Read them before you start work, to know what the others did and decided.",
        annotations(read_only_hint = true)
    )]
    async fn read_notes(&self, Caller(agent): Caller, Session(session): Session, Parameters(args): Parameters<ReadNotesArgs>) -> ToolResult {
        let workspace = self.notes_workspace(&agent, session).await?;
        let notes = Arc::clone(&self.notes);
        let limit = args.limit.unwrap_or(20).clamp(1, 100);
        let place = workspace.clone();
        let query = args.query.clone().filter(|q| !q.trim().is_empty());
        let entries = tokio::task::spawn_blocking(move || notes.entries(&place, args.query.as_deref(), limit))
            .await
            .map_err(|err| format!("internal error: {err}"))??;
        if entries.is_empty() {
            return Ok(match query {
                Some(query) => format!("No note in workspace {workspace} holds «{}».", query.trim()),
                None => format!("No notes in workspace {workspace} yet."),
            });
        }
        Ok(entries
            .iter()
            .map(|e| format!("## {} — {} · {}
{}", e.note, e.at, e.author, e.text))
            .collect::<Vec<_>>()
            .join("\n\n"))
    }

    #[tool(
        description = "Read one note of your workspace's brain, whole: every entry, the notes it links to, the notes that link to it, and the tasks it names. Follow the links to learn what the others know about a topic.",
        annotations(read_only_hint = true)
    )]
    async fn read_note(&self, Caller(agent): Caller, Session(session): Session, Parameters(args): Parameters<ReadNoteArgs>) -> ToolResult {
        let workspace = self.notes_workspace(&agent, session).await?;
        let notes = Arc::clone(&self.notes);
        let place = workspace.clone();
        let note = tokio::task::spawn_blocking(move || notes.read(&place, &args.title)).await.map_err(|err| format!("internal error: {err}"))??;
        let list = |items: &[String]| if items.is_empty() { "-".to_string() } else { items.iter().map(|t| format!("[[{t}]]")).collect::<Vec<_>>().join(", ") };
        let mut out = format!(
            "# {}\nLinks to: {}\nLinked from: {}\nTasks: {}\n",
            note.title,
            list(&note.links_out),
            list(&note.links_in),
            if note.tasks.is_empty() { "-".to_string() } else { note.tasks.join(", ") }
        );
        for entry in &note.entries {
            out.push_str(&format!("\n## {} · {}\n{}\n", entry.at, entry.author, entry.text));
        }
        Ok(out)
    }

    #[tool(
        description = "Link two notes of your workspace's brain that belong together: an entry «→ [[to]] — why» is added to the note `from`, under your name. Both notes must be written already.",
        annotations(read_only_hint = false, destructive_hint = false)
    )]
    async fn link_notes(&self, Caller(agent): Caller, Session(session): Session, Parameters(args): Parameters<LinkNotesArgs>) -> ToolResult {
        let workspace = self.notes_workspace(&agent, session).await?;
        let notes = Arc::clone(&self.notes);
        let author = agent.name.clone();
        let place = workspace.clone();
        let (from, to) = tokio::task::spawn_blocking(move || notes.link(&place, &author, &args.from, &args.to, args.why.as_deref()))
            .await
            .map_err(|err| format!("internal error: {err}"))??;
        tracing::info!(agent = %agent.name, %workspace, %from, %to, "notes linked");
        Ok(format!("«{from}» now links to «{to}» in workspace {workspace}."))
    }

    #[tool(
        description = "List your workspace's shared notes, the latest changed first: title and how many entries.",
        annotations(read_only_hint = true)
    )]
    async fn list_notes(&self, Caller(agent): Caller, Session(session): Session) -> ToolResult {
        let workspace = self.notes_workspace(&agent, session).await?;
        let notes = Arc::clone(&self.notes);
        let place = workspace.clone();
        let listed = tokio::task::spawn_blocking(move || notes.list(&place)).await.map_err(|err| format!("internal error: {err}"))??;
        if listed.is_empty() {
            return Ok(format!("No notes in workspace {workspace} yet."));
        }
        Ok(listed.iter().map(|n| format!("{} ({} {})", n.title, n.entries, if n.entries == 1 { "entry" } else { "entries" })).collect::<Vec<_>>().join("\n"))
    }

    #[tool(
        description = "List tasks, one line each: `ID status role who — title` (who: the agent working on it, else the owner, else -). Filters are optional.",
        annotations(read_only_hint = true)
    )]
    async fn list_tasks(&self, Caller(agent): Caller, Session(session): Session, Parameters(args): Parameters<ListTasksArgs>) -> ToolResult {
        let workspace = match args.workspace.as_deref() {
            Some("all") => None,
            Some(id) => Some(id.to_string()),
            None => self.workspace_of(&agent, session).await,
        };
        let vault = Arc::clone(&self.vault);
        let listing = blocking(move || Ok(vault.list())).await?;
        let keep = |meta: &Meta| {
            args.status.is_none_or(|s| meta.status == Status::from(s))
                && args.role.is_none_or(|r| meta.role == Role::from(r))
                && args.owner.as_deref().is_none_or(|o| meta.owner.as_deref() == Some(o))
        };
        let (here, elsewhere): (Vec<&Meta>, Vec<&Meta>) = listing
            .tasks
            .iter()
            .filter(|m| keep(m))
            .partition(|m| in_workspace(m, workspace.as_deref()));
        let mut lines: Vec<String> = here.into_iter().map(Meta::line).collect();
        if lines.is_empty() {
            lines.push("No tasks match.".into());
        }
        if !elsewhere.is_empty() {
            lines.push(format!(
                "({} of other workspaces not shown; workspace: \"all\" lists them.)",
                elsewhere.len()
            ));
        }
        for problem in &listing.problems {
            lines.push(format!("unreadable: {problem}"));
        }
        Ok(lines.join("\n"))
    }

    #[tool(
        description = "Full text of a task: frontmatter, then the sections Tapşırıq (what to do), Meyar (criteria), Kontekst, Nəticə (result), Review.",
        annotations(read_only_hint = true)
    )]
    async fn get_task(&self, Parameters(args): Parameters<TaskIdArgs>) -> ToolResult {
        let vault = Arc::clone(&self.vault);
        let task = blocking(move || vault.get(&args.id)).await?;
        Ok(task.text())
    }

    #[tool(
        description = "Create a task in todo. Keep it to one session of work, `files` narrow and every criterion checkable.",
        annotations(read_only_hint = false, destructive_hint = false)
    )]
    async fn create_task(&self, Caller(agent): Caller, Session(session): Session, Parameters(args): Parameters<CreateTaskArgs>) -> ToolResult {
        let workspace = match args.workspace {
            Some(id) => Some(id),
            None => self.workspace_of(&agent, session).await,
        };
        let new = NewTask {
            title: args.title,
            role: args.role.into(),
            owner: args.owner,
            files: args.files,
            depends_on: args.depends_on,
            phase: args.phase,
            task: args.task,
            criteria: args.criteria,
            context: args.context,
            workspace,
        };
        let vault = Arc::clone(&self.vault);
        let actor = agent.actor();
        let task = blocking(move || vault.create(&actor, new)).await?;
        tracing::info!(agent = %agent.name, id = %task.meta.id, "task created");
        Ok(format!("Created {}", task.meta.line()))
    }

    #[tool(
        description = "Take a todo task: it becomes in_progress and yours. Without id, takes your next task (the lowest ID you may take, in your board workspace). Returns the full task.",
        annotations(read_only_hint = false, destructive_hint = false)
    )]
    async fn claim_task(&self, Caller(agent): Caller, Session(session): Session, Parameters(args): Parameters<ClaimTaskArgs>) -> ToolResult {
        let vault = Arc::clone(&self.vault);
        let who = agent.clone();
        let task = match args.id {
            Some(id) => blocking(move || vault.claim(&who.actor(), &id)).await?,
            None => {
                let workspace = self.workspace_of(&agent, session).await;
                tokio::task::spawn_blocking(move || claim_next(&vault, &who, workspace.as_deref()))
                .await
                    .map_err(|err| format!("internal error: {err}"))??
            }
        };
        tracing::info!(agent = %agent.name, id = %task.meta.id, "task claimed");
        Ok(format!(
            "You hold {}. Write only to its `files`; call finish_task when done.\n\n{}",
            task.meta.id,
            task.text()
        ))
    }

    #[tool(
        description = "Hand in a task you hold: writes the result to its Nəticə section, ticks the Meyar items you met, and moves it to review.",
        annotations(read_only_hint = false, destructive_hint = false)
    )]
    async fn finish_task(&self, Caller(agent): Caller, Session(session): Session, Parameters(args): Parameters<FinishTaskArgs>) -> ToolResult {
        // What the caller's card changed goes under its result, read by the server (T-178).
        let mut result = args.result.trim().to_string();
        if !result.is_empty()
            && self.holds(&agent, &args.id).await
            && let Some(note) = self.own_changes(&agent, session).await
        {
            result = format!("{result}\n\n{note}");
        }
        let vault = Arc::clone(&self.vault);
        let actor = agent.actor();
        let task = blocking(move || vault.finish(&actor, &args.id, &result, &args.met)).await?;
        tracing::info!(agent = %agent.name, id = %task.meta.id, "task finished");
        Ok(task.meta.line())
    }

    #[tool(
        description = "Review a task in review: approve (done; on the team server it is marked checked and a person approves it) or reject (back to todo, with a note on what is missing). Not your own work.",
        annotations(read_only_hint = false, destructive_hint = false)
    )]
    async fn review_task(&self, Caller(agent): Caller, Parameters(args): Parameters<ReviewTaskArgs>) -> ToolResult {
        let verdict = match args.verdict {
            VerdictArg::Approve => Verdict::Approve { note: args.note },
            VerdictArg::Reject => Verdict::Reject {
                reason: args.note.unwrap_or_default(),
            },
        };
        let vault = Arc::clone(&self.vault);
        let actor = agent.actor();
        let task = blocking(move || vault.review(&actor, &args.id, verdict)).await?;
        tracing::info!(agent = %agent.name, id = %task.meta.id, status = %task.meta.status, "task reviewed");
        if task.meta.status == Status::Review {
            // Approved, where the last word is a person's (D-021).
            return Ok(format!("{}\nMarked checked by you; the last word is a person's: root or an admin approves it on the board.", task.meta.line()));
        }
        Ok(task.meta.line())
    }

    #[tool(
        description = "Cancel a task nobody has taken yet (todo), with the reason: it is no longer needed, or another task did its work. Nobody can take it after that, and tasks that depend on it may go ahead. A task already taken or in review only the person cancels.",
        annotations(read_only_hint = false, destructive_hint = true)
    )]
    async fn cancel_task(&self, Caller(agent): Caller, Parameters(args): Parameters<CancelTaskArgs>) -> ToolResult {
        let vault = Arc::clone(&self.vault);
        let actor = agent.actor();
        let task = blocking(move || vault.cancel(&actor, &args.id, &args.reason)).await?;
        tracing::info!(agent = %agent.name, id = %task.meta.id, "task cancelled");
        Ok(task.meta.line())
    }
}

impl TaskTools {
    /// Whether `agent` holds task `id` now, so it may finish it.
    async fn holds(&self, agent: &Agent, id: &str) -> bool {
        let vault = Arc::clone(&self.vault);
        let id = id.to_string();
        let Ok(Ok(task)) = tokio::task::spawn_blocking(move || vault.get(&id)).await else {
            return false;
        };
        task.meta.status == Status::InProgress && task.meta.claimed_by.as_deref() == Some(agent.name.as_str())
    }

    /// A note of what the caller's card changed (branch, files, commits), or
    /// `None` where the board cannot tell: local mode, no card, an old runner.
    async fn own_changes(&self, agent: &Agent, session: Option<String>) -> Option<String> {
        let board = self.board.as_ref()?;
        let caller = crate::BoardCaller { agent: agent.name.clone(), session: Some(session?) };
        match tokio::time::timeout(OWN_CHANGES_WAIT, board.call(caller, "own_changes", serde_json::json!({}))).await {
            Ok(Ok(note)) if !note.trim().is_empty() => Some(note.trim().to_string()),
            Ok(Ok(_)) => None,
            Ok(Err(why)) => {
                tracing::debug!(agent = %agent.name, %why, "no changes for the result");
                None
            }
            Err(_) => {
                tracing::info!(agent = %agent.name, "the card's changes did not come in time; the result goes without them");
                None
            }
        }
    }
}

/// How long `finish_task` waits for the card's changes before handing in without them.
const OWN_CHANGES_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

/// The protocol's «take your next task»: the lowest todo ID reserved for the
/// agent, or open to one of its roles, that it can claim right now.
/// Whether a task is for `workspace`: it has none, or that one. No
/// workspace to go by: every task is.
fn in_workspace(meta: &Meta, workspace: Option<&str>) -> bool {
    match (workspace, meta.workspace.as_deref()) {
        (Some(here), Some(theirs)) => here == theirs,
        _ => true,
    }
}

fn claim_next(vault: &Vault, agent: &Agent, workspace: Option<&str>) -> Result<Task, String> {
    let actor = agent.actor();
    let listing = vault.list();
    let mut skipped = Vec::new();
    let candidates = listing.tasks.iter().filter(|meta| {
        meta.status == Status::Todo
            && in_workspace(meta, workspace)
            && match &meta.owner {
                Some(owner) => pitwall_core::owner_matches(owner, &agent.name),
                None => agent.roles.contains(&meta.role),
            }
    });
    for meta in candidates {
        match vault.claim(&actor, &meta.id) {
            Ok(task) => return Ok(task),
            // Blocked, files in use, or taken a moment ago: try the next one.
            Err(
                err @ (pitwall_core::Error::Blocked { .. }
                | pitwall_core::Error::FilesConflict { .. }
                | pitwall_core::Error::WrongStatus { .. }),
            ) => skipped.push(format!("- {err}")),
            Err(err) => return Err(err.to_string()),
        }
    }
    if skipped.is_empty() {
        Err(format!("No todo task for {} ({}).", agent.name, agent.roles_label()))
    } else {
        Err(format!("No task {} can take now:\n{}", agent.name, skipped.join("\n")))
    }
}

impl ServerHandler for TaskTools {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("pitwall", env!("CARGO_PKG_VERSION")))
            .with_instructions(INSTRUCTIONS)
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let agent = caller(&context.extensions);
        let tools = self
            .tool_router
            .list_all()
            .into_iter()
            .filter(|tool| agent.as_ref().is_some_and(|a| a.may_use(&tool.name)))
            .collect();
        Ok(ListToolsResult {
            result_type: Some(ResultType::COMPLETE),
            tools,
            // The list depends on the token, so it must not be shared.
            cache_scope: Some(CacheScope::Private),
            ..Default::default()
        })
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        if self.tool_router.has_route(&request.name) {
            let Some(agent) = caller(&context.extensions) else {
                return Err(ErrorData::invalid_request("no agent identity on this request", None));
            };
            if !agent.may_use(&request.name) {
                tracing::warn!(agent = %agent.name, tool = %request.name, "tool refused");
                let message = format!(
                    "not allowed: {} ({}) may not use {}",
                    agent.name,
                    agent.roles_label(),
                    request.name
                );
                return Ok(CallToolResult::error(vec![ContentBlock::text(message)]).into());
            }
        }
        self.tool_router
            .call(ToolCallContext::new(self, request, context))
            .await
    }

    fn get_tool(&self, name: &str) -> Option<Tool> {
        self.tool_router.get(name).cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct NoBoard;

    impl Board for NoBoard {
        fn call(&self, _caller: crate::BoardCaller, _tool: &'static str, _args: serde_json::Value) -> crate::BoardFuture<'_> {
            Box::pin(async { Err("none".to_string()) })
        }
    }

    #[test]
    fn board_tools_come_only_with_a_board() {
        let dir = tempfile::tempdir().unwrap();
        let vault = Arc::new(Vault::open(dir.path()).unwrap());
        let without = TaskTools::new(vault.clone(), None);
        assert!(without.tool_router.has_route("claim_task"));
        assert!(!without.tool_router.has_route("spawn_agent"));
        let with = TaskTools::new(vault, Some(Arc::new(NoBoard)));
        assert!(with.tool_router.has_route("spawn_agent"));
        assert!(with.tool_router.has_route("claim_task"));
    }
}
