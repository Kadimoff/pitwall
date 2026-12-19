//! Server mode (D-014…D-016, `docs/server-rejimi.md` §2–§4, §8): the people
//! on the board. Root comes from the environment (`PITWALL_ROOT`,
//! `PITWALL_ROOT_TOKEN`); everyone else is in `<data>/team.json`, which keeps
//! only the SHA-256 of each token. A token is shown once, when it is made.
//!
//! `team.json` (written whole, then renamed; mode 600):
//!
//! ```json
//! { "members": [ { "name": "besir", "display": "Bəşir", "role": "member", "admin_until": null,
//!                  "token_sha256": "…", "projects": ["/home/besir/code/app"], "open": "/home/besir/code/app" } ],
//!   "root": { "projects": [], "open": null } }
//! ```
//!
//! `root` keeps root's own projects, as root has no entry in `members`.
//!
//! HTTP: `GET/POST /api/members`, `POST /api/members/{name}/token`,
//! `POST /api/members/{name}/admin {minutes}`, `DELETE /api/members/{name}`.

use std::collections::BTreeMap;
use std::fmt;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::Json;
use axum::extract::{Path as UrlPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};

use crate::{AppState, reject};

/// Member tokens start with this; session tokens (T-151) with `pitwall_s_`.
pub const TOKEN_PREFIX: &str = "pitwall_m_";
/// The shortest `PITWALL_ROOT_TOKEN` the server starts with.
pub const MIN_ROOT_TOKEN: usize = 32;
/// Root's name when `PITWALL_ROOT` is not set.
pub const DEFAULT_ROOT: &str = "k4";
/// The file in the data folder.
pub const FILE: &str = "team.json";
/// Projects kept per person, the most recently opened first.
const MAX_PROJECTS: usize = 20;

/// What a person may do (§2). `Admin` is a member whose `admin_until` has not passed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Root,
    Admin,
    Member,
}

/// A person logged in to the board, as `auth::require_member` finds them for
/// each request. In local mode it is always [`Member::local`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Member {
    pub name: String,
    pub display: String,
    pub role: Role,
    /// When a lent admin role ends (ms since the epoch); `None` for root and plain members.
    pub admin_until: Option<u64>,
}

impl Member {
    /// The one person of local mode: no login, root.
    pub fn local() -> Self {
        Self { name: "local".into(), display: String::new(), role: Role::Root, admin_until: None }
    }

    pub fn is_root(&self) -> bool {
        self.role == Role::Root
    }

    /// Root and admins see every workspace and terminal (§2, §5, §6).
    pub fn sees_all(&self) -> bool {
        matches!(self.role, Role::Root | Role::Admin)
    }

    /// The name a new workspace of theirs gets.
    pub fn tab_name(&self) -> &str {
        if self.display.trim().is_empty() { &self.name } else { &self.display }
    }
}

/// How the server runs in server mode. Its `Debug` never shows the token.
#[derive(Clone)]
pub struct TeamConfig {
    /// The address people open, e.g. `https://pitwall.example.com`: the only allowed `Origin`.
    pub public_url: String,
    /// Where `team.json`, `board.canvas` and the vault live.
    pub data: PathBuf,
    /// Root's name (`PITWALL_ROOT`).
    pub root: String,
    /// Root's token (`PITWALL_ROOT_TOKEN`); never written anywhere.
    pub root_token: String,
}

impl fmt::Debug for TeamConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TeamConfig")
            .field("public_url", &self.public_url)
            .field("data", &self.data)
            .field("root", &self.root)
            .finish_non_exhaustive()
    }
}

/// Why a change to the team was refused.
#[derive(Debug)]
pub enum TeamError {
    /// A bad name, display name or number; the text says which.
    Invalid(String),
    /// A member with that name is there already (or it is root's name).
    Exists,
    NotFound,
    /// Root's own role and entry do not change.
    Root,
    Io(io::Error),
}

impl fmt::Display for TeamError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Invalid(why) => f.write_str(why),
            Self::Exists => f.write_str("there is a member with that name already"),
            Self::NotFound => f.write_str("no such member"),
            Self::Root => f.write_str("root's own role and entry do not change"),
            Self::Io(err) => write!(f, "cannot write {FILE}: {err}"),
        }
    }
}

impl From<io::Error> for TeamError {
    fn from(err: io::Error) -> Self {
        Self::Io(err)
    }
}

/// A member's name: a slug, `[a-z][a-z0-9-]{0,31}` (§2).
pub fn is_valid_name(name: &str) -> bool {
    let mut chars = name.chars();
    name.len() <= 32
        && chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// The origin of `--public-url` (`scheme://host[:port]`, lowercase), the only
/// `Origin` server mode allows. A URL with a path is refused: the board is
/// served from the root of its address.
pub fn public_origin(url: &str) -> Result<String, String> {
    let url = url.trim().trim_end_matches('/');
    let (scheme, rest) = url
        .split_once("://")
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https"))
        .ok_or_else(|| format!("--public-url must start with https:// (or http://), not '{url}'"))?;
    if rest.is_empty() || rest.contains(['/', '?', '#', '@']) || rest.chars().any(char::is_whitespace) {
        return Err(format!("--public-url is the board's address without a path, like https://pitwall.example.com, not '{url}'"));
    }
    Ok(format!("{}://{}", scheme.to_ascii_lowercase(), rest.to_ascii_lowercase()))
}

/// Characters a cookie value may hold (RFC 6265 `cookie-octet`): the token
/// travels in the `pitwall` cookie.
pub fn is_cookie_safe(token: &str) -> bool {
    token.bytes().all(|b| matches!(b, 0x21 | 0x23..=0x2B | 0x2D..=0x3A | 0x3C..=0x5B | 0x5D..=0x7E))
}

/// Why `PITWALL_ROOT_TOKEN` cannot be used, if it cannot.
pub fn root_token_problem(token: &str) -> Option<String> {
    if token.chars().count() < MIN_ROOT_TOKEN {
        return Some(format!("PITWALL_ROOT_TOKEN must be at least {MIN_ROOT_TOKEN} characters"));
    }
    if !is_cookie_safe(token) {
        return Some("PITWALL_ROOT_TOKEN may hold letters, digits and punctuation, but no spaces, quotes, commas, semicolons or backslashes".into());
    }
    None
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn sha256(token: &str) -> [u8; 32] {
    Sha256::digest(token.as_bytes()).into()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Option<[u8; 32]> {
    let text = text.trim();
    if text.len() != 64 || !text.is_ascii() {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

/// Compares in time that does not depend on where the bytes differ.
fn same(a: &[u8; 32], b: &[u8; 32]) -> bool {
    let diff = a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y));
    std::hint::black_box(diff) == 0
}

/// `pitwall_m_` and the hex of 32 random bytes.
fn new_token() -> io::Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(io::Error::other)?;
    Ok(format!("{TOKEN_PREFIX}{}", hex(&bytes)))
}

/// A member as `team.json` keeps it.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Stored {
    name: String,
    #[serde(default)]
    display: String,
    /// `member`; `admin` only when written by hand, for an admin with no end.
    #[serde(default = "member_role")]
    role: String,
    #[serde(default)]
    admin_until: Option<u64>,
    token_sha256: String,
    #[serde(default)]
    projects: Vec<String>,
    #[serde(default)]
    open: Option<String>,
}

fn member_role() -> String {
    "member".into()
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
struct RootEntry {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    display: String,
    #[serde(default)]
    projects: Vec<String>,
    #[serde(default)]
    open: Option<String>,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
struct TeamFile {
    #[serde(default)]
    members: Vec<Stored>,
    #[serde(default)]
    root: RootEntry,
    /// Helper computers (D-020): runner id → who else may open terminals on
    /// it, `*` for the whole team.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    helpers: BTreeMap<String, Vec<String>>,
    /// Every terminal on a runner: session id → whose it is and the runner it
    /// runs on. After a restart only that runner takes it back, as that
    /// person's (T-155); on a helper runner that is who opened it (D-020).
    /// Once only helper terminals were kept, as `lent`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty", alias = "lent")]
    sessions: BTreeMap<String, Placed>,
}

/// Whose a terminal is and the runner it runs on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Placed {
    pub owner: String,
    pub runner: String,
    /// Root's GitHub terminal (D-022): kept so a restarted server marks it again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub github: bool,
}

/// Everyone, in `helpers`.
pub const EVERYONE: &str = "*";

impl Stored {
    fn role_at(&self, now: u64) -> Role {
        match self.admin_until {
            Some(until) if until > now => Role::Admin,
            Some(_) => Role::Member,
            None if self.role == "admin" => Role::Admin,
            None => Role::Member,
        }
    }

    fn member_at(&self, now: u64) -> Member {
        let role = self.role_at(now);
        Member {
            name: self.name.clone(),
            display: self.display.clone(),
            role,
            admin_until: self.admin_until.filter(|_| role == Role::Admin),
        }
    }
}

/// The team of a server: root and the members in `team.json`.
pub struct Team {
    path: PathBuf,
    root: String,
    root_hash: [u8; 32],
    public_url: String,
    origin: String,
    file: Mutex<TeamFile>,
}

impl fmt::Debug for Team {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Team").field("path", &self.path).field("root", &self.root).field("origin", &self.origin).finish_non_exhaustive()
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Writes `bytes` to a file beside `path` readable by the owner only, then renames it over `path`.
fn write_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let staged = path.with_file_name(format!(".{FILE}.pitwall-tmp"));
    let _ = std::fs::remove_file(&staged);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let written = options.open(&staged).and_then(|mut file| {
        file.write_all(bytes)?;
        file.sync_all()
    });
    if let Err(err) = written.and_then(|()| std::fs::rename(&staged, path)) {
        let _ = std::fs::remove_file(&staged);
        return Err(err);
    }
    Ok(())
}

impl Team {
    /// Reads `<data>/team.json`, or makes an empty one. Fails on a bad
    /// config (root's name or token, the URL) or a file that does not parse.
    pub fn open(config: &TeamConfig) -> io::Result<Self> {
        let invalid = |why: String| io::Error::new(io::ErrorKind::InvalidInput, why);
        if !is_valid_name(&config.root) {
            return Err(invalid(format!("PITWALL_ROOT '{}' is not a name: [a-z][a-z0-9-]{{0,31}}", config.root)));
        }
        if let Some(problem) = root_token_problem(&config.root_token) {
            return Err(invalid(problem));
        }
        let origin = public_origin(&config.public_url).map_err(invalid)?;
        std::fs::create_dir_all(&config.data)?;
        let path = config.data.join(FILE);
        let file = match std::fs::read(&path) {
            Ok(bytes) => {
                let file: TeamFile = serde_json::from_slice(&bytes)
                    .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, format!("{}: {err}", path.display())))?;
                check(&file, &config.root).map_err(|why| io::Error::new(io::ErrorKind::InvalidData, format!("{}: {why}", path.display())))?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
                }
                file
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                let file = TeamFile::default();
                write_private(&path, &to_json(&file))?;
                tracing::info!(path = %path.display(), "made an empty team");
                file
            }
            Err(err) => return Err(err),
        };
        Ok(Self {
            path,
            root: config.root.clone(),
            root_hash: sha256(&config.root_token),
            public_url: config.public_url.trim().trim_end_matches('/').to_string(),
            origin,
            file: Mutex::new(file),
        })
    }

    /// The board's address without a trailing slash; agents get `<public_url>/mcp`.
    pub fn public_url(&self) -> &str {
        &self.public_url
    }

    /// The only `Origin` allowed.
    pub fn origin(&self) -> &str {
        &self.origin
    }

    /// Root's name.
    pub fn root(&self) -> &str {
        &self.root
    }

    /// The data folder, where `team.json` is.
    pub fn data_dir(&self) -> &Path {
        self.path.parent().unwrap_or(Path::new("."))
    }

    fn root_member(&self, file: &TeamFile) -> Member {
        Member { name: self.root.clone(), display: file.root.display.clone(), role: Role::Root, admin_until: None }
    }

    /// Who holds `token`: root or a member, with their role as of now.
    /// Every entry is compared, in constant time, so timing tells nothing.
    pub fn authenticate(&self, token: &str) -> Option<Member> {
        self.authenticate_at(token, now_ms())
    }

    fn authenticate_at(&self, token: &str, now: u64) -> Option<Member> {
        let presented = sha256(token);
        let file = lock(&self.file);
        let mut found = same(&presented, &self.root_hash).then(|| self.root_member(&file));
        for stored in &file.members {
            let known = unhex(&stored.token_sha256).unwrap_or([0; 32]);
            if same(&presented, &known) && token.starts_with(TOKEN_PREFIX) {
                found = Some(stored.member_at(now));
            }
        }
        found
    }

    /// A person by name, with their role as of now (root too).
    pub fn member(&self, name: &str) -> Option<Member> {
        let file = lock(&self.file);
        if name == self.root {
            return Some(self.root_member(&file));
        }
        let now = now_ms();
        file.members.iter().find(|m| m.name == name).map(|m| m.member_at(now))
    }

    /// Everyone, root first.
    pub fn list(&self) -> Vec<Member> {
        let file = lock(&self.file);
        let now = now_ms();
        std::iter::once(self.root_member(&file)).chain(file.members.iter().map(|m| m.member_at(now))).collect()
    }

    fn save(&self, file: &TeamFile) -> io::Result<()> {
        write_private(&self.path, &to_json(file))
    }

    /// Changes the file under the lock and writes it; on a failed write nothing changes.
    fn change<T>(&self, edit: impl FnOnce(&mut TeamFile) -> Result<T, TeamError>) -> Result<T, TeamError> {
        let mut file = lock(&self.file);
        let mut next = file.clone();
        let out = edit(&mut next)?;
        self.save(&next)?;
        *file = next;
        Ok(out)
    }

    /// Adds a member; returns their token, which is not kept.
    pub fn add(&self, name: &str, display: &str) -> Result<String, TeamError> {
        if !is_valid_name(name) {
            return Err(TeamError::Invalid(format!("'{name}' is not a name: a lowercase letter, then letters, digits or -, at most 32")));
        }
        let display = display.trim();
        if display.chars().count() > 64 || display.chars().any(char::is_control) {
            return Err(TeamError::Invalid("the display name is at most 64 characters, on one line".into()));
        }
        if name == self.root {
            return Err(TeamError::Exists);
        }
        let token = new_token()?;
        self.change(|file| {
            if file.members.iter().any(|m| m.name == name) {
                return Err(TeamError::Exists);
            }
            file.members.push(Stored {
                name: name.into(),
                display: display.into(),
                role: member_role(),
                admin_until: None,
                token_sha256: hex(&sha256(&token)),
                projects: Vec::new(),
                open: None,
            });
            Ok(())
        })?;
        Ok(token)
    }

    /// A new token for a member; the old one stops working at once.
    pub fn renew_token(&self, name: &str) -> Result<String, TeamError> {
        if name == self.root {
            return Err(TeamError::Root);
        }
        let token = new_token()?;
        self.change(|file| {
            let stored = file.members.iter_mut().find(|m| m.name == name).ok_or(TeamError::NotFound)?;
            stored.token_sha256 = hex(&sha256(&token));
            Ok(())
        })?;
        Ok(token)
    }

    /// Lends the admin role for `minutes`, or takes it back (`None`).
    pub fn set_admin(&self, name: &str, minutes: Option<u64>) -> Result<Member, TeamError> {
        if name == self.root {
            return Err(TeamError::Root);
        }
        if minutes == Some(0) || minutes.is_some_and(|m| m > 366 * 24 * 60) {
            return Err(TeamError::Invalid("minutes: from 1 to a year's worth, or null to take the role back".into()));
        }
        let now = now_ms();
        self.change(|file| {
            let stored = file.members.iter_mut().find(|m| m.name == name).ok_or(TeamError::NotFound)?;
            stored.admin_until = minutes.map(|m| now + m * 60_000);
            stored.role = member_role();
            Ok(stored.member_at(now))
        })
    }

    /// Takes a member off the team; their token stops working at once.
    pub fn remove(&self, name: &str) -> Result<(), TeamError> {
        if name == self.root {
            return Err(TeamError::Root);
        }
        self.change(|file| {
            let before = file.members.len();
            file.members.retain(|m| m.name != name);
            if file.members.len() == before {
                return Err(TeamError::NotFound);
            }
            // Their helper runners close, and they are taken off everyone else's.
            let own = format!("{name}/");
            file.helpers.retain(|runner, _| !runner.starts_with(&own));
            for list in file.helpers.values_mut() {
                list.retain(|who| who != name);
            }
            file.helpers.retain(|_, list| !list.is_empty());
            file.sessions.retain(|_, placed| placed.owner != name && !placed.runner.starts_with(&own));
            Ok(())
        })
    }

    /// Who else may open terminals on runner `id` (D-020); empty: only its owner.
    pub fn helper_for(&self, id: &str) -> Vec<String> {
        lock(&self.file).helpers.get(id).cloned().unwrap_or_default()
    }

    /// Whether `name` may open a terminal on someone else's runner `id`.
    pub fn may_use_runner(&self, id: &str, name: &str) -> bool {
        lock(&self.file).helpers.get(id).is_some_and(|list| list.iter().any(|who| who == EVERYONE || who == name))
    }

    /// Opens runner `id` to `who` (names, or `*`); an empty list closes it.
    pub fn set_helper(&self, id: &str, who: &[String]) -> Result<(), TeamError> {
        let owner = id.split_once('/').map(|(owner, _)| owner).unwrap_or_default();
        let mut list: Vec<String> = Vec::new();
        for name in who {
            if name != EVERYONE && !is_valid_name(name) {
                return Err(TeamError::Invalid(format!("'{name}' is not a name")));
            }
            if name != owner && !list.contains(name) {
                list.push(name.clone());
            }
        }
        if list.iter().any(|name| name == EVERYONE) {
            list = vec![EVERYONE.to_string()];
        }
        self.change(|file| {
            if list.is_empty() {
                file.helpers.remove(id);
            } else {
                file.helpers.insert(id.to_string(), list);
            }
            Ok(())
        })
    }

    /// Notes whose terminal `sid` is and where it runs.
    pub fn place(&self, sid: &str, placed: Placed) -> Result<(), TeamError> {
        if lock(&self.file).sessions.get(sid) == Some(&placed) {
            return Ok(());
        }
        self.change(|file| {
            file.sessions.insert(sid.to_string(), placed);
            Ok(())
        })
    }

    /// Drops the notes of terminals that are gone (`gone` says which); the
    /// file is written only if one was.
    pub fn forget(&self, gone: impl Fn(&str, &Placed) -> bool) -> Result<(), TeamError> {
        if !lock(&self.file).sessions.iter().any(|(sid, placed)| gone(sid, placed)) {
            return Ok(());
        }
        self.change(|file| {
            file.sessions.retain(|sid, placed| !gone(sid, placed));
            Ok(())
        })
    }

    /// Whose terminal `sid` is and where it runs, if it was noted.
    pub fn placed(&self, sid: &str) -> Option<Placed> {
        lock(&self.file).sessions.get(sid).cloned()
    }

    /// A person's projects (most recently opened first) and the open one (§8).
    pub fn projects(&self, name: &str) -> Option<(Vec<String>, Option<String>)> {
        let file = lock(&self.file);
        if name == self.root {
            return Some((file.root.projects.clone(), file.root.open.clone()));
        }
        file.members.iter().find(|m| m.name == name).map(|m| (m.projects.clone(), m.open.clone()))
    }

    fn with_projects<T>(
        &self,
        name: &str,
        edit: impl FnOnce(&mut Vec<String>, &mut Option<String>) -> Result<T, TeamError>,
    ) -> Result<T, TeamError> {
        let root = name == self.root;
        self.change(|file| {
            let (projects, open) = if root {
                (&mut file.root.projects, &mut file.root.open)
            } else {
                let stored = file.members.iter_mut().find(|m| m.name == name).ok_or(TeamError::NotFound)?;
                (&mut stored.projects, &mut stored.open)
            };
            edit(projects, open)
        })
    }

    /// Opens `path` (a folder on the person's own computer) as their project;
    /// it moves to the top of their list.
    pub fn open_project(&self, name: &str, path: &str) -> Result<(), TeamError> {
        self.with_projects(name, |projects, open| {
            projects.retain(|p| p != path);
            projects.insert(0, path.to_string());
            projects.truncate(MAX_PROJECTS);
            *open = Some(path.to_string());
            Ok(())
        })
    }

    /// Takes `path` off the person's list; if it was open, none is.
    pub fn close_project(&self, name: &str, path: &str) -> Result<(), TeamError> {
        self.with_projects(name, |projects, open| {
            let before = projects.len();
            projects.retain(|p| p != path);
            let was_open = open.as_deref() == Some(path);
            if projects.len() == before && !was_open {
                return Err(TeamError::NotFound);
            }
            if was_open {
                *open = None;
            }
            Ok(())
        })
    }
}

fn to_json(file: &TeamFile) -> Vec<u8> {
    let mut bytes = serde_json::to_vec_pretty(file).expect("the team serializes");
    bytes.push(b'\n');
    bytes
}

/// A file someone edited by hand: names valid and unique, hashes whole.
fn check(file: &TeamFile, root: &str) -> Result<(), String> {
    let mut names = std::collections::HashSet::new();
    for member in &file.members {
        if !is_valid_name(&member.name) {
            return Err(format!("'{}' is not a member name", member.name));
        }
        if member.name == root {
            return Err(format!("'{root}' is root's name: root is not listed in members"));
        }
        if !names.insert(member.name.as_str()) {
            return Err(format!("'{}' is listed twice", member.name));
        }
        if unhex(&member.token_sha256).is_none() {
            return Err(format!("{}'s token_sha256 is not a SHA-256 in hex", member.name));
        }
    }
    Ok(())
}

// ── HTTP ───────────────────────────────────────────────────────

pub(crate) fn team_refused(err: TeamError) -> Response {
    let status = match &err {
        TeamError::Invalid(_) | TeamError::Root => StatusCode::BAD_REQUEST,
        TeamError::Exists => StatusCode::CONFLICT,
        TeamError::NotFound => StatusCode::NOT_FOUND,
        TeamError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
    };
    reject(status, err.to_string())
}

fn no_team() -> Response {
    reject(StatusCode::NOT_FOUND, "this server runs in local mode: it has no members")
}

fn forbidden(what: &str) -> Response {
    reject(StatusCode::FORBIDDEN, format!("only {what} may do this"))
}

/// `GET /api/members`: everyone, root first. Tokens and hashes are never shown.
pub(crate) async fn list_members(State(state): State<Arc<AppState>>) -> Response {
    let Some(team) = &state.team else { return no_team() };
    let list: Vec<_> = team
        .list()
        .into_iter()
        .map(|m| {
            // `online` and `runners` come from the runner registry (T-151).
            json!({ "name": m.name, "display": m.display, "role": m.role, "admin_until": m.admin_until, "online": false, "runners": [] })
        })
        .collect();
    Json(list).into_response()
}

#[derive(Debug, Deserialize)]
pub(crate) struct NewMember {
    name: String,
    #[serde(default)]
    display: String,
}

/// `POST /api/members {name, display}` (root, admin): 201 `{name, token}`,
/// the only time the token is shown; the member's workspace is made too.
pub(crate) async fn add_member(State(state): State<Arc<AppState>>, me: Member, Json(new): Json<NewMember>) -> Response {
    let Some(team) = &state.team else { return no_team() };
    if !me.sees_all() {
        return forbidden("root and admins");
    }
    let token = match team.add(&new.name, &new.display) {
        Ok(token) => token,
        Err(err) => return team_refused(err),
    };
    tracing::info!(member = %new.name, by = %me.name, "member added");
    if let Some(added) = team.member(&new.name)
        && let Err(err) = crate::give_workspace(&state, &added).await
    {
        tracing::warn!(member = %new.name, %err, "cannot make the member's workspace; it is made at their first visit");
    }
    (StatusCode::CREATED, Json(json!({ "name": new.name, "token": token }))).into_response()
}

/// `POST /api/members/{name}/token` (root): a new token; the old one stops working.
pub(crate) async fn renew_token(State(state): State<Arc<AppState>>, me: Member, UrlPath(name): UrlPath<String>) -> Response {
    let Some(team) = &state.team else { return no_team() };
    if !me.is_root() {
        return forbidden("root");
    }
    match team.renew_token(&name) {
        Ok(token) => {
            // A runner with the old token is cut off now, not at its next dial; its
            // terminals stay, and come back when it connects with the new token.
            let cut = state.runners.as_ref().map_or(0, |runners| runners.cut_off(&name));
            tracing::info!(member = %name, runners_cut = cut, "member token renewed");
            Json(json!({ "name": name, "token": token })).into_response()
        }
        Err(err) => team_refused(err),
    }
}

#[derive(Debug, Deserialize)]
pub(crate) struct AdminFor {
    minutes: Option<u64>,
}

/// `POST /api/members/{name}/admin {minutes}` (root): lends the admin role
/// for that long; `minutes: null` takes it back.
pub(crate) async fn set_admin(
    State(state): State<Arc<AppState>>,
    me: Member,
    UrlPath(name): UrlPath<String>,
    Json(body): Json<AdminFor>,
) -> Response {
    let Some(team) = &state.team else { return no_team() };
    if !me.is_root() {
        return forbidden("root");
    }
    match team.set_admin(&name, body.minutes) {
        Ok(member) => {
            tracing::info!(member = %name, minutes = ?body.minutes, "admin role changed");
            Json(json!({ "name": member.name, "display": member.display, "role": member.role, "admin_until": member.admin_until }))
                .into_response()
        }
        Err(err) => team_refused(err),
    }
}

/// `DELETE /api/members/{name}` (root).
pub(crate) async fn remove_member(State(state): State<Arc<AppState>>, me: Member, UrlPath(name): UrlPath<String>) -> Response {
    let Some(team) = &state.team else { return no_team() };
    if !me.is_root() {
        return forbidden("root");
    }
    match team.remove(&name) {
        Ok(()) => {
            // T-151: detach the member's runners and stop their terminals here.
            tracing::info!(member = %name, "member removed");
            StatusCode::NO_CONTENT.into_response()
        }
        Err(err) => team_refused(err),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(dir: &Path) -> TeamConfig {
        TeamConfig {
            public_url: "https://Pitwall.Example.com/".into(),
            data: dir.to_path_buf(),
            root: "k4".into(),
            root_token: "r".repeat(40),
        }
    }

    #[test]
    fn a_runner_opens_to_some_or_all_and_closes_when_its_owner_leaves() {
        let dir = tempfile::tempdir().unwrap();
        let team = Team::open(&config(dir.path())).unwrap();
        team.add("kamil", "Kamil").unwrap();
        team.add("besir", "Bəşir").unwrap();
        assert!(!team.may_use_runner("kamil/gpu", "besir"), "closed by default");
        team.set_helper("kamil/gpu", &["besir".into(), "kamil".into(), "besir".into()]).unwrap();
        assert_eq!(team.helper_for("kamil/gpu"), ["besir"], "its owner is not listed, nor twice");
        assert!(team.may_use_runner("kamil/gpu", "besir") && !team.may_use_runner("kamil/gpu", "omer"));
        team.set_helper("kamil/gpu", &["omer".into(), EVERYONE.into()]).unwrap();
        assert_eq!(team.helper_for("kamil/gpu"), [EVERYONE]);
        assert!(team.may_use_runner("kamil/gpu", "omer"));
        assert!(team.set_helper("kamil/gpu", &["Bad Name".into()]).is_err());
        team.set_helper("besir/pc", &["kamil".into()]).unwrap();

        // Whose a terminal is and where it runs is kept across a restart; ones gone are dropped on the next.
        let s1 = Placed { owner: "besir".into(), runner: "kamil/gpu".into(), github: false };
        team.place("s1", s1.clone()).unwrap();
        let again = Team::open(&config(dir.path())).unwrap();
        assert_eq!(again.placed("s1"), Some(s1));
        again.place("s2", Placed { owner: "omer".into(), runner: "kamil/gpu".into(), github: false }).unwrap();
        again.forget(|sid, _| sid == "s1").unwrap();
        assert_eq!(again.placed("s1"), None);
        assert!(again.placed("s2").is_some());

        // Kamil leaves: his runner closes, and he is off Bəşir's.
        again.remove("kamil").unwrap();
        assert!(again.helper_for("kamil/gpu").is_empty());
        assert!(again.helper_for("besir/pc").is_empty());
        assert_eq!(again.placed("s2"), None);
        team.set_helper("kamil/gpu", &[]).unwrap();
    }

    #[test]
    fn names_are_slugs() {
        for ok in ["besir", "a", "omer-2", &"a".repeat(32)] {
            assert!(is_valid_name(ok), "{ok}");
        }
        for bad in ["", "Besir", "1a", "a_b", "a b", "bəşir", "-a", &"a".repeat(33)] {
            assert!(!is_valid_name(bad), "{bad}");
        }
    }

    #[test]
    fn the_public_url_gives_the_origin() {
        assert_eq!(public_origin("https://Pitwall.Example.com/").unwrap(), "https://pitwall.example.com");
        assert_eq!(public_origin("http://127.0.0.1:7777").unwrap(), "http://127.0.0.1:7777");
        for bad in ["pitwall.example.com", "ftp://x", "https://", "https://x.com/board", "https://u@x.com"] {
            assert!(public_origin(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_root_token_is_long_and_cookie_safe() {
        assert!(root_token_problem(&"x".repeat(31)).is_some());
        assert!(root_token_problem(&format!("{};", "x".repeat(40))).is_some());
        assert!(root_token_problem(&format!("{} y", "x".repeat(40))).is_some());
        assert!(root_token_problem("abcdefghijklmnopqrstuvwxyz0123456789+/=-_").is_none());
    }

    #[test]
    fn tokens_are_kept_as_hashes_and_root_is_not_in_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let team = Team::open(&config(dir.path())).unwrap();
        assert_eq!(team.origin(), "https://pitwall.example.com");
        assert_eq!(team.public_url(), "https://Pitwall.Example.com");
        let token = team.add("besir", "Bəşir").unwrap();
        assert!(token.starts_with(TOKEN_PREFIX) && token.len() == TOKEN_PREFIX.len() + 64);
        let text = std::fs::read_to_string(dir.path().join(FILE)).unwrap();
        assert!(!text.contains(&token) && text.contains(&hex(&sha256(&token))), "{text}");
        assert!(!text.contains(&"r".repeat(40)));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.path().join(FILE)).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        assert_eq!(team.authenticate(&token).unwrap().name, "besir");
        assert_eq!(team.authenticate(&"r".repeat(40)).unwrap().role, Role::Root);
        assert!(team.authenticate("pitwall_m_nope").is_none());
        assert!(matches!(team.add("besir", ""), Err(TeamError::Exists)));
        assert!(matches!(team.add("k4", ""), Err(TeamError::Exists)));

        // Read back by a new server.
        let again = Team::open(&config(dir.path())).unwrap();
        assert_eq!(again.authenticate(&token).unwrap().display, "Bəşir");
        let renewed = again.renew_token("besir").unwrap();
        assert!(again.authenticate(&token).is_none(), "the old token stops working");
        assert!(again.authenticate(&renewed).is_some());
        again.remove("besir").unwrap();
        assert!(again.authenticate(&renewed).is_none());
        assert!(matches!(again.remove("k4"), Err(TeamError::Root)));
    }

    #[test]
    fn a_lent_admin_role_ends_by_itself() {
        let dir = tempfile::tempdir().unwrap();
        let team = Team::open(&config(dir.path())).unwrap();
        let token = team.add("omer", "Ömər").unwrap();
        let admin = team.set_admin("omer", Some(10)).unwrap();
        assert_eq!(admin.role, Role::Admin);
        let until = admin.admin_until.unwrap();
        assert_eq!(team.authenticate_at(&token, until - 1).unwrap().role, Role::Admin);
        let later = team.authenticate_at(&token, until + 1).unwrap();
        assert_eq!((later.role, later.admin_until), (Role::Member, None));
        assert_eq!(team.set_admin("omer", None).unwrap().role, Role::Member);
        assert!(matches!(team.set_admin("omer", Some(0)), Err(TeamError::Invalid(_))));
        assert!(matches!(team.set_admin("k4", Some(5)), Err(TeamError::Root)));
    }

    #[test]
    fn each_person_has_their_own_projects() {
        let dir = tempfile::tempdir().unwrap();
        let team = Team::open(&config(dir.path())).unwrap();
        team.add("besir", "").unwrap();
        team.open_project("besir", "/home/besir/a").unwrap();
        team.open_project("besir", "C:\\Users\\besir\\b").unwrap();
        team.open_project("k4", "/home/k4/pitwall").unwrap();
        assert_eq!(
            team.projects("besir").unwrap(),
            (vec!["C:\\Users\\besir\\b".to_string(), "/home/besir/a".to_string()], Some("C:\\Users\\besir\\b".to_string()))
        );
        assert_eq!(team.projects("k4").unwrap().1.as_deref(), Some("/home/k4/pitwall"));
        team.close_project("besir", "C:\\Users\\besir\\b").unwrap();
        assert_eq!(team.projects("besir").unwrap(), (vec!["/home/besir/a".to_string()], None));
        assert!(matches!(team.close_project("besir", "/nope"), Err(TeamError::NotFound)));
        assert!(matches!(team.open_project("nobody", "/x"), Err(TeamError::NotFound)));
    }

    #[test]
    fn a_bad_file_or_config_stops_the_server() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(FILE), r#"{"members": [{"name": "k4", "token_sha256": "00"}]}"#).unwrap();
        assert!(Team::open(&config(dir.path())).is_err());
        let fresh = tempfile::tempdir().unwrap();
        let mut short = config(fresh.path());
        short.root_token = "short".into();
        assert!(Team::open(&short).is_err());
        let mut bad_root = config(fresh.path());
        bad_root.root = "K4".into();
        assert!(Team::open(&bad_root).is_err());
    }
}
