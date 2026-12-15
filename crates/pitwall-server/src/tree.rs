//! A read-only view of the project folder for the board's «Fayllar» panel
//! and the code cards pinned from it. Paths are relative to the project root
//! and never leave it (symlinks included). Files that look like secrets (keys,
//! `.env`, token files) are listed but never read, so their contents do not
//! reach the page.

use std::io::Read;
use std::path::{Component, Path, PathBuf};

use serde::Serialize;

/// The most of a file the board reads; the rest is cut.
pub const MAX_READ: u64 = 512 * 1024;
/// The most entries one folder lists.
pub const MAX_ENTRIES: usize = 2000;
/// Folders not listed.
const SKIPPED: &[&str] = &[".git"];

#[derive(Debug, PartialEq)]
pub enum Refused {
    /// The path is absolute, has `..`, or resolves outside the root.
    Outside,
    Missing,
    /// It looks like a secret: listed, never read.
    Secret,
    NotAFile,
    NotAFolder,
}

/// `rel` under `root`, resolved (symlinks followed) and checked to stay inside.
pub fn resolve(root: &Path, rel: &str) -> Result<PathBuf, Refused> {
    let rel = Path::new(rel.trim_start_matches("./"));
    if rel.as_os_str().as_encoded_bytes().contains(&0) || !rel.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir)) {
        return Err(Refused::Outside);
    }
    let root = root.canonicalize().map_err(|_| Refused::Missing)?;
    let path = root.join(rel).canonicalize().map_err(|_| Refused::Missing)?;
    if path.starts_with(&root) { Ok(path) } else { Err(Refused::Outside) }
}

/// Whether a file's name says it holds a secret.
pub fn secret_like(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let exact = [".env", ".netrc", ".npmrc", ".pypirc", ".pgpass", "agents.yaml", ".claude.json", "credentials", "credentials.json", ".git-credentials", "secrets.json", "secrets.yaml", "secrets.yml"];
    let prefixes = [".env.", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"];
    let suffixes = [".pem", ".key", ".p12", ".pfx", ".keystore", ".jks", ".token", ".secret", ".age", ".gpg"];
    exact.contains(&lower.as_str()) || prefixes.iter().any(|p| lower.starts_with(p)) || suffixes.iter().any(|s| lower.ends_with(s))
}

#[derive(Debug, Serialize)]
pub struct Entry {
    pub name: String,
    pub dir: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub secret: bool,
}

#[derive(Debug, Serialize)]
pub struct Listing {
    pub entries: Vec<Entry>,
    pub truncated: bool,
}

/// A folder's entries, folders first, then by name (case ignored).
pub fn list(dir: &Path) -> Result<Listing, Refused> {
    if !dir.is_dir() {
        return Err(Refused::NotAFolder);
    }
    let mut entries: Vec<Entry> = Vec::new();
    let mut truncated = false;
    for item in std::fs::read_dir(dir).map_err(|_| Refused::Missing)?.flatten() {
        let name = item.file_name().to_string_lossy().into_owned();
        if SKIPPED.contains(&name.as_str()) {
            continue;
        }
        if entries.len() == MAX_ENTRIES {
            truncated = true;
            break;
        }
        // Follows symlinks: a broken one is left out.
        let Ok(meta) = std::fs::metadata(item.path()) else { continue };
        let dir = meta.is_dir();
        entries.push(Entry {
            secret: !dir && secret_like(&name),
            size: (!dir).then_some(meta.len()),
            name,
            dir,
        });
    }
    entries.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(Listing { entries, truncated })
}

#[derive(Debug, Serialize)]
pub struct Text {
    pub size: u64,
    pub text: String,
    pub truncated: bool,
    pub binary: bool,
}

/// The start of a file as text (at most `MAX_READ`); a file with a NUL byte
/// in its first 8 KiB is binary and comes without text.
pub fn read(path: &Path) -> Result<Text, Refused> {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    if secret_like(&name) {
        return Err(Refused::Secret);
    }
    let meta = std::fs::metadata(path).map_err(|_| Refused::Missing)?;
    if !meta.is_file() {
        return Err(Refused::NotAFile);
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .and_then(|file| file.take(MAX_READ).read_to_end(&mut bytes))
        .map_err(|_| Refused::Missing)?;
    let binary = bytes.iter().take(8192).any(|b| *b == 0);
    Ok(Text {
        size: meta.len(),
        text: if binary { String::new() } else { String::from_utf8_lossy(&bytes).into_owned() },
        truncated: meta.len() > MAX_READ,
        binary,
    })
}

/// The vault's Markdown notes for the «Sənədlər» panel (T-052): listed,
/// read whole and written back with a version check, so an edit made in the
/// meantime (by an agent, Obsidian or the server) is never overwritten.
pub mod notes {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    use std::io::Write;
    use std::path::{Path, PathBuf};

    use serde::Serialize;

    use super::{Refused, resolve, secret_like};

    /// The most notes listed, and the largest note read or written.
    pub const MAX_NOTES: usize = 5000;
    pub const MAX_BYTES: usize = 1024 * 1024;

    #[derive(Debug, Serialize)]
    pub struct Note {
        pub path: String,
        pub size: u64,
        /// Kept by the server (tasks, journal): shown, not edited.
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        pub readonly: bool,
    }

    #[derive(Debug, Serialize)]
    pub struct Text {
        pub path: String,
        pub text: String,
        /// What a write must name to replace exactly this text.
        pub version: String,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        pub readonly: bool,
    }

    #[derive(Debug, PartialEq)]
    pub enum Refusal {
        Path(Refused),
        NotANote,
        ReadOnly,
        TooBig,
        /// Changed since it was read; carries the version now.
        Changed(String),
        Io(String),
    }

    impl From<Refused> for Refusal {
        fn from(refused: Refused) -> Self {
            Refusal::Path(refused)
        }
    }

    pub fn version(bytes: &[u8]) -> String {
        let mut hasher = DefaultHasher::new();
        bytes.hash(&mut hasher);
        format!("{:016x}", hasher.finish())
    }

    fn is_note(path: &Path) -> bool {
        path.extension().is_some_and(|e| e.eq_ignore_ascii_case("md"))
    }

    fn locked(path: &Path, readonly: &[PathBuf]) -> bool {
        readonly.iter().any(|dir| dir.canonicalize().is_ok_and(|dir| path.starts_with(dir)))
    }

    /// Every note under `root`, hidden folders (`.obsidian`, `.trash`) and
    /// secret-looking names left out, sorted by path; true when cut.
    pub fn list(root: &Path, readonly: &[PathBuf]) -> std::io::Result<(Vec<Note>, bool)> {
        let root = root.canonicalize()?;
        let mut notes = Vec::new();
        let mut folders = vec![root.clone()];
        while let Some(folder) = folders.pop() {
            for entry in std::fs::read_dir(&folder)?.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.starts_with('.') || secret_like(&name) {
                    continue;
                }
                let Ok(kind) = entry.file_type() else { continue };
                let path = entry.path();
                if kind.is_dir() {
                    folders.push(path);
                } else if kind.is_file() && is_note(&path) {
                    if notes.len() == MAX_NOTES {
                        notes.sort_by(|a: &Note, b: &Note| a.path.cmp(&b.path));
                        return Ok((notes, true));
                    }
                    let rel = path.strip_prefix(&root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
                    let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                    notes.push(Note { readonly: locked(&path, readonly), path: rel, size });
                }
            }
        }
        notes.sort_by(|a, b| a.path.cmp(&b.path));
        Ok((notes, false))
    }

    fn open(root: &Path, rel: &str) -> Result<PathBuf, Refusal> {
        let path = resolve(root, rel)?;
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        if secret_like(&name) {
            return Err(Refused::Secret.into());
        }
        if !path.is_file() {
            return Err(Refused::NotAFile.into());
        }
        if !is_note(&path) {
            return Err(Refusal::NotANote);
        }
        Ok(path)
    }

    pub fn read(root: &Path, rel: &str, readonly: &[PathBuf]) -> Result<Text, Refusal> {
        let path = open(root, rel)?;
        let bytes = std::fs::read(&path).map_err(|err| Refusal::Io(err.to_string()))?;
        if bytes.len() > MAX_BYTES {
            return Err(Refusal::TooBig);
        }
        Ok(Text {
            path: rel.trim_start_matches("./").to_string(),
            version: version(&bytes),
            text: String::from_utf8_lossy(&bytes).into_owned(),
            readonly: locked(&path, readonly),
        })
    }

    /// Replaces a note's text if it is still at `expected`; returns the new version.
    pub fn write(root: &Path, rel: &str, text: &str, expected: &str, readonly: &[PathBuf]) -> Result<String, Refusal> {
        let path = open(root, rel)?;
        if locked(&path, readonly) {
            return Err(Refusal::ReadOnly);
        }
        if text.len() > MAX_BYTES {
            return Err(Refusal::TooBig);
        }
        let now = std::fs::read(&path).map_err(|err| Refusal::Io(err.to_string()))?;
        let current = version(&now);
        if current != expected {
            return Err(Refusal::Changed(current));
        }
        // Atomic: a reader sees the old note or the new one, never half.
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let staged = path.with_file_name(format!(".{name}.pitwall-{}", std::process::id()));
        let written = std::fs::File::create(&staged)
            .and_then(|mut file| file.write_all(text.as_bytes()).and_then(|()| file.sync_all()))
            .and_then(|()| std::fs::rename(&staged, &path));
        if let Err(err) = written {
            let _ = std::fs::remove_file(&staged);
            return Err(Refusal::Io(err.to_string()));
        }
        Ok(version(text.as_bytes()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_stay_inside_the_root() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("project");
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/main.rs"), "fn main() {}\n").unwrap();
        std::fs::write(dir.path().join("outside.txt"), "no").unwrap();
        std::os::unix::fs::symlink(dir.path().join("outside.txt"), root.join("link")).unwrap();

        assert!(resolve(&root, "src/main.rs").unwrap().ends_with("src/main.rs"));
        assert!(resolve(&root, "").unwrap().ends_with("project"));
        assert!(resolve(&root, "./src").is_ok());
        assert_eq!(resolve(&root, "../outside.txt"), Err(Refused::Outside));
        assert_eq!(resolve(&root, "src/../../outside.txt"), Err(Refused::Outside));
        assert_eq!(resolve(&root, "/etc/passwd"), Err(Refused::Outside));
        assert_eq!(resolve(&root, "link"), Err(Refused::Outside), "a symlink out of the root");
        assert_eq!(resolve(&root, "nope.rs"), Err(Refused::Missing));
    }

    #[test]
    fn secrets_are_listed_but_not_read() {
        for name in [".env", ".env.local", "id_ed25519", "server.pem", "agents.yaml", "API.KEY", "credentials.json"] {
            assert!(secret_like(name), "{name}");
        }
        for name in ["main.rs", "env.ts", "keys.md", "README.md", "package.json"] {
            assert!(!secret_like(name), "{name}");
        }
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(".env"), "TOKEN=x").unwrap();
        std::fs::write(dir.path().join("a.txt"), "salam").unwrap();
        std::fs::create_dir(dir.path().join("Zed")).unwrap();
        std::fs::create_dir(dir.path().join(".git")).unwrap();
        let listing = list(dir.path()).unwrap();
        let names: Vec<&str> = listing.entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, ["Zed", ".env", "a.txt"], "folders first, .git left out");
        assert!(listing.entries[1].secret);
        assert_eq!(read(&dir.path().join(".env")).unwrap_err(), Refused::Secret);
        assert_eq!(read(&dir.path().join("a.txt")).unwrap().text, "salam");
        assert_eq!(read(dir.path()).unwrap_err(), Refused::NotAFile);
    }

    #[test]
    fn big_and_binary_files() {
        let dir = tempfile::tempdir().unwrap();
        let big = dir.path().join("big.txt");
        std::fs::write(&big, "x".repeat(MAX_READ as usize + 10)).unwrap();
        let text = read(&big).unwrap();
        assert!(text.truncated);
        assert_eq!(text.text.len(), MAX_READ as usize);
        let bin = dir.path().join("a.bin");
        std::fs::write(&bin, [1u8, 0, 2, 3]).unwrap();
        let text = read(&bin).unwrap();
        assert!(text.binary && text.text.is_empty());
    }
}
