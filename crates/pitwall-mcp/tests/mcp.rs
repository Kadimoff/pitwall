//! Every tool over HTTP with a real MCP client, against a temporary task
//! folder.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;

use pitwall_core::Vault;
use pitwall_mcp::{Agents, BoardCaller, BoardFuture, McpConfig};
use rmcp::model::{CallToolRequestParams, CallToolResult};
use rmcp::service::RunningService;
use rmcp::transport::StreamableHttpClientTransport;
use rmcp::transport::streamable_http_client::StreamableHttpClientTransportConfig;
use rmcp::{RoleClient, ServiceExt};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio_util::sync::CancellationToken;

const CLAUDE: &str = "claude-token-0000000000000000000000000";
const AGY: &str = "agy-token-000000000000000000000000000000";
const CODEX: &str = "codex-token-00000000000000000000000000";
const PLAN: &str = "plan-token-000000000000000000000000000";
const REV: &str = "rev-token-0000000000000000000000000000";

fn agents() -> Agents {
    Agents::parse(&format!(
        "agents:
  claude: {{roles: [planner, reviewer, backend], token: {CLAUDE}}}
  agy: {{roles: [frontend], token: {AGY}}}
  codex: {{roles: [backend], token: {CODEX}}}
  plan: {{roles: [planner], token: {PLAN}}}
  rev: {{roles: [reviewer], token: {REV}}}
"
    ))
    .unwrap()
}

struct Board {
    dir: TempDir,
    url: String,
    origin: String,
    shutdown: CancellationToken,
}

impl Board {
    async fn start() -> Self {
        let dir = tempfile::tempdir().unwrap();
        // As in a project: the tasks in a folder of the vault, the shared notes beside it.
        std::fs::create_dir(dir.path().join("Tapşırıqlar")).unwrap();
        let vault = Vault::open(dir.path().join("Tapşırıqlar")).unwrap().with_clock(|| "2026-12-15".into());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let origin = format!("http://127.0.0.1:{port}");
        let shutdown = CancellationToken::new();
        let config = McpConfig {
            vault: Arc::new(vault),
            agents: agents(),
            board: Some(Arc::new(EchoBoard)),
        };
        let app = pitwall_mcp::router(config, vec![origin.clone()], shutdown.clone());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Self {
            dir,
            url: format!("{origin}{}", pitwall_mcp::PATH),
            origin,
            shutdown,
        }
    }

    fn tasks(&self) -> PathBuf {
        self.dir.path().join("Tapşırıqlar")
    }

    fn notes(&self) -> PathBuf {
        self.dir.path().join(pitwall_mcp::notes::DIR)
    }

    async fn connect(&self, token: &str) -> Client {
        self.connect_in(token, None).await
    }

    /// As an agent in the terminal `session` on the board.
    async fn connect_in(&self, token: &str, session: Option<&str>) -> Client {
        let mut config = StreamableHttpClientTransportConfig::with_uri(self.url.clone()).auth_header(token);
        if let Some(session) = session {
            config.custom_headers.insert(
                pitwall_mcp::SESSION_HEADER.parse().unwrap(),
                session.parse().unwrap(),
            );
        }
        let transport = StreamableHttpClientTransport::from_config(config);
        Client(().serve(transport).await.expect("MCP handshake"))
    }

    /// Every file in the task folder with its bytes.
    fn snapshot(&self) -> BTreeMap<PathBuf, Vec<u8>> {
        std::fs::read_dir(self.tasks())
            .unwrap()
            .map(|e| e.unwrap().path())
            .map(|p| (p.clone(), std::fs::read(p).unwrap()))
            .collect()
    }

    fn file(&self, id: &str) -> String {
        std::fs::read_to_string(self.tasks().join(format!("{id}.md"))).unwrap()
    }
}

impl Drop for Board {
    fn drop(&mut self) {
        self.shutdown.cancel();
    }
}

struct Client(RunningService<RoleClient, ()>);

impl Client {
    async fn tools(&self) -> Vec<String> {
        let mut names: Vec<String> = self
            .0
            .list_all_tools()
            .await
            .unwrap()
            .into_iter()
            .map(|t| t.name.into_owned())
            .collect();
        names.sort();
        names
    }

    async fn call(&self, tool: &'static str, args: Value) -> Result<String, String> {
        let Value::Object(args) = args else { panic!("arguments must be an object") };
        let result: CallToolResult = self
            .0
            .call_tool(CallToolRequestParams::new(tool).with_arguments(args))
            .await
            .unwrap_or_else(|err| panic!("{tool}: {err}"));
        let text: String = result
            .content
            .iter()
            .filter_map(|c| c.as_text().map(|t| t.text.clone()))
            .collect();
        if result.is_error == Some(true) { Err(text) } else { Ok(text) }
    }

    async fn ok(&self, tool: &'static str, args: Value) -> String {
        self.call(tool, args).await.unwrap_or_else(|err| panic!("{tool} failed: {err}"))
    }

    async fn refused(&self, tool: &'static str, args: Value) -> String {
        match self.call(tool, args).await {
            Err(err) => err,
            Ok(text) => panic!("{tool} should fail, got: {text}"),
        }
    }
}

fn task(title: &str, role: &str, owner: Option<&str>, files: &[&str]) -> Value {
    json!({
        "title": title,
        "role": role,
        "owner": owner,
        "files": files,
        "task": "Do it.",
        "criteria": ["works"],
        "context": "See the plan.",
    })
}

/// A board that answers every tool with its own name and the caller; a
/// caller in terminal `x` is on workspace `ws-x`.
struct EchoBoard;

impl pitwall_mcp::Board for EchoBoard {
    fn call(&self, caller: BoardCaller, tool: &'static str, args: serde_json::Value) -> BoardFuture<'_> {
        Box::pin(async move {
            match (tool, caller.session) {
                ("workspace", Some(session)) => Ok(format!("ws-{session}")),
                ("workspace", None) => Err("no card".into()),
                ("card_changes" | "say", _) => Ok(format!("{tool} {args} by {}", caller.agent)),
                _ => Ok(format!("{tool} by {}", caller.agent)),
            }
        })
    }
}

#[tokio::test]
async fn every_role_asks_the_board_what_a_card_changed() {
    let board = Board::start().await;
    for token in [AGY, REV, PLAN] {
        let agent = board.connect(token).await;
        let said = agent.ok("card_changes", json!({ "name": "İşçi 1" })).await;
        assert!(said.starts_with(r#"card_changes {"name":"İşçi 1"} by "#), "{said}");
    }
}

#[tokio::test]
async fn every_role_says_what_it_is_doing_in_one_short_line() {
    let board = Board::start().await;
    for token in [CLAUDE, AGY, REV, PLAN] {
        let agent = board.connect(token).await;
        let said = agent.ok("say", json!({ "text": " testlər\n keçdi\u{1b} " })).await;
        assert!(said.starts_with(r#"say {"text":"testlər keçdi"} by "#), "{said}");
        assert!(agent.refused("say", json!({ "text": " \n " })).await.contains("empty"));
        assert!(agent.refused("say", json!({ "text": "a".repeat(121) })).await.contains("say it shorter"));
    }
}

#[tokio::test]
async fn requests_need_a_known_token() {
    let board = Board::start().await;
    let http = reqwest::Client::new();
    let initialize = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"0"}}}"#;
    let post = |auth: Option<String>, origin: Option<&str>| {
        let mut request = http
            .post(&board.url)
            .header("content-type", "application/json")
            .header("accept", "application/json, text/event-stream")
            .body(initialize);
        if let Some(auth) = auth {
            request = request.header("authorization", auth);
        }
        if let Some(origin) = origin {
            request = request.header("origin", origin);
        }
        request.send()
    };

    for auth in [None, Some("Bearer wrong".into()), Some(format!("Basic {CLAUDE}")), Some("Bearer ".into())] {
        let response = post(auth.clone(), None).await.unwrap();
        assert_eq!(response.status(), 401, "{auth:?}");
        assert_eq!(response.headers()["www-authenticate"], "Bearer");
    }
    let ok = post(Some(format!("Bearer {CLAUDE}")), None).await.unwrap();
    assert_eq!(ok.status(), 200);

    // A web page elsewhere cannot use a token it got hold of.
    let foreign = post(Some(format!("Bearer {CLAUDE}")), Some("http://evil.example")).await.unwrap();
    assert_eq!(foreign.status(), 403);
    let own = post(Some(format!("Bearer {CLAUDE}")), Some(&board.origin)).await.unwrap();
    assert_eq!(own.status(), 200);
}

#[tokio::test]
async fn agents_see_only_the_tools_of_their_roles() {
    let board = Board::start().await;
    let lead = [
        "ask_human",
        "board_status",
        "cancel_task",
        "card_changes",
        "create_task",
        "get_task",
        "link_notes",
        "list_notes",
        "list_tasks",
        "open_web",
        "read_note",
        "read_notes",
        "read_terminal",
        "reply",
        "say",
        "send_message",
        "spawn_agent",
        "stop_agent",
        "write_note",
    ];
    let mut claude: Vec<&str> = lead.iter().copied().chain(["claim_task", "finish_task", "review_task"]).collect();
    claude.sort_unstable();
    let mut lead = lead.to_vec();
    lead.sort_unstable();
    let expect = [
        (CLAUDE, claude),
        (
            AGY,
            vec![
                "board_status",
                "card_changes",
                "claim_task",
                "finish_task",
                "get_task",
                "link_notes",
                "list_notes",
                "list_tasks",
                "open_web",
                "read_note",
                "read_notes",
                "say",
                "send_message",
                "write_note",
            ],
        ),
        (PLAN, lead),
        (
            REV,
            vec![
                "board_status",
                "card_changes",
                "get_task",
                "link_notes",
                "list_notes",
                "list_tasks",
                "read_note",
                "read_notes",
                "read_terminal",
                "review_task",
                "say",
                "send_message",
                "write_note",
            ],
        ),
    ];
    for (token, tools) in expect {
        assert_eq!(board.connect(token).await.tools().await, tools);
    }
}

#[tokio::test]
async fn a_task_goes_from_create_to_done() {
    let board = Board::start().await;
    let plan = board.connect(PLAN).await;
    let agy = board.connect(AGY).await;
    let rev = board.connect(REV).await;

    let created = plan
        .ok("create_task", task("Terminal node", "frontend", Some("agy"), &["web/**"]))
        .await;
    assert_eq!(created, "Created T-001 todo frontend agy — Terminal node");

    let mine = agy.ok("list_tasks", json!({"status": "todo", "owner": "agy"})).await;
    assert_eq!(mine, "T-001 todo frontend agy — Terminal node");

    // The claim returns the whole task, so no get_task is needed.
    let claimed = agy.ok("claim_task", json!({})).await;
    assert!(claimed.starts_with("You hold T-001."), "{claimed}");
    assert!(claimed.ends_with(&board.file("T-001")), "{claimed}");
    assert!(claimed.contains("status: in_progress\n") && claimed.contains("claimed_by: agy\n"));
    assert!(claimed.contains("## Meyar\n- [ ] works\n"));

    let finished = agy
        .ok("finish_task", json!({"id": "T-001", "result": "Changed web/src/App.tsx.\n\nCheck: npm run build"}))
        .await;
    assert_eq!(finished, "T-001 review frontend agy — Terminal node");
    assert!(board.file("T-001").contains("## Nəticə\nChanged web/src/App.tsx.\n\nCheck: npm run build\n"));

    let reviewed = rev
        .ok("review_task", json!({"id": "T-001", "verdict": "approve", "note": "builds"}))
        .await;
    assert_eq!(reviewed, "T-001 done frontend agy — Terminal node");
    assert!(board.file("T-001").ends_with("## Review\n- 2026-12-15 · rev: qəbul edildi — builds\n"));
}

#[tokio::test]
async fn rejected_work_goes_back_with_the_reason() {
    let board = Board::start().await;
    let claude = board.connect(CLAUDE).await;
    let codex = board.connect(CODEX).await;
    let rev = board.connect(REV).await;
    claude.ok("create_task", task("Core", "backend", None, &["crates/**"])).await;
    codex.ok("claim_task", json!({"id": "T-001"})).await;
    codex.ok("finish_task", json!({"id": "T-001", "result": "Done."})).await;

    let no_reason = rev.refused("review_task", json!({"id": "T-001", "verdict": "reject"})).await;
    assert_eq!(no_reason, "invalid input: a rejection needs a reason");
    let rejected = rev
        .ok("review_task", json!({"id": "T-001", "verdict": "reject", "note": "no tests"}))
        .await;
    assert_eq!(rejected, "T-001 todo backend - — Core");
    let file = board.file("T-001");
    assert!(file.contains("claimed_by: \n") && file.ends_with("· rev: rədd edildi — no tests\n"), "{file}");
}

#[tokio::test]
async fn roles_and_rules_refuse_what_they_must() {
    let board = Board::start().await;
    let claude = board.connect(CLAUDE).await;
    let agy = board.connect(AGY).await;
    let plan = board.connect(PLAN).await;

    // Tools outside the agent's roles.
    let refused = agy.refused("create_task", task("X", "frontend", None, &["web/**"])).await;
    assert_eq!(refused, "not allowed: agy (frontend) may not use create_task");
    claude.ok("create_task", task("Core", "backend", None, &["crates/**"])).await;
    let refused = plan.refused("review_task", json!({"id": "T-001", "verdict": "approve"})).await;
    assert_eq!(refused, "not allowed: plan (planner) may not use review_task");
    let refused = plan.refused("claim_task", json!({"id": "T-001"})).await;
    assert_eq!(refused, "not allowed: plan (planner) may not use claim_task");

    // Rules of the transitions, from pitwall-core.
    let refused = agy.refused("claim_task", json!({"id": "T-001"})).await;
    assert_eq!(refused, "not allowed: T-001 needs the backend role");
    claude.ok("claim_task", json!({"id": "T-001"})).await;
    let refused = agy.refused("finish_task", json!({"id": "T-001", "result": "x"})).await;
    assert_eq!(refused, "not allowed: T-001 is claimed by claude");
    claude.ok("finish_task", json!({"id": "T-001", "result": "Done."})).await;
    let refused = claude.refused("review_task", json!({"id": "T-001", "verdict": "approve"})).await;
    assert_eq!(refused, "not allowed: claude cannot review its own work");

    let refused = claude.refused("get_task", json!({"id": "../secrets"})).await;
    assert_eq!(refused, "invalid input: '../secrets' is not a task ID like T-001");
    let refused = claude.refused("get_task", json!({"id": "T-404"})).await;
    assert_eq!(refused, "task T-404 not found");
}

#[tokio::test]
async fn reading_changes_nothing() {
    let board = Board::start().await;
    let claude = board.connect(CLAUDE).await;
    claude.ok("create_task", task("Board", "frontend", Some("agy"), &["web/**"])).await;
    claude.ok("create_task", task("Core", "backend", None, &["crates/**"])).await;
    claude.ok("claim_task", json!({"id": "T-002"})).await;
    let before = board.snapshot();

    let all = claude.ok("list_tasks", json!({})).await;
    assert_eq!(all, "T-001 todo frontend agy — Board\nT-002 in_progress backend claude — Core");
    let filtered = [
        (json!({"status": "in_progress"}), "T-002 in_progress backend claude — Core"),
        (json!({"role": "frontend"}), "T-001 todo frontend agy — Board"),
        (json!({"owner": "agy"}), "T-001 todo frontend agy — Board"),
        (json!({"status": "done"}), "No tasks match."),
    ];
    for (args, expected) in filtered {
        assert_eq!(claude.ok("list_tasks", args.clone()).await, expected, "{args}");
    }
    let text = claude.ok("get_task", json!({"id": "T-001"})).await;
    assert_eq!(text, board.file("T-001"));

    assert_eq!(board.snapshot(), before);
}

#[tokio::test]
async fn claim_without_id_takes_the_next_task_it_can() {
    let board = Board::start().await;
    let claude = board.connect(CLAUDE).await;
    let codex = board.connect(CODEX).await;
    claude.ok("create_task", task("For agy", "frontend", Some("agy"), &["web/**"])).await;
    claude.ok("create_task", task("First", "backend", None, &["crates/a/**"])).await;
    let mut after_first = task("Second", "backend", None, &["crates/b/**"]);
    after_first["depends_on"] = json!(["T-002"]);
    claude.ok("create_task", after_first).await;
    claude.ok("create_task", task("Overlaps", "backend", None, &["crates/**"])).await;

    let claimed = codex.ok("claim_task", json!({})).await;
    assert!(claimed.starts_with("You hold T-002."), "{claimed}");

    let none = codex.refused("claim_task", json!({})).await;
    assert_eq!(
        none,
        "No task codex can take now:\n\
         - T-003 waits on tasks that are not done: T-002\n\
         - T-004 would touch files that T-002 is working on (crates/** overlaps crates/a/**)"
    );
    let agy = board.connect(AGY).await;
    let claimed = agy.ok("claim_task", json!({})).await;
    assert!(claimed.starts_with("You hold T-001."), "{claimed}");
    assert_eq!(agy.refused("claim_task", json!({})).await, "No todo task for agy (frontend).");
}

#[tokio::test]
async fn parallel_claims_over_http_have_one_winner() {
    let board = Board::start().await;
    let claude = board.connect(CLAUDE).await;
    claude.ok("create_task", task("Contested", "backend", None, &["crates/**"])).await;
    let codex = board.connect(CODEX).await;

    let (a, b) = tokio::join!(
        claude.call("claim_task", json!({"id": "T-001"})),
        codex.call("claim_task", json!({"id": "T-001"})),
    );
    assert_eq!([&a, &b].iter().filter(|r| r.is_ok()).count(), 1, "{a:?} {b:?}");
    let loser = a.err().or(b.err()).unwrap();
    assert_eq!(loser, "T-001 is in_progress; claim needs todo");
}

#[tokio::test]
async fn bad_input_is_explained() {
    let board = Board::start().await;
    let claude = board.connect(CLAUDE).await;
    let mut long = task("Long", "backend", None, &["crates/**"]);
    long["context"] = json!("ə".repeat(3001));
    assert_eq!(
        claude.refused("create_task", long).await,
        "context is 3001 characters; the limit is 3000"
    );
    let outside = task("Outside", "backend", None, &["../etc/**"]);
    let refused = claude.refused("create_task", outside).await;
    assert!(refused.starts_with("invalid input:"), "{refused}");
    let refused = claude.refused("list_tasks", json!({"status": "started"})).await;
    assert!(refused.starts_with("failed to deserialize parameters"), "{refused}");
}

#[tokio::test]
async fn finish_ticks_the_criteria_met() {
    let board = Board::start().await;
    let claude = board.connect(CLAUDE).await;
    let codex = board.connect(CODEX).await;
    let mut two = task("Core", "backend", None, &["crates/**"]);
    two["criteria"] = json!(["builds", "has tests"]);
    claude.ok("create_task", two).await;
    codex.ok("claim_task", json!({"id": "T-001"})).await;

    let refused = codex
        .refused("finish_task", json!({"id": "T-001", "result": "Done.", "met": [1, 3]}))
        .await;
    assert_eq!(refused, "invalid input: «Meyar» has 2 items; there is no item 3");
    assert!(board.file("T-001").contains("status: in_progress\n"), "nothing written");

    codex
        .ok("finish_task", json!({"id": "T-001", "result": "Done.", "met": [1, 2]}))
        .await;
    assert!(board.file("T-001").contains("## Meyar\n- [x] builds\n- [x] has tests\n"));
}

#[tokio::test]
async fn tasks_stay_in_their_workspace() {
    let board = Board::start().await;
    let lead_a = board.connect_in(PLAN, Some("a-1")).await;
    // Made on the board: the lead's workspace; or one named; or, off the board, none.
    let a = lead_a.ok("create_task", task("In A", "frontend", None, &["web/a/**"])).await;
    let mut named = task("In B", "frontend", None, &["web/b/**"]);
    named["workspace"] = json!("ws-b-1");
    let b = lead_a.ok("create_task", named).await;
    let off = board.connect(PLAN).await;
    let any = off.ok("create_task", task("Anywhere", "frontend", None, &["web/c/**"])).await;
    let (a, b, any) = (&a[8..13], &b[8..13], &any[8..13]);
    assert!(board.file(a).contains("\nworkspace: ws-a-1\n"));
    assert!(board.file(b).contains("\nworkspace: ws-b-1\n"));
    assert!(!board.file(any).contains("workspace:"));

    // A worker in B sees B's tasks and the unscoped one; A's is only counted.
    let worker_b = board.connect_in(AGY, Some("b-1")).await;
    let listed = worker_b.ok("list_tasks", json!({})).await;
    assert!(listed.contains(b) && listed.contains(any) && !listed.contains(a), "{listed}");
    assert!(listed.contains("1 of other workspaces not shown"), "{listed}");
    let everything = worker_b.ok("list_tasks", json!({"workspace": "all"})).await;
    assert!(everything.contains(a) && everything.contains(b), "{everything}");

    // Its next task is B's, never A's, though A's has the lower ID.
    let claimed = worker_b.ok("claim_task", json!({})).await;
    assert!(claimed.starts_with(&format!("You hold {b}")), "{claimed}");
    let next = worker_b.ok("claim_task", json!({})).await;
    assert!(next.starts_with(&format!("You hold {any}")), "{next}");
    let none = worker_b.refused("claim_task", json!({})).await;
    assert!(none.contains("No todo task"), "{none}");
    // Named, it may still take A's.
    let named = worker_b.ok("claim_task", json!({"id": a})).await;
    assert!(named.starts_with(&format!("You hold {a}")), "{named}");
}

#[tokio::test]
async fn notes_are_added_to_and_stay_in_their_workspace() {
    let board = Board::start().await;
    let worker_a = board.connect_in(AGY, Some("a-1")).await;
    let lead_a = board.connect_in(PLAN, Some("a-1")).await;
    let worker_b = board.connect_in(AGY, Some("b-1")).await;

    let none = worker_a.ok("read_notes", json!({})).await;
    assert_eq!(none, "No notes in workspace ws-a-1 yet.");
    let added = worker_a.ok("write_note", json!({"title": "API qərarları", "text": "POST /api/clone 409 qaytarır."})).await;
    assert_eq!(added, "Added to «API qərarları» in workspace ws-a-1.");
    lead_a.ok("write_note", json!({"title": "API qərarları", "text": "Klon 10 dəqiqədən sonra dayanır."})).await;
    worker_b.ok("write_note", json!({"title": "Gizli", "text": "yalnız B"})).await;

    // Added to, never overwritten: both entries, by their authors.
    let file = std::fs::read_to_string(board.notes().join("ws-a-1").join("API qərarları.md")).unwrap();
    assert!(file.starts_with("# API qərarları\n"), "{file}");
    assert!(file.contains(" · agy\n\nPOST /api/clone 409 qaytarır.\n"), "{file}");
    assert!(file.contains(" · plan\n\nKlon 10 dəqiqədən sonra dayanır.\n"), "{file}");

    let read = worker_a.ok("read_notes", json!({})).await;
    assert!(read.contains("POST /api/clone") && read.contains("Klon 10"), "{read}");
    assert!(!read.contains("yalnız B"), "another workspace's note is not read: {read}");
    let found = worker_a.ok("read_notes", json!({"query": "klon"})).await;
    assert!(found.contains("Klon 10") && !found.contains("POST /api/clone"), "{found}");
    let missing = worker_a.ok("read_notes", json!({"query": "yalnız B"})).await;
    assert_eq!(missing, "No note in workspace ws-a-1 holds «yalnız B».");
    assert_eq!(worker_a.ok("list_notes", json!({})).await, "API qərarları (2 entries)");
    assert_eq!(worker_b.ok("list_notes", json!({})).await, "Gizli (1 entry)");

    // The brain (T-205): one note whole, with its links; a link written by a tool.
    lead_a.ok("write_note", json!({"title": "Dizayn", "text": "Xəta rəngi qırmızı. T-012 bunu göstərir."})).await;
    let linked = worker_a.ok("link_notes", json!({"from": "api qərarları", "to": "Dizayn", "why": "409 xətası necə görünür"})).await;
    assert_eq!(linked, "«API qərarları» now links to «Dizayn» in workspace ws-a-1.");
    let whole = worker_a.ok("read_note", json!({"title": "dizayn"})).await;
    assert!(whole.starts_with("# Dizayn\nLinks to: -\nLinked from: [[API qərarları]]\nTasks: T-012\n"), "{whole}");
    let api = worker_a.ok("read_note", json!({"title": "API qərarları"})).await;
    assert!(api.contains("Links to: [[Dizayn]]") && api.contains("→ [[Dizayn]] — 409 xətası necə görünür") && api.contains("Klon 10"), "{api}");
    let elsewhere = worker_b.refused("read_note", json!({"title": "Dizayn"})).await;
    assert!(elsewhere.contains("No note «Dizayn» in workspace ws-b-1"), "{elsewhere}");
    let typo = worker_a.refused("link_notes", json!({"from": "Dizayn", "to": "Yoxdur"})).await;
    assert!(typo.contains("No note «Yoxdur»"), "{typo}");

    // Off the board, or with nothing to write, it says why.
    let off = board.connect(AGY).await;
    let refused = off.refused("write_note", json!({"title": "x", "text": "y"})).await;
    assert!(refused.contains("no card"), "{refused}");
    let empty = worker_a.refused("write_note", json!({"title": "x", "text": "  "})).await;
    assert!(empty.contains("an entry is"), "{empty}");
}

#[tokio::test]
async fn a_planner_cancels_a_task_nobody_took() {
    let board = Board::start().await;
    let plan = board.connect(PLAN).await;
    let agy = board.connect(AGY).await;
    plan.ok("create_task", task("Old idea", "frontend", Some("agy"), &["web/**"])).await;

    let cancelled = plan.ok("cancel_task", json!({"id": "T-001", "reason": "T-002 does it"})).await;
    assert_eq!(cancelled, "T-001 cancelled frontend agy — Old idea");
    assert!(board.file("T-001").contains("plan: ləğv edildi — T-002 does it"));
    assert_eq!(plan.ok("list_tasks", json!({"status": "cancelled"})).await, "T-001 cancelled frontend agy — Old idea");
    // Nobody takes it now.
    let none = agy.refused("claim_task", json!({})).await;
    assert!(none.starts_with("No todo task for agy"), "{none}");
}
