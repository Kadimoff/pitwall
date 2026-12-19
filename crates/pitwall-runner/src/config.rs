//! Where the runner connects, as whom, and as which computer.
//!
//! Each setting comes from the first place that has it: the command line,
//! then the environment (`PITWALL_RUNNER_SERVER`, `PITWALL_RUNNER_TOKEN`),
//! then `runner.toml`:
//!
//! ```toml
//! server = "https://pitwall.example.com"
//! token = "pitwall_m_…"
//! host = "laptop"      # optional: the computer's name on the board
//! shell = "pwsh"       # optional: the shell for «Shell» terminals
//! ```
//!
//! The file lives at `~/.config/pitwall/runner.toml` (`$XDG_CONFIG_HOME`
//! when set; `%APPDATA%\pitwall\runner.toml` on Windows). It holds the
//! member's token, so on Unix a file others can read is refused. The token
//! never reaches a log, an error message or a terminal the runner starts.

use std::ffi::OsString;
use std::fmt;
use std::path::{Path, PathBuf};

pub const TOKEN_VAR: &str = "PITWALL_RUNNER_TOKEN";
pub const SERVER_VAR: &str = "PITWALL_RUNNER_SERVER";

/// The member's token. Shown as `…` everywhere but on the wire.
#[derive(Clone, PartialEq, Eq)]
pub struct Token(String);

impl Token {
    pub fn new(token: impl Into<String>) -> Self {
        Self(token.into())
    }

    /// The token itself, for the `Authorization` header only.
    pub fn expose(&self) -> &str {
        &self.0
    }

    /// Whether it looks like a member token: `pitwall_m_` and hex. Something
    /// pasted by mistake is not sent to the server.
    pub fn looks_right(&self) -> bool {
        self.0.strip_prefix(MEMBER_PREFIX).is_some_and(|rest| !rest.is_empty() && rest.len() <= 128 && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'))
    }
}

/// How a member token starts.
pub const MEMBER_PREFIX: &str = "pitwall_m_";

impl fmt::Debug for Token {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Token(…)")
    }
}

/// The server's address, from what a person types: `https://host[/prefix]`
/// (or `http://` for a server on this computer; `wss://`/`ws://` also work).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Server {
    /// `https://host[/prefix]`, no trailing slash.
    base: String,
    tls: bool,
}

impl Server {
    pub fn parse(text: &str) -> Result<Self, String> {
        let text = text.trim().trim_end_matches('/');
        let (tls, rest) = if let Some(rest) = text.strip_prefix("https://").or_else(|| text.strip_prefix("wss://")) {
            (true, rest)
        } else if let Some(rest) = text.strip_prefix("http://").or_else(|| text.strip_prefix("ws://")) {
            (false, rest)
        } else {
            return Err(format!("{text:?} is not a server address: give https://<host>"));
        };
        let host = rest.split('/').next().unwrap_or_default();
        if host.is_empty() || rest.contains(['?', '#', ' ']) || rest.contains('@') {
            return Err(format!("{text:?} is not a server address: give https://<host>"));
        }
        let scheme = if tls { "https" } else { "http" };
        Ok(Self { base: format!("{scheme}://{rest}"), tls })
    }

    /// The runner socket: `wss://host[/prefix]/ws/runner`.
    pub fn socket_url(&self) -> String {
        let rest = self.base.split_once("://").map_or("", |(_, rest)| rest);
        format!("{}://{rest}{}", if self.tls { "wss" } else { "ws" }, pitwall_proto::PATH)
    }

    /// The agents' MCP endpoint: `https://host[/prefix]/mcp`.
    pub fn mcp_url(&self) -> String {
        format!("{}/mcp", self.base)
    }

    pub fn tls(&self) -> bool {
        self.tls
    }

    /// Plain `http://` to another computer sends the token in the clear.
    pub fn plain_and_remote(&self) -> bool {
        if self.tls {
            return false;
        }
        let rest = self.base.split_once("://").map_or("", |(_, rest)| rest);
        let authority = rest.split('/').next().unwrap_or_default();
        let host = match authority.strip_prefix('[') {
            Some(v6) => v6.split(']').next().unwrap_or_default(),
            None => authority.rsplit_once(':').map_or(authority, |(host, _)| host),
        };
        !matches!(host, "localhost" | "127.0.0.1" | "::1")
    }
}

impl fmt::Display for Server {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.base)
    }
}

/// What `runner.toml` says; every key is optional.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct File {
    pub server: Option<String>,
    pub token: Option<Token>,
    pub host: Option<String>,
    pub shell: Option<String>,
}

/// `runner.toml`: one `key = "value"` per line, `#` comments. Only the four
/// keys above; anything else is an error that names the line, never its text
/// (it may hold the token).
pub fn parse_file(text: &str) -> Result<File, String> {
    let mut file = File::default();
    for (n, line) in text.lines().enumerate() {
        let n = n + 1;
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let bad = || format!("line {n}: expected key = \"value\"");
        let (key, value) = line.split_once('=').ok_or_else(bad)?;
        let value = toml_string(value.trim()).ok_or_else(bad)?;
        let slot = match key.trim() {
            "server" => &mut file.server,
            "host" => &mut file.host,
            "shell" => &mut file.shell,
            "token" => {
                file.token = Some(Token(value));
                continue;
            }
            _ => return Err(format!("line {n}: unknown key (known: server, token, host, shell)")),
        };
        *slot = Some(value);
    }
    Ok(file)
}

/// A TOML basic (`"…"`, with `\\ \" \n \t` escapes) or literal (`'…'`)
/// string, optionally followed by a comment.
fn toml_string(text: &str) -> Option<String> {
    let mut chars = text.chars();
    let quote = chars.next().filter(|q| *q == '"' || *q == '\'')?;
    let mut value = String::new();
    loop {
        match chars.next()? {
            c if c == quote => break,
            '\\' if quote == '"' => value.push(match chars.next()? {
                '\\' => '\\',
                '"' => '"',
                'n' => '\n',
                't' => '\t',
                _ => return None,
            }),
            c => value.push(c),
        }
    }
    let rest = chars.as_str().trim();
    (rest.is_empty() || rest.starts_with('#')).then_some(value)
}

/// `runner.toml`'s default place.
pub fn default_path() -> Option<PathBuf> {
    if cfg!(windows) {
        let appdata = std::env::var_os("APPDATA").map(PathBuf::from).filter(|p| p.is_absolute())?;
        return Some(appdata.join("pitwall").join("runner.toml"));
    }
    let config = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| home().map(|home| home.join(".config")))?;
    Some(config.join("pitwall").join("runner.toml"))
}

/// Reads `runner.toml` at `path`; `None` if there is none.
pub fn read_file(path: &Path) -> Result<Option<File>, String> {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(format!("cannot read {}: {err}", path.display())),
    };
    let file = parse_file(&text).map_err(|err| format!("{}: {err}", path.display()))?;
    #[cfg(unix)]
    if file.token.is_some() {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(path).map(|m| m.permissions().mode()).unwrap_or(0);
        if mode & 0o077 != 0 {
            return Err(format!(
                "{} holds your token but others can read it; run: chmod 600 {}",
                path.display(),
                path.display()
            ));
        }
    }
    Ok(Some(file))
}

/// Everything the runner needs to connect.
#[derive(Debug, Clone)]
pub struct Settings {
    pub server: Server,
    pub token: Token,
    /// The computer's name on the board.
    pub host: String,
    /// The program for «Shell» terminals; `None`: the login shell (`%COMSPEC%` on Windows).
    pub shell: Option<String>,
}

/// What the command line gave.
#[derive(Debug, Default, Clone)]
pub struct Given {
    pub server: Option<String>,
    pub token: Option<String>,
    pub host: Option<String>,
    pub shell: Option<String>,
}

/// Settings from the command line, then `env`, then the file.
pub fn resolve(given: Given, env: impl Fn(&str) -> Option<String>, file: Option<File>) -> Result<Settings, String> {
    let file = file.unwrap_or_default();
    let nonempty = |v: Option<String>| v.filter(|v| !v.trim().is_empty());
    let server = nonempty(given.server)
        .or_else(|| nonempty(env(SERVER_VAR)))
        .or(file.server)
        .ok_or("no server: give --server https://<host>, set PITWALL_RUNNER_SERVER, or put server = \"…\" in runner.toml")?;
    let token = nonempty(given.token)
        .map(Token)
        .or_else(|| nonempty(env(TOKEN_VAR)).map(Token))
        .or(file.token)
        .ok_or("no token: set PITWALL_RUNNER_TOKEN, put token = \"…\" in runner.toml (chmod 600), or give --token")?;
    if token.0.trim().is_empty() || token.0.chars().any(|c| c.is_control() || c == ' ') {
        return Err("the token has spaces or control characters; copy it again".into());
    }
    let host = match nonempty(given.host).or(file.host) {
        Some(host) if valid_host(&host) => host,
        Some(_) => return Err("--host: use lowercase letters, digits and '-', at most 32 (e.g. laptop)".into()),
        None => this_host(),
    };
    Ok(Settings {
        server: Server::parse(&server)?,
        token,
        host,
        shell: nonempty(given.shell).or(file.shell),
    })
}

pub fn valid_host(host: &str) -> bool {
    (1..=32).contains(&host.len())
        && host.bytes().next().is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        && host.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// A computer name as a [`valid_host`]: its first label, lowercased, other
/// characters made `-`.
pub fn host_name(raw: &str) -> Option<String> {
    let label = raw.trim().split('.').next().unwrap_or_default().to_lowercase();
    let mut name: String = label
        .chars()
        .map(|c| if c.is_ascii_lowercase() || c.is_ascii_digit() { c } else { '-' })
        .collect();
    name = name.trim_matches('-').to_string();
    name.truncate(32);
    let name = name.trim_end_matches('-').to_string();
    valid_host(&name).then_some(name)
}

/// This computer's name, as a [`valid_host`].
pub fn this_host() -> String {
    let mut candidates: Vec<String> = Vec::new();
    if cfg!(windows) {
        candidates.extend(std::env::var("COMPUTERNAME").ok());
    } else {
        candidates.extend(std::env::var("HOSTNAME").ok());
        for file in ["/proc/sys/kernel/hostname", "/etc/hostname"] {
            candidates.extend(std::fs::read_to_string(file).ok());
        }
        let uname = std::process::Command::new("uname").arg("-n").output();
        candidates.extend(uname.ok().and_then(|out| String::from_utf8(out.stdout).ok()));
    }
    candidates.iter().find_map(|raw| host_name(raw)).unwrap_or_else(|| "computer".into())
}

/// The member's home folder.
pub fn home() -> Option<PathBuf> {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(var).map(PathBuf::from).filter(|p| p.is_absolute())
}

/// Variables of the runner's own environment its terminals must not get:
/// its token, a board session it was itself started from, and Claude Code's
/// markers (a `claude` would take itself for a nested session).
pub fn inherited_noise() -> Vec<OsString> {
    std::env::vars_os()
        .map(|(name, _)| name)
        .filter(|name| {
            name.to_str().is_some_and(|n| {
                n.starts_with("PITWALL_")
                    || n.starts_with("ORCH_")
                    || n == "CLAUDECODE"
                    || n == "CLAUDE_PID"
                    || n == "CLAUDE_EFFORT"
                    || n.starts_with("CLAUDE_CODE_")
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(pairs: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Option<String> {
        move |name| pairs.iter().find(|(k, _)| *k == name).map(|(_, v)| (*v).to_string())
    }

    #[test]
    fn the_file_is_small_toml() {
        let file = parse_file(
            "# mine\nserver = \"https://p.example.com\"  # comment\ntoken = 'pitwall_m_ab\"c'\n\nhost=\"lap\\\"top\"\n",
        )
        .unwrap();
        assert_eq!(file.server.as_deref(), Some("https://p.example.com"));
        assert_eq!(file.token.as_ref().map(Token::expose), Some("pitwall_m_ab\"c"));
        assert_eq!(file.host.as_deref(), Some("lap\"top"));
        assert_eq!(file.shell, None);

        let secret = "token = \"pitwall_m_secret\" trailing";
        let err = parse_file(secret).unwrap_err();
        assert!(err.contains("line 1") && !err.contains("secret"), "{err}");
        let err = parse_file("tokn = \"pitwall_m_secret\"").unwrap_err();
        assert!(err.contains("unknown key") && !err.contains("secret"), "{err}");
    }

    #[test]
    fn the_command_line_wins_then_the_environment_then_the_file() {
        let file = File {
            server: Some("https://file.example".into()),
            token: Some(Token::new("pitwall_m_file")),
            host: Some("from-file".into()),
            shell: Some("pwsh".into()),
        };
        let given = Given { server: None, token: None, host: None, shell: None };
        let set = resolve(given.clone(), env(&[(TOKEN_VAR, "pitwall_m_env")]), Some(file.clone())).unwrap();
        assert_eq!(set.server.to_string(), "https://file.example");
        assert_eq!(set.token.expose(), "pitwall_m_env");
        assert_eq!(set.host, "from-file");
        assert_eq!(set.shell.as_deref(), Some("pwsh"));

        let given = Given { token: Some("pitwall_m_flag".into()), host: Some("lap".into()), ..given };
        let set = resolve(given, env(&[(TOKEN_VAR, "pitwall_m_env")]), Some(file)).unwrap();
        assert_eq!(set.token.expose(), "pitwall_m_flag");
        assert_eq!(set.host, "lap");

        let err = resolve(Given::default(), env(&[]), None).unwrap_err();
        assert!(err.contains("no server"), "{err}");
        let err = resolve(Given { server: Some("https://x".into()), ..Given::default() }, env(&[]), None).unwrap_err();
        assert!(err.contains("no token"), "{err}");
        let bad_host = Given { server: Some("https://x".into()), token: Some("t".into()), host: Some("Bad Host".into()), ..Given::default() };
        assert!(resolve(bad_host, env(&[]), None).is_err());
    }

    #[test]
    fn the_token_never_shows() {
        let set = resolve(
            Given { server: Some("https://x".into()), token: Some("pitwall_m_secret".into()), ..Given::default() },
            env(&[]),
            None,
        )
        .unwrap();
        let shown = format!("{set:?}");
        assert!(!shown.contains("secret"), "{shown}");
    }

    #[test]
    fn server_addresses() {
        let server = Server::parse("https://pitwall.example.com/").unwrap();
        assert_eq!(server.socket_url(), "wss://pitwall.example.com/ws/runner");
        assert_eq!(server.mcp_url(), "https://pitwall.example.com/mcp");
        assert!(!server.plain_and_remote());
        let local = Server::parse("http://127.0.0.1:7777").unwrap();
        assert_eq!(local.socket_url(), "ws://127.0.0.1:7777/ws/runner");
        assert!(!local.plain_and_remote());
        assert!(Server::parse("http://pitwall.example.com").unwrap().plain_and_remote());
        assert_eq!(Server::parse("wss://h/p").unwrap().mcp_url(), "https://h/p/mcp");
        for bad in ["pitwall.example.com", "https://", "https://u:p@h", "https://h?x=1", "ftp://h"] {
            assert!(Server::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn host_names() {
        assert_eq!(host_name("K4-Laptop.local\n").as_deref(), Some("k4-laptop"));
        assert_eq!(host_name("DESKTOP_7Q2").as_deref(), Some("desktop-7q2"));
        assert_eq!(host_name("---"), None);
        assert_eq!(host_name(&"a".repeat(40)).map(|h| h.len()), Some(32));
        assert!(valid_host(&this_host()));
    }

    #[cfg(unix)]
    #[test]
    fn a_token_file_others_can_read_is_refused() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("runner.toml");
        std::fs::write(&path, "token = \"pitwall_m_secret\"\n").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        let err = read_file(&path).unwrap_err();
        assert!(err.contains("chmod 600") && !err.contains("pitwall_m_secret"), "{err}");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(read_file(&path).unwrap().unwrap().token.unwrap().expose(), "pitwall_m_secret");
        assert_eq!(read_file(&dir.path().join("none.toml")).unwrap(), None);
    }
}
