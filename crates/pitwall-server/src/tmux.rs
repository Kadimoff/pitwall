//! Terminals that outlive the server (T-220): on the person's own computer
//! each one can run in a tmux server of Pitwall's own (`tmux -L
//! pitwall-<port>`), which goes on when Pitwall is restarted or replaced. The
//! next run finds them there and puts them back under the same ids.
//!
//! Pitwall speaks tmux's control mode (`tmux -C`), one client per terminal:
//! the program's output arrives byte for byte as it was written (`%output`),
//! not as tmux would draw it, so cards, scrollback, loops and the output
//! viewer work as with a plain PTY. Input goes back as bytes too
//! (`send-keys -H`).
//!
//! What differs from a plain PTY:
//! - tmux answers the program's questions to the terminal (its type, the
//!   cursor's place …), also while no page is open. The page's xterm answers
//!   them as well: those second answers are dropped ([`is_reply`]).
//! - after a restart the screen and up to [`HISTORY_LINES`] lines are read
//!   back from tmux, with the modes the program had set.
//! - the tmux server must not be a child of a systemd service, which ends all
//!   of its processes when it stops: there it starts in a scope of its own.

use std::ffi::{OsStr, OsString};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use pitwall_pty::{Program, Signal, Size, Spec};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdout, Command};
use tokio::sync::mpsc;

use crate::sessions::{Flags, Live};

/// The first version with the formats used here (`pane_private_modes`).
const OLDEST: (u32, u32) = (3, 8);
/// Lines of a terminal tmux keeps for the next run.
const HISTORY_LINES: u32 = 5000;
/// How long tmux may take to open a terminal or attach to one.
const ANSWER: Duration = Duration::from_secs(10);
/// Input bytes per `send-keys`.
const KEYS: usize = 1024;
/// After tmux has hung up on a terminal's program, before it is killed.
const HANG_UP: Duration = Duration::from_millis(300);
/// The session option that says what a terminal is.
const ABOUT: &str = "@pitwall";

/// What the next run needs to know of a terminal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct About {
    agent: String,
    yolo: bool,
    resumed: bool,
    github: bool,
    started_ms: u64,
    /// The board it was opened on: another board on this port leaves it alone.
    board: String,
}

/// A terminal an earlier run left.
pub struct Found {
    pub id: String,
    pub agent: String,
    pub flags: Flags,
    pub started_ms: u64,
}

/// Pitwall's own tmux server.
#[derive(Debug, Clone)]
pub struct Tmux {
    program: PathBuf,
    socket: String,
    board: String,
    /// `systemd-run`, when this process is part of a systemd service.
    scope: Option<PathBuf>,
}

fn on_path(name: &str) -> Option<PathBuf> {
    std::env::split_paths(&std::env::var_os("PATH")?).map(|dir| dir.join(name)).find(|p| p.is_file())
}

/// `tmux 3.8a` → (3, 8).
fn version(said: &str) -> Option<(u32, u32)> {
    let (major, minor) = said.trim().strip_prefix("tmux ")?.trim_start_matches("next-").split_once('.')?;
    let minor: String = minor.chars().take_while(char::is_ascii_digit).collect();
    Some((major.parse().ok()?, minor.parse().ok()?))
}

impl Tmux {
    /// The tmux on `PATH`, with a socket for the board on `port`.
    pub fn find(port: u16, board: &Path) -> Result<Self, String> {
        let program = on_path("tmux").ok_or("tmux is not installed")?;
        Self::with(program, format!("pitwall-{port}"), board, std::env::var_os("INVOCATION_ID").and_then(|_| on_path("systemd-run")))
    }

    /// `program` on `socket`. `scope`: the `systemd-run` to start its server with.
    pub fn with(program: PathBuf, socket: String, board: &Path, scope: Option<PathBuf>) -> Result<Self, String> {
        let said = std::process::Command::new(&program).arg("-V").output().map_err(|err| format!("{}: {err}", program.display()))?;
        let said = String::from_utf8_lossy(&said.stdout).trim().to_string();
        if version(&said).is_none_or(|v| v < OLDEST) {
            return Err(format!("tmux {}.{} or newer is needed, this is '{said}'", OLDEST.0, OLDEST.1));
        }
        let board = std::path::absolute(board).unwrap_or_else(|_| board.to_path_buf()).to_string_lossy().into_owned();
        Ok(Self { program, socket, board, scope })
    }

    pub fn socket(&self) -> &str {
        &self.socket
    }

    fn args(&self) -> [&OsStr; 4] {
        // The person's own ~/.tmux.conf is for their own tmux.
        ["-L".as_ref(), self.socket.as_ref(), "-f".as_ref(), "/dev/null".as_ref()]
    }

    /// Runs one tmux command to its end; what it printed, or why it failed.
    async fn ask(&self, args: &[&str]) -> Result<String, String> {
        let mut command = Command::new(&self.program);
        command.args(self.args()).args(args).stdin(Stdio::null()).kill_on_drop(true);
        let output = tokio::time::timeout(ANSWER, command.output()).await.map_err(|_| "tmux does not answer")?.map_err(|err| format!("tmux: {err}"))?;
        if output.status.success() {
            Ok(String::from_utf8_lossy(&output.stdout).into_owned())
        } else {
            Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
        }
    }

    /// The terminals of this board an earlier run left.
    pub async fn left(&self) -> Vec<Found> {
        // No server yet is an error too: nothing was left.
        let Ok(list) = self.ask(&["list-sessions", "-F", &format!("#{{session_name}} #{{{ABOUT}}}")]).await else { return Vec::new() };
        list.lines()
            .filter_map(|line| {
                let (id, about) = line.split_once(' ')?;
                let about: About = serde_json::from_slice(&from_hex(about)?).ok()?;
                (about.board == self.board).then(|| Found {
                    id: id.to_string(),
                    flags: Flags { yolo: about.yolo, resumed: about.resumed, github: about.github },
                    agent: about.agent,
                    started_ms: about.started_ms,
                })
            })
            .collect()
    }

    /// Opens a terminal for `spec` and attaches to it.
    pub async fn open(&self, id: &str, agent: &str, flags: Flags, started_ms: u64, spec: &Spec) -> Result<Opened, String> {
        let about = About { agent: agent.into(), yolo: flags.yolo, resumed: flags.resumed, github: flags.github, started_ms, board: self.board.clone() };
        let about = to_hex(&serde_json::to_vec(&about).map_err(|err| err.to_string())?);
        let launcher = Launcher::write(&format!("{}-{id}", self.socket), spec).map_err(|err| format!("cannot write the terminal's start: {err}"))?;
        let mut command = match &self.scope {
            Some(systemd_run) => {
                let mut command = Command::new(systemd_run);
                command.args(["--user", "--scope", "--quiet", "--collect", "--description=Pitwall terminals", "--"]).arg(&self.program);
                command
            }
            None => Command::new(&self.program),
        };
        command.args(self.args()).arg("-C").arg("start-server");
        let lines = HISTORY_LINES.to_string();
        for (name, value) in [
            // The output goes to xterm.js as it is, not to a tmux screen.
            ("default-terminal", "xterm-256color"),
            // An ended terminal stays until its exit code is read.
            ("remain-on-exit", "on"),
            ("remain-on-exit-format", ""),
            ("history-limit", lines.as_str()),
            // For a person who attaches to it in a terminal of their own.
            ("status", "off"),
            ("mouse", "on"),
        ] {
            command.args([";", "set-option", "-g", name, value]);
        }
        let (cols, rows) = (spec.size.cols.max(1).to_string(), spec.size.rows.max(1).to_string());
        command.args([";", "new-session", "-s", id, "-n", agent, "-x", &cols, "-y", &rows, "-c"]).arg(&spec.cwd);
        // `sh` stays above the program (see `Kept::signal`).
        command.arg(format!("exec sh {}", quoted(launcher.0.as_os_str())?));
        command.args([";", "set-option", "-t", &format!("={id}:"), ABOUT, &about]);
        for name in &spec.env_remove {
            command.env_remove(name);
        }
        let greeted = async {
            let mut link = Link::start(command)?;
            link.send(&format!("refresh-client -C {cols}x{rows}"));
            let hello = link.greet(id, false).await?;
            Ok((link, hello))
        };
        match greeted.await {
            Ok((link, hello)) => Ok(Opened { link, pid: hello.pid, size: spec.size, screen: hello.screen }),
            Err(err) => {
                // Half made: nobody would find it again.
                let _ = std::fs::remove_file(&launcher.0);
                let _ = self.ask(&["kill-session", "-t", &format!("={id}")]).await;
                Err(err)
            }
        }
    }

    /// Attaches to terminal `id`; its screen so far comes first.
    pub async fn attach(&self, id: &str) -> Result<Opened, String> {
        let mut command = Command::new(&self.program);
        command.args(self.args()).args(["-C", "attach-session", "-t", &format!("={id}")]);
        let mut link = Link::start(command)?;
        let hello = link.greet(id, true).await?;
        // Without a size of its own the client would be 80 by 24, and the program with it.
        link.send(&format!("refresh-client -C {}x{}", hello.size.cols, hello.size.rows));
        Ok(Opened { link, pid: hello.pid, size: hello.size, screen: hello.screen })
    }

    /// Ends terminal `id` and its program `pid`. Does not block.
    pub fn end(&self, id: &str, pid: u32) {
        let mut command = std::process::Command::new(&self.program);
        command.args(self.args()).args(["kill-session", "-t", &format!("={id}")]);
        command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        let ended = std::thread::Builder::new().name("pitwall-tmux-end".into()).spawn(move || {
            // The program, and the job in front if that is another one.
            let mut groups = vec![pid];
            groups.extend(foreground(pid).filter(|group| *group != pid));
            let before: Vec<Vec<u32>> = groups.iter().map(|group| members(*group)).collect();
            let _ = command.status();
            std::thread::sleep(HANG_UP);
            for (group, before) in groups.into_iter().zip(before) {
                // Some of the same processes: the number is not another group's by now.
                if members(group).iter().any(|pid| before.contains(pid)) {
                    kill_group(group, KILL);
                }
            }
        });
        if let Err(err) = ended {
            tracing::warn!(%id, %err, "the terminal is not ended");
        }
    }
}

// ── starting the program ───────────────────────────────────────

/// A script that starts a terminal's program with exactly this server's
/// variables, and deletes itself. A file for its owner only: on a command
/// line every user of the computer could read the variables (`agent.env`).
struct Launcher(PathBuf);

fn quoted(text: &OsStr) -> Result<String, String> {
    let text = text.to_str().ok_or("not valid UTF-8")?;
    Ok(format!("'{}'", text.replace('\'', r"'\''")))
}

impl Launcher {
    fn write(name: &str, spec: &Spec) -> std::io::Result<Self> {
        let dir = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from).filter(|d| d.is_dir()).unwrap_or_else(std::env::temp_dir);
        let path = dir.join(format!("{name}.start"));
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        options.open(&path)?.write_all(script(spec, std::env::vars_os()).as_bytes())?;
        Ok(Self(path))
    }
}

fn script(spec: &Spec, inherited: impl Iterator<Item = (OsString, OsString)>) -> String {
    // The tmux server was started by an earlier run perhaps: its variables are old.
    let mut script = String::from("rm -f -- \"$0\"\nunset TMUX TMUX_PANE TERM_PROGRAM TERM_PROGRAM_VERSION\n");
    let name_ok = |name: &str| !name.is_empty() && !name.starts_with(|c: char| c.is_ascii_digit()) && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
    for name in spec.env_remove.iter().filter_map(|n| n.to_str()).filter(|n| name_ok(n)) {
        script += &format!("unset {name}\n");
    }
    // tmux's own, and the shell's.
    let skip = ["TMUX", "TMUX_PANE", "TERM", "PWD", "OLDPWD", "SHLVL", "_"];
    let kept = inherited.filter(|(name, _)| !spec.env_remove.contains(name) && !skip.iter().any(|s| name == s));
    let terminal = [("TERM", "xterm-256color"), ("COLORTERM", "truecolor")].map(|(n, v)| (n.into(), v.into()));
    for (name, value) in kept.chain(spec.env.iter().cloned()).chain(terminal) {
        if let (Some(name), Ok(value)) = (name.to_str().filter(|n| name_ok(n)), quoted(&value)) {
            script += &format!("export {name}={value}\n");
        }
    }
    script += &match &spec.program {
        Program::Shell => "\"${SHELL:-/bin/sh}\" -l\nexit $?\n".to_string(),
        Program::Exec { program, args } => {
            let words: Vec<String> = std::iter::once(program).chain(args).filter_map(|word| quoted(word).ok()).collect();
            format!("{}\nexit $?\n", words.join(" "))
        }
    };
    script
}

// ── control mode ───────────────────────────────────────────────

/// What a line from tmux says.
#[derive(Debug, PartialEq, Eq)]
enum Said {
    Output(Vec<u8>),
    /// The answer to a command of ours: its lines, or the error.
    Answer(Result<Vec<Vec<u8>>, String>),
    /// The program has ended.
    Dead(Option<u32>),
}

/// Reads control mode line by line.
#[derive(Default)]
struct Lines {
    /// Inside an answer: the mark its end repeats, and its lines so far.
    answer: Option<(Vec<u8>, Vec<Vec<u8>>)>,
}

/// The name of the subscription that tells of a program's end.
const DEAD: &str = "pitwall-dead";

impl Lines {
    fn read(&mut self, line: &[u8]) -> Option<Said> {
        let after = |prefix: &str| line.strip_prefix(prefix.as_bytes());
        if let Some((mark, _)) = &self.answer {
            let failed = after("%error ") == Some(mark.as_slice());
            if !failed && after("%end ") != Some(mark.as_slice()) {
                self.answer.as_mut()?.1.push(line.to_vec());
                return None;
            }
            let (mark, lines) = self.answer.take()?;
            // `… 0`: of the command line, not one sent by us.
            if !mark.ends_with(b" 1") && !failed {
                return None;
            }
            return Some(Said::Answer(if failed { Err(String::from_utf8_lossy(&lines.join(&b' ')).into_owned()) } else { Ok(lines) }));
        }
        if let Some(mark) = after("%begin ") {
            self.answer = Some((mark.to_vec(), Vec::new()));
        } else if let Some(rest) = after("%output ") {
            let data = rest.iter().position(|b| *b == b' ').map(|at| &rest[at + 1..])?;
            return Some(Said::Output(unescape(data)));
        } else if let Some(rest) = after(&format!("%subscription-changed {DEAD} ")) {
            // `$0 @0 0 %0 : 1 7 `: dead, its code, or else its signal.
            let text = String::from_utf8_lossy(rest);
            return dead(text.split_once(" : ")?.1).map(Said::Dead);
        }
        None
    }
}

/// `#{pane_dead} #{pane_dead_status} #{pane_dead_signal}` → the exit code of a dead one.
fn dead(text: &str) -> Option<Option<u32>> {
    let mut words = text.split(' ');
    if words.next() != Some("1") {
        return None;
    }
    let code = words.next().and_then(|w| w.parse().ok());
    let signal = words.next().and_then(|w| w.parse::<u32>().ok());
    Some(code.or(signal.map(|n| 128 + n)))
}

/// `\033` → the byte.
fn unescape(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len());
    let mut rest = data;
    while let Some((&byte, tail)) = rest.split_first() {
        match (byte, tail) {
            (b'\\', [a @ b'0'..=b'3', b @ b'0'..=b'7', c @ b'0'..=b'7', after @ ..]) => {
                out.push((a - b'0') << 6 | (b - b'0') << 3 | (c - b'0'));
                rest = after;
            }
            _ => {
                out.push(byte);
                rest = tail;
            }
        }
    }
    out
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn from_hex(text: &str) -> Option<Vec<u8>> {
    let digits = text.as_bytes();
    digits.len().is_multiple_of(2).then_some(())?;
    digits.chunks(2).map(|two| u8::from_str_radix(std::str::from_utf8(two).ok()?, 16).ok()).collect()
}

/// A control mode client.
struct Link {
    /// Ends with the link: that only detaches.
    _client: Child,
    from: BufReader<ChildStdout>,
    to: mpsc::UnboundedSender<String>,
    line: Vec<u8>,
    lines: Lines,
}

pub struct Opened {
    link: Link,
    pub pid: u32,
    pub size: Size,
    /// What the terminal has printed so far.
    pub screen: Vec<u8>,
}

struct Hello {
    pid: u32,
    size: Size,
    screen: Vec<u8>,
}

impl Link {
    fn start(mut command: Command) -> Result<Self, String> {
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true);
        let mut client = command.spawn().map_err(|err| format!("tmux did not start: {err}"))?;
        let (Some(mut stdin), Some(stdout)) = (client.stdin.take(), client.stdout.take()) else { return Err("tmux has no pipes".into()) };
        // A task of its own: waiting here for room in the pipe while tmux
        // waits for us to read would stop both.
        let (to, mut commands) = mpsc::unbounded_channel::<String>();
        tokio::spawn(async move {
            while let Some(command) = commands.recv().await {
                if stdin.write_all(command.as_bytes()).await.is_err() {
                    break;
                }
            }
        });
        Ok(Self { _client: client, from: BufReader::new(stdout), to, line: Vec::new(), lines: Lines::default() })
    }

    fn send(&self, command: &str) {
        let _ = self.to.send(format!("{command}\n"));
    }

    /// The next thing tmux says; `None` once it hangs up. May be dropped and
    /// called again: what was read of a line stays in `line`.
    async fn next(&mut self) -> Option<Said> {
        loop {
            match self.from.read_until(b'\n', &mut self.line).await {
                Ok(0) | Err(_) => return None,
                Ok(_) => {}
            }
            if self.line.last() != Some(&b'\n') {
                return None;
            }
            self.line.pop();
            let said = self.lines.read(&self.line);
            self.line.clear();
            if said.is_some() {
                return said;
            }
        }
    }

    /// Asks for the terminal's pid and size, and with `look` for its screen.
    async fn greet(&mut self, id: &str, look: bool) -> Result<Hello, String> {
        let state = format!(
            "display-message -p -t '={id}:' '#{{pane_pid}} #{{pane_width}} #{{pane_height}} #{{cursor_x}} #{{cursor_y}} #{{alternate_on}} #{{keypad_flag}} #{{pane_private_modes}}'"
        );
        if look {
            // One line: no output of the program comes in between.
            self.send(&format!("{state} ; capture-pane -p -e -S - -t '={id}:' ; capture-pane -a -q -p -e -t '={id}:'"));
        } else {
            self.send(&state);
        }
        // Once the answers are in: a program that is dead already is told after its screen.
        self.send(&format!("refresh-client -B '{DEAD}:%*:#{{pane_dead}} #{{pane_dead_status}} #{{pane_dead_signal}}'"));
        let wanted = if look { 3 } else { 1 };
        // A new terminal's first answer is to its `refresh-client -C`.
        let skip = usize::from(!look);
        let mut answers = Vec::new();
        let mut early = Vec::new();
        let listen = async {
            while answers.len() < skip + wanted {
                match self.next().await {
                    Some(Said::Answer(answer)) => answers.push(answer?),
                    Some(Said::Output(bytes)) => early.extend(bytes),
                    Some(Said::Dead(_)) => {}
                    None => return Err("tmux hung up".to_string()),
                }
            }
            Ok(())
        };
        tokio::time::timeout(ANSWER, listen).await.map_err(|_| "tmux does not answer")??;
        let mut answers = answers.into_iter().skip(skip);
        let state = answers.next().and_then(|lines| lines.into_iter().next()).unwrap_or_default();
        let state = State::read(&String::from_utf8_lossy(&state)).ok_or("tmux told no pid")?;
        let screen = match (answers.next(), answers.next()) {
            // Output before the picture was taken is in it.
            (Some(shown), Some(under)) => state.screen(&shown, &under),
            _ => early,
        };
        Ok(Hello { pid: state.pid, size: state.size, screen })
    }
}

/// A terminal as tmux has it.
struct State {
    pid: u32,
    size: Size,
    cursor: (u16, u16),
    /// On the second screen that full-screen programs use.
    alternate: bool,
    keypad: bool,
    modes: Vec<u16>,
}

impl State {
    fn read(text: &str) -> Option<Self> {
        let mut words = text.split(' ');
        let mut number = || words.next()?.parse::<u32>().ok();
        let pid = number()?;
        let size = Size { cols: number()? as u16, rows: number()? as u16 };
        let cursor = (number()? as u16, number()? as u16);
        let (alternate, keypad) = (number()? == 1, number()? == 1);
        let modes = words.next().unwrap_or_default().split(',').filter_map(|n| n.parse().ok()).collect();
        Some(Self { pid, size, cursor, alternate, keypad, modes })
    }

    /// Bytes that put a fresh terminal where this one is: `shown`, its lines
    /// with those scrolled away, and `under`, the screen below a full-screen program.
    fn screen(&self, shown: &[Vec<u8>], under: &[Vec<u8>]) -> Vec<u8> {
        let mut out = Vec::new();
        let (scrolled, visible) = shown.split_at(shown.len().saturating_sub(self.size.rows.into()));
        if self.alternate {
            out.extend([scrolled, under].concat().join(&b"\r\n"[..]));
            out.extend(b"\x1b[0m\x1b[?1049h\x1b[H\x1b[2J");
            out.extend(visible.join(&b"\r\n"[..]));
        } else {
            out.extend(shown.join(&b"\r\n"[..]));
        }
        out.extend(format!("\x1b[0m\x1b[{};{}H", self.cursor.1 + 1, self.cursor.0 + 1).bytes());
        // The second screen was handled above; 12 is a blinking cursor.
        for mode in self.modes.iter().filter(|m| ![12, 47, 1047, 1048, 1049].contains(*m)) {
            out.extend(format!("\x1b[?{mode}h").bytes());
        }
        // On unless a program turned them off.
        for mode in [7, 25].iter().filter(|m| !self.modes.contains(m)) {
            out.extend(format!("\x1b[?{mode}l").bytes());
        }
        if self.keypad {
            out.extend(b"\x1b=");
        }
        out
    }
}

/// Whether what the page sent is its xterm's answer to a question of the
/// program's that tmux has answered already (measured with tmux 3.8).
pub fn is_reply(bytes: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(bytes) else { return false };
    let numbers = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit() || b == b';');
    if let Some(rest) = text.strip_prefix("\x1b[") {
        // Type (DA), modes (DECRPM), «fine» (DSR) and the theme.
        if let Some(rest) = rest.strip_prefix(['?', '>']) {
            return [("c", false), ("$y", false), ("n", true)].iter().any(|(end, theme)| rest.strip_suffix(end).is_some_and(|n| numbers(n) && (!theme || n.starts_with("997;"))));
        }
        if rest == "0n" || rest.strip_suffix("$y").is_some_and(numbers) || rest.strip_suffix('t').is_some_and(|n| numbers(n) && n.starts_with("8;")) {
            return true;
        }
        // The cursor's place. On the first row it may be a key: Shift+F3 is `1;2R`.
        return rest.strip_suffix('R').and_then(|n| n.split_once(';')).is_some_and(|(row, col)| {
            matches!((row.parse::<u16>(), col.parse::<u16>()), (Ok(row), Ok(col)) if row > 1 || col > 16)
        });
    }
    text.starts_with("\x1b]10;rgb:") || text.starts_with("\x1b]11;rgb:") || text.starts_with("\x1bP>|") || text.starts_with("\x1bP1$r") || text.starts_with("\x1bP0$r")
}

// ── a terminal that runs ───────────────────────────────────────

/// The commands to a terminal in tmux, whichever client it has now.
pub struct Kept {
    tmux: Tmux,
    id: String,
    pid: u32,
    to: mpsc::UnboundedSender<String>,
}

/// The commands for [`keep`] to pass on.
pub type Commands = mpsc::UnboundedReceiver<String>;

impl Kept {
    pub fn new(tmux: Tmux, id: String, pid: u32) -> (Self, Commands) {
        let (to, commands) = mpsc::unbounded_channel();
        (Self { tmux, id, pid, to }, commands)
    }

    pub fn write(&self, bytes: &[u8]) -> Result<(), String> {
        for part in bytes.chunks(KEYS) {
            let keys: String = part.iter().map(|b| format!(" {b:02x}")).collect();
            self.to.send(format!("send-keys -t '={}:' -H{keys}\n", self.id)).map_err(|_| "the session has ended")?;
        }
        Ok(())
    }

    pub fn resize(&self, size: Size) -> Result<(), String> {
        self.to.send(format!("refresh-client -C {}x{}\n", size.cols.max(1), size.rows.max(1))).map_err(|_| "the session has ended".into())
    }

    /// Signals the job in the terminal's foreground, as a plain PTY does.
    ///
    /// tmux sets a program it started going again as soon as it stops. So
    /// that one is only the `sh` above the agent, and it is left out of a stop.
    pub fn signal(&self, signal: Signal) -> Result<(), String> {
        let group = foreground(self.pid).ok_or("the terminal has no foreground process")?;
        let taken = match signal {
            Signal::Interrupt => kill_group(group, INT),
            Signal::Continue => kill_group(group, CONT),
            Signal::Stop => members(group).into_iter().filter(|pid| *pid != self.pid && kill_one(*pid, STOP)).count() > 0,
        };
        if taken { Ok(()) } else { Err("the signal was not taken".into()) }
    }

    pub fn end(&self) {
        self.tmux.end(&self.id, self.pid);
    }
}

/// Passes output and input between `live` and its tmux until the program
/// ends. A client that is thrown out (someone ran `detach-client`) comes back.
pub async fn keep(live: Arc<Live>, tmux: Tmux, opened: Opened, mut commands: Commands) {
    let mut link = opened.link;
    let code = loop {
        tokio::select! {
            said = link.next() => match said {
                Some(Said::Output(bytes)) => live.push(bytes.into()),
                Some(Said::Dead(code)) => break code,
                Some(Said::Answer(Err(err))) => tracing::debug!(id = %live.id, %err, "tmux refused a command"),
                Some(Said::Answer(Ok(_))) => {}
                None => {
                    tokio::time::sleep(HANG_UP).await;
                    match tmux.attach(&live.id).await {
                        Ok(again) => {
                            live.replace(&again.screen);
                            link = again.link;
                        }
                        Err(err) => {
                            tracing::debug!(id = %live.id, %err, "the terminal is gone from tmux");
                            break None;
                        }
                    }
                }
            },
            command = commands.recv() => match command {
                Some(command) => { let _ = link.to.send(command); }
                // The session was dropped.
                None => return,
            },
        }
    };
    live.finish(code);
    // Its exit code is read: tmux need not keep it.
    let _ = tmux.ask(&["kill-session", "-t", &format!("={}", live.id)]).await;
}

// ── processes ──────────────────────────────────────────────────

#[cfg(unix)]
use nix::sys::signal::Signal as Sig;
#[cfg(unix)]
const INT: Sig = Sig::SIGINT;
#[cfg(unix)]
const STOP: Sig = Sig::SIGSTOP;
#[cfg(unix)]
const CONT: Sig = Sig::SIGCONT;
#[cfg(unix)]
const KILL: Sig = Sig::SIGKILL;

#[cfg(unix)]
fn kill_group(group: u32, signal: Sig) -> bool {
    i32::try_from(group).is_ok_and(|group| group > 1 && nix::sys::signal::killpg(nix::unistd::Pid::from_raw(group), signal).is_ok())
}

#[cfg(unix)]
fn kill_one(pid: u32, signal: Sig) -> bool {
    i32::try_from(pid).is_ok_and(|pid| pid > 1 && nix::sys::signal::kill(nix::unistd::Pid::from_raw(pid), signal).is_ok())
}

/// What `ps` says: the same on Linux and macOS.
fn ps(args: &[&str]) -> String {
    let output = std::process::Command::new("ps").args(args).stderr(Stdio::null()).output();
    output.map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default()
}

/// The process group in the foreground of `pid`'s terminal.
fn foreground(pid: u32) -> Option<u32> {
    ps(&["-o", "tpgid=", "-p", &pid.to_string()]).trim().parse().ok()
}

/// The processes of a group.
fn members(group: u32) -> Vec<u32> {
    let pair = |line: &str| {
        let mut numbers = line.split_whitespace().map(|n| n.parse::<u32>().ok());
        Some((numbers.next()??, numbers.next()??))
    };
    ps(&["-Ao", "pid=,pgid="]).lines().filter_map(pair).filter(|(_, of)| *of == group).map(|(pid, _)| pid).collect()
}

// There is no tmux on Windows: `Tmux::find` fails there, and nothing below is reached.
#[cfg(not(unix))]
const INT: i32 = 2;
#[cfg(not(unix))]
const STOP: i32 = 19;
#[cfg(not(unix))]
const CONT: i32 = 18;
#[cfg(not(unix))]
const KILL: i32 = 9;
#[cfg(not(unix))]
fn kill_group(_: u32, _: i32) -> bool {
    false
}
#[cfg(not(unix))]
fn kill_one(_: u32, _: i32) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn control_mode_is_read_line_by_line() {
        let mut lines = Lines::default();
        let mut read = |line: &str| lines.read(line.as_bytes());
        assert_eq!(read("%output %0 a\\033[1m\\134ə\\015"), Some(Said::Output("a\x1b[1m\\ə\r".into())));
        assert_eq!(read("%begin 17 318 0"), None);
        assert_eq!(read("%end 17 318 0"), None, "the command line's own answer");
        assert_eq!(read("%begin 17 320 1"), None);
        assert_eq!(read("%output %0 is text here"), None);
        assert_eq!(read("%end 17 319 1"), None);
        assert_eq!(read("%end 17 320 1"), Some(Said::Answer(Ok(vec![b"%output %0 is text here".to_vec(), b"%end 17 319 1".to_vec()]))));
        assert_eq!(read("%begin 17 1 1"), None);
        assert_eq!(read("no such window"), None);
        assert_eq!(read("%error 17 1 1"), Some(Said::Answer(Err("no such window".into()))));
        assert_eq!(read("%subscription-changed pitwall-dead $0 @0 0 %0 : 0  "), None);
        assert_eq!(read("%subscription-changed pitwall-dead $0 @0 0 %0 : 1 7 "), Some(Said::Dead(Some(7))));
        assert_eq!(read("%subscription-changed pitwall-dead $0 @0 0 %0 : 1  9"), Some(Said::Dead(Some(137))));
    }

    #[test]
    fn only_the_terminals_own_answers_are_dropped() {
        for reply in ["\x1b[?1;2c", "\x1b[>0;276;0c", "\x1b[0n", "\x1b[12;40R", "\x1b[?2026;2$y", "\x1b[4;2$y", "\x1b[?997;1n", "\x1b[8;30;100t", "\x1b]11;rgb:0000/0000/0000\x07", "\x1bP>|xterm.js(5)\x1b\\", "\x1bP1$r0m\x1b\\"] {
            assert!(is_reply(reply.as_bytes()), "{reply:?}");
        }
        for typed in ["a", "\r", "\x1b", "\x1b[A", "\x1b[1;2R", "\x1b[13;2u", "\x1b[200~c\x1b[201~", "\x1b[<0;10;5M", "\x1b]4;1;rgb:1/1/1\x07", "c", "\x1b[?1;2cx"] {
            assert!(!is_reply(typed.as_bytes()), "{typed:?}");
        }
    }

    #[test]
    fn a_screen_is_drawn_again_with_its_modes() {
        let lines = |text: &[&str]| text.iter().map(|l| l.as_bytes().to_vec()).collect::<Vec<_>>();
        let state = State::read("42 80 2 3 1 0 0 7,25,2004").unwrap();
        let drawn = String::from_utf8(state.screen(&lines(&["old", "a", "b"]), &[])).unwrap();
        assert_eq!(drawn, "old\r\na\r\nb\x1b[0m\x1b[2;4H\x1b[?7h\x1b[?25h\x1b[?2004h");
        let full = State::read("42 80 2 0 0 1 1 7,1049").unwrap();
        let drawn = String::from_utf8(full.screen(&lines(&["old", "x", "y"]), &lines(&["$ vim", ""]))).unwrap();
        assert_eq!(drawn, "old\r\n$ vim\r\n\x1b[0m\x1b[?1049h\x1b[H\x1b[2Jx\r\ny\x1b[0m\x1b[1;1H\x1b[?7h\x1b[?25l\x1b=");
    }

    #[test]
    fn the_program_starts_with_this_servers_variables() {
        let spec = Spec {
            program: Program::Exec { program: "claude".into(), args: vec!["it's".into()] },
            cwd: "/".into(),
            size: Size::default(),
            env_remove: vec!["SECRET".into()],
            env: vec![("KEY".into(), "a'b".into())],
        };
        let vars = [("PATH", "/bin"), ("SECRET", "s"), ("TMUX", "x"), ("BASH_FUNC_f%%", "() { :; }")].map(|(n, v)| (n.into(), v.into()));
        let script = script(&spec, vars.into_iter());
        assert!(script.ends_with("export PATH='/bin'\nexport KEY='a'\\''b'\nexport TERM='xterm-256color'\nexport COLORTERM='truecolor'\n'claude' 'it'\\''s'\nexit $?\n"), "{script}");
        assert!(script.contains("unset SECRET\n") && !script.contains("SECRET="), "{script}");
    }

    #[test]
    fn an_old_tmux_is_known() {
        assert_eq!(version("tmux 3.8"), Some((3, 8)));
        assert_eq!(version("tmux 3.10a\n"), Some((3, 10)));
        assert_eq!(version("tmux next-3.9"), Some((3, 9)));
        assert_eq!(version("zsh"), None);
        assert_eq!(from_hex(&to_hex("{\"ə\"}".as_bytes())).unwrap(), "{\"ə\"}".as_bytes());
    }
}
