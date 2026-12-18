//! Task model, status transitions and the Markdown vault store.
//!
//! The contract lives in `obsidian/Proses/Tapşırıq formatı.md`. Each task is a
//! Markdown file `T-NNN.md` with YAML frontmatter and five sections. [`Vault`]
//! applies the status transitions and their rules; it is meant to be the only
//! writer (decision D-007), so it serializes changes with an in-process lock
//! rather than lock files.
//!
//! Files are edited as text, line by line: an untouched file is written back
//! byte for byte, and a transition changes only the lines it must.

mod doc;
mod error;
mod globs;
mod model;
mod vault;

pub use error::{Error, Result};
pub use globs::overlap as files_overlap;
pub use model::{Actor, Meta, Role, Status, is_valid_agent_name, owner_matches};
pub use vault::{CONTEXT_LIMIT, Listing, NewTask, Task, Vault, Verdict};
