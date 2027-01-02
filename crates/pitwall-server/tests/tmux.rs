//! Terminals in tmux (T-220): they go on when the server stops, and the next
//! one puts them back under the same ids. Needs tmux 3.8 or newer, on `PATH`
//! or in `PITWALL_TEST_TMUX`; without one these tests say so and pass.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use pitwall_server::Config;
use pitwall_server::tmux::Tmux;
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

/// A tmux server of this test's own, ended with it.
struct Own {
    program: PathBuf,
    socket: String,
    dir: tempfile::TempDir,
}

impl Own {
    fn new(name: &str) -> Option<Self> {
        let program = std::env::var_os("PITWALL_TEST_TMUX").map(PathBuf::from).or_else(|| {
            std::env::split_paths(&std::env::var_os("PATH")?).map(|d| d.join("tmux")).find(|p| p.is_file())
        });
        let own = Self { program: program.unwrap_or_default(), socket: format!("pitwall-test-{name}-{}", std::process::id()), dir: tempfile::tempdir().unwrap() };
        match own.tmux("board.canvas") {
            Ok(_) => Some(own),
            Err(why) => {
                eprintln!("SKIPPED: {why}");
                None
            }
        }
    }

    fn tmux(&self, board: &str) -> Result<Tmux, String> {
        Tmux::with(self.program.clone(), self.socket.clone(), &self.dir.path().join(board), None)
    }

    fn run(&self, args: &[&str]) -> String {
        let output = std::process::Command::new(&self.program).args(["-L", &self.socket]).args(args).output().unwrap();
        String::from_utf8_lossy(&output.stdout).into_owned()
    }

    async fn serve(&self, board: &str) -> Server {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let config = Config { web_dir: None, default_cwd: self.dir.path().to_path_buf(), mcp: None, board: Some(self.dir.path().join(board)) };
        let (stop, stopped) = oneshot::channel::<()>();
        let tmux = self.tmux(board).unwrap();
        let running = tokio::spawn(async move {
            pitwall_server::serve_kept(listener, config, tmux, async {
                let _ = stopped.await;
            })
            .await
            .unwrap();
        });
        Server { base, stop, running, http: reqwest::Client::new() }
    }
}

impl Drop for Own {
    fn drop(&mut self) {
        if !self.program.as_os_str().is_empty() {
            let _ = std::process::Command::new(&self.program).args(["-L", &self.socket, "kill-server"]).output();
        }
    }
}

struct Server {
    base: String,
    stop: oneshot::Sender<()>,
    running: JoinHandle<()>,
    http: reqwest::Client,
}

impl Server {
    async fn send(&self, method: reqwest::Method, path: &str, body: Option<Value>) -> (u16, Value) {
        let mut request = self.http.request(method, format!("{}{path}", self.base));
        if let Some(body) = body {
            request = request.header("content-type", "application/json").body(body.to_string());
        }
        let response = request.send().await.unwrap();
        let status = response.status().as_u16();
        let text = response.text().await.unwrap();
        (status, serde_json::from_str(&text).unwrap_or(Value::String(text)))
    }

    async fn open(&self, agent: &str) -> (String, u32) {
        let (status, info) = self.send(reqwest::Method::POST, "/api/sessions", Some(json!({"agent": agent, "cols": 90, "rows": 20}))).await;
        assert_eq!(status, 201, "{info}");
        (info["id"].as_str().unwrap().into(), info["pid"].as_u64().unwrap() as u32)
    }

    async fn line(&self, id: &str, text: &str) {
        let (status, why) = self.send(reqwest::Method::POST, &format!("/api/sessions/{id}/input"), Some(json!({"text": text, "enter": true}))).await;
        assert_eq!(status, 204, "{why}");
    }

    async fn session(&self, id: &str) -> Option<Value> {
        let (_, list) = self.send(reqwest::Method::GET, "/api/sessions", None).await;
        list.as_array().unwrap().iter().find(|s| s["id"] == id).cloned()
    }

    async fn shows(&self, id: &str, words: &str) {
        let end = Instant::now() + Duration::from_secs(10);
        loop {
            let (_, screen) = self.send(reqwest::Method::GET, &format!("/api/sessions/{id}/screen?lines=20"), None).await;
            if screen["text"].as_str().is_some_and(|t| t.lines().any(|l| l.trim() == words)) {
                return;
            }
            assert!(Instant::now() < end, "no line «{words}» in {screen}");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    /// The number in a `child-…` line on its screen.
    async fn child(&self, id: &str) -> u32 {
        let end = Instant::now() + Duration::from_secs(5);
        loop {
            let (_, screen) = self.send(reqwest::Method::GET, &format!("/api/sessions/{id}/screen"), None).await;
            let text = screen["text"].as_str().unwrap_or_default();
            if let Some(pid) = text.lines().find_map(|l| l.trim().strip_prefix("child-")?.parse().ok()) {
                return pid;
            }
            assert!(Instant::now() < end, "no child in {text}");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    async fn end(self) {
        self.stop.send(()).unwrap();
        tokio::time::timeout(Duration::from_secs(5), self.running).await.expect("the server stops").unwrap();
    }
}

/// The state letter of a process, if there is one.
fn process(pid: u32) -> Option<char> {
    let stat = std::fs::read_to_string(Path::new("/proc").join(pid.to_string()).join("stat")).ok()?;
    stat.rsplit_once(") ")?.1.chars().next()
}

async fn until(what: &str, check: impl Fn() -> bool) {
    let end = Instant::now() + Duration::from_secs(5);
    while !check() {
        assert!(Instant::now() < end, "timed out: {what}");
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_terminal_outlives_the_server() {
    let Some(own) = Own::new("outlives") else { return };
    let first = own.serve("board.canvas").await;
    let (id, pid) = first.open("shell").await;
    first.line(&id, "word=kept; echo \"tmux[$TMUX] $PITWALL_SESSION ə\"").await;
    first.shows(&id, &format!("tmux[] {id} ə")).await;
    first.end().await;
    assert!(process(pid).is_some(), "the shell ended with the server");

    // Another board on the same socket does not take it.
    let other = own.serve("other.canvas").await;
    assert_eq!(other.session(&id).await, None);
    other.end().await;

    let second = own.serve("board.canvas").await;
    let back = second.session(&id).await.expect("the terminal is back");
    assert_eq!((back["pid"].as_u64(), back["agent"].as_str(), back["status"].as_str()), (Some(pid.into()), Some("shell"), Some("running")));
    second.shows(&id, &format!("tmux[] {id} ə")).await;
    second.line(&id, "echo \"still $word\"; stty size").await;
    second.shows(&id, "still kept").await;
    second.shows(&id, "20 90").await;

    // Thrown out by someone: it attaches again.
    own.run(&["detach-client", "-s", &format!("={id}")]);
    second.line(&id, "echo after-detach").await;
    second.shows(&id, "after-detach").await;

    second.line(&id, "exit 7").await;
    let end = Instant::now() + Duration::from_secs(5);
    while second.session(&id).await.unwrap()["status"] != "exited" {
        assert!(Instant::now() < end, "the exit is not seen");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(second.session(&id).await.unwrap()["exit_code"], 7);
    second.end().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_is_paused_and_closing_its_card_ends_it() {
    let Some(own) = Own::new("signals") else { return };
    // As stubborn as an agent gets: it ignores the hang-up.
    let agent = json!({"agents": [{"id": "stubborn", "command": ["sh", "-c", "trap '' HUP; echo child-$$; while :; do sleep 0.1; done"]}]});
    std::fs::write(own.dir.path().join("catalog.json"), agent.to_string()).unwrap();
    let server = own.serve("board.canvas").await;
    let (stays, other_pid) = server.open("shell").await;
    let (id, _) = server.open("stubborn").await;
    let signal = async |id: &str, name: &str| {
        let (status, why) = server.send(reqwest::Method::POST, &format!("/api/sessions/{id}/signal"), Some(json!({"signal": name}))).await;
        assert_eq!(status, 204, "{why}");
    };
    let child = server.child(&id).await;
    signal(&id, "STOP").await;
    until("the agent stops", || process(child) == Some('T')).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(process(child), Some('T'), "tmux set it going again");
    signal(&id, "CONT").await;
    until("the agent goes on", || process(child).is_some_and(|state| state != 'T')).await;
    let (status, _) = server.send(reqwest::Method::DELETE, &format!("/api/sessions/{id}"), None).await;
    assert_eq!(status, 204);
    until("the agent ends with its card", || process(child).is_none_or(|state| state == 'Z')).await;

    // Ctrl-C reaches the job in a shell, not the shell.
    server.line(&stays, "sh -c 'echo child-$$; exec sleep 30'").await;
    let job = server.child(&stays).await;
    signal(&stays, "INT").await;
    until("the job ends", || process(job).is_none()).await;
    assert!(process(other_pid).is_some() && server.session(&stays).await.unwrap()["status"] != "exited");
    server.end().await;
    assert_eq!(own.run(&["list-sessions", "-F", "#{session_name}"]).trim(), stays, "only that one is left");
}
