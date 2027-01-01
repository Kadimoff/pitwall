//! Agent tokens: which agent a request comes from, and with which roles.
//!
//! Phase 2 reads them from a static file (`agents.yaml`, outside the repo and
//! the vault); in phase 4 the orchestrator will issue a token per session.

use std::collections::{BTreeMap, HashSet};
use std::fmt;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use pitwall_core::{Actor, Role, is_valid_agent_name};
use serde::Deserialize;

/// Tokens shorter than this are refused, so a placeholder cannot slip through.
const MIN_TOKEN_LEN: usize = 32;

/// The agents a fresh `agents.yaml` lists, as in `obsidian/Plan/Rollar.md`.
const DEFAULT_AGENTS: &[(&str, &[Role])] = &[
    ("claude", &[Role::Planner, Role::Reviewer, Role::Backend]),
    ("agy", &[Role::Frontend]),
    ("codex", &[Role::Backend]),
    ("opencode", &[Role::Backend]),
];

/// The roles a fresh `agents.yaml` gives the agent `name`; `None` for a name
/// it does not list.
pub fn default_roles(name: &str) -> Option<&'static [Role]> {
    DEFAULT_AGENTS.iter().find(|(n, _)| *n == name).map(|(_, roles)| *roles)
}

/// An authenticated agent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Agent {
    pub name: String,
    pub roles: Vec<Role>,
}

impl Agent {
    pub fn actor(&self) -> Actor {
        Actor::agent(self.name.clone(), self.roles.iter().copied())
    }

    /// Whether one of the agent's roles grants `tool` (`obsidian/Plan/Rollar.md`).
    pub fn may_use(&self, tool: &str) -> bool {
        self.roles.iter().any(|role| tools_for(*role).contains(&tool))
    }

    pub fn roles_label(&self) -> String {
        let roles: Vec<&str> = self.roles.iter().map(|r| r.as_str()).collect();
        roles.join(", ")
    }
}

/// The MCP tools each role may call.
/// The planner leads: it starts and stops agents and asks the person; every
/// role sees the board and talks along its wires.
pub fn tools_for(role: Role) -> &'static [&'static str] {
    match role {
        Role::Planner => &[
            "create_task",
            "cancel_task",
            "list_tasks",
            "get_task",
            "board_status",
            "spawn_agent",
            "stop_agent",
            "send_message",
            "say",
            "open_web",
            "ask_human",
            "reply",
            "read_terminal",
            "card_changes",
            "read_notes",
            "write_note",
            "list_notes",
            "read_note",
            "link_notes",
        ],
        Role::Reviewer => &[
            "review_task",
            "list_tasks",
            "get_task",
            "board_status",
            "send_message",
            "say",
            "read_terminal",
            "card_changes",
            "read_notes",
            "write_note",
            "list_notes",
            "read_note",
            "link_notes",
        ],
        Role::Frontend | Role::Backend => &[
            "claim_task",
            "finish_task",
            "list_tasks",
            "get_task",
            "board_status",
            "send_message",
            "say",
            "open_web",
            "card_changes",
            "read_notes",
            "write_note",
            "list_notes",
            "read_note",
            "link_notes",
        ],
    }
}

/// The token table. Its `Debug` output never shows a token.
#[derive(Clone)]
pub struct Agents {
    entries: Vec<(String, Agent)>,
}

impl fmt::Debug for Agents {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_list().entries(self.entries.iter().map(|(_, agent)| agent)).finish()
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    agents: BTreeMap<String, Entry>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    roles: Vec<Role>,
    token: String,
}

impl Agents {
    /// Reads `agents.yaml`. Warns when other users may read it.
    pub fn load(path: &Path) -> io::Result<Self> {
        let text = std::fs::read_to_string(path)?;
        warn_if_shared(path);
        Self::parse(&text).map_err(|reason| {
            io::Error::new(io::ErrorKind::InvalidData, format!("{}: {reason}", path.display()))
        })
    }

    /// Parses the file's text. Error messages never contain a token.
    pub fn parse(yaml: &str) -> Result<Self, String> {
        // serde-saphyr errors may quote the source, which holds tokens: report
        // only where the problem is.
        let file: File = serde_saphyr::from_str(yaml).map_err(|err| {
            let at = err
                .location()
                .map(|l| format!(" at line {}, column {}", l.line(), l.column()))
                .unwrap_or_default();
            format!("not a valid agents file{at}; expected `agents: {{name: {{roles: [...], token: ...}}}}`")
        })?;
        if file.agents.is_empty() {
            return Err("no agents listed".into());
        }
        let mut seen = HashSet::new();
        let mut entries = Vec::new();
        for (name, entry) in file.agents {
            if !is_valid_agent_name(&name) {
                return Err(format!("'{name}' is not a valid agent name (lowercase letters, digits, - and _)"));
            }
            if entry.roles.is_empty() {
                return Err(format!("{name} has no roles"));
            }
            if entry.token.len() < MIN_TOKEN_LEN || entry.token.chars().any(char::is_whitespace) {
                return Err(format!("{name}'s token must be at least {MIN_TOKEN_LEN} characters, without spaces"));
            }
            if !seen.insert(entry.token.clone()) {
                return Err(format!("{name} shares its token with another agent"));
            }
            entries.push((entry.token, Agent { name, roles: entry.roles }));
        }
        Ok(Self { entries })
    }

    /// Writes a new `agents.yaml` with fresh tokens for the default agents,
    /// readable by the owner only. Fails if the file exists.
    pub fn create_default(path: &Path) -> io::Result<Self> {
        let mut text = String::from(
            "# Pitwall agent tokens: who may use the task tools at /mcp, and with which roles.\n\
             # Secret: keep this file private and out of git and the vault.\n\
             # Roles and their tools: obsidian/Plan/Rollar.md\n\
             agents:\n",
        );
        for (name, roles) in DEFAULT_AGENTS {
            let roles: Vec<&str> = roles.iter().map(|r| r.as_str()).collect();
            text.push_str(&format!(
                "  {name}:\n    roles: [{}]\n    token: {}\n",
                roles.join(", "),
                new_token()?
            ));
        }
        let agents = Self::parse(&text).map_err(io::Error::other)?;
        if let Some(dir) = path.parent() {
            create_private_dir(dir)?;
        }
        let mut file = create_private_file(path)?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        Ok(agents)
    }

    /// Adds the agent `name` with `roles` and a fresh token to the
    /// `agents.yaml` at `path`, keeping every other line as it is; for a file
    /// from before that agent was listed (opencode). Does nothing if the
    /// agent is there. The file is replaced whole and stays readable by the
    /// owner only. Errors never contain a token.
    pub fn add(path: &Path, name: &str, roles: &[Role]) -> io::Result<Self> {
        let invalid = |why: String| io::Error::new(io::ErrorKind::InvalidData, format!("{}: {why}", path.display()));
        let text = std::fs::read_to_string(path)?;
        let agents = Self::parse(&text).map_err(invalid)?;
        if agents.token_of(name).is_some() {
            return Ok(agents);
        }
        if !is_valid_agent_name(name) || roles.is_empty() {
            return Err(invalid(format!("cannot add '{name}': a bad name or no roles")));
        }
        // Indent the new entry as the file indents its agents.
        let indent = text
            .lines()
            .skip_while(|line| !line.starts_with("agents:"))
            .skip(1)
            .find(|line| !line.trim().is_empty() && !line.trim_start().starts_with('#'))
            .map_or(2, |line| line.len() - line.trim_start_matches(' ').len())
            .max(1);
        let (outer, inner) = (" ".repeat(indent), " ".repeat(indent * 2));
        let token = new_token()?;
        let role_names: Vec<&str> = roles.iter().map(|r| r.as_str()).collect();
        let mut new_text = text.clone();
        if !new_text.is_empty() && !new_text.ends_with('\n') {
            new_text.push('\n');
        }
        new_text.push_str(&format!("{outer}{name}:\n{inner}roles: [{}]\n{inner}token: {token}\n", role_names.join(", ")));
        // The file may be laid out so that the entry lands elsewhere: check before writing.
        let added = Self::parse(&new_text)
            .ok()
            .filter(|added| added.entries.len() == agents.entries.len() + 1 && added.token_of(name) == Some(token.as_str()))
            .ok_or_else(|| {
                invalid(format!(
                    "cannot add '{name}' to this layout; add `{name}: {{roles: [{}], token: <32+ characters>}}` under `agents:` by hand",
                    role_names.join(", ")
                ))
            })?;
        let staged = path.with_extension("yaml.pitwall-new");
        let _ = std::fs::remove_file(&staged);
        let written = create_private_file(&staged).and_then(|mut file| {
            file.write_all(new_text.as_bytes())?;
            file.sync_all()
        });
        if let Err(err) = written.and_then(|()| std::fs::rename(&staged, path)) {
            let _ = std::fs::remove_file(&staged);
            return Err(err);
        }
        Ok(added)
    }

    /// The agent holding `token`. Compares against every entry in constant
    /// time, so response timing does not reveal how much of a token matched.
    pub fn authenticate(&self, token: &str) -> Option<&Agent> {
        let mut found = None;
        for (known, agent) in &self.entries {
            if constant_time_eq(known.as_bytes(), token.as_bytes()) {
                found = Some(agent);
            }
        }
        found
    }

    pub fn agents(&self) -> impl Iterator<Item = &Agent> {
        self.entries.iter().map(|(_, agent)| agent)
    }

    /// An agent's token, for `pitwall connect` (T-007).
    pub fn token_of(&self, name: &str) -> Option<&str> {
        self.entries
            .iter()
            .find(|(_, agent)| agent.name == name)
            .map(|(token, _)| token.as_str())
    }
}

/// `$XDG_CONFIG_HOME/pitwall/agents.yaml`, else `~/.config/pitwall/agents.yaml`.
/// Before the rename (D-012) it was `…/orch/agents.yaml`: while only that one
/// exists it is used where it is, so agents keep their tokens.
pub fn default_path() -> Option<PathBuf> {
    let config = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")))?;
    Some(path_in(&config))
}

fn path_in(config: &std::path::Path) -> PathBuf {
    let new = config.join("pitwall").join("agents.yaml");
    let old = config.join("orch").join("agents.yaml");
    if !new.exists() && old.exists() { old } else { new }
}

/// `pitwall_` and 64 hex digits (256 random bits). Tokens made before the
/// rename start with `orch_` and keep working: a token is only looked up.
fn new_token() -> io::Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(io::Error::other)?;
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    Ok(format!("pitwall_{hex}"))
}

pub(crate) fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let diff = a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y));
    std::hint::black_box(diff) == 0
}

#[cfg(unix)]
fn create_private_dir(dir: &Path) -> io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)
}

#[cfg(not(unix))]
fn create_private_dir(dir: &Path) -> io::Result<()> {
    std::fs::create_dir_all(dir)
}

#[cfg(unix)]
fn create_private_file(path: &Path) -> io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(path)
}

#[cfg(not(unix))]
fn create_private_file(path: &Path) -> io::Result<std::fs::File> {
    std::fs::OpenOptions::new().write(true).create_new(true).open(path)
}

#[cfg(unix)]
fn warn_if_shared(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    if let Ok(meta) = std::fs::metadata(path)
        && meta.permissions().mode() & 0o077 != 0
    {
        tracing::warn!(
            path = %path.display(),
            "agent tokens are readable by other users; run `chmod 600` on the file"
        );
    }
}

#[cfg(not(unix))]
fn warn_if_shared(_path: &Path) {}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const TOKEN_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    fn yaml(entries: &[(&str, &str, &str)]) -> String {
        let mut text = String::from("agents:\n");
        for (name, roles, token) in entries {
            text.push_str(&format!("  {name}:\n    roles: [{roles}]\n    token: {token}\n"));
        }
        text
    }

    #[test]
    fn authenticates_by_token() {
        let agents = Agents::parse(&yaml(&[
            ("claude", "planner, reviewer, backend", TOKEN_A),
            ("agy", "frontend", TOKEN_B),
        ]))
        .unwrap();
        let agy = agents.authenticate(TOKEN_B).unwrap();
        assert_eq!(agy.name, "agy");
        assert_eq!(agy.roles, [Role::Frontend]);
        assert_eq!(agents.authenticate(TOKEN_A).unwrap().name, "claude");
        assert!(agents.authenticate("").is_none());
        assert!(agents.authenticate(&TOKEN_A[1..]).is_none());
        assert!(agents.authenticate(&TOKEN_A.replace('a', "A")).is_none());
        assert_eq!(agents.token_of("agy"), Some(TOKEN_B));
    }

    #[test]
    fn refuses_bad_files_without_quoting_tokens() {
        let cases = [
            ("no agents", "agents: {}\n".to_string()),
            ("bad name", yaml(&[("Claude", "backend", TOKEN_A)])),
            ("no roles", yaml(&[("claude", "", TOKEN_A)])),
            ("unknown role", yaml(&[("claude", "admin", TOKEN_A)])),
            ("short token", yaml(&[("claude", "backend", "secret")])),
            ("shared token", yaml(&[("claude", "backend", TOKEN_A), ("agy", "frontend", TOKEN_A)])),
            ("unknown key", format!("{}    tokn: x\n", yaml(&[("claude", "backend", TOKEN_A)]))),
        ];
        for (case, text) in cases {
            let err = Agents::parse(&text).expect_err(case);
            assert!(!err.contains(TOKEN_A), "{case}: {err}");
        }
    }

    #[test]
    fn roles_grant_the_tools_in_rollar() {
        let agent = |roles: &[Role]| Agent {
            name: "x".into(),
            roles: roles.to_vec(),
        };
        let planner = agent(&[Role::Planner]);
        assert!(planner.may_use("create_task") && planner.may_use("list_tasks") && planner.may_use("cancel_task"));
        assert!(!planner.may_use("review_task") && !planner.may_use("claim_task"));
        let reviewer = agent(&[Role::Reviewer]);
        assert!(reviewer.may_use("review_task") && !reviewer.may_use("finish_task"));
        let frontend = agent(&[Role::Frontend]);
        assert!(frontend.may_use("claim_task") && frontend.may_use("finish_task"));
        assert!(!frontend.may_use("create_task") && !frontend.may_use("review_task"));
        assert!(!frontend.may_use("release_task"));
    }

    #[test]
    fn the_old_config_folder_is_used_while_it_is_the_only_one() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(path_in(dir.path()), dir.path().join("pitwall/agents.yaml"), "neither: the new one");
        std::fs::create_dir_all(dir.path().join("orch")).unwrap();
        std::fs::write(dir.path().join("orch/agents.yaml"), "agents: {}\n").unwrap();
        assert_eq!(path_in(dir.path()), dir.path().join("orch/agents.yaml"), "only the old one: kept, tokens and all");
        std::fs::create_dir_all(dir.path().join("pitwall")).unwrap();
        std::fs::write(dir.path().join("pitwall/agents.yaml"), "agents: {}\n").unwrap();
        assert_eq!(path_in(dir.path()), dir.path().join("pitwall/agents.yaml"), "both: the new one");
    }

    #[test]
    fn creates_a_private_file_with_fresh_tokens() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pitwall").join("agents.yaml");
        let created = Agents::create_default(&path).unwrap();
        let loaded = Agents::load(&path).unwrap();
        let names: Vec<&str> = loaded.agents().map(|a| a.name.as_str()).collect();
        assert_eq!(names, ["agy", "claude", "codex", "opencode"]);
        for name in names {
            let token = loaded.token_of(name).unwrap();
            assert_eq!(created.token_of(name), Some(token));
            assert!(token.starts_with("pitwall_") && token.len() == 72, "{token}");
        }
        assert_ne!(loaded.token_of("claude"), loaded.token_of("agy"));
        assert!(Agents::create_default(&path).is_err(), "never overwrites");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&path), 0o600);
            assert_eq!(mode(path.parent().unwrap()), 0o700);
        }
        assert!(!format!("{loaded:?}").contains("pitwall_"));
    }

    #[test]
    fn an_older_file_gets_the_missing_agent_and_keeps_the_rest() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("agents.yaml");
        let old = format!("# mine\n{}# end", yaml(&[("claude", "planner", TOKEN_A), ("codex", "backend", TOKEN_B)]));
        std::fs::write(&path, &old).unwrap();
        let roles = default_roles("opencode").unwrap();
        assert_eq!(roles, [Role::Backend]);
        let added = Agents::add(&path, "opencode", roles).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.starts_with(&old), "every old line stays: {text}");
        let loaded = Agents::load(&path).unwrap();
        let token = loaded.token_of("opencode").unwrap();
        assert!(token.starts_with("pitwall_"));
        assert_eq!(added.token_of("opencode"), Some(token));
        assert_eq!(loaded.token_of("claude"), Some(TOKEN_A));
        assert_eq!(loaded.authenticate(token).unwrap().roles, [Role::Backend]);
        // A second time changes nothing.
        Agents::add(&path, "opencode", roles).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }

        // Four spaces: the new entry follows them.
        std::fs::write(&path, "agents:\n    claude:\n        roles: [planner]\n        token: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n").unwrap();
        Agents::add(&path, "opencode", roles).unwrap();
        assert!(Agents::load(&path).unwrap().token_of("opencode").is_some());

        // A layout the entry cannot follow is left alone.
        let flow = format!("agents: {{claude: {{roles: [planner], token: {TOKEN_A}}}}}\n");
        std::fs::write(&path, &flow).unwrap();
        let err = Agents::add(&path, "opencode", roles).unwrap_err().to_string();
        assert!(err.contains("by hand") && !err.contains(TOKEN_A), "{err}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), flow);
        assert!(!dir.path().join("agents.yaml.pitwall-new").exists());
    }
}
