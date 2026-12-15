//! End-to-end checks of `/ws/term` and static files over real sockets.

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use pitwall_server::Config;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// Starts a server on a free port and returns the port.
async fn start(web_dir: Option<std::path::PathBuf>) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let config = Config {
        web_dir,
        default_cwd: std::env::temp_dir(),
        mcp: None,
        board: None,
    };
    tokio::spawn(pitwall_server::serve(listener, config, std::future::pending()));
    port
}

fn term_url(port: u16, query: &str) -> String {
    format!("ws://127.0.0.1:{port}/ws/term?{query}")
}

/// Collects binary output until `needle` shows up; panics after 15 s.
async fn read_until(ws: &mut Ws, needle: &str) -> String {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    let mut seen = String::new();
    while !seen.contains(needle) {
        match tokio::time::timeout_at(deadline, ws.next()).await {
            Ok(Some(Ok(Message::Binary(bytes)))) => seen.push_str(&String::from_utf8_lossy(&bytes)),
            Ok(Some(Ok(_))) => {}
            other => panic!("no {needle:?} (last: {other:?}); got {seen:?}"),
        }
    }
    seen
}

fn status_of(err: WsError) -> u16 {
    match err {
        WsError::Http(response) => response.status().as_u16(),
        other => panic!("expected an HTTP refusal, got {other:?}"),
    }
}

#[tokio::test]
async fn shell_runs_commands_and_follows_resize() {
    let port = start(None).await;
    let (mut ws, _) = connect_async(term_url(port, "cmd=shell")).await.unwrap();

    ws.send(Message::Text(r#"{"type":"resize","cols":120,"rows":40}"#.into()))
        .await
        .unwrap();
    // `printf 'or%s' ch-ok` prints "orch-ok" without that text being in the
    // echoed command line, so a match means the shell really ran it.
    ws.send(Message::Binary(b"stty size; printf 'or%s\\n' ch-ok\n".to_vec().into()))
        .await
        .unwrap();
    read_until(&mut ws, "40 120").await;
    read_until(&mut ws, "orch-ok").await;
}

#[tokio::test]
async fn exit_is_reported_then_socket_closes() {
    let port = start(None).await;
    let (mut ws, _) = connect_async(term_url(port, "cmd=shell")).await.unwrap();
    ws.send(Message::Binary(b"exit 3\n".to_vec().into())).await.unwrap();

    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    loop {
        match tokio::time::timeout_at(deadline, ws.next()).await {
            Ok(Some(Ok(Message::Text(text)))) => {
                assert_eq!(text.as_str(), r#"{"type":"exit","code":3}"#);
                break;
            }
            Ok(Some(Ok(_))) => {}
            other => panic!("no exit message: {other:?}"),
        }
    }
    let after = tokio::time::timeout_at(deadline, ws.next()).await.unwrap();
    assert!(
        matches!(after, Some(Ok(Message::Close(_))) | None),
        "expected close, got {after:?}"
    );
}

#[tokio::test]
async fn foreign_origin_is_refused() {
    let port = start(None).await;
    let mut request = term_url(port, "cmd=shell").into_client_request().unwrap();
    request
        .headers_mut()
        .insert("Origin", HeaderValue::from_static("https://evil.example"));
    let err = connect_async(request).await.unwrap_err();
    assert_eq!(status_of(err), 403);
}

#[tokio::test]
async fn own_origin_is_allowed() {
    let port = start(None).await;
    let mut request = term_url(port, "cmd=shell").into_client_request().unwrap();
    let origin = format!("http://127.0.0.1:{port}");
    request
        .headers_mut()
        .insert("Origin", HeaderValue::from_str(&origin).unwrap());
    connect_async(request).await.expect("own origin should connect");
}

#[tokio::test]
async fn unknown_command_is_refused() {
    let port = start(None).await;
    let err = connect_async(term_url(port, "cmd=rm")).await.unwrap_err();
    assert_eq!(status_of(err), 400);
}

#[tokio::test]
async fn missing_cwd_is_refused() {
    let port = start(None).await;
    let err = connect_async(term_url(port, "cmd=shell&cwd=/no/such/dir"))
        .await
        .unwrap_err();
    assert_eq!(status_of(err), 400);
}

#[tokio::test]
async fn serves_the_web_ui() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("index.html"), "<h1>orch-web-ok</h1>").unwrap();
    let port = start(Some(dir.path().to_path_buf())).await;

    let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    stream
        .write_all(b"GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
        .await
        .unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).await.unwrap();
    assert!(response.starts_with("HTTP/1.1 200"), "{response}");
    assert!(response.contains("orch-web-ok"), "{response}");
}
