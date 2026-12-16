//! `pitwall init`: the folders and notes a project needs for the task tools
//! (S-83). An installed `pitwall` started in another repo otherwise finds no
//! `obsidian/Tapşırıqlar` and turns the task tools off. A file that is there
//! is never written over.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

/// Task folder `pitwall serve` reads, relative to where it runs.
pub const TASKS: &str = "obsidian/Tapşırıqlar";
/// Journal folder `pitwall serve` writes transitions to.
pub const JOURNAL: &str = "obsidian/Jurnal";

/// What `init` writes, relative to the project.
const FILES: &[(&str, &str)] = &[
    ("obsidian/Başla.md", include_str!("../templates/Başla.md")),
    ("obsidian/Proses/Agent protokolu.md", include_str!("../templates/Agent protokolu.md")),
    // The task form is the same as this project's own.
    ("obsidian/Şablonlar/Tapşırıq.md", include_str!("../../../obsidian/Şablonlar/Tapşırıq.md")),
    // Git keeps no empty folder; the server needs both.
    ("obsidian/Tapşırıqlar/.gitkeep", ""),
    ("obsidian/Jurnal/.gitkeep", ""),
];

/// Which files `init` made and which it found already there.
#[derive(Debug, Default)]
pub struct Made {
    pub created: Vec<PathBuf>,
    pub kept: Vec<PathBuf>,
}

/// Writes what is missing under `root`, which must be a folder.
pub fn init(root: &Path) -> io::Result<Made> {
    if !root.is_dir() {
        return Err(io::Error::new(io::ErrorKind::NotFound, format!("{} is not a folder", root.display())));
    }
    let mut made = Made::default();
    for (relative, text) in FILES {
        let path = root.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        // `create_new`: a file made in the meantime is kept too.
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                file.write_all(text.as_bytes())?;
                made.created.push(PathBuf::from(relative));
            }
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => made.kept.push(PathBuf::from(relative)),
            Err(err) => return Err(err),
        }
    }
    Ok(made)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makes_what_is_missing_and_keeps_the_rest() {
        let dir = tempfile::tempdir().unwrap();
        let first = init(dir.path()).unwrap();
        assert_eq!(first.created.len(), FILES.len());
        assert!(first.kept.is_empty());
        assert!(dir.path().join(TASKS).is_dir());
        assert!(dir.path().join(JOURNAL).is_dir());

        let protocol = dir.path().join("obsidian/Proses/Agent protokolu.md");
        fs::write(&protocol, "mine").unwrap();
        fs::remove_file(dir.path().join("obsidian/Başla.md")).unwrap();
        let second = init(dir.path()).unwrap();
        assert_eq!(second.created, vec![PathBuf::from("obsidian/Başla.md")]);
        assert_eq!(second.kept.len(), FILES.len() - 1);
        assert_eq!(fs::read_to_string(&protocol).unwrap(), "mine");
    }

    #[test]
    fn the_task_folder_opens_as_a_vault() {
        let dir = tempfile::tempdir().unwrap();
        init(dir.path()).unwrap();
        let listing = pitwall_core::Vault::open(dir.path().join(TASKS)).unwrap().list();
        assert!(listing.tasks.is_empty() && listing.problems.is_empty(), "{:?}", listing.problems);
    }

    #[test]
    fn not_a_folder() {
        let dir = tempfile::tempdir().unwrap();
        let err = init(&dir.path().join("nope")).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::NotFound);
    }

    #[test]
    fn the_notes_link_nothing_of_this_project() {
        for (path, text) in FILES {
            for word in ["Qərarlar", "D-0", "Mərhələ", "Rollar]]", "Symvibe"] {
                assert!(!text.contains(word), "{path} mentions {word}");
            }
        }
    }
}
