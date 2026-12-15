use std::path::PathBuf;

use crate::model::Status;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("task {0} not found")]
    NotFound(String),

    /// A task file that does not follow the format.
    #[error("{}: {reason}", path.display())]
    Invalid { path: PathBuf, reason: String },

    #[error("invalid input: {0}")]
    InvalidInput(String),

    #[error("not allowed: {0}")]
    Forbidden(String),

    #[error("{id} is {status}; {action} needs {needed}")]
    WrongStatus {
        id: String,
        status: Status,
        action: &'static str,
        needed: Status,
    },

    #[error("{id} waits on tasks that are not done: {}", pending.join(", "))]
    Blocked { id: String, pending: Vec<String> },

    #[error("{id} would touch files that {other} is working on ({mine} overlaps {theirs})")]
    FilesConflict {
        id: String,
        other: String,
        mine: String,
        theirs: String,
    },

    #[error("context is {len} characters; the limit is {max}")]
    ContextTooLong { len: usize, max: usize },

    #[error(transparent)]
    Io(#[from] std::io::Error),
}

pub type Result<T, E = Error> = std::result::Result<T, E>;
