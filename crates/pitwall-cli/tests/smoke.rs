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
        "cancel_task",
        "card_changes",
        "claim_task",
        "create_task",
        "finish_task",
        "get_task",
        "link_notes",
        "list_notes",
        "list_tasks",
        "open_web",
        "read_note",
        "read_notes",
        "read_terminal",
        "reply",
        "review_task",
        "say",
        "send_message",
        "spawn_agent",
        "stop_agent",
        "write_note",
    ];
    assert_eq!(claude.tools().await, all);
    // Every role keeps the workspace's shared notes (T-168).
    assert_eq!(
        agy.tools().await,
        [
            "board_status",
            "card_changes",
            "claim_task",
            "finish_task",
            "get_task",
            "link_notes",
            "list_notes",
            "list_tasks",
            "open_web",
            "read_note",
            "read_notes",
            "say",
            "send_message",
            "write_note",
        ]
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
            // `connect agy --apply` writes agy's settings under the home folder,
            // `connect opencode --apply` opencode's config under ~/.config.
            .env("HOME", self.dir.path())
            .env_remove("XDG_CONFIG_HOME")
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

/// opencode: agents.yaml from before it was listed gets its token, and its
/// config gets the server with that token; nothing prints the token.
#[cfg(unix)]
#[test]
fn connect_apply_writes_opencode_config() {
    let cli = Cli::new();
    let agents = cli.dir.path().join("agents.yaml");
    let config = cli.dir.path().join(".config/opencode/opencode.json");
    std::fs::create_dir_all(config.parent().unwrap()).unwrap();
    std::fs::write(&config, r#"{"model": "nvidia/m", "provider": {"nvidia": {"options": {"baseURL": "https://x"}}}}"#).unwrap();

    // Without a token for opencode, showing says how to get one and changes nothing.
    let shown = cli.run(&["connect", "opencode"]);
    assert!(shown.status.success(), "{shown:?}");
    let text = stdout(&shown);
    assert!(text.contains("has no agent named opencode yet") && text.contains("connect opencode --apply` adds it"), "{text}");
    assert!(!std::fs::read_to_string(&agents).unwrap().contains("opencode"), "showing changes nothing");
    assert!(!std::fs::read_to_string(&config).unwrap().contains("mcp"), "showing changes nothing");

    let output = cli.run(&["connect", "opencode", "--apply"]);
    assert!(output.status.success(), "{output:?}");
    let token = cli.run(&["token", "opencode"]);
    let token = stdout(&token).trim().to_string();
    assert!(token.starts_with("pitwall_") && token.len() == 72, "{token}");
    let printed = format!("{}{}", stdout(&output), String::from_utf8_lossy(&output.stderr));
    assert!(!printed.contains(&token) && printed.contains("restart it"), "{printed}");

    let written: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&config).unwrap()).unwrap();
    assert_eq!(written["model"], "nvidia/m");
    assert_eq!(written["provider"]["nvidia"]["options"]["baseURL"], "https://x");
    let tasks = &written["mcp"]["tasks"];
    assert_eq!(tasks["type"], "remote");
    assert_eq!(tasks["url"], "http://127.0.0.1:7777/mcp");
    assert_eq!(tasks["headers"]["Authorization"], format!("Bearer {token}"));
    assert_eq!(tasks["headers"]["X-Pitwall-Session"], "{env:PITWALL_SESSION}");
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&config).unwrap().permissions().mode() & 0o777, 0o600);
    }
    // The other agents keep their tokens; opencode runs nothing.
    assert_eq!(stdout(&cli.run(&["token", "agy"])), format!("{AGY}\n"));
    assert_eq!(cli.calls(), "");

    // Again: the same token, nothing new.
    let again = cli.run(&["connect", "opencode", "--apply"]);
    assert!(again.status.success() && stdout(&again).contains("opencode already has it"), "{again:?}");
    assert_eq!(stdout(&cli.run(&["token", "opencode"])).trim(), token);

    // Now it has a token, the entry is shown with the token read from the environment.
    let shown = stdout(&cli.run(&["connect", "opencode"]));
    assert!(shown.contains("Bearer {env:PITWALL_TOKEN}") && !shown.contains(&token), "{shown}");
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
    assert!(stdout(&output).contains("13 rules under permissions.allow"), "{}", stdout(&output));
    let read = || -> serde_json::Value { serde_json::from_str(&std::fs::read_to_string(&settings).unwrap()).unwrap() };
    let after = read();
    assert_eq!(after["model"], "m");
    assert_eq!(after["trustedWorkspaces"], serde_json::json!(["/w"]));
    assert_eq!(after["permissions"]["deny"], serde_json::json!(["mcp(x/y)"]));
    let allow: Vec<&str> = after["permissions"]["allow"].as_array().unwrap().iter().map(|r| r.as_str().unwrap()).collect();
    assert_eq!(allow.len(), 14, "{allow:?}");
    assert_eq!(allow[0], "command(git status)");
    for tool in ["list_tasks", "claim_task", "finish_task", "send_message", "ask_human", "reply", "say", "read_terminal", "board_status"] {
        assert!(allow.contains(&format!("mcp(tasks/{tool})").as_str()), "{tool}: {allow:?}");
    }
    assert!(!allow.iter().any(|r| r.contains("spawn_agent") || r.contains("stop_agent")), "{allow:?}");

    // Again: nothing doubles.
    let again = cli.run(&["connect", "agy", "--apply"]);
    assert!(stdout(&again).contains("already calls the task tools without asking"), "{}", stdout(&again));
    assert_eq!(read()["permissions"]["allow"].as_array().unwrap().len(), 14);

    // No settings yet: the file is made. Broken settings: left alone, the server is still registered.
    std::fs::remove_file(&settings).unwrap();
    assert!(cli.run(&["connect", "agy", "--apply"]).status.success());
    assert_eq!(read()["permissions"]["allow"].as_array().unwrap().len(), 13);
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
    assert!(output.status.success());
    assert!(stdout(&output).contains("has no agent named codex yet"));
    let tok = cli.run(&["token", "codex"]);
    assert!(!tok.status.success());
    assert!(String::from_utf8_lossy(&tok.stderr).contains("agents.yaml has no agent named codex"));

    std::fs::remove_file(cli.bin.join("claude")).unwrap();
    let output = cli.run(&["connect", "claude", "--apply"]);
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("claude is not installed or not on PATH"));
}

// ── server mode (T-149) ────────────────────────────────────────

/// `pitwall` with none of server mode's variables from the test's own environment.
fn pitwall(args: &[&str], dir: &Path) -> Command {
    let mut command = Command::new(ORCH);
    command
        .args(args)
        .current_dir(dir)
        .env("NO_COLOR", "1")
        .env("RUST_LOG", "info")
        .env_remove("PITWALL_PUBLIC_URL")
        .env_remove("PITWALL_DATA")
        .env_remove("PITWALL_LISTEN")
        .env_remove("PITWALL_ROOT")
        .env_remove("PITWALL_ROOT_TOKEN");
    command
}

fn stderr(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).into_owned()
}

const ROOT_TOKEN: &str = "smoke-root-token-0123456789-0123456789";

#[test]
fn serve_needs_a_mode() {
    let dir = tempfile::tempdir().unwrap();
    let output = pitwall(&["serve"], dir.path()).output().unwrap();
    assert_eq!(output.status.code(), Some(2));
    let err = stderr(&output);
    assert!(err.contains("--local") && err.contains("--public-url"), "{err}");
}

#[test]
fn server_mode_needs_its_settings() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let data_arg = data.to_str().unwrap();
    let cases: [(&[&str], Option<&str>, &str); 5] = [
        (&["serve", "--public-url", "https://pitwall.example.com", "--data", data_arg], None, "PITWALL_ROOT_TOKEN"),
        (&["serve", "--public-url", "https://pitwall.example.com", "--data", data_arg], Some("too-short"), "at least 32"),
        (&["serve", "--public-url", "https://pitwall.example.com"], Some(ROOT_TOKEN), "--data"),
        (&["serve", "--public-url", "pitwall.example.com", "--data", data_arg], Some(ROOT_TOKEN), "https://"),
        (&["serve", "--public-url", "https://pitwall.example.com/board", "--data", data_arg], Some(ROOT_TOKEN), "without a path"),
    ];
    for (args, token, says) in cases {
        let mut command = pitwall(args, dir.path());
        if let Some(token) = token {
            command.env("PITWALL_ROOT_TOKEN", token);
        }
        let output = command.output().unwrap();
        assert_eq!(output.status.code(), Some(2), "{args:?}: {}", stderr(&output));
        assert!(stderr(&output).contains(says), "{args:?} should say {says}: {}", stderr(&output));
    }
    assert!(!data.exists(), "nothing is made before the settings are right");
}

/// One HTTP/1.1 request, the whole reply as text.
fn http(port: u16, request: &str) -> String {
    use std::io::{Read, Write};
    let mut stream = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream.write_all(request.as_bytes()).unwrap();
    let mut reply = String::new();
    stream.read_to_string(&mut reply).unwrap();
    reply
}

#[test]
fn server_mode_makes_its_data_folder_and_asks_for_a_login() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let mut child = pitwall(
        &["serve", "--public-url", "http://127.0.0.1:7777", "--listen", "127.0.0.1:0", "--web-dir", "no-web", "--data"],
        dir.path(),
    )
    .arg(&data)
    .env("PITWALL_ROOT", "boss")
    .env("PITWALL_ROOT_TOKEN", ROOT_TOKEN)
    .stdout(Stdio::null())
    .stderr(Stdio::piped())
    .spawn()
    .unwrap();
    let stderr = child.stderr.take().unwrap();
    let (port_tx, port_rx) = mpsc::channel();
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
    let port = port_rx.recv_timeout(Duration::from_secs(20));
    let port = match port {
        Ok(port) => port,
        Err(_) => {
            let _ = child.kill();
            panic!("server mode did not start:\n{}", log.lock().unwrap());
        }
    };

    for path in ["team.json", "board.canvas", "agents.yaml", "vault/obsidian/Tapşırıqlar", "vault/obsidian/Jurnal", "vault/obsidian/Başla.md"] {
        assert!(data.join(path).exists(), "{path} is made");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(data.join("team.json")).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }
    assert!(!std::fs::read_to_string(data.join("team.json")).unwrap().contains(ROOT_TOKEN));

    let me = http(port, "GET /api/me HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
    assert!(me.starts_with("HTTP/1.1 401"), "{me}");
    let body = format!("{{\"token\": \"{ROOT_TOKEN}\"}}");
    let login = http(
        port,
        &format!(
            "POST /api/login HTTP/1.1\r\nHost: x\r\nOrigin: http://127.0.0.1:7777\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        ),
    );
    assert!(login.starts_with("HTTP/1.1 200"), "{login}");
    assert!(login.contains("\"name\":\"boss\"") && login.contains("HttpOnly; Secure; SameSite=Strict"), "{login}");
    let board = http(port, &format!("GET /api/board HTTP/1.1\r\nHost: x\r\nCookie: pitwall={ROOT_TOKEN}\r\nConnection: close\r\n\r\n"));
    assert!(board.starts_with("HTTP/1.1 200") && board.contains("ws-boss"), "{board}");
    let _ = child.kill();
    let _ = child.wait();
}
