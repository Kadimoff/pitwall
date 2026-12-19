//! A renewed token (T-170): the server cut the runner off and no longer
//! takes its token. A runner it took before keeps its terminals and waits
//! for the new token; one it never took ends at once, as before.
#![cfg(unix)]

mod common;

use std::time::Duration;

use common::{WAIT, accept, hello, next_text, no_dial, output_until, refuse, send, welcome};
use pitwall_proto::{Program, ToRunner, ToServer};
use pitwall_runner::agents::Lookup;
use pitwall_runner::config::{Server, Settings, Token};
use pitwall_runner::link::{self, Timing};
use pitwall_runner::terms::Local;
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

fn settings(listener: &TcpListener, token: &str) -> Settings {
    Settings {
        server: Server::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap(),
        token: Token::new(token),
        host: "testbox".into(),
        shell: None,
    }
}

fn local(home: &std::path::Path) -> Local {
    Local { lookup: Lookup::from_env(), shell: None, home: Some(home.to_path_buf()), env_remove: Vec::new() }
}

fn timing(grace: Duration) -> Timing {
    Timing {
        ping: Duration::from_millis(200),
        dead: Duration::from_millis(1500),
        backoff: Duration::from_millis(100),
        max_backoff: Duration::from_millis(100),
        handshake: Duration::from_secs(5),
        token_grace: grace,
    }
}

/// Starts terminal `sid`, which prints `ready` and echoes each line, and waits for `ready`.
async fn start_echo(socket: &mut common::Socket, sid: &str, cwd: &std::path::Path) {
    let script = "echo ready; while read line; do echo \"got-$line\"; done";
    send(
        socket,
        &ToRunner::Start {
            sid: sid.into(),
            agent: "shell".into(),
            program: Program::Exec { argv: vec!["sh".into(), "-c".into(), script.into()] },
            cwd: cwd.to_str().unwrap().into(),
            cols: 80,
            rows: 24,
            env: Vec::new(),
            worktree: None,
        },
    )
    .await;
    assert!(matches!(next_text(socket).await, ToServer::Started { .. }));
    output_until(socket, sid, "ready", &mut Vec::new()).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_renewed_token_keeps_the_terminals_until_the_new_one_comes() {
    tokio::time::timeout(Duration::from_secs(60), async {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let home = tempfile::tempdir().unwrap();
        let (tokens, new_tokens) = mpsc::channel(4);
        let runner = tokio::spawn(link::run_with(settings(&listener, "pitwall_m_old"), local(home.path()), timing(WAIT), Some(new_tokens)));

        let (mut socket, _) = accept(&listener).await;
        hello(next_text(&mut socket).await);
        send(&mut socket, &welcome()).await;
        start_echo(&mut socket, "t-1", home.path()).await;

        // The token is renewed: the server cuts the runner off and refuses the old token.
        socket.close(None).await.unwrap();
        drop(socket);
        let headers = refuse(&listener, 401).await;
        assert_eq!(headers.get("authorization").unwrap(), "Bearer pitwall_m_old");
        assert!(no_dial(&listener, Duration::from_millis(500)).await, "it waits for a new token instead of dialing again");
        assert!(!runner.is_finished(), "and does not end");

        // Something that is not a token is not sent; the new token is.
        tokens.send(Token::new("salam, bu token deyil")).await.unwrap();
        assert!(no_dial(&listener, Duration::from_millis(400)).await, "not a token: still waiting");
        tokens.send(Token::new("pitwall_m_0123abcd")).await.unwrap();
        let (mut socket, headers) = accept(&listener).await;
        assert_eq!(headers.get("authorization").unwrap(), "Bearer pitwall_m_0123abcd");
        let (_, _, held) = hello(next_text(&mut socket).await);
        assert_eq!(held.iter().map(|h| (h.sid.as_str(), h.exited)).collect::<Vec<_>>(), [("t-1", false)], "the terminal is still there");
        send(&mut socket, &welcome()).await;

        // It still runs: what is typed comes back.
        socket.send_input("t-1", b"after\n").await;
        output_until(&mut socket, "t-1", "got-after", &mut Vec::new()).await;

        send(&mut socket, &ToRunner::Refused { reason: "done".into() }).await;
        let reason = tokio::time::timeout(WAIT, runner).await.expect("the runner did not stop").unwrap();
        assert!(reason.contains("done"), "{reason}");
    })
    .await
    .expect("the scenario took too long");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_a_new_token_the_terminals_end_when_the_grace_runs_out() {
    tokio::time::timeout(Duration::from_secs(60), async {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let home = tempfile::tempdir().unwrap();
        let (_tokens, new_tokens) = mpsc::channel(4);
        let runner = tokio::spawn(link::run_with(
            settings(&listener, "pitwall_m_old"),
            local(home.path()),
            timing(Duration::from_millis(700)),
            Some(new_tokens),
        ));
        let (mut socket, _) = accept(&listener).await;
        hello(next_text(&mut socket).await);
        send(&mut socket, &welcome()).await;
        start_echo(&mut socket, "t-1", home.path()).await;
        socket.close(None).await.unwrap();
        drop(socket);
        refuse(&listener, 401).await;
        let reason = tokio::time::timeout(WAIT, runner).await.expect("the runner did not stop").unwrap();
        assert!(reason.contains("does not take this token") && reason.contains("no new token came"), "{reason}");
    })
    .await
    .expect("the scenario took too long");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_token_never_taken_ends_the_runner_at_once() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let home = tempfile::tempdir().unwrap();
    let (_tokens, new_tokens) = mpsc::channel(4);
    let runner = tokio::spawn(link::run_with(settings(&listener, "pitwall_m_wrong"), local(home.path()), timing(WAIT), Some(new_tokens)));
    refuse(&listener, 401).await;
    let reason = tokio::time::timeout(Duration::from_secs(3), runner).await.expect("a wrong token ends the runner at once").unwrap();
    assert!(reason.contains("does not take this token"), "{reason}");
}

#[test]
fn only_a_member_token_is_tried() {
    assert!(Token::new("pitwall_m_0123abcdef").looks_right());
    for bad in ["", "pitwall_m_", "pitwall_s_0123", "salam", "pitwall_m_ab cd", "pitwall_m_ab;rm"] {
        assert!(!Token::new(bad).looks_right(), "{bad:?}");
    }
}

/// Typing into a terminal, as the server does.
trait Input {
    async fn send_input(&mut self, sid: &str, bytes: &[u8]);
}

impl Input for common::Socket {
    async fn send_input(&mut self, sid: &str, bytes: &[u8]) {
        use futures_util::SinkExt;
        self.send(Message::binary(pitwall_proto::encode_frame(sid, bytes))).await.unwrap();
    }
}
