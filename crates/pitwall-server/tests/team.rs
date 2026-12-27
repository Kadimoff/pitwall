//! Server mode (T-149, `docs/server-rejimi.md` §2–§5, §8): logins, members,
//! and the board each person sees and saves. Root and two members, Bəşir and
//! Ömər, over real HTTP.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use pitwall_server::{Config, Mode, Team, TeamConfig};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::net::TcpListener;

const ROOT_TOKEN: &str = "root-token-0123456789-0123456789-abcdef";
const ORIGIN: &str = "https://pitwall.example.com";

struct Server {
    base: String,
    http: reqwest::Client,
    /// Shared by a server started again on the same folder (a restart).
    data: Arc<TempDir>,
    vault: bool,
    _web: TempDir,
}

struct Reply {
    status: u16,
    headers: reqwest::header::HeaderMap,
    text: String,
    body: Value,
}

impl Reply {
    fn header(&self, name: &str) -> String {
        self.headers.get(name).map(|v| v.to_str().unwrap().to_string()).unwrap_or_default()
    }
}

/// A server-mode server on its own data folder, with a page at `/`.
async fn start() -> Server {
    let data = tempfile::tempdir().unwrap();
    start_in(data).await
}

async fn start_in(data: TempDir) -> Server {
    start_with(Arc::new(data), false).await
}

/// With a vault at `data/vault/obsidian` (its tasks in `Tapşırıqlar`), as on the team server.
async fn start_with_vault() -> Server {
    start_with(Arc::new(tempfile::tempdir().unwrap()), true).await
}

async fn start_with(data: Arc<TempDir>, vault: bool) -> Server {
    let mcp = vault.then(|| {
        let tasks = data.path().join("vault/obsidian/Tapşırıqlar");
        std::fs::create_dir_all(&tasks).unwrap();
        pitwall_mcp::McpConfig {
            vault: Arc::new(pitwall_core::Vault::open(&tasks).unwrap()),
            agents: pitwall_mcp::Agents::parse("agents:\n  claude: {roles: [backend], token: test-token-000000000000000000000000000}\n").unwrap(),
            board: None,
        }
    });
    let web = tempfile::tempdir().unwrap();
    std::fs::write(web.path().join("index.html"), "<!doctype html><title>Pitwall</title>").unwrap();
    let team = Team::open(&TeamConfig {
        public_url: format!("{ORIGIN}/"),
        data: data.path().to_path_buf(),
        root: "k4".into(),
        root_token: ROOT_TOKEN.into(),
    })
    .unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let config = Config {
        web_dir: Some(web.path().to_path_buf()),
        default_cwd: data.path().to_path_buf(),
        mcp,
        board: Some(data.path().join("board.canvas")),
    };
    tokio::spawn(pitwall_server::serve_with(listener, config, Mode::Team(Arc::new(team)), std::future::pending()));
    Server { base: format!("http://127.0.0.1:{port}"), http: reqwest::Client::new(), data, vault, _web: web }
}

impl Server {
    async fn send(&self, method: &str, path: &str, token: Option<&str>, body: Option<Value>, headers: &[(&str, &str)]) -> Reply {
        let method = reqwest::Method::from_bytes(method.as_bytes()).unwrap();
        let mut request = self.http.request(method, format!("{}{path}", self.base));
        if let Some(token) = token {
            request = request.header("cookie", format!("theme=dark; pitwall={token}"));
        }
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        if let Some(body) = body {
            request = request.header("content-type", "application/json").body(body.to_string());
        }
        let response = request.send().await.unwrap();
        let status = response.status().as_u16();
        let headers = response.headers().clone();
        let text = response.text().await.unwrap();
        let body = serde_json::from_str(&text).unwrap_or(Value::Null);
        Reply { status, headers, text, body }
    }

    async fn get(&self, path: &str, token: Option<&str>) -> Reply {
        self.send("GET", path, token, None, &[]).await
    }

    async fn post(&self, path: &str, token: Option<&str>, body: Value) -> Reply {
        self.send("POST", path, token, Some(body), &[]).await
    }

    /// Root adds a member; returns their token.
    async fn add(&self, name: &str, display: &str) -> String {
        let reply = self.post("/api/members", Some(ROOT_TOKEN), json!({ "name": name, "display": display })).await;
        assert_eq!(reply.status, 201, "{}", reply.text);
        assert_eq!(reply.body["name"], name);
        reply.body["token"].as_str().unwrap().to_string()
    }

    async fn board(&self, token: &str) -> (Value, String) {
        let reply = self.get("/api/board", Some(token)).await;
        assert_eq!(reply.status, 200, "{}", reply.text);
        let etag = reply.header("etag");
        assert!(!etag.is_empty());
        (reply.body, etag)
    }

    async fn save(&self, token: &str, board: &Value, if_match: &str) -> (u16, String) {
        let reply = self.send("PUT", "/api/board", Some(token), Some(board.clone()), &[("if-match", if_match)]).await;
        (reply.status, reply.header("etag"))
    }

    fn file(&self, name: &str) -> PathBuf {
        self.data.path().join(name)
    }

    /// A new server on the same folder, as after a restart: it knows only what is on disk.
    async fn again(&self) -> Server {
        start_with(Arc::clone(&self.data), self.vault).await
    }

    fn port(&self) -> u16 {
        self.base.rsplit(':').next().unwrap().parse().unwrap()
    }

    /// Session `id` as `token`'s person sees it, or null.
    async fn session(&self, token: &str, id: &str) -> Value {
        let reply = self.get("/api/sessions", Some(token)).await;
        assert_eq!(reply.status, 200, "{}", reply.text);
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

    /// The status `/mcp` answers an `initialize` with `token`.
    async fn mcp_status(&self, token: &str) -> u16 {
        let initialize = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": { "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "test", "version": "0" } } });
        let response = self
            .http
            .post(format!("{}/mcp", self.base))
            .bearer_auth(token)
            .header("content-type", "application/json")
            .header("accept", "application/json, text/event-stream")
            .body(initialize.to_string())
            .send()
            .await
            .unwrap();
        response.status().as_u16()
    }

    /// Calls MCP tool `tool` with `token`, as an agent would: its text, or
    /// the error it gave.
    async fn mcp_tool(&self, token: &str, tool: &str, args: Value) -> Result<String, String> {
        let post = |message: Value, session: Option<String>| {
            let mut request = self
                .http
                .post(format!("{}/mcp", self.base))
                .bearer_auth(token)
                .header("content-type", "application/json")
                .header("accept", "application/json, text/event-stream");
            if let Some(session) = &session {
                request = request.header("mcp-session-id", session);
            }
            async move {
                let response = request.body(message.to_string()).send().await.unwrap();
                assert!(response.status().is_success(), "/mcp: {}", response.status());
                let id = response.headers().get("mcp-session-id").and_then(|v| v.to_str().ok()).map(str::to_string).or(session);
                let text = response.text().await.unwrap();
                let messages: Vec<Value> = text
                    .lines()
                    .filter_map(|line| line.strip_prefix("data:"))
                    .filter(|data| !data.trim().is_empty())
                    .filter_map(|data| serde_json::from_str(data).ok())
                    .chain(serde_json::from_str::<Value>(&text).ok())
                    .collect();
                (id, messages)
            }
        };
        let initialize = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": { "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "test", "version": "0" } } });
        let (session, _) = post(initialize, None).await;
        post(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }), session.clone()).await;
        let call = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": tool, "arguments": args } });
        let (_, messages) = post(call, session).await;
        let reply = messages.into_iter().find(|m| m["id"] == 2).expect("a reply to the call");
        if let Some(error) = reply.get("error") {
            return Err(error["message"].as_str().unwrap_or_default().to_string());
        }
        let text = reply["result"]["content"].as_array().unwrap().iter().filter_map(|c| c["text"].as_str()).collect::<Vec<_>>().join("\n");
        if reply["result"]["isError"] == true { Err(text) } else { Ok(text) }
    }

    /// Waits until `read_terminal {name}` as `token`'s agent shows `text`.
    async fn wait_for_screen(&self, token: &str, name: &str, text: &str) -> String {
        let deadline = tokio::time::Instant::now() + WAIT;
        loop {
            let screen = self.mcp_tool(token, "read_terminal", json!({ "name": name })).await.expect("read_terminal");
            if screen.contains(text) {
                return screen;
            }
            assert!(tokio::time::Instant::now() < deadline, "the screen never showed {text:?}: {screen}");
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    }

    /// Waits until `/mcp` answers `token` with `status`.
    async fn mcp_until(&self, token: &str, status: u16) {
        let deadline = tokio::time::Instant::now() + WAIT;
        while self.mcp_status(token).await != status {
            assert!(tokio::time::Instant::now() < deadline, "/mcp never answered {status}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// `token`'s person starts claude in `cwd` on `runner`, which answers
    /// `Started`: the session id and its MCP token.
    async fn start_on(&self, runner: &mut FakeRunner, token: &str, cwd: &str) -> (String, String) {
        let body = json!({ "agent": "claude", "cwd": cwd });
        let (start, reply) = tokio::join!(runner.take_start(), self.post("/api/sessions", Some(token), body));
        assert_eq!(reply.status, 201, "{}", reply.text);
        let env = start["env"].as_array().unwrap();
        let mcp = env.iter().find(|pair| pair[0] == "PITWALL_TOKEN").and_then(|pair| pair[1].as_str()).unwrap();
        (start["sid"].as_str().unwrap().to_string(), mcp.to_string())
    }
}

/// How long anything with a runner may take before the test fails.
const WAIT: Duration = Duration::from_secs(5);

type Ws = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

/// A `pitwall-runner` over a real WebSocket, as small as these tests need.
struct FakeRunner {
    ws: Ws,
}

/// A terminal a runner says it holds as it connects.
fn held(sid: &str, token: &str) -> Value {
    json!({ "sid": sid, "agent": "claude", "pid": 77, "cols": 80, "rows": 24, "started_ms": 1_000, "exited": false, "code": null, "token": token })
}

impl FakeRunner {
    /// Dials `/ws/runner` with `token`: the socket, or the HTTP status it was refused with.
    async fn dial(port: u16, token: &str) -> Result<Ws, u16> {
        use tokio_tungstenite::tungstenite::client::IntoClientRequest;
        let mut request = format!("ws://127.0.0.1:{port}/ws/runner").into_client_request().unwrap();
        request.headers_mut().insert("authorization", format!("Bearer {token}").parse().unwrap());
        request.headers_mut().insert("user-agent", "pitwall-runner/9.8.7-test".parse().unwrap());
        match tokio_tungstenite::connect_async(request).await {
            Ok((ws, _)) => Ok(ws),
            Err(tokio_tungstenite::tungstenite::Error::Http(response)) => Err(response.status().as_u16()),
            Err(err) => panic!("not an HTTP refusal: {err}"),
        }
    }

    /// A runner on `host` with `token`, holding `sessions`, said hello and was welcomed.
    async fn connect(port: u16, token: &str, host: &str, sessions: Value) -> FakeRunner {
        Self::connect_with(port, token, host, sessions, &[]).await
    }

    /// [`FakeRunner::connect`], saying it has `features` too.
    async fn connect_with(port: u16, token: &str, host: &str, sessions: Value, features: &[&str]) -> FakeRunner {
        let ws = Self::dial(port, token).await.expect("the runner is let in");
        let mut runner = FakeRunner { ws };
        let hello = json!({ "t": "hello", "proto": 1, "host": host, "os": "linux", "home": "/home/me", "agents": ["claude"], "sessions": sessions, "features": features });
        runner.say(hello).await;
        let welcome = runner.text().await;
        assert_eq!(welcome["t"], "welcome", "{welcome}");
        runner
    }

    async fn say(&mut self, message: Value) {
        use futures_util::SinkExt;
        self.ws.send(tokio_tungstenite::tungstenite::Message::text(message.to_string())).await.unwrap();
    }

    /// The next message; `None` once the server closed the socket.
    async fn next(&mut self) -> Option<Value> {
        use futures_util::StreamExt;
        use tokio_tungstenite::tungstenite::Message;
        loop {
            match tokio::time::timeout(WAIT, self.ws.next()).await.expect("the server said nothing") {
                Some(Ok(Message::Text(text))) => return Some(serde_json::from_str(&text).unwrap()),
                Some(Ok(Message::Close(_)) | Err(_)) | None => return None,
                Some(Ok(_)) => {}
            }
        }
    }

    async fn text(&mut self) -> Value {
        self.next().await.expect("a message, not the end")
    }

    /// True if no message comes for a moment.
    async fn quiet(&mut self) -> bool {
        use futures_util::StreamExt;
        use tokio_tungstenite::tungstenite::Message;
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

    /// Prints `bytes` on terminal `sid`'s screen.
    async fn print(&mut self, sid: &str, bytes: &[u8]) {
        use futures_util::SinkExt;
        self.ws.send(tokio_tungstenite::tungstenite::Message::binary(pitwall_proto::encode_frame(sid, bytes))).await.unwrap();
    }

    /// What is typed into the runner's terminals until `until` shows up in
    /// one: (sid, text) of that terminal.
    async fn typed(&mut self, until: &str) -> (String, String) {
        use futures_util::StreamExt;
        use tokio_tungstenite::tungstenite::Message;
        let mut seen: std::collections::BTreeMap<String, String> = Default::default();
        loop {
            match tokio::time::timeout(WAIT, self.ws.next()).await.expect("nothing was typed") {
                Some(Ok(Message::Binary(frame))) => {
                    let (sid, bytes) = pitwall_proto::decode_frame(&frame).unwrap();
                    let text = seen.entry(sid.to_string()).or_default();
                    text.push_str(&String::from_utf8_lossy(bytes));
                    if text.contains(until) {
                        return (sid.to_string(), text.clone());
                    }
                }
                Some(Ok(_)) => {}
                other => panic!("the socket ended: {other:?}"),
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

fn note(id: &str, tab: &str) -> Value {
    json!({ "id": id, "type": "text", "text": id, "x": 0, "y": 0, "width": 100, "height": 60, "orch": { "kind": "note", "tab": tab } })
}

fn ids(list: &Value) -> Vec<String> {
    list.as_array().unwrap().iter().map(|item| item["id"].as_str().unwrap().to_string()).collect()
}

/// Node ids, sorted: a save puts the saver's nodes after the others'.
fn node_ids(board: &Value) -> Vec<String> {
    let mut ids = ids(&board["nodes"]);
    ids.sort();
    ids
}

fn push(board: &mut Value, node: Value) {
    board["nodes"].as_array_mut().unwrap().push(node);
}

#[tokio::test(flavor = "multi_thread")]
async fn without_a_login_only_the_page_and_the_login_answer() {
    let server = start().await;
    assert_eq!(server.get("/api/me", None).await.status, 401);
    for path in ["/api/board", "/api/sessions", "/api/tasks", "/api/members", "/api/projects", "/ws/term?cmd=shell", "/ws/term?session=x"] {
        assert_eq!(server.get(path, None).await.status, 401, "{path}");
    }
    let page = server.get("/", None).await;
    assert_eq!(page.status, 200, "the page shows the login screen itself");
    assert!(page.text.contains("Pitwall"));

    assert_eq!(server.post("/api/login", None, json!({ "token": "pitwall_m_wrong" })).await.status, 401);
    let login = server.post("/api/login", None, json!({ "token": ROOT_TOKEN })).await;
    assert_eq!(login.status, 200, "{}", login.text);
    assert_eq!(login.body, json!({ "name": "k4", "display": "", "role": "root" }));
    assert_eq!(
        login.header("set-cookie"),
        format!("pitwall={ROOT_TOKEN}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=2592000")
    );

    let me = server.get("/api/me", Some(ROOT_TOKEN)).await;
    // `version` is the server's own: the page compares a member's runners with it (D-021).
    assert_eq!(me.body, json!({ "mode": "server", "name": "k4", "display": "", "role": "root", "admin_until": null, "version": env!("CARGO_PKG_VERSION") }));
    // A program may send the token as a bearer instead.
    let bearer = server.send("GET", "/api/me", None, None, &[("authorization", &format!("Bearer {ROOT_TOKEN}"))]).await;
    assert_eq!(bearer.body["name"], "k4");

    // Only the public URL's origin.
    let evil = server.send("GET", "/api/board", Some(ROOT_TOKEN), None, &[("origin", "https://evil.example")]).await;
    assert_eq!(evil.status, 403);
    let evil_login = server.send("POST", "/api/login", None, Some(json!({ "token": ROOT_TOKEN })), &[("origin", "http://127.0.0.1:7777")]).await;
    assert_eq!(evil_login.status, 403);
    let ours = server.send("GET", "/api/board", Some(ROOT_TOKEN), None, &[("origin", ORIGIN)]).await;
    assert_eq!(ours.status, 200);

    let logout = server.post("/api/logout", Some(ROOT_TOKEN), json!({})).await;
    assert_eq!(logout.status, 204);
    assert!(logout.header("set-cookie").starts_with("pitwall=; ") && logout.header("set-cookie").contains("Max-Age=0"));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_server_opens_no_terminal_of_its_own() {
    let server = start().await;
    let start = server.post("/api/sessions", Some(ROOT_TOKEN), json!({ "agent": "shell" })).await;
    assert_eq!(start.status, 409, "{}", start.text);
    assert!(start.text.contains("runner qoşulu deyil"), "{}", start.text);
    assert_eq!(server.get("/ws/term?cmd=shell", Some(ROOT_TOKEN)).await.status, 400);
    assert_eq!(server.get("/api/fs/list", Some(ROOT_TOKEN)).await.status, 409);
    assert_eq!(server.get("/api/fs/read?path=Cargo.toml", Some(ROOT_TOKEN)).await.status, 409);
    let sessions = server.get("/api/sessions", Some(ROOT_TOKEN)).await;
    assert_eq!((sessions.status, sessions.body), (200, json!([])));
}

#[tokio::test(flavor = "multi_thread")]
async fn root_and_admins_manage_the_members() {
    let server = start().await;
    let besir = server.add("besir", "Bəşir").await;
    let omer = server.add("omer", "Ömər").await;
    assert!(besir.starts_with("pitwall_m_") && besir != omer);

    let list = server.get("/api/members", Some(&besir)).await;
    assert_eq!(list.status, 200);
    let names: Vec<&str> = list.body.as_array().unwrap().iter().map(|m| m["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["k4", "besir", "omer"]);
    assert_eq!(list.body[1], json!({ "name": "besir", "display": "Bəşir", "role": "member", "admin_until": null, "online": false, "runners": [] }));
    assert!(!list.text.contains("token") && !list.text.contains(&besir[10..]));
    let kept = std::fs::read_to_string(server.file("team.json")).unwrap();
    assert!(!kept.contains(&besir) && !kept.contains(ROOT_TOKEN), "only hashes are kept");

    // Plain members do not manage the team.
    assert_eq!(server.post("/api/members", Some(&besir), json!({ "name": "ali" })).await.status, 403);
    assert_eq!(server.post("/api/members/omer/token", Some(&besir), json!({})).await.status, 403);
    assert_eq!(server.post("/api/members/besir/admin", Some(&besir), json!({ "minutes": 60 })).await.status, 403);
    assert_eq!(server.send("DELETE", "/api/members/omer", Some(&besir), None, &[]).await.status, 403);
    assert_eq!(server.post("/api/members", Some(ROOT_TOKEN), json!({ "name": "besir" })).await.status, 409);
    assert_eq!(server.post("/api/members", Some(ROOT_TOKEN), json!({ "name": "k4" })).await.status, 409);
    assert_eq!(server.post("/api/members", Some(ROOT_TOKEN), json!({ "name": "Bad Name" })).await.status, 400);

    // A new token: the old one stops working at once.
    let renewed = server.post("/api/members/besir/token", Some(ROOT_TOKEN), json!({})).await;
    assert_eq!(renewed.status, 200);
    let besir2 = renewed.body["token"].as_str().unwrap().to_string();
    assert_eq!(server.get("/api/me", Some(&besir)).await.status, 401);
    assert_eq!(server.get("/api/board", Some(&besir)).await.status, 401);
    assert_eq!(server.get("/api/me", Some(&besir2)).await.body["name"], "besir");

    // Ömər is admin for ten minutes: he adds members, but root's powers stay root's.
    let lent = server.post("/api/members/omer/admin", Some(ROOT_TOKEN), json!({ "minutes": 10 })).await;
    assert_eq!(lent.status, 200, "{}", lent.text);
    let me = server.get("/api/me", Some(&omer)).await.body;
    assert_eq!(me["role"], "admin");
    let until = me["admin_until"].as_u64().unwrap();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64;
    assert!(until > now + 9 * 60_000 && until <= now + 10 * 60_000 + 1_000, "{until} vs {now}");
    let ali = server.post("/api/members", Some(&omer), json!({ "name": "ali", "display": "Əli" })).await;
    assert_eq!(ali.status, 201);
    let ali = ali.body["token"].as_str().unwrap().to_string();
    assert_eq!(server.post("/api/members/besir/token", Some(&omer), json!({})).await.status, 403);
    assert_eq!(server.send("DELETE", "/api/members/ali", Some(&omer), None, &[]).await.status, 403);
    assert_eq!(server.post("/api/members/k4/admin", Some(ROOT_TOKEN), json!({ "minutes": 10 })).await.status, 400);
    // Taken back.
    assert_eq!(server.post("/api/members/omer/admin", Some(ROOT_TOKEN), json!({ "minutes": null })).await.status, 200);
    assert_eq!(server.get("/api/me", Some(&omer)).await.body["role"], "member");
    assert_eq!(server.post("/api/members", Some(&omer), json!({ "name": "veli" })).await.status, 403);

    // Root removes a member: their token stops working.
    assert_eq!(server.get("/api/me", Some(&ali)).await.status, 200);
    assert_eq!(server.send("DELETE", "/api/members/ali", Some(ROOT_TOKEN), None, &[]).await.status, 204);
    assert_eq!(server.get("/api/me", Some(&ali)).await.status, 401);
    assert_eq!(server.send("DELETE", "/api/members/ali", Some(ROOT_TOKEN), None, &[]).await.status, 404);
    assert_eq!(server.send("DELETE", "/api/members/k4", Some(ROOT_TOKEN), None, &[]).await.status, 400);

    // Each member added got a workspace of their own.
    let (board, _) = server.board(ROOT_TOKEN).await;
    let tabs = &board["orch"]["tabs"];
    assert_eq!(ids(tabs), ["ws-besir", "ws-omer", "ws-ali", "ws-k4"]);
    assert_eq!(tabs[0], json!({ "id": "ws-besir", "name": "Bəşir", "members": ["besir"] }));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_lent_admin_role_that_has_ended_is_a_member_again() {
    let data = tempfile::tempdir().unwrap();
    let (old, forever) = ("pitwall_m_old-admin-0000000000000000", "pitwall_m_forever-admin-000000000000");
    let hash = |token: &str| {
        use sha2::Digest;
        sha2::Sha256::digest(token.as_bytes()).iter().map(|b| format!("{b:02x}")).collect::<String>()
    };
    let team = json!({ "members": [
        { "name": "omer", "display": "Ömər", "role": "member", "admin_until": 1, "token_sha256": hash(old) },
        { "name": "veli", "display": "Vəli", "role": "admin", "admin_until": null, "token_sha256": hash(forever) }
    ] });
    std::fs::write(data.path().join("team.json"), team.to_string()).unwrap();
    let server = start_in(data).await;
    let omer = server.get("/api/me", Some(old)).await.body;
    assert_eq!((omer["role"].as_str(), omer["admin_until"].as_u64()), (Some("member"), None));
    assert_eq!(server.post("/api/members", Some(old), json!({ "name": "ali" })).await.status, 403);
    assert_eq!(server.get("/api/me", Some(forever)).await.body["role"], "admin", "an admin written by hand has no end");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(server.file("team.json")).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600, "team.json is made private when the server starts");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn each_member_sees_and_saves_their_own_part_of_the_board() {
    let server = start().await;
    let (root_board, _) = server.board(ROOT_TOKEN).await;
    assert_eq!(ids(&root_board["orch"]["tabs"]), ["ws-k4"], "root's workspace at the first visit");
    let besir = server.add("besir", "Bəşir").await;
    let omer = server.add("omer", "Ömər").await;

    // Bəşir sees his workspace only, and saves a note on it.
    let (mut b_view, b_etag) = server.board(&besir).await;
    assert_eq!(ids(&b_view["orch"]["tabs"]), ["ws-besir"]);
    assert_eq!(b_view["orch"]["active"], "ws-besir");
    push(&mut b_view, note("b1", "ws-besir"));
    let (status, b_etag2) = server.save(&besir, &b_view, &b_etag).await;
    assert_eq!(status, 204);
    assert_ne!(b_etag2, b_etag);

    // Ömər does not see it. His save cannot reach Bəşir's tab or change members.
    let (mut o_view, o_etag) = server.board(&omer).await;
    assert_eq!(ids(&o_view["orch"]["tabs"]), ["ws-omer"]);
    assert!(ids(&o_view["nodes"]).is_empty());
    push(&mut o_view, note("o1", "ws-omer"));
    push(&mut o_view, note("forged", "ws-besir"));
    o_view["orch"]["tabs"][0]["members"] = json!(["omer", "besir"]);
    assert_eq!(server.save(&omer, &o_view, &o_etag).await.0, 204);

    // Ömər's save does not fail Bəşir's (the version is of his view); an old version does.
    let (status, b_etag3) = server.save(&besir, &b_view, &b_etag2).await;
    assert_eq!(status, 204, "another member's save is not a conflict");
    assert_eq!(b_etag3, b_etag2, "nothing in his view changed");
    assert_eq!(server.save(&besir, &b_view, &b_etag).await.0, 412);

    // Root sees all of it, as it is: the forged note and the members change did not land.
    let (mut r_view, r_etag) = server.board(ROOT_TOKEN).await;
    assert_eq!(ids(&r_view["orch"]["tabs"]), ["ws-k4", "ws-besir", "ws-omer"]);
    assert_eq!(node_ids(&r_view), ["b1", "o1"]);
    assert_eq!(r_view["orch"]["tabs"][2]["members"], json!(["omer"]));

    // Root merges Ömər's workspace into Bəşir's, as the page does: the tab goes, its notes move.
    r_view["orch"]["tabs"] = json!([r_view["orch"]["tabs"][0].clone(), r_view["orch"]["tabs"][1].clone()]);
    for node in r_view["nodes"].as_array_mut().unwrap() {
        if node["id"] == "o1" {
            node["orch"]["tab"] = json!("ws-besir");
        }
    }
    assert_eq!(server.save(ROOT_TOKEN, &r_view, &r_etag).await.0, 204);

    // Now both see the shared tab and each other's notes, and still not root's.
    let (b_view, b_etag) = server.board(&besir).await;
    let (mut o_view, o_etag) = server.board(&omer).await;
    assert_eq!(ids(&b_view["orch"]["tabs"]), ["ws-besir"]);
    assert_eq!(b_view["orch"]["tabs"][0]["members"], json!(["besir", "omer"]));
    assert_eq!(node_ids(&b_view), ["b1", "o1"]);
    assert_eq!(o_view["nodes"], b_view["nodes"]);
    assert_eq!(o_view["orch"]["active"], "ws-besir", "his tab went: the shared one opens");

    // Ömər saves the shared tab: Bəşir sees it, root's workspace is untouched.
    push(&mut o_view, note("o2", "ws-besir"));
    assert_eq!(server.save(&omer, &o_view, &o_etag).await.0, 204);
    assert_eq!(server.save(&besir, &b_view, &b_etag).await.0, 412, "the shared tab changed under him");
    let (b_view, _) = server.board(&besir).await;
    assert_eq!(node_ids(&b_view), ["b1", "o1", "o2"]);
    let (r_view, _) = server.board(ROOT_TOKEN).await;
    assert_eq!(ids(&r_view["orch"]["tabs"]), ["ws-k4", "ws-besir"]);

    let stored: Value = serde_json::from_slice(&std::fs::read(server.file("board.canvas")).unwrap()).unwrap();
    assert_eq!(ids(&stored["nodes"]).len(), 3);
}

fn wire(id: &str, from: &str, to: &str) -> Value {
    json!({ "id": id, "fromNode": from, "toNode": to, "orch": { "kind": "wire" } })
}

fn node<'a>(board: &'a Value, id: &str) -> Option<&'a Value> {
    board["nodes"].as_array().unwrap().iter().find(|n| n["id"] == id)
}

fn edge_ids(board: &Value) -> Vec<String> {
    let mut ids = ids(&board["edges"]);
    ids.sort();
    ids
}

#[tokio::test(flavor = "multi_thread")]
async fn on_a_shared_workspace_each_person_changes_only_their_own_nodes() {
    let server = start().await;
    server.board(ROOT_TOKEN).await;
    let besir = server.add("besir", "Bəşir").await;
    let omer = server.add("omer", "Ömər").await;
    server.board(&besir).await;
    server.board(&omer).await;

    // Root shares Bəşir's workspace with Ömər.
    let (mut r_view, r_etag) = server.board(ROOT_TOKEN).await;
    for tab in r_view["orch"]["tabs"].as_array_mut().unwrap() {
        if tab["id"] == "ws-besir" {
            tab["members"] = json!(["besir", "omer"]);
        }
    }
    assert_eq!(server.save(ROOT_TOKEN, &r_view, &r_etag).await.0, 204);

    // Bəşir puts two notes there, and a forged owner does not stick.
    let (mut b_view, b_etag) = server.board(&besir).await;
    push(&mut b_view, note("b1", "ws-besir"));
    let mut b2 = note("b2", "ws-besir");
    b2["orch"]["owner"] = json!("omer");
    push(&mut b_view, b2);
    assert_eq!(server.save(&besir, &b_view, &b_etag).await.0, 204);
    let (o_view, _) = server.board(&omer).await;
    assert_eq!(node(&o_view, "b1").unwrap()["orch"]["owner"], "besir");
    assert_eq!(node(&o_view, "b2").unwrap()["orch"]["owner"], "besir", "a new node is its maker's");

    // Ömər cannot change, move or remove them; his own note and a wire from it go in.
    let (mut o_view, o_etag) = server.board(&omer).await;
    for n in o_view["nodes"].as_array_mut().unwrap() {
        if n["id"] == "b1" {
            n["text"] = json!("changed by omer");
            n["x"] = json!(500);
        }
    }
    o_view["nodes"].as_array_mut().unwrap().retain(|n| n["id"] != "b2");
    push(&mut o_view, note("o1", "ws-besir"));
    o_view["edges"] = json!([wire("w-own", "o1", "b1"), wire("w-theirs", "b1", "b2")]);
    assert_eq!(server.save(&omer, &o_view, &o_etag).await.0, 204);
    let (view, _) = server.board(&besir).await;
    assert_eq!(node_ids(&view), ["b1", "b2", "o1"], "his removal did not land");
    assert_eq!(node(&view, "b1").unwrap()["text"], "b1", "nor his change");
    assert_eq!(node(&view, "b1").unwrap()["x"], 0);
    assert_eq!(node(&view, "o1").unwrap()["orch"]["owner"], "omer");
    assert_eq!(edge_ids(&view), ["w-own"], "a wire between two of Bəşir's nodes is his to make");

    // Bəşir wires his own two, and takes away Ömər's wire to his note (one end is his).
    let (mut b_view, b_etag) = server.board(&besir).await;
    b_view["edges"] = json!([wire("w-theirs", "b1", "b2")]);
    assert_eq!(server.save(&besir, &b_view, &b_etag).await.0, 204);
    // Ömər removes the wire between Bəşir's notes: it stays.
    let (mut o_view, o_etag) = server.board(&omer).await;
    o_view["edges"] = json!([]);
    assert_eq!(server.save(&omer, &o_view, &o_etag).await.0, 204);
    let (view, _) = server.board(&besir).await;
    assert_eq!(edge_ids(&view), ["w-theirs"]);

    // Only Bəşir says who may use his card's terminal (D-020): Ömər's grant to himself does not stick.
    let (mut b_view, b_etag) = server.board(&besir).await;
    for n in b_view["nodes"].as_array_mut().unwrap() {
        if n["id"] == "b2" {
            n["orch"]["grants"] = json!(["omer"]);
        }
    }
    assert_eq!(server.save(&besir, &b_view, &b_etag).await.0, 204);
    let (mut o_view, o_etag) = server.board(&omer).await;
    for n in o_view["nodes"].as_array_mut().unwrap() {
        if n["id"] == "b1" {
            n["orch"]["grants"] = json!(["omer"]);
        }
        if n["id"] == "b2" {
            n["orch"]["grants"] = json!(["omer", "kamil"]);
        }
    }
    assert_eq!(server.save(&omer, &o_view, &o_etag).await.0, 204);
    let (view, _) = server.board(&besir).await;
    assert!(node(&view, "b1").unwrap()["orch"].get("grants").is_none());
    assert_eq!(node(&view, "b2").unwrap()["orch"]["grants"], json!(["omer"]));

    // Root may change anyone's note; it stays Bəşir's.
    let (mut r_view, r_etag) = server.board(ROOT_TOKEN).await;
    for n in r_view["nodes"].as_array_mut().unwrap() {
        if n["id"] == "b1" {
            n["text"] = json!("root's word");
            n["orch"].as_object_mut().unwrap().remove("owner");
        }
    }
    assert_eq!(server.save(ROOT_TOKEN, &r_view, &r_etag).await.0, 204);
    let (view, _) = server.board(&besir).await;
    assert_eq!(node(&view, "b1").unwrap()["text"], "root's word");
    assert_eq!(node(&view, "b1").unwrap()["orch"]["owner"], "besir", "a page that drops the owner does not change it");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_clone_needs_a_plain_address_and_the_members_runner() {
    let server = start().await;
    let besir = server.add("besir", "Bəşir").await;
    let origin = [("origin", ORIGIN)];
    let clone = |body: Value| server.send("POST", "/api/clone", Some(&besir), Some(body), &origin);
    assert_eq!(clone(json!({ "repo": "ext::sh -c touch% /tmp/x", "path": "/home/besir/x" })).await.status, 400, "no transport::");
    assert_eq!(clone(json!({ "repo": "-uhttps://x", "path": "/home/besir/x" })).await.status, 400, "no options");
    assert_eq!(clone(json!({ "repo": "https://github.com/a/b.git", "branch": "-x", "path": "/home/besir/b" })).await.status, 400);
    let away = clone(json!({ "repo": "https://github.com/a/b.git", "path": "/home/besir/b" })).await;
    assert_eq!(away.status, 409, "no runner: {}", away.text);
    assert_eq!(server.send("POST", "/api/clone", None, Some(json!({ "repo": "https://x/y", "path": "/p" })), &origin).await.status, 401);
}

#[tokio::test(flavor = "multi_thread")]
async fn only_a_runners_owner_or_root_opens_it_as_a_helper() {
    let server = start().await;
    let besir = server.add("besir", "Bəşir").await;
    let omer = server.add("omer", "Ömər").await;
    let path = "/api/runners/besir/gpu/helper";
    let origin = [("origin", ORIGIN)];
    assert_eq!(server.send("PUT", path, Some(&besir), Some(json!({ "for": ["*"] })), &origin).await.status, 204);
    assert_eq!(server.send("PUT", path, Some(&omer), Some(json!({ "for": ["omer"] })), &origin).await.status, 403, "not his computer");
    assert_eq!(server.send("PUT", path, Some(ROOT_TOKEN), Some(json!({ "for": [] })), &origin).await.status, 204);
    assert_eq!(server.send("PUT", path, Some(&besir), Some(json!({ "for": ["Not A Name"] })), &origin).await.status, 400);
    assert_eq!(server.send("PUT", path, Some(&besir), Some(json!({ "nobody": true })), &origin).await.status, 422);
    let saved = std::fs::read_to_string(server.file("team.json")).unwrap();
    assert!(!saved.contains("helpers"), "closed again: {saved}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_page_learns_cheaply_whether_its_view_changed() {
    let server = start().await;
    server.board(ROOT_TOKEN).await;
    let besir = server.add("besir", "Bəşir").await;
    let (_, b_etag) = server.board(&besir).await;

    // Nothing changed in his view: 304, no body, the same version.
    let same = server.send("GET", "/api/board", Some(&besir), None, &[("if-none-match", &b_etag)]).await;
    assert_eq!(same.status, 304);
    assert!(same.text.is_empty());
    assert_eq!(same.header("etag"), b_etag);

    // Root saves its own workspace: still nothing in his view.
    let (mut r_view, r_etag) = server.board(ROOT_TOKEN).await;
    push(&mut r_view, note("r1", "ws-k4"));
    let (status, r_etag2) = server.save(ROOT_TOKEN, &r_view, &r_etag).await;
    assert_eq!(status, 204);
    let other = server.send("GET", "/api/board", Some(&besir), None, &[("if-none-match", &b_etag)]).await;
    assert_eq!(other.status, 304, "a save outside his view is not news to him");

    // Root looks around his workspace: a camera is each page's own, not news either.
    let (mut r_view, _) = server.board(ROOT_TOKEN).await;
    r_view["orch"]["tabs"][1]["viewport"] = json!({ "x": 120, "y": -40, "zoom": 0.8 });
    let (status, r_etag3) = server.save(ROOT_TOKEN, &r_view, &r_etag2).await;
    assert_eq!(status, 204);
    assert_eq!(r_etag3, r_etag2, "a camera does not change the version");
    let camera = server.send("GET", "/api/board", Some(&besir), None, &[("if-none-match", &b_etag)]).await;
    assert_eq!(camera.status, 304, "his page need not take root's camera");

    // Root puts a note on his workspace: his page gets the new view.
    let (mut r_view, _) = server.board(ROOT_TOKEN).await;
    push(&mut r_view, note("r2", "ws-besir"));
    assert_eq!(server.save(ROOT_TOKEN, &r_view, &r_etag2).await.0, 204);
    let news = server.send("GET", "/api/board", Some(&besir), None, &[("if-none-match", &b_etag)]).await;
    assert_eq!(news.status, 200);
    assert_ne!(news.header("etag"), b_etag);
    assert_eq!(node_ids(&news.body), ["r2"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn projects_are_each_persons_own() {
    let server = start().await;
    let besir = server.add("besir", "Bəşir").await;
    let empty = server.get("/api/projects", Some(&besir)).await;
    assert_eq!(empty.body, json!({ "current": null, "projects": [] }));
    let opened = server.post("/api/projects/open", Some(&besir), json!({ "path": "C:\\Users\\besir\\app" })).await;
    assert_eq!(opened.status, 200, "{}", opened.text);
    assert_eq!(opened.body["name"], "app");
    assert_eq!(server.post("/api/projects/open", Some(&besir), json!({ "path": "app" })).await.status, 400);
    let mine = server.get("/api/projects", Some(&besir)).await.body;
    assert_eq!(mine["current"]["path"], "C:\\Users\\besir\\app");
    assert_eq!(mine["projects"].as_array().unwrap().len(), 1);
    assert_eq!(server.get("/api/projects", Some(ROOT_TOKEN)).await.body["projects"], json!([]), "root's list is root's");
    let closed = server.send("DELETE", "/api/projects?path=C%3A%5CUsers%5Cbesir%5Capp", Some(&besir), None, &[]).await;
    assert_eq!(closed.status, 200, "{}", closed.text);
    assert_eq!(closed.body, json!({ "ended": 0, "current": null }));
    assert_eq!(server.send("DELETE", "/api/projects?path=%2Fnope", Some(&besir), None, &[]).await.status, 404);
    let team: Value = serde_json::from_slice(&std::fs::read(server.file("team.json")).unwrap()).unwrap();
    assert_eq!(team["members"][0]["projects"], json!([]));
}

#[tokio::test(flavor = "multi_thread")]
async fn local_mode_has_no_login() {
    let dir = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let config = Config { web_dir: None, default_cwd: dir.path().to_path_buf(), mcp: None, board: Some(dir.path().join("board.canvas")) };
    tokio::spawn(pitwall_server::serve(listener, config, std::future::pending()));
    let http = reqwest::Client::new();
    let me: Value = serde_json::from_str(&http.get(format!("{base}/api/me")).send().await.unwrap().text().await.unwrap()).unwrap();
    assert_eq!(me, json!({ "mode": "local", "name": "local", "display": "", "role": "root", "version": env!("CARGO_PKG_VERSION") }));
    assert_eq!(http.get(format!("{base}/api/board")).send().await.unwrap().status().as_u16(), 200);
    assert_eq!(http.get(format!("{base}/api/members")).send().await.unwrap().status().as_u16(), 404);
    let login = http.post(format!("{base}/api/login")).header("content-type", "application/json").body(r#"{"token":"x"}"#).send().await.unwrap();
    assert_eq!(login.status().as_u16(), 404);
    assert!(!Path::new(&dir.path().join("team.json")).exists());
}

#[tokio::test]
async fn a_workspaces_notes_are_its_peoples_and_the_vault_zips_without_the_others() {
    let server = start_with_vault().await;
    server.board(ROOT_TOKEN).await;
    let besir = server.add("besir", "Bəşir").await;
    let omer = server.add("omer", "Ömər").await;
    server.board(&besir).await;
    server.board(&omer).await;

    // Bəşir writes on his workspace, twice; the note is added to.
    for text in ["Klon hazırdır.", "Branch: main."] {
        let added = server.post("/api/notes", Some(&besir), json!({"workspace": "ws-besir", "title": "Layihə", "text": text})).await;
        assert_eq!(added.status, 201, "{}", added.text);
        assert_eq!(added.body["file"], "Layihə.md");
    }
    let read = server.get("/api/notes?workspace=ws-besir", Some(&besir)).await;
    assert_eq!(read.status, 200, "{}", read.text);
    assert_eq!(read.body["notes"][0]["title"], "Layihə");
    assert_eq!(read.body["notes"][0]["entries"], 2);
    assert_eq!(read.body["entries"].as_array().unwrap().len(), 2);
    assert_eq!(read.body["entries"][0]["author"], "besir");
    let found = server.get("/api/notes?workspace=ws-besir&query=branch", Some(&besir)).await;
    assert_eq!(found.body["entries"].as_array().unwrap().len(), 1);
    let file = server.file("vault/obsidian/Qeydlər/ws-besir/Layihə.md");
    assert!(std::fs::read_to_string(file).unwrap().contains("Klon hazırdır."));

    // Ömər is not in it: he neither reads nor writes there. Root does; bad ids are refused.
    assert_eq!(server.get("/api/notes?workspace=ws-besir", Some(&omer)).await.status, 403);
    let forged = server.post("/api/notes", Some(&omer), json!({"workspace": "ws-besir", "title": "x", "text": "y"})).await;
    assert_eq!(forged.status, 403);
    assert_eq!(server.get("/api/notes?workspace=ws-besir", Some(ROOT_TOKEN)).await.status, 200);
    assert_eq!(server.get("/api/notes?workspace=..%2Fetc", Some(ROOT_TOKEN)).await.status, 400);
    assert_eq!(server.get("/api/notes?workspace=ws-besir", None).await.status, 401);
    let empty = server.post("/api/notes", Some(&besir), json!({"workspace": "ws-besir", "title": "x", "text": " "})).await;
    assert_eq!(empty.status, 400);

    // The brain (T-205): notes, the tasks they name, who wrote them; kept from Ömər too.
    let linked = server.post("/api/notes", Some(&besir), json!({"workspace": "ws-besir", "title": "Plan", "text": "[[Layihə]] üçün T-201."})).await;
    assert_eq!(linked.status, 201, "{}", linked.text);
    let graph = server.get("/api/notes/graph?workspace=ws-besir", Some(&besir)).await;
    assert_eq!(graph.status, 200, "{}", graph.text);
    let ids: Vec<&str> = graph.body["nodes"].as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["author:besir", "note:Layihə.md", "note:Plan.md", "task:T-201"]);
    let edges = graph.body["edges"].as_array().unwrap();
    assert!(edges.iter().any(|e| e["from"] == "note:Plan.md" && e["to"] == "note:Layihə.md" && e["kind"] == "link"), "{edges:?}");
    assert_eq!(server.get("/api/notes/graph?workspace=ws-besir", Some(&omer)).await.status, 403);
    assert_eq!(server.get("/api/notes/graph?workspace=..%2Fetc", Some(ROOT_TOKEN)).await.status, 400);

    // The vault's notes list and the zip keep Bəşir's notes from Ömər, not from Bəşir or root.
    let docs = |reply: &Reply| reply.body["notes"].as_array().unwrap().iter().map(|n| n["path"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    let note = "Qeydlər/ws-besir/Layihə.md";
    assert!(docs(&server.get("/api/docs", Some(&besir)).await).iter().any(|p| p == note));
    assert!(!docs(&server.get("/api/docs", Some(&omer)).await).iter().any(|p| p == note));
    let path = format!("/api/docs/note?path={}", "Qeydl%C9%99r/ws-besir/Layih%C9%99.md");
    assert_eq!(server.get(&path, Some(&besir)).await.status, 200);
    assert_eq!(server.get(&path, Some(&omer)).await.status, 404);

    let zip = |token: String| {
        let http = server.http.clone();
        let url = format!("{}/api/vault.zip", server.base);
        async move {
            let response = http.get(url).header("cookie", format!("pitwall={token}")).send().await.unwrap();
            assert_eq!(response.status(), 200);
            assert_eq!(response.headers()["content-type"], "application/zip");
            response.bytes().await.unwrap().to_vec()
        }
    };
    let holds = |bytes: &[u8], text: &str| bytes.windows(text.len()).any(|w| w == text.as_bytes());
    let mine = zip(besir.clone()).await;
    assert!(mine.starts_with(b"PK\x03\x04") && holds(&mine, "pitwall-vault/Qeydlər/ws-besir/Layihə.md"));
    let his = zip(omer.clone()).await;
    assert!(!holds(&his, "ws-besir") && !holds(&his, "Klon hazırdır."));
    assert!(holds(&zip(ROOT_TOKEN.to_string()).await, "Klon hazırdır."));
}

#[tokio::test]
async fn after_a_restart_only_the_runner_a_terminal_runs_on_takes_it_back() {
    let first = start_with_vault().await;
    first.board(ROOT_TOKEN).await;
    let besir = first.add("besir", "Bəşir").await;
    let omer = first.add("omer", "Ömər").await;
    let mut laptop = FakeRunner::connect(first.port(), &besir, "laptop", json!([])).await;
    let (sid, token) = first.start_on(&mut laptop, &besir, "/home/besir/app").await;
    let kept: Value = serde_json::from_str(&std::fs::read_to_string(first.file("team.json")).unwrap()).unwrap();
    assert_eq!(kept["sessions"][&sid], json!({ "owner": "besir", "runner": "besir/laptop" }), "{kept}");

    // The server restarts. Ömər's runner lists Bəşir's terminal first: it is not his.
    let server = first.again().await;
    let mut pc = FakeRunner::connect(server.port(), &omer, "pc", json!([held(&sid, &token), held("abc-1", "")])).await;
    // Only the terminal from before terminals were noted is taken in, as his; nothing of Bəşir's.
    assert_eq!(pc.text().await, json!({ "t": "replay", "sid": "abc-1" }));
    assert!(pc.quiet().await, "no replay of Bəşir's terminal");
    assert_eq!(server.session(ROOT_TOKEN, &sid).await, Value::Null);
    assert_eq!(server.session(&omer, "abc-1").await["owner"], "omer");
    assert_eq!(server.mcp_status(&token).await, 401, "its token was not taken by the wrong runner");

    // Bəşir's runner takes it back, with its token.
    let mut laptop = FakeRunner::connect(server.port(), &besir, "laptop", json!([held(&sid, &token)])).await;
    assert_eq!(laptop.text().await, json!({ "t": "replay", "sid": sid }));
    let session = server.session(&besir, &sid).await;
    assert_eq!((session["owner"].as_str(), session["runner"].as_str()), (Some("besir"), Some("besir/laptop")));
    assert_eq!(server.mcp_status(&token).await, 200);

    // The terminal ends: its token ends at once, though the card is still there.
    laptop.say(json!({ "t": "exit", "sid": sid, "code": 0 })).await;
    server.mcp_until(&token, 401).await;
    assert_eq!(server.session(&besir, &sid).await["id"], sid.as_str());

    // Another restart: the terminal taken in from before is noted now, so Bəşir's runner cannot take it.
    let third = server.again().await;
    let mut laptop = FakeRunner::connect(third.port(), &besir, "laptop", json!([held("abc-1", "")])).await;
    assert!(laptop.quiet().await, "Ömər's terminal is not replayed to Bəşir's runner");
    assert_eq!(third.session(ROOT_TOKEN, "abc-1").await, Value::Null);
    // Closing the card drops its note.
    let pc = FakeRunner::connect(third.port(), &omer, "pc", json!([held("abc-1", "")])).await;
    third.wait_for(&omer, "abc-1", |s| s["owner"] == "omer").await;
    assert_eq!(third.send("DELETE", "/api/sessions/abc-1", Some(&omer), None, &[]).await.status, 204);
    let kept: Value = serde_json::from_str(&std::fs::read_to_string(third.file("team.json")).unwrap()).unwrap();
    assert!(kept["sessions"].get("abc-1").is_none(), "{kept}");
    drop(pc);
}

#[tokio::test]
async fn a_renewed_token_cuts_the_runner_off_and_its_terminals_wait_for_the_new_one() {
    let server = start_with_vault().await;
    server.board(ROOT_TOKEN).await;
    let old = server.add("besir", "Bəşir").await;
    let mut laptop = FakeRunner::connect(server.port(), &old, "laptop", json!([])).await;
    let (sid, token) = server.start_on(&mut laptop, &old, "/home/besir/app").await;

    let renewed = server.post("/api/members/besir/token", Some(ROOT_TOKEN), json!({})).await;
    assert_eq!(renewed.status, 200, "{}", renewed.text);
    let new = renewed.body["token"].as_str().unwrap().to_string();
    assert_eq!(laptop.next().await, None, "the runner with the old token is cut off now");
    assert_eq!(FakeRunner::dial(server.port(), &old).await.err(), Some(401), "and is not let back in");
    let away = server.wait_for(&new, &sid, |s| s["online"] == false).await;
    assert_eq!(away["exit_code"], Value::Null, "the terminal is waiting, not ended");

    // With the new token the runner takes its terminal back; its MCP token still works.
    let mut laptop = FakeRunner::connect(server.port(), &new, "laptop", json!([held(&sid, &token)])).await;
    server.wait_for(&new, &sid, |s| s["online"] == true).await;
    assert!(laptop.quiet().await, "a terminal the server knows is not replayed");
    assert_eq!(server.mcp_status(&token).await, 200);
}

#[tokio::test]
async fn whoever_sees_a_card_sees_what_its_terminal_changed() {
    let server = start().await;
    server.board(ROOT_TOKEN).await;
    let besir = server.add("besir", "Bəşir").await;
    let omar = server.add("omar", "Ömər").await;
    let mut laptop = FakeRunner::connect_with(server.port(), &besir, "laptop", json!([]), &["clone", "changes"]).await;
    let (sid, _) = server.start_on(&mut laptop, &besir, "/home/besir/app").await;

    // The runner reads the terminal's folder; the server passes its answer on.
    let changes = json!({ "path": "/home/besir/app", "branch": "pitwall/besir/kart", "head": "abc1234",
        "base": { "name": "main", "ahead": 2, "behind": 0 }, "files": [], "files_truncated": false, "commits": [], "commits_own": true });
    let answer = async {
        let ask = laptop.text().await;
        assert_eq!(ask["t"], "ask", "{ask}");
        assert_eq!(ask["ask"], json!({ "kind": "changes", "sid": sid }));
        laptop.say(json!({ "t": "answer", "req": ask["req"], "answer": { "kind": "value", "value": changes } })).await;
    };
    let path = format!("/api/sessions/{sid}/changes");
    let (_, reply) = tokio::join!(answer, server.get(&path, Some(&besir)));
    assert_eq!(reply.status, 200, "{}", reply.text);
    // With the files other cards of its workspace change too: none here (T-188).
    let mut passed = changes.clone();
    passed["overlaps"] = json!([]);
    assert_eq!(reply.body, passed);

    // Root sees every card; what the runner cannot read comes back as its message.
    let answer = async {
        let ask = laptop.text().await;
        laptop.say(json!({ "t": "answer", "req": ask["req"], "answer": { "kind": "error", "message": "/x is not in a git repository" } })).await;
    };
    let (_, reply) = tokio::join!(answer, server.get(&path, Some(ROOT_TOKEN)));
    assert_eq!(reply.status, 422, "{}", reply.text);
    assert!(reply.text.contains("not in a git repository"), "{}", reply.text);

    // Ömər does not see the card: there is nothing to look at, and the runner is not asked.
    assert_eq!(server.get(&path, Some(&omar)).await.status, 404);
    assert!(laptop.quiet().await);

    // A runner from before T-171 cannot say: update it.
    drop(laptop);
    let mut old = FakeRunner::connect(server.port(), &besir, "desk", json!([])).await;
    let (old_sid, _) = server.start_on(&mut old, &besir, "/home/besir/app").await;
    let reply = server.get(&format!("/api/sessions/{old_sid}/changes"), Some(&besir)).await;
    assert_eq!(reply.status, 409, "{}", reply.text);
    assert!(reply.text.contains("pitwall-runner-i yenilə"), "{}", reply.text);
}

/// A terminal card named `name` for session `sid` in tab `tab`.
fn card(id: &str, tab: &str, name: &str, sid: &str) -> Value {
    json!({ "id": id, "type": "text", "text": name, "x": 0, "y": 0, "width": 500, "height": 300,
        "orch": { "kind": "terminal", "tab": tab, "name": name, "agent": "claude", "session": sid } })
}

#[tokio::test]
async fn an_agent_reads_what_a_card_in_its_workspace_changed() {
    let server = start_with_vault().await;
    server.board(ROOT_TOKEN).await;
    let besir = server.add("besir", "Bəşir").await;
    let omer = server.add("omer", "Ömər").await;
    server.board(&omer).await;
    let mut laptop = FakeRunner::connect_with(server.port(), &besir, "laptop", json!([]), &["clone", "changes"]).await;
    let (lead, lead_token) = server.start_on(&mut laptop, &besir, "/home/besir/app").await;
    let (worker, _) = server.start_on(&mut laptop, &besir, "/home/besir/app").await;
    let mut pc = FakeRunner::connect(server.port(), &omer, "pc", json!([])).await;
    let (hidden, _) = server.start_on(&mut pc, &omer, "/home/omer/x").await;

    // Bəşir's two cards in his workspace; Ömər's card in his.
    let (mut board, etag) = server.board(&besir).await;
    let nodes = board["nodes"].as_array_mut().unwrap();
    nodes.push(card("c-lead", "ws-besir", "Planner", &lead));
    nodes.push(card("c-worker", "ws-besir", "İşçi 1", &worker));
    assert_eq!(server.save(&besir, &board, &etag).await.0, 204);
    let (mut board, etag) = server.board(&omer).await;
    board["nodes"].as_array_mut().unwrap().push(card("c-hidden", "ws-omer", "Gizli", &hidden));
    assert_eq!(server.save(&omer, &board, &etag).await.0, 204);

    // The planner asks about its worker by name: the worker's runner is asked, no page is open.
    let changes = json!({ "path": "/home/besir/app/.pitwall/worktrees/isci-1", "branch": "pitwall/besir/isci-1", "head": "abc1234",
        "base": { "name": "main", "ahead": 1, "behind": 0 },
        "files": [{ "path": "src/lib.rs", "status": "modified", "staged": false, "added": 5, "removed": 1 }],
        "files_truncated": false, "commits": [{ "hash": "abc1234", "subject": "Kart: lib", "author": "Bəşir", "at_ms": 1 }], "commits_own": true });
    // The planner's own card changes src/lib.rs too, committed on its branch (T-188).
    let planners = json!({ "path": "/home/besir/app", "branch": "pitwall/besir/plan", "head": "def5678", "base": null,
        "files": [], "files_truncated": false, "commits": [], "commits_own": false, "branch_files": ["src/lib.rs"], "repo": null });
    let answer = async {
        let ask = laptop.text().await;
        assert_eq!(ask["ask"], json!({ "kind": "changes", "sid": worker }), "{ask}");
        laptop.say(json!({ "t": "answer", "req": ask["req"], "answer": { "kind": "value", "value": changes } })).await;
        // Then the other agent cards of the workspace are asked.
        let ask = laptop.text().await;
        assert_eq!(ask["ask"], json!({ "kind": "changes", "sid": lead }), "{ask}");
        laptop.say(json!({ "t": "answer", "req": ask["req"], "answer": { "kind": "value", "value": planners } })).await;
    };
    let (_, said) = tokio::join!(answer, server.mcp_tool(&lead_token, "card_changes", json!({ "name": " işçi 1 " })));
    let said = said.expect("the planner reads its worker's changes");
    assert!(said.starts_with("«işçi 1» · branch pitwall/besir/isci-1 (abc1234) · 1 ahead, 0 behind main"), "{said}");
    assert!(said.contains("  M src/lib.rs  +5 -1") && said.contains("Its commits since main (1):\n  abc1234 Kart: lib (Bəşir)"), "{said}");
    assert!(said.ends_with("Same files as other cards in this workspace (agree who changes what):\n  src/lib.rs — «Planner» (besir)"), "{said}");

    // A card in another workspace is not found, and its runner is not asked.
    let hidden_said = server.mcp_tool(&lead_token, "card_changes", json!({ "name": "Gizli" })).await.unwrap_err();
    assert!(hidden_said.contains("no card «Gizli»"), "{hidden_said}");
    assert!(pc.quiet().await);

    // Ömər's runner is from before T-171: his own agent is told why.
    let (mine, mine_token) = server.start_on(&mut pc, &omer, "/home/omer/x").await;
    let (mut board, etag) = server.board(&omer).await;
    board["nodes"].as_array_mut().unwrap().push(card("c-mine", "ws-omer", "Mən", &mine));
    assert_eq!(server.save(&omer, &board, &etag).await.0, 204);
    let old = server.mcp_tool(&mine_token, "card_changes", json!({ "name": "Gizli" })).await.unwrap_err();
    assert!(old.contains("too old") && old.contains("omer/pc"), "{old}");
}

#[tokio::test]
async fn with_the_page_closed_an_agent_still_sees_its_team_reads_and_messages_it() {
    let server = start_with_vault().await;
    server.board(ROOT_TOKEN).await;
    let besir = server.add("besir", "Bəşir").await;
    let omer = server.add("omer", "Ömər").await;
    server.board(&omer).await;
    let mut laptop = FakeRunner::connect(server.port(), &besir, "laptop", json!([])).await;
    let (lead, lead_token) = server.start_on(&mut laptop, &besir, "/home/besir/app").await;
    let (worker, worker_token) = server.start_on(&mut laptop, &besir, "/home/besir/app").await;
    let (loose, _) = server.start_on(&mut laptop, &besir, "/home/besir/app").await;
    let mut pc = FakeRunner::connect(server.port(), &omer, "pc", json!([])).await;
    let (hidden, _) = server.start_on(&mut pc, &omer, "/home/omer/x").await;

    // Planner leads İşçi 1 through an orchestrator; «Tək» is on its own; Ömər's card is in his tab.
    let (mut board, etag) = server.board(&besir).await;
    let nodes = board["nodes"].as_array_mut().unwrap();
    nodes.push(json!({ "id": "hub", "type": "text", "text": "Komanda", "x": 0, "y": 0, "width": 200, "height": 80, "orch": { "kind": "orchestrator", "tab": "ws-besir", "name": "Komanda" } }));
    nodes.push(card("c-lead", "ws-besir", "Planner", &lead));
    let mut worker_card = card("c-worker", "ws-besir", "İşçi 1", &worker);
    worker_card["orch"]["lead"] = json!("c-lead");
    nodes.push(worker_card);
    nodes.push(card("c-loose", "ws-besir", "Tək", &loose));
    let edges = board["edges"].as_array_mut().unwrap();
    for (id, to) in [("w1", "c-lead"), ("w2", "c-worker")] {
        edges.push(json!({ "id": id, "fromNode": "hub", "fromSide": "right", "toNode": to, "toSide": "left", "orch": { "kind": "wire" } }));
    }
    assert_eq!(server.save(&besir, &board, &etag).await.0, 204);
    let (mut board, etag) = server.board(&omer).await;
    board["nodes"].as_array_mut().unwrap().push(card("c-hidden", "ws-omer", "Gizli", &hidden));
    assert_eq!(server.save(&omer, &board, &etag).await.0, 204);

    // No page is open: the server answers board_status itself.
    let status = server.mcp_tool(&lead_token, "board_status", json!({})).await.expect("board_status without a page");
    // A fresh terminal is working until it has been quiet a while: the state is not what is checked here.
    let status = status.replace(", working", ", <state>").replace(", ready", ", <state>");
    assert!(status.starts_with("Workspace «Bəşir». You are «Planner» (claude)."), "{status}");
    assert!(status.contains("Orchestrator «Komanda» (your team):\n- «Planner» (you): claude, <state>\n- «İşçi 1»: claude, <state>, lead «Planner»"), "{status}");
    assert!(status.contains("Not wired to an orchestrator:\n- «Tək»: claude, <state>"), "{status}");
    assert!(status.contains("You may message: «İşçi 1».") && status.contains("page is closed"), "{status}");

    // It reads its worker's screen, found by name in its own tab only.
    laptop.print(&worker, b"testl\xc9\x99r ke\xc3\xa7ir\r\n").await;
    let screen = server.wait_for_screen(&lead_token, "işçi 1", "testlər keçir").await;
    assert!(screen.contains("testlər keçir"), "{screen}");
    let hidden_screen = server.mcp_tool(&lead_token, "read_terminal", json!({ "name": "Gizli" })).await.unwrap_err();
    assert!(hidden_screen.contains("no card named «Gizli»"), "{hidden_screen}");

    // The worker reports to its lead along the wire: «[İşçi 1]: …» and Enter go into the lead's terminal.
    let sent = server.mcp_tool(&worker_token, "send_message", json!({ "to": "Planner", "text": "hazırdır\nhamısı keçdi" })).await;
    assert_eq!(sent.as_deref(), Ok("Sent to «Planner»."));
    let (sid, typed) = laptop.typed("\r").await;
    assert_eq!((sid.as_str(), typed.as_str()), (lead.as_str(), "[İşçi 1]: hazırdır ⏎ hamısı keçdi\r"));

    // Not along a wire: refused, and nothing is typed.
    let refused = server.mcp_tool(&lead_token, "send_message", json!({ "to": "Tək", "text": "salam" })).await.unwrap_err();
    assert!(refused.contains("not wired to you"), "{refused}");
    assert!(laptop.quiet().await);
    // The tools that change the board wait for the page.
    let spawn = server.mcp_tool(&lead_token, "spawn_agent", json!({ "agent": "claude", "name": "x" })).await.unwrap_err();
    assert!(spawn.contains("not open in a browser"), "{spawn}");

    // In the morning Bəşir's page opens: the night's message is there for its Thread (T-179).
    let desk = server.get("/api/desk", Some(&besir)).await;
    let notes: Vec<&Value> = desk.body["asks"].as_array().unwrap().iter().filter(|a| a["tool"] == "thread_note").collect();
    assert_eq!(notes.len(), 1, "{}", desk.text);
    assert_eq!((&notes[0]["args"]["from"], &notes[0]["args"]["to"]), (&json!("İşçi 1"), &json!("Planner")));
    assert_eq!(notes[0]["args"]["text"], "hazırdır ⏎ hamısı keçdi");
    assert!(notes[0]["args"]["at"].as_u64().is_some_and(|at| at > 0));
}

#[tokio::test]
async fn a_question_asked_at_night_waits_for_the_persons_page() {
    let server = start_with_vault().await;
    server.board(ROOT_TOKEN).await;
    let besir = server.add("besir", "Bəşir").await;
    let mut laptop = FakeRunner::connect(server.port(), &besir, "laptop", json!([])).await;
    let (sid, token) = server.start_on(&mut laptop, &besir, "/home/besir/app").await;

    // Bəşir's page is closed: the agent hears at once that its question waits.
    let said = server.mcp_tool(&token, "ask_human", json!({ "question": "main-ə merge edim?", "options": ["hə", "yox"] })).await;
    assert!(said.as_deref().is_ok_and(|s| s.contains("waits for them") && s.contains("[insan]")), "{said:?}");

    // Bəşir's page, opened in the morning, gets it (another member's page never does:
    // an_agents_board_call_goes_to_its_owners_page).
    let mine = server.get("/api/desk", Some(&besir)).await;
    let asks = mine.body["asks"].as_array().unwrap();
    assert_eq!(asks.len(), 1, "{}", mine.text);
    assert_eq!(asks[0]["tool"], "ask_human");
    assert_eq!(asks[0]["args"]["question"], "main-ə merge edim?");
    assert_eq!(asks[0]["session"], json!(sid));
    let shown = server.post(&format!("/api/desk/{}", asks[0]["id"]), Some(&besir), json!({ "ok": true, "text": "shown" })).await;
    assert!(shown.status < 500, "{}", shown.text);
}

#[tokio::test]
async fn a_finished_task_notes_what_its_card_changed() {
    let server = start_with_vault().await;
    let tasks = server.data.path().join("vault/obsidian/Tapşırıqlar");
    std::fs::write(
        tasks.join("T-001.md"),
        "---\nid: T-001\ntitle: Kart\nstatus: todo\nrole: backend\nowner: \nclaimed_by: \nfiles: [\"src/**\"]\ndepends_on: []\nphase: \ncreated: 2026-12-19\nupdated: 2026-12-19\ntags: [tapşırıq]\n---\n## Tapşırıq\nKart.\n\n## Meyar\n- [ ] işləyir\n\n## Kontekst\n\n\n## Nəticə\n\n\n## Review\n\n",
    )
    .unwrap();
    let besir = server.add("besir", "Bəşir").await;
    let mut laptop = FakeRunner::connect_with(server.port(), &besir, "laptop", json!([]), &["clone", "changes"]).await;
    let (sid, token) = server.start_on(&mut laptop, &besir, "/home/besir/app").await;
    server.mcp_tool(&token, "claim_task", json!({ "id": "T-001" })).await.unwrap();

    // On finish_task the server asks the card's runner what changed and writes it under the result.
    let changes = json!({ "path": "/home/besir/app", "branch": "pitwall/besir/kart", "head": "abc1234",
        "base": { "name": "main", "ahead": 1, "behind": 0 },
        "files": [{ "path": "src/lib.rs", "status": "modified", "staged": false, "added": 3, "removed": 1 }], "files_truncated": false,
        "commits": [{ "hash": "abc1234", "subject": "Kart hazırdır", "author": "Bəşir", "at_ms": 1 }], "commits_own": true });
    let answer = async {
        let ask = laptop.text().await;
        assert_eq!(ask["ask"], json!({ "kind": "changes", "sid": sid }), "{ask}");
        laptop.say(json!({ "t": "answer", "req": ask["req"], "answer": { "kind": "value", "value": changes } })).await;
    };
    let (_, done) = tokio::join!(answer, server.mcp_tool(&token, "finish_task", json!({ "id": "T-001", "result": "Hazırdır.", "met": [1] })));
    assert!(done.is_ok(), "{done:?}");
    let note = std::fs::read_to_string(tasks.join("T-001.md")).unwrap();
    assert!(note.contains("status: review"), "{note}");
    assert!(note.contains("## Nəticə\nHazırdır.\n\n**Kartın dəyişiklikləri**"), "{note}");
    assert!(note.contains("- Branch `pitwall/besir/kart` (`abc1234`), `main`-dən 1 irəli, 0 geri"), "{note}");
    assert!(note.contains("`M src/lib.rs` +3 −1") && note.contains("  - `abc1234` Kart hazırdır"), "{note}");
    assert!(note.contains("## Review"), "the sections after Nəticə stay: {note}");
}

#[tokio::test]
async fn the_members_list_says_each_runners_version() {
    let server = start().await;
    let besir = server.add("besir", "Bəşir").await;
    let _laptop = FakeRunner::connect(server.port(), &besir, "laptop", json!([])).await;
    let list = server.get("/api/members", Some(ROOT_TOKEN)).await;
    let besir_row = list.body.as_array().unwrap().iter().find(|m| m["name"] == "besir").unwrap();
    assert_eq!(besir_row["runners"][0]["version"], "9.8.7-test", "from its User-Agent: {}", list.text);
}

#[tokio::test]
async fn only_root_and_admins_cancel_a_task() {
    let server = start_with_vault().await;
    let tasks = server.data.path().join("vault/obsidian/Tapşırıqlar");
    std::fs::write(
        tasks.join("T-001.md"),
        "---\nid: T-001\ntitle: Köhnə\nstatus: todo\nrole: backend\nowner: \nclaimed_by: \nfiles: [\"src/**\"]\ndepends_on: []\nphase: \ncreated: 2026-12-19\nupdated: 2026-12-19\ntags: [tapşırıq]\n---\n## Tapşırıq\nKöhnə.\n\n## Meyar\n- [ ] işləyir\n\n## Kontekst\n\n\n## Nəticə\n\n\n## Review\n\n",
    )
    .unwrap();
    let besir = server.add("besir", "Bəşir").await;
    let body = json!({ "reason": "artıq lazım deyil" });
    let page = [("origin", ORIGIN)];
    let refused = server.send("POST", "/api/tasks/T-001/cancel", Some(&besir), Some(body.clone()), &page).await;
    assert_eq!(refused.status, 403, "{}", refused.text);
    assert!(std::fs::read_to_string(tasks.join("T-001.md")).unwrap().contains("status: todo"));

    let done = server.send("POST", "/api/tasks/T-001/cancel", Some(ROOT_TOKEN), Some(body), &page).await;
    assert_eq!(done.status, 200, "{}", done.text);
    assert_eq!(done.body["status"], "cancelled");
}

#[tokio::test]
async fn on_the_team_server_an_agents_approval_waits_for_root_or_an_admin() {
    let server = start_with_vault().await;
    let tasks = server.data.path().join("vault/obsidian/Tapşırıqlar");
    std::fs::write(
        tasks.join("T-001.md"),
        "---\nid: T-001\ntitle: Bəşirin işi\nstatus: review\nrole: backend\nowner: \nclaimed_by: claude@besir\nfiles: [\"src/**\"]\ndepends_on: []\nphase: \ncreated: 2026-12-19\nupdated: 2026-12-19\ntags: [tapşırıq]\n---\n## Tapşırıq\nİş.\n\n## Meyar\n- [x] işləyir\n\n## Kontekst\n\n\n## Nəticə\nHazırdır.\n\n## Review\n\n",
    )
    .unwrap();
    let besir = server.add("besir", "Bəşir").await;
    // Root's own claude reviews Bəşir's claude's work: it may, but its approval is a check, not the last word.
    let mut desk = FakeRunner::connect(server.port(), ROOT_TOKEN, "desk", json!([])).await;
    let (_, token) = server.start_on(&mut desk, ROOT_TOKEN, "/home/k4/app").await;
    let checked = server.mcp_tool(&token, "review_task", json!({ "id": "T-001", "verdict": "approve", "note": "testlər keçir" })).await.unwrap();
    assert!(checked.starts_with("T-001 review backend claude@besir"), "{checked}");
    assert!(checked.contains("the last word is a person's"), "{checked}");
    let note = std::fs::read_to_string(tasks.join("T-001.md")).unwrap();
    assert!(note.contains("status: review") && note.contains("reviewed_by: claude"), "{note}");
    assert!(note.contains("claude: yoxladı, qəbulu insanındır — testlər keçir"), "{note}");
    let listed = server.get("/api/tasks", Some(ROOT_TOKEN)).await;
    assert_eq!(listed.body["tasks"][0]["reviewed_by"], "claude", "{}", listed.text);

    // A member cannot give the last word from the page; root can.
    let page = [("origin", ORIGIN)];
    let approve = json!({ "verdict": "approve" });
    let refused = server.send("POST", "/api/tasks/T-001/review", Some(&besir), Some(approve.clone()), &page).await;
    assert_eq!(refused.status, 403, "{}", refused.text);
    let done = server.send("POST", "/api/tasks/T-001/review", Some(ROOT_TOKEN), Some(approve), &page).await;
    assert_eq!(done.status, 200, "{}", done.text);
    assert_eq!(done.body["status"], "done");
}

#[tokio::test(flavor = "multi_thread")]
async fn another_members_agents_are_limited_and_a_quiet_card_takes_none_of_their_messages() {
    let server = start_with_vault().await;
    server.board(ROOT_TOKEN).await;
    let besir = server.add("besir", "Bəşir").await;
    server.board(&besir).await;
    let mut desk = FakeRunner::connect(server.port(), ROOT_TOKEN, "desk", json!([])).await;
    let (k, k_token) = server.start_on(&mut desk, ROOT_TOKEN, "/home/k4/app").await;
    let mut laptop = FakeRunner::connect(server.port(), &besir, "laptop", json!([])).await;
    let (b, b_token) = server.start_on(&mut laptop, &besir, "/home/besir/app").await;
    let (b2, _) = server.start_on(&mut laptop, &besir, "/home/besir/app").await;

    // k4 shares his workspace with Bəşir; one orchestrator is wired to all three agents.
    let (mut board, etag) = server.board(ROOT_TOKEN).await;
    board["orch"]["tabs"][0]["members"] = json!(["k4", "besir"]);
    let nodes = board["nodes"].as_array_mut().unwrap();
    nodes.push(json!({ "id": "hub", "type": "text", "text": "Komanda", "x": 0, "y": 0, "width": 200, "height": 80, "orch": { "kind": "orchestrator", "tab": "ws-k4", "name": "Komanda" } }));
    nodes.push(card("c-k", "ws-k4", "K4 claude", &k));
    nodes.push(card("c-b", "ws-k4", "Bəşir claude", &b));
    nodes.push(card("c-b2", "ws-k4", "Bəşir köməkçi", &b2));
    let edges = board["edges"].as_array_mut().unwrap();
    for (id, to) in [("w1", "c-k"), ("w2", "c-b"), ("w3", "c-b2")] {
        edges.push(json!({ "id": id, "fromNode": "hub", "fromSide": "right", "toNode": to, "toSide": "left", "orch": { "kind": "wire" } }));
    }
    assert_eq!(server.save(ROOT_TOKEN, &board, &etag).await.0, 204);

    // Bəşir's agent writes to k4's agent from Bəşir's page: 30 an hour, then 429 (T-187).
    let input = format!("/api/sessions/{k}/input");
    for n in 0..30 {
        let reply = server.send("POST", &input, Some(&besir), Some(json!({ "text": format!("[Bəşir claude]: {n}"), "from": b })), &[]).await;
        assert_eq!(reply.status, 204, "message {n}: {}", reply.text);
    }
    let over = server.send("POST", &input, Some(&besir), Some(json!({ "text": "[Bəşir claude]: 31", "from": b })), &[]).await;
    assert_eq!(over.status, 429, "{}", over.text);
    assert!(over.text.contains("«K4 claude»") && over.text.contains("30 messages in the last hour"), "{}", over.text);
    // Without a page the same count holds.
    let pageless = server.mcp_tool(&b_token, "send_message", json!({ "to": "K4 claude", "text": "salam" })).await.unwrap_err();
    assert!(pageless.contains("30 messages in the last hour"), "{pageless}");

    // «Mesaj qəbul etmirəm» is the owner's alone: Bəşir cannot turn it on for k4's card.
    let (mut b_view, b_etag) = server.board(&besir).await;
    let quiet_on = |view: &mut Value, id: &str, on: bool| {
        let node = view["nodes"].as_array_mut().unwrap().iter_mut().find(|n| n["id"] == id).unwrap();
        node["orch"]["quiet"] = json!(on);
    };
    quiet_on(&mut b_view, "c-k", true);
    quiet_on(&mut b_view, "c-b", true);
    assert_eq!(server.save(&besir, &b_view, &b_etag).await.0, 204);
    let stored: Value = serde_json::from_str(&std::fs::read_to_string(server.file("board.canvas")).unwrap()).unwrap();
    let quiet_of = |board: &Value, id: &str| board["nodes"].as_array().unwrap().iter().find(|n| n["id"] == id).unwrap()["orch"].get("quiet").cloned();
    assert_eq!(quiet_of(&stored, "c-k"), None, "Bəşir may not change k4's card");
    assert_eq!(quiet_of(&stored, "c-b"), Some(json!(true)), "his own he may");
    // Nor can root turn Bəşir's off.
    let (mut root_view, root_etag) = server.board(ROOT_TOKEN).await;
    quiet_on(&mut root_view, "c-b", false);
    assert_eq!(server.save(ROOT_TOKEN, &root_view, &root_etag).await.0, 204);
    let stored: Value = serde_json::from_str(&std::fs::read_to_string(server.file("board.canvas")).unwrap()).unwrap();
    assert_eq!(quiet_of(&stored, "c-b"), Some(json!(true)), "root may not change Bəşir's card");

    // Bəşir's card takes no message from root's agent, with a page or without.
    let refused = server.send("POST", &format!("/api/sessions/{b}/input"), Some(ROOT_TOKEN), Some(json!({ "text": "[K4 claude]: salam", "from": k })), &[]).await;
    assert_eq!(refused.status, 403, "{}", refused.text);
    assert!(refused.text.contains("«Bəşir claude» takes no messages from other people's agents"), "{}", refused.text);
    let refused = server.mcp_tool(&k_token, "send_message", json!({ "to": "Bəşir claude", "text": "salam" })).await.unwrap_err();
    assert!(refused.contains("takes no messages"), "{refused}");
    // Bəşir's own agent still writes to it.
    let own = server.send("POST", &format!("/api/sessions/{b}/input"), Some(&besir), Some(json!({ "text": "[Bəşir köməkçi]: hazır", "from": b2 })), &[]).await;
    assert_eq!(own.status, 204, "{}", own.text);
    // Root typing by hand is not an agent's message.
    assert_eq!(server.send("POST", &format!("/api/sessions/{b}/input"), Some(ROOT_TOKEN), Some(json!({ "text": "ls" })), &[]).await.status, 204);
}


#[tokio::test]
async fn a_cards_changes_name_the_other_cards_of_its_workspace_that_change_the_same_files() {
    let server = start_with_vault().await;
    server.board(ROOT_TOKEN).await;
    let besir = server.add("besir", "Bəşir").await;
    let omer = server.add("omer", "Ömər").await;
    server.board(&besir).await;
    server.board(&omer).await;
    let mut laptop = FakeRunner::connect_with(server.port(), &besir, "laptop", json!([]), &["clone", "changes"]).await;
    let (a, _) = server.start_on(&mut laptop, &besir, "/home/besir/app").await;
    let (b, _) = server.start_on(&mut laptop, &besir, "/home/besir/app").await;
    let (e, _) = server.start_on(&mut laptop, &besir, "/home/besir/other").await;
    let mut pc = FakeRunner::connect_with(server.port(), &omer, "pc", json!([]), &["clone", "changes"]).await;
    let (d, _) = server.start_on(&mut pc, &omer, "/home/omer/app").await;

    let (mut board, etag) = server.board(&besir).await;
    let nodes = board["nodes"].as_array_mut().unwrap();
    nodes.push(card("c-a", "ws-besir", "Backend", &a));
    nodes.push(card("c-b", "ws-besir", "Frontend", &b));
    nodes.push(card("c-e", "ws-besir", "Başqa repo", &e));
    assert_eq!(server.save(&besir, &board, &etag).await.0, 204);
    let (mut board, etag) = server.board(&omer).await;
    board["nodes"].as_array_mut().unwrap().push(card("c-d", "ws-omer", "Ömərin kartı", &d));
    assert_eq!(server.save(&omer, &board, &etag).await.0, 204);

    let value = |files: &[&str], branch: Option<&[&str]>, repo: Option<&str>| {
        let mut v = json!({ "path": "/x", "branch": "b", "head": "abc1234", "base": null, "files_truncated": false, "commits": [], "commits_own": false,
            "files": files.iter().map(|p| json!({ "path": p, "status": "modified", "staged": false, "added": 1, "removed": 0 })).collect::<Vec<_>>() });
        // An older runner says neither `branch_files` nor `repo`.
        if let Some(branch) = branch {
            v["branch_files"] = json!(branch);
            v["repo"] = json!(repo);
        }
        v
    };
    let own = value(&["src/api.rs", "README.md"], Some(&["src/db.rs"]), Some("kadimoff/nervis"));
    let theirs = value(&["src/db.rs", "src/api.rs"], None, None);
    let other_repo = value(&["README.md"], Some(&[]), Some("kadimoff/other"));
    let answers = |sid: &str| -> Value {
        if sid == a { own.clone() } else if sid == b { theirs.clone() } else if sid == e { other_repo.clone() } else { panic!("asked about {sid}") }
    };
    async fn answer_asks(runner: &mut FakeRunner, n: usize, answers: &impl Fn(&str) -> Value) -> Vec<String> {
        let mut asked = Vec::new();
        for _ in 0..n {
            let ask = runner.text().await;
            let sid = ask["ask"]["sid"].as_str().unwrap().to_string();
            runner.say(json!({ "t": "answer", "req": ask["req"], "answer": { "kind": "value", "value": answers(&sid) } })).await;
            asked.push(sid);
        }
        asked.sort();
        asked
    }

    // Bəşir opens Backend's changes: its own runner reads it, then Frontend and «Başqa repo» are asked.
    let path = format!("/api/sessions/{a}/changes");
    let (asked, reply) = tokio::join!(answer_asks(&mut laptop, 3, &answers), server.get(&path, Some(&besir)));
    assert_eq!(reply.status, 200, "{}", reply.text);
    let mut want = vec![a.clone(), b.clone(), e.clone()];
    want.sort();
    assert_eq!(asked, want);
    assert_eq!(
        reply.body["overlaps"],
        json!([
            { "path": "src/api.rs", "others": [{ "card": "Frontend", "owner": "besir" }] },
            { "path": "src/db.rs", "others": [{ "card": "Frontend", "owner": "besir" }] },
        ]),
        "a file not committed and one committed on its branch; README.md is another repo's, Ömər's card another tab's"
    );
    assert_eq!(reply.body["branch_files"], json!(["src/db.rs"]));

    // The panel asks again five seconds later: only Backend's own runner question goes, the others come from the cache.
    let (asked, again) = tokio::join!(answer_asks(&mut laptop, 1, &answers), server.get(&path, Some(&besir)));
    assert_eq!(asked, std::slice::from_ref(&a));
    assert_eq!(again.body["overlaps"], reply.body["overlaps"]);
    assert!(laptop.quiet().await, "no question for the other cards within the cache's time");
    assert!(pc.quiet().await, "a card of another workspace is not asked");
}

#[tokio::test]
async fn what_is_done_to_someone_elses_terminal_is_written_down_but_never_what_was_typed() {
    use futures_util::SinkExt;
    use tokio_tungstenite::tungstenite::Message;
    let server = start_with_vault().await;
    server.board(ROOT_TOKEN).await;
    let besir = server.add("besir", "Bəşir").await;
    let omer = server.add("omer", "Ömər").await;
    server.board(&besir).await;
    let mut desk = FakeRunner::connect(server.port(), ROOT_TOKEN, "desk", json!([])).await;
    let (k, _) = server.start_on(&mut desk, ROOT_TOKEN, "/home/k4/app").await;
    let mut laptop = FakeRunner::connect(server.port(), &besir, "laptop", json!([])).await;
    let (b, _) = server.start_on(&mut laptop, &besir, "/home/besir/app").await;

    let (mut board, etag) = server.board(ROOT_TOKEN).await;
    board["orch"]["tabs"][0]["members"] = json!(["k4", "besir", "omer"]);
    let nodes = board["nodes"].as_array_mut().unwrap();
    nodes.push(json!({ "id": "hub", "type": "text", "text": "Komanda", "x": 0, "y": 0, "width": 200, "height": 80, "orch": { "kind": "orchestrator", "tab": "ws-k4", "name": "Komanda" } }));
    nodes.push(card("c-k", "ws-k4", "K4 claude", &k));
    nodes.push(card("c-b", "ws-k4", "Bəşir claude", &b));
    let edges = board["edges"].as_array_mut().unwrap();
    for (id, to) in [("w1", "c-k"), ("w2", "c-b")] {
        edges.push(json!({ "id": id, "fromNode": "hub", "fromSide": "right", "toNode": to, "toSide": "left", "orch": { "kind": "wire" } }));
    }
    assert_eq!(server.save(ROOT_TOKEN, &board, &etag).await.0, 204);

    let input = |sid: &str| format!("/api/sessions/{sid}/input");
    // Bəşir in his own terminal: nothing is written down.
    assert_eq!(server.send("POST", &input(&b), Some(&besir), Some(json!({ "text": "echo mine" })), &[]).await.status, 204);
    // Root in Bəşir's: how much, not what.
    assert_eq!(server.send("POST", &input(&b), Some(ROOT_TOKEN), Some(json!({ "text": "gizli-parol-123" })), &[]).await.status, 204);
    // Bəşir's agent to k4's agent: the message, as its Thread shows it.
    let said = server.send("POST", &input(&k), Some(&besir), Some(json!({ "text": "[Bəşir claude]: salam", "from": b })), &[]).await;
    assert_eq!(said.status, 204, "{}", said.text);
    assert_eq!(server.post(&format!("/api/sessions/{b}/signal"), Some(ROOT_TOKEN), json!({ "signal": "INT" })).await.status, 204);

    // Root's page types three keys and resizes: one entry for the minute.
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    let mut request = format!("ws://127.0.0.1:{}/ws/term?session={b}", server.port()).into_client_request().unwrap();
    request.headers_mut().insert("authorization", format!("Bearer {ROOT_TOKEN}").parse().unwrap());
    let (mut page, _) = tokio_tungstenite::connect_async(request).await.expect("root watches Bəşir's terminal");
    for key in ["x", "y", "z"] {
        page.send(Message::binary(key.as_bytes().to_vec())).await.unwrap();
    }
    page.send(Message::text(json!({ "type": "resize", "cols": 100, "rows": 30 }).to_string())).await.unwrap();

    // Bəşir lets Ömər type into his card.
    let (mut view, etag) = server.board(&besir).await;
    view["nodes"].as_array_mut().unwrap().iter_mut().find(|n| n["id"] == "c-b").unwrap()["orch"]["grants"] = json!(["omer"]);
    assert_eq!(server.save(&besir, &view, &etag).await.0, 204);

    // Only root and admins read it.
    assert_eq!(server.get("/api/audit", Some(&besir)).await.status, 403);
    assert_eq!(server.get("/api/audit", Some(&omer)).await.status, 403);
    let entries = loop {
        let log = server.get("/api/audit", Some(ROOT_TOKEN)).await;
        assert_eq!(log.status, 200, "{}", log.text);
        let entries = log.body["entries"].as_array().unwrap().clone();
        if entries.iter().any(|e| e["kind"] == "keys" && e["bytes"] == 3 && e["resizes"] == 1) {
            break entries;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    let of = |kind: &str| entries.iter().filter(|e| e["kind"] == kind).cloned().collect::<Vec<_>>();
    let input_entries = of("input");
    assert_eq!(input_entries.len(), 1, "only root's typing, not Bəşir's in his own: {entries:?}");
    assert_eq!((&input_entries[0]["who"], &input_entries[0]["owner"], &input_entries[0]["bytes"]), (&json!("k4"), &json!("besir"), &json!(15)));
    assert_eq!(input_entries[0]["card"], "Bəşir claude");
    let message = &of("message")[0];
    assert_eq!((&message["who"], &message["owner"], &message["agent"], &message["text"]), (&json!("besir"), &json!("k4"), &json!("Bəşir claude"), &json!("[Bəşir claude]: salam")));
    assert_eq!(of("signal")[0]["detail"], "INT");
    let keys = &of("keys")[0];
    assert_eq!((keys["open"].as_bool(), keys.get("text")), (Some(true), None), "typing is gathered for the minute: {keys}");
    let grants = &of("grants")[0];
    assert_eq!((&grants["who"], &grants["owner"], &grants["detail"]), (&json!("besir"), &json!("besir"), &json!(["omer"])));

    // An admin reads it too; a day that is not one is refused.
    assert_eq!(server.post("/api/members/omer/admin", Some(ROOT_TOKEN), json!({ "minutes": 10 })).await.status, 200);
    assert_eq!(server.get("/api/audit", Some(&omer)).await.status, 200);
    assert_eq!(server.get("/api/audit?day=../team", Some(ROOT_TOKEN)).await.status, 400);

    // Root closes Bəşir's terminal; the files never hold what was typed.
    assert_eq!(server.send("DELETE", &format!("/api/sessions/{b}"), Some(ROOT_TOKEN), None, &[]).await.status, 204);
    let day = server.get("/api/audit", Some(ROOT_TOKEN)).await.body["day"].as_str().unwrap().to_string();
    let written = std::fs::read_to_string(server.file(&format!("audit/{day}.jsonl"))).unwrap();
    assert!(written.contains("\"kind\":\"close\""), "{written}");
    assert!(!written.contains("gizli-parol") && !written.contains("echo mine"), "{written}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_github_terminal_opens_only_on_the_persons_own_computer() {
    let first = start_with_vault().await;
    first.board(ROOT_TOKEN).await;
    let besir = first.add("besir", "Bəşir").await;
    let github = |cwd: &str| json!({ "agent": "shell", "cwd": cwd, "github": true });

    // A member opens one on their own computer, with their own sign-in (D-025).
    let mut laptop = FakeRunner::connect(first.port(), &besir, "laptop", json!([])).await;
    let (_, reply) = tokio::join!(laptop.take_start(), first.post("/api/sessions", Some(&besir), github("/home/besir")));
    assert_eq!(reply.status, 201, "{}", reply.text);
    assert_eq!(reply.body["github"], true, "{}", reply.text);

    // Root on Bəşir's helper computer: refused, root's GitHub sign-in is not there.
    let origin = [("origin", ORIGIN)];
    assert_eq!(first.send("PUT", "/api/runners/besir/laptop/helper", Some(&besir), Some(json!({ "for": ["*"] })), &origin).await.status, 204);
    let body = json!({ "agent": "shell", "cwd": "/home/besir", "github": true, "runner": "besir/laptop" });
    let refused = first.post("/api/sessions", Some(ROOT_TOKEN), body).await;
    assert_eq!(refused.status, 403, "{}", refused.text);
    assert!(refused.text.contains("öz kompüterində"), "{}", refused.text);
    assert!(laptop.quiet().await, "no Start on the helper");

    // On root's own computer it opens, marked, and the mark is kept.
    let mut desk = FakeRunner::connect(first.port(), ROOT_TOKEN, "desk", json!([])).await;
    let (start, reply) = tokio::join!(desk.take_start(), first.post("/api/sessions", Some(ROOT_TOKEN), github("/home/k4/app")));
    assert_eq!(reply.status, 201, "{}", reply.text);
    assert_eq!(reply.body["github"], true, "{}", reply.text);
    let sid = start["sid"].as_str().unwrap().to_string();
    assert_eq!(first.session(ROOT_TOKEN, &sid).await["github"], true);
    let kept: Value = serde_json::from_str(&std::fs::read_to_string(first.file("team.json")).unwrap()).unwrap();
    assert_eq!(kept["sessions"][&sid], json!({ "owner": "k4", "runner": "k4/desk", "github": true }), "{kept}");

    // Other terminals say nothing of GitHub.
    let (other, _) = first.start_on(&mut desk, ROOT_TOKEN, "/home/k4/app").await;
    let plain = first.session(ROOT_TOKEN, &other).await;
    assert!(plain.get("github").is_none(), "{plain}");

    // The server restarts: root's runner lists the terminal again and it is still the GitHub one.
    drop((laptop, desk));
    let server = first.again().await;
    let held_shell = json!({ "sid": sid, "agent": "shell", "pid": 77, "cols": 80, "rows": 24, "started_ms": 1_000, "exited": false, "code": null, "token": "" });
    let mut desk = FakeRunner::connect(server.port(), ROOT_TOKEN, "desk", json!([held_shell, held(&other, "")])).await;
    assert_eq!(desk.text().await["t"], "replay");
    assert_eq!(desk.text().await["t"], "replay");
    assert_eq!(server.wait_for(ROOT_TOKEN, &sid, |s| s["id"] == sid.as_str()).await["github"], true);
    assert!(server.session(ROOT_TOKEN, &other).await.get("github").is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn the_github_panel_asks_each_persons_own_runner_and_keeps_their_own_list() {
    let server = start_with_vault().await;
    server.board(ROOT_TOKEN).await;
    let besir = server.add("besir", "Bəşir").await;
    let origin = [("origin", ORIGIN)];
    assert_eq!(server.get("/api/github", None).await.status, 401);
    assert_eq!(server.get("/api/github/login", None).await.status, 401);

    // A member signs in on their own computer, though it has no gh login yet (D-025).
    let mut laptop = FakeRunner::connect_with(server.port(), &besir, "laptop", json!([]), &["clone", "changes", "github_login"]).await;
    let waiting = json!({ "state": "waiting", "code": "AB12-9XYZ", "url": "https://github.com/login/device" });
    for (method, q) in [("POST", "login"), ("GET", "login_state")] {
        let answer = async {
            let ask = laptop.text().await;
            assert_eq!(ask["ask"], json!({ "kind": "github", "query": { "q": q } }), "{ask}");
            laptop.say(json!({ "t": "answer", "req": ask["req"], "answer": { "kind": "value", "value": waiting } })).await;
        };
        let (reply, ()) = tokio::join!(server.send(method, "/api/github/login", Some(&besir), None, &origin), answer);
        assert_eq!((reply.status, reply.body), (200, waiting.clone()));
    }

    // No runner of root's: 409. A runner without gh (or too old): 409 that says what to do.
    assert_eq!(server.get("/api/github", Some(ROOT_TOKEN)).await.body, json!({ "watch": [] }));
    assert_eq!(server.get("/api/github/repos", Some(ROOT_TOKEN)).await.status, 409);
    let old = FakeRunner::connect_with(server.port(), ROOT_TOKEN, "old", json!([]), &["clone", "changes"]).await;
    let refused = server.get("/api/github/repos", Some(ROOT_TOKEN)).await;
    assert_eq!(refused.status, 409, "{}", refused.text);
    assert!(refused.text.contains("0.1.6") && refused.text.contains("k4/old"), "{}", refused.text);
    // Nor does root reach a member's computer by naming it.
    assert_eq!(server.get("/api/github/repos?runner=besir/laptop", Some(ROOT_TOKEN)).await.status, 409);
    assert!(laptop.quiet().await, "a member's runner answers only the member");

    // Root's runner with gh is picked over the newer one without it; the answer passes through.
    let mut desk = FakeRunner::connect_with(server.port(), ROOT_TOKEN, "desk", json!([]), &["clone", "changes", "github"]).await;
    let mut newest = FakeRunner::connect_with(server.port(), ROOT_TOKEN, "newest", json!([]), &["clone", "changes"]).await;
    let list = json!({ "login": "Kadimoff", "name": null, "repos": [{ "full_name": "Kadimoff/pitwall", "private": true }], "missing": [] });
    let answer = async {
        let ask = desk.text().await;
        assert_eq!(ask["ask"], json!({ "kind": "github", "query": { "q": "repos" } }), "{ask}");
        desk.say(json!({ "t": "answer", "req": ask["req"], "answer": { "kind": "value", "value": list } })).await;
    };
    let (reply, ()) = tokio::join!(server.get("/api/github/repos", Some(ROOT_TOKEN)), answer);
    assert_eq!(reply.status, 200, "{}", reply.text);
    assert_eq!(reply.body["login"], "Kadimoff");
    assert!(newest.quiet().await, "the runner without gh is not asked");

    // One repo: its name is checked before anything is asked; gh's own reason comes back.
    assert_eq!(server.get("/api/github/repo?name=a/b/../../user", Some(ROOT_TOKEN)).await.status, 400);
    assert_eq!(server.get("/api/github/repo", Some(ROOT_TOKEN)).await.status, 400);
    let answer = async {
        let ask = desk.text().await;
        assert_eq!(ask["ask"], json!({ "kind": "github", "query": { "q": "repo", "repo": "Kadimoff/missing" } }), "{ask}");
        desk.say(json!({ "t": "answer", "req": ask["req"], "answer": { "kind": "error", "message": "GitHub bunu tapmadı: repo yoxdur və ya girişin ona çatmır" } })).await;
    };
    let (reply, ()) = tokio::join!(server.get("/api/github/repo?name=Kadimoff/missing", Some(ROOT_TOKEN)), answer);
    assert_eq!(reply.status, 422, "{}", reply.text);
    assert!(reply.text.contains("tapmadı"), "{}", reply.text);

    // The watched list: checked, without repeats, kept beside the board.
    let bad = server.send("PUT", "/api/github/watch", Some(ROOT_TOKEN), Some(json!({ "watch": ["not a repo"] })), &origin).await;
    assert_eq!(bad.status, 400);
    let saved = server.send("PUT", "/api/github/watch", Some(ROOT_TOKEN), Some(json!({ "watch": ["Kadimoff/pitwall", "kadimoff/PITWALL", "Kadimoff/nervis"] })), &origin).await;
    assert_eq!(saved.status, 200, "{}", saved.text);
    assert_eq!(saved.body, json!({ "watch": ["Kadimoff/pitwall", "Kadimoff/nervis"] }));
    // A sign-in needs a runner that knows how.
    assert_eq!(server.send("POST", "/api/github/login", Some(ROOT_TOKEN), None, &origin).await.status, 409);
    // Bəşir's own list is beside root's; neither changes the other.
    assert_eq!(server.get("/api/github", Some(&besir)).await.body, json!({ "watch": [] }));
    assert_eq!(server.send("PUT", "/api/github/watch", Some(&besir), Some(json!({ "watch": ["besir/app"] })), &origin).await.status, 200);
    let again = server.again().await;
    assert_eq!(again.get("/api/github", Some(&besir)).await.body, json!({ "watch": ["besir/app"] }));
    assert_eq!(again.get("/api/github", Some(ROOT_TOKEN)).await.body, json!({ "watch": ["Kadimoff/pitwall", "Kadimoff/nervis"] }));
    drop((old, laptop));
}

#[tokio::test]
async fn a_repo_card_reads_each_members_own_clone_through_their_own_runner() {
    let server = start_with_vault().await;
    let besir = server.add("besir", "Bəşir").await;
    let omer = server.add("omer", "Ömər").await;

    // Root makes the workspace with its project and another repo; each sets their own folder.
    let (mut board, etag) = server.board(ROOT_TOKEN).await;
    board["orch"]["tabs"].as_array_mut().unwrap().push(json!({
        "id": "w-n", "name": "Nervis", "members": ["k4", "besir"],
        "project": { "repo": "git@github.com:Kadimoff/nervis.git", "branch": "main" },
        "folders": { "k4": "/home/k4/nervis" },
        "repos": [{ "name": "nervis-api", "repo": "git@github.com:Kadimoff/nervis-api.git", "folders": { "k4": "/home/k4/nervis-api" } }]
    }));
    let (status, _) = server.save(ROOT_TOKEN, &board, &etag).await;
    assert_eq!(status, 204);
    let (mut view, etag) = server.board(&besir).await;
    let tab = view["orch"]["tabs"].as_array_mut().unwrap().iter_mut().find(|t| t["id"] == "w-n").expect("besir sees the workspace");
    tab["folders"] = json!({ "besir": "/home/besir/nervis", "k4": "/tmp/not-k4s" });
    assert_eq!(server.save(&besir, &view, &etag).await.0, 204);

    // Someone outside the workspace is refused before any runner is asked.
    let mut omer_pc = FakeRunner::connect_with(server.port(), &omer, "pc", json!([]), &["clone", "changes", "repo"]).await;
    assert_eq!(server.get("/api/repo/status?tab=w-n", Some(&omer)).await.status, 403);
    assert_eq!(server.get("/api/fs/list?path=&tab=w-n", Some(&omer)).await.status, 403);
    assert!(omer_pc.quiet().await, "omer's runner is never asked about the workspace");

    // No folder of one's own for a repo, or no such repo: 404 that says so.
    let none = server.get("/api/repo/status?tab=w-n&repo=nervis-api", Some(&besir)).await;
    assert_eq!(none.status, 404, "{}", none.text);
    assert!(none.text.contains("klonla"), "{}", none.text);
    assert_eq!(server.get("/api/repo/status?tab=w-n&repo=other", Some(&besir)).await.status, 404);

    // No runner: 409; an old runner without `repo`: 409 that says to update it.
    assert_eq!(server.get("/api/repo/status?tab=w-n", Some(&besir)).await.status, 409);
    let mut old = FakeRunner::connect_with(server.port(), &besir, "old", json!([]), &["clone", "changes"]).await;
    let refused = server.get("/api/repo/status?tab=w-n", Some(&besir)).await;
    assert_eq!(refused.status, 409, "{}", refused.text);
    assert!(refused.text.contains("0.1.5") && refused.text.contains("besir/old"), "{}", refused.text);

    // The runner that has it is asked about besir's own folder, and its answer passes through.
    let mut laptop = FakeRunner::connect_with(server.port(), &besir, "laptop", json!([]), &["clone", "changes", "repo"]).await;
    let state = json!({ "path": "/home/besir/nervis", "branch": "main", "head": "abc1234", "base": { "name": "origin/main", "ahead": 0, "behind": 2 }, "files": [], "recent": [] });
    let answer = async {
        let ask = laptop.text().await;
        assert_eq!(ask["ask"], json!({ "kind": "repo", "root": "/home/besir/nervis" }), "{ask}");
        laptop.say(json!({ "t": "answer", "req": ask["req"], "answer": { "kind": "value", "value": state } })).await;
    };
    let (reply, ()) = tokio::join!(server.get("/api/repo/status?tab=w-n", Some(&besir)), answer);
    assert_eq!(reply.status, 200, "{}", reply.text);
    assert_eq!(reply.body["base"]["behind"], 2);
    assert_eq!(reply.body["runner"], "besir/laptop", "the card says which computer it read");

    // Asked again within seconds (another tab, another card): the state kept, the runner not asked.
    let again = server.get("/api/repo/status?tab=w-n", Some(&besir)).await;
    assert_eq!(again.body, reply.body);
    assert!(laptop.quiet().await, "the kept state is given without asking the runner");
    // «Yenilə» reads git again.
    let answer = async {
        let ask = laptop.text().await;
        laptop.say(json!({ "t": "answer", "req": ask["req"], "answer": { "kind": "error", "message": "/home/besir/nervis is not in a git repository" } })).await;
    };
    let (reply, ()) = tokio::join!(server.get("/api/repo/status?tab=w-n&fresh=true", Some(&besir)), answer);
    assert_eq!(reply.status, 422, "{}", reply.text);

    // The card's files: the same folder, through the runner the page names.
    let listing = json!({ "path": "src", "entries": [{ "name": "main.ts", "dir": false, "size": 12 }], "truncated": false });
    let answer = async {
        let ask = laptop.text().await;
        assert_eq!(ask["ask"], json!({ "kind": "list", "root": "/home/besir/nervis", "path": "src" }), "{ask}");
        laptop.say(json!({ "t": "answer", "req": ask["req"], "answer": { "kind": "value", "value": listing } })).await;
    };
    let (reply, ()) = tokio::join!(server.get("/api/fs/list?path=src&tab=w-n&runner=laptop", Some(&besir)), answer);
    assert_eq!(reply.status, 200, "{}", reply.text);
    assert_eq!(reply.body["entries"][0]["name"], "main.ts");
    assert!(old.quiet().await, "the runner the page did not name is not asked");

    // Unnamed, the files come from the same runner as the git state: the one with `repo`, not a newer one without it.
    let mut tablet = FakeRunner::connect_with(server.port(), &besir, "tablet", json!([]), &["clone", "changes"]).await;
    let answer = async {
        let ask = laptop.text().await;
        assert_eq!(ask["ask"]["kind"], "read", "{ask}");
        laptop.say(json!({ "t": "answer", "req": ask["req"], "answer": { "kind": "value", "value": { "path": "a", "size": 1, "text": "a", "truncated": false, "binary": false } } })).await;
    };
    let (reply, ()) = tokio::join!(server.get("/api/fs/read?path=a&tab=w-n", Some(&besir)), answer);
    assert_eq!(reply.status, 200, "{}", reply.text);
    assert!(tablet.quiet().await, "the newer runner without `repo` is not asked");

    // Root's folder of the other repo is root's own, whatever besir sent.
    let mut desk = FakeRunner::connect_with(server.port(), ROOT_TOKEN, "desk", json!([]), &["clone", "changes", "repo"]).await;
    let answer = async {
        let ask = desk.text().await;
        assert_eq!(ask["ask"], json!({ "kind": "read", "root": "/home/k4/nervis-api", "path": "README.md" }), "{ask}");
        desk.say(json!({ "t": "answer", "req": ask["req"], "answer": { "kind": "value", "value": { "path": "README.md", "size": 2, "text": "hi", "truncated": false, "binary": false } } })).await;
    };
    let (reply, ()) = tokio::join!(server.get("/api/fs/read?path=README.md&tab=w-n&repo=nervis-api", Some(ROOT_TOKEN)), answer);
    assert_eq!(reply.status, 200, "{}", reply.text);
    let answer = async {
        let ask = desk.text().await;
        assert_eq!(ask["ask"], json!({ "kind": "repo", "root": "/home/k4/nervis" }), "{ask}");
        desk.say(json!({ "t": "answer", "req": ask["req"], "answer": { "kind": "value", "value": {} } })).await;
    };
    let (reply, ()) = tokio::join!(server.get("/api/repo/status?tab=w-n", Some(ROOT_TOKEN)), answer);
    assert_eq!(reply.status, 200, "{}", reply.text);
}

/// A page's board socket (T-208), logged in as `token`.
type BoardSocket = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

impl Server {
    async fn live(&self, token: &str) -> BoardSocket {
        use tokio_tungstenite::tungstenite::client::IntoClientRequest;
        let mut request = format!("ws://127.0.0.1:{}/ws/board", self.port()).into_client_request().unwrap();
        request.headers_mut().insert("cookie", format!("pitwall={token}").parse().unwrap());
        request.headers_mut().insert("origin", ORIGIN.parse().unwrap());
        let (mut socket, _) = tokio_tungstenite::connect_async(request).await.expect("the board socket opens");
        assert_eq!(heard(&mut socket).await["t"], "hello");
        socket
    }
}

/// The next message on a board socket; fails after 3 s.
async fn heard(socket: &mut BoardSocket) -> Value {
    use futures_util::StreamExt;
    use tokio_tungstenite::tungstenite::Message;
    loop {
        match tokio::time::timeout(Duration::from_secs(3), socket.next()).await.expect("a message within 3 s") {
            Some(Ok(Message::Text(text))) => return serde_json::from_str(&text).unwrap(),
            Some(Ok(_)) => continue,
            other => panic!("the board socket ended: {other:?}"),
        }
    }
}

/// Nothing comes on a board socket for a while.
async fn hears_nothing(socket: &mut BoardSocket, why: &str) {
    use futures_util::StreamExt;
    use tokio_tungstenite::tungstenite::Message;
    let until = tokio::time::Instant::now() + Duration::from_millis(400);
    while let Ok(next) = tokio::time::timeout_at(until, socket.next()).await {
        if let Some(Ok(Message::Text(text))) = next {
            panic!("{why}, but it heard {text}");
        }
    }
}

async fn drags(socket: &mut BoardSocket, tab: &str, id: &str, x: f64) {
    use futures_util::SinkExt;
    let message = json!({ "t": "move", "tab": tab, "nodes": [{ "id": id, "x": x, "y": 40 }] });
    socket.send(tokio_tungstenite::tungstenite::Message::text(message.to_string())).await.unwrap();
    // The server drops moves closer together than 20 ms.
    tokio::time::sleep(Duration::from_millis(30)).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_board_is_live_each_save_reaches_every_page_as_its_view_and_drags_reach_who_sees_them() {
    let server = start().await;
    server.board(ROOT_TOKEN).await;
    let besir = server.add("besir", "Bəşir").await;
    let omer = server.add("omer", "Ömər").await;
    server.board(&besir).await;
    server.board(&omer).await;

    // No login: no socket. Another site's page: no socket either.
    assert_eq!(server.get("/ws/board", None).await.status, 401);
    {
        use tokio_tungstenite::tungstenite::client::IntoClientRequest;
        let mut request = format!("ws://127.0.0.1:{}/ws/board", server.port()).into_client_request().unwrap();
        request.headers_mut().insert("cookie", format!("pitwall={besir}").parse().unwrap());
        request.headers_mut().insert("origin", "https://evil.example".parse().unwrap());
        match tokio_tungstenite::connect_async(request).await {
            Err(tokio_tungstenite::tungstenite::Error::Http(response)) => assert_eq!(response.status(), 403),
            other => panic!("another origin must be refused: {:?}", other.map(|_| ())),
        }
    }

    let mut k4 = server.live(ROOT_TOKEN).await;
    let mut b = server.live(&besir).await;
    let mut o = server.live(&omer).await;

    // Root shares his workspace with Bəşir and puts a note on it.
    let (mut view, etag) = server.board(ROOT_TOKEN).await;
    let tabs = view["orch"]["tabs"].as_array_mut().unwrap();
    let shared = tabs.iter_mut().find(|t| t["id"] == "ws-k4").unwrap();
    shared["members"] = json!(["k4", "besir"]);
    push(&mut view, note("r1", "ws-k4"));
    let (status, saved) = server.save(ROOT_TOKEN, &view, &etag).await;
    assert_eq!(status, 204);

    // Bəşir's page gets his new view at once: the shared tab and its note, nothing of Ömər's.
    let got = heard(&mut b).await;
    assert_eq!(got["t"], "board");
    assert_eq!(node_ids(&got["board"]), ["r1"]);
    assert_eq!(ids(&got["board"]["orch"]["tabs"]), ["ws-k4", "ws-besir"]);
    assert_eq!(got["version"], server.board(&besir).await.1, "the version GET /api/board gives");
    // Root's own page gets the view it saved, with the version its save returned: nothing to take.
    let own = heard(&mut k4).await;
    assert_eq!((own["t"].as_str(), own["version"].as_str()), (Some("board"), Some(saved.as_str())));
    // Ömər's view did not change: his page hears nothing.
    hears_nothing(&mut o, "root's save is outside Ömər's view").await;

    // Bəşir puts his own note on the shared tab.
    let (mut b_view, b_etag) = server.board(&besir).await;
    push(&mut b_view, note("b1", "ws-k4"));
    assert_eq!(server.save(&besir, &b_view, &b_etag).await.0, 204);
    assert_eq!(heard(&mut b).await["t"], "board");
    let got = heard(&mut k4).await;
    assert_eq!(node_ids(&got["board"]), ["b1", "r1"]);

    // Root drags his note: Bəşir sees it move, Ömər does not, root's own page is not told.
    drags(&mut k4, "ws-k4", "r1", 120.0).await;
    let moved = heard(&mut b).await;
    assert_eq!(moved, json!({ "t": "move", "by": "k4", "tab": "ws-k4", "nodes": [{ "id": "r1", "x": 120.0, "y": 40.0 }] }));
    hears_nothing(&mut o, "Ömər does not see the shared tab").await;
    hears_nothing(&mut k4, "a page's own drag does not come back to it").await;

    // Bəşir cannot drag root's note, nor a card on a tab he does not see; his own goes to root.
    drags(&mut b, "ws-k4", "r1", 300.0).await;
    drags(&mut b, "ws-omer", "r1", 300.0).await;
    hears_nothing(&mut k4, "Bəşir moves only his own cards").await;
    drags(&mut b, "ws-k4", "b1", 64.0).await;
    let moved = heard(&mut k4).await;
    assert_eq!((moved["by"].as_str(), moved["nodes"][0]["id"].as_str()), (Some("besir"), Some("b1")));

    // A drag is not written down: the stored note is where it was saved.
    let (now, _) = server.board(ROOT_TOKEN).await;
    let r1 = now["nodes"].as_array().unwrap().iter().find(|n| n["id"] == "r1").unwrap();
    assert_eq!(r1["x"], 0);
}
