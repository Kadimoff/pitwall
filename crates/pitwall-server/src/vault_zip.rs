//! The vault as a zip, to open in Obsidian (T-168): `GET /api/vault.zip`.
//!
//! Only what a vault is made of goes in: notes and canvases, pictures and
//! PDFs, and Obsidian's own settings (`.obsidian/*.json`). Other hidden
//! files and folders, links and anything else stay out, and so do the
//! folders the asker may not see (other workspaces' notes). The entries are
//! stored, not compressed: a vault is small, and this needs no library.

use std::fs;
use std::path::Path;

/// The most files and bytes one zip holds.
pub const MAX_FILES: usize = 5_000;
pub const MAX_BYTES: u64 = 64 * 1024 * 1024;

const KEPT: &[&str] = &["md", "canvas", "png", "jpg", "jpeg", "gif", "svg", "webp", "pdf"];
const SETTINGS: &str = ".obsidian";
/// A regular file, rw-r--r--.
const FILE_MODE: u32 = 0o100_644;

/// Why no zip was made.
#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    TooBig,
    Io(String),
}

/// The files of the vault at `root` that go in, as `/`-separated paths,
/// sorted; none under the `hidden` folders.
pub fn files(root: &Path, hidden: &[String]) -> Result<Vec<String>, Refusal> {
    let mut found = Vec::new();
    let mut bytes = 0u64;
    walk(root, "", hidden, &mut found, &mut bytes)?;
    found.sort();
    Ok(found)
}

fn walk(dir: &Path, prefix: &str, hidden: &[String], found: &mut Vec<String>, bytes: &mut u64) -> Result<(), Refusal> {
    let entries = fs::read_dir(dir).map_err(|err| Refusal::Io(format!("{}: {err}", dir.display())))?;
    for entry in entries.flatten() {
        let Some(name) = entry.file_name().to_str().map(str::to_string) else { continue };
        let rel = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
        if hidden.iter().any(|h| rel == *h || rel.starts_with(&format!("{h}/"))) {
            continue;
        }
        // `file_type` does not follow links: a link is neither a file nor a folder here.
        let Ok(kind) = entry.file_type() else { continue };
        let in_settings = rel == SETTINGS || rel.starts_with(&format!("{SETTINGS}/"));
        if name.starts_with('.') && !in_settings {
            continue;
        }
        if kind.is_dir() {
            walk(&entry.path(), &rel, hidden, found, bytes)?;
        } else if kind.is_file() {
            let ext = Path::new(&name).extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).unwrap_or_default();
            let kept = if in_settings { ext == "json" } else { KEPT.contains(&ext.as_str()) };
            if !kept {
                continue;
            }
            *bytes += entry.metadata().map(|m| m.len()).unwrap_or(0);
            found.push(rel);
            if found.len() > MAX_FILES || *bytes > MAX_BYTES {
                return Err(Refusal::TooBig);
            }
        }
    }
    Ok(())
}

/// A zip of `files` (paths under `root`), each under `folder/`.
pub fn zip(root: &Path, files: &[String], folder: &str) -> Result<Vec<u8>, Refusal> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    for rel in files {
        let data = fs::read(root.join(rel)).map_err(|err| Refusal::Io(format!("{rel}: {err}")))?;
        let name = format!("{folder}/{rel}");
        let offset = u32::try_from(out.len()).map_err(|_| Refusal::TooBig)?;
        let size = u32::try_from(data.len()).map_err(|_| Refusal::TooBig)?;
        let crc = crc32(&data);
        let name_len = u16::try_from(name.len()).map_err(|_| Refusal::Io(format!("{rel}: name too long")))?;
        // Local file header: stored (method 0), names in UTF-8 (flag bit 11).
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&[20, 0, 0, 0x08, 0, 0, 0, 0, 0x21, 0]);
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&name_len.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(&data);
        // Its entry in the central directory, made on Unix (so unzip takes the
        // name as UTF-8 and the file as rw-r--r--).
        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&[20, 3, 20, 0, 0, 0x08, 0, 0, 0, 0, 0x21, 0]);
        central.extend_from_slice(&crc.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&name_len.to_le_bytes());
        // No extra field or comment, disk 0, no internal attributes.
        central.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 0]);
        central.extend_from_slice(&(FILE_MODE << 16).to_le_bytes());
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name.as_bytes());
    }
    let count = u16::try_from(files.len()).map_err(|_| Refusal::TooBig)?;
    let start = u32::try_from(out.len()).map_err(|_| Refusal::TooBig)?;
    let length = u32::try_from(central.len()).map_err(|_| Refusal::TooBig)?;
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&[0, 0, 0, 0]);
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&length.to_le_bytes());
    out.extend_from_slice(&start.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    Ok(out)
}

/// CRC-32 (IEEE), as zip wants it.
fn crc32(data: &[u8]) -> u32 {
    let mut crc = !0u32;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            crc = if crc & 1 == 1 { (crc >> 1) ^ 0xEDB8_8320 } else { crc >> 1 };
        }
    }
    !crc
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc_is_the_ieee_one() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
        assert_eq!(crc32(b""), 0);
    }

    #[test]
    fn only_vault_files_go_in_and_hidden_folders_stay_out() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for (path, text) in [
            ("Plan/Qərarlar.md", "# D-001"),
            ("Qeydlər/ws-a/API.md", "# API"),
            ("Qeydlər/ws-b/Gizli.md", "# B"),
            ("lövhə.canvas", "{}"),
            (".obsidian/app.json", "{}"),
            (".obsidian/plugins/x/main.js", "evil()"),
            (".git/config", "[core]"),
            ("agent-env", "TOKEN=1"),
            (".env", "TOKEN=1"),
        ] {
            let file = root.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        }
        let listed = files(root, &["Qeydlər/ws-b".to_string()]).unwrap();
        assert_eq!(listed, [".obsidian/app.json", "Plan/Qərarlar.md", "Qeydlər/ws-a/API.md", "lövhə.canvas"]);

        let bytes = zip(root, &listed, "pitwall").unwrap();
        assert_eq!(&bytes[..4], b"PK\x03\x04");
        assert_eq!(&bytes[bytes.len() - 22..bytes.len() - 18], b"PK\x05\x06");
        let names = String::from_utf8_lossy(&bytes);
        assert!(names.contains("pitwall/Plan/Qərarlar.md") && !names.contains("Gizli"));
        // The archive opens with a stock tool where one is installed: names in
        // UTF-8, files readable.
        let path = root.join("out.zip");
        fs::write(&path, &bytes).unwrap();
        if let Ok(out) = std::process::Command::new("unzip").arg("-t").arg(&path).output() {
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stdout));
            let into = root.join("opened");
            let opened = std::process::Command::new("unzip").arg("-q").arg(&path).arg("-d").arg(&into).status().unwrap();
            assert!(opened.success());
            let note = into.join("pitwall/Plan/Qərarlar.md");
            assert_eq!(fs::read_to_string(&note).unwrap(), "# D-001");
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(fs::metadata(&note).unwrap().permissions().mode() & 0o777, 0o644);
            }
        }
    }
}
