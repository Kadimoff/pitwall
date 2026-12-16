//! Speech to text for the microphone button where the browser cannot listen
//! (T-106: Firefox and LibreWolf have no speech recognition). The page records
//! the person and sends the audio here; ffmpeg turns it into 16 kHz mono WAV
//! and whisper.cpp's `whisper-cli` reads it, on this machine.
//!
//! Where the tools are, first match wins:
//! - `PITWALL_WHISPER_CLI`, `PITWALL_WHISPER_MODEL`, `PITWALL_FFMPEG`;
//! - `whisper-cli` and `ggml-<model>.bin` in `PITWALL_WHISPER_DIR`, or in
//!   `~/.local/share/pitwall/whisper` (what `scripts/install-whisper.sh` makes);
//! - `ffmpeg` on `PATH`.
//!
//! They are looked for on every request, so installing them needs no restart.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

/// The most audio taken at once: minutes of what browsers record (Opus).
pub const MAX_BYTES: usize = 8 << 20;

/// How long one step (ffmpeg, then whisper) may take.
const STEP_TIMEOUT: Duration = Duration::from_secs(180);

/// Models looked for in the folder, in this order: the one the installer
/// gets by default first, then the better ones, then the quicker ones.
const MODELS: [&str; 6] = ["small", "medium", "large-v3-turbo", "large-v3", "base", "tiny"];

/// The tools one transcription needs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Whisper {
    pub cli: PathBuf,
    pub model: PathBuf,
    pub ffmpeg: PathBuf,
}

impl Whisper {
    /// The model's short name: `ggml-small.bin` → `small`.
    pub fn model_name(&self) -> String {
        let stem = self.model.file_stem().and_then(|s| s.to_str()).unwrap_or("");
        stem.strip_prefix("ggml-").unwrap_or(stem).to_string()
    }
}

/// The tools on this machine, or what is missing, in a sentence for the person.
pub fn find() -> Result<Whisper, String> {
    locate(|name| std::env::var_os(name).map(PathBuf::from), data_dir(), on_path("ffmpeg"))
}

fn locate(var: impl Fn(&str) -> Option<PathBuf>, home_dir: Option<PathBuf>, ffmpeg_on_path: Option<PathBuf>) -> Result<Whisper, String> {
    let install = "run scripts/install-whisper.sh";
    let ffmpeg = match var("PITWALL_FFMPEG") {
        Some(path) if path.is_file() => path,
        Some(path) => return Err(format!("PITWALL_FFMPEG: {} is not a file", path.display())),
        None => ffmpeg_on_path.ok_or("ffmpeg is not installed")?,
    };
    let dir = var("PITWALL_WHISPER_DIR").or(home_dir);
    let place = dir.as_ref().map_or_else(|| "~/.local/share/pitwall/whisper".into(), |d| d.display().to_string());
    let cli = match var("PITWALL_WHISPER_CLI") {
        Some(path) if path.is_file() => path,
        Some(path) => return Err(format!("PITWALL_WHISPER_CLI: {} is not a file", path.display())),
        None => dir.as_ref().map(|d| d.join("whisper-cli")).filter(|p| p.is_file()).ok_or_else(|| format!("no whisper-cli in {place}: {install}"))?,
    };
    let model = match var("PITWALL_WHISPER_MODEL") {
        Some(path) if path.is_file() => path,
        Some(path) => return Err(format!("PITWALL_WHISPER_MODEL: {} is not a file", path.display())),
        None => dir
            .as_ref()
            .and_then(|d| MODELS.iter().map(|m| d.join(format!("ggml-{m}.bin"))).find(|p| p.is_file()))
            .ok_or_else(|| format!("no model (ggml-small.bin …) in {place}: {install}"))?,
    };
    Ok(Whisper { cli, model, ffmpeg })
}

fn data_dir() -> Option<PathBuf> {
    std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")))
        .map(|d| d.join("pitwall/whisper"))
}

fn on_path(name: &str) -> Option<PathBuf> {
    let paths = std::env::var_os("PATH")?;
    std::env::split_paths(&paths).map(|d| d.join(name)).find(|p| p.is_file())
}

/// Whisper takes the language alone: `az-AZ` → `az`. None when the tag is
/// not a language code.
pub fn language(tag: &str) -> Option<String> {
    let code = tag.split(['-', '_']).next()?.to_ascii_lowercase();
    ((2..=3).contains(&code.len()) && code.chars().all(|c| c.is_ascii_lowercase())).then_some(code)
}

/// What whisper printed, as one line: no blank lines, no markers it writes for
/// what is not speech (`[BLANK_AUDIO]`, `(music)`).
pub fn clean(printed: &str) -> String {
    printed
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .filter(|line| !((line.starts_with('[') && line.ends_with(']')) || (line.starts_with('(') && line.ends_with(')'))))
        .collect::<Vec<_>>()
        .join(" ")
}

/// One transcription at a time: whisper uses every core.
fn turn() -> &'static tokio::sync::Mutex<()> {
    static TURN: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    TURN.get_or_init(|| tokio::sync::Mutex::new(()))
}

/// Turns recorded `audio` into text in `language` (`az`).
pub async fn transcribe(whisper: &Whisper, audio: &[u8], language: &str) -> Result<String, String> {
    let _turn = turn().lock().await;
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let dir = std::env::temp_dir().join(format!("pitwall-speech-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    tokio::fs::create_dir_all(&dir).await.map_err(|e| format!("cannot make {}: {e}", dir.display()))?;
    let result = run_both(whisper, audio, language, &dir).await;
    let _ = tokio::fs::remove_dir_all(&dir).await;
    result
}

async fn run_both(whisper: &Whisper, audio: &[u8], language: &str, dir: &Path) -> Result<String, String> {
    let input = dir.join("recorded");
    let wav = dir.join("speech.wav");
    tokio::fs::write(&input, audio).await.map_err(|e| format!("cannot keep the audio: {e}"))?;
    let mut ffmpeg = tokio::process::Command::new(&whisper.ffmpeg);
    ffmpeg.args(["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-i"]).arg(&input);
    ffmpeg.args(["-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le"]).arg(&wav);
    run(ffmpeg, "ffmpeg").await?;
    // Whisper's full 30 s window even for a short command: a shorter audio
    // context (-ac) is faster but repeats and mishears Azerbaijani words
    // («Nijəsən Nijəsən» for «Necəsən»).
    let mut cli = tokio::process::Command::new(&whisper.cli);
    cli.arg("-m").arg(&whisper.model).args(["-l", language, "-nt", "-np", "-f"]).arg(&wav);
    Ok(clean(&run(cli, "whisper-cli").await?))
}

/// Runs `command` to the end, at most `STEP_TIMEOUT`; its stdout, or why not.
async fn run(mut command: tokio::process::Command, name: &str) -> Result<String, String> {
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let child = command.spawn().map_err(|e| format!("{name} did not start: {e}"))?;
    let output = tokio::time::timeout(STEP_TIMEOUT, child.wait_with_output())
        .await
        .map_err(|_| format!("{name} took longer than {} s", STEP_TIMEOUT.as_secs()))?
        .map_err(|e| format!("{name} failed: {e}"))?;
    if !output.status.success() {
        let said = String::from_utf8_lossy(&output.stderr);
        let tail: Vec<&str> = said.lines().filter(|l| !l.trim().is_empty()).rev().take(3).collect();
        let tail: Vec<&str> = tail.into_iter().rev().collect();
        return Err(format!("{name} failed ({}): {}", output.status, tail.join(" · ")));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn folder(files: &[&str]) -> PathBuf {
        static N: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!("pitwall-speech-test-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&dir).unwrap();
        for file in files {
            std::fs::write(dir.join(file), b"x").unwrap();
        }
        dir
    }

    fn vars(pairs: &[(&str, PathBuf)]) -> impl Fn(&str) -> Option<PathBuf> + use<> {
        let map: HashMap<String, PathBuf> = pairs.iter().map(|(k, v)| (k.to_string(), v.clone())).collect();
        move |name| map.get(name).cloned()
    }

    #[test]
    fn a_language_tag_becomes_its_code() {
        assert_eq!(language("az-AZ").as_deref(), Some("az"));
        assert_eq!(language("en_US").as_deref(), Some("en"));
        assert_eq!(language("RU").as_deref(), Some("ru"));
        assert_eq!(language("fil").as_deref(), Some("fil"));
        assert_eq!(language(""), None);
        assert_eq!(language("a"), None);
        assert_eq!(language("az;rm -rf"), None);
        assert_eq!(language("1x-AZ"), None);
    }

    #[test]
    fn the_folder_gives_the_cli_and_the_first_model_in_order() {
        let dir = folder(&["whisper-cli", "ggml-base.bin", "ggml-small.bin", "ffmpeg"]);
        let found = locate(vars(&[]), Some(dir.clone()), Some(dir.join("ffmpeg"))).unwrap();
        assert_eq!(found.cli, dir.join("whisper-cli"));
        assert_eq!(found.model, dir.join("ggml-small.bin"));
        assert_eq!(found.model_name(), "small");
        let only_base = folder(&["whisper-cli", "ggml-base.bin", "ffmpeg"]);
        assert_eq!(locate(vars(&[]), Some(only_base.clone()), Some(only_base.join("ffmpeg"))).unwrap().model_name(), "base");
    }

    #[test]
    fn the_environment_comes_first() {
        let home = folder(&["whisper-cli", "ggml-small.bin"]);
        let other = folder(&["cli", "model.bin", "ff"]);
        let env = vars(&[
            ("PITWALL_WHISPER_CLI", other.join("cli")),
            ("PITWALL_WHISPER_MODEL", other.join("model.bin")),
            ("PITWALL_FFMPEG", other.join("ff")),
        ]);
        let found = locate(env, Some(home), None).unwrap();
        assert_eq!(found, Whisper { cli: other.join("cli"), model: other.join("model.bin"), ffmpeg: other.join("ff") });
        let dir = folder(&["whisper-cli", "ggml-tiny.bin", "ffmpeg"]);
        let in_dir = locate(vars(&[("PITWALL_WHISPER_DIR", dir.clone())]), None, Some(dir.join("ffmpeg"))).unwrap();
        assert_eq!(in_dir.model_name(), "tiny");
    }

    #[test]
    fn anything_missing_is_named() {
        let no_model = folder(&["whisper-cli", "ffmpeg"]);
        let err = locate(vars(&[]), Some(no_model.clone()), Some(no_model.join("ffmpeg"))).unwrap_err();
        assert!(err.starts_with("no model (ggml-small.bin …) in "), "{err}");
        assert!(err.ends_with("run scripts/install-whisper.sh"), "{err}");
        let no_cli = folder(&["ggml-small.bin", "ffmpeg"]);
        let err = locate(vars(&[]), Some(no_cli.clone()), Some(no_cli.join("ffmpeg"))).unwrap_err();
        assert!(err.starts_with("no whisper-cli in "), "{err}");
        let no_ffmpeg = folder(&["whisper-cli", "ggml-small.bin"]);
        assert_eq!(locate(vars(&[]), Some(no_ffmpeg), None).unwrap_err(), "ffmpeg is not installed");
        // A path given in the environment is not looked past when it is wrong.
        let home = folder(&["whisper-cli", "ggml-small.bin", "ffmpeg"]);
        let wrong = home.join("gone");
        let err = locate(vars(&[("PITWALL_WHISPER_CLI", wrong.clone())]), Some(home.clone()), Some(home.join("ffmpeg"))).unwrap_err();
        assert_eq!(err, format!("PITWALL_WHISPER_CLI: {} is not a file", wrong.display()));
    }

    #[test]
    fn markers_and_blank_lines_are_dropped() {
        assert_eq!(clean("\n Salam, necəsən?\n\n bu gün  \n"), "Salam, necəsən? bu gün");
        assert_eq!(clean("[BLANK_AUDIO]\n"), "");
        assert_eq!(clean(" (music)\n[ Silence ]\n hə\n"), "hə");
    }

    #[tokio::test]
    async fn a_failing_tool_says_why() {
        let dir = folder(&[]);
        let script = dir.join("fails.sh");
        std::fs::write(&script, "#!/bin/sh\necho 'cannot read this' >&2\nexit 3\n").unwrap();
        let mut command = tokio::process::Command::new("sh");
        command.arg(&script);
        let err = run(command, "ffmpeg").await.unwrap_err();
        assert!(err.starts_with("ffmpeg failed"), "{err}");
        assert!(err.contains("cannot read this"), "{err}");
    }
}
