//! A small server for the tests: it accepts the runner's socket and reads
//! what the runner says.
#![allow(dead_code)]

use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use pitwall_proto::{Held, ToRunner, ToServer, VERSION, decode_frame};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
use tokio_tungstenite::tungstenite::http::HeaderMap;

pub type Socket = WebSocketStream<TcpStream>;

pub const WAIT: Duration = Duration::from_secs(10);

/// The next runner connection, and the headers it dialed with.
pub async fn accept(listener: &TcpListener) -> (Socket, HeaderMap) {
    let (stream, _) = tokio::time::timeout(WAIT, listener.accept()).await.expect("the runner did not dial").unwrap();
    let seen = Arc::new(Mutex::new(HeaderMap::new()));
    let keep = Arc::clone(&seen);
    let socket = tokio_tungstenite::accept_hdr_async(stream, move |request: &Request, response: Response| {
        *keep.lock().unwrap() = request.headers().clone();
        Ok(response)
    })
    .await
    .unwrap();
    let headers = seen.lock().unwrap().clone();
    (socket, headers)
}

pub async fn send(socket: &mut Socket, message: &ToRunner) {
    socket.send(Message::text(serde_json::to_string(message).unwrap())).await.unwrap();
}

/// The next message from the runner, pings and pongs skipped.
pub async fn next(socket: &mut Socket) -> Message {
    loop {
        let message = tokio::time::timeout(WAIT, socket.next()).await.expect("the runner said nothing").unwrap().unwrap();
        if !matches!(message, Message::Ping(_) | Message::Pong(_)) {
            return message;
        }
    }
}

pub async fn next_text(socket: &mut Socket) -> ToServer {
    loop {
        if let Message::Text(text) = next(socket).await {
            return serde_json::from_str(&text).unwrap();
        }
    }
}

/// Terminal output of `sid` until it holds `needle`; other messages are kept.
pub async fn output_until(socket: &mut Socket, sid: &str, needle: &str, texts: &mut Vec<ToServer>) -> String {
    let mut seen = String::new();
    while !seen.contains(needle) {
        match next(socket).await {
            Message::Binary(frame) => {
                let (frame_sid, bytes) = decode_frame(&frame).unwrap();
                assert_eq!(frame_sid, sid);
                seen.push_str(&String::from_utf8_lossy(bytes));
            }
            Message::Text(text) => texts.push(serde_json::from_str(&text).unwrap()),
            other => panic!("unexpected {other:?} while waiting for {needle:?}; output so far {seen:?}"),
        }
    }
    seen
}

pub fn hello(message: ToServer) -> (String, Vec<String>, Vec<Held>) {
    match message {
        ToServer::Hello { proto, host, os, home, agents, sessions, features } => {
            assert!(features.iter().any(|f| f == pitwall_proto::FEATURE_CLONE), "a runner says it clones");
            assert_eq!(proto, VERSION);
            assert_eq!(os, std::env::consts::OS);
            assert!(!home.is_empty());
            (host, agents, sessions)
        }
        other => panic!("not a hello: {other:?}"),
    }
}

pub fn welcome() -> ToRunner {
    ToRunner::Welcome { member: "besir".into(), runner: "besir/testbox".into() }
}


/// Refuses the next runner connection with HTTP `status`, as a server that
/// does not take its token; returns the headers it dialed with.
pub async fn refuse(listener: &TcpListener, status: u16) -> HeaderMap {
    use tokio_tungstenite::tungstenite::handshake::server::ErrorResponse;
    let (stream, _) = tokio::time::timeout(WAIT, listener.accept()).await.expect("the runner did not dial").unwrap();
    let seen = Arc::new(Mutex::new(HeaderMap::new()));
    let keep = Arc::clone(&seen);
    let refused = tokio_tungstenite::accept_hdr_async(stream, move |request: &Request, _response: Response| {
        *keep.lock().unwrap() = request.headers().clone();
        let mut answer = ErrorResponse::new(Some("log in first: this board asks for a member token".into()));
        *answer.status_mut() = tokio_tungstenite::tungstenite::http::StatusCode::from_u16(status).unwrap();
        Err(answer)
    })
    .await;
    assert!(refused.is_err(), "the connection was refused");
    seen.lock().unwrap().clone()
}

/// True if the runner does not dial within `quiet`.
pub async fn no_dial(listener: &TcpListener, quiet: Duration) -> bool {
    tokio::time::timeout(quiet, listener.accept()).await.is_err()
}
