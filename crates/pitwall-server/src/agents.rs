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

/// The whole catalog: the built-in agents, then those in `catalog.json`
/// beside `board` (if there is a board and a file).
pub async fn catalog(board: Option<&Path>) -> Vec<Agent> {
    let mut agents = builtin();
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
    let shell = Listed {
        id: "shell".into(),
        label: "Shell".into(),
        command: std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into()),
        found: true,
        yolo: false,
        resume: false,
        custom: false,
    };
    std::iter::once(shell)
        .chain(agents.iter().map(|a| Listed {
            id: a.id.clone(),
            label: a.label.clone(),
            command: a.command.join(" "),
            found: found(&a.command[0], path),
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
}
