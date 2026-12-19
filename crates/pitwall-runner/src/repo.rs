//! A repo card's git state (D-024, T-196): the member's own clone of a
//! workspace's repo, as [`crate::changes`] reads a card's folder, plus its
//! last commits whatever its upstream says.
//!
//! The server sends the folder the member set for the repo on the board, so
//! the runner only checks that it is an absolute folder before git reads it.

use std::path::Path;

use pitwall_proto::Answer;
use serde_json::{Value, json};

use crate::worktree::Git;

/// The last commits a repo card lists.
pub const RECENT: usize = 5;

/// The answer to [`pitwall_proto::Ask::Repo`]. Blocking: runs git.
pub fn answer(git: Result<Git, String>, root: &str) -> Answer {
    match git.and_then(|git| state(&git, root)) {
        Ok(value) => Answer::Value { value },
        Err(message) => Answer::Error { message },
    }
}

/// `root`'s changes ([`crate::changes::Changes`]) with `recent`: its last commits.
pub fn state(git: &Git, root: &str) -> Result<Value, String> {
    let folder = Path::new(root);
    if root.is_empty() || !folder.is_absolute() {
        return Err(format!("{root:?} is not an absolute path"));
    }
    if !folder.is_dir() {
        return Err(format!("{}: no such folder on this computer", crate::fs::shown(folder)));
    }
    let changes = crate::changes::changes(git, folder)?;
    let recent = if changes.head.is_some() { recent(git, folder)? } else { Vec::new() };
    let mut value = serde_json::to_value(changes).map_err(|err| err.to_string())?;
    value["recent"] = Value::Array(recent);
    Ok(value)
}

/// The last [`RECENT`] commits of `HEAD`: `{hash, subject, author, at_ms}`.
fn recent(git: &Git, folder: &Path) -> Result<Vec<Value>, String> {
    let out = git.raw(folder, &["log", "--no-color", &format!("-n{RECENT}"), "--format=%h%x1f%an%x1f%at%x1f%s%x1e", "HEAD"])?;
    Ok(out
        .split('\x1e')
        .filter_map(|record| {
            let mut parts = record.trim_start_matches('\n').splitn(4, '\x1f');
            let (hash, author, at, subject) = (parts.next()?, parts.next()?, parts.next()?, parts.next()?);
            (!hash.is_empty()).then(|| json!({ "hash": hash, "subject": subject.trim_end(), "author": author, "at_ms": at.trim().parse::<u64>().unwrap_or(0) * 1000 }))
        })
        .collect())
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
