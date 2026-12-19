//! A small server in the test drives a real runner over a socket: it starts
//! a terminal, reads its output, drops the socket, and finds the terminal
//! again when the runner dials back.
#![cfg(unix)]

mod common;

use std::time::Duration;

use common::{WAIT, accept, hello, next, next_text, output_until, send, welcome};
use futures_util::{SinkExt, StreamExt};
use pitwall_proto::{Answer, Ask, Program, ToRunner, ToServer, decode_frame, encode_frame};
use pitwall_runner::agents::Lookup;
use pitwall_runner::config::{Server, Settings, Token};
use pitwall_runner::link::{self, Timing};
use pitwall_runner::terms::Local;
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn terminals_outlive_a_dropped_socket() {
    tokio::time::timeout(Duration::from_secs(60), scenario()).await.expect("the scenario took too long");
}

async fn scenario() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let home = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(home.path().join("app/.git")).unwrap();
    std::fs::write(home.path().join("app/notes.txt"), "salam").unwrap();
    let settings = Settings {
        server: Server::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap(),
        token: Token::new("pitwall_m_test"),
        host: "testbox".into(),
        shell: None,
    };
    let local = Local { lookup: Lookup::from_env(), shell: None, home: Some(home.path().to_path_buf()), env_remove: Vec::new() };
    let timing = Timing {
        ping: Duration::from_millis(200),
        dead: Duration::from_millis(1500),
        // Longer than the terminal's pause below, so it prints while no socket is there.
        backoff: Duration::from_millis(700),
        max_backoff: Duration::from_millis(700),
        handshake: Duration::from_secs(5),
        ..Timing::default()
    };
    let runner = tokio::spawn(link::run(settings, local, timing));

    // 1. The runner dials with its token and no Origin, says Hello, and pings.
    let (mut socket, headers) = accept(&listener).await;
    assert_eq!(headers.get("authorization").unwrap(), "Bearer pitwall_m_test");
    assert!(headers.get("origin").is_none());
    let (host, _agents, sessions) = hello(next_text(&mut socket).await);
    assert_eq!(host, "testbox");
    assert!(sessions.is_empty());
    send(&mut socket, &welcome()).await;
    let ping = tokio::time::timeout(WAIT, socket.next()).await.unwrap().unwrap().unwrap();
    assert!(matches!(ping, Message::Ping(_)), "{ping:?}");

    // 2. Start: the terminal runs in the folder, with the session's variables.
    let cwd = home.path().join("app");
    let script = "echo \"ready-$PITWALL_SESSION in $(pwd)\"; while read line; do sleep 0.2; echo \"got-$line\"; done";
    send(
        &mut socket,
        &ToRunner::Start {
            sid: "t-1".into(),
            agent: "shell".into(),
            program: Program::Exec { argv: vec!["sh".into(), "-c".into(), script.into()] },
            cwd: cwd.to_str().unwrap().into(),
            cols: 100,
            rows: 30,
            env: vec![
                ("PITWALL_SESSION".into(), "t-1".into()),
                ("PITWALL_TOKEN".into(), "pitwall_s_t1".into()),
                ("PITWALL_URL".into(), "http://127.0.0.1/mcp".into()),
            ],
            worktree: None,
        },
    )
    .await;
    match next_text(&mut socket).await {
        ToServer::Started { sid, pid } => {
            assert_eq!(sid, "t-1");
            assert!(pid.is_some());
        }
        other => panic!("not started: {other:?}"),
    }
    let mut texts = Vec::new();
    let real_cwd = cwd.canonicalize().unwrap();
    output_until(&mut socket, "t-1", &format!("ready-t-1 in {}", real_cwd.display()), &mut texts).await;

    // A program this computer does not have fails, and no session is left.
    send(
        &mut socket,
        &ToRunner::Start {
            sid: "t-2".into(),
            agent: "nope".into(),
            program: Program::Exec { argv: vec!["pitwall-no-such-program".into()] },
            cwd: cwd.to_str().unwrap().into(),
            cols: 80,
            rows: 24,
            env: Vec::new(),
            worktree: None,
        },
    )
    .await;
    match next_text(&mut socket).await {
        ToServer::Failed { sid, error } => {
            assert_eq!(sid, "t-2");
            assert!(error.contains("not found"), "{error}");
        }
        other => panic!("not failed: {other:?}"),
    }

    // 3. Input, then the socket drops before the answer is printed.
    socket.send(Message::binary(encode_frame("t-1", b"a\n"))).await.unwrap();
    drop(socket);

    // 4. The runner dials again and still holds t-1, with its token; what it
    //    printed meanwhile comes without asking.
    let (mut socket, _) = accept(&listener).await;
    let (_, _, sessions) = hello(next_text(&mut socket).await);
    assert_eq!(sessions.len(), 1, "{sessions:?}");
    let held = &sessions[0];
    assert_eq!((held.sid.as_str(), held.agent.as_str(), held.token.as_str()), ("t-1", "shell", "pitwall_s_t1"));
    assert_eq!((held.cols, held.rows, held.exited), (100, 30, false));
    send(&mut socket, &welcome()).await;
    output_until(&mut socket, "t-1", "got-a", &mut texts).await;

    // Live again: input in, output out.
    socket.send(Message::binary(encode_frame("t-1", b"b\n"))).await.unwrap();
    output_until(&mut socket, "t-1", "got-b", &mut texts).await;

    // Replay: the whole history in one frame.
    send(&mut socket, &ToRunner::Replay { sid: "t-1".into() }).await;
    let Message::Binary(frame) = next(&mut socket).await else { panic!("no replay frame") };
    let (sid, bytes) = decode_frame(&frame).unwrap();
    let all = String::from_utf8_lossy(bytes);
    assert_eq!(sid, "t-1");
    assert!(all.contains("ready-t-1") && all.contains("got-a") && all.contains("got-b"), "{all:?}");

    // Questions about the computer.
    send(&mut socket, &ToRunner::Ask { req: 7, ask: Ask::Dirs { path: String::new() } }).await;
    match next_text(&mut socket).await {
        ToServer::Answer { req: 7, answer: Answer::Dirs { dirs, .. } } => {
            assert!(dirs.iter().any(|d| d.name == "app" && d.git), "{dirs:?}");
        }
        other => panic!("not dirs: {other:?}"),
    }
    let root = cwd.to_str().unwrap().to_string();
    send(&mut socket, &ToRunner::Ask { req: 8, ask: Ask::Read { root: root.clone(), path: "notes.txt".into() } }).await;
    match next_text(&mut socket).await {
        ToServer::Answer { req: 8, answer: Answer::Value { value } } => assert_eq!(value["text"], "salam"),
        other => panic!("not a file: {other:?}"),
    }
    send(&mut socket, &ToRunner::Ask { req: 9, ask: Ask::Read { root, path: "../../etc/passwd".into() } }).await;
    match next_text(&mut socket).await {
        ToServer::Answer { req: 9, answer: Answer::Error { message } } => assert!(message.contains("outside"), "{message}"),
        other => panic!("not refused: {other:?}"),
    }

    // 5. A server that stops answering counts as gone: the runner dials again.
    tokio::time::sleep(Duration::from_millis(2500)).await;
    let (mut socket, _) = accept(&listener).await;
    let (_, _, sessions) = hello(next_text(&mut socket).await);
    assert_eq!(sessions.iter().map(|s| s.sid.as_str()).collect::<Vec<_>>(), ["t-1"]);
    send(&mut socket, &welcome()).await;

    // 6. Stop ends it; the process's exit is not reported for a stopped session.
    send(&mut socket, &ToRunner::Stop { sid: "t-1".into() }).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    socket.close(None).await.unwrap();
    drop(socket);

    // 7. Nothing is held any more; a refusal ends the runner.
    let (mut socket, _) = accept(&listener).await;
    let (_, _, sessions) = hello(next_text(&mut socket).await);
    assert!(sessions.is_empty(), "{sessions:?}");
    send(&mut socket, &ToRunner::Refused { reason: "update pitwall-runner".into() }).await;
    let reason = tokio::time::timeout(WAIT, runner).await.expect("the runner did not stop").unwrap();
    assert!(reason.contains("update pitwall-runner"), "{reason}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_ended_process_is_reported_once_and_kept_until_stop() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let home = tempfile::tempdir().unwrap();
    let settings = Settings {
        server: Server::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap(),
        token: Token::new("pitwall_m_test"),
        host: "testbox".into(),
        shell: None,
    };
    let local = Local { lookup: Lookup::from_env(), shell: None, home: Some(home.path().to_path_buf()), env_remove: Vec::new() };
    let timing = Timing { backoff: Duration::from_millis(100), max_backoff: Duration::from_millis(100), ..Timing::default() };
    let runner = tokio::spawn(link::run(settings, local, timing));

    let (mut socket, _) = accept(&listener).await;
    hello(next_text(&mut socket).await);
    send(&mut socket, &welcome()).await;
    send(
        &mut socket,
        &ToRunner::Start {
            sid: "e-1".into(),
            agent: "shell".into(),
            program: Program::Exec { argv: vec!["sh".into(), "-c".into(), "echo bye; exit 3".into()] },
            cwd: String::new(),
            cols: 80,
            rows: 24,
            env: Vec::new(),
            worktree: None,
        },
    )
    .await;
    assert!(matches!(next_text(&mut socket).await, ToServer::Started { .. }));
    let mut texts = Vec::new();
    output_until(&mut socket, "e-1", "bye", &mut texts).await;
    let exit = match texts.pop() {
        Some(exit) => exit,
        None => next_text(&mut socket).await,
    };
    assert_eq!(exit, ToServer::Exit { sid: "e-1".into(), code: Some(3) });

    // After a reconnect it is still held, as ended, and not reported again.
    drop(socket);
    let (mut socket, _) = accept(&listener).await;
    let (_, _, sessions) = hello(next_text(&mut socket).await);
    assert_eq!(sessions.len(), 1);
    assert!(sessions[0].exited);
    assert_eq!(sessions[0].code, Some(3));
    send(&mut socket, &welcome()).await;
    send(&mut socket, &ToRunner::Ask { req: 1, ask: Ask::Dirs { path: String::new() } }).await;
    assert!(matches!(next_text(&mut socket).await, ToServer::Answer { req: 1, .. }), "no second Exit before the answer");
    runner.abort();
}
