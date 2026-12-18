//! Which agent CLIs this computer has, and where a program is.
//!
//! The server's catalog says how each agent starts; the runner only says
//! which of them it can start ([`Lookup::agents`], sent in `Hello`) and finds
//! the program of a `Start` on its own `PATH`. On Windows a name is tried
//! with each extension in `PATHEXT` that `CreateProcess` can start
//! (`claude` → `claude.cmd`), never bare: npm puts a shell script for Git
//! Bash beside the `.cmd`.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// The built-in catalog's ids and programs (`agents::builtin()` on the server).
pub const BUILTIN: &[(&str, &str)] = &[
    ("claude", "claude"),
    ("agy", "agy"),
    ("codex", "codex"),
    ("gemini", "gemini"),
    ("qwen", "qwen"),
    ("cursor", "cursor-agent"),
    ("opencode", "opencode"),
    ("goose", "goose"),
    ("aider", "aider"),
];

/// Where an installer puts a program, under the home folder, when it does
/// not put it on `PATH` (opencode's install script).
const INSTALL_DIRS: &[(&str, &str)] = &[("opencode", ".opencode/bin")];

/// Extensions `CreateProcess` starts, in `PATHEXT` when it is unset.
const WINDOWS_EXTS: &[&str] = &[".com", ".exe", ".bat", ".cmd"];

/// Finds programs the way this computer's shell would.
#[derive(Debug, Clone)]
pub struct Lookup {
    path: Option<OsString>,
    /// Windows: the extensions to try, lowercase with the dot. Empty on Unix,
    /// where a program is a file with an execute bit.
    exts: Vec<String>,
    home: Option<PathBuf>,
}

impl Lookup {
    /// This process's `PATH` (and `PATHEXT` on Windows) and home folder.
    pub fn from_env() -> Self {
        let exts = if cfg!(windows) { windows_exts(std::env::var("PATHEXT").ok().as_deref()) } else { Vec::new() };
        Self::new(std::env::var_os("PATH"), exts, crate::config::home())
    }

    pub fn new(path: Option<OsString>, exts: Vec<String>, home: Option<PathBuf>) -> Self {
        Self { path, exts, home }
    }

    fn runnable(&self, path: &Path) -> bool {
        let Ok(meta) = std::fs::metadata(path) else { return false };
        if !meta.is_file() {
            return false;
        }
        if !self.exts.is_empty() {
            return true;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            meta.permissions().mode() & 0o111 != 0
        }
        #[cfg(not(unix))]
        true
    }

    /// The names `program` may have on disk: itself on Unix; with each
    /// extension on Windows (itself only if it already has one).
    fn spellings(&self, program: &str) -> Vec<String> {
        if self.exts.is_empty() {
            return vec![program.to_string()];
        }
        let lower = program.to_ascii_lowercase();
        if self.exts.iter().any(|ext| lower.ends_with(ext.as_str())) {
            return vec![program.to_string()];
        }
        self.exts.iter().map(|ext| format!("{program}{ext}")).collect()
    }

    /// Where `program` is: a path is checked as it is; a name is looked up
    /// on `PATH`, then in its installer's folder.
    pub fn find(&self, program: &str) -> Option<PathBuf> {
        if program.is_empty() || program.contains('\0') {
            return None;
        }
        let as_path = Path::new(program);
        if program.contains('/') || program.contains('\\') || as_path.is_absolute() {
            return self.spellings(program).into_iter().map(PathBuf::from).find(|p| self.runnable(p));
        }
        let mut dirs: Vec<PathBuf> = self.path.as_deref().map(|p| std::env::split_paths(p).collect()).unwrap_or_default();
        if let Some(home) = &self.home {
            for (id, dir) in INSTALL_DIRS {
                if BUILTIN.iter().any(|(bid, prog)| bid == id && *prog == program) {
                    dirs.push(home.join(dir));
                }
            }
        }
        let names = self.spellings(program);
        dirs.iter()
            .filter(|dir| dir.is_absolute())
            .flat_map(|dir| names.iter().map(move |name| dir.join(name)))
            .find(|candidate| self.runnable(candidate))
    }

    /// The built-in agents whose program this computer has.
    pub fn agents(&self) -> Vec<String> {
        BUILTIN
            .iter()
            .filter(|(_, program)| self.find(program).is_some())
            .map(|(id, _)| (*id).to_string())
            .collect()
    }
}

/// `PATHEXT`'s extensions that `CreateProcess` can start, in its order.
pub fn windows_exts(pathext: Option<&str>) -> Vec<String> {
    let exts: Vec<String> = pathext
        .unwrap_or_default()
        .split(';')
        .map(|ext| ext.trim().to_ascii_lowercase())
        .filter(|ext| WINDOWS_EXTS.contains(&ext.as_str()))
        .collect();
    if exts.is_empty() { WINDOWS_EXTS.iter().map(|e| (*e).to_string()).collect() } else { exts }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn touch(path: &Path, executable: bool) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, "#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = if executable { 0o755 } else { 0o644 };
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
        }
        #[cfg(not(unix))]
        let _ = executable;
    }

    #[cfg(unix)]
    #[test]
    fn unix_programs_need_the_execute_bit() {
        let dir = tempfile::tempdir().unwrap();
        touch(&dir.path().join("bin/claude"), true);
        touch(&dir.path().join("bin/codex"), false);
        let path = std::env::join_paths([dir.path().join("none"), dir.path().join("bin")]).unwrap();
        let lookup = Lookup::new(Some(path), Vec::new(), None);
        assert_eq!(lookup.find("claude"), Some(dir.path().join("bin/claude")));
        assert_eq!(lookup.find("codex"), None, "not executable");
        assert_eq!(lookup.agents(), ["claude"]);
        let full = dir.path().join("bin/claude");
        assert_eq!(lookup.find(full.to_str().unwrap()), Some(full.clone()));
        assert_eq!(lookup.find(""), None);
    }

    #[test]
    fn windows_names_get_pathext() {
        let dir = tempfile::tempdir().unwrap();
        // npm's three files: a shell script for Git Bash, the .cmd and a .ps1.
        touch(&dir.path().join("npm/claude"), true);
        touch(&dir.path().join("npm/claude.cmd"), false);
        touch(&dir.path().join("npm/claude.ps1"), false);
        touch(&dir.path().join("tools/codex.exe"), false);
        touch(&dir.path().join("npm/agy"), true);
        let path = std::env::join_paths([dir.path().join("tools"), dir.path().join("npm")]).unwrap();
        let exts = windows_exts(Some(".COM;.EXE;.BAT;.CMD;.VBS;.JS;.PS1"));
        assert_eq!(exts, [".com", ".exe", ".bat", ".cmd"]);
        let lookup = Lookup::new(Some(path), exts, None);
        assert_eq!(lookup.find("claude"), Some(dir.path().join("npm/claude.cmd")));
        assert_eq!(lookup.find("claude.cmd"), Some(dir.path().join("npm/claude.cmd")), "a name with its extension");
        assert_eq!(lookup.find("codex"), Some(dir.path().join("tools/codex.exe")));
        assert_eq!(lookup.find("agy"), None, "a bare script does not start on Windows");
        assert_eq!(lookup.agents(), ["claude", "codex"]);
        assert_eq!(windows_exts(None), [".com", ".exe", ".bat", ".cmd"]);
    }

    #[cfg(unix)]
    #[test]
    fn opencode_is_found_in_its_install_folder() {
        let home = tempfile::tempdir().unwrap();
        touch(&home.path().join(".opencode/bin/opencode"), true);
        let lookup = Lookup::new(Some("/nonexistent".into()), Vec::new(), Some(home.path().to_path_buf()));
        assert_eq!(lookup.find("opencode"), Some(home.path().join(".opencode/bin/opencode")));
        assert_eq!(lookup.agents(), ["opencode"]);
    }
}
