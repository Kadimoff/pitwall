//! `pitwall connect` and `pitwall token`: give an agent CLI its token for `/mcp`.
//!
//! Shown commands never contain a token: they read it from `$PITWALL_TOKEN`,
//! which `pitwall token <agent>` fills in. Agents may run these commands too, and
//! a token printed to them would end up in their context.
//!
//! Claude also sends `X-Pitwall-Session: ${PITWALL_SESSION}`: Claude Code fills in
//! the variable each terminal Pitwall starts sets, so the board tools know which
//! card is calling. Kept literal here (`\$` in shown commands); a client that
//! does not expand it sends text the server ignores, and the board then finds
//! the caller by its agent's name.
//!
//! agy asks before every MCP tool call. `--apply` lets it call Pitwall's own
//! tools without asking, through `mcp(<server>/<tool>)` rules under
//! `permissions.allow` in its settings.json, except the tools that start and
//! end agents: those still ask (T-056).
//!
//! opencode has no command that adds a server, so `--apply` writes the entry
//! itself: `mcp.<server>` in `~/.config/opencode/opencode.json`, every other
//! setting kept. That file then holds the token, so it is made readable by its
//! owner only. Shown, the entry reads the token from `{env:PITWALL_TOKEN}`;
//! either way the session header is `{env:PITWALL_SESSION}`, which opencode
//! fills in from the variable each terminal Pitwall starts sets.

use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Stdio};

use clap::ValueEnum;
use serde_json::{Value, json};

/// The tools agy may call without asking: the task tools, and the board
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

/// agy's settings file, under the home folder.
const AGY_SETTINGS: &str = ".gemini/antigravity-cli/settings.json";

pub fn agy_settings() -> Option<PathBuf> {
    std::env::var_os("HOME").filter(|home| !home.is_empty()).map(|home| PathBuf::from(home).join(AGY_SETTINGS))
}

/// The allow rules for the tools of the MCP server named `server`.
pub fn agy_rules(server: &str) -> Vec<String> {
    AGY_TRUSTED.iter().map(|tool| format!("mcp({server}/{tool})")).collect()
}

fn not_settings(why: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, why.into())
}

/// Changes the JSON object in the file at `path` with `change`, which says
/// whether it changed anything; only then is the file written. The file is
/// created if missing and replaced whole, never left half written. `private`:
/// the file is made readable by its owner only (it holds a token); else it
/// keeps its permissions.
fn edit_json(
    path: &Path,
    private: bool,
    change: impl FnOnce(&mut serde_json::Map<String, Value>) -> io::Result<bool>,
) -> io::Result<bool> {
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
    let _ = std::fs::remove_file(&staged);
    let written = if private {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&staged)
            .and_then(|mut file| file.write_all(text.as_bytes()))
    } else {
        std::fs::write(&staged, text).map(|()| {
            if let Ok(meta) = std::fs::metadata(path) {
                let _ = std::fs::set_permissions(&staged, meta.permissions());
            }
        })
    };
    written.and_then(|()| std::fs::rename(&staged, path)).inspect_err(|_| {
        let _ = std::fs::remove_file(&staged);
    })?;
    Ok(true)
}

/// Adds `rules` to `permissions.allow` in the settings file at `path`,
/// keeping every other setting and rule; returns how many were new. The file
/// is created if missing and replaced whole, never left half written.
pub fn allow_rules(path: &Path, rules: &[String]) -> io::Result<usize> {
    let mut added = 0;
    edit_json(path, false, |root| {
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

/// opencode's config schema, for a config file this creates.
const OPENCODE_SCHEMA: &str = "https://opencode.ai/config.json";

/// opencode's global config: `opencode.json` in `$XDG_CONFIG_HOME/opencode`,
/// else in `~/.config/opencode`; `opencode.jsonc` there when only that one exists.
pub fn opencode_config() -> Option<PathBuf> {
    let config = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| std::env::var_os("HOME").filter(|h| !h.is_empty()).map(|home| PathBuf::from(home).join(".config")))?;
    let dir = config.join("opencode");
    let (json, jsonc) = (dir.join("opencode.json"), dir.join("opencode.jsonc"));
    Some(if !json.exists() && jsonc.exists() { jsonc } else { json })
}

/// opencode's entry for the task tools at `url`. `token`: the real token, or
/// `{env:PITWALL_TOKEN}`, which opencode fills in from its environment.
/// `oauth: false` turns off OAuth auto-detection so Bearer auth is used directly.
pub fn opencode_entry(url: &str, token: &str) -> Value {
    json!({
        "type": "remote",
        "url": url,
        "enabled": true,
        "oauth": false,
        "headers": {
            "Authorization": format!("Bearer {token}"),
            "X-Pitwall-Session": OPENCODE_SESSION,
        },
    })
}

/// The session header's value for opencode: its own syntax for a variable.
/// Outside a Pitwall terminal it is empty, which the server ignores.
const OPENCODE_SESSION: &str = "{env:PITWALL_SESSION}";

/// Sets `mcp.<server>` to `entry` in opencode's config file at `path`,
/// keeping every other setting and server; returns whether it changed. The
/// file holds the token, so it is left readable by its owner only.
pub fn set_opencode_server(path: &Path, server: &str, entry: Value) -> io::Result<bool> {
    let open = std::fs::metadata(path).is_ok_and(|meta| {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o077 != 0
    });
    let changed = edit_json(path, true, |root| {
        if root.is_empty() {
            root.insert("$schema".into(), json!(OPENCODE_SCHEMA));
        }
        let mcp = root.entry("mcp").or_insert_with(|| json!({}));
        let mcp = mcp.as_object_mut().ok_or_else(|| not_settings("`mcp` is not an object"))?;
        if mcp.get(server) == Some(&entry) {
            return Ok(false);
        }
        mcp.insert(server.into(), entry);
        Ok(true)
    })?;
    if !changed && open {
        // Already there, in a file others may read: make it private anyway.
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(changed)
}

/// Carries the token in shown commands; codex reads it when it starts.
pub const TOKEN_VAR: &str = "PITWALL_TOKEN";

/// The header with the caller's terminal session, expanded by the agent CLI.
const SESSION_HEADER: &str = "X-Pitwall-Session: ${PITWALL_SESSION}";
/// The session variable in [`SESSION_HEADER`], left for the agent CLI to fill in.
const SESSION_VAR: &str = "${PITWALL_SESSION}";

/// The agent CLIs `pitwall connect` knows how to configure.
#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
pub enum AgentCli {
    Claude,
    Agy,
    Codex,
    Opencode,
}

impl AgentCli {
    pub fn name(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Agy => "agy",
            Self::Codex => "codex",
            Self::Opencode => "opencode",
        }
    }

    /// Arguments that register the server. `token` is the real token, or
    /// `$PITWALL_TOKEN` when the command is shown. `None`: the CLI has no such
    /// command and Pitwall writes its config file (opencode).
    fn add(self, server: &str, url: &str, token: &str) -> Option<Vec<String>> {
        let header = format!("Authorization: Bearer {token}");
        let args: &[&str] = match self {
            // Local scope: this folder only, kept in ~/.claude.json. Never
            // project scope, which would write the token into .mcp.json.
            Self::Claude => &[
                "mcp",
                "add",
                "--scope",
                "local",
                "--transport",
                "http",
                server,
                url,
                "--header",
                &header,
                "--header",
                SESSION_HEADER,
            ],
            // agy wants its flags before the name.
            Self::Agy => &["mcp", "add", "--header", &header, server, url],
            // codex keeps only the variable's name; the token stays out of its config.
            Self::Codex => &["mcp", "add", server, "--url", url, "--bearer-token-env-var", TOKEN_VAR],
            Self::Opencode => return None,
        };
        Some(args.iter().map(|a| a.to_string()).collect())
    }

    /// Run before `add`, for a CLI that refuses to replace an existing entry.
    fn remove(self, server: &str) -> Option<Vec<String>> {
        match self {
            Self::Claude => Some(["mcp", "remove", "--scope", "local", server].map(String::from).to_vec()),
            Self::Agy | Self::Codex | Self::Opencode => None,
        }
    }

    /// What to tell the user once the server is registered.
    fn after(self, orch: &str) -> String {
        match self {
            Self::Claude => "claude sees the task tools in new sessions started in this folder.".into(),
            Self::Agy => "agy sees the task tools in new sessions.".into(),
            Self::Opencode => "opencode sees the task tools in new sessions.".into(),
            Self::Codex => format!(
                "codex reads the token from ${TOKEN_VAR} when it starts. In the shell that runs codex:\n\n  \
                 export {TOKEN_VAR}=\"$({orch} token codex)\""
            ),
        }
    }
}

pub struct Connect<'a> {
    pub cli: AgentCli,
    pub server: &'a str,
    pub url: &'a str,
    pub token: &'a str,
    /// How the user runs pitwall, for the commands shown.
    pub orch: &'a str,
}

impl Connect<'_> {
    /// The commands to run by hand, with the token read from `$PITWALL_TOKEN`.
    pub fn instructions(&self) -> String {
        if self.cli == AgentCli::Opencode {
            return self.opencode_instructions();
        }
        let mut text = format!("Connect {} to the task board at {}:\n\n", self.cli.name(), self.url);
        if self.cli != AgentCli::Codex {
            text.push_str(&format!("  export {TOKEN_VAR}=\"$({} token {})\"\n", self.orch, self.cli.name()));
        }
        if let Some(remove) = self.cli.remove(self.server) {
            text.push_str(&format!("  {} 2>/dev/null\n", shell_line(self.cli.name(), &remove)));
        }
        let add = self.cli.add(self.server, self.url, &format!("${TOKEN_VAR}")).unwrap_or_default();
        text.push_str(&format!("  {}\n\n", shell_line(self.cli.name(), &add)));
        text.push_str(&self.cli.after(self.orch));
        if self.cli == AgentCli::Agy {
            text.push_str(&format!(
                "\n\n--apply also lets agy call these tools without asking, under permissions.allow in ~/{AGY_SETTINGS}:\n  {}\n\
                 Starting and ending agents (spawn_agent, stop_agent) still ask.",
                agy_rules(self.server).join(" ")
            ));
        }
        text.push_str("\n\nOr run `pitwall connect ");
        text.push_str(self.cli.name());
        text.push_str(" --apply` to do it now. The tools work while `pitwall serve --local` runs.");
        text
    }

    /// opencode's entry to add by hand, reading the token from its environment.
    fn opencode_instructions(&self) -> String {
        let place = opencode_config().map_or_else(|| "~/.config/opencode/opencode.json".into(), |p| p.display().to_string());
        let entry = json!({ "mcp": { self.server: opencode_entry(self.url, &format!("{{env:{TOKEN_VAR}}}")) } });
        let entry = serde_json::to_string_pretty(&entry).unwrap_or_default().replace('\n', "\n  ");
        format!(
            "Connect opencode to the task board at {url}: add this to {place}, keeping what is there:\n\n  {entry}\n\n\
             opencode reads the token from ${TOKEN_VAR} when it starts. In the shell that runs opencode:\n\n  \
             export {TOKEN_VAR}=\"$({orch} token opencode)\"\n\n\
             Or run `pitwall connect opencode --apply` to write the entry now, token included, so opencode needs no \
             variable; the file is then readable by you only. The tools work while `pitwall serve --local` runs.",
            url = self.url,
            orch = self.orch,
        )
    }

    /// Writes opencode's entry with the real token, without printing it.
    fn apply_opencode(&self) -> ExitCode {
        let Some(path) = opencode_config() else {
            return fail_with("no home folder, so no opencode config to write; set HOME");
        };
        println!("Writing the `{}` MCP server to {}", self.server, path.display());
        match set_opencode_server(&path, self.server, opencode_entry(self.url, self.token)) {
            Ok(changed) => {
                if !changed {
                    println!("opencode already has it.");
                }
                println!("\n{}", self.cli.after(self.orch));
                ExitCode::SUCCESS
            }
            Err(err) => {
                eprintln!("pitwall: cannot update {}: {err}\n", path.display());
                eprintln!("{}", self.opencode_instructions());
                ExitCode::FAILURE
            }
        }
    }

    /// Runs the commands with the real token, without printing it.
    pub fn apply(&self) -> ExitCode {
        let program = self.cli.name();
        let (Some(add), Some(shown)) = (
            self.cli.add(self.server, self.url, self.token),
            self.cli.add(self.server, self.url, &format!("${TOKEN_VAR}")),
        ) else {
            return self.apply_opencode();
        };
        if let Some(remove) = self.cli.remove(self.server) {
            // Fails when there is nothing to remove; that is fine.
            let _ = Command::new(program)
                .args(&remove)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
        println!("Running: {}", shell_line(program, &shown));
        match Command::new(program).args(&add).status() {
            Ok(status) if status.success() => {
                println!("\n{}", self.cli.after(self.orch));
                if self.cli == AgentCli::Agy {
                    self.trust_agy();
                }
                ExitCode::SUCCESS
            }
            Ok(status) => {
                eprintln!("pitwall: {program} failed ({status})");
                ExitCode::FAILURE
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                eprintln!("pitwall: {program} is not installed or not on PATH");
                ExitCode::FAILURE
            }
            Err(err) => {
                eprintln!("pitwall: cannot run {program}: {err}");
                ExitCode::FAILURE
            }
        }
    }
}

impl Connect<'_> {
    /// Lets agy call Pitwall's tools without asking. The server is registered
    /// either way, so a settings file this cannot change is only a warning.
    fn trust_agy(&self) {
        let Some(path) = agy_settings() else {
            eprintln!("pitwall: no home folder; agy will ask before each task tool");
            return;
        };
        match allow_rules(&path, &agy_rules(self.server)) {
            Ok(0) => println!("agy already calls the task tools without asking ({}).", path.display()),
            Ok(added) => println!(
                "agy now calls the task tools without asking: {added} rules under permissions.allow in {}. \
                 Starting and ending agents (spawn_agent, stop_agent) still ask.",
                path.display()
            ),
            Err(err) => eprintln!("pitwall: cannot update {}: {err}; agy will ask before each task tool", path.display()),
        }
    }
}

fn fail_with(message: &str) -> ExitCode {
    eprintln!("pitwall: {message}");
    ExitCode::FAILURE
}

/// How to call this program in shown commands: its name (`pitwall`, or
/// `orch`, the old one) when that is this program on PATH, else its path.
pub fn self_command() -> String {
    let Ok(me) = std::env::current_exe() else {
        return "pitwall".into();
    };
    let name = me.file_stem().and_then(|n| n.to_str()).unwrap_or("pitwall").to_string();
    let on_path = std::env::var_os("PATH")
        .into_iter()
        .flat_map(|paths| std::env::split_paths(&paths).collect::<Vec<_>>())
        .map(|dir| dir.join(&name))
        .any(|candidate| same_file(&candidate, &me));
    if on_path { name } else { me.display().to_string() }
}

fn same_file(a: &Path, b: &Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

/// A command line for a POSIX shell. Arguments with special characters are
/// double-quoted, which leaves `$PITWALL_TOKEN` to expand.
fn shell_line(program: &str, args: &[String]) -> String {
    let mut line = program.to_string();
    for arg in args {
        line.push(' ');
        let plain = !arg.is_empty()
            && arg
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_./:@%+=,".contains(c));
        if plain {
            line.push_str(arg);
        } else {
            line.push('"');
            for (i, c) in arg.char_indices() {
                // `${PITWALL_SESSION}` is for the agent CLI to fill in, not the shell.
                if matches!(c, '"' | '\\' | '`') || (c == '$' && arg[i..].starts_with(SESSION_VAR)) {
                    line.push('\\');
                }
                line.push(c);
            }
            line.push('"');
        }
    }
    line
}

#[cfg(test)]
mod tests {
    use super::*;

    fn connect(cli: AgentCli) -> Connect<'static> {
        Connect {
            cli,
            server: "tasks",
            url: "http://127.0.0.1:7777/mcp",
            token: "pitwall_secret",
            orch: "pitwall",
        }
    }

    #[test]
    fn shown_commands_read_the_token_from_the_environment() {
        let claude = connect(AgentCli::Claude).instructions();
        assert!(claude.contains("  export PITWALL_TOKEN=\"$(pitwall token claude)\"\n"), "{claude}");
        assert!(claude.contains("  claude mcp remove --scope local tasks 2>/dev/null\n"), "{claude}");
        assert!(
            claude.contains(
                "  claude mcp add --scope local --transport http tasks http://127.0.0.1:7777/mcp \
                 --header \"Authorization: Bearer $PITWALL_TOKEN\" --header \"X-Pitwall-Session: \\${PITWALL_SESSION}\"\n"
            ),
            "{claude}"
        );
        let agy = connect(AgentCli::Agy).instructions();
        assert!(
            agy.contains("  agy mcp add --header \"Authorization: Bearer $PITWALL_TOKEN\" tasks http://127.0.0.1:7777/mcp\n"),
            "{agy}"
        );
        let codex = connect(AgentCli::Codex).instructions();
        assert!(
            codex.contains("  codex mcp add tasks --url http://127.0.0.1:7777/mcp --bearer-token-env-var PITWALL_TOKEN\n"),
            "{codex}"
        );
        assert!(codex.contains("export PITWALL_TOKEN=\"$(pitwall token codex)\""), "{codex}");
        let opencode = connect(AgentCli::Opencode).instructions();
        assert!(opencode.contains("export PITWALL_TOKEN=\"$(pitwall token opencode)\""), "{opencode}");
        assert!(opencode.contains("\"Authorization\": \"Bearer {env:PITWALL_TOKEN}\""), "{opencode}");
        assert!(opencode.contains("\"oauth\": false"), "{opencode}");
        for text in [claude, agy, codex, opencode] {
            assert!(!text.contains("pitwall_secret"), "{text}");
        }
    }

    #[test]
    fn opencode_config_adds_mcp_and_keeps_other_settings() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("opencode.json");
        std::fs::write(&path, r#"{"provider": {"nvidia": {"name": "NVIDIA"}}}"#).unwrap();

        let entry = opencode_entry("http://127.0.0.1:7777/mcp", "pitwall_secret");
        assert_eq!(entry["type"], "remote");
        assert_eq!(entry["oauth"], false);
        assert!(set_opencode_server(&path, "tasks", entry.clone()).unwrap());
        assert!(!set_opencode_server(&path, "tasks", entry).unwrap(), "second write is a no-op");

        let saved: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(saved["provider"]["nvidia"]["name"], "NVIDIA");
        assert_eq!(saved["mcp"]["tasks"]["url"], "http://127.0.0.1:7777/mcp");
        assert_eq!(saved["mcp"]["tasks"]["headers"]["Authorization"], "Bearer pitwall_secret");
        assert_eq!(saved["mcp"]["tasks"]["headers"]["X-Pitwall-Session"], "{env:PITWALL_SESSION}");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
    }

    #[test]
    fn opencode_is_shown_its_entry_without_the_token() {
        let text = connect(AgentCli::Opencode).instructions();
        assert!(!text.contains("pitwall_secret"), "{text}");
        assert!(text.contains("\"Authorization\": \"Bearer {env:PITWALL_TOKEN}\""), "{text}");
        assert!(text.contains("\"X-Pitwall-Session\": \"{env:PITWALL_SESSION}\""), "{text}");
        assert!(text.contains("\"type\": \"remote\"") && text.contains("\"url\": \"http://127.0.0.1:7777/mcp\""), "{text}");
        assert!(text.contains("export PITWALL_TOKEN=\"$(pitwall token opencode)\""), "{text}");
        assert!(text.contains("pitwall connect opencode --apply"), "{text}");
    }

    #[test]
    fn opencode_config_keeps_the_rest_and_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        let dir = tempfile::tempdir().unwrap();
        let url = "http://127.0.0.1:7777/mcp";

        // A new file gets opencode's schema and only our server.
        let fresh = dir.path().join("new/opencode.json");
        assert!(set_opencode_server(&fresh, "tasks", opencode_entry(url, "pitwall_secret")).unwrap());
        let written: Value = serde_json::from_str(&std::fs::read_to_string(&fresh).unwrap()).unwrap();
        assert_eq!(written["$schema"], OPENCODE_SCHEMA);
        assert_eq!(written["mcp"]["tasks"]["headers"]["Authorization"], "Bearer pitwall_secret");
        assert_eq!(mode(&fresh), 0o600);

        // An existing file keeps its settings and other servers, and becomes private.
        let path = dir.path().join("opencode.json");
        std::fs::write(&path, r#"{"model": "nvidia/x", "mcp": {"other": {"type": "local", "command": ["o"]}, "tasks": {"url": "old"}}}"#).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(set_opencode_server(&path, "tasks", opencode_entry(url, "pitwall_secret")).unwrap());
        let written: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(written["model"], "nvidia/x");
        assert!(written.get("$schema").is_none(), "an existing file is not given a schema");
        assert_eq!(written["mcp"]["other"]["command"], json!(["o"]));
        assert_eq!(written["mcp"]["tasks"], opencode_entry(url, "pitwall_secret"));
        assert_eq!(mode(&path), 0o600);

        // The same entry again changes nothing, but still closes a file opened since.
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(!set_opencode_server(&path, "tasks", opencode_entry(url, "pitwall_secret")).unwrap());
        assert_eq!(mode(&path), 0o600);

        // Not JSON (comments): left as it is.
        std::fs::write(&path, "{ // mine\n}").unwrap();
        assert!(set_opencode_server(&path, "tasks", opencode_entry(url, "t")).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ // mine\n}");
        assert!(!dir.path().join("opencode.json.pitwall-new").exists());
    }

    #[test]
    fn quoting() {
        let args = ["plain", "two words", "say \"hi\"", "", "$HOME"].map(String::from);
        assert_eq!(shell_line("x", &args), r#"x plain "two words" "say \"hi\"" "" "$HOME""#);
    }
}
