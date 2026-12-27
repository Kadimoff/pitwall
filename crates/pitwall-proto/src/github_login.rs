//! Signing in to GitHub from the board (D-025): the person's own runner (in
//! local mode the server on their computer) runs `gh auth login`, and the
//! page shows the one-time code it prints. The person types the code on
//! github.com; `gh` then keeps the token on their computer. Only the code,
//! the address and how it ended ever leave it.

use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

/// Where the code is typed.
pub const URL: &str = "https://github.com/login/device";
/// How long `gh` may take to print the code.
const CODE_WAIT: Duration = Duration::from_secs(20);
/// GitHub's codes live 15 minutes; a sign-in older than that is ended.
const LIFE: Duration = Duration::from_secs(15 * 60);

#[derive(Debug, Clone, PartialEq, Eq)]
enum State {
    /// Nobody is signing in.
    Idle,
    /// `gh` runs, and has printed the code or is about to.
    Waiting { code: Option<String> },
    Done,
    Failed(String),
}

/// The one sign-in of this process.
struct Login {
    /// Counts sign-ins, so an ended one's thread does not touch the next.
    serial: u64,
    started: Option<Instant>,
    state: State,
}

static LOGIN: Mutex<Login> = Mutex::new(Login { serial: 0, started: None, state: State::Idle });

fn lock() -> std::sync::MutexGuard<'static, Login> {
    LOGIN.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The one-time code in a line `gh` prints: `ABCD-1234`.
fn code_in(line: &str) -> Option<String> {
    line.split(|c: char| !(c.is_ascii_alphanumeric() || c == '-'))
        .find(|word| {
            word.len() == 9
                && word.bytes().enumerate().all(|(i, b)| if i == 4 { b == b'-' } else { b.is_ascii_uppercase() || b.is_ascii_digit() })
        })
        .map(str::to_string)
}

fn shape(state: &State) -> Value {
    match state {
        State::Idle => json!({ "state": "idle" }),
        State::Waiting { code } => json!({ "state": "waiting", "code": code, "url": URL }),
        State::Done => json!({ "state": "done" }),
        State::Failed(error) => json!({ "state": "failed", "error": error }),
    }
}

/// How the sign-in stands: `{state: idle | waiting | done | failed, code?, url?, error?}`.
pub fn state() -> Value {
    shape(&lock().state)
}

/// Starts a sign-in with `gh` at `program`, or joins the one under way;
/// answers once the code is there. Blocking.
pub fn start(program: &Path) -> Result<Value, String> {
    let serial = {
        let mut login = lock();
        let live = login.started.is_some_and(|at| at.elapsed() < LIFE);
        if matches!(login.state, State::Waiting { .. }) && live {
            login.serial
        } else {
            let mut child = Command::new(program)
                .args(["auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--skip-ssh-key", "--web"])
                .env("GH_PROMPT_DISABLED", "1")
                .env("GH_NO_UPDATE_NOTIFIER", "1")
                .env("NO_COLOR", "1")
                .env("LC_ALL", "C")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .map_err(|err| format!("gh işə düşmədi: {err}"))?;
            let stderr = child.stderr.take().ok_or("no gh output")?;
            login.serial += 1;
            login.started = Some(Instant::now());
            login.state = State::Waiting { code: None };
            let serial = login.serial;
            std::thread::spawn(move || follow(serial, child, BufReader::new(stderr)));
            serial
        }
    };
    let asked = Instant::now();
    loop {
        {
            let login = lock();
            if login.serial != serial || !matches!(login.state, State::Waiting { code: None }) {
                return Ok(shape(&login.state));
            }
        }
        if asked.elapsed() > CODE_WAIT {
            return Err(format!("gh {} saniyədə GitHub kodunu vermədi: internetə bax və yenə yoxla", CODE_WAIT.as_secs()));
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Reads what `gh` says until it ends, then notes how it went.
fn follow(serial: u64, mut child: Child, stderr: impl BufRead + Send + 'static) {
    let reader = std::thread::spawn(move || {
        let mut said = String::new();
        for line in stderr.lines().map_while(Result::ok) {
            if let Some(code) = code_in(&line) {
                let mut login = lock();
                if login.serial == serial && matches!(login.state, State::Waiting { .. }) {
                    login.state = State::Waiting { code: Some(code) };
                }
            } else if !line.trim().is_empty() && !line.contains(URL) {
                said = line;
            }
        }
        said
    });
    let started = Instant::now();
    let ended = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status.success()),
            Ok(None) if started.elapsed() > LIFE => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
            Err(_) => break Some(false),
        }
    };
    let said = reader.join().unwrap_or_default();
    let mut login = lock();
    if login.serial != serial {
        return;
    }
    login.state = match ended {
        Some(true) => State::Done,
        None => State::Failed("kodun vaxtı bitdi: yenidən qoşul".into()),
        Some(false) => {
            let line: String = said.trim().chars().take(300).collect();
            State::Failed(if line.is_empty() { "gh girişi alınmadı: yenidən qoşul".into() } else { format!("gh: {line}") })
        }
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_code_is_found_however_gh_words_it() {
        assert_eq!(code_in("! First copy your one-time code: AB12-9XYZ").as_deref(), Some("AB12-9XYZ"));
        assert_eq!(code_in("! One-time code (AB12-9XYZ) copied to clipboard").as_deref(), Some("AB12-9XYZ"));
        assert_eq!(code_in("Open this URL to continue in your web browser: https://github.com/login/device"), None);
        assert_eq!(code_in("one-time"), None);
    }

    /// One test, since the process has one sign-in.
    #[cfg(unix)]
    #[test]
    fn a_sign_in_shows_its_code_is_joined_and_ends_done_or_failed() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("pitwall-gh-login-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let script = |name: &str, body: &str| {
            let path = dir.join(name);
            std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        };
        let until = |wanted: &str| {
            let at = Instant::now();
            while state()["state"] != wanted {
                assert!(at.elapsed() < Duration::from_secs(10), "{}", state());
                std::thread::sleep(Duration::from_millis(20));
            }
        };
        assert_eq!(state(), json!({ "state": "idle" }));
        let go = dir.join("go");
        let good = script("good", &format!("echo \"code (AB12-9XYZ) $1\" >&2\nwhile [ ! -e '{}' ]; do sleep 0.05; done\necho ghp_SECRET", go.display()));
        let waiting = json!({ "state": "waiting", "code": "AB12-9XYZ", "url": URL });
        assert_eq!(start(&good).unwrap(), waiting);
        assert_eq!(start(Path::new("/no/such/gh")).unwrap(), waiting, "the one under way is joined");
        std::fs::write(&go, "").unwrap();
        until("done");
        assert_eq!(state(), json!({ "state": "done" }), "nothing gh printed is passed on");

        let bad = script("bad", "echo 'GH_TOKEN is being used' >&2\nexit 1");
        start(&bad).unwrap();
        until("failed");
        assert!(state()["error"].as_str().unwrap().contains("GH_TOKEN is being used"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
