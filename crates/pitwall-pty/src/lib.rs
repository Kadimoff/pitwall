//! Terminal (PTY) sessions that run agent CLIs.
//!
//! A [`Session`] owns one child process attached to a pseudo-terminal. Output
//! arrives on a Tokio channel ([`Output`]); input and resizes go through the
//! session. Two plain threads do the blocking PTY reads and writes, so async
//! callers never block. Dropping a session ends its process.

use std::ffi::OsString;
use std::io::{self, Read, Write};
use std::path::PathBuf;
use std::sync::mpsc as std_mpsc;
use std::thread;
use std::time::Duration;

use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use tokio::sync::mpsc;

/// Output chunks from the terminal. Closes once the process (and anything it
/// started on the terminal) has let go of it.
pub type Output = mpsc::Receiver<Vec<u8>>;

/// Output chunks buffered before the reader thread waits for the consumer.
const OUTPUT_BUFFER: usize = 64;

/// Terminal size in character cells.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Size {
    pub cols: u16,
    pub rows: u16,
}

impl Default for Size {
    fn default() -> Self {
        Self { cols: 80, rows: 24 }
    }
}

impl From<Size> for PtySize {
    fn from(size: Size) -> Self {
        PtySize {
            rows: size.rows.max(1),
            cols: size.cols.max(1),
            pixel_width: 0,
            pixel_height: 0,
        }
    }
}

/// What a session runs.
#[derive(Debug, Clone)]
pub enum Program {
    /// The user's login shell.
    Shell,
    /// An executable, looked up on `PATH`, with its arguments.
    Exec { program: OsString, args: Vec<OsString> },
}

/// Everything needed to start a session.
#[derive(Debug, Clone)]
pub struct Spec {
    pub program: Program,
    pub cwd: PathBuf,
    pub size: Size,
    /// Variables of this process the child must not inherit.
    pub env_remove: Vec<OsString>,
    /// Variables set for the child, after `env_remove`.
    pub env: Vec<(OsString, OsString)>,
}

/// Signals for the job in the terminal's foreground.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Signal {
    Interrupt,
    Stop,
    Continue,
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("pty: {0}")]
    Pty(String),
    #[error("could not start pty thread: {0}")]
    Thread(#[from] io::Error),
    #[error("the session's input is closed")]
    Closed,
}

fn pty_error(err: impl std::fmt::Display) -> Error {
    Error::Pty(format!("{err:#}"))
}

/// A running process on a pseudo-terminal.
pub struct Session {
    master: Box<dyn MasterPty + Send>,
    /// `None` only while dropping.
    child: Option<Box<dyn Child + Send + Sync>>,
    input: std_mpsc::Sender<Vec<u8>>,
}

impl Session {
    /// Starts `spec` on a new pseudo-terminal.
    pub fn spawn(spec: &Spec) -> Result<(Self, Output), Error> {
        let pair = native_pty_system()
            .openpty(spec.size.into())
            .map_err(pty_error)?;

        let mut cmd = match &spec.program {
            Program::Shell => CommandBuilder::new_default_prog(),
            Program::Exec { program, args } => {
                let mut cmd = CommandBuilder::new(program);
                cmd.args(args);
                cmd
            }
        };
        cmd.cwd(&spec.cwd);
        for name in &spec.env_remove {
            cmd.env_remove(name);
        }
        for (name, value) in &spec.env {
            cmd.env(name, value);
        }
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");

        let child = pair.slave.spawn_command(cmd).map_err(pty_error)?;
        // The child has its own handle on the terminal. Dropping ours means
        // reads end with EOF once the child side is closed.
        drop(pair.slave);

        let reader = pair.master.try_clone_reader().map_err(pty_error)?;
        let writer = pair.master.take_writer().map_err(pty_error)?;
        let (output_tx, output_rx) = mpsc::channel(OUTPUT_BUFFER);
        let (input_tx, input_rx) = std_mpsc::channel();

        // Built before the threads start so that an error below still ends
        // the child through `Drop`.
        let session = Self {
            master: pair.master,
            child: Some(child),
            input: input_tx,
        };
        spawn_reader(reader, output_tx)?;
        spawn_writer(writer, input_rx)?;
        Ok((session, output_rx))
    }

    /// Queues bytes for the terminal, as if typed. Never blocks.
    pub fn write(&self, data: impl Into<Vec<u8>>) -> Result<(), Error> {
        self.input.send(data.into()).map_err(|_| Error::Closed)
    }

    pub fn resize(&self, size: Size) -> Result<(), Error> {
        self.master.resize(size.into()).map_err(pty_error)
    }

    /// Sends `signal` to the terminal's foreground process group: the job a
    /// person reaches with Ctrl-C, or the program itself when it runs alone.
    ///
    /// Windows has no process groups to signal: an interrupt is Ctrl-C typed
    /// into the console (`\x03`), which reaches the foreground program the
    /// same way; stop and continue have no equivalent and fail.
    pub fn signal(&self, signal: Signal) -> Result<(), Error> {
        #[cfg(unix)]
        {
            use nix::sys::signal::{Signal as Sig, killpg};
            use nix::unistd::Pid;
            let group = self
                .master
                .process_group_leader()
                .ok_or_else(|| Error::Pty("the terminal has no foreground process".into()))?;
            let sig = match signal {
                Signal::Interrupt => Sig::SIGINT,
                Signal::Stop => Sig::SIGSTOP,
                Signal::Continue => Sig::SIGCONT,
            };
            killpg(Pid::from_raw(group), sig).map_err(pty_error)
        }
        #[cfg(not(unix))]
        match signal {
            Signal::Interrupt => self.write([0x03]),
            Signal::Stop | Signal::Continue => Err(Error::Pty(
                "stop and continue need Unix; on Windows only an interrupt (Ctrl-C) reaches the program".into(),
            )),
        }
    }

    pub fn pid(&self) -> Option<u32> {
        self.child.as_ref()?.process_id()
    }

    /// The exit code, if the process has ended. Does not block.
    pub fn try_exit_code(&mut self) -> Option<u32> {
        let status = self.child.as_mut()?.try_wait().ok()??;
        Some(status.exit_code())
    }

    /// Waits up to `timeout` for the process to end and returns its exit code.
    ///
    /// Use after [`Output`] closes: the terminal can close a moment before the
    /// process can be reaped.
    pub async fn wait_exit(&mut self, timeout: Duration) -> Option<u32> {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            if let Some(code) = self.try_exit_code() {
                return Some(code);
            }
            if tokio::time::Instant::now() >= deadline {
                return None;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let Some(mut child) = self.child.take() else {
            return;
        };
        // `kill` sends SIGHUP and may sleep up to ~200 ms before SIGKILL, and
        // `wait` blocks: both happen off-thread so dropping never stalls an
        // async task. If the thread cannot start, kill here rather than leak.
        let spawned = thread::Builder::new()
            .name("pitwall-pty-reap".into())
            .spawn(move || {
                let _ = child.kill();
                let _ = child.wait();
            });
        if let Err(err) = spawned {
            eprintln!("pitwall-pty: cannot start reaper thread: {err}");
        }
    }
}

fn spawn_reader(mut reader: Box<dyn Read + Send>, tx: mpsc::Sender<Vec<u8>>) -> io::Result<()> {
    thread::Builder::new()
        .name("pitwall-pty-read".into())
        .spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if tx.blocking_send(buf[..n].to_vec()).is_err() {
                            break; // nobody is listening any more
                        }
                    }
                    Err(err) if err.kind() == io::ErrorKind::Interrupted => {}
                    Err(_) => break, // Linux reports EIO once the terminal closes
                }
            }
        })?;
    Ok(())
}

fn spawn_writer(mut writer: Box<dyn Write + Send>, rx: std_mpsc::Receiver<Vec<u8>>) -> io::Result<()> {
    thread::Builder::new()
        .name("pitwall-pty-write".into())
        .spawn(move || {
            for data in rx {
                if writer.write_all(&data).and_then(|()| writer.flush()).is_err() {
                    break;
                }
            }
        })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sh(script: &str) -> Spec {
        Spec {
            program: Program::Exec {
                program: "sh".into(),
                args: vec!["-c".into(), script.into()],
            },
            cwd: std::env::temp_dir(),
            size: Size::default(),
            env_remove: Vec::new(),
            env: Vec::new(),
        }
    }

    /// Collects output until `needle` shows up; panics after 10 s.
    async fn read_until(output: &mut Output, needle: &str) -> String {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        let mut seen = String::new();
        while !seen.contains(needle) {
            match tokio::time::timeout_at(deadline, output.recv()).await {
                Ok(Some(chunk)) => seen.push_str(&String::from_utf8_lossy(&chunk)),
                Ok(None) => panic!("output closed before {needle:?}; got {seen:?}"),
                Err(_) => panic!("timed out waiting for {needle:?}; got {seen:?}"),
            }
        }
        seen
    }

    /// Drains output until it closes; panics after 10 s.
    async fn read_to_close(output: &mut Output) {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        while let Some(_chunk) = tokio::time::timeout_at(deadline, output.recv())
            .await
            .expect("output did not close")
        {}
    }

    #[tokio::test]
    async fn sets_term_and_cwd() {
        let (_session, mut output) = Session::spawn(&sh("echo \"term=$TERM pwd=$(pwd)\"")).unwrap();
        let seen = read_until(&mut output, "term=xterm-256color").await;
        let tmp = std::env::temp_dir().canonicalize().unwrap();
        assert!(seen.contains(&format!("pwd={}", tmp.display())), "{seen:?}");
    }

    #[tokio::test]
    async fn input_reaches_the_process() {
        let (session, mut output) = Session::spawn(&sh("read line; echo \"got:$line\"")).unwrap();
        session.write("hello\n").unwrap();
        read_until(&mut output, "got:hello").await;
    }

    #[tokio::test]
    async fn resize_changes_the_terminal_size() {
        let (session, mut output) = Session::spawn(&sh("read _; stty size")).unwrap();
        session.resize(Size { cols: 120, rows: 40 }).unwrap();
        session.write("\n").unwrap();
        read_until(&mut output, "40 120").await;
    }

    #[tokio::test]
    async fn ctrl_c_interrupts_the_foreground_process() {
        let script = "trap 'echo interrupted; exit 7' INT; echo ready; while :; do sleep 0.05; done";
        let (mut session, mut output) = Session::spawn(&sh(script)).unwrap();
        read_until(&mut output, "ready").await;
        session.write([0x03]).unwrap(); // what xterm.js sends for Ctrl-C
        read_until(&mut output, "interrupted").await;
        read_to_close(&mut output).await;
        assert_eq!(session.wait_exit(Duration::from_secs(2)).await, Some(7));
    }

    #[tokio::test]
    async fn output_closes_and_reports_exit_code() {
        let (mut session, mut output) = Session::spawn(&sh("exit 3")).unwrap();
        read_to_close(&mut output).await;
        assert_eq!(session.wait_exit(Duration::from_secs(2)).await, Some(3));
    }

    #[tokio::test]
    async fn dropping_the_session_ends_the_process() {
        let (session, mut output) = Session::spawn(&sh("echo ready; sleep 30")).unwrap();
        read_until(&mut output, "ready").await;
        drop(session);
        read_to_close(&mut output).await; // would take 30 s if the process lived on
    }

    #[tokio::test]
    async fn removed_variables_are_not_inherited() {
        // HOME is removed; PATH stays as a control (sh itself needs it).
        let mut spec = sh("echo \"home=[${HOME:+set}] path=[${PATH:+set}] END\"");
        spec.env_remove = vec!["HOME".into()];
        let (_session, mut output) = Session::spawn(&spec).unwrap();
        let text = read_until(&mut output, "END").await;
        assert!(text.contains("home=[] path=[set] END"), "{text}");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn stop_and_continue_reach_the_foreground_job() {
        // Prints a tick every 50 ms; while stopped, no ticks arrive.
        let (session, mut output) =
            Session::spawn(&sh("i=0; while true; do i=$((i+1)); echo tick$i; sleep 0.05; done")).unwrap();
        read_until(&mut output, "tick3").await;
        session.signal(Signal::Stop).unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        while output.try_recv().is_ok() {}
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert!(output.try_recv().is_err(), "a stopped job printed");
        session.signal(Signal::Continue).unwrap();
        read_until(&mut output, "tick").await;
        session.signal(Signal::Interrupt).unwrap();
        read_to_close(&mut output).await;
    }
}
