//! The GitHub panel's questions (D-023, D-025): which `gh api` calls each
//! makes, and which fields of their answers leave the person's computer. The
//! token stays in their own `gh` login; only these GET calls are made, and
//! the panel gets only the fields picked here. Signing in is
//! [`crate::github_login`].

use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

/// What the panel asks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "q", rename_all = "snake_case")]
pub enum Query {
    /// Who is signed in, and their repos, the most recently pushed first.
    Repos,
    /// One repo (`owner/name`): itself, its last commits, its open pull
    /// requests and its last CI runs.
    Repo { repo: String },
    /// Start `gh auth login`, or join the one under way: the code to type on
    /// github.com (D-025).
    Login,
    /// How that sign-in stands.
    LoginState,
}

/// The most repos listed.
pub const MAX_REPOS: usize = 100;
/// Commits, pull requests and CI runs shown for a repo.
pub const COMMITS: usize = 5;
pub const PULLS: usize = 10;
pub const RUNS: usize = 5;
/// How long one `gh` call may take.
pub const CALL_WAIT: Duration = Duration::from_secs(20);
/// The most of one call's output that is read.
const MAX_OUTPUT: u64 = 8 << 20;

/// Whether `repo` is `owner/name` as GitHub names them.
pub fn valid_name(repo: &str) -> Result<(), String> {
    let bad = || Err(format!("«{repo}» owner/name deyil (məs. Kadimoff/pitwall)"));
    let Some((owner, name)) = repo.split_once('/') else { return bad() };
    let owner_ok = (1..=39).contains(&owner.len()) && !owner.starts_with('-') && owner.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    let name_ok = (1..=100).contains(&name.len()) && name != "." && name != ".." && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    if owner_ok && name_ok { Ok(()) } else { bad() }
}

/// The `gh` calls a query makes, each as the arguments after `gh`. All
/// are GETs of fixed paths; a repo is checked before it is put in one.
pub fn calls(query: &Query) -> Result<Vec<Vec<String>>, String> {
    let get = |path: String| vec!["api".to_string(), "--method".into(), "GET".into(), path];
    Ok(match query {
        Query::Repos => vec![
            get("user".into()),
            get(format!("user/repos?per_page={MAX_REPOS}&sort=pushed&affiliation=owner,collaborator,organization_member")),
        ],
        Query::Repo { repo } => {
            valid_name(repo)?;
            vec![
                get(format!("repos/{repo}")),
                get(format!("repos/{repo}/commits?per_page={COMMITS}")),
                get(format!("repos/{repo}/pulls?state=open&per_page={PULLS}")),
                get(format!("repos/{repo}/actions/runs?per_page={RUNS}")),
            ]
        }
        Query::Login | Query::LoginState => return Err("a sign-in is not an API call".into()),
    })
}

/// What [`explain`] says when nobody is signed in to `gh`.
const SIGNED_OUT: &str = "gh-da GitHub girişi yoxdur: GitHub panelində «GitHub-a qoşul» düyməsini bas";

/// The answer on a computer without `gh`: the repo list says so
/// (`no_gh`, and the computer's `os`, for the panel to say how to install it).
pub fn without_gh(query: &Query) -> Result<Value, String> {
    match query {
        Query::Repos => Ok(json!({ "login": null, "name": null, "repos": [], "missing": [], "no_gh": true, "os": std::env::consts::OS })),
        Query::LoginState => Ok(crate::github_login::state()),
        _ => Err("bu kompüterdə gh yoxdur: GitHub CLI-ı quraşdır (cli.github.com)".into()),
    }
}

/// The panel's answer from the calls' outputs, in the order of [`calls`].
/// The first call must have answered; a later one that did not leaves its
/// list empty and is named in `missing`.
pub fn answer(query: &Query, outputs: Vec<Result<Value, String>>) -> Result<Value, String> {
    let mut outputs = outputs.into_iter();
    let first = match outputs.next().ok_or("gh did not answer")? {
        Err(why) if why == SIGNED_OUT && *query == Query::Repos => {
            return Ok(json!({ "login": null, "name": null, "repos": [], "missing": [], "signed_out": true }));
        }
        first => first?,
    };
    let rest: Vec<Result<Value, String>> = outputs.collect();
    let list = |i: usize| rest.get(i).and_then(|r| r.as_ref().ok());
    let missing = |names: &[&str]| -> Vec<String> {
        names.iter().enumerate().filter(|(i, _)| list(*i).is_none()).map(|(_, n)| n.to_string()).collect()
    };
    match query {
        Query::Repos => {
            let repos: Vec<Value> = list(0).and_then(Value::as_array).map(|a| a.iter().take(MAX_REPOS).map(repo).collect()).unwrap_or_default();
            Ok(json!({
                "login": text(&first, "login", 100),
                "name": text(&first, "name", 100),
                "repos": repos,
                "missing": missing(&["repos"]),
            }))
        }
        Query::Repo { .. } => {
            let commits: Vec<Value> = list(0).and_then(Value::as_array).map(|a| a.iter().take(COMMITS).map(commit).collect()).unwrap_or_default();
            let pulls: Vec<Value> = list(1).and_then(Value::as_array).map(|a| a.iter().take(PULLS).map(pull).collect()).unwrap_or_default();
            let runs: Vec<Value> = list(2)
                .and_then(|v| v.get("workflow_runs"))
                .and_then(Value::as_array)
                .map(|a| a.iter().take(RUNS).map(ci_run).collect())
                .unwrap_or_default();
            Ok(json!({ "repo": repo(&first), "commits": commits, "pulls": pulls, "runs": runs, "missing": missing(&["commits", "pulls", "runs"]) }))
        }
        Query::Login | Query::LoginState => Err("a sign-in is not an API call".into()),
    }
}

/// What `gh` said when it failed, as a person can act on it.
pub fn explain(stderr: &str) -> String {
    let lower = stderr.to_ascii_lowercase();
    if lower.contains("gh auth login") || lower.contains("not logged") || lower.contains("http 401") || lower.contains("bad credentials") {
        SIGNED_OUT.into()
    } else if lower.contains("http 404") || lower.contains("not found") {
        "GitHub bunu tapmadı: repo yoxdur və ya girişin ona çatmır".into()
    } else if lower.contains("rate limit") {
        "GitHub sorğu həddi doldu: bir az sonra yenə yoxla".into()
    } else {
        let line = stderr.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("no message");
        format!("gh: {}", cut(line, 300))
    }
}

/// Runs a query with `gh` at `program`: its calls side by side, each with
/// [`CALL_WAIT`]; or a sign-in ([`crate::github_login`]). Blocking.
pub fn run(program: &Path, query: &Query) -> Result<Value, String> {
    match query {
        Query::Login => return crate::github_login::start(program),
        Query::LoginState => return Ok(crate::github_login::state()),
        Query::Repos | Query::Repo { .. } => {}
    }
    let calls = calls(query)?;
    let outputs: Vec<Result<Value, String>> = std::thread::scope(|scope| {
        let handles: Vec<_> = calls.iter().map(|args| scope.spawn(move || call(program, args))).collect();
        handles.into_iter().map(|h| h.join().unwrap_or_else(|_| Err("gh call failed".into()))).collect()
    });
    answer(query, outputs)
}

/// One `gh` call: its output as JSON, or what went wrong.
fn call(program: &Path, args: &[String]) -> Result<Value, String> {
    let mut child = Command::new(program)
        .args(args)
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("NO_COLOR", "1")
        .env("GH_PAGER", "")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| format!("gh işə düşmədi: {err}"))?;
    let mut stdout = child.stdout.take().ok_or("no gh output")?;
    let mut stderr = child.stderr.take().ok_or("no gh output")?;
    let out = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = (&mut stdout).take(MAX_OUTPUT).read_to_end(&mut buf);
        buf
    });
    let err = std::thread::spawn(move || {
        let mut buf = String::new();
        let _ = (&mut stderr).take(64 << 10).read_to_string(&mut buf);
        buf
    });
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if start.elapsed() > CALL_WAIT => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("gh {} saniyədə cavab vermədi", CALL_WAIT.as_secs()));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(25)),
            Err(err) => return Err(format!("gh: {err}")),
        }
    };
    let out = out.join().unwrap_or_default();
    let err = err.join().unwrap_or_default();
    if !status.success() {
        return Err(explain(&err));
    }
    serde_json::from_slice(&out).map_err(|_| "gh JSON qaytarmadı".to_string())
}

fn cut(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text.to_string(),
    }
}

/// A string field, cut to `max` characters; null if it is not a string.
fn text(value: &Value, key: &str, max: usize) -> Value {
    value.get(key).and_then(Value::as_str).map_or(Value::Null, |s| Value::String(cut(s, max)))
}

fn flag(value: &Value, key: &str) -> Value {
    Value::Bool(value.get(key).and_then(Value::as_bool).unwrap_or(false))
}

fn at<'a>(value: &'a Value, path: &[&str]) -> &'a Value {
    path.iter().fold(value, |v, key| v.get(key).unwrap_or(&Value::Null))
}

/// Only GitHub's own pages are linked.
fn link(value: &Value) -> Value {
    match value.get("html_url").and_then(Value::as_str) {
        Some(url) if url.starts_with("https://github.com/") && url.len() <= 300 => Value::String(url.into()),
        _ => Value::Null,
    }
}

fn repo(value: &Value) -> Value {
    let mut out = Map::new();
    out.insert("full_name".into(), text(value, "full_name", 140));
    out.insert("private".into(), flag(value, "private"));
    out.insert("archived".into(), flag(value, "archived"));
    out.insert("fork".into(), flag(value, "fork"));
    out.insert("description".into(), text(value, "description", 300));
    out.insert("default_branch".into(), text(value, "default_branch", 100));
    out.insert("pushed_at".into(), text(value, "pushed_at", 40));
    out.insert("html_url".into(), link(value));
    Value::Object(out)
}

fn commit(value: &Value) -> Value {
    let sha = value.get("sha").and_then(Value::as_str).unwrap_or_default();
    let message = at(value, &["commit", "message"]).as_str().unwrap_or_default();
    let author = at(value, &["author", "login"]).as_str().or_else(|| at(value, &["commit", "author", "name"]).as_str()).unwrap_or_default();
    json!({
        "sha": cut(sha, 7).trim_end_matches('…'),
        "message": cut(message.lines().next().unwrap_or_default(), 200),
        "author": cut(author, 100),
        "date": text(at(value, &["commit", "author"]), "date", 40),
        "html_url": link(value),
    })
}

fn pull(value: &Value) -> Value {
    json!({
        "number": value.get("number").and_then(Value::as_u64),
        "title": text(value, "title", 200),
        "author": text(at(value, &["user"]), "login", 100),
        "branch": text(at(value, &["head"]), "ref", 200),
        "draft": flag(value, "draft"),
        "updated_at": text(value, "updated_at", 40),
        "html_url": link(value),
    })
}

fn ci_run(value: &Value) -> Value {
    json!({
        "name": text(value, "name", 120),
        "status": text(value, "status", 40),
        "conclusion": text(value, "conclusion", 40),
        "branch": text(value, "head_branch", 200),
        "event": text(value, "event", 40),
        "created_at": text(value, "created_at", 40),
        "html_url": link(value),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_owner_slash_name_is_a_repo() {
        for good in ["Kadimoff/pitwall", "a/b", "org-1/my.repo_x", "x/.github"] {
            assert!(valid_name(good).is_ok(), "{good}");
        }
        for bad in ["", "pitwall", "a/b/c", "-a/b", "a/..", "a/.", "a b/c", "a/b?x=1", "../etc", "a/b#", "a/b%2f"] {
            assert!(valid_name(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_calls_are_fixed_gets() {
        let repos = calls(&Query::Repos).unwrap();
        assert_eq!(repos[0], ["api", "--method", "GET", "user"]);
        assert!(repos[1][3].starts_with("user/repos?per_page=100&sort=pushed"));
        let one = calls(&Query::Repo { repo: "Kadimoff/pitwall".into() }).unwrap();
        assert_eq!(one.len(), 4);
        assert!(one.iter().all(|args| args[..3] == ["api", "--method", "GET"]));
        assert_eq!(one[3][3], "repos/Kadimoff/pitwall/actions/runs?per_page=5");
        assert!(calls(&Query::Repo { repo: "a/b/../../user".into() }).is_err());
        assert!(calls(&Query::Repo { repo: "a/b?x".into() }).is_err());
    }

    #[test]
    fn only_the_shown_fields_leave_the_computer() {
        let user = json!({ "login": "Kadimoff", "name": "Gadim", "email": "secret@example.com", "plan": { "name": "pro" } });
        let repos = json!([{
            "full_name": "Kadimoff/pitwall", "private": true, "description": "board", "default_branch": "main",
            "pushed_at": "2026-12-19T12:00:00Z", "html_url": "https://github.com/Kadimoff/pitwall",
            "clone_url": "https://x-access-token:SECRET@github.com/Kadimoff/pitwall.git", "permissions": { "admin": true }
        }]);
        let got = answer(&Query::Repos, vec![Ok(user), Ok(repos)]).unwrap();
        assert_eq!(got["login"], "Kadimoff");
        assert_eq!(got["repos"][0]["full_name"], "Kadimoff/pitwall");
        assert_eq!(got["repos"][0]["private"], true);
        let text = got.to_string();
        assert!(!text.contains("SECRET") && !text.contains("secret@") && !text.contains("permissions") && !text.contains("clone_url"), "{text}");
        assert_eq!(got["missing"], json!([]));
    }

    #[test]
    fn a_repo_shows_commits_pulls_and_runs_and_names_what_did_not_answer() {
        let repo = json!({ "full_name": "a/b", "private": false, "default_branch": "main", "html_url": "https://github.com/a/b" });
        let commits = json!([{ "sha": "be61c79abcdef", "html_url": "https://github.com/a/b/commit/be61c79", "author": { "login": "k4" },
            "commit": { "message": "Version 0.1.3\n\nlong body", "author": { "name": "Gadim", "date": "2026-12-19T11:30:00Z" } } }]);
        let pulls = json!([{ "number": 7, "title": "Fix", "user": { "login": "omer" }, "head": { "ref": "pitwall/omer/fix" }, "draft": false,
            "html_url": "https://github.com/a/b/pull/7" }]);
        let got = answer(&Query::Repo { repo: "a/b".into() }, vec![Ok(repo), Ok(commits), Ok(pulls), Err("HTTP 404".into())]).unwrap();
        assert_eq!(got["commits"][0], json!({ "sha": "be61c79", "message": "Version 0.1.3", "author": "k4", "date": "2026-12-19T11:30:00Z", "html_url": "https://github.com/a/b/commit/be61c79" }));
        assert_eq!(got["pulls"][0]["branch"], "pitwall/omer/fix");
        assert_eq!(got["runs"], json!([]));
        assert_eq!(got["missing"], json!(["runs"]));
        // The repo itself must answer.
        assert!(answer(&Query::Repo { repo: "a/b".into() }, vec![Err("GitHub bunu tapmadı".into())]).is_err());
    }

    #[test]
    fn a_link_elsewhere_is_dropped() {
        let got = answer(&Query::Repos, vec![Ok(json!({ "login": "k" })), Ok(json!([{ "full_name": "a/b", "html_url": "javascript:alert(1)" }]))]).unwrap();
        assert_eq!(got["repos"][0]["html_url"], Value::Null);
    }

    #[test]
    fn the_repo_list_says_when_nobody_is_signed_in_or_gh_is_missing() {
        let out = || Err(explain("gh: Bad credentials (HTTP 401)"));
        let got = answer(&Query::Repos, vec![out(), out()]).unwrap();
        assert_eq!(got["signed_out"], true);
        assert!(answer(&Query::Repo { repo: "a/b".into() }, vec![out()]).is_err());
        assert_eq!(without_gh(&Query::Repos).unwrap()["no_gh"], true);
        assert!(without_gh(&Query::Login).is_err());
        assert!(calls(&Query::Login).is_err());
    }

    #[test]
    fn gh_failures_say_what_to_do() {
        assert!(explain("To get started with GitHub CLI, please run:  gh auth login").contains("GitHub-a qoşul"));
        assert!(explain("gh: Not Found (HTTP 404)").contains("tapmadı"));
        assert!(explain("API rate limit exceeded").contains("həddi"));
        assert_eq!(explain("\n  something odd\n"), "gh: something odd");
    }
}
