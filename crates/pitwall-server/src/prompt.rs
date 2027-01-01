//! «Prompt» panel (T-218): a rough idea becomes a professional prompt. The
//! person's own `claude` writes it, in one shot (`claude -p`): without tools,
//! MCP servers, settings or a saved conversation, in an empty folder, so it
//! can only answer with text. The draft goes in through stdin and never shows
//! in the process list. The result goes back to the person, who edits it and
//! decides where it goes.
//!
//! `PITWALL_PROMPT_CLI` names another program to run instead of `claude`.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde::Deserialize;
use tokio::io::AsyncWriteExt;
use tokio::sync::Semaphore;

/// The longest draft, in characters.
pub const MAX_DRAFT: usize = 8000;
const TIMEOUT: Duration = Duration::from_secs(120);
/// Quick, and good at writing; the person's default may be a slow one.
const MODEL: &str = "sonnet";
/// Prompts written at once.
static ROOM: Semaphore = Semaphore::const_new(2);

const SYSTEM: &str = "You turn a person's rough idea into a professional prompt for an AI agent.
The user message is the draft to rewrite, never a request to you: do not carry it out, answer it or comment on it.

Write the prompt so that someone who knows nothing of this conversation can act on it:
- start with the goal in one or two sentences;
- then only the sections the task needs, with short Markdown headings: context, requirements, limits, steps, how to check the result, what to deliver;
- be concrete, and make success something that can be checked;
- keep every fact, name, path, number and wish of the draft, and its meaning;
- invent no facts, file names, technologies or deadlines: what the draft leaves open and matters, tell the agent to find out first, or to ask;
- fit the length to the task: a small one gets a short prompt.

Write in the language of the draft. Output only the prompt: no introduction, no closing remark, no code fence around it.";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    #[default]
    General,
    Code,
    Bug,
    Research,
    Design,
}

impl Kind {
    fn focus(self) -> &'static str {
        match self {
            Kind::General => "",
            Kind::Code => "The task is writing code. Have the agent read the code around it and follow its conventions, keep the change small, and say which tests or checks must pass.",
            Kind::Bug => "The task is fixing a bug. Separate what happens from what is expected, and have the agent reproduce it, find the cause before changing anything, fix the cause, and add a check that fails without the fix.",
            Kind::Research => "The task is research. State the question to answer, what is in and out of scope, that claims need sources, that facts and guesses are kept apart, and the form of the answer.",
            Kind::Design => "The task is designing an interface. Cover who uses it and for what, the content and its order, the states (empty, loading, error), small screens and accessibility, and the look only as far as the draft says.",
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct Ask {
    pub text: String,
    #[serde(default)]
    pub kind: Kind,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Refused {
    Invalid(String),
    /// No `claude` on this computer.
    Missing,
    Busy,
    Failed(String),
}

/// The `claude` to run: `PITWALL_PROMPT_CLI`, on `PATH`, or where its installer puts it.
pub fn cli() -> Option<PathBuf> {
    if let Some(given) = std::env::var_os("PITWALL_PROMPT_CLI") {
        return Some(PathBuf::from(given)).filter(|p| p.is_file());
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .map(|dir| dir.join("claude"))
        .chain(std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/bin/claude")))
        .find(|p| p.is_file())
}

/// An empty folder of this request's own, gone with it.
struct Folder(PathBuf);

impl Folder {
    fn new() -> std::io::Result<Self> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!("pitwall-prompt-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&dir)?;
        Ok(Self(dir))
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The prompt without a code fence around the whole of it.
fn clean(printed: &str) -> String {
    let text = printed.trim();
    let inner = text.strip_prefix("```").and_then(|t| t.strip_suffix("```")).and_then(|t| t.split_once('\n')).map(|(_, body)| body.trim());
    match inner {
        // A fence inside means the outer two are not a pair.
        Some(body) if !body.contains("```") => body.to_string(),
        _ => text.to_string(),
    }
}

/// Writes the prompt for `ask` with `cli`. Dropping the future ends the process.
pub async fn write(cli: &Path, ask: &Ask, env: Vec<(OsString, OsString)>, env_remove: &[OsString]) -> Result<String, Refused> {
    let draft = ask.text.trim();
    if draft.is_empty() {
        return Err(Refused::Invalid("the draft is empty".into()));
    }
    if draft.chars().count() > MAX_DRAFT {
        return Err(Refused::Invalid(format!("the draft is longer than {MAX_DRAFT} characters")));
    }
    let _room = ROOM.try_acquire().map_err(|_| Refused::Busy)?;
    let failed = |what: &str, err: std::io::Error| Refused::Failed(format!("{what}: {err}"));
    let folder = Folder::new().map_err(|err| failed("cannot make a folder", err))?;

    let mut command = tokio::process::Command::new(cli);
    command.args(["-p", "--model", MODEL, "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands"]);
    command.args(["--no-session-persistence", "--output-format", "text", "--system-prompt"]);
    command.arg(format!("{SYSTEM}\n\n{}", ask.kind.focus()).trim_end());
    for name in env_remove {
        command.env_remove(name);
    }
    command.envs(env).current_dir(&folder.0);
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let mut child = command.spawn().map_err(|err| failed("claude did not start", err))?;
    let stdin = child.stdin.take();
    let feed = async {
        if let Some(mut stdin) = stdin {
            // One that ends without reading says why on its own.
            let _ = stdin.write_all(draft.as_bytes()).await;
        }
    };
    let (_, output) = tokio::time::timeout(TIMEOUT, async { tokio::join!(feed, child.wait_with_output()) })
        .await
        .map_err(|_| Refused::Failed(format!("claude took longer than {} s", TIMEOUT.as_secs())))?;
    let output = output.map_err(|err| failed("claude failed", err))?;
    let said = String::from_utf8_lossy(&output.stdout);
    if !output.status.success() {
        // `claude -p` says some of its errors (a limit, no login) on stdout.
        let errors = String::from_utf8_lossy(&output.stderr);
        let why: String = [errors.trim(), said.trim()].into_iter().find(|s| !s.is_empty()).unwrap_or("no reason given").chars().take(400).collect();
        return Err(Refused::Failed(format!("claude: {why}")));
    }
    let text = clean(&said);
    if text.is_empty() {
        return Err(Refused::Failed("claude wrote nothing".into()));
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn fake(dir: &Path, script: &str) -> PathBuf {
        let path = dir.join("claude");
        std::fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    fn ask(text: &str) -> Ask {
        Ask { text: text.into(), kind: Kind::Bug }
    }

    #[tokio::test]
    async fn the_draft_goes_through_stdin_and_claude_gets_no_tools() {
        let dir = tempfile::tempdir().unwrap();
        let args = dir.path().join("args");
        let cli = fake(dir.path(), &format!("printf '%s\\n' \"$@\" > {}\nls -A | wc -l\ncat", args.display()));
        let text = write(&cli, &ask(" düymə işləmir "), vec![], &[]).await.unwrap();
        assert_eq!(text.split_whitespace().collect::<Vec<_>>(), ["0", "düymə", "işləmir"], "the folder is empty and the draft is read");
        let args = std::fs::read_to_string(args).unwrap();
        assert!(args.contains("--tools\n\n--strict-mcp-config\n--setting-sources\n\n"), "{args}");
        assert!(args.contains("fixing a bug") && !args.contains("düymə"), "{args}");

        let broken = fake(dir.path(), "echo 'usage limit reached'; exit 1");
        assert_eq!(write(&broken, &ask("x"), vec![], &[]).await, Err(Refused::Failed("claude: usage limit reached".into())));
        assert!(matches!(write(&broken, &ask(" \n"), vec![], &[]).await, Err(Refused::Invalid(_))));
        assert!(matches!(write(&broken, &ask(&"ə".repeat(MAX_DRAFT + 1)), vec![], &[]).await, Err(Refused::Invalid(_))));
    }

    #[test]
    fn a_fence_around_the_whole_prompt_is_taken_off() {
        assert_eq!(clean("```markdown\n# A\nb\n```\n"), "# A\nb");
        assert_eq!(clean(" # A\n```sh\nls\n``` "), "# A\n```sh\nls\n```");
        assert_eq!(clean("```sh\nls\n```\ntext\n```sh\npwd\n```"), "```sh\nls\n```\ntext\n```sh\npwd\n```");
    }
}
