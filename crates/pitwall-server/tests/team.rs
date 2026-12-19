//! Server mode (T-149, `docs/server-rejimi.md` §2–§5, §8): logins, members,
//! and the board each person sees and saves. Root and two members, Bəşir and
//! Ömər, over real HTTP.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use pitwall_server::{Config, Mode, Team, TeamConfig};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::net::TcpListener;

const ROOT_TOKEN: &str = "root-token-0123456789-0123456789-abcdef";
const ORIGIN: &str = "https://pitwall.example.com";

struct Server {
    base: String,
    http: reqwest::Client,
    data: TempDir,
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
    start_with(data, false).await
}

/// With a vault at `data/vault/obsidian` (its tasks in `Tapşırıqlar`), as on the team server.
async fn start_with_vault() -> Server {
    start_with(tempfile::tempdir().unwrap(), true).await
}

async fn start_with(data: TempDir, vault: bool) -> Server {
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
    Server { base: format!("http://127.0.0.1:{port}"), http: reqwest::Client::new(), data, _web: web }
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
    assert_eq!(me.body, json!({ "mode": "server", "name": "k4", "display": "", "role": "root", "admin_until": null }));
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
    assert_eq!(me, json!({ "mode": "local", "name": "local", "display": "", "role": "root" }));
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
