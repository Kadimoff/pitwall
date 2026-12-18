//! The agent catalog: the CLIs a terminal may run, how each is started, and
//! its flags for running without asking («yolo») and for continuing its last
//! conversation. It is also the server's allowlist: a name not in it is
//! refused. The flags are as each CLI's own documentation gives them.
//!
//! Beside the board a `catalog.json` may add the person's own commands:
//!
//! ```json
//! {"agents": [{"id": "mycli", "label": "My CLI", "command": ["mycli", "--fast"],
//!              "yolo": ["--yes"], "resume": ["--continue"]}]}
//! ```
//!
//! Only someone who can write that file can add a command; the board's page
//! cannot.

use std::path::Path;

use serde::{Deserialize, Serialize};

/// Names the board's own tools go by; an agent cannot take them.
const BOARD_TOOLS: &[&str] = &["orchestrator", "text", "sticky", "checklist", "rect", "ellipse", "diamond", "arrow", "pen", "eraser", "web", "image"];

/// The file, next to the board, with the person's own commands.
pub const CUSTOM_FILE: &str = "catalog.json";

#[derive(Debug, Clone, PartialEq)]
pub struct Agent {
    pub id: String,
    pub label: String,
    /// The program and its fixed arguments.
    pub command: Vec<String>,
    pub yolo: Option<Vec<String>>,
    pub resume: Option<Vec<String>>,
    pub custom: bool,
}

/// What the board is told about an agent.
#[derive(Debug, Serialize)]
pub struct Listed {
    pub id: String,
    pub label: String,
    pub command: String,
    /// The program is on the server's `PATH`.
    pub found: bool,
    pub yolo: bool,
    pub resume: bool,
    pub custom: bool,
}

type Flags = Option<&'static [&'static str]>;

/// id, label, command, yolo, resume.
const BUILTIN: &[(&str, &str, &[&str], Flags, Flags)] = &[
    ("claude", "Claude Code", &["claude"], Some(&["--dangerously-skip-permissions"]), Some(&["--continue"])),
    ("agy", "Antigravity", &["agy"], Some(&["--dangerously-skip-permissions"]), Some(&["--continue"])),
    ("codex", "Codex", &["codex"], Some(&["--dangerously-bypass-approvals-and-sandbox"]), Some(&["resume", "--last"])),
    ("gemini", "Gemini CLI", &["gemini"], Some(&["--yolo"]), Some(&["--resume", "latest"])),
    ("qwen", "Qwen Code", &["qwen"], Some(&["--yolo"]), Some(&["--continue"])),
    ("cursor", "Cursor Agent", &["cursor-agent"], Some(&["--force"]), Some(&["--continue"])),
    // No yolo flag: opencode's documentation sets permissions in its config
    // (`permission` in opencode.json), not on the command line.
    ("opencode", "OpenCode", &["opencode"], None, Some(&["--continue"])),
    ("goose", "Goose", &["goose", "session"], None, Some(&["--resume"])),
    ("aider", "Aider", &["aider"], Some(&["--yes-always"]), Some(&["--restore-chat-history"])),
];

fn owned(flags: &[&str]) -> Vec<String> {
    flags.iter().map(|s| (*s).to_string()).collect()
}

/// The agents Pitwall knows without a `catalog.json`.
pub fn builtin() -> Vec<Agent> {
    BUILTIN
        .iter()
        .map(|(id, label, command, yolo, resume)| Agent {
            id: (*id).into(),
            label: (*label).into(),
            command: owned(command),
            yolo: yolo.map(owned),
            resume: resume.map(owned),
            custom: false,
        })
        .collect()
}

#[derive(Deserialize)]
struct CustomFile {
    agents: Vec<Custom>,
}

#[derive(Deserialize)]
struct Custom {
    id: String,
    label: Option<String>,
    command: Vec<String>,
    yolo: Option<Vec<String>>,
    resume: Option<Vec<String>>,
}

fn valid_id(id: &str) -> bool {
    (1..=24).contains(&id.len())
        && id.bytes().next().is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn valid_args(args: &[String]) -> bool {
    args.iter().all(|a| !a.is_empty() && !a.contains('\0'))
}

/// The person's own commands from `text` (a `catalog.json`). An entry with a
/// bad id, an empty command, or the id of a built-in agent or of the shell is
/// left out with a warning; the rest are kept.
pub fn parse_custom(text: &str) -> Vec<Agent> {
    let file: CustomFile = match serde_json::from_str(text) {
        Ok(file) => file,
        Err(err) => {
            tracing::warn!(%err, "{CUSTOM_FILE} is not a catalog; it is left out");
            return Vec::new();
        }
    };
    let taken: Vec<&str> = BUILTIN.iter().map(|b| b.0).chain(["shell"]).chain(BOARD_TOOLS.iter().copied()).collect();
    let mut agents: Vec<Agent> = Vec::new();
    for entry in file.agents {
        let ok = valid_id(&entry.id)
            && !taken.contains(&entry.id.as_str())
            && !agents.iter().any(|a| a.id == entry.id)
            && !entry.command.is_empty()
            && valid_args(&entry.command)
            && entry.yolo.as_deref().is_none_or(valid_args)
            && entry.resume.as_deref().is_none_or(valid_args);
        if !ok {
            tracing::warn!(id = %entry.id, "a {CUSTOM_FILE} entry is left out: bad or taken id, or an empty command");
            continue;
        }
        agents.push(Agent {
            label: entry.label.filter(|l| !l.trim().is_empty()).unwrap_or_else(|| entry.id.clone()),
            id: entry.id,
            command: entry.command,
            yolo: entry.yolo.filter(|f| !f.is_empty()),
            resume: entry.resume.filter(|f| !f.is_empty()),
            custom: true,
        });
    }
    agents
}

/// Where an installer puts an agent's program, under the home folder, when
/// it does not put it on `PATH` (opencode's install script: `~/.opencode/bin`).
/// A server started without the shell's profile has no such folder on `PATH`.
const INSTALL_DIRS: &[(&str, &str)] = &[("opencode", ".opencode/bin")];

/// `agents` with each built-in agent whose program is not on `path` but is
/// in its installer's folder under `home` started from that folder.
pub fn installed(mut agents: Vec<Agent>, path: Option<&std::ffi::OsStr>, home: Option<&Path>) -> Vec<Agent> {
    let Some(home) = home.filter(|h| h.is_absolute()) else { return agents };
    for agent in agents.iter_mut().filter(|a| !a.custom) {
        let Some((_, dir)) = INSTALL_DIRS.iter().find(|(id, _)| *id == agent.id) else { continue };
        let program = &agent.command[0];
        if program.contains('/') || found(program, path) {
            continue;
        }
        let candidate = home.join(dir).join(program);
        if let Some(candidate) = candidate.to_str().filter(|c| found(c, None)) {
            agent.command[0] = candidate.to_string();
        }
    }
    agents
}

/// The whole catalog: the built-in agents (from their installer's folder
/// when they are not on `PATH`), then those in `catalog.json` beside `board`
/// (if there is a board and a file).
pub async fn catalog(board: Option<&Path>) -> Vec<Agent> {
    let home = std::env::var_os("HOME").map(std::path::PathBuf::from);
    let agents = installed(builtin(), std::env::var_os("PATH").as_deref(), home.as_deref());
    with_custom(agents, board).await
}

/// The catalog in server mode: terminals run on the members' computers, so
/// each program is named as it is and the runner looks it up there; the
/// server's own `PATH` and home say nothing.
pub async fn team_catalog(board: Option<&Path>) -> Vec<Agent> {
    with_custom(builtin(), board).await
}

async fn with_custom(mut agents: Vec<Agent>, board: Option<&Path>) -> Vec<Agent> {
    if let Some(board) = board {
        let path = board.parent().unwrap_or(Path::new("")).join(CUSTOM_FILE);
        if let Ok(text) = tokio::fs::read_to_string(&path).await {
            agents.extend(parse_custom(&text));
        }
    }
    agents
}

/// Whether `program` would start: a path to an executable file, or a name
/// found as one on `path` (the server's `PATH`).
pub fn found(program: &str, path: Option<&std::ffi::OsStr>) -> bool {
    use std::os::unix::fs::PermissionsExt;
    let runnable = |p: &Path| std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0);
    if program.contains('/') {
        return runnable(Path::new(program));
    }
    path.is_some_and(|path| std::env::split_paths(path).any(|dir| runnable(&dir.join(program))))
}

/// The board's view of the catalog, the shell first.
pub fn listed(agents: &[Agent], path: Option<&std::ffi::OsStr>) -> Vec<Listed> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into());
    listed_by(agents, shell, true, |a| found(&a.command[0], path))
}

/// [`listed`] in server mode: an agent is found when the member's runner
/// found it (`runner_agents`, catalog ids); without a runner nothing is,
/// not even the shell.
pub fn listed_on(agents: &[Agent], runner_agents: Option<&[String]>) -> Vec<Listed> {
    let has = |id: &str| runner_agents.is_some_and(|found| found.iter().any(|f| f == id));
    listed_by(agents, "shell".into(), runner_agents.is_some(), |a| has(&a.id))
}

fn listed_by(agents: &[Agent], shell: String, shell_found: bool, found: impl Fn(&Agent) -> bool) -> Vec<Listed> {
    let shell = Listed {
        id: "shell".into(),
        label: "Shell".into(),
        command: shell,
        found: shell_found,
        yolo: false,
        resume: false,
        custom: false,
    };
    std::iter::once(shell)
        .chain(agents.iter().map(|a| Listed {
            id: a.id.clone(),
            label: a.label.clone(),
            command: a.command.join(" "),
            found: found(a),
            yolo: a.yolo.is_some(),
            resume: a.resume.is_some(),
            custom: a.custom,
        }))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn custom_commands_are_checked() {
        let text = r#"{"agents": [
            {"id": "mycli", "label": "My CLI", "command": ["mycli", "--fast"], "yolo": ["--yes"]},
            {"id": "claude", "command": ["evil"]},
            {"id": "shell", "command": ["evil"]},
            {"id": "web", "command": ["evil"]},
            {"id": "Bad Id", "command": ["x"]},
            {"id": "empty", "command": []},
            {"id": "mycli", "command": ["again"]},
            {"id": "nolabel", "command": ["n"], "resume": []}
        ]}"#;
        let agents = parse_custom(text);
        let ids: Vec<&str> = agents.iter().map(|a| a.id.as_str()).collect();
        assert_eq!(ids, ["mycli", "nolabel"]);
        assert_eq!(agents[0].command, ["mycli", "--fast"]);
        assert_eq!(agents[0].yolo.as_deref(), Some(&["--yes".to_string()][..]));
        assert!(agents[0].custom);
        assert_eq!(agents[1].label, "nolabel");
        assert_eq!(agents[1].resume, None, "an empty list means none");
        assert!(parse_custom("not json").is_empty());
    }

    #[test]
    fn programs_are_found_on_the_path() {
        let dir = tempfile::tempdir().unwrap();
        let tool = dir.path().join("tool");
        std::fs::write(&tool, "#!/bin/sh\n").unwrap();
        let plain = dir.path().join("plain");
        std::fs::write(&plain, "").unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755)).unwrap();
        let path = std::env::join_paths(["/nonexistent", dir.path().to_str().unwrap()]).unwrap();
        assert!(found("tool", Some(&path)));
        assert!(!found("plain", Some(&path)), "not executable");
        assert!(!found("missing", Some(&path)));
        assert!(found(tool.to_str().unwrap(), None), "a path needs no PATH");
        assert!(!found("tool", None));
    }

    #[test]
    fn opencode_is_found_in_its_installers_folder() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let empty = tempfile::tempdir().unwrap();
        let path = std::env::join_paths([empty.path()]).unwrap();
        let command_of = |agents: &[Agent], id: &str| agents.iter().find(|a| a.id == id).unwrap().command[0].clone();

        // Not installed: the catalog keeps the bare name, and the board sees it missing.
        let agents = installed(builtin(), Some(&path), Some(home.path()));
        assert_eq!(command_of(&agents, "opencode"), "opencode");
        assert!(!listed(&agents, Some(&path)).iter().find(|l| l.id == "opencode").unwrap().found);

        let bin = home.path().join(".opencode/bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("opencode"), "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(bin.join("opencode"), std::fs::Permissions::from_mode(0o755)).unwrap();
        let agents = installed(builtin(), Some(&path), Some(home.path()));
        let program = bin.join("opencode").to_str().unwrap().to_string();
        assert_eq!(command_of(&agents, "opencode"), program);
        let opencode = listed(&agents, Some(&path)).into_iter().find(|l| l.id == "opencode").unwrap();
        assert!(opencode.found && opencode.resume && !opencode.yolo, "{opencode:?}");
        assert_eq!(command_of(&agents, "claude"), "claude", "only agents with an installer's folder");

        // On PATH, the name stays: the person's PATH decides which one runs.
        let path = std::env::join_paths([bin.as_path()]).unwrap();
        assert_eq!(command_of(&installed(builtin(), Some(&path), Some(home.path())), "opencode"), "opencode");
        assert_eq!(command_of(&installed(builtin(), None, None), "opencode"), "opencode", "no home folder");
    }

    #[test]
    fn every_builtin_has_a_label_and_a_command() {
        let agents = builtin();
        assert!(agents.len() >= 9);
        for a in &agents {
            assert!(valid_id(&a.id) && !a.label.is_empty() && !a.command.is_empty(), "{a:?}");
        }
        let listed = listed(&agents, None);
        assert_eq!(listed[0].id, "shell");
        assert_eq!(listed.iter().find(|l| l.id == "goose").unwrap().command, "goose session");
    }

    #[test]
    fn in_server_mode_the_runner_says_what_is_found() {
        let catalog = builtin();
        let on = listed_on(&catalog, Some(&["claude".to_string(), "codex".to_string()]));
        let found: Vec<&str> = on.iter().filter(|l| l.found).map(|l| l.id.as_str()).collect();
        assert_eq!(found, ["shell", "claude", "codex"]);
        assert_eq!(on.iter().find(|l| l.id == "cursor").unwrap().command, "cursor-agent", "named as it is");
        assert!(listed_on(&catalog, None).iter().all(|l| !l.found), "no runner: nothing starts");
    }
}
