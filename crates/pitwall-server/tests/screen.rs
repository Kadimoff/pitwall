//! `GET /api/sessions/{id}/screen` (T-068): the bottom of a terminal's screen
//! as text, for the cards a page does not show (other workspaces).

use std::time::{Duration, Instant};

use pitwall_server::Config;
use serde_json::{Value, json};
use tokio::net::TcpListener;

async fn start() -> (u16, reqwest::Client) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let config = Config {
        web_dir: None,
        default_cwd: std::env::temp_dir(),
        mcp: None,
        board: None,
    };
    tokio::spawn(pitwall_server::serve(listener, config, std::future::pending()));
    (port, reqwest::Client::new())
}

async fn get(http: &reqwest::Client, port: u16, path: &str) -> (u16, Value) {
    let response = http.get(format!("http://127.0.0.1:{port}{path}")).send().await.unwrap();
    let status = response.status().as_u16();
    (status, serde_json::from_str(&response.text().await.unwrap()).unwrap_or(Value::Null))
}

#[tokio::test(flavor = "multi_thread")]
async fn the_screen_bottom_is_given_as_text() {
    let (port, http) = start().await;
    let started = http
        .post(format!("http://127.0.0.1:{port}/api/sessions"))
        .header("content-type", "application/json")
        .body(json!({"agent": "shell", "cols": 80, "rows": 24}).to_string())
        .send()
        .await
        .unwrap();
    assert_eq!(started.status().as_u16(), 201);
    let id = serde_json::from_str::<Value>(&started.text().await.unwrap()).unwrap()["id"].as_str().unwrap().to_string();
    tokio::time::sleep(Duration::from_millis(500)).await;
    let typed = http
        .post(format!("http://127.0.0.1:{port}/api/sessions/{id}/input"))
        .header("content-type", "application/json")
        .body(json!({"text": "printf 'one\\ntwo\\nAllow this? (y/n)\\n'", "enter": true}).to_string())
        .send()
        .await
        .unwrap();
    assert!(typed.status().is_success());

    let deadline = Instant::now() + Duration::from_secs(5);
    let text = loop {
        let (status, body) = get(&http, port, &format!("/api/sessions/{id}/screen")).await;
        assert_eq!(status, 200, "{body}");
        let text = body["text"].as_str().unwrap().to_string();
        // On a line of its own: printf's output, not the typed command that holds it too.
        if text.lines().any(|line| line.trim() == "Allow this? (y/n)") {
            break text;
        }
        assert!(Instant::now() < deadline, "the question never showed: {text}");
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    assert!(text.contains("two"), "{text}");

    // `lines` keeps only the bottom.
    let (_, body) = get(&http, port, &format!("/api/sessions/{id}/screen?lines=2")).await;
    let short = body["text"].as_str().unwrap();
    assert!(short.lines().count() <= 2, "{short}");
    assert!(!short.contains("one"), "{short}");

    let (status, _) = get(&http, port, "/api/sessions/nope-1/screen").await;
    assert_eq!(status, 404);
}
