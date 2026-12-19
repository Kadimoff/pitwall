//! Answers to the server's questions about this computer's folders: the
//! folder picker ([`Ask::Dirs`]) and the read-only Files panel
//! ([`Ask::List`], [`Ask::Read`]), in the shapes of the local server's
//! `GET /api/fs/list` and `GET /api/fs/read`.
//!
//! `List` and `Read` paths are relative to a project folder and never leave
//! it, symlinks included. Files that look like secrets (keys, `.env`, token
//! files) are listed but never read, so their contents never reach the server.

use std::io::Read;
use std::path::{Component, Path, PathBuf};

use pitwall_proto::{Answer, Ask, Dir};
use serde_json::json;

/// The most of a file read; the rest is cut.
pub const MAX_READ: u64 = 512 * 1024;
/// The most entries one folder lists.
pub const MAX_ENTRIES: usize = 2000;
/// The most folders the picker lists in one folder.
pub const MAX_DIRS: usize = 1000;
/// Not listed in the Files panel.
const SKIPPED: &[&str] = &[".git"];

/// Answers `ask`; `home` is where the folder picker starts. Blocking: call
/// it off the async threads.
pub fn answer(ask: &Ask, home: Option<&Path>) -> Answer {
    let result = match ask {
        Ask::Dirs { path } => dirs(path, home),
        Ask::List { root, path } => list(root, path),
        Ask::Read { root, path } => read(root, path),
        // `link.rs` hands a clone to `clone.rs`, which needs git.
        Ask::Clone { .. } | Ask::Changes { .. } | Ask::Github { .. } | Ask::Repo { .. } => Err("that is not a folder question".into()),
    };
    result.unwrap_or_else(|message| Answer::Error { message })
}

/// A path as the member would type it: without Windows' `\\?\` prefix,
/// which `canonicalize` adds to drive paths.
pub fn shown(path: &Path) -> String {
    let text = path.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => rest.to_string(),
        _ => text.into_owned(),
    }
}

fn dirs(path: &str, home: Option<&Path>) -> Result<Answer, String> {
    let folder = if path.trim().is_empty() {
        home.ok_or("this computer has no home folder")?.to_path_buf()
    } else {
        PathBuf::from(path)
    };
    if !folder.is_absolute() {
        return Err(format!("{path}: not an absolute path"));
    }
    let folder = folder.canonicalize().map_err(|_| format!("{}: no such folder", shown(&folder)))?;
    let items = std::fs::read_dir(&folder).map_err(|err| format!("{}: {err}", shown(&folder)))?;
    let mut found: Vec<Dir> = Vec::new();
    let mut truncated = false;
    for item in items.flatten() {
        let name = item.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        // Follows symlinks: a link to a folder is a folder; a broken one is left out.
        let path = item.path();
        if !std::fs::metadata(&path).is_ok_and(|m| m.is_dir()) {
            continue;
        }
        if found.len() == MAX_DIRS {
            truncated = true;
            break;
        }
        found.push(Dir { git: path.join(".git").exists(), path: shown(&path), name });
    }
    found.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.name.cmp(&b.name)));
    Ok(Answer::Dirs {
        parent: folder.parent().map(shown),
        path: shown(&folder),
        dirs: found,
        truncated,
    })
}

/// Why a project path was refused, worded as the local server words it.
#[derive(Debug, PartialEq, Eq)]
pub enum Refused {
    /// The path is absolute, has `..`, or resolves outside the root.
    Outside,
    Missing,
    Secret,
    NotAFile,
    NotAFolder,
}

impl Refused {
    fn message(&self, path: &str) -> String {
        match self {
            Self::Outside => format!("{path}: outside the project"),
            Self::Missing => format!("{path}: no such file or folder"),
            Self::Secret => format!("{path}: looks like a secret; it is not shown"),
            Self::NotAFile => format!("{path}: not a file"),
            Self::NotAFolder => format!("{path}: not a folder"),
        }
    }
}

/// `rel` under `root`, symlinks followed, checked to stay inside.
pub fn resolve(root: &Path, rel: &str) -> Result<PathBuf, Refused> {
    let rel = Path::new(rel.trim_start_matches("./"));
    let plain = rel.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir));
    if !root.is_absolute() || rel.as_os_str().as_encoded_bytes().contains(&0) || !plain {
        return Err(Refused::Outside);
    }
    let root = root.canonicalize().map_err(|_| Refused::Missing)?;
    let path = root.join(rel).canonicalize().map_err(|_| Refused::Missing)?;
    if path.starts_with(&root) { Ok(path) } else { Err(Refused::Outside) }
}

/// Whether a file's name says it holds a secret.
pub fn secret_like(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let exact = [
        ".env", ".netrc", ".npmrc", ".pypirc", ".pgpass", "agents.yaml", ".claude.json", "credentials", "credentials.json",
        ".git-credentials", "secrets.json", "secrets.yaml", "secrets.yml", "runner.toml",
    ];
    let prefixes = [".env.", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"];
    let suffixes = [".pem", ".key", ".p12", ".pfx", ".keystore", ".jks", ".token", ".secret", ".age", ".gpg"];
    exact.contains(&lower.as_str()) || prefixes.iter().any(|p| lower.starts_with(p)) || suffixes.iter().any(|s| lower.ends_with(s))
}

fn list(root: &str, rel: &str) -> Result<Answer, String> {
    let dir = resolve(Path::new(root), rel).map_err(|r| r.message(rel))?;
    if !dir.is_dir() {
        return Err(Refused::NotAFolder.message(rel));
    }
    let items = std::fs::read_dir(&dir).map_err(|_| Refused::Missing.message(rel))?;
    let mut entries: Vec<(bool, String, Option<u64>)> = Vec::new();
    let mut truncated = false;
    for item in items.flatten() {
        let name = item.file_name().to_string_lossy().into_owned();
        if SKIPPED.contains(&name.as_str()) {
            continue;
        }
        if entries.len() == MAX_ENTRIES {
            truncated = true;
            break;
        }
        let Ok(meta) = std::fs::metadata(item.path()) else { continue };
        entries.push((meta.is_dir(), name, (!meta.is_dir()).then_some(meta.len())));
    }
    entries.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.to_lowercase().cmp(&b.1.to_lowercase())));
    let entries: Vec<serde_json::Value> = entries
        .into_iter()
        .map(|(dir, name, size)| {
            let mut entry = json!({ "name": name, "dir": dir });
            if let Some(size) = size {
                entry["size"] = json!(size);
            }
            if !dir && secret_like(&name) {
                entry["secret"] = json!(true);
            }
            entry
        })
        .collect();
    Ok(Answer::Value { value: json!({ "path": rel, "entries": entries, "truncated": truncated }) })
}

fn read(root: &str, rel: &str) -> Result<Answer, String> {
    let path = resolve(Path::new(root), rel).map_err(|r| r.message(rel))?;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    if secret_like(&name) {
        return Err(Refused::Secret.message(rel));
    }
    let meta = std::fs::metadata(&path).map_err(|_| Refused::Missing.message(rel))?;
    if !meta.is_file() {
        return Err(Refused::NotAFile.message(rel));
    }
    let mut bytes = Vec::new();
    std::fs::File::open(&path)
        .and_then(|file| file.take(MAX_READ).read_to_end(&mut bytes))
        .map_err(|_| Refused::Missing.message(rel))?;
    let binary = bytes.iter().take(8192).any(|b| *b == 0);
    Ok(Answer::Value {
        value: json!({
            "path": rel,
            "size": meta.len(),
            "text": if binary { String::new() } else { String::from_utf8_lossy(&bytes).into_owned() },
            "truncated": meta.len() > MAX_READ,
            "binary": binary,
        }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn value(answer: Answer) -> serde_json::Value {
        match answer {
            Answer::Value { value } => value,
            other => panic!("not a value: {other:?}"),
        }
    }

    fn error(answer: Answer) -> String {
        match answer {
            Answer::Error { message } => message,
            other => panic!("not an error: {other:?}"),
        }
    }

    fn project() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("project");
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::create_dir_all(root.join(".git")).unwrap();
        std::fs::write(root.join("src/main.rs"), "fn main() {}\n").unwrap();
        std::fs::write(root.join(".env"), "TOKEN=x").unwrap();
        std::fs::write(dir.path().join("outside.txt"), "no").unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.path().join("outside.txt"), root.join("link")).unwrap();
            std::os::unix::fs::symlink(dir.path(), root.join("up")).unwrap();
        }
        let root = root.to_str().unwrap().to_string();
        (dir, root)
    }

    #[test]
    fn list_and_read_stay_inside_the_root() {
        let (_dir, root) = project();
        let ask = |path: &str| Ask::List { root: root.clone(), path: path.into() };
        let read = |path: &str| Ask::Read { root: root.clone(), path: path.into() };

        let listing = value(answer(&ask(""), None));
        let names: Vec<&str> = listing["entries"].as_array().unwrap().iter().map(|e| e["name"].as_str().unwrap()).collect();
        assert!(names.starts_with(&["src"]) && names.contains(&".env") && !names.contains(&".git"), "{names:?}");
        let env = listing["entries"].as_array().unwrap().iter().find(|e| e["name"] == ".env").unwrap();
        assert_eq!(env["secret"], true);

        let text = value(answer(&read("src/main.rs"), None));
        assert_eq!(text["text"], "fn main() {}\n");
        assert_eq!(text["path"], "src/main.rs");
        assert_eq!(text["binary"], false);

        for outside in ["../outside.txt", "src/../../outside.txt", "/etc/passwd"] {
            assert!(error(answer(&read(outside), None)).ends_with("outside the project"), "{outside}");
            assert!(error(answer(&ask(outside), None)).contains("outside the project") || error(answer(&ask(outside), None)).contains("no such"), "{outside}");
        }
        #[cfg(unix)]
        {
            assert!(error(answer(&read("link"), None)).ends_with("outside the project"), "a symlink out of the root");
            assert!(error(answer(&ask("up"), None)).ends_with("outside the project"), "a folder symlink out of the root");
        }
        assert!(error(answer(&read(".env"), None)).contains("secret"));
        assert!(error(answer(&read("src"), None)).ends_with("not a file"));
        assert!(error(answer(&ask("src/main.rs"), None)).ends_with("not a folder"));
        assert!(error(answer(&read("nope.rs"), None)).ends_with("no such file or folder"));
        let relative_root = Ask::List { root: "project".into(), path: String::new() };
        assert!(error(answer(&relative_root, None)).ends_with("outside the project"));
    }

    #[test]
    fn dirs_start_at_home_and_mark_repos() {
        let home = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(home.path().join("code/app/.git")).unwrap();
        std::fs::create_dir_all(home.path().join("Docs")).unwrap();
        std::fs::create_dir_all(home.path().join(".cache")).unwrap();
        std::fs::write(home.path().join("file.txt"), "").unwrap();
        let Answer::Dirs { path, parent, dirs, truncated } = answer(&Ask::Dirs { path: String::new() }, Some(home.path())) else {
            panic!("not dirs")
        };
        let real = home.path().canonicalize().unwrap();
        assert_eq!(path, shown(&real));
        assert_eq!(parent, real.parent().map(shown));
        let names: Vec<&str> = dirs.iter().map(|d| d.name.as_str()).collect();
        assert_eq!(names, ["code", "Docs"], "folders only, hidden left out");
        assert!(!truncated);

        let code = home.path().join("code");
        let Answer::Dirs { dirs, .. } = answer(&Ask::Dirs { path: code.to_str().unwrap().into() }, None) else { panic!() };
        assert_eq!(dirs.len(), 1);
        assert!(dirs[0].git, "app has .git");
        assert!(dirs[0].path.ends_with("app"));

        assert!(error(answer(&Ask::Dirs { path: "relative/path".into() }, None)).contains("not an absolute path"));
        let missing = home.path().join("missing");
        assert!(error(answer(&Ask::Dirs { path: missing.to_str().unwrap().into() }, None)).contains("no such folder"));
    }

    #[test]
    fn windows_paths_are_shown_without_the_verbatim_prefix() {
        assert_eq!(shown(Path::new(r"\\?\C:\Users\besir")), r"C:\Users\besir");
        assert_eq!(shown(Path::new(r"\\?\UNC\server\share")), r"\\?\UNC\server\share");
        assert_eq!(shown(Path::new("/home/besir")), "/home/besir");
    }
}
