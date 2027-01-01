//! `pitwall-runner connect <agent> [--apply]`: lets an agent CLI reach the
//! server's task tools from the terminals this runner opens.
//!
//! Every terminal gets its own token: the runner sets `PITWALL_URL` (the
//! server's `/mcp`) and `PITWALL_TOKEN` for it. So each CLI is set up once,
//! to read them when it starts, and its config never holds a token:
//!
//! | CLI | URL | token |
//! |---|---|---|
//! | claude | `${PITWALL_URL}` | header `Bearer ${PITWALL_TOKEN}`, user scope (every folder) |
//! | codex | `<server>/mcp` (codex expands nothing in its URL) | `--bearer-token-env-var PITWALL_TOKEN` |
//! | opencode | `{env:PITWALL_URL}` | header `Bearer {env:PITWALL_TOKEN}` |
//! | agy | — | agy expands no variables, so it starts `pitwall-runner mcp`, a bridge that reads both ([`crate::bridge`]) |
//!
//! Without `--apply` the commands are only shown.

use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Stdio};

use clap::ValueEnum;
use serde_json::{Value, json};

use crate::agents::Lookup;
use crate::config::Server;

/// The MCP server's name in each CLI: its tools are `mcp__tasks__*`.
pub const NAME: &str = "tasks";

/// The tools agy may call without asking: the task tools and the board
/// tools that read, talk or show. `spawn_agent` and `stop_agent` still ask.
pub const AGY_TRUSTED: &[&str] = &[
    "list_tasks",
    "get_task",
    "create_task",
    "claim_task",
    "finish_task",
    "review_task",
    "board_status",
    "send_message",
    "read_terminal",
    "ask_human",
    "reply",
    "say",
    "open_web",
];

/// agy's settings, under the home folder (its permission rules).
const AGY_SETTINGS: &str = ".gemini/antigravity-cli/settings.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
pub enum AgentCli {
    Claude,
    Codex,
    Agy,
    Opencode,
}

impl AgentCli {
    pub fn name(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Agy => "agy",
            Self::Opencode => "opencode",
        }
    }
}

/// One thing `connect` does.
#[derive(Debug, Clone, PartialEq)]
pub enum Step {
    /// Runs the CLI with these arguments; `may_fail`: a failure is fine
    /// (removing what is not there).
    Run { args: Vec<String>, may_fail: bool },
    /// Sets `mcp.tasks` in opencode's config file.
    OpencodeEntry { path: PathBuf, entry: Value },
    /// Adds rules to `permissions.allow` in agy's settings.
    AgyTrust { path: PathBuf, rules: Vec<String> },
}

fn strings(args: &[&str]) -> Vec<String> {
    args.iter().map(|a| (*a).to_string()).collect()
}

/// What `connect` does for `cli`. `server` is needed only by codex;
/// `runner` is this program, which agy starts as its bridge.
pub fn plan(cli: AgentCli, server: Option<&Server>, runner: &Path, home: Option<&Path>) -> Result<Vec<Step>, String> {
    Ok(match cli {
        AgentCli::Claude => vec![
            Step::Run { args: strings(&["mcp", "remove", "--scope", "user", NAME]), may_fail: true },
            Step::Run {
                args: strings(&[
                    "mcp",
                    "add",
                    "--scope",
                    "user",
                    "--transport",
                    "http",
                    NAME,
                    "${PITWALL_URL}",
                    "--header",
                    "Authorization: Bearer ${PITWALL_TOKEN}",
                ]),
                may_fail: false,
            },
        ],
        AgentCli::Codex => {
            let server = server.ok_or(
                "codex needs the server's address: give --server https://<host> (or set PITWALL_RUNNER_SERVER, or server in runner.toml)",
            )?;
            vec![Step::Run {
                args: strings(&["mcp", "add", NAME, "--url", &server.mcp_url(), "--bearer-token-env-var", "PITWALL_TOKEN"]),
                may_fail: false,
            }]
        }
        AgentCli::Agy => {
            let runner = runner.to_str().ok_or("this program's path is not UTF-8")?;
            let mut steps = vec![Step::Run { args: strings(&["mcp", "add", NAME, "--", runner, "mcp"]), may_fail: false }];
            if let Some(home) = home {
                let rules = AGY_TRUSTED.iter().map(|tool| format!("mcp({NAME}/{tool})")).collect();
                steps.push(Step::AgyTrust { path: home.join(AGY_SETTINGS), rules });
            }
            steps
        }
        AgentCli::Opencode => {
            let path = opencode_config(home).ok_or("no home folder, so no opencode config; set HOME")?;
            vec![Step::OpencodeEntry { path, entry: opencode_entry() }]
        }
    })
}

/// opencode's entry: it fills in `{env:…}` from its own environment.
pub fn opencode_entry() -> Value {
    json!({
        "type": "remote",
        "url": "{env:PITWALL_URL}",
        "enabled": true,
        "oauth": false,
        "headers": { "Authorization": "Bearer {env:PITWALL_TOKEN}" },
    })
}

/// opencode's global config: `opencode.json` in `$XDG_CONFIG_HOME/opencode`,
/// else `~/.config/opencode`; `opencode.jsonc` there when only that exists.
pub fn opencode_config(home: Option<&Path>) -> Option<PathBuf> {
    let config = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| home.map(|home| home.join(".config")))?;
    let dir = config.join("opencode");
    let (json, jsonc) = (dir.join("opencode.json"), dir.join("opencode.jsonc"));
    Some(if !json.exists() && jsonc.exists() { jsonc } else { json })
}

/// A command for a POSIX shell or PowerShell: arguments with special
/// characters in single quotes, so `${PITWALL_URL}` reaches the CLI as it is.
pub fn shell_line(program: &str, args: &[String]) -> String {
    let mut line = program.to_string();
    for arg in args {
        line.push(' ');
        let plain = !arg.is_empty() && arg.chars().all(|c| c.is_ascii_alphanumeric() || "-_./:@%+=,".contains(c));
        if plain {
            line.push_str(arg);
        } else {
            line.push('\'');
            line.push_str(&arg.replace('\'', r"'\''"));
            line.push('\'');
        }
    }
    line
}

/// The steps as text to follow by hand.
pub fn instructions(cli: AgentCli, steps: &[Step]) -> String {
    let mut text = format!("Set up {} for the task tools in the terminals pitwall-runner opens:\n\n", cli.name());
    for step in steps {
        match step {
            Step::Run { args, may_fail } => {
                text.push_str("  ");
                text.push_str(&shell_line(cli.name(), args));
                if *may_fail {
                    text.push_str("   # fails if there is none; that is fine");
                }
                text.push('\n');
            }
            Step::OpencodeEntry { path, entry } => {
                let entry = json!({ "mcp": { NAME: entry } });
                let entry = serde_json::to_string_pretty(&entry).unwrap_or_default().replace('\n', "\n  ");
                text.push_str(&format!("  Add to {}, keeping what is there:\n\n  {entry}\n", path.display()));
            }
            Step::AgyTrust { path, rules } => {
                text.push_str(&format!(
                    "\n  To let agy call these tools without asking, add under permissions.allow in {}:\n  {}\n  \
                     (starting and ending agents, spawn_agent and stop_agent, still ask)\n",
                    path.display(),
                    rules.join(" ")
                ));
            }
        }
    }
    text.push_str(&format!(
        "\nNo token is written anywhere: each terminal gets its own in PITWALL_TOKEN.\n\
         Or run `pitwall-runner connect {} --apply` to do it now.",
        cli.name()
    ));
    text
}

/// Does the steps; prints what it runs, never a token (there is none).
pub fn apply(cli: AgentCli, steps: &[Step], lookup: &Lookup) -> ExitCode {
    for step in steps {
        match step {
            Step::Run { args, may_fail } => {
                let Some(program) = lookup.find(cli.name()) else {
                    eprintln!("pitwall-runner: {} is not installed or not on PATH", cli.name());
                    return ExitCode::FAILURE;
                };
                if !may_fail {
                    println!("Running: {}", shell_line(cli.name(), args));
                }
                let mut command = Command::new(&program);
                command.args(args);
                if *may_fail {
                    command.stdout(Stdio::null()).stderr(Stdio::null());
                }
                match command.status() {
                    Ok(status) if status.success() || *may_fail => {}
                    Ok(status) => {
                        eprintln!("pitwall-runner: {} failed ({status})", cli.name());
                        return ExitCode::FAILURE;
                    }
                    Err(err) if *may_fail => drop(err),
                    Err(err) => {
                        eprintln!("pitwall-runner: cannot run {}: {err}", program.display());
                        return ExitCode::FAILURE;
                    }
                }
            }
            Step::OpencodeEntry { path, entry } => match set_opencode_server(path, entry.clone()) {
                Ok(true) => println!("Wrote the `{NAME}` MCP server to {}", path.display()),
                Ok(false) => println!("opencode already has it ({}).", path.display()),
                Err(err) => {
                    eprintln!("pitwall-runner: cannot update {}: {err}", path.display());
                    return ExitCode::FAILURE;
                }
            },
            Step::AgyTrust { path, rules } => match allow_rules(path, rules) {
                Ok(0) => println!("agy already calls the task tools without asking ({}).", path.display()),
                Ok(added) => println!(
                    "agy now calls the task tools without asking: {added} rules under permissions.allow in {}. \
                     Starting and ending agents still ask.",
                    path.display()
                ),
                // The server is set up either way; agy will only ask more.
                Err(err) => eprintln!("pitwall-runner: cannot update {}: {err}; agy will ask before each task tool", path.display()),
            },
        }
    }
    println!("\n{} sees the task tools in new sessions started by pitwall-runner.", cli.name());
    ExitCode::SUCCESS
}

fn not_settings(why: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, why.into())
}

/// Changes the JSON object in the file at `path` with `change`, which says
/// whether it changed anything; only then is the file written, whole (never
/// half), keeping its permissions. A missing file is created.
fn edit_json(path: &Path, change: impl FnOnce(&mut serde_json::Map<String, Value>) -> io::Result<bool>) -> io::Result<bool> {
    let mut settings = match std::fs::read_to_string(path) {
        Ok(text) if text.trim().is_empty() => json!({}),
        Ok(text) => serde_json::from_str(&text).map_err(|err| not_settings(format!("not JSON: {err}")))?,
        Err(err) if err.kind() == io::ErrorKind::NotFound => json!({}),
        Err(err) => return Err(err),
    };
    let root = settings.as_object_mut().ok_or_else(|| not_settings("not a JSON object"))?;
    if !change(root)? {
        return Ok(false);
    }
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder)?;
    }
    let mut text = serde_json::to_string_pretty(&settings).map_err(|err| not_settings(err.to_string()))?;
    text.push('\n');
    let staged = path.with_extension("json.pitwall-new");
    let written = std::fs::write(&staged, text).and_then(|()| {
        if let Ok(meta) = std::fs::metadata(path) {
            std::fs::set_permissions(&staged, meta.permissions())?;
        }
        std::fs::rename(&staged, path)
    });
    if written.is_err() {
        let _ = std::fs::remove_file(&staged);
    }
    written.map(|()| true)
}

/// Sets `mcp.tasks` in opencode's config; returns whether it changed.
pub fn set_opencode_server(path: &Path, entry: Value) -> io::Result<bool> {
    edit_json(path, |root| {
        if root.is_empty() {
            root.insert("$schema".into(), json!("https://opencode.ai/config.json"));
        }
        let mcp = root.entry("mcp").or_insert_with(|| json!({}));
        let mcp = mcp.as_object_mut().ok_or_else(|| not_settings("`mcp` is not an object"))?;
        if mcp.get(NAME) == Some(&entry) {
            return Ok(false);
        }
        mcp.insert(NAME.into(), entry);
        Ok(true)
    })
}

/// Adds `rules` to `permissions.allow`, keeping every other setting and
/// rule; returns how many were new.
pub fn allow_rules(path: &Path, rules: &[String]) -> io::Result<usize> {
    let mut added = 0;
    edit_json(path, |root| {
        let permissions = root.entry("permissions").or_insert_with(|| json!({}));
        let permissions = permissions.as_object_mut().ok_or_else(|| not_settings("`permissions` is not an object"))?;
        let allow = permissions.entry("allow").or_insert_with(|| json!([]));
        let allow = allow.as_array_mut().ok_or_else(|| not_settings("`permissions.allow` is not a list"))?;
        for rule in rules {
            if !allow.iter().any(|have| have.as_str() == Some(rule)) {
                allow.push(Value::String(rule.clone()));
                added += 1;
            }
        }
        Ok(added > 0)
    })?;
    Ok(added)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run_args(steps: &[Step]) -> Vec<String> {
        steps
            .iter()
            .filter_map(|s| match s {
                Step::Run { args, may_fail: false } => Some(args.join(" ")),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn each_cli_reads_the_terminal_s_variables() {
        let server = Server::parse("https://p.example.com").unwrap();
        let runner = Path::new("/opt/pitwall-runner");
        let home = Path::new("/home/besir");

        let claude = plan(AgentCli::Claude, None, runner, Some(home)).unwrap();
        assert_eq!(
            run_args(&claude),
            ["mcp add --scope user --transport http tasks ${PITWALL_URL} --header Authorization: Bearer ${PITWALL_TOKEN}"]
        );
        let shown = instructions(AgentCli::Claude, &claude);
        assert!(
            shown.contains("claude mcp add --scope user --transport http tasks '${PITWALL_URL}' --header 'Authorization: Bearer ${PITWALL_TOKEN}'"),
            "{shown}"
        );

        assert!(plan(AgentCli::Codex, None, runner, Some(home)).unwrap_err().contains("--server"));
        let codex = plan(AgentCli::Codex, Some(&server), runner, Some(home)).unwrap();
        assert_eq!(run_args(&codex), ["mcp add tasks --url https://p.example.com/mcp --bearer-token-env-var PITWALL_TOKEN"]);

        let agy = plan(AgentCli::Agy, None, runner, Some(home)).unwrap();
        assert_eq!(run_args(&agy), ["mcp add tasks -- /opt/pitwall-runner mcp"]);
        let Some(Step::AgyTrust { path, rules }) = agy.last() else { panic!("no trust step") };
        assert_eq!(path, &home.join(AGY_SETTINGS));
        assert!(rules.contains(&"mcp(tasks/claim_task)".to_string()) && !rules.iter().any(|r| r.contains("spawn_agent")));

        let opencode = plan(AgentCli::Opencode, None, runner, Some(home)).unwrap();
        let Some(Step::OpencodeEntry { entry, .. }) = opencode.first() else { panic!("no opencode step") };
        assert_eq!(entry["url"], "{env:PITWALL_URL}");
        assert_eq!(entry["headers"]["Authorization"], "Bearer {env:PITWALL_TOKEN}");
    }

    #[test]
    fn opencode_config_keeps_other_settings() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("opencode.json");
        std::fs::write(&path, r#"{"model": "x", "mcp": {"other": {"type": "local"}}}"#).unwrap();
        assert!(set_opencode_server(&path, opencode_entry()).unwrap());
        assert!(!set_opencode_server(&path, opencode_entry()).unwrap(), "the second time changes nothing");
        let saved: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(saved["model"], "x");
        assert_eq!(saved["mcp"]["other"]["type"], "local");
        assert_eq!(saved["mcp"]["tasks"], opencode_entry());

        let fresh = dir.path().join("new/opencode.json");
        assert!(set_opencode_server(&fresh, opencode_entry()).unwrap());
        let saved: Value = serde_json::from_str(&std::fs::read_to_string(&fresh).unwrap()).unwrap();
        assert_eq!(saved["$schema"], "https://opencode.ai/config.json");

        std::fs::write(&path, "{ // comment\n}").unwrap();
        assert!(set_opencode_server(&path, opencode_entry()).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ // comment\n}", "left as it was");
    }

    #[test]
    fn agy_rules_are_added_once() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::fs::write(&path, r#"{"permissions": {"allow": ["mcp(tasks/get_task)"]}, "theme": "dark"}"#).unwrap();
        let rules = vec!["mcp(tasks/get_task)".to_string(), "mcp(tasks/list_tasks)".to_string()];
        assert_eq!(allow_rules(&path, &rules).unwrap(), 1);
        assert_eq!(allow_rules(&path, &rules).unwrap(), 0);
        let saved: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(saved["theme"], "dark");
        assert_eq!(saved["permissions"]["allow"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn quoting() {
        let args = ["plain", "two words", "it's", "${X}"].map(String::from);
        assert_eq!(shell_line("x", &args), r"x plain 'two words' 'it'\''s' '${X}'");
    }
}
