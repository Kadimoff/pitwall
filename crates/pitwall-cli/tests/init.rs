//! `pitwall init` (S-83), run as the real binary: it makes the task folders,
//! keeps what is there, and `pitwall serve` in that folder has task tools.

use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const PITWALL: &str = env!("CARGO_BIN_EXE_pitwall");

fn init(dir: &Path) -> String {
    let out = Command::new(PITWALL).arg("init").arg(dir).output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8(out.stdout).unwrap()
}

#[test]
fn init_makes_the_folders_and_keeps_what_is_there() {
    let dir = tempfile::tempdir().unwrap();
    let first = init(dir.path());
    for path in ["obsidian/Başla.md", "obsidian/Proses/Agent protokolu.md", "obsidian/Şablonlar/Tapşırıq.md", "obsidian/Tapşırıqlar/.gitkeep", "obsidian/Jurnal/.gitkeep"] {
        assert!(first.contains(&format!("created  {path}")), "{first}");
        assert!(dir.path().join(path).is_file(), "{path}");
    }
    assert!(first.contains("pitwall serve --local"), "{first}");

    std::fs::write(dir.path().join("obsidian/Başla.md"), "mine").unwrap();
    let second = init(dir.path());
    assert!(!second.contains("created"), "{second}");
    assert!(second.contains("kept     obsidian/Başla.md"), "{second}");
    assert_eq!(std::fs::read_to_string(dir.path().join("obsidian/Başla.md")).unwrap(), "mine");

    let missing = Command::new(PITWALL).arg("init").arg(dir.path().join("nope")).output().unwrap();
    assert!(!missing.status.success());
}

/// `pitwall serve` in a folder `init` made: the task tools are on; without it they are off and the log says `pitwall init`.
#[test]
fn serve_in_an_initialized_folder_has_task_tools() {
    let home = tempfile::tempdir().unwrap();
    let agents = home.path().join("agents.yaml");
    for (initialized, port, expect) in [(false, 7741, "pitwall init"), (true, 7742, "task tools at")] {
        let dir = tempfile::tempdir().unwrap();
        if initialized {
            init(dir.path());
        }
        let mut server = Command::new(PITWALL)
            .args(["serve", "--local", "--port", &port.to_string(), "--agents"])
            .arg(&agents)
            .arg("--board")
            .arg(dir.path().join("board.canvas"))
            .current_dir(dir.path())
            .env("HOME", home.path())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut log = String::new();
        let deadline = Instant::now() + Duration::from_secs(20);
        let stderr = server.stderr.take().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            use std::io::BufRead;
            for line in std::io::BufReader::new(stderr).lines().map_while(Result::ok) {
                let _ = tx.send(line);
            }
        });
        while !log.contains("listening on") && Instant::now() < deadline {
            if let Ok(line) = rx.recv_timeout(Duration::from_millis(200)) {
                log.push_str(&line);
                log.push('\n');
            }
        }
        // The task-tools line comes right after «listening».
        while let Ok(line) = rx.recv_timeout(Duration::from_millis(500)) {
            log.push_str(&line);
            log.push('\n');
        }
        server.kill().unwrap();
        server.wait().unwrap();
        assert!(log.contains(expect), "initialized: {initialized}\n{log}");
    }
}
