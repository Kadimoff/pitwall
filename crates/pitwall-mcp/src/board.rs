//! Board tools: an agent asks the board to start, stop or message agents,
//! show a web page, read a terminal, or ask the person. The board is the
//! page open in the browser; `pitwall-server` carries the call to it
//! ([`Board`]). Without a board these tools answer that they are off.

use std::future::Future;
use std::pin::Pin;

use rmcp::handler::server::common::{AsRequestContext, FromContextPart};
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::Extensions;
use rmcp::{ErrorData, tool, tool_router};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::tools::{Caller, TaskTools};

/// Header an agent's MCP client may send with the terminal session it runs
/// in (`PITWALL_SESSION`, set in every terminal Pitwall starts).
pub const SESSION_HEADER: &str = "x-pitwall-session";
/// The same header under the old name, as agent configs from before the
/// rename send it (D-012).
pub const OLD_SESSION_HEADER: &str = "x-orch-session";

/// Who makes a board call.
#[derive(Debug, Clone)]
pub struct BoardCaller {
    /// The agent's name, from its token.
    pub agent: String,
    /// Its terminal session, if its client sent [`SESSION_HEADER`].
    pub session: Option<String>,
}

pub type BoardFuture<'a> = Pin<Box<dyn Future<Output = Result<String, String>> + Send + 'a>>;

/// Carries out board tools; `pitwall-server` implements it.
pub trait Board: Send + Sync + 'static {
    /// `tool` is the tool's name and `args` its arguments; the answer is the
    /// tool's text, or why it could not be done.
    fn call(&self, caller: BoardCaller, tool: &'static str, args: serde_json::Value) -> BoardFuture<'_>;

    /// The workspace (board tab id) of the caller's card, or why it is not
    /// known. By default the board's page answers; a server that keeps the
    /// board can answer without it.
    fn workspace(&self, caller: BoardCaller) -> BoardFuture<'_> {
        self.call(caller, "workspace", serde_json::json!({}))
    }
}

/// The caller's session from [`SESSION_HEADER`], checked by the auth middleware.
#[derive(Debug, Clone)]
pub(crate) struct CallerSession(pub String);

/// A session id as Pitwall makes them: hex, a dash, digits.
pub(crate) fn session_id(value: &str) -> Option<String> {
    let ok = !value.is_empty() && value.len() <= 64 && value.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-');
    ok.then(|| value.to_owned())
}

fn caller_session(extensions: &Extensions) -> Option<String> {
    let parts = extensions.get::<axum::http::request::Parts>()?;
    parts.extensions.get::<CallerSession>().map(|s| s.0.clone())
}

pub(crate) struct Session(pub(crate) Option<String>);

impl<C: AsRequestContext> FromContextPart<C> for Session {
    fn from_context_part(context: &mut C) -> Result<Self, ErrorData> {
        Ok(Session(caller_session(&context.as_request_context().extensions)))
    }
}

/// Whether `id` looks like a board tab id.
pub(crate) fn is_workspace_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

impl TaskTools {
    /// The workspace (board tab id) the caller's card is on, when the board's
    /// page can tell; none without a board, a page or a card.
    pub(crate) async fn workspace_of(&self, agent: &crate::Agent, session: Option<String>) -> Option<String> {
        let board = self.board.as_ref()?;
        let caller = BoardCaller {
            agent: agent.name.clone(),
            session,
        };
        let answer = board.workspace(caller).await.ok()?;
        let id = answer.trim();
        is_workspace_id(id).then(|| id.to_string())
    }
}

#[derive(Debug, Default, Serialize, Deserialize, JsonSchema)]
pub(crate) struct BoardStatusArgs {}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub(crate) struct SpawnAgentArgs {
    /// Agent to start, from board_status's list: claude, agy, codex, opencode, gemini, … or shell.
    agent: String,
    /// The card's name: the role it plays, e.g. «Backend», «Rəyçi». At most 40 characters.
    name: String,
    /// Typed into the agent once it is ready, then Enter, e.g. «T-012-ni götür».
    prompt: Option<String>,
    /// true: without permission prompts (its yolo flag), false: with them. Omit to follow the
    /// board's YOLO switch. Without prompts only while the person has YOLO on at the board,
    /// or when you run without prompts yourself (the main agent does).
    yolo: Option<bool>,
    /// A repo card wired to you, by its name as board_status lists it (e.g. «nervis-api»):
    /// the agent starts in your folder of that repo. Omit it when one repo is wired to you
    /// (it starts there) or none is (the workspace's project folder); with several wired,
    /// name one.
    repo: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub(crate) struct NameArgs {
    /// The card's name, as board_status shows it.
    name: String,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub(crate) struct SendMessageArgs {
    /// The card's name of an agent wired to you.
    to: String,
    /// The message; it arrives as `[your card's name]: text`, then Enter.
    text: String,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub(crate) struct OpenWebArgs {
    /// http(s) address, e.g. http://localhost:5173.
    url: String,
    /// The tile's name. Optional.
    name: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub(crate) struct AskHumanArgs {
    /// One question, short and self-contained.
    question: String,
    /// Answers to offer as buttons (the person may also write their own).
    #[serde(default)]
    options: Vec<String>,
}

/// Suggestions one `reply` may carry, and the characters of each.
const MAX_SUGGESTIONS: usize = 4;
const MAX_SUGGESTION: usize = 200;
/// Characters of a `reply`.
const MAX_REPLY: usize = 4000;

/// Characters of a `say`.
const MAX_SAY: usize = 120;

/// `text` on one line: whitespace squeezed, line breaks and control characters gone.
fn one_line(text: &str) -> String {
    text.split(|c: char| c.is_whitespace() || c.is_control()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub(crate) struct SayArgs {
    /// What you are doing now, in the person's language: one short line of plain text, at most
    /// 120 characters, e.g. «App.tsx oxuyuram» or «testlər keçdi».
    text: String,
}

impl SayArgs {
    /// On one line; or what the agent has to change.
    fn checked(self) -> Result<Self, String> {
        let text = one_line(&self.text);
        if text.is_empty() {
            return Err("there is nothing to say: the text is empty".into());
        }
        let length = text.chars().count();
        if length > MAX_SAY {
            return Err(format!("say it shorter: {length} characters, at most {MAX_SAY}"));
        }
        Ok(Self { text })
    }
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub(crate) struct ReplyArgs {
    /// What you say to the person: short plain text (not Markdown), at most 4000 characters.
    text: String,
    /// Next steps to offer as buttons, at most 4, each a short instruction as the person
    /// would write it to you (at most 200 characters), e.g. «Testləri işə sal».
    #[serde(default)]
    suggestions: Vec<String>,
}

impl ReplyArgs {
    /// Trimmed, each suggestion on one line; or what the agent has to change.
    fn checked(self) -> Result<Self, String> {
        let text = self.text.trim().to_string();
        if text.is_empty() {
            return Err("the reply is empty".into());
        }
        if text.chars().count() > MAX_REPLY {
            return Err(format!("the reply is longer than {MAX_REPLY} characters: say it shorter"));
        }
        // A suggestion is typed into a terminal when picked: no line breaks or control characters.
        let suggestions: Vec<String> = self.suggestions.iter().map(|s| one_line(s)).filter(|s| !s.is_empty()).collect();
        if suggestions.len() > MAX_SUGGESTIONS {
            return Err(format!("{} suggestions: give at most {MAX_SUGGESTIONS}", suggestions.len()));
        }
        if suggestions.iter().any(|s| s.chars().count() > MAX_SUGGESTION) {
            return Err(format!("a suggestion is longer than {MAX_SUGGESTION} characters: make it a short instruction"));
        }
        Ok(Self { text, suggestions })
    }
}

#[derive(Debug, Serialize, Deserialize, JsonSchema)]
pub(crate) struct ReadTerminalArgs {
    /// The card's name, as board_status shows it.
    name: String,
    /// How many lines from the bottom, at most 200 (default 60).
    lines: Option<usize>,
}

type ToolResult = Result<String, String>;

#[tool_router(router = board_router, vis = "pub(crate)")]
impl TaskTools {
    async fn board(&self, agent: crate::Agent, session: Option<String>, tool: &'static str, args: impl Serialize) -> ToolResult {
        let Some(board) = self.board.as_ref() else {
            return Err("the board tools are off on this server".into());
        };
        let args = serde_json::to_value(args).map_err(|err| format!("internal error: {err}"))?;
        tracing::info!(agent = %agent.name, tool, "board call");
        board.call(BoardCaller { agent: agent.name, session }, tool, args).await
    }

    #[tool(
        description = "The board you are on: your card, the cards in your workspace (name, agent, state: working / waiting for input / ready / ended), who is wired to whom, and the agents that can be started. Call it before the other board tools.",
        annotations(read_only_hint = true)
    )]
    async fn board_status(&self, Caller(agent): Caller, Session(session): Session, Parameters(args): Parameters<BoardStatusArgs>) -> ToolResult {
        self.board(agent, session, "board_status", args).await
    }

    #[tool(
        description = "Start an agent in a new terminal card beside yours, wired to you, named for its role. To staff a plan: create the tasks first (create_task), show the person the team and its tasks and get a yes, then start each agent with prompt «T-0XX-i götür». Workers report to you over the wire; you decide their questions and permission requests and ask the person (ask_human) only what needs them.",
        annotations(read_only_hint = false, destructive_hint = false)
    )]
    async fn spawn_agent(&self, Caller(agent): Caller, Session(session): Session, Parameters(args): Parameters<SpawnAgentArgs>) -> ToolResult {
        self.board(agent, session, "spawn_agent", args).await
    }

    #[tool(
        description = "End an agent's process and take its card off the board. Only agents in your workspace, never your own card.",
        annotations(read_only_hint = false, destructive_hint = true)
    )]
    async fn stop_agent(&self, Caller(agent): Caller, Session(session): Session, Parameters(args): Parameters<NameArgs>) -> ToolResult {
        self.board(agent, session, "stop_agent", args).await
    }

    #[tool(
        description = "Type a message into the terminal of an agent wired to you on the board, then Enter. Only along wires, so the work flows through one line: workers report to their lead, the lead directs.",
        annotations(read_only_hint = false, destructive_hint = false)
    )]
    async fn send_message(&self, Caller(agent): Caller, Session(session): Session, Parameters(args): Parameters<SendMessageArgs>) -> ToolResult {
        self.board(agent, session, "send_message", args).await
    }

    #[tool(
        description = "Show a web page in a tile beside your card, e.g. your dev server at http://localhost:5173, so the person sees it live on the board.",
        annotations(read_only_hint = false, destructive_hint = false)
    )]
    async fn open_web(&self, Caller(agent): Caller, Session(session): Session, Parameters(args): Parameters<OpenWebArgs>) -> ToolResult {
        self.board(agent, session, "open_web", args).await
    }

    #[tool(
        description = "Ask the person a question at the board: it shows under the bell, and their answer is typed into your terminal as `[insan]: …`. Only for what the person must decide (direction, scope, money, anything irreversible); decide routine questions yourself.",
        annotations(read_only_hint = false, destructive_hint = false)
    )]
    async fn ask_human(&self, Caller(agent): Caller, Session(session): Session, Parameters(args): Parameters<AskHumanArgs>) -> ToolResult {
        self.board(agent, session, "ask_human", args).await
    }

    #[tool(
        description = "Say something to the person in the board's Thread, their chat with you: the answer to what they asked, a short result, and the next steps you suggest as buttons (a picked one is typed into your terminal as their command). They may not be looking at your terminal, so end each piece of work for them with one reply. It does not wait for an answer; when you need a decision, use ask_human.",
        annotations(read_only_hint = false, destructive_hint = false)
    )]
    async fn reply(&self, Caller(agent): Caller, Session(session): Session, Parameters(args): Parameters<ReplyArgs>) -> ToolResult {
        self.board(agent, session, "reply", args.checked()?).await
    }

    #[tool(
        description = "Say in one short line what you are doing now: it shows as a speech bubble over your card, so the person and the team can follow you without reading your terminal. Call it once at each step of your work (when you start something, find something, finish something), at most 120 characters: short, what you are doing, 1 line, e.g. «App.tsx oxuyuram», «testlər keçdi». It is live news: it waits for no answer and is not kept when nobody is watching. Answers, results and suggestions do not go here: the main agent writes them to the person with reply, a worker sends them to its lead with send_message.",
        annotations(read_only_hint = false, destructive_hint = false)
    )]
    async fn say(&self, Caller(agent): Caller, Session(session): Session, Parameters(args): Parameters<SayArgs>) -> ToolResult {
        self.board(agent, session, "say", args.checked()?).await
    }

    #[tool(
        description = "The screen of an agent's terminal in your workspace, as text: what it is doing, what it is asking.",
        annotations(read_only_hint = true)
    )]
    async fn read_terminal(&self, Caller(agent): Caller, Session(session): Session, Parameters(args): Parameters<ReadTerminalArgs>) -> ToolResult {
        self.board(agent, session, "read_terminal", args).await
    }

    #[tool(
        description = "What a card in your workspace changed in its git worktree: its branch, how far it is ahead of and behind the branch it came from, the files changed and not committed (lines added and removed) and its own commits. Use it to see what a worker did, to check a task in review, or before editing files a neighbour may be changing.",
        annotations(read_only_hint = true)
    )]
    async fn card_changes(&self, Caller(agent): Caller, Session(session): Session, Parameters(args): Parameters<NameArgs>) -> ToolResult {
        self.board(agent, session, "card_changes", args).await
    }
}

#[cfg(test)]
mod tests {
    use super::{ReplyArgs, SayArgs, SpawnAgentArgs, session_id};

    #[test]
    fn takes_only_orch_session_ids() {
        assert_eq!(session_id("1a277c15e7d-1").as_deref(), Some("1a277c15e7d-1"));
        assert_eq!(session_id(""), None);
        assert_eq!(session_id("../etc"), None);
        assert_eq!(session_id(&"a".repeat(65)), None);
    }

    #[test]
    fn a_reply_has_text_and_at_most_four_one_line_suggestions() {
        let reply = |text: &str, suggestions: &[&str]| ReplyArgs { text: text.into(), suggestions: suggestions.iter().map(|s| s.to_string()).collect() }.checked();
        let good = reply("  Hazırdır.\nTestlər keçir. ", &[" Testləri\n işə sal\u{1b} ", "", "Commit et"]).unwrap();
        assert_eq!(good.text, "Hazırdır.\nTestlər keçir.");
        assert_eq!(good.suggestions, ["Testləri işə sal", "Commit et"]);
        assert_eq!(reply("ok", &["a", "b", "c", "d"]).unwrap().suggestions.len(), 4);
        assert!(reply("ok", &["a", "b", "c", "d", "e"]).unwrap_err().contains("at most 4"));
        assert!(reply(" \n ", &["a"]).unwrap_err().contains("empty"));
        assert!(reply(&"a".repeat(4001), &[]).unwrap_err().contains("4000"));
        assert!(reply("ok", &[&"a".repeat(201)]).unwrap_err().contains("200"));
        // `suggestions` may be left out.
        let bare: ReplyArgs = serde_json::from_value(serde_json::json!({ "text": "Salam" })).unwrap();
        assert!(bare.checked().unwrap().suggestions.is_empty());
    }

    #[test]
    fn a_say_is_one_short_line() {
        let say = |text: &str| SayArgs { text: text.into() }.checked().map(|args| args.text);
        assert_eq!(say("  App.tsx\r\n\t oxuyuram\u{1b} \u{7}").as_deref(), Ok("App.tsx oxuyuram"));
        assert!(say("").unwrap_err().contains("empty"));
        assert!(say(" \n\u{1b} ").unwrap_err().contains("empty"));
        // Characters count, not bytes, and only after the cleaning.
        assert_eq!(say(&format!("  {}\n", "ə".repeat(120))), Ok("ə".repeat(120)));
        let long = say(&"ə".repeat(121)).unwrap_err();
        assert!(long.contains("say it shorter") && long.contains("120"), "{long}");
    }

    #[test]
    fn spawn_agent_takes_a_wired_repo_and_passes_it_to_the_page() {
        let schema = serde_json::to_value(schemars::schema_for!(SpawnAgentArgs)).unwrap();
        let repo = &schema["properties"]["repo"];
        assert!(repo["description"].as_str().unwrap().contains("repo card wired to you"), "{schema}");
        assert!(!schema["required"].as_array().unwrap().iter().any(|r| r == "repo"), "{schema}");
        let args: SpawnAgentArgs = serde_json::from_value(serde_json::json!({ "agent": "codex", "name": "API", "repo": "nervis-api" })).unwrap();
        assert_eq!(serde_json::to_value(&args).unwrap()["repo"], "nervis-api");
    }
}
