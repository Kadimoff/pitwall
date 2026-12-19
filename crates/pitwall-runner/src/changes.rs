//! What a terminal changed in its folder (D-020, T-171), for the card's
//! «Dəyişikliklər» view: so the team sees what each card's agent did in its
//! own worktree without opening it.
//!
//! - **branch** and **head**: the folder's branch (`None` when detached) and
//!   its short commit (`None` before the first commit);
//! - **base**: the branch it is measured against, and how many commits it is
//!   ahead and behind. That is its upstream when it has one; else, for a
//!   card's worktree, the branch the main worktree is on (the worktree was
//!   made from it); else `origin/HEAD`;
//! - **files**: what is changed and not committed (`git status`), with the
//!   lines added and removed against `HEAD`;
//! - **commits**: its own commits since the base (`base..HEAD`), else its
//!   last ones;
//! - **branch_files**: the files its own commits changed since it left the
//!   base (`base...HEAD`), so the board can tell two cards working on the
//!   same file (D-021, T-188);
//! - **repo**: `owner/name` from its `origin` remote, to match cards of one
//!   project on different computers. Only the name: a remote's address may
//!   hold a token.
//!
//! Only the terminal's own folder is read, so there is no path to check.

use std::path::Path;

use pitwall_proto::Answer;
use serde::Serialize;

use crate::worktree::Git;

/// The most files listed.
pub const MAX_FILES: usize = 300;
/// The most commits listed.
pub const MAX_COMMITS: usize = 20;
/// Commits listed when there is no base to count from.
const RECENT: usize = 10;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Changes {
    /// The repository's top folder.
    pub path: String,
    pub branch: Option<String>,
    pub head: Option<String>,
    pub base: Option<Base>,
    pub files: Vec<File>,
    pub files_truncated: bool,
    pub commits: Vec<Commit>,
    /// `commits` are its own since the base, not just its last ones.
    pub commits_own: bool,
    /// Files its commits changed since the base (`base...HEAD`), from the top folder.
    pub branch_files: Vec<String>,
    pub branch_files_truncated: bool,
    /// `owner/name` of its `origin` remote, lowercase; `None` without one.
    pub repo: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Base {
    pub name: String,
    pub ahead: u64,
    pub behind: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct File {
    /// From the repository's top folder.
    pub path: String,
    /// `added`, `modified`, `deleted`, `renamed`, `untracked` or `conflict`.
    pub status: &'static str,
    /// The change is staged (in the index).
    pub staged: bool,
    /// Lines added and removed against `HEAD`; `None` for binary and untracked files.
    pub added: Option<u64>,
    pub removed: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Commit {
    pub hash: String,
    pub subject: String,
    pub author: String,
    pub at_ms: u64,
}

/// The answer to [`pitwall_proto::Ask::Changes`]. Blocking: runs git.
pub fn answer(git: Result<Git, String>, folder: &Path) -> Answer {
    match git.and_then(|git| changes(&git, folder)) {
        Ok(changes) => match serde_json::to_value(changes) {
            Ok(value) => Answer::Value { value },
            Err(err) => Answer::Error { message: err.to_string() },
        },
        Err(message) => Answer::Error { message },
    }
}

/// What changed in `folder`'s repository.
pub fn changes(git: &Git, folder: &Path) -> Result<Changes, String> {
    let top = git
        .run(folder, &["rev-parse", "--show-toplevel"])
        .map_err(|_| format!("{} is not in a git repository", crate::fs::shown(folder)))?;
    let branch = git.run(folder, &["symbolic-ref", "--short", "-q", "HEAD"]).ok().filter(|b| !b.is_empty());
    let head = git.run(folder, &["rev-parse", "--short", "--verify", "-q", "HEAD"]).ok().filter(|h| !h.is_empty());

    let status = git.raw(folder, &["status", "--porcelain=v1", "-z", "--untracked-files=all"])?;
    let mut files = parse_status(&status);
    if head.is_some() {
        let numstat = git.raw(folder, &["diff", "HEAD", "--numstat", "--no-renames", "-z"]).unwrap_or_default();
        add_lines(&mut files, &numstat);
    }
    let files_truncated = files.len() > MAX_FILES;
    files.truncate(MAX_FILES);

    let base = if head.is_some() { base(git, folder, branch.as_deref()) } else { None };
    let (commits, commits_own) = match (&head, &base) {
        (None, _) => (Vec::new(), false),
        (Some(_), Some(base)) => (log(git, folder, &[format!("-n{MAX_COMMITS}"), format!("{}..HEAD", base.name)])?, true),
        (Some(_), None) => (log(git, folder, &[format!("-n{RECENT}"), "HEAD".into()])?, false),
    };
    let mut branch_files: Vec<String> = match &base {
        Some(base) => git
            .raw(folder, &["diff", "--name-only", "--no-renames", "-z", &format!("{}...HEAD", base.name), "--"])
            .map(|names| names.split('\0').filter(|name| !name.is_empty()).map(str::to_string).collect())
            .unwrap_or_default(),
        None => Vec::new(),
    };
    let branch_files_truncated = branch_files.len() > MAX_FILES;
    branch_files.truncate(MAX_FILES);
    let repo = git.run(folder, &["config", "--get", "remote.origin.url"]).ok().and_then(|url| repo_name(&url));
    Ok(Changes { path: top, branch, head, base, files, files_truncated, commits, commits_own, branch_files, branch_files_truncated, repo })
}

/// `owner/name` of a remote's address, lowercase, without `.git`: the same
/// for `git@github.com:Owner/Name.git`, an ssh alias of it and
/// `https://user:token@github.com/owner/name`. `None` for a local path.
pub fn repo_name(url: &str) -> Option<String> {
    let url = url.trim().trim_end_matches('/');
    let path = match url.split_once("://") {
        Some((_, rest)) => rest.split_once('/')?.1,
        None => url.split_once(':').filter(|(host, _)| !host.contains('/') && host.len() > 1)?.1,
    };
    let mut parts: Vec<&str> = path.trim_end_matches(".git").split('/').filter(|p| !p.is_empty()).collect();
    let name = parts.pop()?;
    let owner = parts.pop()?;
    Some(format!("{owner}/{name}").to_lowercase())
}

/// The branch `folder` is measured against, and how far it is from it.
fn base(git: &Git, folder: &Path, branch: Option<&str>) -> Option<Base> {
    let upstream = || git.run(folder, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]).ok();
    // The first worktree listed is the main one; a card's worktree was made from its branch.
    let main = || {
        let list = git.run(folder, &["worktree", "list", "--porcelain"]).ok()?;
        let first = list.split("\n\n").next()?;
        first.lines().find_map(|line| line.strip_prefix("branch refs/heads/")).map(str::to_string)
    };
    let origin = || git.run(folder, &["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"]).ok();
    let name = [upstream(), main(), origin()]
        .into_iter()
        .flatten()
        .find(|name| !name.is_empty() && Some(name.as_str()) != branch)?;
    let counts = git.run(folder, &["rev-list", "--left-right", "--count", &format!("{name}...HEAD")]).ok()?;
    let (behind, ahead) = counts.split_once(char::is_whitespace)?;
    Some(Base { name, ahead: ahead.trim().parse().ok()?, behind: behind.trim().parse().ok()? })
}

fn log(git: &Git, folder: &Path, range: &[String]) -> Result<Vec<Commit>, String> {
    let mut args = vec!["log".to_string(), "--no-color".into(), "--format=%h%x1f%an%x1f%at%x1f%s%x1e".into()];
    args.extend(range.iter().cloned());
    args.push("--".into());
    Ok(parse_log(&git.raw(folder, &args)?))
}

/// `git status --porcelain=v1 -z`: `XY path\0`, and for a rename or copy
/// `XY new\0old\0`.
pub fn parse_status(text: &str) -> Vec<File> {
    let mut files = Vec::new();
    let mut entries = text.split('\0');
    while let Some(entry) = entries.next() {
        if entry.len() < 4 {
            continue;
        }
        let bytes = entry.as_bytes();
        let (x, y) = (bytes[0], bytes[1]);
        let path = entry[3..].to_string();
        if matches!(x, b'R' | b'C') {
            entries.next(); // where it came from
        }
        let conflict = x == b'U' || y == b'U' || (x == b'A' && y == b'A') || (x == b'D' && y == b'D');
        let status = if conflict {
            "conflict"
        } else if x == b'?' {
            "untracked"
        } else if x == b'!' {
            continue;
        } else {
            match if x != b' ' { x } else { y } {
                b'A' | b'C' => "added",
                b'D' => "deleted",
                b'R' => "renamed",
                _ => "modified",
            }
        };
        let staged = !conflict && !matches!(x, b' ' | b'?');
        files.push(File { path, status, staged, added: None, removed: None });
    }
    files
}

/// Adds `git diff --numstat -z` (`added\tremoved\tpath\0`; `-` for binary) to `files`.
fn add_lines(files: &mut [File], numstat: &str) {
    for record in numstat.split('\0') {
        let mut parts = record.splitn(3, '\t');
        let (Some(added), Some(removed), Some(path)) = (parts.next(), parts.next(), parts.next()) else { continue };
        if let Some(file) = files.iter_mut().find(|file| file.path == path) {
            file.added = added.parse().ok();
            file.removed = removed.parse().ok();
        }
    }
}

/// `git log --format=%h%x1f%an%x1f%at%x1f%s%x1e`.
pub fn parse_log(text: &str) -> Vec<Commit> {
    text.split('\x1e')
        .filter_map(|record| {
            let mut parts = record.trim_start_matches('\n').splitn(4, '\x1f');
            let hash = parts.next().filter(|h| !h.is_empty())?.to_string();
            let author = parts.next()?.to_string();
            let at_ms = parts.next()?.parse::<u64>().ok()? * 1000;
            let subject = parts.next()?.trim_end().to_string();
            Some(Commit { hash, subject, author, at_ms })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::process::Command;

    use super::*;
    use crate::agents::Lookup;

    fn git() -> Git {
        Git::find(&Lookup::from_env()).expect("the tests need git")
    }

    /// Runs git in `dir` as a test author, and checks it worked.
    fn sh(dir: &Path, args: &[&str]) {
        let ok = Command::new("git")
            .current_dir(dir)
            .args(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false"])
            .args(args)
            .env_remove("GIT_DIR")
            .env_remove("GIT_WORK_TREE")
            .env_remove("GIT_INDEX_FILE")
            .output()
            .unwrap();
        assert!(ok.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&ok.stderr));
    }

    fn write(path: PathBuf, text: &str) {
        std::fs::write(path, text).unwrap();
    }

    #[test]
    fn a_cards_worktree_shows_its_branch_distance_files_and_own_commits() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("layihe");
        std::fs::create_dir(&repo).unwrap();
        sh(&repo, &["init", "-q"]);
        write(repo.join("README.md"), "salam\n");
        write(repo.join("kohne.txt"), "bir\niki\n");
        sh(&repo, &["add", "."]);
        sh(&repo, &["commit", "-q", "-m", "ilk"]);

        let card = dir.path().join("kart");
        sh(&repo, &["worktree", "add", "-q", "-b", "pitwall/k4/kart", card.to_str().unwrap(), "HEAD"]);
        write(card.join("yeni.rs"), "fn main() {}\n");
        sh(&card, &["add", "yeni.rs"]);
        sh(&card, &["commit", "-q", "-m", "Kart: yeni.rs"]);
        // Not committed: a changed file, a staged one, a deleted one and an untracked one.
        write(card.join("README.md"), "salam\ndunya\nyene\n");
        write(card.join("staged.txt"), "x\n");
        sh(&card, &["add", "staged.txt"]);
        std::fs::remove_file(card.join("kohne.txt")).unwrap();
        std::fs::create_dir(card.join("qovluq")).unwrap();
        write(card.join("qovluq/izsiz.md"), "?\n");

        let changes = changes(&git(), &card).unwrap();
        assert_eq!(changes.path, card.canonicalize().unwrap().to_string_lossy());
        assert_eq!(changes.branch.as_deref(), Some("pitwall/k4/kart"));
        assert_eq!(changes.head.as_ref().map(String::len), Some(7));
        assert_eq!(changes.base, Some(Base { name: "main".into(), ahead: 1, behind: 0 }));
        assert!(changes.commits_own);
        assert_eq!(changes.commits.iter().map(|c| (c.subject.as_str(), c.author.as_str())).collect::<Vec<_>>(), [("Kart: yeni.rs", "Test")]);
        assert!(changes.commits[0].at_ms > 1_700_000_000_000);
        assert_eq!(changes.branch_files, ["yeni.rs"], "what its own commits changed since main");
        assert_eq!(changes.repo, None, "no origin remote");

        type Row<'a> = (&'a str, &'a str, bool, Option<u64>, Option<u64>);
        let mut files: Vec<Row> = changes.files.iter().map(|f| (f.path.as_str(), f.status, f.staged, f.added, f.removed)).collect();
        files.sort();
        assert_eq!(
            files,
            [
                ("README.md", "modified", false, Some(2), Some(0)),
                ("kohne.txt", "deleted", false, Some(0), Some(2)),
                ("qovluq/izsiz.md", "untracked", false, None, None),
                ("staged.txt", "added", true, Some(1), Some(0)),
            ]
        );

        // The main branch moves on: the card is behind it now, and main's file is not the card's.
        write(repo.join("README.md"), "salam\nesas\n");
        sh(&repo, &["commit", "-q", "-am", "esas"]);
        let after = super::changes(&git(), &card).unwrap();
        let base = after.base.unwrap();
        assert_eq!((base.ahead, base.behind), (1, 1));
        assert_eq!(after.branch_files, ["yeni.rs"]);
        sh(&repo, &["remote", "add", "origin", "https://ci:s3cret@github.com/Kadimoff/Layihe.git"]);
        assert_eq!(super::changes(&git(), &card).unwrap().repo.as_deref(), Some("kadimoff/layihe"), "the name only, never the token");

        // The main worktree itself has no base of its own here: its last commits.
        let main = super::changes(&git(), &repo).unwrap();
        assert_eq!(main.branch.as_deref(), Some("main"));
        assert_eq!(main.base, None);
        assert!(!main.commits_own);
        assert_eq!(main.commits.iter().map(|c| c.subject.as_str()).collect::<Vec<_>>(), ["esas", "ilk"]);
    }

    #[test]
    fn a_remotes_name_is_the_same_however_it_is_written() {
        for url in [
            "git@github.com:Kadimoff/nervis.git",
            "git@github-kadimoff:Kadimoff/nervis.git",
            "https://github.com/kadimoff/nervis",
            "https://user:token@github.com/Kadimoff/nervis.git/",
            "ssh://git@github.com:22/Kadimoff/nervis.git",
        ] {
            assert_eq!(repo_name(url).as_deref(), Some("kadimoff/nervis"), "{url}");
        }
        assert_eq!(repo_name("/srv/git/nervis.git"), None, "a local path has no owner");
        assert_eq!(repo_name("C:\\repos\\nervis"), None);
        assert_eq!(repo_name(""), None);
    }

    #[test]
    fn a_folder_without_git_or_commits_says_so() {
        let dir = tempfile::tempdir().unwrap();
        let Answer::Error { message } = answer(Ok(git()), dir.path()) else { panic!("not an error") };
        assert!(message.contains("is not in a git repository"), "{message}");

        sh(dir.path(), &["init", "-q"]);
        write(dir.path().join("a.txt"), "a\n");
        let fresh = changes(&git(), dir.path()).unwrap();
        assert_eq!((fresh.head, fresh.base, fresh.commits.len()), (None, None, 0));
        assert_eq!(fresh.files.iter().map(|f| (f.path.as_str(), f.status)).collect::<Vec<_>>(), [("a.txt", "untracked")]);

        let Answer::Error { message } = answer(Err("git is not installed".into()), dir.path()) else { panic!("not an error") };
        assert!(message.contains("git is not installed"));
    }

    #[test]
    fn status_and_log_lines_are_read() {
        let files = parse_status("R  yeni ad.md\0kohne ad.md\0UU iki.rs\0?? a b.txt\0 M src/x.rs\0MM y.rs\0");
        let got: Vec<(&str, &str, bool)> = files.iter().map(|f| (f.path.as_str(), f.status, f.staged)).collect();
        assert_eq!(
            got,
            [
                ("yeni ad.md", "renamed", true),
                ("iki.rs", "conflict", false),
                ("a b.txt", "untracked", false),
                ("src/x.rs", "modified", false),
                ("y.rs", "modified", true),
            ]
        );
        let commits = parse_log("abc1234\x1fK4\x1f1797660000\x1fBir: iki\x1e\ndef5678\x1fBəşir\x1f1797660060\x1fsubject with \x1f? no\x1e\n");
        assert_eq!(commits.len(), 2);
        assert_eq!((commits[0].hash.as_str(), commits[0].author.as_str(), commits[0].at_ms), ("abc1234", "K4", 1_797_660_000_000));
        assert_eq!(commits[1].subject, "subject with \x1f? no");
    }
}
