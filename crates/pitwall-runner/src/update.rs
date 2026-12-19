//! `pitwall-runner update` (D-021, T-191): the latest release in place of
//! this binary.
//!
//! It asks GitHub which release is the latest (where `releases/latest`
//! points), downloads this computer's file and `SHA256SUMS` from it, checks
//! the file's SHA-256 against that list, and puts the file where the running
//! binary is: written beside it under another name, then renamed over it, so
//! the path never holds half a file. Windows will not let a running `.exe`
//! be replaced but lets it be renamed: the old one becomes
//! `pitwall-runner.old.exe` (removed when the runner next starts) and the
//! new one takes its name. A runner that is running keeps the old program
//! until it is restarted, and its terminals close when it stops.

use std::io;
use std::path::{Path, PathBuf};

use crate::bridge::{self, Target};

/// Where the releases are.
pub const RELEASES: &str = "https://github.com/Kadimoff/pitwall/releases";
/// The largest release file taken.
const MAX_FILE: usize = 200 * 1024 * 1024;
/// The largest `SHA256SUMS` taken.
const MAX_SUMS: usize = 64 * 1024;
/// How many redirects one download follows (GitHub sends files from another host).
const MAX_REDIRECTS: usize = 5;

/// This computer's file in a release, if there is one.
pub fn asset() -> Option<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("linux", "x86_64") => Some("pitwall-runner-linux-x86_64"),
        ("windows", "x86_64") => Some("pitwall-runner-windows-x86_64.exe"),
        _ => None,
    }
}

/// The releases of one place, and this computer's file in them.
pub struct Release {
    /// `…/releases`, without a slash at the end.
    pub base: String,
    pub asset: String,
}

impl Release {
    /// Pitwall's releases on GitHub, if there is a file for this computer.
    pub fn github() -> Option<Self> {
        Some(Self { base: RELEASES.to_string(), asset: asset()?.to_string() })
    }

    /// The latest release's tag (`v0.1.3`): where `releases/latest` points.
    pub async fn latest(&self) -> Result<String, String> {
        let url = format!("{}/latest", self.base);
        let target = Target::parse(&url)?;
        let reply = bridge::request(&target, "GET", &[], &[]).await.map_err(|err| format!("{url}: {err}"))?;
        match reply.status {
            301 | 302 | 303 | 307 | 308 => {
                let location = reply.header("location").ok_or_else(|| format!("{url}: a redirect with no Location"))?;
                tag_of(location).ok_or_else(|| format!("{url}: points to {location}, not to a release"))
            }
            404 => Err(format!("{url}: there is no release yet")),
            status => Err(format!("{url}: HTTP {status}")),
        }
    }

    /// Downloads release `tag`'s file, checks it against its `SHA256SUMS`, and puts it at `exe`.
    pub async fn install(&self, tag: &str, exe: &Path) -> Result<(), String> {
        let sums = get(&format!("{}/download/{tag}/SHA256SUMS", self.base), MAX_SUMS).await?;
        let sums = String::from_utf8(sums).map_err(|_| "SHA256SUMS is not text".to_string())?;
        let file = get(&format!("{}/download/{tag}/{}", self.base, self.asset), MAX_FILE).await?;
        verify(&file, &sums, &self.asset)?;
        replace(exe, &file).map_err(|err| format!("cannot put the new binary at {}: {err}", exe.display()))
    }
}

/// `v0.1.3` from where `releases/latest` points (`…/releases/tag/v0.1.3`).
fn tag_of(location: &str) -> Option<String> {
    let (_, tag) = location.rsplit_once("/releases/tag/")?;
    let tag = tag.split(['?', '#', '/']).next()?;
    let fine = !tag.is_empty() && tag.len() <= 64 && tag.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '+'));
    fine.then(|| tag.to_string())
}

/// `0.1.3` from tag `v0.1.3`.
pub fn version_of(tag: &str) -> &str {
    tag.strip_prefix('v').unwrap_or(tag)
}

/// The parts of `0.1.3` or `0.1.3-rc.1`: the numbers, and whether it is a pre-release.
fn parts(version: &str) -> Option<(Vec<u64>, bool)> {
    let version = version.trim();
    let (numbers, pre) = match version.split_once('-') {
        Some((numbers, pre)) => (numbers, !pre.is_empty()),
        None => (version, false),
    };
    let numbers = numbers.split('+').next()?;
    let numbers: Option<Vec<u64>> = numbers.split('.').map(|n| n.parse().ok()).collect();
    numbers.filter(|n| !n.is_empty()).map(|n| (n, pre))
}

/// Whether `latest` is a newer version than `current` (a pre-release is older than its release).
pub fn newer(latest: &str, current: &str) -> bool {
    let (Some((a, a_pre)), Some((b, b_pre))) = (parts(latest), parts(current)) else { return false };
    let len = a.len().max(b.len());
    let at = |v: &[u64], i: usize| v.get(i).copied().unwrap_or(0);
    for i in 0..len {
        if at(&a, i) != at(&b, i) {
            return at(&a, i) > at(&b, i);
        }
    }
    b_pre && !a_pre
}

/// `asset`'s SHA-256 as `SHA256SUMS` (the output of `sha256sum`) gives it.
fn sum_for(sums: &str, asset: &str) -> Option<String> {
    sums.lines().find_map(|line| {
        let mut words = line.split_whitespace();
        let (hash, name) = (words.next()?, words.next()?);
        let name = name.strip_prefix('*').unwrap_or(name);
        (name == asset && hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit())).then(|| hash.to_ascii_lowercase())
    })
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Fails unless `file`'s SHA-256 is the one `sums` gives for `asset`.
pub fn verify(file: &[u8], sums: &str, asset: &str) -> Result<(), String> {
    let want = sum_for(sums, asset).ok_or_else(|| format!("SHA256SUMS has no line for {asset}: nothing was changed"))?;
    let got = hex(ring::digest::digest(&ring::digest::SHA256, file).as_ref());
    if got != want {
        return Err(format!("{asset} does not match SHA256SUMS (its SHA-256 is {got}, the list says {want}): nothing was changed"));
    }
    Ok(())
}

/// Where Windows keeps the old `.exe` while it runs: `pitwall-runner.old.exe`.
pub fn old_exe(exe: &Path) -> PathBuf {
    exe.with_extension("old.exe")
}

/// Removes what an update on Windows left behind, once the old program has stopped.
pub fn tidy(exe: &Path) {
    let old = old_exe(exe);
    if old.exists() {
        let _ = std::fs::remove_file(old);
    }
}

/// Puts `bytes` at `exe`: written beside it, then renamed over it, so `exe`
/// is always the old file or the whole new one. On Windows the running
/// `.exe` is moved aside first (see [`old_exe`]).
pub fn replace(exe: &Path, bytes: &[u8]) -> io::Result<()> {
    use std::io::Write;
    let dir = exe.parent().filter(|d| !d.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let name = exe.file_name().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "not a file"))?;
    let staged = dir.join(format!(".{}.new-{}", name.to_string_lossy(), std::process::id()));
    let written = (|| {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o755);
        }
        let mut file = options.open(&staged)?;
        file.write_all(bytes)?;
        file.sync_all()
    })();
    if let Err(err) = written {
        let _ = std::fs::remove_file(&staged);
        return Err(err);
    }
    if cfg!(windows) {
        let old = old_exe(exe);
        let _ = std::fs::remove_file(&old);
        if let Err(err) = std::fs::rename(exe, &old) {
            let _ = std::fs::remove_file(&staged);
            return Err(err);
        }
        if let Err(err) = std::fs::rename(&staged, exe) {
            let _ = std::fs::rename(&old, exe);
            let _ = std::fs::remove_file(&staged);
            return Err(err);
        }
        return Ok(());
    }
    std::fs::rename(&staged, exe).inspect_err(|_| {
        let _ = std::fs::remove_file(&staged);
    })
}

/// Other processes running `exe` (Linux; `None` where it cannot tell).
pub fn running(exe: &Path) -> Option<Vec<u32>> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    let me = std::process::id();
    let exe = std::fs::canonicalize(exe).unwrap_or_else(|_| exe.to_path_buf());
    let pids = std::fs::read_dir("/proc")
        .ok()?
        .flatten()
        .filter_map(|entry| entry.file_name().to_str()?.parse::<u32>().ok())
        .filter(|pid| *pid != me)
        .filter(|pid| std::fs::read_link(format!("/proc/{pid}/exe")).is_ok_and(|path| path == exe))
        .collect();
    Some(pids)
}

/// GETs `url`, following redirects (never from https to http), with a body of at most `max` bytes.
async fn get(url: &str, max: usize) -> Result<Vec<u8>, String> {
    let mut url = url.to_string();
    for _ in 0..=MAX_REDIRECTS {
        let target = Target::parse(&url)?;
        let mut reply = bridge::request(&target, "GET", &[], &[]).await.map_err(|err| format!("{}: {err}", shown(&url)))?;
        match reply.status {
            200 => {
                let mut body = Vec::new();
                while let Some(chunk) = reply.chunk().await.map_err(|err| format!("{}: {err}", shown(&url)))? {
                    body.extend(chunk);
                    if body.len() > max {
                        return Err(format!("{}: larger than {} MB", shown(&url), max / (1024 * 1024)));
                    }
                }
                return Ok(body);
            }
            301 | 302 | 303 | 307 | 308 => {
                let location = reply.header("location").ok_or_else(|| format!("{}: a redirect with no Location", shown(&url)))?;
                url = follow(&url, location)?;
            }
            404 => return Err(format!("{}: not found", shown(&url))),
            status => return Err(format!("{}: HTTP {status}", shown(&url))),
        }
    }
    Err(format!("{}: too many redirects", shown(&url)))
}

/// Where a redirect from `from` to `location` goes: an absolute URL or a path on the same host.
fn follow(from: &str, location: &str) -> Result<String, String> {
    let next = if location.starts_with("https://") || location.starts_with("http://") {
        location.to_string()
    } else if location.starts_with('/') && !location.starts_with("//") {
        let (scheme, rest) = from.split_once("://").ok_or("not a URL")?;
        let authority = rest.split('/').next().unwrap_or(rest);
        format!("{scheme}://{authority}{location}")
    } else {
        return Err(format!("{}: a redirect to {location:?}", shown(from)));
    };
    if from.starts_with("https://") && next.starts_with("http://") {
        return Err(format!("{}: a redirect from https to http", shown(from)));
    }
    Ok(next)
}

/// A URL without its query, which on a file host holds a signature.
fn shown(url: &str) -> &str {
    url.split('?').next().unwrap_or(url)
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::Arc;

    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;

    #[test]
    fn versions_are_compared_by_their_numbers() {
        assert!(newer("0.1.3", "0.1.2"));
        assert!(newer("0.2.0", "0.1.12"));
        assert!(newer("1.0", "0.9.9"));
        assert!(newer("0.1.3", "0.1.3-rc.1"), "a release is newer than its pre-release");
        assert!(!newer("0.1.2", "0.1.2"));
        assert!(!newer("0.1.2", "0.1.10"));
        assert!(!newer("0.1.3-rc.1", "0.1.3"));
        assert!(!newer("latest", "0.1.2"), "what is not a version is not newer");
        assert_eq!(version_of("v0.1.3"), "0.1.3");
        assert_eq!(tag_of("https://github.com/Kadimoff/pitwall/releases/tag/v0.1.3").as_deref(), Some("v0.1.3"));
        assert_eq!(tag_of("/x/releases/tag/v0.1.3?ref=a").as_deref(), Some("v0.1.3"));
        assert_eq!(tag_of("https://github.com/Kadimoff/pitwall/releases"), None);
        assert_eq!(tag_of("/releases/tag/$(rm)"), None);
    }

    #[test]
    fn a_file_is_taken_only_with_the_sum_the_list_gives_for_it() {
        let file = b"the new runner";
        let sum = hex(ring::digest::digest(&ring::digest::SHA256, file).as_ref());
        let sums = format!("{}  pitwall-runner-windows-x86_64.exe\n{}  pitwall-runner-linux-x86_64\n", "0".repeat(64), sum.to_uppercase());
        assert_eq!(verify(file, &sums, "pitwall-runner-linux-x86_64"), Ok(()));
        let starred = format!("{sum} *pitwall-runner-linux-x86_64\n");
        assert_eq!(verify(file, &starred, "pitwall-runner-linux-x86_64"), Ok(()), "sha256sum's binary mode");
        let wrong = verify(b"something else", &sums, "pitwall-runner-linux-x86_64").unwrap_err();
        assert!(wrong.contains("does not match SHA256SUMS") && wrong.contains("nothing was changed"), "{wrong}");
        let missing = verify(file, &sums, "pitwall-runner-macos").unwrap_err();
        assert!(missing.contains("no line for pitwall-runner-macos"), "{missing}");
        assert!(verify(file, "short  pitwall-runner-linux-x86_64", "pitwall-runner-linux-x86_64").is_err());
    }

    #[test]
    fn the_binary_is_replaced_whole_and_nothing_is_left_beside_it() {
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join(if cfg!(windows) { "pitwall-runner.exe" } else { "pitwall-runner" });
        std::fs::write(&exe, b"old").unwrap();
        replace(&exe, b"new program").unwrap();
        assert_eq!(std::fs::read(&exe).unwrap(), b"new program");
        let left: Vec<_> = std::fs::read_dir(dir.path()).unwrap().flatten().map(|e| e.file_name()).collect();
        if cfg!(windows) {
            assert_eq!(left.len(), 2, "the old exe waits to be tidied: {left:?}");
            tidy(&exe);
        }
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&exe).unwrap().permissions().mode() & 0o777, 0o755);
        }
        assert_eq!(old_exe(Path::new("C:/p/pitwall-runner.exe")), Path::new("C:/p/pitwall-runner.old.exe"));
    }

    #[test]
    fn redirects_stay_on_https() {
        assert_eq!(follow("https://github.com/a/b", "https://objects.example.com/x?sig=1").unwrap(), "https://objects.example.com/x?sig=1");
        assert_eq!(follow("http://127.0.0.1:9/r/x", "/blob/x").unwrap(), "http://127.0.0.1:9/blob/x");
        assert!(follow("https://github.com/a", "http://evil.example/x").is_err());
        assert!(follow("https://github.com/a", "//evil.example/x").is_err());
        assert_eq!(shown("https://h/x?sig=secret"), "https://h/x");
    }

    /// A release host on localhost: path → (status, Location, body).
    async fn host(routes: HashMap<String, (u16, Option<String>, Vec<u8>)>) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let routes = Arc::new(routes.into_iter().map(|(path, (status, location, body))| (path, (status, location.map(|l| l.replace("{base}", &base)), body))).collect::<HashMap<_, _>>());
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else { return };
                let routes = Arc::clone(&routes);
                tokio::spawn(async move {
                    let mut head = Vec::new();
                    let mut byte = [0u8; 1];
                    while !head.ends_with(b"\r\n\r\n") && socket.read_exact(&mut byte).await.is_ok() {
                        head.push(byte[0]);
                    }
                    let head = String::from_utf8_lossy(&head);
                    let path = head.split(' ').nth(1).unwrap_or("/").to_string();
                    let (status, location, body) = routes.get(&path).cloned().unwrap_or((404, None, Vec::new()));
                    let location = location.map(|l| format!("Location: {l}\r\n")).unwrap_or_default();
                    let reply = format!("HTTP/1.1 {status} X\r\n{location}Content-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                    let _ = socket.write_all(reply.as_bytes()).await;
                    let _ = socket.write_all(&body).await;
                    let _ = socket.shutdown().await;
                });
            }
        });
        base
    }

    fn routes(sums: String, file: &[u8]) -> HashMap<String, (u16, Option<String>, Vec<u8>)> {
        HashMap::from([
            ("/releases/latest".to_string(), (302, Some("{base}/releases/tag/v9.9.9".to_string()), Vec::new())),
            ("/releases/download/v9.9.9/SHA256SUMS".to_string(), (200, None, sums.into_bytes())),
            // The file comes from another place, as GitHub sends it.
            ("/releases/download/v9.9.9/runner-x".to_string(), (302, Some("/blob/runner-x?sig=1".to_string()), Vec::new())),
            ("/blob/runner-x?sig=1".to_string(), (200, None, file.to_vec())),
        ])
    }

    #[tokio::test]
    async fn the_latest_release_is_found_checked_and_put_in_place() {
        let file = b"pitwall-runner 9.9.9";
        let sum = hex(ring::digest::digest(&ring::digest::SHA256, file).as_ref());
        let base = host(routes(format!("{sum}  runner-x\n"), file)).await;
        let release = Release { base: format!("{base}/releases"), asset: "runner-x".into() };
        assert_eq!(release.latest().await.unwrap(), "v9.9.9");

        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("pitwall-runner");
        std::fs::write(&exe, b"pitwall-runner 0.1.2").unwrap();
        release.install("v9.9.9", &exe).await.unwrap();
        assert_eq!(std::fs::read(&exe).unwrap(), file);
        let missing = release.install("v1.0.0", &exe).await.unwrap_err();
        assert!(missing.contains("not found"), "{missing}");
    }

    /// Against GitHub itself: `cargo test -p pitwall-runner -- --ignored live`.
    #[tokio::test]
    #[ignore = "downloads the latest release from GitHub"]
    async fn live_the_latest_github_release_installs() {
        let Some(release) = Release::github() else { return };
        let tag = release.latest().await.unwrap();
        assert!(tag.starts_with('v'), "{tag}");
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("pitwall-runner");
        std::fs::write(&exe, b"old").unwrap();
        release.install(&tag, &exe).await.unwrap();
        assert!(std::fs::metadata(&exe).unwrap().len() > 1_000_000);
    }

    #[tokio::test]
    async fn a_file_that_does_not_match_its_sum_changes_nothing() {
        let base = host(routes(format!("{}  runner-x\n", "a".repeat(64)), b"tampered")).await;
        let release = Release { base: format!("{base}/releases"), asset: "runner-x".into() };
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("pitwall-runner");
        std::fs::write(&exe, b"pitwall-runner 0.1.2").unwrap();
        let refused = release.install("v9.9.9", &exe).await.unwrap_err();
        assert!(refused.contains("does not match SHA256SUMS"), "{refused}");
        assert_eq!(std::fs::read(&exe).unwrap(), b"pitwall-runner 0.1.2");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1, "no half-written file beside it");
    }
}
