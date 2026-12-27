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
//! - a github.com repo is cloned with the member's own `gh` login when there
//!   is one (D-025), so no ssh key is needed ([`ways`]);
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

/// Clones `repo` into `path`; the answer to [`pitwall_proto::Ask::Clone`].
/// With `gh`, a github.com repo is cloned with its login. Blocking: runs git.
pub fn answer(git: Result<Git, String>, gh: Option<&Path>, repo: &str, branch: Option<&str>, path: &str, home: Option<&Path>) -> Answer {
    let gh = gh.filter(|gh| github_name(repo).is_some() && signed_in(gh));
    match clone(git, gh, repo, branch, path, home, CLONE_WAIT) {
        Ok((path, cloned)) => Answer::Value { value: json!({ "path": crate::fs::shown(&path), "cloned": cloned }) },
        Err(message) => Answer::Error { message },
    }
}

/// `Owner/name` of a github.com address (`git@`, `ssh://` or `https://`).
fn github_name(repo: &str) -> Option<&str> {
    let lower = repo.to_ascii_lowercase();
    let start = ["git@github.com:", "ssh://git@github.com/", "https://github.com/", "http://github.com/"].iter().find(|p| lower.starts_with(**p))?.len();
    let name = repo[start..].trim_end_matches('/');
    let name = name.strip_suffix(".git").unwrap_or(name);
    pitwall_proto::github::valid_name(name).ok().map(|()| name)
}

/// Whether `gh` holds a login for github.com. The token it prints is dropped.
fn signed_in(gh: &Path) -> bool {
    std::process::Command::new(gh)
        .args(["auth", "token", "--hostname", "github.com"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

/// One way to reach a repo: its address, and git settings the clone keeps.
#[derive(Debug, PartialEq, Eq)]
struct Way {
    address: String,
    config: Vec<String>,
}

/// The ways to clone `repo`, in order. A github.com repo goes with `gh`'s
/// login first (D-025): an ssh key may be missing, or be another repo's
/// deploy key. Then the address as given, then plain `https` for a public
/// repo. The clone keeps `gh` as its credential helper, so fetch and push
/// work in it too; no token is written into it.
fn ways(repo: &str, gh: Option<&Path>) -> Vec<Way> {
    let given = Way { address: repo.to_string(), config: Vec::new() };
    let Some(name) = github_name(repo) else { return vec![given] };
    let https = format!("https://github.com/{name}.git");
    let mut ways = Vec::new();
    if let Some(gh) = gh {
        let program = crate::fs::shown(gh);
        let program = if cfg!(windows) { program.replace('\\', "/") } else { program };
        let program = program.replace('\'', r"'\''");
        ways.push(Way {
            address: https.clone(),
            config: vec![
                // Empty first: no other helper is asked for this host.
                "credential.https://github.com.helper=".into(),
                format!("credential.https://github.com.helper=!'{program}' auth git-credential"),
            ],
        });
    }
    let ssh = !repo.to_ascii_lowercase().starts_with("http");
    ways.push(given);
    if ssh {
        ways.push(Way { address: https, config: Vec::new() });
    }
    ways
}

/// The folder it cloned into (or found a clone in), and whether it cloned now.
pub fn clone(git: Result<Git, String>, gh: Option<&Path>, repo: &str, branch: Option<&str>, path: &str, home: Option<&Path>, wait: Duration) -> Result<(PathBuf, bool), String> {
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

    let started = Instant::now();
    let mut why = String::new();
    for way in ways(repo, gh) {
        match attempt(&git, &way, branch, &parent, &target, wait.saturating_sub(started.elapsed())) {
            Ok(()) => return Ok((target, true)),
            // The first way's reason is the one to act on.
            Err(Failed::Said(said)) if why.is_empty() => why = said,
            Err(Failed::Said(_)) => {}
            Err(Failed::Late) => return Err(format!("the clone took longer than {} s and was stopped", wait.as_secs())),
        }
    }
    if gh.is_none() && github_name(repo).is_some() {
        why = format!("{why} · Bu kompüterdə GitHub girişi yoxdur: GitHub panelində «GitHub-a qoşul» düyməsini bas, sonra yenə klonla");
    }
    Err(why)
}

enum Failed {
    /// git's reason.
    Said(String),
    /// It ran out of time.
    Late,
}

/// One `git clone`; git removes what it made when it fails.
fn attempt(git: &Git, way: &Way, branch: Option<&str>, parent: &Path, target: &Path, wait: Duration) -> Result<(), Failed> {
    let mut command = git.command(parent);
    command
        .args(["-c", "protocol.ext.allow=never", "clone", "--quiet"])
        .env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes")
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    for setting in &way.config {
        command.args(["-c", setting]);
    }
    if let Some(branch) = branch {
        command.args(["--branch", branch]);
    }
    command.arg("--").arg(&way.address).arg(target);
    let mut child = command.spawn().map_err(|err| Failed::Said(format!("cannot run git: {err}")))?;
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|err| Failed::Said(format!("git: {err}")))? {
            break status;
        }
        if started.elapsed() > wait {
            let _ = child.kill();
            let _ = child.wait();
            return Err(Failed::Late);
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    if status.success() {
        return Ok(());
    }
    let mut said = String::new();
    if let Some(mut stderr) = child.stderr.take() {
        let _ = stderr.read_to_string(&mut said);
    }
    let said: Vec<&str> = said.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with("hint:")).take(3).collect();
    Err(Failed::Said(if said.is_empty() { format!("git clone failed ({status})") } else { said.join(" ") }))
}

/// Two addresses of one repo: the same but for a trailing `/` or `.git`, or
/// the same GitHub repo over ssh, an ssh alias of github (`git@github-work:…`)
/// or https.
fn same_repo(a: &str, b: &str) -> bool {
    let plain = |s: &str| s.trim().trim_end_matches('/').trim_end_matches(".git").to_string();
    let on_github = |s: &str| {
        let rest = s.split_once("://").map_or(s, |(_, rest)| rest);
        let host = rest.split(['/', ':']).next().unwrap_or_default();
        host.rsplit('@').next().unwrap_or_default().to_ascii_lowercase().starts_with("github")
    };
    let name = |s: &str| crate::changes::repo_name(s).filter(|_| on_github(s));
    plain(a) == plain(b) || name(a).is_some_and(|a| Some(a) == name(b))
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
    fn a_github_repo_goes_with_ghs_login_first_then_as_given_then_plain_https() {
        let gh = Path::new("/opt/it's/gh");
        let found = ways("git@github.com:Kadimoff/nervis.git", Some(gh));
        let addresses: Vec<&str> = found.iter().map(|w| w.address.as_str()).collect();
        assert_eq!(addresses, ["https://github.com/Kadimoff/nervis.git", "git@github.com:Kadimoff/nervis.git", "https://github.com/Kadimoff/nervis.git"]);
        assert_eq!(found[0].config, ["credential.https://github.com.helper=", r"credential.https://github.com.helper=!'/opt/it'\''s/gh' auth git-credential"]);
        assert!(found[1].config.is_empty() && found[2].config.is_empty());
        assert_eq!(ways("https://github.com/a/b", None).len(), 1);
        // Another host, or an ssh alias of one's own, is taken as it is.
        for other in ["git@gitlab.com:a/b.git", "git@github-work:a/b.git", "https://github.com.evil.example/a/b", "/srv/a/b.git"] {
            assert_eq!(ways(other, Some(gh)), [Way { address: other.into(), config: Vec::new() }]);
        }
    }

    #[test]
    fn a_clone_over_another_address_of_the_repo_is_the_same_repo() {
        assert!(same_repo("git@github-kadimoff:Kadimoff/nervis.git", "git@github.com:Kadimoff/nervis.git"));
        assert!(same_repo("https://github.com/kadimoff/nervis", "git@github.com:Kadimoff/nervis.git"));
        assert!(!same_repo("https://github.com/Kadimoff/nervis-api", "git@github.com:Kadimoff/nervis.git"));
        assert!(!same_repo("git@gitlab.com:Kadimoff/nervis.git", "git@github.com:Kadimoff/nervis.git"));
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
        let (path, cloned) = clone(git(), None, repo, None, into.to_str().unwrap(), Some(&home), wait).unwrap();
        assert!(cloned && path.join("README.md").exists() && !path.join("dev.txt").exists());
        // Again: the same repo is there, so nothing happens.
        let (_, again) = clone(git(), None, &format!("{repo}/"), None, into.to_str().unwrap(), Some(&home), wait).unwrap();
        assert!(!again);

        let dev = home.join("app-dev");
        std::fs::create_dir(&dev).unwrap();
        let (path, _) = clone(git(), None, repo, Some("dev"), dev.to_str().unwrap(), Some(&home), wait).unwrap();
        assert!(path.join("dev.txt").exists(), "an empty folder takes the clone, on its branch");

        let full = home.join("full");
        std::fs::create_dir(&full).unwrap();
        std::fs::write(full.join("x"), "").unwrap();
        assert!(clone(git(), None, repo, None, full.to_str().unwrap(), Some(&home), wait).unwrap_err().contains("not empty"));
        let other = dir.path().join("elsewhere");
        assert!(clone(git(), None, repo, None, other.to_str().unwrap(), Some(&home), wait).unwrap_err().contains("under the home folder"));
        let escape = format!("{}/../escape", home.display());
        assert!(clone(git(), None, repo, None, &escape, Some(&home), wait).unwrap_err().contains("without . or .."));
        assert!(clone(git(), None, repo, None, "relative/app", Some(&home), wait).is_err());
        assert!(clone(git(), None, "ext::sh -c touch% /tmp/pwned", None, home.join("x").to_str().unwrap(), Some(&home), wait).unwrap_err().contains("not a repository address"));
        assert!(clone(git(), None, repo, Some("-x"), home.join("y").to_str().unwrap(), Some(&home), wait).unwrap_err().contains("not a branch name"));
        let missing = home.join("no").join("such");
        assert!(clone(git(), None, repo, None, missing.to_str().unwrap(), Some(&home), wait).unwrap_err().contains("no such folder"));
        let nowhere = dir.path().join("nothing.git");
        let error = clone(git(), None, nowhere.to_str().unwrap(), None, home.join("z").to_str().unwrap(), Some(&home), wait).unwrap_err();
        assert!(error.contains("does not exist") || error.contains("not appear to be a git repository"), "{error}");
        // A clone of another repo is not taken for this one.
        let another = home.join("app");
        let elsewhere = dir.path().join("x.git");
        assert!(clone(git(), None, elsewhere.to_str().unwrap(), None, another.to_str().unwrap(), Some(&home), wait).unwrap_err().contains("another repo"));
    }
}
