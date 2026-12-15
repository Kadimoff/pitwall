//! `/api/docs`: the board lists and reads the vault's Markdown notes and
//! writes one back only if nobody changed it since it was read. Hidden
//! folders, secrets and anything outside the vault stay out; the folders the
//! server keeps (tasks, journal) are read-only.

use std::path::Path;
use std::sync::Arc;

use pitwall_core::Vault;
use pitwall_mcp::{Agents, McpConfig};
use pitwall_server::Config;
use serde_json::{Value, json};
use tokio::net::TcpListener;

struct Server {
    base: String,
    dir: tempfile::TempDir,
}

impl Server {
    fn vault(&self) -> std::path::PathBuf {
        self.dir.path().join("obsidian")
    }
}

fn put_file(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

async fn start(with_vault: bool) -> Server {
    let dir = tempfile::tempdir().unwrap();
    let vault = dir.path().join("obsidian");
    put_file(&vault.join("Plan/Qərarlar.md"), "# Qərarlar\n\n[[Açıq suallar]]\n");
    put_file(&vault.join("Plan/Açıq suallar.md"), "# Suallar\n");
    put_file(&vault.join(".obsidian/workspace.md"), "hidden");
    put_file(&vault.join("Plan/şəkil.png"), "not a note");
    put_file(&vault.join("Tapşırıqlar/T-001.md"), "---\nid: T-001\n---\n");
    put_file(&vault.join("Jurnal/2026-12-15.md"), "# Gün\n");
    put_file(&dir.path().join("outside.md"), "outside");
    let mcp = with_vault.then(|| McpConfig {
        vault: Arc::new(Vault::open(vault.join("Tapşırıqlar")).unwrap().with_journal(vault.join("Jurnal"))),
        agents: Agents::parse("agents:\n  claude: {roles: [planner], token: test-token-000000000000000000000000000}\n").unwrap(),
        board: None,
    });
    let config = Config {
        web_dir: None,
        default_cwd: dir.path().to_path_buf(),
        mcp,
        board: None,
    };
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    tokio::spawn(pitwall_server::serve(listener, config, std::future::pending()));
    Server { base, dir }
}

async fn get(url: &str) -> (u16, Value) {
    let response = reqwest::get(url).await.unwrap();
    let status = response.status().as_u16();
    (status, serde_json::from_str(&response.text().await.unwrap()).unwrap_or(Value::Null))
}

async fn put(base: &str, body: Value) -> (u16, Value) {
    let response = reqwest::Client::new()
        .put(format!("{base}/api/docs/note"))
        .header("content-type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .unwrap();
    let status = response.status().as_u16();
    (status, serde_json::from_str(&response.text().await.unwrap()).unwrap_or(Value::Null))
}

fn note(base: &str, path: &str) -> String {
    format!("{base}/api/docs/note?path={}", urlencode(path))
}

fn urlencode(text: &str) -> String {
    text.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~/".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

#[tokio::test]
async fn the_vault_lists_its_notes_only() {
    let server = start(true).await;
    let (status, list) = get(&format!("{}/api/docs", server.base)).await;
    assert_eq!(status, 200);
    let paths: Vec<&str> = list["notes"].as_array().unwrap().iter().map(|n| n["path"].as_str().unwrap()).collect();
    assert_eq!(paths, ["Jurnal/2026-12-15.md", "Plan/Açıq suallar.md", "Plan/Qərarlar.md", "Tapşırıqlar/T-001.md"]);
    let readonly: Vec<bool> = list["notes"].as_array().unwrap().iter().map(|n| n["readonly"].as_bool().unwrap_or(false)).collect();
    assert_eq!(readonly, [true, false, false, true]);

    let off = start(false).await;
    let (status, list) = get(&format!("{}/api/docs", off.base)).await;
    assert_eq!((status, list["off"].as_bool()), (200, Some(true)));
}

#[tokio::test]
async fn a_note_is_read_whole_and_nothing_else_is() {
    let server = start(true).await;
    let (status, read) = get(&note(&server.base, "Plan/Qərarlar.md")).await;
    assert_eq!(status, 200);
    assert_eq!(read["text"], "# Qərarlar\n\n[[Açıq suallar]]\n");
    assert!(read["version"].as_str().is_some_and(|v| v.len() == 16));
    assert_eq!(get(&note(&server.base, "Tapşırıqlar/T-001.md")).await.1["readonly"], true);

    assert_eq!(get(&note(&server.base, "../outside.md")).await.0, 400);
    assert_eq!(get(&note(&server.base, "Plan/şəkil.png")).await.0, 400);
    assert_eq!(get(&note(&server.base, "Plan/yoxdur.md")).await.0, 404);
}

#[tokio::test]
async fn a_write_needs_the_version_it_started_from() {
    let server = start(true).await;
    let path = "Plan/Açıq suallar.md";
    let version = get(&note(&server.base, path)).await.1["version"].as_str().unwrap().to_string();

    // Someone else writes first: the board's edit is refused with the version now.
    std::fs::write(server.vault().join(path), "# Suallar\n- Q-009\n").unwrap();
    let (status, conflict) = put(&server.base, json!({"path": path, "text": "mine", "version": version})).await;
    assert_eq!(status, 409);
    let now = conflict["version"].as_str().unwrap().to_string();
    assert_ne!(now, version);
    assert_eq!(std::fs::read_to_string(server.vault().join(path)).unwrap(), "# Suallar\n- Q-009\n");

    // From the version now it goes through, whole, and nothing is left beside it.
    let (status, saved) = put(&server.base, json!({"path": path, "text": "# Suallar\n- Q-009\n- Q-010\n", "version": now})).await;
    assert_eq!(status, 200);
    assert_eq!(std::fs::read_to_string(server.vault().join(path)).unwrap(), "# Suallar\n- Q-009\n- Q-010\n");
    assert_eq!(get(&note(&server.base, path)).await.1["version"], saved["version"]);
    let left: Vec<_> = std::fs::read_dir(server.vault().join("Plan")).unwrap().flatten().map(|e| e.file_name()).collect();
    assert_eq!(left.len(), 3, "{left:?}");
}

#[tokio::test]
async fn the_servers_folders_and_other_sites_cannot_write() {
    let server = start(true).await;
    for path in ["Tapşırıqlar/T-001.md", "Jurnal/2026-12-15.md"] {
        let version = get(&note(&server.base, path)).await.1["version"].as_str().unwrap().to_string();
        assert_eq!(put(&server.base, json!({"path": path, "text": "x", "version": version})).await.0, 403, "{path}");
    }
    assert_eq!(put(&server.base, json!({"path": "../outside.md", "text": "x", "version": "0"})).await.0, 400);
    let foreign = reqwest::Client::new()
        .put(format!("{}/api/docs/note", server.base))
        .header("origin", "http://evil.example")
        .header("content-type", "application/json")
        .body(json!({"path": "Plan/Qərarlar.md", "text": "x", "version": "0"}).to_string())
        .send()
        .await
        .unwrap();
    assert_eq!(foreign.status(), 403);
    assert_eq!(std::fs::read_to_string(server.dir.path().join("outside.md")).unwrap(), "outside");
}
