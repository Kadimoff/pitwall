//! Each agent card in its own git worktree, so agents working in one repo
//! at once do not write over each other (`docs/server-rejimi.md` §9).
//!
//! A `Start` with `worktree: Some("pitwall/<member>/<card>")` opens its
//! terminal in `<repo>/.pitwall/worktrees/<card>`, on that branch:
//!
//! - the branch is made from `HEAD` when it does not exist, else checked out;
//! - a worktree already there on that branch is used again (the same card,
//!   opened again);
//! - `.pitwall/` goes into the repo's `info/exclude` once, so `git status`
//!   in the repo does not list the worktrees;
//! - nothing is removed when the terminal ends: the branch holds the card's work.
//!
//! The runner takes only branches under `pitwall/`, so a server cannot have
//! it check out the member's other branches. `git` is the one on `PATH`
//! (`git.exe` on Windows), run with `std::process::Command`.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::agents::Lookup;

/// Where the worktrees go, under the repo's root: `.pitwall/worktrees`.
pub const DIR: [&str; 2] = [".pitwall", "worktrees"];
/// The line that keeps them out of `git status`.
const EXCLUDE: &str = ".pitwall/";
/// Every branch the runner makes or checks out starts with this.
pub const PREFIX: &str = "pitwall/";

/// The `git` program.
#[derive(Debug, Clone)]
pub struct Git {
    program: PathBuf,
}

impl Git {
    pub fn find(lookup: &Lookup) -> Result<Self, String> {
        lookup
            .find("git")
            .map(|program| Self { program })
            .ok_or_else(|| "git is not installed or not on this computer's PATH; install git, or open the card without its own worktree".into())
    }

    /// git in `dir`, with the runner's own environment kept from pointing it
    /// elsewhere, no prompts and English messages (which `prepare` reads).
    pub(crate) fn command(&self, dir: &Path) -> Command {
        let mut command = Command::new(&self.program);
        command
            .current_dir(dir)
            .env_remove("GIT_DIR")
            .env_remove("GIT_WORK_TREE")
            .env_remove("GIT_INDEX_FILE")
            .env_remove("GIT_COMMON_DIR")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("LC_ALL", "C")
            .stdin(Stdio::null());
        command
    }

    /// Runs git in `dir`; its whole output, or what it said on stderr.
    pub(crate) fn raw<S: AsRef<OsStr>>(&self, dir: &Path, args: &[S]) -> Result<String, String> {
        let output = self.command(dir).args(args).output().map_err(|err| format!("cannot run git: {err}"))?;
        if output.status.success() {
            Ok(String::from_utf8_lossy(&output.stdout).into_owned())
        } else {
            let said = String::from_utf8_lossy(&output.stderr);
            let said: Vec<&str> = said.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with("hint:")).take(3).collect();
            Err(if said.is_empty() { format!("git failed ({})", output.status) } else { said.join(" ") })
        }
    }

    /// Runs git in `dir`; its trimmed output, or what it said on stderr.
    pub(crate) fn run<S: AsRef<OsStr>>(&self, dir: &Path, args: &[S]) -> Result<String, String> {
        let output = self.command(dir).args(args).output().map_err(|err| format!("cannot run git: {err}"))?;
        if output.status.success() {
            Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
        } else {
            let said = String::from_utf8_lossy(&output.stderr);
            let said: Vec<&str> = said.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with("hint:")).take(3).collect();
            Err(if said.is_empty() { format!("git failed ({})", output.status) } else { said.join(" ") })
        }
    }
}

/// The card's part of `branch` (its last segment), after checking the
/// branch is one the runner may use.
pub fn slug(branch: &str) -> Result<&str, String> {
    let bad = |why: &str| format!("worktree branch {branch:?} {why}");
    let rest = branch.strip_prefix(PREFIX).ok_or_else(|| bad(&format!("must start with {PREFIX}")))?;
    if !branch.bytes().all(|b| b.is_ascii_alphanumeric() || b"/._-".contains(&b)) {
        return Err(bad("may hold only letters, digits and / . _ -"));
    }
    let slug = rest.rsplit('/').next().unwrap_or_default();
    if rest.split('/').any(|part| part.is_empty() || part.starts_with('.') || part.ends_with(".lock")) || slug.starts_with('-') {
        return Err(bad("is not a valid branch name"));
    }
    Ok(slug)
}

/// Whether a worktree can be made from `cwd`: it is in a git repository
/// whose HEAD has a commit to branch from. The reason it cannot, if it
/// cannot. Blocking: runs git.
pub fn usable(git: &Git, cwd: &Path) -> Result<(), String> {
    match git.run(cwd, &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]) {
        Ok(_) => Ok(()),
        Err(_) => match git.run(cwd, &["rev-parse", "--git-dir"]) {
            Ok(_) => Err("its repository has no commit yet".into()),
            Err(_) => Err("it is not in a git repository".into()),
        },
    }
}

/// Makes or finds the worktree of `branch` in the repo `cwd` is in; returns
/// the folder to open the terminal in. Blocking: runs git.
pub fn prepare(git: &Git, cwd: &Path, branch: &str) -> Result<PathBuf, String> {
    let slug = slug(branch)?;
    git.run(cwd, &["check-ref-format", "--branch", branch]).map_err(|_| format!("worktree branch {branch:?} is not a valid branch name"))?;

    let common = git.run(cwd, &["rev-parse", "--path-format=absolute", "--git-common-dir"]).map_err(|said| {
        if said.contains("not a git repository") {
            format!("{} is not in a git repository; open the card without its own worktree", cwd.display())
        } else {
            format!("git: {said}")
        }
    })?;
    let common = PathBuf::from(common);
    // The main worktree, also when `cwd` is in another worktree of the repo.
    let root = match common.file_name() {
        Some(name) if name == ".git" => common.parent().map(Path::to_path_buf).ok_or("the repository has no folder")?,
        _ => PathBuf::from(git.run(cwd, &["rev-parse", "--show-toplevel"]).map_err(|said| format!("git: {said}"))?),
    };
    exclude(&common)?;

    let dir = root.join(DIR[0]).join(DIR[1]).join(slug);
    if dir.exists() {
        return reuse(git, &dir, branch);
    }
    // Forget worktrees whose folders were deleted, so this one can be added again.
    let _ = git.run(&root, &["worktree", "prune"]);
    let known = git.run(&root, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")]).is_ok();
    let dir_arg = dir.as_os_str();
    let added = if known {
        git.run(&root, &[OsStr::new("worktree"), OsStr::new("add"), dir_arg, OsStr::new(branch)])
    } else {
        git.run(&root, &[OsStr::new("worktree"), OsStr::new("add"), OsStr::new("-b"), OsStr::new(branch), dir_arg, OsStr::new("HEAD")])
    };
    added.map_err(|said| {
        if said.contains("invalid reference: HEAD") || said.contains("not a valid object name: 'HEAD'") {
            format!("{} has no commits yet; make a first commit, or open the card without its own worktree", root.display())
        } else {
            format!("cannot make the worktree {}: {said}", dir.display())
        }
    })?;
    Ok(dir)
}

/// A folder already at the worktree's place: used again if it is a worktree
/// of this repo on `branch`.
fn reuse(git: &Git, dir: &Path, branch: &str) -> Result<PathBuf, String> {
    let top = git.run(dir, &["rev-parse", "--show-toplevel"]).ok().map(PathBuf::from);
    let same = |a: &Path, b: &Path| matches!((a.canonicalize(), b.canonicalize()), (Ok(a), Ok(b)) if a == b);
    if !top.is_some_and(|top| same(&top, dir)) {
        return Err(format!("{} exists but is not a git worktree; move it away and open the card again", dir.display()));
    }
    match git.run(dir, &["symbolic-ref", "--quiet", "--short", "HEAD"]) {
        Ok(head) if head == branch => Ok(dir.to_path_buf()),
        Ok(head) => Err(format!("{} is the worktree of branch {head}, not {branch}; give the card another name", dir.display())),
        Err(_) => Err(format!("{} is not on a branch (detached HEAD); check out {branch} there", dir.display())),
    }
}

/// Adds `.pitwall/` to the repo's `info/exclude`, once.
fn exclude(common: &Path) -> Result<(), String> {
    let path = common.join("info").join("exclude");
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(err) => return Err(format!("cannot read {}: {err}", path.display())),
    };
    let listed = text.lines().map(str::trim).any(|line| matches!(line, ".pitwall" | ".pitwall/" | "/.pitwall" | "/.pitwall/"));
    if listed {
        return Ok(());
    }
    let mut added = text;
    if !added.is_empty() && !added.ends_with('\n') {
        added.push('\n');
    }
    added.push_str(EXCLUDE);
    added.push('\n');
    let written = path.parent().map_or(Ok(()), std::fs::create_dir_all).and_then(|()| std::fs::write(&path, added));
    written.map_err(|err| format!("cannot write {}: {err}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git() -> Git {
        Git::find(&Lookup::from_env()).expect("the tests need git")
    }

    /// A repo with one commit, in a folder of its own.
    fn repo() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("app");
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/main.rs"), "fn main() {}\n").unwrap();
        let git = git();
        git.run(&root, &["init", "-q"]).unwrap();
        git.run(&root, &["add", "."]).unwrap();
        git.run(&root, &["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-q", "--no-verify", "-m", "init"])
            .unwrap();
        (dir, root)
    }

    fn head(dir: &Path) -> String {
        git().run(dir, &["symbolic-ref", "--short", "HEAD"]).unwrap()
    }

    fn same(a: &Path, b: &Path) -> bool {
        a.canonicalize().unwrap() == b.canonicalize().unwrap()
    }

    fn excluded(root: &Path) -> usize {
        let text = std::fs::read_to_string(root.join(".git/info/exclude")).unwrap_or_default();
        text.lines().filter(|l| l.trim() == EXCLUDE).count()
    }

    #[test]
    fn a_card_gets_its_own_worktree_and_branch() {
        let (_tmp, root) = repo();
        let git = git();
        // Opened from a subfolder: the worktree still goes under the repo's root.
        let dir = prepare(&git, &root.join("src"), "pitwall/besir/backend").unwrap();
        assert!(same(&dir, &root.join(".pitwall/worktrees/backend")), "{}", dir.display());
        assert_eq!(head(&dir), "pitwall/besir/backend");
        assert!(dir.join("src/main.rs").exists(), "the worktree has the repo's files");
        assert_ne!(head(&root), "pitwall/besir/backend", "the repo stays on its own branch");
        assert_eq!(git.run(&root, &["status", "--porcelain"]).unwrap(), "", "git status does not list the worktrees");
        assert_eq!(excluded(&root), 1);
    }

    #[test]
    fn the_same_card_opened_again_uses_its_worktree() {
        let (_tmp, root) = repo();
        let git = git();
        let first = prepare(&git, &root, "pitwall/besir/backend").unwrap();
        std::fs::write(first.join("work.txt"), "kept").unwrap();
        let again = prepare(&git, &root, "pitwall/besir/backend").unwrap();
        assert!(same(&first, &again));
        assert_eq!(std::fs::read_to_string(again.join("work.txt")).unwrap(), "kept", "not made anew");
        let other = prepare(&git, &root, "pitwall/besir/frontend").unwrap();
        assert!(same(&other, &root.join(".pitwall/worktrees/frontend")));
        assert_eq!(excluded(&root), 1, "written once");
        assert_eq!(git.run(&root, &["status", "--porcelain"]).unwrap(), "");
    }

    #[test]
    fn an_existing_branch_is_checked_out() {
        let (_tmp, root) = repo();
        let git = git();
        git.run(&root, &["branch", "pitwall/besir/api"]).unwrap();
        let tip = git.run(&root, &["rev-parse", "pitwall/besir/api"]).unwrap();
        let dir = prepare(&git, &root, "pitwall/besir/api").unwrap();
        assert_eq!(head(&dir), "pitwall/besir/api");
        assert_eq!(git.run(&dir, &["rev-parse", "HEAD"]).unwrap(), tip);
    }

    #[test]
    fn from_inside_a_worktree_the_next_one_goes_beside_it() {
        let (_tmp, root) = repo();
        let git = git();
        let backend = prepare(&git, &root, "pitwall/besir/backend").unwrap();
        let docs = prepare(&git, &backend, "pitwall/besir/docs").unwrap();
        assert!(same(&docs, &root.join(".pitwall/worktrees/docs")), "{}", docs.display());
    }

    #[test]
    fn a_deleted_worktree_is_made_again() {
        let (_tmp, root) = repo();
        let git = git();
        let dir = prepare(&git, &root, "pitwall/besir/backend").unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        let again = prepare(&git, &root, "pitwall/besir/backend").unwrap();
        assert_eq!(head(&again), "pitwall/besir/backend");
    }

    #[test]
    fn a_worktree_needs_a_repository_with_a_commit() {
        let (tmp, root) = repo();
        let git = git();
        assert_eq!(usable(&git, &root.join("src")), Ok(()));

        let plain = tmp.path().join("plain");
        std::fs::create_dir(&plain).unwrap();
        assert_eq!(usable(&git, &plain), Err("it is not in a git repository".into()));

        let fresh = tmp.path().join("fresh");
        std::fs::create_dir(&fresh).unwrap();
        git.run(&fresh, &["init", "-q"]).unwrap();
        assert_eq!(usable(&git, &fresh), Err("its repository has no commit yet".into()));
    }

    #[test]
    fn what_cannot_be_used_is_refused_clearly() {
        let (tmp, root) = repo();
        let git = git();

        let plain = tmp.path().join("plain");
        std::fs::create_dir(&plain).unwrap();
        let err = prepare(&git, &plain, "pitwall/besir/x").unwrap_err();
        assert!(err.contains("is not in a git repository"), "{err}");

        for bad in ["main", "pitwall/", "pitwall/besir/a b", "pitwall/besir/../x", "-x", "pitwall/besir/x.lock", "pitwall/besir/.x", "pitwall//x", "pitwall/besir/-x"] {
            assert!(prepare(&git, &root, bad).is_err(), "{bad}");
        }
        assert_eq!(slug("pitwall/besir/backend"), Ok("backend"));

        let no_git = Lookup::new(Some("/nonexistent".into()), Vec::new(), None);
        assert!(Git::find(&no_git).unwrap_err().contains("git is not installed"));

        // A folder in the way, and a worktree on another branch under the same name.
        std::fs::create_dir_all(root.join(".pitwall/worktrees/taken")).unwrap();
        let err = prepare(&git, &root, "pitwall/besir/taken").unwrap_err();
        assert!(err.contains("not a git worktree"), "{err}");
        prepare(&git, &root, "pitwall/besir/backend").unwrap();
        let err = prepare(&git, &root, "pitwall/omer/backend").unwrap_err();
        assert!(err.contains("is the worktree of branch pitwall/besir/backend"), "{err}");

        let empty = tmp.path().join("empty");
        std::fs::create_dir(&empty).unwrap();
        git.run(&empty, &["init", "-q"]).unwrap();
        let err = prepare(&git, &empty, "pitwall/besir/x").unwrap_err();
        assert!(err.contains("has no commits yet"), "{err}");
    }

    #[test]
    fn exclude_keeps_what_is_there() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("info")).unwrap();
        std::fs::write(dir.path().join("info/exclude"), "# mine\n*.log").unwrap();
        exclude(dir.path()).unwrap();
        exclude(dir.path()).unwrap();
        assert_eq!(std::fs::read_to_string(dir.path().join("info/exclude")).unwrap(), "# mine\n*.log\n.pitwall/\n");
        let bare = tempfile::tempdir().unwrap();
        exclude(bare.path()).unwrap();
        assert_eq!(std::fs::read_to_string(bare.path().join("info/exclude")).unwrap(), ".pitwall/\n");
    }
}
