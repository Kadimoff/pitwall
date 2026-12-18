//! Variables for agent terminals from `~/.config/nvidia/agent.env`: the API
//! keys and settings a CLI reads from its environment (opencode with NVIDIA's
//! models), kept out of the board, the repo and the vault.
//!
//! The file holds `KEY=VALUE` lines and is read as data: nothing in it is
//! expanded and nothing runs. A line is kept only when a shell would read it
//! as the same literal text:
//!
//! ```text
//! # a comment
//! NVIDIA_API_KEY=nvapi-...
//! export OPENAI_BASE_URL="https://integrate.api.nvidia.com/v1"
//! MODEL_NOTE='no $expansion here'
//! ```
//!
//! Other lines are left out with a warning that names the line, never its
//! text: a value that a shell would expand (`$X`, `` `x` ``, `\`), an
//! unquoted value with spaces or shell characters, or a name that decides how
//! programs run or which terminal this is (`PATH`, `LD_PRELOAD`,
//! `PITWALL_SESSION`, …). A file other users may write is not read at all.
//!
//! The values are secrets. They go to the child's environment and nowhere
//! else: never to a log, the board or a terminal.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// The file, under the home folder.
pub const FILE: &str = ".config/nvidia/agent.env";

/// A larger file is not an env file; it is not read.
const MAX_BYTES: u64 = 64 * 1024;

/// `~/.config/nvidia/agent.env`; `None` without a home folder.
pub fn default_path() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|home| home.is_absolute())
        .map(|home| home.join(FILE))
}

/// Names the file may not set: they decide which programs run and how, who
/// the user is, what the terminal is, and which board terminal this is.
fn reserved(key: &str) -> bool {
    const EXACT: &[&str] = &[
        "PATH", "HOME", "USER", "LOGNAME", "SHELL", "PWD", "OLDPWD", "TERM", "COLORTERM", "IFS", "ENV", "BASH_ENV",
        "SHELLOPTS", "BASHOPTS", "PS4", "PROMPT_COMMAND", "CLAUDECODE",
    ];
    const PREFIXES: &[&str] = &["LD_", "DYLD_", "PITWALL_", "ORCH_", "BASH_FUNC_"];
    EXACT.contains(&key) || PREFIXES.iter().any(|p| key.starts_with(p))
}

fn valid_key(key: &str) -> bool {
    let mut bytes = key.bytes();
    bytes.next().is_some_and(|b| b.is_ascii_alphabetic() || b == b'_')
        && bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

/// The literal text of `raw`, as a shell would read it without expanding
/// anything; `None` when a shell would expand, run or split it.
fn literal(raw: &str) -> Option<&str> {
    if let Some(inner) = raw.strip_prefix('\'') {
        // Single quotes: everything up to the closing quote, as it is.
        let inner = inner.strip_suffix('\'')?;
        return (!inner.contains('\'')).then_some(inner);
    }
    if let Some(inner) = raw.strip_prefix('"') {
        // Double quotes: only text that needs no expansion or escaping.
        let inner = inner.strip_suffix('"')?;
        return (!inner.contains(['"', '\\', '$', '`'])).then_some(inner);
    }
    let plain = raw.chars().all(|c| {
        !c.is_whitespace() && !c.is_control() && !matches!(c, '\'' | '"' | '\\' | '$' | '`' | ';' | '&' | '|' | '<' | '>' | '(' | ')')
    });
    plain.then_some(raw)
}

/// The variables in `text`, in order (a later line for the same name
/// replaces an earlier one), and the numbers of the lines left out.
pub fn parse(text: &str) -> (Vec<(OsString, OsString)>, Vec<usize>) {
    let mut vars: Vec<(String, String)> = Vec::new();
    let mut skipped = Vec::new();
    for (index, line) in text.lines().enumerate() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line
            .strip_prefix("export")
            .filter(|rest| rest.starts_with([' ', '\t']))
            .map_or(line, str::trim_start);
        let kept = line.split_once('=').and_then(|(key, raw)| {
            let value = literal(raw.trim())?;
            (valid_key(key) && !reserved(key) && !value.contains('\0')).then(|| (key.to_string(), value.to_string()))
        });
        match kept {
            Some((key, value)) => {
                vars.retain(|(have, _)| *have != key);
                vars.push((key, value));
            }
            None => skipped.push(index + 1),
        }
    }
    let vars = vars.into_iter().map(|(k, v)| (k.into(), v.into())).collect();
    (vars, skipped)
}

/// The variables in the file at `path`; none when it is missing, too large,
/// or other users may write it. Logs line numbers and counts, never values.
pub async fn load(path: &Path) -> Vec<(OsString, OsString)> {
    let Ok(meta) = tokio::fs::metadata(path).await else {
        return Vec::new();
    };
    if !meta.is_file() || meta.len() > MAX_BYTES {
        tracing::warn!(path = %path.display(), "not a small file; agent terminals start without its variables");
        return Vec::new();
    }
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = meta.permissions().mode();
        if mode & 0o022 != 0 {
            tracing::warn!(
                path = %path.display(),
                "other users may write this file, so agent terminals start without its variables; run `chmod 600` on it"
            );
            return Vec::new();
        }
        if mode & 0o044 != 0 {
            tracing::warn!(path = %path.display(), "other users may read these secrets; run `chmod 600` on the file");
        }
    }
    let Ok(text) = tokio::fs::read_to_string(path).await else {
        tracing::warn!(path = %path.display(), "cannot read the file as text; agent terminals start without its variables");
        return Vec::new();
    };
    let (vars, skipped) = parse(&text);
    if !skipped.is_empty() {
        tracing::warn!(
            path = %path.display(),
            lines = ?skipped,
            "lines left out: not a plain KEY=VALUE, a value a shell would expand, or a reserved name"
        );
    }
    tracing::debug!(count = vars.len(), "variables from agent.env for an agent terminal");
    vars
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pairs(text: &str) -> (Vec<(String, String)>, Vec<usize>) {
        let (vars, skipped) = parse(text);
        let vars = vars
            .into_iter()
            .map(|(k, v)| (k.into_string().unwrap(), v.into_string().unwrap()))
            .collect();
        (vars, skipped)
    }

    #[test]
    fn plain_lines_are_kept_as_they_are() {
        let text = "# keys\n\
                    \n\
                    NVIDIA_API_KEY=nvapi-abc_123\n\
                    export BASE_URL=\"https://integrate.api.nvidia.com/v1\"\n\
                    \texport  NOTE='no $HOME or `x` here'\n\
                    EMPTY=\n\
                    SPACED = 'a b'\r\n\
                    URL_WITH_HASH=http://x/#frag\n";
        let (vars, skipped) = pairs(text);
        assert_eq!(
            vars,
            [
                ("NVIDIA_API_KEY", "nvapi-abc_123"),
                ("BASE_URL", "https://integrate.api.nvidia.com/v1"),
                ("NOTE", "no $HOME or `x` here"),
                ("EMPTY", ""),
                ("URL_WITH_HASH", "http://x/#frag"),
            ]
            .map(|(k, v)| (k.to_string(), v.to_string()))
        );
        assert_eq!(skipped, [7], "a name with spaces around `=` is not a shell assignment");
    }

    #[test]
    fn what_a_shell_would_expand_or_run_is_left_out() {
        let text = "A=$HOME\n\
                    B=\"$(whoami)\"\n\
                    C=`id`\n\
                    D=two words\n\
                    E=x;rm\n\
                    F='unclosed\n\
                    G=\"back\\slash\"\n\
                    H='it'\"'\"'s'\n\
                    1BAD=x\n\
                    not an assignment\n\
                    export =1\n\
                    OK=1\n";
        let (vars, skipped) = pairs(text);
        assert_eq!(vars, [("OK".to_string(), "1".to_string())]);
        assert_eq!(skipped, (1..=11).collect::<Vec<_>>());
    }

    #[test]
    fn reserved_names_are_left_out_and_the_last_line_wins() {
        let text = "PATH=/evil\nLD_PRELOAD=/evil.so\nPITWALL_SESSION=x\nORCH_SESSION=x\nHOME=/x\nKEY=1\nKEY=2\n";
        let (vars, skipped) = pairs(text);
        assert_eq!(vars, [("KEY".to_string(), "2".to_string())]);
        assert_eq!(skipped, [1, 2, 3, 4, 5]);
    }

    #[tokio::test]
    async fn a_file_others_may_write_is_not_read() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("agent.env");
        assert!(load(&path).await.is_empty(), "no file, no variables");
        std::fs::write(&path, "KEY=secret\n").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(load(&path).await, [("KEY".into(), "secret".into())]);
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o622)).unwrap();
        assert!(load(&path).await.is_empty());
    }
}
