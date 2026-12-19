//! `/api/tasks`: the board reads the vault that `/mcp` works on, sees each
//! change on the next request, and refuses other sites. The person at the
//! board approves or rejects tasks in review, only from the board's own page.

use std::sync::Arc;

use pitwall_core::{Actor, NewTask, Role, Vault};
use pitwall_mcp::{Agents, McpConfig};
use pitwall_server::Config;
use serde_json::Value;
use tokio::net::TcpListener;

struct Server {
    base: String,
    vault: Option<Arc<Vault>>,
    _tasks: tempfile::TempDir,
    journal: tempfile::TempDir,
}

fn planner() -> Actor {
    Actor::agent("claude", [Role::Planner, Role::Backend])
}

fn new_task(title: &str) -> NewTask {
    NewTask {
        title: title.into(),
        role: Role::Backend,
        owner: Some("claude".into()),
        files: vec!["crates/**".into()],
        depends_on: Vec::new(),
        phase: Some(3),
        task: "Bir şey et.".into(),
        criteria: vec!["işləyir".into()],
        context: "Kontekst.".into(),
        workspace: None,
    }
}

async fn start(with_tasks: bool) -> Server {
    let tasks = tempfile::tempdir().unwrap();
    let journal = tempfile::tempdir().unwrap();
    let vault = with_tasks.then(|| {
        Arc::new(
            Vault::open(tasks.path())
                .unwrap()
                .with_time(|| "2026-12-15 04:10".into())
                .with_journal(journal.path()),
        )
    });
    let mcp = vault.as_ref().map(|vault| McpConfig {
        vault: Arc::clone(vault),
        agents: Agents::parse("agents:\n  claude: {roles: [planner, backend], token: test-token-000000000000000000000000000}\n").unwrap(),
        board: None,
    });
    let config = Config {
        web_dir: None,
        default_cwd: std::env::temp_dir(),
        mcp,
        board: None,
    };
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    tokio::spawn(pitwall_server::serve(listener, config, std::future::pending()));
    Server {
        base,
        vault,
        _tasks: tasks,
        journal,
    }
}

async fn get(url: &str) -> (u16, String) {
    let response = reqwest::get(url).await.unwrap();
    (response.status().as_u16(), response.text().await.unwrap())
}

fn json(text: &str) -> Value {
    serde_json::from_str(text).unwrap_or_else(|err| panic!("not JSON ({err}): {text}"))
}

#[tokio::test]
async fn lists_tasks_and_sees_changes_at_once() {
    let server = start(true).await;
    let vault = server.vault.as_ref().unwrap();

    let (status, body) = get(&format!("{}/api/tasks", server.base)).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(json(&body), serde_json::json!({"tasks": [], "problems": [], "off": false}));

    let first = vault.create(&planner(), new_task("Birinci")).unwrap().meta.id;
    let second = vault.create(&planner(), new_task("İkinci")).unwrap().meta.id;
    vault.claim(&planner(), &first).unwrap();

    let list = json(&get(&format!("{}/api/tasks", server.base)).await.1);
    let tasks = list["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 2);
    let by_id = |id: &str| tasks.iter().find(|t| t["id"] == id).unwrap().clone();
    let one = by_id(&first);
    assert_eq!(one["title"], "Birinci");
    assert_eq!(one["status"], "in_progress");
    assert_eq!(one["role"], "backend");
    assert_eq!(one["owner"], "claude");
    assert_eq!(one["claimed_by"], "claude");
    assert_eq!(by_id(&second)["status"], "todo");
    assert_eq!(by_id(&second)["claimed_by"], Value::Null);

    // A file that does not parse is reported, not hidden and not fatal.
    std::fs::write(server._tasks.path().join("T-099.md"), "no frontmatter\n").unwrap();
    let list = json(&get(&format!("{}/api/tasks", server.base)).await.1);
    assert_eq!(list["tasks"].as_array().unwrap().len(), 2);
    let problems = list["problems"].as_array().unwrap();
    assert_eq!(problems.len(), 1, "{problems:?}");
    assert!(problems[0].as_str().unwrap().contains("T-099"), "{problems:?}");
}

#[tokio::test]
async fn one_task_comes_with_its_whole_text() {
    let server = start(true).await;
    let id = server.vault.as_ref().unwrap().create(&planner(), new_task("Mətnli")).unwrap().meta.id;

    let (status, body) = get(&format!("{}/api/tasks/{id}", server.base)).await;
    assert_eq!(status, 200, "{body}");
    let task = json(&body);
    assert_eq!(task["id"], id.as_str());
    assert_eq!(task["status"], "todo");
    let text = task["text"].as_str().unwrap();
    assert!(text.starts_with("---\n"), "{text}");
    assert!(text.contains("## Meyar") && text.contains("- [ ] işləyir"), "{text}");

    assert_eq!(get(&format!("{}/api/tasks/T-404", server.base)).await.0, 404);
    // Not an ID: no path outside the folder is ever read.
    assert_eq!(get(&format!("{}/api/tasks/..%2F..%2Fetc%2Fpasswd", server.base)).await.0, 404);
    assert_eq!(get(&format!("{}/api/tasks/T-1", server.base)).await.0, 404);
}

#[tokio::test]
async fn without_a_task_folder_there_are_no_tasks() {
    let server = start(false).await;
    // The list answers 200 and says tasks are off, so a browser asking for it logs no error.
    let (status, body) = get(&format!("{}/api/tasks", server.base)).await;
    assert_eq!(status, 200);
    let list = json(&body);
    assert_eq!(list["off"], true);
    assert_eq!(list["tasks"].as_array().map(Vec::len), Some(0));
    assert_eq!(get(&format!("{}/api/tasks/T-001", server.base)).await.0, 404);
}

#[tokio::test]
async fn other_sites_cannot_read_tasks() {
    let server = start(true).await;
    let id = server.vault.as_ref().unwrap().create(&planner(), new_task("Gizli")).unwrap().meta.id;
    let client = reqwest::Client::new();
    for path in ["/api/tasks".to_string(), format!("/api/tasks/{id}")] {
        let url = format!("{}{path}", server.base);
        let evil = client.get(&url).header("origin", "https://evil.example").send().await.unwrap();
        assert_eq!(evil.status(), 403, "{path}");
        let own = client.get(&url).header("origin", &server.base).send().await.unwrap();
        assert_eq!(own.status(), 200, "{path}");
    }
}

/// A task the planner made, claimed and finished: waiting for review.
fn in_review(server: &Server, title: &str) -> String {
    let vault = server.vault.as_ref().unwrap();
    let id = vault.create(&planner(), new_task(title)).unwrap().meta.id;
    vault.claim(&planner(), &id).unwrap();
    vault.finish(&planner(), &id, "Hazırdır.", &[1]).unwrap();
    id
}

async fn review(server: &Server, id: &str, body: Value, origin: Option<&str>) -> (u16, String) {
    let mut request = reqwest::Client::new()
        .post(format!("{}/api/tasks/{id}/review", server.base))
        .header("content-type", "application/json")
        .body(body.to_string());
    if let Some(origin) = origin {
        request = request.header("origin", origin);
    }
    let response = request.send().await.unwrap();
    (response.status().as_u16(), response.text().await.unwrap())
}

#[tokio::test]
async fn the_person_at_the_board_approves_a_task() {
    let server = start(true).await;
    let id = in_review(&server, "Qəbul olunacaq");
    let body = serde_json::json!({"verdict": "approve", "note": "yaxşıdır"});
    let (status, text) = review(&server, &id, body, Some(&server.base)).await;
    assert_eq!(status, 200, "{text}");
    let task = json(&text);
    assert_eq!(task["status"], "done");
    assert!(task["text"].as_str().unwrap().contains("- 2026-12-15 · insan: qəbul edildi — yaxşıdır"), "{text}");

    let journal = std::fs::read_to_string(server.journal.path().join("2026-12-15.md")).unwrap();
    assert!(journal.contains(&format!("- 04:10 · insan · {id} → done")), "{journal}");
}

#[tokio::test]
async fn the_person_at_the_board_rejects_with_a_reason() {
    let server = start(true).await;
    let id = in_review(&server, "Rədd olunacaq");
    let empty = serde_json::json!({"verdict": "reject", "reason": "  "});
    assert_eq!(review(&server, &id, empty, Some(&server.base)).await.0, 422);

    let body = serde_json::json!({"verdict": "reject", "reason": "test yoxdur"});
    let (status, text) = review(&server, &id, body, Some(&server.base)).await;
    assert_eq!(status, 200, "{text}");
    let task = json(&text);
    assert_eq!(task["status"], "todo");
    assert!(task["claimed_by"].is_null() || task["claimed_by"] == "", "{text}");
    assert!(task["text"].as_str().unwrap().contains("insan: rədd edildi — test yoxdur"), "{text}");
}

#[tokio::test]
async fn a_review_comes_only_from_the_boards_page() {
    let server = start(true).await;
    let id = in_review(&server, "Kənardan");
    let body = serde_json::json!({"verdict": "approve"});
    // No Origin: curl, or an agent approving its own work.
    assert_eq!(review(&server, &id, body.clone(), None).await.0, 403);
    assert_eq!(review(&server, &id, body.clone(), Some("https://evil.example")).await.0, 403);
    let task = server.vault.as_ref().unwrap().get(&id).unwrap();
    assert_eq!(task.meta.status.as_str(), "review");
}

#[tokio::test]
async fn a_review_needs_a_task_in_review() {
    let server = start(true).await;
    let vault = server.vault.as_ref().unwrap();
    let todo = vault.create(&planner(), new_task("Hələ görülməyib")).unwrap().meta.id;
    let body = serde_json::json!({"verdict": "approve"});
    assert_eq!(review(&server, &todo, body.clone(), Some(&server.base)).await.0, 409);
    assert_eq!(review(&server, "T-999", body.clone(), Some(&server.base)).await.0, 404);
    let odd = serde_json::json!({"verdict": "maybe"});
    assert_eq!(review(&server, &todo, odd, Some(&server.base)).await.0, 422);

    let without = start(false).await;
    assert_eq!(review(&without, "T-001", body, Some(&without.base)).await.0, 404);
}

async fn cancel(server: &Server, id: &str, body: Value, origin: Option<&str>) -> (u16, String) {
    let mut request = reqwest::Client::new()
        .post(format!("{}/api/tasks/{id}/cancel", server.base))
        .header("content-type", "application/json")
        .body(body.to_string());
    if let Some(origin) = origin {
        request = request.header("origin", origin);
    }
    let response = request.send().await.unwrap();
    (response.status().as_u16(), response.text().await.unwrap())
}

#[tokio::test]
async fn the_person_at_the_board_cancels_a_task_with_a_reason() {
    let server = start(true).await;
    let id = in_review(&server, "Lazım deyil");
    let body = serde_json::json!({"reason": "T-161 bu işi gördü"});
    // Only from the board's own page, and only with a reason.
    assert_eq!(cancel(&server, &id, body.clone(), None).await.0, 403);
    assert_eq!(cancel(&server, &id, serde_json::json!({"reason": " "}), Some(&server.base)).await.0, 422);
    assert_eq!(cancel(&server, &id, serde_json::json!({}), Some(&server.base)).await.0, 422);

    let (status, text) = cancel(&server, &id, body.clone(), Some(&server.base)).await;
    assert_eq!(status, 200, "{text}");
    let task = json(&text);
    assert_eq!(task["status"], "cancelled");
    assert!(task["text"].as_str().unwrap().contains("- 2026-12-15 · insan: ləğv edildi — T-161 bu işi gördü"), "{text}");
    let journal = std::fs::read_to_string(server.journal.path().join("2026-12-15.md")).unwrap();
    assert!(journal.contains(&format!("· insan · {id} → cancelled")), "{journal}");

    // The list says so, and a cancelled task cannot be cancelled again.
    let (_, list) = get(&format!("{}/api/tasks", server.base)).await;
    assert!(json(&list)["tasks"].as_array().unwrap().iter().any(|t| t["id"] == id.as_str() && t["status"] == "cancelled"), "{list}");
    assert_eq!(cancel(&server, &id, body.clone(), Some(&server.base)).await.0, 409);
    assert_eq!(cancel(&server, "T-999", body, Some(&server.base)).await.0, 404);
}
