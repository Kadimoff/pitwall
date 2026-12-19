//! `git clone` for a workspace's shared project (D-020, T-167): the server
//! asks ([`Ask::Clone`]) and the runner clones the repo into a folder under
//! the member's home.
//!
//! - `path` is absolute, under the home folder, and either not there yet
//!   (its parent is) or an empty folder;
//! - a folder that already holds a clone of the same repo is answered with
//!   `cloned: false`, so «Klonla» can be pressed twice;
//! - the address and branch are checked ([`valid_repo`], [`valid_branch`]):
//!   no options, no `transport::` (git's `ext::` runs commands), and git runs
//!   with `protocol.ext.allow=never` besides;
//! - git never asks (no terminal, `GIT_TERMINAL_PROMPT=0`, ssh in batch
//!   mode): a repo that needs a password fails with git's message; it stops
//!   after [`CLONE_WAIT`].

use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use pitwall_proto::{Answer, valid_branch, valid_repo};
use serde_json::json;

use crate::worktree::Git;

/// The longest a clone may take.
pub const CLONE_WAIT: Duration = Duration::from_secs(600);

/// Clones `repo` into `path`; the answer to [`pitwall_proto::Ask::Clone`]. Blocking: runs git.
pub fn answer(git: Result<Git, String>, repo: &str, branch: Option<&str>, path: &str, home: Option<&Path>) -> Answer {
    match clone(git, repo, branch, path, home, CLONE_WAIT) {
        Ok((path, cloned)) => Answer::Value { value: json!({ "path": crate::fs::shown(&path), "cloned": cloned }) },
        Err(message) => Answer::Error { message },
    }
}

/// The folder it cloned into (or found a clone in), and whether it cloned now.
pub fn clone(git: Result<Git, String>, repo: &str, branch: Option<&str>, path: &str, home: Option<&Path>, wait: Duration) -> Result<(PathBuf, bool), String> {
    valid_repo(repo)?;
    if let Some(branch) = branch {
        valid_branch(branch)?;
    }
    let git = git?;
    let home = home.ok_or("this computer has no home folder to clone under")?;
    let home = home.canonicalize().map_err(|err| format!("{}: {err}", home.display()))?;
    let target = PathBuf::from(path);
    if !target.is_absolute() || target.components().any(|c| matches!(c, Component::ParentDir | Component::CurDir)) {
        return Err(format!("{path}: give an absolute path without . or .."));
    }
    let name = target.file_name().ok_or_else(|| format!("{path}: no folder name"))?.to_owned();
    let parent = target.parent().ok_or_else(|| format!("{path}: no parent folder"))?;
    let parent = parent.canonicalize().map_err(|_| format!("{}: no such folder; make it first", parent.display()))?;
    if !parent.starts_with(&home) {
        return Err(format!("{path}: clones go under the home folder {}", home.display()));
    }
    let target = parent.join(name);
    if target.exists() {
        if !target.is_dir() {
            return Err(format!("{}: a file is there", target.display()));
        }
        if target.join(".git").exists() {
            return match git.run(&target, &["config", "--get", "remote.origin.url"]) {
                Ok(origin) if same_repo(&origin, repo) => Ok((target, false)),
                Ok(origin) => Err(format!("{} already holds another repo ({origin})", target.display())),
                Err(_) => Err(format!("{} already holds a repo without origin", target.display())),
            };
        }
        let empty = std::fs::read_dir(&target).map_err(|err| format!("{}: {err}", target.display()))?.next().is_none();
        if !empty {
            return Err(format!("{}: the folder is not empty", target.display()));
        }
    }

    let mut command = git.command(&parent);
    command
        .args(["-c", "protocol.ext.allow=never", "clone", "--quiet"])
        .env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes")
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    if let Some(branch) = branch {
        command.args(["--branch", branch]);
    }
    command.arg("--").arg(repo).arg(&target);
    let mut child = command.spawn().map_err(|err| format!("cannot run git: {err}"))?;
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|err| format!("git: {err}"))? {
            break status;
        }
        if started.elapsed() > wait {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("the clone took longer than {} s and was stopped", wait.as_secs()));
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    if status.success() {
        return Ok((target, true));
    }
    let mut said = String::new();
    if let Some(mut stderr) = child.stderr.take() {
        let _ = stderr.read_to_string(&mut said);
    }
    let said: Vec<&str> = said.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with("hint:")).take(3).collect();
    Err(if said.is_empty() { format!("git clone failed ({status})") } else { said.join(" ") })
}

/// Two addresses of one repo: the same but for a trailing `/` or `.git`.
fn same_repo(a: &str, b: &str) -> bool {
    let plain = |s: &str| s.trim().trim_end_matches('/').trim_end_matches(".git").to_string();
    plain(a) == plain(b)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::Lookup;

    fn git() -> Result<Git, String> {
        Git::find(&Lookup::from_env())
    }

    /// A bare repo with one commit on `main` and one on `dev`.
    fn origin(dir: &Path) -> PathBuf {
        let run = |cwd: &Path, args: &[&str]| {
            let ok = std::process::Command::new("git")
                .args(args)
                .current_dir(cwd)
                .env("GIT_AUTHOR_NAME", "t")
                .env("GIT_AUTHOR_EMAIL", "t@t")
                .env("GIT_COMMITTER_NAME", "t")
                .env("GIT_COMMITTER_EMAIL", "t@t")
                .output()
                .unwrap();
            assert!(ok.status.success(), "{args:?}: {}", String::from_utf8_lossy(&ok.stderr));
        };
        let work = dir.join("work");
        std::fs::create_dir(&work).unwrap();
        run(&work, &["init", "-q", "-b", "main"]);
        std::fs::write(work.join("README.md"), "hi\n").unwrap();
        run(&work, &["add", "."]);
        run(&work, &["commit", "-q", "-m", "first"]);
        run(&work, &["checkout", "-q", "-b", "dev"]);
        std::fs::write(work.join("dev.txt"), "dev\n").unwrap();
        run(&work, &["add", "."]);
        run(&work, &["commit", "-q", "-m", "dev"]);
        run(&work, &["checkout", "-q", "main"]);
        let bare = dir.join("origin.git");
        run(dir, &["clone", "-q", "--bare", work.to_str().unwrap(), bare.to_str().unwrap()]);
        bare
    }

    #[test]
    fn a_repo_is_cloned_under_home_once_and_its_branch_is_taken() {
        let dir = tempfile::tempdir().unwrap();
        let repo = origin(dir.path());
        let repo = repo.to_str().unwrap();
        let home = dir.path().join("home");
        std::fs::create_dir(&home).unwrap();
        let wait = Duration::from_secs(60);

        let into = home.join("app");
        let (path, cloned) = clone(git(), repo, None, into.to_str().unwrap(), Some(&home), wait).unwrap();
        assert!(cloned && path.join("README.md").exists() && !path.join("dev.txt").exists());
        // Again: the same repo is there, so nothing happens.
        let (_, again) = clone(git(), &format!("{repo}/"), None, into.to_str().unwrap(), Some(&home), wait).unwrap();
        assert!(!again);

        let dev = home.join("app-dev");
        std::fs::create_dir(&dev).unwrap();
        let (path, _) = clone(git(), repo, Some("dev"), dev.to_str().unwrap(), Some(&home), wait).unwrap();
        assert!(path.join("dev.txt").exists(), "an empty folder takes the clone, on its branch");

        let full = home.join("full");
        std::fs::create_dir(&full).unwrap();
        std::fs::write(full.join("x"), "").unwrap();
        assert!(clone(git(), repo, None, full.to_str().unwrap(), Some(&home), wait).unwrap_err().contains("not empty"));
        let other = dir.path().join("elsewhere");
        assert!(clone(git(), repo, None, other.to_str().unwrap(), Some(&home), wait).unwrap_err().contains("under the home folder"));
        let escape = format!("{}/../escape", home.display());
        assert!(clone(git(), repo, None, &escape, Some(&home), wait).unwrap_err().contains("without . or .."));
        assert!(clone(git(), repo, None, "relative/app", Some(&home), wait).is_err());
        assert!(clone(git(), "ext::sh -c touch% /tmp/pwned", None, home.join("x").to_str().unwrap(), Some(&home), wait).unwrap_err().contains("not a repository address"));
        assert!(clone(git(), repo, Some("-x"), home.join("y").to_str().unwrap(), Some(&home), wait).unwrap_err().contains("not a branch name"));
        let missing = home.join("no").join("such");
        assert!(clone(git(), repo, None, missing.to_str().unwrap(), Some(&home), wait).unwrap_err().contains("no such folder"));
        let nowhere = dir.path().join("nothing.git");
        let error = clone(git(), nowhere.to_str().unwrap(), None, home.join("z").to_str().unwrap(), Some(&home), wait).unwrap_err();
        assert!(error.contains("does not exist") || error.contains("not appear to be a git repository"), "{error}");
        // A clone of another repo is not taken for this one.
        let another = home.join("app");
        let elsewhere = dir.path().join("x.git");
        assert!(clone(git(), elsewhere.to_str().unwrap(), None, another.to_str().unwrap(), Some(&home), wait).unwrap_err().contains("another repo"));
    }
}
