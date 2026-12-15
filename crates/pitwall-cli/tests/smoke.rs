//! Smoke test of the real `pitwall` binary: `pitwall serve` with a temporary task
//! folder and three agents over MCP, and `pitwall connect` against stand-in
//! agent CLIs. The project's own vault is only read, to check that nothing
//! touched it.

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::{Arc, Mutex, mpsc};
use std::time::Duration;

use rmcp::model::CallToolRequestParams;
use rmcp::service::RunningService;
use rmcp::transport::StreamableHttpClientTransport;
use rmcp::transport::streamable_http_client::StreamableHttpClientTransportConfig;
use rmcp::{RoleClient, ServiceExt};
use serde_json::{Value, json};
use tempfile::TempDir;

const ORCH: &str = env!("CARGO_BIN_EXE_pitwall");
/// `orch`, the old name (D-012): the same program.
const OLD_NAME: &str = env!("CARGO_BIN_EXE_orch");
const CLAUDE: &str = "claude-smoke-token-00000000000000000000";
const AGY: &str = "agy-smoke-token-0000000000000000000000000";
const AGY2: &str = "agy2-smoke-token-000000000000000000000000";
const CODEX: &str = "codex-smoke-token-00000000000000000000000";

/// claude plans and reviews; agy and agy2 both work as frontend.
fn write_agents(path: &Path) {
    std::fs::write(
        path,
        format!(
            "agents:
  claude: {{roles: [planner, reviewer, backend], token: {CLAUDE}}}
  agy: {{roles: [frontend], token: {AGY}}}
  agy2: {{roles: [frontend], token: {AGY2}}}
  codex: {{roles: [backend], token: {CODEX}}}
"
        ),
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).unwrap();
    }
}

/// `pitwall serve --local` on a free port, with its own task folder.
struct Pitwall {
    child: Child,
    dir: TempDir,
    url: String,
    log: Arc<Mutex<String>>,
}

impl Pitwall {
    /// `pitwall serve` on a temporary vault, with a journal folder if `journal`.
    fn start(journal: bool) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let tasks = dir.path().join("tasks");
        std::fs::create_dir(&tasks).unwrap();
        if journal {
            std::fs::create_dir(dir.path().join("journal")).unwrap();
        }
        let agents = dir.path().join("agents.yaml");
        write_agents(&agents);
        let mut child = Command::new(ORCH)
            .args(["serve", "--local", "--port", "0", "--tasks"])
            .arg(&tasks)
            .arg("--journal")
            .arg(dir.path().join("journal"))
            .arg("--agents")
            .arg(&agents)
            .arg("--web-dir")
            .arg(dir.path().join("no-web"))
            .current_dir(dir.path())
            .env("RUST_LOG", "info")
            .env("NO_COLOR", "1")
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();

        // Read the log on a thread, so a full pipe never blocks the server.
        let (port_tx, port_rx) = mpsc::channel();
        let stderr = child.stderr.take().unwrap();
        let log = Arc::new(Mutex::new(String::new()));
        let log_writer = Arc::clone(&log);
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                log_writer.lock().unwrap().push_str(&format!("{line}\n"));
                if let Some(rest) = line.split("listening on http://127.0.0.1:").nth(1) {
                    let port: String = rest.chars().take_while(char::is_ascii_digit).collect();
                    let _ = port_tx.send(port.parse::<u16>().unwrap());
                }
            }
        });
        let port = port_rx
            .recv_timeout(Duration::from_secs(20))
            .expect("pitwall serve did not start");
        Self {
            child,
            dir,
            url: format!("http://127.0.0.1:{port}/mcp"),
            log,
        }
    }

    /// Every day file of the journal, in date order.
    fn journal(&self) -> String {
        let mut days: Vec<_> = std::fs::read_dir(self.dir.path().join("journal"))
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect();
        days.sort();
        days.iter().map(|day| std::fs::read_to_string(day).unwrap()).collect()
    }

    async fn connect(&self, token: &str) -> Agent {
        let config = StreamableHttpClientTransportConfig::with_uri(self.url.clone()).auth_header(token);
        Agent(().serve(StreamableHttpClientTransport::from_config(config)).await.expect("MCP handshake"))
    }

    fn file(&self, id: &str) -> String {
        std::fs::read_to_string(self.dir.path().join("tasks").join(format!("{id}.md"))).unwrap()
    }
}

impl Drop for Pitwall {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct Agent(RunningService<RoleClient, ()>);

impl Agent {
    async fn call(&self, tool: &'static str, args: Value) -> Result<String, String> {
        let Value::Object(args) = args else { panic!("arguments must be an object") };
        let result = self
            .0
            .call_tool(CallToolRequestParams::new(tool).with_arguments(args))
            .await
            .unwrap_or_else(|err| panic!("{tool}: {err}"));
        let text: String = result.content.iter().filter_map(|c| c.as_text()).map(|t| t.text.as_str()).collect();
        if result.is_error == Some(true) { Err(text) } else { Ok(text) }
    }

    async fn ok(&self, tool: &'static str, args: Value) -> String {
        self.call(tool, args).await.unwrap_or_else(|err| panic!("{tool} failed: {err}"))
    }

    async fn refused(&self, tool: &'static str, args: Value) -> String {
        match self.call(tool, args).await {
            Err(err) => err,
            Ok(text) => panic!("{tool} should fail, got: {text}"),
        }
    }

    async fn tools(&self) -> Vec<String> {
        let mut names: Vec<String> = self
            .0
            .list_all_tools()
            .await
            .unwrap()
            .into_iter()
            .map(|t| t.name.into_owned())
            .collect();
        names.sort();
        names
    }
}

fn task(title: &str, role: &str, files: &[&str], depends_on: &[&str]) -> Value {
    json!({
        "title": title,
        "role": role,
        "files": files,
        "depends_on": depends_on,
        "task": "Do it.",
        "criteria": ["works"],
        "context": "Smoke test.",
    })
}

/// The project's task folder, byte for byte.
/// The project's own tasks and journal, which the tests must not touch.
fn project_vault() -> BTreeMap<PathBuf, Vec<u8>> {
    let vault = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../obsidian");
    ["Tapşırıqlar", "Jurnal"]
        .iter()
        .filter_map(|folder| std::fs::read_dir(vault.join(folder)).ok())
        .flatten()
        .map(|e| e.unwrap().path())
        .map(|p| (p.clone(), std::fs::read(p).unwrap()))
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn three_agents_on_one_board() {
    let vault_before = project_vault();
    let orch = Pitwall::start(true);
    let claude = orch.connect(CLAUDE).await;
    let agy = orch.connect(AGY).await;
    let agy2 = orch.connect(AGY2).await;

    // The task tools, and the board's (`pitwall serve` has a board).
    let all = [
        "ask_human",
        "board_status",
        "claim_task",
        "create_task",
        "finish_task",
        "get_task",
        "list_tasks",
        "open_web",
        "read_terminal",
        "review_task",
        "send_message",
        "spawn_agent",
        "stop_agent",
    ];
    assert_eq!(claude.tools().await, all);
    assert_eq!(
        agy.tools().await,
        ["board_status", "claim_task", "finish_task", "get_task", "list_tasks", "open_web", "send_message"]
    );

    // Five contested tasks: agy and agy2 claim each at the same moment.
    for n in 1..=5 {
        let created = claude
            .ok("create_task", task(&format!("Race {n}"), "frontend", &[&format!("web/r{n}/**")], &[]))
            .await;
        assert_eq!(created, format!("Created T-00{n} todo frontend - — Race {n}"));
    }
    let mut winners = BTreeMap::new();
    for n in 1..=5 {
        let id = format!("T-00{n}");
        let (a, b) = tokio::join!(
            agy.call("claim_task", json!({ "id": id })),
            agy2.call("claim_task", json!({ "id": id })),
        );
        let (winner, loser) = match (&a, &b) {
            (Ok(_), Err(lost)) => ("agy", lost),
            (Err(lost), Ok(_)) => ("agy2", lost),
            _ => panic!("{id}: exactly one claim must win: {a:?} {b:?}"),
        };
        assert_eq!(*loser, format!("{id} is in_progress; claim needs todo"));
        assert!(orch.file(&id).contains(&format!("claimed_by: {winner}\n")));
        winners.insert(id, winner);
    }
    let holder = |id: &str| if winners[id] == "agy" { (&agy, &agy2) } else { (&agy2, &agy) };

    // T-001 all the way: finish, reject, claim again, finish, approve.
    let (worker, other) = holder("T-001");
    let refused = other.refused("finish_task", json!({"id": "T-001", "result": "Not mine."})).await;
    assert_eq!(refused, format!("not allowed: T-001 is claimed by {}", winners["T-001"]));
    worker.ok("finish_task", json!({"id": "T-001", "result": "First try."})).await;
    let rejected = claude
        .ok("review_task", json!({"id": "T-001", "verdict": "reject", "note": "no tests"}))
        .await;
    assert_eq!(rejected, "T-001 todo frontend - — Race 1");
    other.ok("claim_task", json!({"id": "T-001"})).await;
    other.ok("finish_task", json!({"id": "T-001", "result": "With tests."})).await;
    let done = claude.ok("review_task", json!({"id": "T-001", "verdict": "approve"})).await;
    assert!(done.starts_with("T-001 done frontend "), "{done}");
    let file = orch.file("T-001");
    assert!(file.contains("## Nəticə\nWith tests.\n"), "{file}");
    assert!(file.contains("· claude: rədd edildi — no tests\n"), "{file}");
    assert!(file.contains("· claude: qəbul edildi\n"), "{file}");

    // Waiting on a task that is not done, and files someone else holds.
    claude.ok("create_task", task("After race 2", "frontend", &["web/after/**"], &["T-002"])).await;
    claude.ok("create_task", task("Inside race 3", "frontend", &["web/r3/inner/**"], &[])).await;
    let (_, idle) = holder("T-002");
    let refused = idle.refused("claim_task", json!({"id": "T-006"})).await;
    assert_eq!(refused, "T-006 waits on tasks that are not done: T-002");
    let refused = idle.refused("claim_task", json!({"id": "T-007"})).await;
    assert_eq!(refused, "T-007 would touch files that T-003 is working on (web/r3/inner/** overlaps web/r3/**)");

    // Roles: agents outside their tools, claude outside its roles, and no self-review.
    let refused = agy.refused("create_task", task("X", "frontend", &["web/**"], &[])).await;
    assert_eq!(refused, "not allowed: agy (frontend) may not use create_task");
    let refused = agy2.refused("review_task", json!({"id": "T-001", "verdict": "approve"})).await;
    assert_eq!(refused, "not allowed: agy2 (frontend) may not use review_task");
    let refused = claude.refused("claim_task", json!({"id": "T-006"})).await;
    assert_eq!(refused, "not allowed: T-006 needs the frontend role");
    claude.ok("create_task", task("Backend", "backend", &["crates/**"], &[])).await;
    claude.ok("claim_task", json!({"id": "T-008"})).await;
    claude.ok("finish_task", json!({"id": "T-008", "result": "Done."})).await;
    let refused = claude.refused("review_task", json!({"id": "T-008", "verdict": "approve"})).await;
    assert_eq!(refused, "not allowed: claude cannot review its own work");

    let listing = agy.ok("list_tasks", json!({"status": "done"})).await;
    assert!(listing.starts_with("T-001 done frontend "), "{listing}");

    // An unknown token gets no session at all.
    let config = StreamableHttpClientTransportConfig::with_uri(orch.url.clone()).auth_header("not-a-token");
    assert!(().serve(StreamableHttpClientTransport::from_config(config)).await.is_err());

    // The server journaled every transition, refusals none.
    let journal = orch.journal();
    assert!(journal.contains(" · claude · T-008 → todo — Backend\n"), "{journal}");
    assert!(journal.contains(" · claude · T-008 → review — Backend\n"), "{journal}");
    assert!(!journal.contains("T-008 → done"), "{journal}");
    let transitions = journal.lines().filter(|l| l.starts_with("- ") && l.contains(" → ")).count();
    assert_eq!(transitions, 20, "5 creates, 5 race winners, T-001 rejected and redone, T-006..T-008: {journal}");

    assert!(project_vault() == vault_before, "the project's vault changed");
}

#[tokio::test(flavor = "multi_thread")]
async fn without_a_journal_folder_the_board_still_works() {
    let orch = Pitwall::start(false);
    let claude = orch.connect(CLAUDE).await;
    claude.ok("create_task", task("Backend", "backend", &["crates/**"], &[])).await;
    assert!(orch.file("T-001").contains("status: todo\n"));
    assert!(!orch.dir.path().join("journal").exists());
    let log = orch.log.lock().unwrap().clone();
    assert!(log.contains("journal folder not found; transitions are not journaled"), "{log}");
}

/// Stand-ins for the agent CLIs: each appends its name and arguments, one
/// `[arg]` per argument, to `$ORCH_TEST_LOG`.
fn fake_clis(dir: &Path) -> PathBuf {
    let bin = dir.join("bin");
    std::fs::create_dir(&bin).unwrap();
    for name in ["claude", "agy", "codex"] {
        let path = bin.join(name);
        std::fs::write(
            &path,
            "#!/bin/sh\n{ printf '%s' \"${0##*/}\"; for a in \"$@\"; do printf ' [%s]' \"$a\"; done; printf '\\n'; } >> \"$ORCH_TEST_LOG\"\n",
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
    }
    bin
}

struct Cli {
    dir: TempDir,
    bin: PathBuf,
}

impl Cli {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        write_agents(&dir.path().join("agents.yaml"));
        let bin = fake_clis(dir.path());
        Self { dir, bin }
    }

    fn run(&self, args: &[&str]) -> Output {
        Command::new(ORCH)
            .args(args)
            .arg("--agents")
            .arg(self.dir.path().join("agents.yaml"))
            .env("PATH", &self.bin)
            // `connect agy --apply` writes agy's settings under the home folder.
            .env("HOME", self.dir.path())
            .env("ORCH_TEST_LOG", self.dir.path().join("calls.log"))
            .env("NO_COLOR", "1")
            .output()
            .unwrap()
    }

    fn calls(&self) -> String {
        std::fs::read_to_string(self.dir.path().join("calls.log")).unwrap_or_default()
    }
}

fn stdout(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).into_owned()
}

#[cfg(unix)]
#[test]
fn connect_shows_commands_without_tokens() {
    let cli = Cli::new();
    for agent in ["claude", "agy"] {
        let output = cli.run(&["connect", agent]);
        assert!(output.status.success());
        let text = stdout(&output);
        assert!(text.contains(&format!("export PITWALL_TOKEN=\"$({ORCH} token {agent})\"")), "{text}");
        assert!(text.contains("\"Authorization: Bearer $PITWALL_TOKEN\""), "{text}");
        assert!(!text.contains(CLAUDE) && !text.contains(AGY), "{text}");
    }
    let codex = stdout(&cli.run(&["connect", "codex"]));
    assert!(!codex.contains(CODEX), "{codex}");
    assert!(codex.contains("codex mcp add tasks --url http://127.0.0.1:7777/mcp --bearer-token-env-var PITWALL_TOKEN"));
    assert_eq!(cli.calls(), "", "showing runs nothing");

    // `pitwall token` prints the token alone, for $(...).
    let token = cli.run(&["token", "agy"]);
    assert_eq!(stdout(&token), format!("{AGY}\n"));
    // `orch`, the old name, is the same program with the same tokens.
    let old = Command::new(OLD_NAME).args(["token", "agy", "--agents"]).arg(cli.dir.path().join("agents.yaml")).output().unwrap();
    assert_eq!(stdout(&old), format!("{AGY}\n"));
}

#[cfg(unix)]
#[test]
fn connect_apply_registers_the_server() {
    let cli = Cli::new();
    for agent in ["claude", "agy", "codex"] {
        let output = cli.run(&["connect", agent, "--apply"]);
        assert!(output.status.success(), "{agent}: {output:?}");
        let text = stdout(&output);
        assert!(![CLAUDE, AGY, CODEX].iter().any(|t| text.contains(t)), "{text}");
    }
    let url = "http://127.0.0.1:7777/mcp";
    assert_eq!(
        cli.calls(),
        format!(
            "claude [mcp] [remove] [--scope] [local] [tasks]\n\
             claude [mcp] [add] [--scope] [local] [--transport] [http] [tasks] [{url}] [--header] [Authorization: Bearer {CLAUDE}] [--header] [X-Pitwall-Session: ${{PITWALL_SESSION}}]\n\
             agy [mcp] [add] [--header] [Authorization: Bearer {AGY}] [tasks] [{url}]\n\
             codex [mcp] [add] [tasks] [--url] [{url}] [--bearer-token-env-var] [PITWALL_TOKEN]\n"
        )
    );
}

/// T-056: agy calls Pitwall's tools without asking, except starting and ending
/// agents; its other settings and rules stay as they were.
#[cfg(unix)]
#[test]
fn connect_apply_lets_agy_call_the_task_tools() {
    let cli = Cli::new();
    let settings = cli.dir.path().join(".gemini/antigravity-cli/settings.json");
    std::fs::create_dir_all(settings.parent().unwrap()).unwrap();
    std::fs::write(&settings, r#"{"model": "m", "trustedWorkspaces": ["/w"], "permissions": {"allow": ["command(git status)"], "deny": ["mcp(x/y)"]}}"#).unwrap();

    let shown = stdout(&cli.run(&["connect", "agy"]));
    assert!(shown.contains("~/.gemini/antigravity-cli/settings.json"), "{shown}");
    assert!(shown.contains("mcp(tasks/send_message)") && shown.contains("spawn_agent, stop_agent) still ask"), "{shown}");
    assert!(std::fs::read_to_string(&settings).unwrap().contains("\"model\": \"m\""), "showing changes nothing");

    let output = cli.run(&["connect", "agy", "--apply"]);
    assert!(output.status.success(), "{output:?}");
    assert!(stdout(&output).contains("11 rules under permissions.allow"), "{}", stdout(&output));
    let read = || -> serde_json::Value { serde_json::from_str(&std::fs::read_to_string(&settings).unwrap()).unwrap() };
    let after = read();
    assert_eq!(after["model"], "m");
    assert_eq!(after["trustedWorkspaces"], serde_json::json!(["/w"]));
    assert_eq!(after["permissions"]["deny"], serde_json::json!(["mcp(x/y)"]));
    let allow: Vec<&str> = after["permissions"]["allow"].as_array().unwrap().iter().map(|r| r.as_str().unwrap()).collect();
    assert_eq!(allow.len(), 12, "{allow:?}");
    assert_eq!(allow[0], "command(git status)");
    for tool in ["list_tasks", "claim_task", "finish_task", "send_message", "ask_human", "read_terminal", "board_status"] {
        assert!(allow.contains(&format!("mcp(tasks/{tool})").as_str()), "{tool}: {allow:?}");
    }
    assert!(!allow.iter().any(|r| r.contains("spawn_agent") || r.contains("stop_agent")), "{allow:?}");

    // Again: nothing doubles.
    let again = cli.run(&["connect", "agy", "--apply"]);
    assert!(stdout(&again).contains("already calls the task tools without asking"), "{}", stdout(&again));
    assert_eq!(read()["permissions"]["allow"].as_array().unwrap().len(), 12);

    // No settings yet: the file is made. Broken settings: left alone, the server is still registered.
    std::fs::remove_file(&settings).unwrap();
    assert!(cli.run(&["connect", "agy", "--apply"]).status.success());
    assert_eq!(read()["permissions"]["allow"].as_array().unwrap().len(), 11);
    std::fs::write(&settings, "{ not json").unwrap();
    let broken = cli.run(&["connect", "agy", "--apply"]);
    assert!(broken.status.success());
    assert!(String::from_utf8_lossy(&broken.stderr).contains("cannot update"), "{broken:?}");
    assert_eq!(std::fs::read_to_string(&settings).unwrap(), "{ not json");
}

#[cfg(unix)]
#[test]
fn connect_explains_what_is_missing() {
    let cli = Cli::new();
    // An agents file without a codex entry.
    std::fs::write(
        cli.dir.path().join("agents.yaml"),
        format!("agents:\n  claude: {{roles: [backend], token: {CLAUDE}}}\n"),
    )
    .unwrap();
    let output = cli.run(&["connect", "codex"]);
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("agents.yaml has no agent named codex"));

    std::fs::remove_file(cli.bin.join("claude")).unwrap();
    let output = cli.run(&["connect", "claude", "--apply"]);
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("claude is not installed or not on PATH"));
}
