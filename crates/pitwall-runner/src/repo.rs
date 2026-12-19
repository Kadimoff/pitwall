//! A repo card's git state (D-024, T-196): the member's own clone of a
//! workspace's repo. Lighter than a card's changes ([`crate::changes`],
//! T-199): no optional locks, untracked folders folded, no line counts or
//! branch files; with its last commits whatever its upstream says.
//!
//! The server sends the folder the member set for the repo on the board, so
//! the runner only checks that it is an absolute folder before git reads it.

use std::path::Path;

use pitwall_proto::Answer;
use serde_json::{Value, json};

use crate::worktree::Git;

/// The last commits a repo card lists.
pub const RECENT: usize = 5;

/// The most changed files a repo card gets.
pub const MAX_FILES: usize = 300;

/// `git status` for a repo card, light (T-199): it takes no optional lock,
/// so an agent's own git in the same clone never meets an `index.lock` of
/// ours; an untracked folder is one entry, not every file in it.
pub const STATUS: [&str; 5] = ["--no-optional-locks", "status", "--porcelain=v1", "-z", "--untracked-files=normal"];

/// The answer to [`pitwall_proto::Ask::Repo`]. Blocking: runs git.
pub fn answer(git: Result<Git, String>, root: &str) -> Answer {
    match git.and_then(|git| state(&git, root)) {
        Ok(value) => Answer::Value { value },
        Err(message) => Answer::Error { message },
    }
}

/// `root`'s git state, in the shape of [`crate::changes::Changes`] without its
/// line counts and branch files (a card does not show them, and on a big
/// repo they cost), plus `recent`: its last commits.
pub fn state(git: &Git, root: &str) -> Result<Value, String> {
    let folder = Path::new(root);
    if root.is_empty() || !folder.is_absolute() {
        return Err(format!("{root:?} is not an absolute path"));
    }
    if !folder.is_dir() {
        return Err(format!("{}: no such folder on this computer", crate::fs::shown(folder)));
    }
    let top = git
        .run(folder, &["rev-parse", "--show-toplevel"])
        .map_err(|_| format!("{} is not in a git repository", crate::fs::shown(folder)))?;
    let some = |found: Result<String, String>| found.ok().filter(|s| !s.is_empty());
    let branch = some(git.run(folder, &["symbolic-ref", "--short", "-q", "HEAD"]));
    let head = some(git.run(folder, &["rev-parse", "--short", "--verify", "-q", "HEAD"]));
    let mut files = crate::changes::parse_status(&git.raw(folder, &STATUS)?);
    let files_truncated = files.len() > MAX_FILES;
    files.truncate(MAX_FILES);
    let base = head.as_ref().and_then(|_| upstream(git, folder));
    let recent = match head {
        Some(_) => crate::changes::parse_log(&git.raw(folder, &["log", "--no-color", &format!("-n{RECENT}"), "--format=%h%x1f%an%x1f%at%x1f%s%x1e", "HEAD"])?),
        None => Vec::new(),
    };
    let repo = git.run(folder, &["config", "--get", "remote.origin.url"]).ok().and_then(|url| crate::changes::repo_name(&url));
    Ok(json!({
        "path": top,
        "branch": branch,
        "head": head,
        "base": base,
        "files": files,
        "files_truncated": files_truncated,
        "commits": [],
        "commits_own": false,
        "recent": recent,
        "repo": repo,
    }))
}

/// Its upstream, and how many commits it is ahead of it and behind it.
fn upstream(git: &Git, folder: &Path) -> Option<crate::changes::Base> {
    let name = git.run(folder, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]).ok().filter(|n| !n.is_empty())?;
    let counts = git.run(folder, &["rev-list", "--left-right", "--count", &format!("{name}...HEAD")]).ok()?;
    let (behind, ahead) = counts.split_once(char::is_whitespace)?;
    Some(crate::changes::Base { name, ahead: ahead.trim().parse().ok()?, behind: behind.trim().parse().ok()? })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git(dir: &Path, args: &[&str]) {
        let status = Command::new("git")
            .current_dir(dir)
            .args(["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false"])
            .args(args)
            .env("LC_ALL", "C")
            .status()
            .unwrap();
        assert!(status.success(), "git {args:?}");
    }

    fn program() -> Git {
        Git::find(&crate::agents::Lookup::from_env()).expect("git on PATH")
    }

    #[test]
    fn a_clone_tells_its_branch_its_distance_from_upstream_its_changes_and_last_commits() {
        let tmp = tempfile::tempdir().unwrap();
        let origin = tmp.path().join("origin");
        std::fs::create_dir(&origin).unwrap();
        git(&origin, &["init", "-q"]);
        for n in 1..=7 {
            std::fs::write(origin.join("a.txt"), format!("{n}\n")).unwrap();
            git(&origin, &["add", "."]);
            git(&origin, &["commit", "-q", "-m", &format!("commit {n}")]);
        }
        let clone = tmp.path().join("clone");
        git(tmp.path(), &["clone", "-q", origin.to_str().unwrap(), clone.to_str().unwrap()]);
        // One commit of its own, one file changed, and origin one ahead.
        std::fs::write(clone.join("b.txt"), "mine\n").unwrap();
        git(&clone, &["add", "."]);
        git(&clone, &["commit", "-q", "-m", "mine"]);
        std::fs::write(clone.join("a.txt"), "changed\n").unwrap();
        std::fs::write(origin.join("c.txt"), "theirs\n").unwrap();
        git(&origin, &["add", "."]);
        git(&origin, &["commit", "-q", "-m", "theirs"]);
        git(&clone, &["fetch", "-q"]);

        let Answer::Value { value } = answer(Ok(program()), clone.to_str().unwrap()) else { panic!("no value") };
        assert_eq!(value["branch"], "main");
        assert_eq!(value["base"], json!({ "name": "origin/main", "ahead": 1, "behind": 1 }));
        assert_eq!(value["files"][0]["path"], "a.txt");
        assert_eq!(value["files"][0]["status"], "modified");
        let recent: Vec<&str> = value["recent"].as_array().unwrap().iter().map(|c| c["subject"].as_str().unwrap()).collect();
        assert_eq!(recent, ["mine", "commit 7", "commit 6", "commit 5", "commit 4"]);
        assert!(value["recent"][0]["at_ms"].as_u64().unwrap() > 1_600_000_000_000);
        assert_eq!(value["recent"][0]["author"], "T");

        // Light: an untracked folder is one entry, there are no line counts, and no optional lock is taken.
        std::fs::create_dir(clone.join("new")).unwrap();
        for name in ["x.txt", "y.txt", "z.txt"] {
            std::fs::write(clone.join("new").join(name), "x\n").unwrap();
        }
        let Answer::Value { value } = answer(Ok(program()), clone.to_str().unwrap()) else { panic!("no value") };
        let paths: Vec<&str> = value["files"].as_array().unwrap().iter().map(|f| f["path"].as_str().unwrap()).collect();
        assert_eq!(paths, ["a.txt", "new/"]);
        assert!(value["files"][0]["added"].is_null());
        assert!(value.get("branch_files").is_none());
        assert_eq!(STATUS[0], "--no-optional-locks");
    }

    #[test]
    fn only_an_absolute_folder_is_read() {
        let error = |root: &str| match answer(Ok(program()), root) {
            Answer::Error { message } => message,
            other => panic!("{other:?}"),
        };
        assert!(error("").contains("not an absolute path"));
        assert!(error("relative/nervis").contains("not an absolute path"));
        let tmp = tempfile::tempdir().unwrap();
        assert!(error(tmp.path().join("missing").to_str().unwrap()).contains("no such folder"));
        assert!(error(tmp.path().to_str().unwrap()).contains("not in a git repository"));
    }
}
