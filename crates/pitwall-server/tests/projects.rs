//! `/api/projects` (T-066): the board works on several repos. The open
//! project gives `/api/board` its board, «Fayllar» its root and new terminals
//! their folder; a page of a project left since cannot write over the open
//! one's board; closing a project ends the terminals on its board; the list
//! outlives the server.

use std::path::{Path, PathBuf};
use std::time::Duration;

use pitwall_server::Config;
use serde_json::{Value, json};
use tokio::net::TcpListener;

struct Server {
    port: u16,
    http: reqwest::Client,
}

async fn start(home: &Path, board: &Path) -> Server {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let config = Config {
        web_dir: None,
        default_cwd: home.to_path_buf(),
        mcp: None,
        board: Some(board.to_path_buf()),
    };
    tokio::spawn(pitwall_server::serve(listener, config, std::future::pending()));
    Server {
        port,
        http: reqwest::Client::new(),
    }
}

impl Server {
    async fn send(&self, method: reqwest::Method, path: &str, body: Option<Value>) -> (u16, Value) {
        let mut request = self.http.request(method, format!("http://127.0.0.1:{}{path}", self.port));
        if let Some(body) = body {
            request = request.header("content-type", "application/json").body(body.to_string());
        }
        let response = request.send().await.unwrap();
        let status = response.status().as_u16();
        (status, serde_json::from_str(&response.text().await.unwrap()).unwrap_or(Value::Null))
    }

    async fn open(&self, path: &Path) -> (u16, Value) {
        self.send(reqwest::Method::POST, "/api/projects/open", Some(json!({ "path": path }))).await
    }

    async fn current(&self) -> PathBuf {
        let (_, list) = self.send(reqwest::Method::GET, "/api/projects", None).await;
        PathBuf::from(list["current"]["path"].as_str().unwrap())
    }

    async fn save_board(&self, note: &str, project: Option<&Path>) -> u16 {
        let query = project.map(|p| format!("?project={}", urlencode(&p.display().to_string()))).unwrap_or_default();
        let board = json!({ "nodes": [{ "id": note, "type": "text", "text": note, "x": 0, "y": 0, "width": 10, "height": 10 }], "edges": [] });
        self.send(reqwest::Method::PUT, &format!("/api/board{query}"), Some(board)).await.0
    }

    async fn board_note(&self) -> Option<String> {
        let (_, board) = self.send(reqwest::Method::GET, "/api/board", None).await;
        board["nodes"][0]["text"].as_str().map(str::to_string)
    }
}

fn urlencode(text: &str) -> String {
    text.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

fn canonical(path: &Path) -> PathBuf {
    path.canonicalize().unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn each_project_has_its_own_board_files_and_folder() {
    let home = tempfile::tempdir().unwrap();
    let repo = tempfile::tempdir().unwrap();
    std::fs::write(repo.path().join("only-in-repo.txt"), "x").unwrap();
    let board = home.path().join(".pitwall/board.canvas");
    let server = start(home.path(), &board).await;

    assert_eq!(server.current().await, canonical(home.path()));
    assert_eq!(server.save_board("home note", Some(&canonical(home.path()))).await, 204);

    let (status, opened) = server.open(repo.path()).await;
    assert_eq!(status, 200, "{opened}");
    assert_eq!(opened["path"], json!(canonical(repo.path())));
    assert_eq!(server.board_note().await, None, "a new project starts with an empty board");
    assert_eq!(server.save_board("repo note", Some(&canonical(repo.path()))).await, 204);

    // «Fayllar» shows the open project.
    let (_, listing) = server.send(reqwest::Method::GET, "/api/fs/list?path=", None).await;
    let names: Vec<&str> = listing["entries"].as_array().unwrap().iter().map(|e| e["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["only-in-repo.txt"]);

    // A new terminal starts in the open project's folder.
    let (status, session) = server.send(reqwest::Method::POST, "/api/sessions", Some(json!({"agent": "shell"}))).await;
    assert_eq!(status, 201, "{session}");
    #[cfg(target_os = "linux")]
    {
        let pid = session["pid"].as_u64().unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(std::fs::read_link(format!("/proc/{pid}/cwd")).unwrap(), canonical(repo.path()));
    }

    // Back home: home's board as it was; the repo's board is kept for later.
    assert_eq!(server.open(home.path()).await.0, 200);
    assert_eq!(server.board_note().await.as_deref(), Some("home note"));
    assert_eq!(server.open(repo.path()).await.0, 200);
    assert_eq!(server.board_note().await.as_deref(), Some("repo note"));
    assert!(board.exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_page_of_a_project_left_since_cannot_write_the_open_board() {
    let home = tempfile::tempdir().unwrap();
    let repo = tempfile::tempdir().unwrap();
    let server = start(home.path(), &home.path().join(".pitwall/board.canvas")).await;
    assert_eq!(server.save_board("home note", Some(&canonical(home.path()))).await, 204);
    assert_eq!(server.open(repo.path()).await.0, 200);
    // The home page's late save is refused; the repo's board stays empty.
    assert_eq!(server.save_board("late", Some(&canonical(home.path()))).await, 409);
    assert_eq!(server.board_note().await, None);
    // A save that names no project (older pages, tools) still goes to the open board.
    assert_eq!(server.save_board("tool", None).await, 204);
    assert_eq!(server.board_note().await.as_deref(), Some("tool"));
}

#[tokio::test(flavor = "multi_thread")]
async fn bad_paths_and_home_are_refused() {
    let home = tempfile::tempdir().unwrap();
    let server = start(home.path(), &home.path().join(".pitwall/board.canvas")).await;
    assert_eq!(server.open(Path::new("relative/folder")).await.0, 400);
    assert_eq!(server.open(Path::new("/no/such/folder/anywhere")).await.0, 400);
    let file = home.path().join("file.txt");
    std::fs::write(&file, "x").unwrap();
    assert_eq!(server.open(&file).await.0, 400);
    let close = |path: &Path| format!("/api/projects?path={}", urlencode(&path.display().to_string()));
    assert_eq!(server.send(reqwest::Method::DELETE, &close(home.path()), None).await.0, 400, "home is not closed");
    let stranger = tempfile::tempdir().unwrap();
    assert_eq!(server.send(reqwest::Method::DELETE, &close(stranger.path()), None).await.0, 404);
    assert_eq!(server.current().await, canonical(home.path()));
}

#[tokio::test(flavor = "multi_thread")]
async fn closing_a_project_ends_its_terminals_and_the_list_is_kept() {
    let home = tempfile::tempdir().unwrap();
    let repo = tempfile::tempdir().unwrap();
    let board = home.path().join(".pitwall/board.canvas");
    let server = start(home.path(), &board).await;
    assert_eq!(server.open(repo.path()).await.0, 200);
    let (_, session) = server.send(reqwest::Method::POST, "/api/sessions", Some(json!({"agent": "shell"}))).await;
    let id = session["id"].as_str().unwrap().to_string();
    let canvas = json!({ "nodes": [{ "id": "t", "type": "text", "text": "", "x": 0, "y": 0, "width": 1, "height": 1, "orch": { "kind": "terminal", "session": id } }], "edges": [] });
    let path = canonical(repo.path());
    let query = format!("?project={}", urlencode(&path.display().to_string()));
    assert_eq!(server.send(reqwest::Method::PUT, &format!("/api/board{query}"), Some(canvas)).await.0, 204);

    // Kept across a restart: the list and the open project.
    let again = start(home.path(), &board).await;
    assert_eq!(again.current().await, path);
    let (_, list) = again.send(reqwest::Method::GET, "/api/projects", None).await;
    let paths: Vec<&str> = list["projects"].as_array().unwrap().iter().map(|p| p["path"].as_str().unwrap()).collect();
    assert_eq!(paths, [canonical(home.path()).to_str().unwrap(), path.to_str().unwrap()]);
    assert_eq!(list["projects"][0]["home"], true);

    let close = format!("/api/projects?path={}&end=true", urlencode(&path.display().to_string()));
    let (status, closed) = server.send(reqwest::Method::DELETE, &close, None).await;
    assert_eq!(status, 200, "{closed}");
    assert_eq!(closed["ended"], 1);
    assert_eq!(closed["current"]["path"], json!(canonical(home.path())), "home opens");
    let (_, sessions) = server.send(reqwest::Method::GET, "/api/sessions", None).await;
    assert!(!sessions.as_array().unwrap().iter().any(|s| s["id"] == id.as_str()), "{sessions}");
    let (_, list) = server.send(reqwest::Method::GET, "/api/projects", None).await;
    assert_eq!(list["projects"].as_array().unwrap().len(), 1);
}

/// One request with headers, its status, `ETag` and body (T-083).
async fn versioned(server: &Server, method: reqwest::Method, headers: &[(&str, &str)], body: Option<Value>) -> (u16, Option<String>) {
    let mut request = server.http.request(method, format!("http://127.0.0.1:{}/api/board", server.port));
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    if let Some(body) = body {
        request = request.header("content-type", "application/json").body(body.to_string());
    }
    let response = request.send().await.unwrap();
    let etag = response.headers().get("etag").map(|v| v.to_str().unwrap().to_string());
    (response.status().as_u16(), etag)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_save_over_a_newer_board_is_refused() {
    let home = tempfile::tempdir().unwrap();
    let board = home.path().join(".pitwall/board.canvas");
    let server = start(home.path(), &board).await;
    let canvas = |note: &str| json!({ "nodes": [{ "id": note, "type": "text", "text": note, "x": 0, "y": 0, "width": 10, "height": 10 }], "edges": [] });

    // No file yet: the version says so, and a save over «none» is the first one.
    let (_, empty) = versioned(&server, reqwest::Method::GET, &[], None).await;
    assert_eq!(empty.as_deref(), Some("\"none\""));
    let (status, first) = versioned(&server, reqwest::Method::PUT, &[("if-match", "\"none\"")], Some(canvas("bir"))).await;
    assert_eq!(status, 204);
    let first = first.expect("a save says the new version");
    let (_, read) = versioned(&server, reqwest::Method::GET, &[], None).await;
    assert_eq!(read.as_deref(), Some(first.as_str()), "the read version is the saved one");

    // Tab A saves over what it read; tab B, still on the first version, is refused.
    let (status, second) = versioned(&server, reqwest::Method::PUT, &[("if-match", &first)], Some(canvas("A"))).await;
    assert_eq!(status, 204);
    assert_ne!(second.as_deref(), Some(first.as_str()));
    let (status, _) = versioned(&server, reqwest::Method::PUT, &[("if-match", &first)], Some(canvas("B"))).await;
    assert_eq!(status, 412);
    assert_eq!(server.board_note().await.as_deref(), Some("A"), "nothing written");

    // Without If-Match (or with *) a save goes through, as before.
    assert_eq!(versioned(&server, reqwest::Method::PUT, &[], Some(canvas("B"))).await.0, 204);
    assert_eq!(server.board_note().await.as_deref(), Some("B"));
    assert_eq!(versioned(&server, reqwest::Method::PUT, &[("if-match", "*")], Some(canvas("C"))).await.0, 204);
    assert_eq!(server.board_note().await.as_deref(), Some("C"));
}
