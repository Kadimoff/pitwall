//! A `Start` with a worktree opens the terminal in the card's own git
//! worktree (T-153), through a real runner and a test server.
#![cfg(unix)]

mod common;

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use common::{accept, hello, next_text, output_until, send, welcome};
use pitwall_proto::{Program, ToRunner, ToServer};
use pitwall_runner::agents::Lookup;
use pitwall_runner::config::{Server, Settings, Token};
use pitwall_runner::link::{self, Timing};
use pitwall_runner::terms::{Local, StartSpec, Terms};
use tokio::net::TcpListener;

fn git(dir: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"])
        .args(args)
        .current_dir(dir)
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .output()
        .expect("the tests need git");
    assert!(output.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&output.stderr));
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

/// A repo with one commit.
fn repo(parent: &Path) -> PathBuf {
    let root = parent.join("app");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("README.md"), "app\n").unwrap();
    git(&root, &["init", "-q"]);
    git(&root, &["add", "."]);
    git(&root, &["commit", "-q", "--no-verify", "-m", "init"]);
    root
}

fn local(lookup: Lookup, home: &Path) -> Local {
    Local { lookup, shell: None, home: Some(home.to_path_buf()), env_remove: Vec::new() }
}

fn start(sid: &str, cwd: &Path, worktree: &str, script: &str) -> ToRunner {
    ToRunner::Start {
        sid: sid.into(),
        agent: "shell".into(),
        program: Program::Exec { argv: vec!["sh".into(), "-c".into(), script.into()] },
        cwd: cwd.to_str().unwrap().into(),
        cols: 80,
        rows: 24,
        env: Vec::new(),
        worktree: Some(worktree.into()),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_card_opens_in_its_own_worktree() {
    let tmp = tempfile::tempdir().unwrap();
    let root = repo(tmp.path());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let settings = Settings {
        server: Server::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap(),
        token: Token::new("pitwall_m_test"),
        host: "testbox".into(),
        shell: None,
    };
    let runner = tokio::spawn(link::run(settings, local(Lookup::from_env(), tmp.path()), Timing::default()));
    let (mut socket, _) = accept(&listener).await;
    hello(next_text(&mut socket).await);
    send(&mut socket, &welcome()).await;

    let script = "echo \"at=$(pwd) on=$(git symbolic-ref --short HEAD)\"; sleep 30";
    send(&mut socket, &start("w-1", &root, "pitwall/besir/backend", script)).await;
    assert!(matches!(next_text(&mut socket).await, ToServer::Started { .. }));
    let real = root.canonicalize().unwrap().join(".pitwall/worktrees/backend");
    let mut texts = Vec::new();
    output_until(&mut socket, "w-1", &format!("at={} on=pitwall/besir/backend", real.display()), &mut texts).await;
    assert_eq!(git(&root, &["status", "--porcelain"]), "", "the repo does not list the worktree");

    // The same card again, after the first one is closed: the same worktree.
    send(&mut socket, &ToRunner::Stop { sid: "w-1".into() }).await;
    std::fs::write(real.join("work.txt"), "kept").unwrap();
    send(&mut socket, &start("w-2", &root, "pitwall/besir/backend", "cat work.txt; echo; sleep 30")).await;
    assert!(matches!(next_text(&mut socket).await, ToServer::Started { .. }));
    output_until(&mut socket, "w-2", "kept", &mut texts).await;

    // Not a repo: the card opens in the folder itself, without a worktree (T-156).
    let plain = tmp.path().join("plain");
    std::fs::create_dir(&plain).unwrap();
    send(&mut socket, &start("w-3", &plain, "pitwall/besir/x", "echo \"in=$(pwd)\"; sleep 30")).await;
    assert!(matches!(next_text(&mut socket).await, ToServer::Started { .. }));
    output_until(&mut socket, "w-3", &format!("in={}", plain.canonicalize().unwrap().display()), &mut texts).await;
    assert!(!plain.join(".pitwall").exists(), "no worktree folder is made");
    // A branch outside pitwall/: refused.
    send(&mut socket, &start("w-4", &root, "main", "echo ran")).await;
    match next_text(&mut socket).await {
        ToServer::Failed { error, .. } => assert!(error.contains("must start with pitwall/"), "{error}"),
        other => panic!("not failed: {other:?}"),
    }
    runner.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_stop_while_the_worktree_is_made_ends_the_session() {
    let tmp = tempfile::tempdir().unwrap();
    let root = repo(tmp.path());
    // A slow git in front of the real one.
    let real_git = Lookup::from_env().find("git").expect("the tests need git");
    let slow = tmp.path().join("slow-bin");
    std::fs::create_dir(&slow).unwrap();
    let script = slow.join("git");
    std::fs::write(&script, format!("#!/bin/sh\nsleep 0.2\nexec '{}' \"$@\"\n", real_git.display())).unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let path = std::env::join_paths(std::iter::once(slow).chain(std::env::split_paths(&std::env::var_os("PATH").unwrap()))).unwrap();
    let local = local(Lookup::new(Some(path), Vec::new(), None), tmp.path());

    let terms = std::sync::Arc::new(Terms::default());
    let spec = StartSpec {
        sid: "s-1".into(),
        agent: "shell".into(),
        program: Program::Exec { argv: vec!["sh".into(), "-c".into(), "sleep 30".into()] },
        cwd: root.to_str().unwrap().into(),
        size: pitwall_pty::Size { cols: 80, rows: 24 },
        env: Vec::new(),
        worktree: Some("pitwall/besir/slow".into()),
    };
    let opening = {
        let (terms, local, spec) = (std::sync::Arc::clone(&terms), local.clone(), spec.clone());
        tokio::spawn(async move { terms.open(spec, &local).await })
    };
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(terms.stop("s-1"), "a session being prepared can be stopped");
    // The same id cannot start twice meanwhile.
    let twice = terms.open(spec, &local).await;
    assert!(twice.is_err_and(|e| e.contains("already runs here")));
    let opened = tokio::time::timeout(Duration::from_secs(20), opening).await.unwrap().unwrap();
    assert!(matches!(opened, Ok(None)), "stopped before it started");
    assert!(terms.get("s-1").is_none() && terms.held().is_empty());
    assert!(root.join(".pitwall/worktrees/slow").exists(), "the worktree stays for the next time");
}
