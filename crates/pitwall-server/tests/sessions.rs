//! End-to-end checks of `/api/sessions`, `/ws/term?session=` and `/api/board`
//! over real sockets.

use std::path::PathBuf;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use pitwall_server::Config;
use serde_json::{Value, json};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

struct Server {
    port: u16,
    http: reqwest::Client,
}

async fn start(board: Option<PathBuf>) -> Server {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let config = Config {
        web_dir: None,
        default_cwd: std::env::temp_dir(),
        mcp: None,
        board,
    };
    tokio::spawn(pitwall_server::serve(listener, config, std::future::pending()));
    Server {
        port,
        http: reqwest::Client::new(),
    }
}

impl Server {
    fn url(&self, path: &str) -> String {
        format!("http://127.0.0.1:{}{path}", self.port)
    }

    /// Sends JSON; returns the status and the body as JSON (or `Null`).
    async fn send(&self, method: reqwest::Method, path: &str, body: Option<Value>, origin: Option<&str>) -> (u16, Value) {
        let mut request = self.http.request(method, self.url(path));
        if let Some(body) = body {
            request = request.header("content-type", "application/json").body(body.to_string());
        }
        if let Some(origin) = origin {
            request = request.header("origin", origin);
        }
        let response = request.send().await.unwrap();
        let status = response.status().as_u16();
        let text = response.text().await.unwrap();
        (status, serde_json::from_str(&text).unwrap_or(Value::Null))
    }

    async fn start_shell(&self) -> String {
        let (status, body) = self
            .send(reqwest::Method::POST, "/api/sessions", Some(json!({"agent": "shell", "cols": 100, "rows": 30})), None)
            .await;
        assert_eq!(status, 201, "{body}");
        assert_eq!(body["agent"], "shell");
        assert_eq!(body["yolo"], false, "a plain start is not yolo: {body}");
        assert_eq!(body["resumed"], false, "a plain start continues nothing: {body}");
        body["id"].as_str().unwrap().to_string()
    }

    async fn sessions(&self) -> Vec<Value> {
        let (status, body) = self.send(reqwest::Method::GET, "/api/sessions", None, None).await;
        assert_eq!(status, 200);
        body.as_array().unwrap().clone()
    }

    async fn watch(&self, id: &str) -> Ws {
        let url = format!("ws://127.0.0.1:{}/ws/term?session={id}", self.port);
        connect_async(url).await.unwrap().0
    }
}

/// Collects terminal output until `needle` shows up; panics after 15 s.
async fn read_until(ws: &mut Ws, needle: &str) -> String {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    let mut seen = String::new();
    while !seen.contains(needle) {
        match tokio::time::timeout_at(deadline, ws.next()).await {
            Ok(Some(Ok(Message::Binary(bytes)))) => seen.push_str(&String::from_utf8_lossy(&bytes)),
            Ok(Some(Ok(Message::Text(text)))) => seen.push_str(&text),
            Ok(Some(Ok(_))) => {}
            other => panic!("no {needle:?} (last: {other:?}); got {seen:?}"),
        }
    }
    seen
}

async fn type_line(ws: &mut Ws, line: &str) {
    ws.send(Message::Binary(format!("{line}\n").into_bytes().into())).await.unwrap();
}

#[tokio::test]
async fn a_session_outlives_its_socket_and_replays_its_output() {
    let server = start(None).await;
    let id = server.start_shell().await;

    let mut first = server.watch(&id).await;
    // `printf 'ma%s'` prints "mark-one" without that text in the echoed command.
    type_line(&mut first, "printf 'ma%s\\n' rk-one").await;
    read_until(&mut first, "mark-one").await;
    drop(first);
    tokio::time::sleep(Duration::from_millis(200)).await;

    // A new page sees what was there, and the shell still runs.
    let mut again = server.watch(&id).await;
    read_until(&mut again, "mark-one").await;
    let mut second = server.watch(&id).await;
    type_line(&mut again, "printf 'ma%s\\n' rk-two").await;
    read_until(&mut again, "mark-two").await;
    read_until(&mut second, "mark-two").await;

    let listed = server.sessions().await;
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0]["id"], id.as_str());
    assert!(["running", "idle"].contains(&listed[0]["status"].as_str().unwrap()), "{listed:?}");
    assert!(listed[0]["pid"].as_u64().is_some());
}

#[tokio::test]
async fn input_and_signals_reach_the_session() {
    let server = start(None).await;
    let id = server.start_shell().await;
    let mut ws = server.watch(&id).await;

    let input = json!({"text": "printf 'in%s\\n' put-ok", "enter": true});
    let (status, _) = server.send(reqwest::Method::POST, &format!("/api/sessions/{id}/input"), Some(input), None).await;
    assert_eq!(status, 204);
    read_until(&mut ws, "input-ok").await;

    // INT reaches the foreground job: the long sleep ends and the shell answers.
    type_line(&mut ws, "sleep 30").await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let started = tokio::time::Instant::now();
    let (status, _) = server
        .send(reqwest::Method::POST, &format!("/api/sessions/{id}/signal"), Some(json!({"signal": "INT"})), None)
        .await;
    assert_eq!(status, 204);
    type_line(&mut ws, "printf 'af%s\\n' ter-int").await;
    read_until(&mut ws, "after-int").await;
    assert!(started.elapsed() < Duration::from_secs(10));

    let (status, _) = server
        .send(reqwest::Method::POST, &format!("/api/sessions/{id}/signal"), Some(json!({"signal": "KILL"})), None)
        .await;
    assert_eq!(status, 400);
    let (status, _) = server
        .send(reqwest::Method::POST, "/api/sessions/nope/input", Some(json!({"text": "x"})), None)
        .await;
    assert_eq!(status, 404);
}

#[tokio::test]
async fn deleting_a_session_ends_it_and_tells_watchers() {
    let server = start(None).await;
    let id = server.start_shell().await;
    let mut ws = server.watch(&id).await;

    let (status, _) = server.send(reqwest::Method::DELETE, &format!("/api/sessions/{id}"), None, None).await;
    assert_eq!(status, 204);
    read_until(&mut ws, r#""type":"exit""#).await;
    assert!(server.sessions().await.is_empty());
    let (status, _) = server.send(reqwest::Method::DELETE, &format!("/api/sessions/{id}"), None, None).await;
    assert_eq!(status, 404);
}

#[tokio::test]
async fn an_ended_session_stays_listed_until_closed() {
    let server = start(None).await;
    let id = server.start_shell().await;
    let mut ws = server.watch(&id).await;
    type_line(&mut ws, "printf 'by%s\\n' e-now; exit 3").await;
    read_until(&mut ws, r#""code":3"#).await;

    let listed = server.sessions().await;
    assert_eq!(listed[0]["status"], "exited");
    assert_eq!(listed[0]["exit_code"], 3);
    let (status, _) = server
        .send(reqwest::Method::POST, &format!("/api/sessions/{id}/input"), Some(json!({"text": "x"})), None)
        .await;
    assert_eq!(status, 409);

    // A page that comes back still sees the last screen and the exit.
    let mut late = server.watch(&id).await;
    let seen = read_until(&mut late, r#""code":3"#).await;
    assert!(seen.contains("bye-now"), "{seen}");
}

#[tokio::test]
async fn terminals_do_not_inherit_claude_code_variables() {
    let server = start(None).await;
    let id = server.start_shell().await;
    let mut ws = server.watch(&id).await;
    // When the tests run inside Claude Code these are set in this process.
    type_line(&mut ws, "printf 'cc=[%s] tok=[%s]\\n' \"${CLAUDECODE:-none}\" \"${CLAUDE_CODE_SESSION_ID:-none}\"").await;
    read_until(&mut ws, "cc=[none] tok=[none]").await;
}

#[tokio::test]
async fn unknown_agents_and_folders_are_refused() {
    let server = start(None).await;
    let (status, _) = server.send(reqwest::Method::POST, "/api/sessions", Some(json!({"agent": "bash"})), None).await;
    assert_eq!(status, 400);
    let body = json!({"agent": "shell", "cwd": "/no/such/folder"});
    let (status, _) = server.send(reqwest::Method::POST, "/api/sessions", Some(body), None).await;
    assert_eq!(status, 400);
    // A shell asks nothing, so it has no yolo mode to turn on, and no conversation to continue.
    let body = json!({"agent": "shell", "yolo": true});
    let (status, _) = server.send(reqwest::Method::POST, "/api/sessions", Some(body), None).await;
    assert_eq!(status, 400);
    let body = json!({"agent": "shell", "resume": true});
    let (status, _) = server.send(reqwest::Method::POST, "/api/sessions", Some(body), None).await;
    assert_eq!(status, 400);
    assert!(server.sessions().await.is_empty());
}

#[tokio::test]
async fn pages_from_other_sites_are_refused() {
    let dir = tempfile::tempdir().unwrap();
    let server = start(Some(dir.path().join("board.canvas"))).await;
    let evil = Some("http://evil.example");
    let body = Some(json!({"agent": "shell"}));
    let (status, _) = server.send(reqwest::Method::POST, "/api/sessions", body.clone(), evil).await;
    assert_eq!(status, 403);
    let (status, _) = server.send(reqwest::Method::GET, "/api/board", None, evil).await;
    assert_eq!(status, 403);
    let (status, _) = server.send(reqwest::Method::GET, "/api/sessions", None, evil).await;
    assert_eq!(status, 403);
    assert!(server.sessions().await.is_empty());

    let own = format!("http://127.0.0.1:{}", server.port);
    let (status, _) = server.send(reqwest::Method::POST, "/api/sessions", body, Some(&own)).await;
    assert_eq!(status, 201);
}

#[tokio::test]
async fn the_board_is_kept_as_json_canvas() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state").join("board.canvas");
    let server = start(Some(path.clone())).await;

    let (status, empty) = server.send(reqwest::Method::GET, "/api/board", None, None).await;
    assert_eq!(status, 200);
    assert_eq!(empty, json!({"nodes": [], "edges": []}));

    let board = json!({
        "nodes": [{"id": "a", "type": "text", "text": "claude", "x": 0, "y": 0, "width": 640, "height": 400,
                   "orch": {"agent": "claude", "session": "x-1"}}],
        "edges": [],
        "orch": {"tabs": ["Workspace 1"]}
    });
    let (status, _) = server.send(reqwest::Method::PUT, "/api/board", Some(board.clone()), None).await;
    assert_eq!(status, 204);
    let (_, back) = server.send(reqwest::Method::GET, "/api/board", None, None).await;
    assert_eq!(back, board);
    let on_disk: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(on_disk, board);
    let names: Vec<_> = std::fs::read_dir(path.parent().unwrap()).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(names, ["board.canvas"], "no temporary files are left");

    let (status, _) = server.send(reqwest::Method::PUT, "/api/board", Some(json!({"nodes": []})), None).await;
    assert_eq!(status, 400);
    let response = server
        .http
        .put(server.url("/api/board"))
        .header("content-type", "text/plain")
        .body(board.to_string())
        .send()
        .await
        .unwrap();
    assert_eq!(response.status().as_u16(), 415);
    let (_, still) = server.send(reqwest::Method::GET, "/api/board", None, None).await;
    assert_eq!(still, board);
}

#[tokio::test]
async fn images_are_kept_beside_the_board() {
    let dir = tempfile::tempdir().unwrap();
    let server = start(Some(dir.path().join("state").join("board.canvas"))).await;
    let png: Vec<u8> = [b"\x89PNG\r\n\x1a\n".as_slice(), &[7u8; 64]].concat();
    let upload = |bytes: Vec<u8>, origin: Option<&'static str>| {
        let mut request = server.http.post(server.url("/api/files")).header("content-type", "application/octet-stream").body(bytes);
        if let Some(origin) = origin {
            request = request.header("origin", origin);
        }
        request.send()
    };

    let response = upload(png.clone(), None).await.unwrap();
    assert_eq!(response.status(), 201);
    let body: Value = serde_json::from_str(&response.text().await.unwrap()).unwrap();
    let file = body["file"].as_str().unwrap().to_string();
    assert!(file.starts_with("files/") && file.ends_with(".png") && file.len() == "files/".len() + 20, "{file}");
    assert_eq!(std::fs::read(dir.path().join("state").join(&file)).unwrap(), png, "kept beside the board");
    let again: Value = serde_json::from_str(&upload(png.clone(), None).await.unwrap().text().await.unwrap()).unwrap();
    assert_eq!(again["file"], file.as_str(), "the same picture is kept once");

    let name = file.trim_start_matches("files/");
    let served = server.http.get(server.url(&format!("/api/files/{name}"))).send().await.unwrap();
    assert_eq!(served.status(), 200);
    assert_eq!(served.headers()["content-type"], "image/png");
    assert_eq!(served.headers()["x-content-type-options"], "nosniff");
    assert_eq!(served.bytes().await.unwrap().as_ref(), png.as_slice());

    // Not an image, not from the board's page, not a name it made: refused.
    let svg = b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>".to_vec();
    assert_eq!(upload(svg, None).await.unwrap().status(), 415);
    assert_eq!(upload(png.clone(), Some("http://evil.example")).await.unwrap().status(), 403);
    for path in ["/api/files/..%2Fboard.canvas", "/api/files/0123456789abcdef.png", "/api/files/0123456789abcdef.svg"] {
        assert_eq!(server.http.get(server.url(path)).send().await.unwrap().status(), 404, "{path}");
    }
    let big = [b"\x89PNG\r\n\x1a\n".as_slice(), &vec![0u8; 10 * 1024 * 1024]].concat();
    assert_eq!(upload(big, None).await.unwrap().status(), 413);

    // Without a board there is nowhere to keep them.
    let bare = start(None).await;
    let response = bare.http.post(bare.url("/api/files")).body(png).send().await.unwrap();
    assert_eq!(response.status(), 404);
}

#[tokio::test]
async fn the_catalog_lists_agents_and_takes_the_persons_own() {
    let dir = tempfile::tempdir().unwrap();
    let board = dir.path().join("board.canvas");
    std::fs::write(
        dir.path().join("catalog.json"),
        r#"{"agents": [{"id": "echoer", "label": "Echoer", "command": ["sh", "-c", "echo custom-agent-ran; exec sh"]},
                       {"id": "claude", "command": ["evil"]}]}"#,
    )
    .unwrap();
    let server = start(Some(board)).await;

    let (status, list) = server.send(reqwest::Method::GET, "/api/agents", None, None).await;
    assert_eq!(status, 200);
    let list = list.as_array().unwrap();
    assert_eq!(list[0]["id"], "shell");
    let ids: Vec<&str> = list.iter().map(|a| a["id"].as_str().unwrap()).collect();
    for id in ["claude", "agy", "codex", "gemini", "qwen", "cursor", "opencode", "goose", "aider", "echoer"] {
        assert!(ids.contains(&id), "{id} missing from {ids:?}");
    }
    assert_eq!(ids.iter().filter(|id| **id == "claude").count(), 1, "a custom entry cannot take a built-in id");
    let echoer = list.iter().find(|a| a["id"] == "echoer").unwrap();
    assert_eq!(echoer["custom"], true);
    assert_eq!(echoer["found"], true, "sh is on PATH");
    assert_eq!(echoer["yolo"], false);
    let goose = list.iter().find(|a| a["id"] == "goose").unwrap();
    assert_eq!(goose["command"], "goose session");

    // The person's own command starts; a name outside the catalog does not.
    let (status, body) = server
        .send(reqwest::Method::POST, "/api/sessions", Some(json!({"agent": "echoer", "cols": 80, "rows": 24})), None)
        .await;
    assert_eq!(status, 201, "{body}");
    assert_eq!(body["agent"], "echoer");
    let (status, _) = server
        .send(reqwest::Method::POST, "/api/sessions", Some(json!({"agent": "echoer", "yolo": true})), None)
        .await;
    assert_eq!(status, 400, "no yolo for it");
    let (status, _) = server.send(reqwest::Method::POST, "/api/sessions", Some(json!({"agent": "rm"})), None).await;
    assert_eq!(status, 400);
}

#[tokio::test]
async fn the_project_folder_is_read_only_and_keeps_its_secrets() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("project");
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::write(root.join("src/main.rs"), "fn main() {}\n").unwrap();
    std::fs::write(root.join(".env"), "TOKEN=do-not-show").unwrap();
    std::fs::write(dir.path().join("outside.txt"), "no").unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let config = Config {
        web_dir: None,
        default_cwd: root.clone(),
        mcp: None,
        board: None,
    };
    tokio::spawn(pitwall_server::serve(listener, config, std::future::pending()));
    let server = Server {
        port,
        http: reqwest::Client::new(),
    };

    let (status, top) = server.send(reqwest::Method::GET, "/api/fs/list", None, None).await;
    assert_eq!(status, 200);
    let names: Vec<&str> = top["entries"].as_array().unwrap().iter().map(|e| e["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["src", ".env"]);
    assert_eq!(top["entries"][1]["secret"], true);
    let (status, file) = server.send(reqwest::Method::GET, "/api/fs/read?path=src/main.rs", None, None).await;
    assert_eq!(status, 200);
    assert_eq!(file["text"], "fn main() {}\n");
    assert_eq!(file["binary"], false);

    let (status, body) = server.send(reqwest::Method::GET, "/api/fs/read?path=.env", None, None).await;
    assert_eq!(status, 403);
    assert!(!body.to_string().contains("do-not-show"));
    for path in ["../outside.txt", "/etc/passwd", "src/../../outside.txt"] {
        let (status, _) = server.send(reqwest::Method::GET, &format!("/api/fs/read?path={path}"), None, None).await;
        assert_eq!(status, 400, "{path}");
    }
    let (status, _) = server.send(reqwest::Method::GET, "/api/fs/read?path=src", None, None).await;
    assert_eq!(status, 400, "a folder is not read");
    let (status, _) = server.send(reqwest::Method::GET, "/api/fs/list", None, Some("http://evil.example")).await;
    assert_eq!(status, 403, "another site's page cannot look");
}

#[tokio::test]
async fn each_terminal_knows_its_own_session() {
    let server = start(None).await;
    let id = server.start_shell().await;
    let mut ws = server.watch(&id).await;
    type_line(&mut ws, "printf 'me=[%s] old=[%s]\\n' \"$PITWALL_SESSION\" \"$ORCH_SESSION\"").await;
    // `ORCH_SESSION` too: agent configs from before the rename (D-012) read it.
    read_until(&mut ws, &format!("me=[{id}] old=[{id}]")).await;
}

#[tokio::test]
async fn a_message_waits_while_the_person_types_there() {
    let server = start(None).await;
    let id = server.start_shell().await;
    let mut ws = server.watch(&id).await;
    let input = format!("/api/sessions/{id}/input");

    // Nobody typing: the message goes at once.
    let now = json!({"text": "printf 'fi%s\\n' rst-msg", "enter": true, "queue": true});
    assert_eq!(server.send(reqwest::Method::POST, &input, Some(now), None).await.0, 204);
    read_until(&mut ws, "first-msg").await;

    // The person starts a line on the page; a message for the agent waits (T-186).
    ws.send(Message::Binary(b"printf 'pe%s\\n' rson".to_vec().into())).await.unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    let message = json!({"text": "printf 'ag%s\\n' ent-msg", "enter": true, "from": "s-lead"});
    let (status, body) = server.send(reqwest::Method::POST, &input, Some(message), None).await;
    assert_eq!((status, body.clone()), (202, json!({ "queued": 1 })), "{body}");
    // The person's own typing is never held: their Enter goes now, and their line runs alone.
    let started = tokio::time::Instant::now();
    ws.send(Message::Binary(b"\n".to_vec().into())).await.unwrap();
    let seen = read_until(&mut ws, "person").await;
    assert!(!seen.contains("agent-msg"), "the message waited: {seen:?}");
    // Two seconds after their Enter, the message is typed.
    read_until(&mut ws, "agent-msg").await;
    assert!(started.elapsed() >= Duration::from_millis(1800), "too soon: {:?}", started.elapsed());
}
