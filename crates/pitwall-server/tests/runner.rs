//! Remote terminals (T-151, `docs/server-rejimi.md` §6, §7): a fake
//! `pitwall-runner` over a real WebSocket, the board over real HTTP. Root
//! (`k4`) and the members Bəşir and Ömər.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use pitwall_core::{Actor, NewTask, Role, Vault};
use pitwall_mcp::{Agents, McpConfig};
use pitwall_proto::{decode_frame, encode_frame};
use pitwall_server::{Config, Mode, Team, TeamConfig, Timing};
use serde_json::{Value, json};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};

const ROOT: &str = "root-token-0123456789-0123456789-abcdef";
const ORIGIN: &str = "https://pitwall.example.com";
const STATIC_TOKEN: &str = "static-token-00000000000000000000000000";
/// How long anything here may take before the test fails.
const WAIT: Duration = Duration::from_secs(5);

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

struct Server {
    base: String,
    port: u16,
    http: reqwest::Client,
    stop: Option<oneshot::Sender<()>>,
    task: JoinHandle<std::io::Result<()>>,
}

struct Reply {
    status: u16,
    text: String,
    body: Value,
}

fn tasks_dir(data: &Path) -> std::path::PathBuf {
    data.join("tasks")
}

/// A server-mode server on `data`, with `/mcp` on its task folder; a runner
/// has `start_wait` to start a terminal.
async fn start(data: &Path, start_wait: Duration) -> Server {
    let team = Team::open(&TeamConfig {
        public_url: ORIGIN.into(),
        data: data.to_path_buf(),
        root: "k4".into(),
        root_token: ROOT.into(),
    })
    .unwrap();
    std::fs::create_dir_all(tasks_dir(data)).unwrap();
    let mcp = McpConfig {
        vault: Arc::new(Vault::open(tasks_dir(data)).unwrap()),
        agents: Agents::parse(&format!("agents:\n  claude: {{roles: [planner], token: {STATIC_TOKEN}}}\n")).unwrap(),
        board: None,
    };
    let config = Config {
        web_dir: None,
        default_cwd: data.to_path_buf(),
        mcp: Some(mcp),
        board: Some(data.join("board.canvas")),
    };
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (stop, stopped) = oneshot::channel::<()>();
    let task = tokio::spawn(pitwall_server::serve_timed(listener, config, Mode::Team(Arc::new(team)), Timing { start_wait }, async {
        let _ = stopped.await;
    }));
    Server { base: format!("http://127.0.0.1:{port}"), port, http: reqwest::Client::new(), stop: Some(stop), task }
}

impl Server {
    async fn send(&self, method: &str, path: &str, token: &str, body: Option<Value>) -> Reply {
        let method = reqwest::Method::from_bytes(method.as_bytes()).unwrap();
        let mut request = self.http.request(method, format!("{}{path}", self.base)).bearer_auth(token);
        if let Some(body) = body {
            request = request.header("content-type", "application/json").body(body.to_string());
        }
        let response = request.send().await.unwrap();
        let status = response.status().as_u16();
        let text = response.text().await.unwrap();
        let body = serde_json::from_str(&text).unwrap_or(Value::Null);
        Reply { status, text, body }
    }

    async fn get(&self, path: &str, token: &str) -> Reply {
        self.send("GET", path, token, None).await
    }

    async fn post(&self, path: &str, token: &str, body: Value) -> Reply {
        self.send("POST", path, token, Some(body)).await
    }

    async fn delete(&self, path: &str, token: &str) -> Reply {
        self.send("DELETE", path, token, None).await
    }

    /// Root adds a member; their token.
    async fn add(&self, name: &str) -> String {
        let reply = self.post("/api/members", ROOT, json!({ "name": name })).await;
        assert_eq!(reply.status, 201, "{}", reply.text);
        reply.body["token"].as_str().unwrap().to_string()
    }

    /// The ids of the sessions `token`'s person sees, sorted.
    async fn seen(&self, token: &str) -> Vec<String> {
        let reply = self.get("/api/sessions", token).await;
        assert_eq!(reply.status, 200, "{}", reply.text);
        let mut ids: Vec<String> = reply.body.as_array().unwrap().iter().map(|s| s["id"].as_str().unwrap().to_string()).collect();
        ids.sort();
        ids
    }

    async fn session(&self, token: &str, id: &str) -> Value {
        let reply = self.get("/api/sessions", token).await;
        reply.body.as_array().unwrap().iter().find(|s| s["id"] == id).cloned().unwrap_or(Value::Null)
    }

    /// Waits until session `id`, as `token`'s person sees it, passes `check`.
    async fn wait_for(&self, token: &str, id: &str, check: impl Fn(&Value) -> bool) -> Value {
        let deadline = tokio::time::Instant::now() + WAIT;
        loop {
            let session = self.session(token, id).await;
            if check(&session) {
                return session;
            }
            assert!(tokio::time::Instant::now() < deadline, "session {id} never got there: {session}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    async fn screen(&self, token: &str, id: &str) -> Reply {
        self.get(&format!("/api/sessions/{id}/screen"), token).await
    }

    async fn input(&self, token: &str, id: &str, text: &str) -> Reply {
        self.post(&format!("/api/sessions/{id}/input"), token, json!({ "text": text })).await
    }

    /// Stops the server and waits until it has.
    async fn shut_down(mut self) {
        self.stop.take().unwrap().send(()).unwrap();
        let stopped = tokio::time::timeout(WAIT, &mut self.task).await;
        assert!(matches!(stopped, Ok(Ok(Ok(())))), "the server did not stop: {stopped:?}");
    }
}

/// What the fake runner hears.
#[derive(Debug)]
enum Heard {
    Text(Value),
    Frame(String, Vec<u8>),
    Closed(Option<u16>),
}

fn ws_request(url: String, token: Option<&str>, origin: Option<&str>) -> tokio_tungstenite::tungstenite::handshake::client::Request {
    let mut request = url.into_client_request().unwrap();
    if let Some(token) = token {
        request.headers_mut().insert("authorization", HeaderValue::from_str(&format!("Bearer {token}")).unwrap());
    }
    if let Some(origin) = origin {
        request.headers_mut().insert("origin", HeaderValue::from_str(origin).unwrap());
    }
    request
}

/// Dials `/ws/runner`: the socket, or the HTTP status it was refused with.
async fn dial(port: u16, token: Option<&str>, origin: Option<&str>) -> Result<Ws, u16> {
    match connect_async(ws_request(format!("ws://127.0.0.1:{port}/ws/runner"), token, origin)).await {
        Ok((ws, _)) => Ok(ws),
        Err(WsError::Http(response)) => Err(response.status().as_u16()),
        Err(err) => panic!("not an HTTP refusal: {err}"),
    }
}

fn hello(host: &str, os: &str, agents: &[&str], sessions: Value) -> Value {
    json!({ "t": "hello", "proto": 1, "host": host, "os": os, "home": "/home/me", "agents": agents, "sessions": sessions })
}

fn held(sid: &str, agent: &str, token: &str) -> Value {
    json!({ "sid": sid, "agent": agent, "pid": 77, "cols": 80, "rows": 24, "started_ms": 1_000, "exited": false, "code": null, "token": token })
}

struct Runner {
    ws: Ws,
}

impl Runner {
    /// A runner with `token` that said `hello` and was welcomed.
    async fn connect(port: u16, token: &str, hello: Value) -> (Runner, Value) {
        let ws = dial(port, Some(token), None).await.expect("the runner is let in");
        let mut runner = Runner { ws };
        runner.say(hello).await;
        let welcome = runner.text().await;
        assert_eq!(welcome["t"], "welcome", "{welcome}");
        (runner, welcome)
    }

    async fn say(&mut self, message: Value) {
        self.ws.send(Message::text(message.to_string())).await.unwrap();
    }

    async fn output(&mut self, sid: &str, bytes: &[u8]) {
        self.ws.send(Message::binary(encode_frame(sid, bytes))).await.unwrap();
    }

    async fn next(&mut self) -> Heard {
        loop {
            let message = tokio::time::timeout(WAIT, self.ws.next()).await.expect("the server said nothing");
            return match message {
                Some(Ok(Message::Text(text))) => Heard::Text(serde_json::from_str(&text).unwrap()),
                Some(Ok(Message::Binary(frame))) => {
                    let (sid, bytes) = decode_frame(&frame).unwrap();
                    Heard::Frame(sid.to_string(), bytes.to_vec())
                }
                Some(Ok(Message::Close(frame))) => Heard::Closed(frame.map(|f| u16::from(f.code))),
                Some(Ok(_)) => continue,
                Some(Err(_)) | None => Heard::Closed(None),
            };
        }
    }

    async fn text(&mut self) -> Value {
        match self.next().await {
            Heard::Text(value) => value,
            other => panic!("expected a message, got {other:?}"),
        }
    }

    async fn frame(&mut self) -> (String, String) {
        match self.next().await {
            Heard::Frame(sid, bytes) => (sid, String::from_utf8(bytes).unwrap()),
            other => panic!("expected terminal input, got {other:?}"),
        }
    }

    /// True if nothing comes for a moment.
    async fn quiet(&mut self) -> bool {
        loop {
            match tokio::time::timeout(Duration::from_millis(300), self.ws.next()).await {
                Err(_) => return true,
                Ok(Some(Ok(Message::Ping(_) | Message::Pong(_)))) => {}
                Ok(other) => {
                    eprintln!("heard: {other:?}");
                    return false;
                }
            }
        }
    }

    /// Takes the `Start` the server sends, and answers `Started`.
    async fn take_start(&mut self) -> Value {
        let start = self.text().await;
        assert_eq!(start["t"], "start", "{start}");
        self.say(json!({ "t": "started", "sid": start["sid"], "pid": 4242 })).await;
        start
    }
}

/// `token`'s person starts `body` on their runner, which answers `Started`:
/// the `Start` the runner got and the session the board got.
async fn start_session(server: &Server, runner: &mut Runner, token: &str, body: Value) -> (Value, Value) {
    let (reply, start) = tokio::join!(server.post("/api/sessions", token, body), runner.take_start());
    assert_eq!(reply.status, 201, "{}", reply.text);
    assert_eq!(reply.body["id"], start["sid"]);
    (start, reply.body)
}

/// A page watching session `id` as `token`'s person: the socket, or the refusal.
async fn watch(port: u16, token: &str, id: &str) -> Result<Ws, u16> {
    match connect_async(ws_request(format!("ws://127.0.0.1:{port}/ws/term?session={id}"), Some(token), None)).await {
        Ok((ws, _)) => Ok(ws),
        Err(WsError::Http(response)) => Err(response.status().as_u16()),
        Err(err) => panic!("not an HTTP refusal: {err}"),
    }
}

/// The next terminal bytes a page gets, as text.
async fn page_bytes(page: &mut Ws) -> String {
    loop {
        match tokio::time::timeout(WAIT, page.next()).await.expect("the page got nothing") {
            Some(Ok(Message::Binary(bytes))) => return String::from_utf8(bytes.to_vec()).unwrap(),
            Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
            other => panic!("expected terminal bytes, got {other:?}"),
        }
    }
}

fn env_of<'a>(start: &'a Value, name: &str) -> &'a str {
    start["env"].as_array().unwrap().iter().find(|pair| pair[0] == name).and_then(|pair| pair[1].as_str()).unwrap_or_default()
}

const APP: &str = "/home/besir/app";

#[tokio::test]
async fn a_runner_comes_in_with_its_members_token_and_without_origin() {
    let data = tempfile::tempdir().unwrap();
    let server = start(data.path(), WAIT).await;
    let besir = server.add("besir").await;

    assert_eq!(dial(server.port, None, None).await.err(), Some(401));
    assert_eq!(dial(server.port, Some("pitwall_m_not-a-member"), None).await.err(), Some(401));
    assert_eq!(dial(server.port, Some(&besir), Some(ORIGIN)).await.err(), Some(403), "a browser page is not a runner");

    // Another protocol: refused, with a reason, and closed.
    let mut old = Runner { ws: dial(server.port, Some(&besir), None).await.unwrap() };
    let mut too_new = hello("laptop", "linux", &[], json!([]));
    too_new["proto"] = json!(99);
    old.say(too_new).await;
    let refused = old.text().await;
    assert_eq!(refused["t"], "refused");
    assert!(refused["reason"].as_str().unwrap().contains("update pitwall-runner"), "{refused}");
    assert!(matches!(old.next().await, Heard::Closed(_)));

    let (mut first, welcome) = Runner::connect(server.port, &besir, hello("laptop", "linux", &["claude"], json!([]))).await;
    assert_eq!(welcome, json!({ "t": "welcome", "member": "besir", "runner": "besir/laptop" }));
    // The same computer again: the newer connection takes the place of the older.
    let (_second, _) = Runner::connect(server.port, &besir, hello("laptop", "linux", &["claude", "codex"], json!([]))).await;
    assert!(matches!(first.next().await, Heard::Closed(Some(4001))));

    let members = server.get("/api/members", ROOT).await.body;
    let besir_entry = members.as_array().unwrap().iter().find(|m| m["name"] == "besir").unwrap();
    assert_eq!(besir_entry["online"], true);
    assert_eq!(besir_entry["runners"][0]["id"], "besir/laptop");
    assert_eq!(besir_entry["runners"][0]["agents"], json!(["claude", "codex"]), "the newer hello counts");
    let root_entry = members.as_array().unwrap().iter().find(|m| m["name"] == "k4").unwrap();
    assert_eq!(root_entry["online"], false);

    // Local mode takes no runners.
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let config = Config { web_dir: None, default_cwd: data.path().to_path_buf(), mcp: None, board: None };
    tokio::spawn(pitwall_server::serve(listener, config, std::future::pending()));
    assert_eq!(dial(port, Some(&besir), None).await.err(), Some(403));
}

#[tokio::test]
async fn a_terminal_on_a_runner_shows_its_output_takes_input_and_ends() {
    let data = tempfile::tempdir().unwrap();
    let server = start(data.path(), WAIT).await;
    let besir = server.add("besir").await;

    let reply = server.post("/api/sessions", &besir, json!({ "agent": "claude", "cwd": APP })).await;
    assert_eq!(reply.status, 409, "{}", reply.text);
    assert!(reply.text.contains("runner qoşulu deyil"), "{}", reply.text);

    let (mut runner, _) = Runner::connect(server.port, &besir, hello("laptop", "linux", &["claude"], json!([]))).await;
    let reply = server.post("/api/sessions", &besir, json!({ "agent": "codex", "cwd": APP })).await;
    assert_eq!((reply.status, reply.text.as_str()), (400, "codex bu kompüterdə tapılmadı"));
    let reply = server.post("/api/sessions", &besir, json!({ "agent": "claude" })).await;
    assert_eq!(reply.status, 400, "no folder to start in: {}", reply.text);
    let agents = server.get("/api/agents", &besir).await.body;
    let found = |id: &str| agents.as_array().unwrap().iter().find(|a| a["id"] == id).unwrap()["found"].clone();
    assert_eq!((found("shell"), found("claude"), found("codex")), (json!(true), json!(true), json!(false)));

    let body = json!({ "agent": "claude", "cwd": APP, "yolo": true, "worktree": true, "name": "Bəşir-in claude 1", "cols": 100, "rows": 30 });
    let (start, info) = start_session(&server, &mut runner, &besir, body).await;
    let sid = start["sid"].as_str().unwrap().to_string();
    assert_eq!(start["agent"], "claude");
    assert_eq!(start["program"], json!({ "kind": "exec", "argv": ["claude", "--dangerously-skip-permissions"] }));
    assert_eq!((start["cwd"].as_str(), start["cols"].as_u64(), start["rows"].as_u64()), (Some(APP), Some(100), Some(30)));
    assert_eq!(start["worktree"], "pitwall/besir/besir-in-claude-1");
    assert_eq!(env_of(&start, "PITWALL_SESSION"), sid);
    assert_eq!(env_of(&start, "PITWALL_URL"), format!("{ORIGIN}/mcp"));
    assert!(env_of(&start, "PITWALL_TOKEN").starts_with("pitwall_s_"));
    assert_eq!(info["owner"], "besir");
    assert_eq!(info["runner"], "besir/laptop");
    assert_eq!(info["host"], "laptop");
    assert_eq!(info["online"], true);
    assert_eq!(info["pid"], 4242);
    assert_eq!(info["yolo"], true);

    // Output reaches a page watching; what the page types reaches the runner.
    let mut page = watch(server.port, &besir, &sid).await.unwrap();
    runner.output(&sid, b"hello from the laptop\r\n").await;
    assert_eq!(page_bytes(&mut page).await, "hello from the laptop\r\n");
    page.send(Message::binary(b"ls\r".to_vec())).await.unwrap();
    assert_eq!(runner.frame().await, (sid.clone(), "ls\r".to_string()));
    page.send(Message::text(r#"{"type":"resize","cols":120,"rows":40}"#)).await.unwrap();
    assert_eq!(runner.text().await, json!({ "t": "resize", "sid": sid, "cols": 120, "rows": 40 }));
    let reply = server.post(&format!("/api/sessions/{sid}/input"), &besir, json!({ "text": "pwd", "enter": true })).await;
    assert_eq!(reply.status, 204, "{}", reply.text);
    assert_eq!(runner.frame().await, (sid.clone(), "pwd\r".to_string()));
    let reply = server.post(&format!("/api/sessions/{sid}/signal"), &besir, json!({ "signal": "INT" })).await;
    assert_eq!(reply.status, 204, "{}", reply.text);
    assert_eq!(runner.text().await, json!({ "t": "signal", "sid": sid, "signal": "interrupt" }));
    assert_eq!(server.screen(&besir, &sid).await.body["text"], "hello from the laptop");

    // The process ends: the page hears it, the card shows it, typing is refused.
    runner.say(json!({ "t": "exit", "sid": sid, "code": 3 })).await;
    loop {
        match tokio::time::timeout(WAIT, page.next()).await.unwrap() {
            Some(Ok(Message::Text(text))) => {
                assert_eq!(serde_json::from_str::<Value>(&text).unwrap(), json!({ "type": "exit", "code": 3 }));
                break;
            }
            Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
            other => panic!("expected the exit, got {other:?}"),
        }
    }
    let session = server.wait_for(&besir, &sid, |s| s["status"] == "exited").await;
    assert_eq!(session["exit_code"], 3);
    assert_eq!(server.input(&besir, &sid, "x").await.status, 409);

    // Closing the card stops it on the runner.
    assert_eq!(server.delete(&format!("/api/sessions/{sid}"), &besir).await.status, 204);
    assert_eq!(runner.text().await, json!({ "t": "stop", "sid": sid }));
    assert!(server.seen(&besir).await.is_empty());
}

#[tokio::test]
async fn a_start_that_fails_or_takes_too_long_leaves_nothing_behind() {
    let data = tempfile::tempdir().unwrap();
    let server = start(data.path(), Duration::from_millis(400)).await;
    let besir = server.add("besir").await;
    let (mut runner, _) = Runner::connect(server.port, &besir, hello("laptop", "linux", &["claude"], json!([]))).await;

    // The runner could not start it: its error, 400.
    let (reply, ()) = tokio::join!(server.post("/api/sessions", &besir, json!({ "agent": "claude", "cwd": APP })), async {
        let start = runner.text().await;
        runner.say(json!({ "t": "failed", "sid": start["sid"], "error": "claude: not found on PATH" })).await;
    });
    assert_eq!((reply.status, reply.text.as_str()), (400, "claude: not found on PATH"));

    // No answer in time: 504; a `Started` after that is stopped at once.
    let (reply, start) = tokio::join!(server.post("/api/sessions", &besir, json!({ "agent": "shell", "cwd": APP })), runner.text());
    assert_eq!(reply.status, 504, "{}", reply.text);
    assert_eq!(start["program"], json!({ "kind": "shell" }));
    assert_eq!(start.get("worktree"), None, "no worktree unless asked");
    runner.say(json!({ "t": "started", "sid": start["sid"], "pid": 9 })).await;
    assert_eq!(runner.text().await, json!({ "t": "stop", "sid": start["sid"] }));
    assert!(server.seen(&besir).await.is_empty());

    // A worktree branch with no card name is named after the session.
    let body = json!({ "agent": "claude", "cwd": APP, "worktree": true });
    let (start, _) = start_session(&server, &mut runner, &besir, body).await;
    assert_eq!(start["worktree"], format!("pitwall/besir/{}", start["sid"].as_str().unwrap()));

    // On Windows only INT goes to a terminal.
    let (mut windows, _) = Runner::connect(server.port, &besir, hello("pc", "windows", &[], json!([]))).await;
    let (start, info) = start_session(&server, &mut windows, &besir, json!({ "agent": "shell", "cwd": "C:\\Users\\besir", "runner": "pc" })).await;
    assert_eq!(info["runner"], "besir/pc");
    let sid = start["sid"].as_str().unwrap();
    let reply = server.post(&format!("/api/sessions/{sid}/signal"), &besir, json!({ "signal": "STOP" })).await;
    assert_eq!(reply.status, 400, "{}", reply.text);
    let reply = server.post(&format!("/api/sessions/{sid}/signal"), &besir, json!({ "signal": "INT" })).await;
    assert_eq!(reply.status, 204, "{}", reply.text);
    assert_eq!(windows.text().await, json!({ "t": "signal", "sid": sid, "signal": "interrupt" }));
    assert!(runner.quiet().await, "the laptop heard none of it");
}

#[tokio::test]
async fn a_terminal_waits_for_its_runner_to_come_back() {
    let data = tempfile::tempdir().unwrap();
    let server = start(data.path(), WAIT).await;
    let besir = server.add("besir").await;
    let (mut runner, _) = Runner::connect(server.port, &besir, hello("laptop", "linux", &["claude"], json!([]))).await;
    let (start, _) = start_session(&server, &mut runner, &besir, json!({ "agent": "claude", "cwd": APP })).await;
    let kept = start["sid"].as_str().unwrap().to_string();
    let token = env_of(&start, "PITWALL_TOKEN").to_string();
    let (start, _) = start_session(&server, &mut runner, &besir, json!({ "agent": "shell", "cwd": APP })).await;
    let closed = start["sid"].as_str().unwrap().to_string();
    runner.output(&kept, b"before\r\n").await;

    runner.ws.close(None).await.unwrap();
    drop(runner);
    server.wait_for(&besir, &kept, |s| s["online"] == false).await;
    let reply = server.input(&besir, &kept, "x").await;
    assert_eq!(reply.status, 409, "{}", reply.text);
    // Closed while the runner is away: it is stopped when the runner is back.
    assert_eq!(server.delete(&format!("/api/sessions/{closed}"), &besir).await.status, 204);

    let sessions = json!([held(&kept, "claude", &token), held(&closed, "shell", "")]);
    let (mut runner, _) = Runner::connect(server.port, &besir, hello("laptop", "linux", &["claude"], sessions)).await;
    assert_eq!(runner.text().await, json!({ "t": "stop", "sid": closed }));
    // A session the server knows is bound again; nothing is replayed.
    assert!(runner.quiet().await);
    server.wait_for(&besir, &kept, |s| s["online"] == true).await;
    runner.output(&kept, b"while away\r\n").await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(server.screen(&besir, &kept).await.body["text"], "before\nwhile away");
    assert_eq!(server.input(&besir, &kept, "y").await.status, 204);
    assert_eq!(runner.frame().await, (kept.clone(), "y".to_string()));
    assert_eq!(server.seen(&besir).await, std::slice::from_ref(&kept));

    // Back without the session (the runner restarted): it has ended.
    drop(runner);
    let (_runner, _) = Runner::connect(server.port, &besir, hello("laptop", "linux", &["claude"], json!([]))).await;
    server.wait_for(&besir, &kept, |s| s["status"] == "exited").await;
}

/// Calls `/mcp` as the agent with `token`, `Host` being `host` if given.
async fn mcp(server: &Server, token: &str, host: Option<&str>, session: Option<&str>, body: Value) -> (u16, Option<String>, String) {
    let mut request = server
        .http
        .post(format!("{}/mcp", server.base))
        .bearer_auth(token)
        .header("content-type", "application/json")
        .header("accept", "application/json, text/event-stream")
        .body(body.to_string());
    if let Some(host) = host {
        request = request.header("host", host);
    }
    if let Some(session) = session {
        request = request.header("mcp-session-id", session);
    }
    let response = request.send().await.unwrap();
    let status = response.status().as_u16();
    let session = response.headers().get("mcp-session-id").map(|v| v.to_str().unwrap().to_string());
    (status, session, response.text().await.unwrap())
}

fn initialize() -> Value {
    json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": { "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "test", "version": "0" } } })
}

/// The text of tool `name` called with `args` by the agent with `token`.
async fn tool(server: &Server, token: &str, name: &str, args: Value) -> String {
    let (status, session, text) = mcp(server, token, None, None, initialize()).await;
    assert_eq!(status, 200, "{text}");
    let session = session.unwrap();
    let initialized = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
    assert_eq!(mcp(server, token, None, Some(&session), initialized).await.0, 202);
    let call = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": name, "arguments": args } });
    let (_, _, text) = mcp(server, token, None, Some(&session), call).await;
    let answer = text
        .lines()
        .filter_map(|line| line.strip_prefix("data:"))
        .filter_map(|data| serde_json::from_str::<Value>(data.trim()).ok())
        .find(|message| message["id"] == 2)
        .unwrap_or_else(|| panic!("no answer in {text}"));
    answer["result"]["content"][0]["text"].as_str().unwrap_or_default().to_string()
}

fn new_task(title: &str, owner: &str) -> NewTask {
    NewTask {
        title: title.into(),
        role: Role::Backend,
        owner: Some(owner.into()),
        files: vec![format!("{title}/**")],
        depends_on: vec![],
        phase: None,
        task: "Do it.".into(),
        criteria: vec!["works".into()],
        context: String::new(),
        workspace: None,
    }
}

#[tokio::test]
async fn a_restarted_server_takes_its_terminals_back() {
    let data = tempfile::tempdir().unwrap();
    let first = start(data.path(), WAIT).await;
    let besir = first.add("besir").await;
    let omer = first.add("omer").await;
    let (mut runner, _) = Runner::connect(first.port, &besir, hello("laptop", "linux", &["claude"], json!([]))).await;
    let (start_msg, _) = start_session(&first, &mut runner, &besir, json!({ "agent": "claude", "cwd": APP })).await;
    let sid = start_msg["sid"].as_str().unwrap().to_string();
    let token = env_of(&start_msg, "PITWALL_TOKEN").to_string();
    runner.output(&sid, b"line one\r\n").await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    first.shut_down().await;
    assert!(matches!(runner.next().await, Heard::Closed(_)), "the runner sees the server go");

    let server = start(data.path(), WAIT).await;
    let sessions = json!([held(&sid, "claude", &token)]);
    let (mut runner, _) = Runner::connect(server.port, &besir, hello("laptop", "linux", &["claude"], sessions)).await;
    assert_eq!(runner.text().await, json!({ "t": "replay", "sid": sid }));
    // What it printed while the server was down, then all it keeps: each line once.
    runner.output(&sid, b"missed\r\n").await;
    runner.output(&sid, b"line one\r\nmissed\r\n").await;
    runner.output(&sid, b"after\r\n").await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(server.screen(&besir, &sid).await.body["text"], "line one\nmissed\nafter");
    let session = server.session(&besir, &sid).await;
    assert_eq!((session["owner"].as_str(), session["online"].as_bool()), (Some("besir"), Some(true)));
    assert_eq!(server.seen(&omer).await, Vec::<String>::new(), "still Bəşir's only");

    // The kept token still names Bəşir's claude: `owner: claude` is any member's claude.
    let vault = Vault::open(tasks_dir(data.path())).unwrap();
    let planner = Actor::agent("claude", [Role::Planner]);
    let any = vault.create(&planner, new_task("any", "claude")).unwrap().meta.id;
    let omers = vault.create(&planner, new_task("omers", "claude@omer")).unwrap().meta.id;
    let text = tool(&server, &token, "claim_task", json!({ "id": any })).await;
    assert!(text.contains("claimed_by: claude@besir"), "{text}");
    let text = tool(&server, &token, "claim_task", json!({ "id": omers })).await;
    assert!(text.contains("belongs to claude@omer"), "{text}");
    // A static `agents.yaml` token still works, as root's `claude`.
    let text = tool(&server, STATIC_TOKEN, "list_tasks", json!({ "workspace": "all" })).await;
    assert!(text.contains(&any), "{text}");

    // Another member's runner cannot take that token, nor a token in another format.
    let sessions = json!([held("abc-1", "claude", &token), held("abc-2", "claude", "pitwall_m_0123456789abcdef")]);
    let (_omer_runner, _) = Runner::connect(server.port, &omer, hello("pc", "linux", &["claude"], sessions)).await;
    server.wait_for(&omer, "abc-1", |s| s["owner"] == "omer").await;
    let text = tool(&server, &token, "get_task", json!({ "id": any })).await;
    assert!(text.contains("claimed_by: claude@besir"), "{text}");
    let (status, _, _) = mcp(&server, "pitwall_m_0123456789abcdef", None, None, initialize()).await;
    assert_eq!(status, 401);

    // `/mcp` takes the public address as `Host`, and no other.
    assert_eq!(mcp(&server, &token, Some("pitwall.example.com"), None, initialize()).await.0, 200);
    assert_ne!(mcp(&server, &token, Some("evil.example"), None, initialize()).await.0, 200);

    // Closing the card ends its token.
    assert_eq!(server.delete(&format!("/api/sessions/{sid}"), &besir).await.status, 204);
    assert_eq!(mcp(&server, &token, None, None, initialize()).await.0, 401);
}

#[tokio::test]
async fn each_member_sees_their_own_and_their_mates_terminals() {
    let data = tempfile::tempdir().unwrap();
    let server = start(data.path(), WAIT).await;
    let besir = server.add("besir").await;
    let omer = server.add("omer").await;
    let ali = server.add("ali").await;
    let (mut b_runner, _) = Runner::connect(server.port, &besir, hello("laptop", "linux", &["claude"], json!([]))).await;
    let (mut o_runner, _) = Runner::connect(server.port, &omer, hello("pc", "linux", &["claude"], json!([]))).await;
    let (start, _) = start_session(&server, &mut b_runner, &besir, json!({ "agent": "claude", "cwd": APP })).await;
    let b_agent = start["sid"].as_str().unwrap().to_string();
    let (start, _) = start_session(&server, &mut b_runner, &besir, json!({ "agent": "shell", "cwd": APP })).await;
    let b_shell = start["sid"].as_str().unwrap().to_string();
    let (start, _) = start_session(&server, &mut o_runner, &omer, json!({ "agent": "claude", "cwd": "/home/omer/app" })).await;
    let o_agent = start["sid"].as_str().unwrap().to_string();
    let mut all = vec![b_agent.clone(), b_shell.clone(), o_agent.clone()];
    all.sort();
    let mut bs = vec![b_agent.clone(), b_shell.clone()];
    bs.sort();

    // Each member their own; root all.
    assert_eq!(server.seen(&besir).await, bs);
    assert_eq!(server.seen(&omer).await, std::slice::from_ref(&o_agent));
    assert_eq!(server.seen(ROOT).await, all);
    // Another's terminal is not there for them at all.
    assert_eq!(server.screen(&besir, &o_agent).await.status, 404);
    assert_eq!(server.input(&besir, &o_agent, "x").await.status, 404);
    assert_eq!(watch(server.port, &besir, &o_agent).await.err(), Some(404));

    // Root types into every agent's terminal, but not into another's shell.
    assert_eq!(server.input(ROOT, &b_agent, "from root").await.status, 204);
    assert_eq!(b_runner.frame().await, (b_agent.clone(), "from root".to_string()));
    assert_eq!(server.input(ROOT, &b_shell, "rm -rf ~").await.status, 403);
    let mut root_page = watch(server.port, ROOT, &b_shell).await.expect("root may watch it");
    root_page.send(Message::binary(b"whoami\r".to_vec())).await.unwrap();
    assert!(b_runner.quiet().await, "typing into another's shell is dropped");

    // An admin sees all and types into none.
    assert_eq!(server.post("/api/members/ali/admin", ROOT, json!({ "minutes": 10 })).await.status, 200);
    assert_eq!(server.seen(&ali).await, all);
    assert_eq!(server.screen(&ali, &o_agent).await.status, 200);
    assert_eq!(server.input(&ali, &o_agent, "x").await.status, 403);
    assert_eq!(server.delete(&format!("/api/sessions/{o_agent}"), &ali).await.status, 403);

    // Root puts Bəşir and Ömər in one workspace: they see each other's terminals, and only watch them.
    let reply = server.get("/api/board", ROOT).await;
    let mut board = reply.body;
    board["orch"]["tabs"].as_array_mut().unwrap().push(json!({ "id": "w-pair", "name": "Cüt", "members": ["besir", "omer"] }));
    assert_eq!(server.send("PUT", "/api/board", ROOT, Some(board)).await.status, 204);
    let mut seen = vec![b_agent.clone(), b_shell.clone(), o_agent.clone()];
    seen.sort();
    assert_eq!(server.seen(&besir).await, seen);
    assert_eq!(server.screen(&besir, &o_agent).await.status, 200);
    assert_eq!(server.input(&besir, &o_agent, "x").await.status, 403);
    assert_eq!(server.post(&format!("/api/sessions/{o_agent}/signal"), &besir, json!({ "signal": "INT" })).await.status, 403);
    assert_eq!(server.delete(&format!("/api/sessions/{o_agent}"), &besir).await.status, 403);
    let loop_spec = json!({ "session": o_agent, "text": "go", "trigger": { "kind": "idle" } });
    let reply = server.post("/api/loops", &besir, loop_spec).await;
    assert_eq!(reply.status, 403, "{}", reply.text);
    let mut mate_page = watch(server.port, &besir, &o_agent).await.expect("a mate may watch");
    o_runner.output(&o_agent, b"omer works\r\n").await;
    assert_eq!(page_bytes(&mut mate_page).await, "omer works\r\n");
    mate_page.send(Message::binary(b"exit\r".to_vec())).await.unwrap();
    mate_page.send(Message::text(r#"{"type":"resize","cols":10,"rows":5}"#)).await.unwrap();
    assert!(o_runner.quiet().await, "a mate's typing and resizing are dropped");

    // Ömər leaves the team: his runner is cut off, his terminals stopped.
    assert_eq!(server.delete("/api/members/omer", ROOT).await.status, 204);
    assert_eq!(o_runner.text().await, json!({ "t": "stop", "sid": o_agent }));
    assert!(matches!(o_runner.next().await, Heard::Closed(Some(4001))));
    assert_eq!(server.seen(ROOT).await, bs);
    assert_eq!(dial(server.port, Some(&omer), None).await.err(), Some(401));
}

/// A page of `token`'s person waiting for one board call: the call.
async fn page_takes_a_call(base: String, token: String) -> Option<Value> {
    let client = reqwest::Client::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
    loop {
        // A long poll: it answers once a call comes, else after 20 s.
        let poll = async { client.get(format!("{base}/api/desk")).bearer_auth(&token).send().await.unwrap().text().await.unwrap() };
        let Ok(text) = tokio::time::timeout_at(deadline, poll).await else { return None };
        let asks: Value = serde_json::from_str(&text).unwrap();
        if let Some(ask) = asks["asks"].as_array().and_then(|list| list.first()) {
            let id = ask["id"].as_u64().unwrap();
            let answer = json!({ "ok": true, "text": "seen" }).to_string();
            client
                .post(format!("{base}/api/desk/{id}"))
                .bearer_auth(&token)
                .header("content-type", "application/json")
                .body(answer)
                .send()
                .await
                .unwrap();
            return Some(ask.clone());
        }
    }
}

#[tokio::test]
async fn an_agents_board_call_goes_to_its_owners_page() {
    let data = tempfile::tempdir().unwrap();
    let server = start(data.path(), WAIT).await;
    let besir = server.add("besir").await;
    let omer = server.add("omer").await;
    let (mut runner, _) = Runner::connect(server.port, &besir, hello("laptop", "linux", &["claude"], json!([]))).await;
    let (start_msg, _) = start_session(&server, &mut runner, &besir, json!({ "agent": "claude", "cwd": APP })).await;
    let sid = start_msg["sid"].as_str().unwrap().to_string();
    let token = env_of(&start_msg, "PITWALL_TOKEN").to_string();

    // Only Ömər's page is open: Bəşir's agent hears that its board is not.
    let omer_page = tokio::spawn(page_takes_a_call(server.base.clone(), omer.clone()));
    tokio::time::sleep(Duration::from_millis(100)).await;
    let text = tool(&server, &token, "board_status", json!({})).await;
    assert!(text.contains("not open"), "{text}");

    let besir_page = tokio::spawn(page_takes_a_call(server.base.clone(), besir.clone()));
    tokio::time::sleep(Duration::from_millis(100)).await;
    let text = tool(&server, &token, "board_status", json!({})).await;
    assert_eq!(text, "seen");
    let ask = besir_page.await.unwrap().expect("Bəşir's page took it");
    assert_eq!(ask["agent"], "claude@besir");
    assert_eq!(ask["session"], json!(sid), "the token says the terminal");
    assert_eq!(omer_page.await.unwrap(), None, "Ömər's page never saw it");
}

#[tokio::test]
async fn files_and_folders_come_from_the_members_runner() {
    let data = tempfile::tempdir().unwrap();
    let server = start(data.path(), WAIT).await;
    let besir = server.add("besir").await;
    let reply = server.get("/api/fs/dirs", &besir).await;
    assert_eq!(reply.status, 409, "{}", reply.text);

    let (mut runner, _) = Runner::connect(server.port, &besir, hello("laptop", "linux", &[], json!([]))).await;
    let (reply, ()) = tokio::join!(server.get("/api/fs/dirs?path=/home/besir", &besir), async {
        let ask = runner.text().await;
        assert_eq!(ask["ask"], json!({ "kind": "dirs", "path": "/home/besir" }));
        let dirs = json!([{ "name": "app", "path": APP, "git": true }]);
        let answer = json!({ "kind": "dirs", "path": "/home/besir", "parent": "/home", "dirs": dirs, "truncated": false });
        runner.say(json!({ "t": "answer", "req": ask["req"], "answer": answer })).await;
    });
    assert_eq!(reply.status, 200, "{}", reply.text);
    assert_eq!(reply.body["dirs"][0]["git"], true);
    assert_eq!(reply.body["parent"], "/home");

    // Opening a project: the runner says whether the folder is there.
    let (reply, ()) = tokio::join!(server.post("/api/projects/open", &besir, json!({ "path": "/home/besir/nope" })), async {
        let ask = runner.text().await;
        runner.say(json!({ "t": "answer", "req": ask["req"], "answer": { "kind": "error", "message": "no such folder" } })).await;
    });
    assert_eq!(reply.status, 400, "{}", reply.text);
    let (reply, ()) = tokio::join!(server.post("/api/projects/open", &besir, json!({ "path": APP })), async {
        let ask = runner.text().await;
        let answer = json!({ "kind": "dirs", "path": APP, "parent": "/home/besir", "dirs": [], "truncated": false });
        runner.say(json!({ "t": "answer", "req": ask["req"], "answer": answer })).await;
    });
    assert_eq!(reply.status, 200, "{}", reply.text);

    // «Fayllar» lists the open project through the runner.
    let (reply, ()) = tokio::join!(server.get("/api/fs/list?path=src", &besir), async {
        let ask = runner.text().await;
        assert_eq!(ask["ask"], json!({ "kind": "list", "root": APP, "path": "src" }));
        let value = json!({ "path": "src", "entries": [{ "name": "main.rs", "dir": false }], "truncated": false });
        runner.say(json!({ "t": "answer", "req": ask["req"], "answer": { "kind": "value", "value": value } })).await;
    });
    assert_eq!(reply.status, 200, "{}", reply.text);
    assert_eq!(reply.body["entries"][0]["name"], "main.rs");
    let (reply, ()) = tokio::join!(server.get("/api/fs/read?path=../etc/passwd", &besir), async {
        let ask = runner.text().await;
        assert_eq!(ask["ask"]["kind"], "read");
        runner.say(json!({ "t": "answer", "req": ask["req"], "answer": { "kind": "error", "message": "outside the project" } })).await;
    });
    assert_eq!((reply.status, reply.text.as_str()), (400, "outside the project"));

    // A project closed with `end` stops the terminals started in it.
    let (start, _) = start_session(&server, &mut runner, &besir, json!({ "agent": "shell" })).await;
    assert_eq!(start["cwd"], APP, "the open project");
    let reply = server.delete(&format!("/api/projects?path={APP}&end=true"), &besir).await;
    assert_eq!(reply.body["ended"], 1, "{}", reply.text);
    assert_eq!(runner.text().await, json!({ "t": "stop", "sid": start["sid"] }));
}
