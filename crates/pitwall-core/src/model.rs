use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Deserializer, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Todo,
    InProgress,
    Review,
    Done,
    /// Dropped, with a reason (D-021): nobody takes it, and a task that
    /// depends on it may go ahead.
    Cancelled,
}

impl Status {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Todo => "todo",
            Self::InProgress => "in_progress",
            Self::Review => "review",
            Self::Done => "done",
            Self::Cancelled => "cancelled",
        }
    }

    /// Finished one way or the other: a dependency in this status no longer
    /// holds anyone up.
    pub fn is_settled(self) -> bool {
        matches!(self, Self::Done | Self::Cancelled)
    }
}

impl fmt::Display for Status {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Planner,
    Reviewer,
    Frontend,
    Backend,
}

impl Role {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Planner => "planner",
            Self::Reviewer => "reviewer",
            Self::Frontend => "frontend",
            Self::Backend => "backend",
        }
    }
}

impl fmt::Display for Role {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for Role {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "planner" => Ok(Self::Planner),
            "reviewer" => Ok(Self::Reviewer),
            "frontend" => Ok(Self::Frontend),
            "backend" => Ok(Self::Backend),
            other => Err(format!("unknown role '{other}'")),
        }
    }
}

/// Who performs an action.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Actor {
    /// A person, working from Obsidian or the board.
    Human,
    /// An agent CLI with its name (`claude`, `agy`, …) and roles.
    Agent { name: String, roles: Vec<Role> },
}

impl Actor {
    pub fn agent(name: impl Into<String>, roles: impl IntoIterator<Item = Role>) -> Self {
        Self::Agent {
            name: name.into(),
            roles: roles.into_iter().collect(),
        }
    }

    pub(crate) fn has_role(&self, role: Role) -> bool {
        matches!(self, Self::Agent { roles, .. } if roles.contains(&role))
    }

    /// How the actor is named in a task's «Review» section.
    pub(crate) fn label(&self) -> &str {
        match self {
            Self::Human => "insan",
            Self::Agent { name, .. } => name,
        }
    }
}

/// Agent names are written into YAML unquoted, so they stay simple:
/// lowercase ASCII letters, digits, `-` and `_`, starting with a letter. In
/// server mode a member's agent is named `<agent>@<member>` (`claude@besir`),
/// the member being a team name: a lowercase letter, then up to 31 lowercase
/// letters, digits and `-`.
pub fn is_valid_agent_name(name: &str) -> bool {
    match name.split_once('@') {
        Some((agent, member)) => is_plain_agent_name(agent) && is_member_name(member),
        None => is_plain_agent_name(name),
    }
}

fn is_plain_agent_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
}

fn is_member_name(name: &str) -> bool {
    let mut chars = name.chars();
    name.len() <= 32
        && chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// Whether a task's `owner` is the agent `name`: the same name, or an owner
/// without a member (`claude`) for every member's agent of that kind
/// (`claude@besir`). An owner with a member (`claude@besir`) is that agent only.
pub fn owner_matches(owner: &str, name: &str) -> bool {
    owner == name || (!owner.contains('@') && name.split_once('@').is_some_and(|(agent, _)| agent == owner))
}

/// A task's frontmatter. Fields the format does not know are ignored here and
/// left untouched in the file.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
pub struct Meta {
    pub id: String,
    pub title: String,
    pub status: Status,
    pub role: Role,
    #[serde(default, deserialize_with = "blank_as_none")]
    pub owner: Option<String>,
    #[serde(default, deserialize_with = "blank_as_none")]
    pub claimed_by: Option<String>,
    #[serde(deserialize_with = "null_as_empty")]
    pub files: Vec<String>,
    #[serde(default, deserialize_with = "null_as_empty")]
    pub depends_on: Vec<String>,
    #[serde(default)]
    pub phase: Option<u32>,
    pub created: String,
    pub updated: String,
    #[serde(default, deserialize_with = "null_as_empty")]
    pub tags: Vec<String>,
    /// The board workspace (tab id) the task belongs to; none: any.
    #[serde(default, deserialize_with = "blank_as_none")]
    pub workspace: Option<String>,
    /// The agent that checked the work in review and found it good, where
    /// the last word is a person's (server mode, D-021).
    #[serde(default, deserialize_with = "blank_as_none")]
    pub reviewed_by: Option<String>,
}

impl Meta {
    /// One line for task lists: `T-003 todo frontend agy — title`. The name is
    /// whoever is working on it, else the owner, else `-`.
    pub fn line(&self) -> String {
        let who = self
            .claimed_by
            .as_deref()
            .or(self.owner.as_deref())
            .unwrap_or("-");
        format!("{} {} {} {} — {}", self.id, self.status, self.role, who, self.title)
    }
}

/// `owner:` with no value (or only spaces) means no owner.
fn blank_as_none<'de, D: Deserializer<'de>>(de: D) -> Result<Option<String>, D::Error> {
    Ok(Option::<String>::deserialize(de)?.filter(|s| !s.trim().is_empty()))
}

/// `depends_on:` with no value means an empty list.
fn null_as_empty<'de, D: Deserializer<'de>, T: Deserialize<'de>>(de: D) -> Result<Vec<T>, D::Error> {
    Ok(Option::<Vec<T>>::deserialize(de)?.unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agent_names() {
        for ok in ["claude", "agy", "codex", "gemini-cli", "a1_b"] {
            assert!(is_valid_agent_name(ok), "{ok}");
        }
        for bad in ["", "Claude", "1agy", "a b", "agy:", "-x", "ağ"] {
            assert!(!is_valid_agent_name(bad), "{bad}");
        }
    }

    #[test]
    fn a_members_agent_is_named_with_the_member() {
        for ok in ["claude@besir", "agy@omer-2", "gemini-cli@k4"] {
            assert!(is_valid_agent_name(ok), "{ok}");
        }
        let long = format!("claude@{}", "a".repeat(33));
        for bad in ["claude@", "@besir", "claude@Besir", "claude@1x", "claude@be_sir", "a@b@c", "claude@be sir", long.as_str()] {
            assert!(!is_valid_agent_name(bad), "{bad}");
        }
    }

    #[test]
    fn an_owner_without_a_member_is_every_members_agent() {
        assert!(owner_matches("claude", "claude"));
        assert!(owner_matches("claude", "claude@besir"));
        assert!(owner_matches("claude@besir", "claude@besir"));
        assert!(!owner_matches("claude@besir", "claude"));
        assert!(!owner_matches("claude@besir", "claude@omer"));
        assert!(!owner_matches("claude", "agy@besir"));
        assert!(!owner_matches("clau", "claude@besir"));
    }

    #[test]
    fn line_prefers_who_is_working() {
        let mut meta = Meta {
            id: "T-003".into(),
            title: "Terminal node".into(),
            status: Status::Todo,
            role: Role::Frontend,
            owner: Some("agy".into()),
            claimed_by: None,
            files: vec![],
            depends_on: vec![],
            phase: None,
            created: "2026-12-14".into(),
            updated: "2026-12-14".into(),
            tags: vec![],
            workspace: None,
            reviewed_by: None,
        };
        assert_eq!(meta.line(), "T-003 todo frontend agy — Terminal node");
        meta.owner = None;
        assert_eq!(meta.line(), "T-003 todo frontend - — Terminal node");
        meta.status = Status::InProgress;
        meta.claimed_by = Some("codex".into());
        assert_eq!(meta.line(), "T-003 in_progress frontend codex — Terminal node");
    }
}
