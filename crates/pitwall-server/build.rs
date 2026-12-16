//! Puts the built board (`web/dist`) into the binary when it has been built,
//! so `pitwall serve` shows it from any folder (S-82). Without a build the
//! list is empty and the server serves only what `--web-dir` points at.
//!
//! `PITWALL_WEB_DIST` names another folder to put in (or a missing one, to
//! build without the board).

use std::env;
use std::fs;
use std::path::{Path, PathBuf};

fn main() {
    println!("cargo:rerun-if-env-changed=PITWALL_WEB_DIST");
    let dist = match env::var_os("PITWALL_WEB_DIST") {
        Some(dir) => PathBuf::from(dir),
        None => PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").expect("cargo sets it")).join("../../web/dist"),
    };
    let mut files = Vec::new();
    if dist.join("index.html").is_file() {
        // Cargo looks through the whole folder: a new build of the board is put in.
        println!("cargo:rerun-if-changed={}", dist.display());
        collect(&dist, &dist, &mut files);
    } else {
        // A missing path would run this on every build, and build the server again with it: the
        // folder it would be in is watched instead (never the file system's root), so it is seen when it is made.
        let parent = dist.parent().filter(|p| p.is_dir() && p.parent().is_some());
        println!("cargo:rerun-if-changed={}", parent.unwrap_or(&dist).display());
    }
    files.sort();
    let mut out = String::from("/// The built board: its paths (sorted, `/`-separated) and bytes. Empty when it was not built.\n");
    out.push_str("pub static FILES: &[(&str, &[u8])] = &[\n");
    for (path, file) in &files {
        out.push_str(&format!("    ({path:?}, include_bytes!({file:?})),\n"));
    }
    out.push_str("];\n");
    let out_dir = PathBuf::from(env::var_os("OUT_DIR").expect("cargo sets it"));
    fs::write(out_dir.join("web_files.rs"), out).expect("OUT_DIR is writable");
}

fn collect(root: &Path, dir: &Path, files: &mut Vec<(String, PathBuf)>) {
    let mut entries: Vec<_> = fs::read_dir(dir).expect("the board folder is readable").flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let path = entry.path();
        if path.is_dir() {
            collect(root, &path, files);
        } else if let Ok(relative) = path.strip_prefix(root) {
            let name: Vec<String> = relative.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
            let file = path.canonicalize().unwrap_or(path);
            files.push((name.join("/"), file));
        }
    }
}
