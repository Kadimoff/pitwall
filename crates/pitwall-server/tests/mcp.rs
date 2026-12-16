//! `/mcp` inside the whole server: mounted only with a config, guarded by
//! tokens, and its open streams do not hold up shutdown.

use std::sync::Arc;
use std::time::Duration;

use pitwall_mcp::{Agents, McpConfig};
use pitwall_server::Config;
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

const TOKEN: &str = "test-token-000000000000000000000000000";
const INITIALIZE: &str = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"0"}}}"#;

struct Server {
    url: String,
    stop: Option<oneshot::Sender<()>>,
    task: JoinHandle<std::io::Result<()>>,
    _tasks: tempfile::TempDir,
}

async fn start(with_mcp: bool) -> Server {
    let tasks = tempfile::tempdir().unwrap();
    let mcp = with_mcp.then(|| McpConfig {
        vault: Arc::new(pitwall_core::Vault::open(tasks.path()).unwrap()),
        agents: Agents::parse(&format!("agents:\n  claude: {{roles: [planner], token: {TOKEN}}}\n")).unwrap(),
        board: None,
    });
    let config = Config {
        web_dir: None,
        default_cwd: std::env::temp_dir(),
        mcp,
        board: None,
    };
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://127.0.0.1:{}/mcp", listener.local_addr().unwrap().port());
    let (stop, stopped) = oneshot::channel::<()>();
    let task = tokio::spawn(pitwall_server::serve(listener, config, async {
        let _ = stopped.await;
    }));
    Server {
        url,
        stop: Some(stop),
        task,
        _tasks: tasks,
    }
}

fn post(url: &str, token: Option<&str>, body: &'static str) -> reqwest::RequestBuilder {
    let request = reqwest::Client::new()
        .post(url)
        .header("content-type", "application/json")
        .header("accept", "application/json, text/event-stream")
        .body(body);
    match token {
        Some(token) => request.bearer_auth(token),
        None => request,
    }
}

#[tokio::test]
async fn mcp_needs_a_config_and_a_token() {
    let without = start(false).await;
    assert_eq!(post(&without.url, Some(TOKEN), INITIALIZE).send().await.unwrap().status(), 404);

    let with = start(true).await;
    assert_eq!(post(&with.url, None, INITIALIZE).send().await.unwrap().status(), 401);
    assert_eq!(post(&with.url, Some(TOKEN), INITIALIZE).send().await.unwrap().status(), 200);
}

#[tokio::test]
async fn open_mcp_streams_do_not_hold_up_shutdown() {
    let mut server = start(true).await;
    let init = post(&server.url, Some(TOKEN), INITIALIZE).send().await.unwrap();
    assert_eq!(init.status(), 200);
    let session = init.headers()["mcp-session-id"].to_str().unwrap().to_string();
    let _ = init.bytes().await;
    let initialized = post(&server.url, Some(TOKEN), r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#)
        .header("mcp-session-id", &session)
        .send()
        .await
        .unwrap();
    assert_eq!(initialized.status(), 202);

    // The standing server-to-client stream a client keeps open.
    let stream = reqwest::Client::new()
        .get(&server.url)
        .bearer_auth(TOKEN)
        .header("accept", "text/event-stream")
        .header("mcp-session-id", &session)
        .send()
        .await
        .unwrap();
    assert_eq!(stream.status(), 200);

    server.stop.take().unwrap().send(()).unwrap();
    let stopped = tokio::time::timeout(Duration::from_secs(5), &mut server.task).await;
    assert!(matches!(stopped, Ok(Ok(Ok(())))), "server did not stop: {stopped:?}");
    drop(stream);
}

/// Sends one MCP request in a session, returns the response body.
async fn call(url: &str, session: &str, body: &'static str, caller: Option<&str>) -> String {
    call_with(url, session, body, caller.map(|id| ("x-pitwall-session", id)).as_slice()).await
}

/// [`call`] with any headers, for the terminal session under either name.
async fn call_with(url: &str, session: &str, body: &'static str, headers: &[(&str, &str)]) -> String {
    let mut request = post(url, Some(TOKEN), body).header("mcp-session-id", session);
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    request.send().await.unwrap().text().await.unwrap()
}

/// The terminal session the board's page is told a board call comes from,
/// for a call sent with `headers` (D-012: the old header name still works).
async fn caller_seen(server: &Server, session: &str, headers: &'static [(&'static str, &'static str)]) -> serde_json::Value {
    const STATUS: &str = r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"board_status","arguments":{}}}"#;
    let base = server.url.trim_end_matches("/mcp").to_string();
    // The page polls (a long poll) before the call: with no page open the tool answers at once and asks nothing.
    let page = tokio::spawn(async move {
        let client = reqwest::Client::new();
        for _ in 0..300 {
            let asks: serde_json::Value =
                serde_json::from_str(&client.get(format!("{base}/api/desk")).header("origin", &base).send().await.unwrap().text().await.unwrap()).unwrap();
            if let Some(ask) = asks["asks"].as_array().and_then(|list| list.first()) {
                let id = ask["id"].as_u64().unwrap();
                let body = serde_json::json!({"ok": true, "text": "ok"}).to_string();
                let _ = client.post(format!("{base}/api/desk/{id}")).header("origin", &base).header("content-type", "application/json").body(body).send().await;
                return ask["session"].clone();
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        panic!("no board call reached the page in 9 s");
    });
    tokio::time::sleep(Duration::from_millis(100)).await;
    let _ = call_with(&server.url, session, STATUS, headers).await;
    page.await.unwrap()
}

#[tokio::test]
async fn the_terminal_session_comes_under_the_new_or_the_old_header_name() {
    let server = start(true).await;
    let init = post(&server.url, Some(TOKEN), INITIALIZE).send().await.unwrap();
    let session = init.headers()["mcp-session-id"].to_str().unwrap().to_string();
    let _ = init.bytes().await;
    call(&server.url, &session, r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#, None).await;
    assert_eq!(caller_seen(&server, &session, &[("x-pitwall-session", "abc-2")]).await, "abc-2");
    assert_eq!(caller_seen(&server, &session, &[("x-orch-session", "abc-3")]).await, "abc-3", "an agent config from before the rename");
    // A client that does not expand the variable sends it literally; the old header still says.
    assert_eq!(caller_seen(&server, &session, &[("x-pitwall-session", "${PITWALL_SESSION}"), ("x-orch-session", "abc-4")]).await, "abc-4");
}

#[tokio::test]
async fn a_board_tool_waits_for_the_page_and_returns_its_answer() {
    let server = start(true).await;
    let base = server.url.trim_end_matches("/mcp").to_string();
    let origin = base.clone();
    let init = post(&server.url, Some(TOKEN), INITIALIZE).send().await.unwrap();
    let session = init.headers()["mcp-session-id"].to_str().unwrap().to_string();
    let _ = init.bytes().await;
    call(&server.url, &session, r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#, None).await;
    const STATUS: &str = r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"board_status","arguments":{}}}"#;

    // No page polls yet: the tool says so at once.
    let alone = call(&server.url, &session, STATUS, None).await;
    assert!(alone.contains("not open in a browser"), "{alone}");

    // A page from another site may not take asks.
    let foreign = reqwest::Client::new()
        .get(format!("{base}/api/desk"))
        .header("origin", "http://evil.example")
        .send()
        .await
        .unwrap();
    assert_eq!(foreign.status(), 403);

    // The board's page polls, takes the ask (with the caller's session) and answers it.
    let page = {
        let (base, origin) = (base.clone(), origin.clone());
        tokio::spawn(async move {
            let client = reqwest::Client::new();
            let asks: serde_json::Value = serde_json::from_str(
                &client
                    .get(format!("{base}/api/desk"))
                    .header("origin", &origin)
                    .send()
                    .await
                    .unwrap()
                    .text()
                    .await
                    .unwrap(),
            )
            .unwrap();
            let ask = &asks["asks"][0];
            assert_eq!(ask["tool"], "board_status");
            assert_eq!(ask["agent"], "claude");
            assert_eq!(ask["session"], "abc-1");
            let id = ask["id"].as_u64().unwrap();
            let answered = client
                .post(format!("{base}/api/desk/{id}"))
                .header("origin", &origin)
                .header("content-type", "application/json")
                .body(serde_json::json!({"ok": true, "text": "You are «claude 1»."}).to_string())
                .send()
                .await
                .unwrap();
            assert_eq!(answered.status(), 204);
        })
    };
    tokio::time::sleep(Duration::from_millis(100)).await;
    let reply = call(&server.url, &session, STATUS, Some("abc-1")).await;
    assert!(reply.contains("You are «claude 1»."), "{reply}");
    page.await.unwrap();
}

/// `tools` of every terminal in `/api/sessions`.
async fn tools_of(base: &str) -> Vec<(String, String)> {
    let body = reqwest::Client::new().get(format!("{base}/api/sessions")).header("origin", base).send().await.unwrap().text().await.unwrap();
    let list: serde_json::Value = serde_json::from_str(&body).unwrap();
    list.as_array().unwrap().iter().map(|s| (s["id"].as_str().unwrap().to_string(), s["tools"].as_str().unwrap().to_string())).collect()
}

/// Starts a shell terminal; returns its id.
async fn start_terminal(base: &str) -> String {
    let body = serde_json::json!({"agent": "shell", "cols": 80, "rows": 24}).to_string();
    let response = reqwest::Client::new()
        .post(format!("{base}/api/sessions"))
        .header("origin", base)
        .header("content-type", "application/json")
        .body(body)
        .send()
        .await
        .unwrap();
    let started: serde_json::Value = serde_json::from_str(&response.text().await.unwrap()).unwrap();
    started["id"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn a_terminal_has_the_board_tools_once_its_cli_reaches_mcp() {
    // S-46: the board marks a Main whose CLI never talked to `/mcp`.
    let without = start(false).await;
    let base = without.url.trim_end_matches("/mcp").to_string();
    let id = start_terminal(&base).await;
    assert_eq!(tools_of(&base).await, [(id, "off".to_string())], "no task folder: no `/mcp`, no tools");

    let server = start(true).await;
    let base = server.url.trim_end_matches("/mcp").to_string();
    let id = start_terminal(&base).await;
    assert_eq!(tools_of(&base).await, [(id.clone(), "waiting".to_string())], "just started: its CLI may still be connecting");
    let init = post(&server.url, Some(TOKEN), INITIALIZE).header("x-pitwall-session", &id).send().await.unwrap();
    assert_eq!(init.status(), 200);
    let _ = init.bytes().await;
    assert_eq!(tools_of(&base).await, [(id, "yes".to_string())]);
}
