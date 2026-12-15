//! `/api/loops` (T-054): the server types a command into a console again and
//! again (on a schedule, when it goes quiet, when a text shows) until its goal
//! shows, its limit is reached or it is stopped. No page is open in these
//! tests: loops run in the server alone.

use std::time::{Duration, Instant};

use pitwall_server::Config;
use serde_json::{Value, json};
use tokio::net::TcpListener;

struct Server {
    port: u16,
    http: reqwest::Client,
}

async fn start() -> Server {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let config = Config {
        web_dir: None,
        default_cwd: std::env::temp_dir(),
        mcp: None,
        board: None,
    };
    tokio::spawn(pitwall_server::serve(listener, config, std::future::pending()));
    Server {
        port,
        http: reqwest::Client::new(),
    }
}

impl Server {
    async fn send(&self, method: reqwest::Method, path: &str, body: Option<Value>, origin: Option<&str>) -> (u16, Value) {
        let mut request = self.http.request(method, format!("http://127.0.0.1:{}{path}", self.port));
        if let Some(body) = body {
            request = request.header("content-type", "application/json").body(body.to_string());
        }
        if let Some(origin) = origin {
            request = request.header("origin", origin);
        }
        let response = request.send().await.unwrap();
        let status = response.status().as_u16();
        (status, serde_json::from_str(&response.text().await.unwrap()).unwrap_or(Value::Null))
    }

    async fn shell(&self) -> String {
        let (status, body) = self
            .send(reqwest::Method::POST, "/api/sessions", Some(json!({"agent": "shell", "cols": 100, "rows": 30})), None)
            .await;
        assert_eq!(status, 201, "{body}");
        let id = body["id"].as_str().unwrap().to_string();
        // Let the shell print its prompt and settle first.
        tokio::time::sleep(Duration::from_millis(600)).await;
        id
    }

    async fn start_loop(&self, body: Value) -> String {
        let (status, info) = self.send(reqwest::Method::POST, "/api/loops", Some(body), None).await;
        assert_eq!(status, 201, "{info}");
        assert_eq!(info["state"], "running");
        info["id"].as_str().unwrap().to_string()
    }

    async fn find(&self, id: &str) -> Value {
        let (_, list) = self.send(reqwest::Method::GET, "/api/loops", None, None).await;
        list["loops"].as_array().unwrap().iter().find(|l| l["id"] == id).cloned().unwrap()
    }

    /// The loop once it is no longer running.
    async fn ended(&self, id: &str, within: Duration) -> Value {
        let deadline = Instant::now() + within;
        loop {
            let info = self.find(id).await;
            if info["state"] != "running" {
                return info;
            }
            assert!(Instant::now() < deadline, "still running: {info}");
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_scheduled_loop_stops_at_its_count() {
    let server = start().await;
    let shell = server.shell().await;
    let started = Instant::now();
    let id = server
        .start_loop(json!({"session": shell, "text": "echo tick", "trigger": {"kind": "every", "secs": 1}, "max_runs": 3}))
        .await;
    let info = server.ended(&id, Duration::from_secs(8)).await;
    assert_eq!((info["state"].as_str(), info["reason"].as_str(), info["runs"].as_u64()), (Some("done"), Some("runs"), Some(3)), "{info}");
    // Runs at once, then each second: three runs take about two seconds.
    assert!(started.elapsed() >= Duration::from_millis(1900), "{:?}", started.elapsed());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_loop_stops_when_its_goal_shows() {
    let server = start().await;
    let shell = server.shell().await;
    let id = server
        .start_loop(json!({
            "session": shell,
            "text": "m=$((m+1)); echo step-$m",
            "trigger": {"kind": "every", "secs": 1},
            "goal": "step-2",
            "max_runs": 10
        }))
        .await;
    let info = server.ended(&id, Duration::from_secs(8)).await;
    assert_eq!((info["reason"].as_str(), info["runs"].as_u64()), (Some("goal"), Some(2)), "{info}");
}

#[tokio::test(flavor = "multi_thread")]
async fn idle_and_output_triggers_wait_for_the_console() {
    let server = start().await;
    let shell = server.shell().await;
    // Quiet: runs; prints, then quiet again: runs again.
    let idle = server
        .start_loop(json!({"session": shell, "text": "echo again", "trigger": {"kind": "idle"}, "max_runs": 2}))
        .await;
    let info = server.ended(&idle, Duration::from_secs(15)).await;
    assert_eq!((info["reason"].as_str(), info["runs"].as_u64()), (Some("runs"), Some(2)), "{info}");

    // Runs only once «go-now» shows in the output.
    let output = server
        .start_loop(json!({"session": shell, "text": "echo seen", "trigger": {"kind": "output", "text": "go-now"}, "max_runs": 1}))
        .await;
    tokio::time::sleep(Duration::from_millis(1200)).await;
    assert_eq!(server.find(&output).await["runs"], 0, "ran before the text showed");
    let (status, _) = server
        .send(reqwest::Method::POST, &format!("/api/sessions/{shell}/input"), Some(json!({"text": "printf 'go-%s\\n' now", "enter": true})), None)
        .await;
    assert_eq!(status, 204);
    let info = server.ended(&output, Duration::from_secs(8)).await;
    assert_eq!((info["reason"].as_str(), info["runs"].as_u64()), (Some("runs"), Some(1)), "{info}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_loop_is_stopped_or_ends_with_its_console() {
    let server = start().await;
    let shell = server.shell().await;
    let id = server
        .start_loop(json!({"session": shell, "text": "echo hi", "trigger": {"kind": "every", "secs": 1}, "max_runs": 100}))
        .await;
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let (status, _) = server.send(reqwest::Method::DELETE, &format!("/api/loops/{id}"), None, None).await;
    assert_eq!(status, 204);
    // A run already typed gets its Enter (150 ms) and counts; no new run starts.
    tokio::time::sleep(Duration::from_millis(400)).await;
    let runs = server.find(&id).await["runs"].as_u64().unwrap();
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let info = server.find(&id).await;
    assert_eq!((info["state"].as_str(), info["reason"].as_str(), info["runs"].as_u64()), (Some("stopped"), Some("stopped"), Some(runs)), "{info}");
    assert_eq!(server.send(reqwest::Method::DELETE, "/api/loops/L-999", None, None).await.0, 404);

    let id = server
        .start_loop(json!({"session": shell, "text": "echo hi", "trigger": {"kind": "every", "secs": 60}, "max_secs": 600}))
        .await;
    assert_eq!(server.send(reqwest::Method::DELETE, &format!("/api/sessions/{shell}"), None, None).await.0, 204);
    let info = server.ended(&id, Duration::from_secs(5)).await;
    assert_eq!(info["reason"], "ended", "{info}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_loop_needs_a_limit_a_console_and_the_boards_page() {
    let server = start().await;
    let shell = server.shell().await;
    let post = |body: Value, origin: Option<&'static str>| {
        let server = &server;
        async move { server.send(reqwest::Method::POST, "/api/loops", Some(body), origin).await }
    };
    let refused = server
        .http
        .post(format!("http://127.0.0.1:{}/api/loops", server.port))
        .header("content-type", "application/json")
        .body(json!({"session": shell, "text": "x", "trigger": {"kind": "idle"}}).to_string())
        .send()
        .await
        .unwrap();
    assert_eq!(refused.status().as_u16(), 400);
    let why = refused.text().await.unwrap();
    assert!(why.contains("needs a limit"), "{why}");
    assert_eq!(post(json!({"session": shell, "text": "x", "trigger": {"kind": "every", "secs": 0}, "max_runs": 1}), None).await.0, 400);
    assert_eq!(post(json!({"session": shell, "text": "a\nb", "trigger": {"kind": "idle"}, "max_runs": 1}), None).await.0, 400);
    assert_eq!(post(json!({"session": "nope", "text": "x", "trigger": {"kind": "idle"}, "max_runs": 1}), None).await.0, 404);
    let foreign = post(json!({"session": shell, "text": "x", "trigger": {"kind": "idle"}, "max_runs": 1}), Some("http://evil.example")).await;
    assert_eq!(foreign.0, 403);
    let (_, list) = server.send(reqwest::Method::GET, "/api/loops", None, None).await;
    assert_eq!(list["loops"], json!([]), "nothing was started");
}
