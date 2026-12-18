//! Projects (T-066, P-30): the repos the board works on. The open project
//! gives new terminals their folder, «Fayllar» its root, and `/api/board` its
//! board file. The home project is the folder `pitwall serve` started in and
//! keeps the `--board` file; every other project has its own board in
//! `boards/` beside it. The list and the open project are kept in
//! `projects.json` beside the board, so they outlive the server.

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Projects kept in the list, the most recently opened first.
pub const MAX_RECENT: usize = 20;
const FILE: &str = "projects.json";
const BOARDS: &str = "boards";

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Recent {
    path: PathBuf,
    opened_ms: u64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Saved {
    #[serde(default)]
    current: Option<PathBuf>,
    #[serde(default)]
    recent: Vec<Recent>,
}

/// A project as the page sees it.
#[derive(Debug, Clone, Serialize)]
pub struct Info {
    pub path: PathBuf,
    pub name: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub home: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opened_ms: Option<u64>,
}

#[derive(Debug, Serialize)]
pub struct Listing {
    pub current: Info,
    /// The home project first, then the others, the most recently opened first.
    pub projects: Vec<Info>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Refused {
    NotAbsolute,
    NotAFolder,
    Home,
    Unknown,
}

pub struct Projects {
    home: PathBuf,
    home_board: Option<PathBuf>,
    saved: Mutex<Saved>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn name_of(path: &Path) -> String {
    path.file_name().map_or_else(|| path.display().to_string(), |name| name.to_string_lossy().into_owned())
}

fn canonical(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

impl Projects {
    /// Reads the kept list; folders that are gone are dropped, and an open
    /// project that is gone falls back to home.
    pub fn load(home: &Path, home_board: Option<PathBuf>) -> Self {
        let home = canonical(home);
        let mut saved: Saved = home_board
            .as_deref()
            .and_then(|board| std::fs::read(board.with_file_name(FILE)).ok())
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        saved.recent.retain(|r| r.path.is_dir() && r.path != home);
        saved.current = saved.current.filter(|path| path.is_dir() && *path != home);
        Self { home, home_board, saved: Mutex::new(saved) }
    }

    fn file(&self) -> Option<PathBuf> {
        self.home_board.as_deref().map(|board| board.with_file_name(FILE))
    }

    fn save(&self, saved: &Saved) {
        let Some(file) = self.file() else { return };
        let Ok(text) = serde_json::to_vec_pretty(saved) else { return };
        let staged = file.with_extension("json.new");
        let written = file
            .parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|()| std::fs::write(&staged, text))
            .and_then(|()| std::fs::rename(&staged, &file));
        if let Err(err) = written {
            tracing::warn!(file = %file.display(), %err, "cannot keep the project list");
        }
    }

    /// The open project's folder.
    pub fn folder(&self) -> PathBuf {
        lock(&self.saved).current.clone().unwrap_or_else(|| self.home.clone())
    }

    /// The board file of the project at `folder`; none when boards are not kept.
    pub fn board_of(&self, folder: &Path) -> Option<PathBuf> {
        let board = self.home_board.as_ref()?;
        if folder == self.home {
            return Some(board.clone());
        }
        let mut hasher = DefaultHasher::new();
        folder.hash(&mut hasher);
        let slug: String = name_of(folder)
            .chars()
            .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
            .take(40)
            .collect();
        Some(board.with_file_name(BOARDS).join(format!("{slug}-{:08x}.canvas", hasher.finish() as u32)))
    }

    /// The open project's board file.
    pub fn board(&self) -> Option<PathBuf> {
        self.board_of(&self.folder())
    }

    fn info(&self, path: &Path, opened_ms: Option<u64>) -> Info {
        Info { path: path.to_path_buf(), name: name_of(path), home: path == self.home, opened_ms }
    }

    pub fn list(&self) -> Listing {
        let saved = lock(&self.saved);
        let current = saved.current.clone().unwrap_or_else(|| self.home.clone());
        let mut projects = vec![self.info(&self.home, None)];
        projects.extend(saved.recent.iter().map(|r| self.info(&r.path, Some(r.opened_ms))));
        Listing { current: self.info(&current, saved.recent.iter().find(|r| r.path == current).map(|r| r.opened_ms)), projects }
    }

    /// Opens the folder at `path` (absolute) as the project; it moves to the top of the list.
    pub fn open(&self, path: &Path) -> Result<Info, Refused> {
        if !path.is_absolute() {
            return Err(Refused::NotAbsolute);
        }
        if !path.is_dir() {
            return Err(Refused::NotAFolder);
        }
        let path = canonical(path);
        let mut saved = lock(&self.saved);
        if path == self.home {
            saved.current = None;
        } else {
            saved.recent.retain(|r| r.path != path);
            saved.recent.insert(0, Recent { path: path.clone(), opened_ms: now_ms() });
            saved.recent.truncate(MAX_RECENT);
            saved.current = Some(path.clone());
        }
        self.save(&saved);
        Ok(self.info(&path, None))
    }

    /// Takes a project off the list; if it was open, home opens. Returns its
    /// board file, whose terminals the caller may end.
    pub fn close(&self, path: &Path) -> Result<Option<PathBuf>, Refused> {
        let path = canonical(path);
        if path == self.home {
            return Err(Refused::Home);
        }
        let mut saved = lock(&self.saved);
        let before = saved.recent.len();
        saved.recent.retain(|r| r.path != path);
        if saved.recent.len() == before && saved.current.as_deref() != Some(path.as_path()) {
            return Err(Refused::Unknown);
        }
        if saved.current.as_deref() == Some(path.as_path()) {
            saved.current = None;
        }
        self.save(&saved);
        drop(saved);
        Ok(self.board_of(&path))
    }
}

// ── server mode (§8) ──────────────────────────────────────────
// A person's projects are folders on their own computer, kept in
// `team.json`: the server cannot look at them, so it only checks the form of
// the path (Unix or Windows), and nothing is "home".

/// Whether `path` is a full path on Linux, macOS or Windows (`C:\…`, `\\server\…`).
pub fn looks_absolute(path: &str) -> bool {
    let bytes = path.as_bytes();
    path.starts_with('/')
        || path.starts_with("\\\\")
        || (bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && matches!(bytes[2], b'\\' | b'/'))
}

/// A project of a person, as the page sees it.
pub fn info_of(path: &str) -> Info {
    let trimmed = path.trim_end_matches(['/', '\\']);
    let name = trimmed.rsplit(['/', '\\']).next().filter(|n| !n.is_empty()).unwrap_or(path);
    Info { path: PathBuf::from(path), name: name.to_string(), home: false, opened_ms: None }
}

/// `GET /api/projects` in server mode: `current` is `null` while no project is open.
#[derive(Debug, Serialize)]
pub struct PersonListing {
    pub current: Option<Info>,
    pub projects: Vec<Info>,
}

pub fn listing_of(projects: &[String], open: Option<&str>) -> PersonListing {
    PersonListing { current: open.map(info_of), projects: projects.iter().map(|p| info_of(p)).collect() }
}

/// The terminal sessions a board file's cards are attached to.
pub fn sessions_on(board: &[u8]) -> Vec<String> {
    let Ok(canvas) = serde_json::from_slice::<serde_json::Value>(board) else {
        return Vec::new();
    };
    canvas["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|node| node["orch"]["session"].as_str().map(str::to_string))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_project_has_its_own_board_and_home_keeps_the_old_one() {
        let dir = tempfile::tempdir().unwrap();
        let board = dir.path().join(".pitwall/board.canvas");
        let projects = Projects::load(dir.path(), Some(board.clone()));
        assert_eq!(projects.board(), Some(board.clone()));
        let other = tempfile::tempdir().unwrap();
        let theirs = projects.board_of(&canonical(other.path())).unwrap();
        assert!(theirs.starts_with(dir.path().join(".pitwall/boards")), "{}", theirs.display());
        assert_ne!(theirs, board);
        assert_eq!(projects.board_of(&canonical(other.path())), Some(theirs), "the same folder, the same board");
    }

    #[test]
    fn a_persons_paths_may_be_unix_or_windows() {
        for ok in ["/home/besir/app", "C:\\Users\\besir\\app", "d:/code", "\\\\nas\\share"] {
            assert!(looks_absolute(ok), "{ok}");
        }
        for bad in ["", "app", "./app", "C:", "C:app", "~/app"] {
            assert!(!looks_absolute(bad), "{bad}");
        }
        assert_eq!(info_of("C:\\Users\\besir\\app\\").name, "app");
        assert_eq!(info_of("/home/besir/app").name, "app");
        assert_eq!(info_of("/").name, "/");
        let listing = listing_of(&["/a/b".into()], None);
        assert!(listing.current.is_none());
        assert_eq!(listing.projects[0].name, "b");
    }

    #[test]
    fn sessions_are_read_off_the_cards() {
        let board = br#"{"nodes": [{"orch": {"kind": "terminal", "session": "a-1"}}, {"orch": {"kind": "note"}}, {"orch": {"session": "b-2"}}], "edges": []}"#;
        assert_eq!(sessions_on(board), ["a-1", "b-2"]);
        assert!(sessions_on(b"not json").is_empty());
    }
}
