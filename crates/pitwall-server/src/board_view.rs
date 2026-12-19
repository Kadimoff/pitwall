//! Server mode, §5 of `docs/server-rejimi.md`: one board, each person sees
//! their own part. Workspaces are `orch.tabs[]`; each has `members`, the
//! people it belongs to (a tab without `members`, from before server mode,
//! is root's). A node's workspace is `node.orch.tab`.
//!
//! - [`view`]: what `GET /api/board` gives a person. Root and admins see the
//!   whole board; a member sees the tabs they are in, the nodes on them and
//!   the edges between those nodes. [`version`] of the view is its `ETag`,
//!   so a save elsewhere that a person cannot see never fails theirs (412).
//! - [`apply`]: `PUT /api/board` replaces the person's view, nothing else.
//!   A member's new tab gets `members: [me]`; only root and admins change
//!   `members`. When root or an admin merges a tab into another (the tab
//!   goes, its nodes move), the target also gets the members of the tab
//!   that went, so both people see the shared tab.
//! - [`ensure_tab`]: every member has a tab of their own, `ws-<name>`.
//! - Owners (D-019): every node keeps its maker in `orch.owner`. A member's
//!   save cannot change or remove another person's node, nor a wire whose
//!   two ends are other people's; root and admins change anything. Nodes
//!   from before owners are open to everyone in their tab. A terminal card
//!   is always its session's owner's ([`stamp_owners`]).
//!
//! The open tab is each person's own: root's is `orch.active`, the others'
//! are kept in `orch.active_of`, which no view shows.

use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use crate::team::{Member, is_valid_name};

/// `orch.active_of`: each person's open tab but root's, kept by the server.
const ACTIVE_OF: &str = "active_of";

fn tabs_of(board: &Value) -> &[Value] {
    board.get("orch").and_then(|o| o.get("tabs")).and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

fn nodes_of(board: &Value) -> &[Value] {
    board.get("nodes").and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

fn edges_of(board: &Value) -> &[Value] {
    board.get("edges").and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

fn id_of(item: &Value) -> Option<&str> {
    item.get("id").and_then(Value::as_str)
}

/// A tab's `members`; `None` when it has none (a tab from before server mode).
fn members_of(tab: &Value) -> Option<Vec<String>> {
    tab.get("members").and_then(Value::as_array).map(|list| list.iter().filter_map(Value::as_str).map(str::to_string).collect())
}

pub fn is_in(tab: &Value, name: &str) -> bool {
    tab.get("members").and_then(Value::as_array).is_some_and(|list| list.iter().any(|m| m.as_str() == Some(name)))
}

fn tab_of(node: &Value) -> Option<&str> {
    node.get("orch").and_then(|o| o.get("tab")).and_then(Value::as_str)
}

fn session_of(node: &Value) -> Option<&str> {
    node.get("orch").and_then(|o| o.get("session")).and_then(Value::as_str)
}

/// Who made the node (`orch.owner`, D-019); `None` for a node from before.
pub fn owner_of(node: &Value) -> Option<&str> {
    node.get("orch").and_then(|o| o.get("owner")).and_then(Value::as_str)
}

fn set_owner(node: &mut Value, owner: Option<&str>) {
    let Some(object) = node.as_object_mut() else { return };
    let orch = object.entry("orch").or_insert_with(|| json!({}));
    if let Some(orch) = orch.as_object_mut() {
        match owner {
            Some(owner) => orch.insert("owner".into(), Value::String(owner.to_string())),
            None => orch.remove("owner"),
        };
    }
}

/// Puts back `orch.quiet` on each card that is not `me`'s: only a card's
/// owner turns «Mesaj qəbul etmirəm» on and off (D-021), root included.
pub fn keep_quiet(stored: &Value, merged: &mut Value, me: &str) {
    let before: HashMap<&str, Option<&Value>> = nodes_of(stored)
        .iter()
        .filter_map(|n| Some((id_of(n)?, n.get("orch").and_then(|o| o.get("quiet")))))
        .collect();
    let Some(nodes) = merged.get_mut("nodes").and_then(Value::as_array_mut) else { return };
    for node in nodes.iter_mut() {
        let Some(owner) = owner_of(node).map(str::to_string) else { continue };
        if owner == me {
            continue;
        }
        let was = id_of(node).and_then(|id| before.get(id).copied().flatten()).cloned();
        if let Some(orch) = node.get_mut("orch").and_then(Value::as_object_mut) {
            match was {
                Some(quiet) => orch.insert("quiet".into(), quiet),
                None => orch.remove("quiet"),
            };
        }
    }
}

/// A change to who may type into a terminal (`grants`) or whether it takes
/// other people's agents' messages (`quiet`), for the audit log (T-189).
pub struct AccessChange {
    pub session: String,
    pub owner: String,
    pub card: Option<String>,
    /// `grants` or `quiet`.
    pub kind: &'static str,
    /// The new value.
    pub now: Value,
}

/// What a save changed in the cards' `grants` and `quiet`.
pub fn access_changes(stored: &Value, merged: &Value) -> Vec<AccessChange> {
    let before: HashMap<&str, &Value> = nodes_of(stored).iter().filter_map(|n| Some((id_of(n)?, n))).collect();
    let field = |node: Option<&Value>, key: &str| node.and_then(|n| n.get("orch")).and_then(|o| o.get(key)).cloned();
    let mut out = Vec::new();
    for node in nodes_of(merged) {
        let (Some(id), Some(session), Some(owner)) = (id_of(node), session_of(node), owner_of(node)) else { continue };
        let old = before.get(id).copied();
        let card = node.get("orch").and_then(|o| o.get("name")).and_then(Value::as_str).map(str::to_string);
        let grants = |n: Option<&Value>| field(n, "grants").filter(|g| g.as_array().is_some_and(|a| !a.is_empty())).unwrap_or_else(|| json!([]));
        if grants(old) != grants(Some(node)) {
            out.push(AccessChange { session: session.into(), owner: owner.into(), card: card.clone(), kind: "grants", now: grants(Some(node)) });
        }
        let quiet = |n: Option<&Value>| field(n, "quiet").and_then(|q| q.as_bool()).unwrap_or(false);
        if quiet(old) != quiet(Some(node)) {
            out.push(AccessChange { session: session.into(), owner: owner.into(), card, kind: "quiet", now: json!(quiet(Some(node))) });
        }
    }
    out
}

/// The name of the card with terminal `sid`, as the board shows it.
pub fn card_name_of(board: &Value, sid: &str) -> Option<String> {
    nodes_of(board)
        .iter()
        .find(|n| session_of(n) == Some(sid))
        .and_then(|n| n.get("orch").and_then(|o| o.get("name")).and_then(Value::as_str))
        .map(str::to_string)
}

/// A terminal card is its session's owner's, whoever put it on the board:
/// gives each card whose session is known that owner.
pub fn stamp_owners(board: &mut Value, session_owner: impl Fn(&str) -> Option<String>) {
    let Some(nodes) = board.get_mut("nodes").and_then(Value::as_array_mut) else { return };
    for node in nodes.iter_mut() {
        if let Some(owner) = session_of(node).and_then(&session_owner)
            && owner_of(node) != Some(owner.as_str())
        {
            set_owner(node, Some(&owner));
        }
    }
}

fn ends_of(edge: &Value) -> (Option<&str>, Option<&str>) {
    (edge.get("fromNode").and_then(Value::as_str), edge.get("toNode").and_then(Value::as_str))
}

fn orch_mut(board: &mut Value) -> &mut Map<String, Value> {
    if !board.is_object() {
        *board = json!({ "nodes": [], "edges": [] });
    }
    let object = board.as_object_mut().expect("an object");
    let orch = object.entry("orch").or_insert_with(|| json!({}));
    if !orch.is_object() {
        *orch = json!({});
    }
    orch.as_object_mut().expect("an object")
}

/// Whether `me` sees the tab `id`: root and admins every one, a member
/// those they are in.
pub fn sees_tab(board: &Value, me: &Member, id: &str) -> bool {
    tabs_of(board).iter().any(|tab| id_of(tab) == Some(id) && (me.sees_all() || is_in(tab, &me.name)))
}

/// The tabs `me` does not see: their notes are kept from `me` (T-168).
pub fn hidden_tabs(board: &Value, me: &Member) -> Vec<String> {
    tabs_of(board)
        .iter()
        .filter(|tab| !me.sees_all() && !is_in(tab, &me.name))
        .filter_map(id_of)
        .map(str::to_string)
        .collect()
}

/// The tab of the card running terminal `session`.
pub fn tab_of_session(board: &Value, session: &str) -> Option<String> {
    nodes_of(board).iter().find(|node| session_of(node) == Some(session)).and_then(tab_of).map(str::to_string)
}

/// The session of the terminal card named `name` (case and spaces at the
/// ends aside) in tab `tab`, as the page's `cardNamed` finds it.
pub fn session_named(board: &Value, tab: &str, name: &str) -> Option<String> {
    let wanted = folded(name);
    nodes_of(board)
        .iter()
        .filter(|node| tab_of(node) == Some(tab))
        .find(|node| node.get("orch").and_then(|o| o.get("name")).and_then(Value::as_str).is_some_and(|n| folded(n) == wanted))
        .and_then(session_of)
        .map(str::to_string)
}

/// A name to compare: trimmed and lower case. `İ` lowers to `i` and a
/// combining dot, which is dropped, so «İşçi» and «işçi» are one name.
fn folded(name: &str) -> String {
    name.trim().to_lowercase().replace('\u{307}', "")
}

/// The ids of the tabs `me` sees, in board order.
fn seen_tabs(board: &Value, me: &Member) -> Vec<String> {
    tabs_of(board)
        .iter()
        .filter(|tab| me.sees_all() || is_in(tab, &me.name))
        .filter_map(id_of)
        .map(str::to_string)
        .collect()
}

/// The tab `me` has open: theirs if they still see it, else their first.
fn active_for(board: &Value, me: &Member, seen: &[String]) -> Option<String> {
    let orch = board.get("orch");
    let wanted = if me.is_root() {
        orch.and_then(|o| o.get("active"))
    } else {
        orch.and_then(|o| o.get(ACTIVE_OF)).and_then(|a| a.get(&me.name))
    };
    wanted.and_then(Value::as_str).filter(|id| seen.iter().any(|s| s == id)).map(str::to_string).or_else(|| seen.first().cloned())
}

/// What `me` sees of `board` (§5).
pub fn view(board: &Value, me: &Member) -> Value {
    let seen = seen_tabs(board, me);
    let mut out = board.clone();
    if !me.sees_all() {
        let tabs: HashSet<&str> = seen.iter().map(String::as_str).collect();
        let nodes: Vec<Value> = nodes_of(board).iter().filter(|n| tab_of(n).is_some_and(|t| tabs.contains(t))).cloned().collect();
        let ids: HashSet<&str> = nodes.iter().filter_map(id_of).collect();
        let sessions: HashSet<&str> = nodes.iter().filter_map(session_of).collect();
        let edges: Vec<Value> = edges_of(board)
            .iter()
            .filter(|e| matches!(ends_of(e), (Some(a), Some(b)) if ids.contains(a) && ids.contains(b)))
            .cloned()
            .collect();
        let paused: Option<Vec<Value>> = board
            .get("orch")
            .and_then(|o| o.get("paused"))
            .and_then(Value::as_array)
            .map(|list| list.iter().filter(|s| s.as_str().is_some_and(|s| sessions.contains(s))).cloned().collect());
        let visible_tabs: Vec<Value> = tabs_of(board).iter().filter(|t| id_of(t).is_some_and(|id| tabs.contains(id))).cloned().collect();
        if let Some(object) = out.as_object_mut() {
            object.insert("nodes".into(), Value::Array(nodes));
            object.insert("edges".into(), Value::Array(edges));
        }
        if out.get("orch").is_some() {
            let orch = orch_mut(&mut out);
            orch.insert("tabs".into(), Value::Array(visible_tabs));
            if let Some(paused) = paused {
                orch.insert("paused".into(), Value::Array(paused));
            }
        }
    }
    let active = active_for(board, me, &seen);
    if let Some(orch) = out.get_mut("orch").and_then(Value::as_object_mut) {
        orch.remove(ACTIVE_OF);
        match active {
            Some(active) => orch.insert("active".into(), Value::String(active)),
            None => orch.remove("active"),
        };
    }
    out
}

/// A view's version, quoted as an HTTP entity tag.
pub fn version(view: &Value) -> String {
    let bytes = serde_json::to_vec(view).expect("a Value serializes");
    let digest = Sha256::digest(&bytes);
    let hex: String = digest[..8].iter().map(|b| format!("{b:02x}")).collect();
    format!("\"{hex}\"")
}

/// Gives `name` a workspace of their own, `ws-<name>`, unless a tab has them
/// among its `members`. Returns whether the board changed.
pub fn ensure_tab(board: &mut Value, name: &str, title: &str) -> bool {
    if tabs_of(board).iter().any(|tab| is_in(tab, name)) {
        return false;
    }
    let taken: HashSet<String> = tabs_of(board).iter().filter_map(id_of).map(str::to_string).collect();
    let base = format!("ws-{name}");
    let id = std::iter::once(base.clone())
        .chain((2..).map(|n| format!("{base}-{n}")))
        .find(|id| !taken.contains(id))
        .expect("an unused id");
    let orch = orch_mut(board);
    let tabs = orch.entry("tabs").or_insert_with(|| json!([]));
    if !tabs.is_array() {
        *tabs = json!([]);
    }
    tabs.as_array_mut().expect("an array").push(json!({ "id": id, "name": title, "members": [name] }));
    true
}

/// [`ensure_tab`] for the person asking. Root's own are also the tabs from
/// before server mode (no `members`), so a board brought over keeps working.
pub fn ensure_own_tab(board: &mut Value, me: &Member) -> bool {
    if me.is_root() && tabs_of(board).iter().any(|tab| tab.get("members").is_none()) {
        return false;
    }
    ensure_tab(board, &me.name, me.tab_name())
}

/// `members` as sent: names only, each once.
fn clean_members(list: &[Value]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for name in list.iter().filter_map(Value::as_str) {
        if is_valid_name(name) && !out.iter().any(|n| n == name) {
            out.push(name.to_string());
        }
    }
    out
}

fn add_members(into: &mut Vec<String>, more: &[String]) {
    for name in more {
        if !into.contains(name) {
            into.push(name.clone());
        }
    }
}

/// `stored` after `me` saved `incoming`, their whole view (§5).
pub fn apply(stored: &Value, incoming: Value, me: &Member) -> Value {
    let out = if me.sees_all() { apply_all(stored, incoming, me) } else { apply_member(stored, incoming, me) };
    let out = keep_owners(stored, out, me);
    let mut out = keep_projects(stored, out, me);
    // Each person's open tab is their own.
    let stored_orch = stored.get("orch");
    let mut active_of = stored_orch.and_then(|o| o.get(ACTIVE_OF)).and_then(Value::as_object).cloned().unwrap_or_default();
    let sent_active = out.get("orch").and_then(|o| o.get("active")).cloned();
    if !me.is_root() {
        if let Some(active) = sent_active.filter(Value::is_string) {
            active_of.insert(me.name.clone(), active);
        }
        let root_active = stored_orch.and_then(|o| o.get("active")).cloned();
        if out.get("orch").is_some() || root_active.is_some() {
            let orch = orch_mut(&mut out);
            match root_active {
                Some(active) => orch.insert("active".into(), active),
                None => orch.remove("active"),
            };
        }
    }
    if !active_of.is_empty() {
        orch_mut(&mut out).insert(ACTIVE_OF.into(), Value::Object(active_of));
    } else if let Some(orch) = out.get_mut("orch").and_then(Value::as_object_mut) {
        orch.remove(ACTIVE_OF);
    }
    out
}

/// A workspace's shared project (D-020, T-167): `orch.tabs[].project`
/// (`{repo, branch?}`) changes only when a save says so (`null` clears it),
/// so a page that does not know it leaves it as it is; in
/// `orch.tabs[].folders` (`{name: folder}`) each person sets only their own.
/// Its other repos (T-190), `orch.tabs[].repos` (`[{name, repo, branch?,
/// folders?}]`), are kept the same way, each with its own `folders`.
fn keep_projects(stored: &Value, mut out: Value, me: &Member) -> Value {
    let before: HashMap<&str, &Value> = tabs_of(stored).iter().filter_map(|t| Some((id_of(t)?, t))).collect();
    let Some(tabs) = out.get_mut("orch").and_then(|o| o.get_mut("tabs")).and_then(Value::as_array_mut) else {
        return out;
    };
    for tab in tabs.iter_mut() {
        let old = id_of(tab).and_then(|id| before.get(id).copied());
        let Some(object) = tab.as_object_mut() else { continue };
        let old_project = old.and_then(|t| t.get("project")).filter(|p| p.is_object()).cloned();
        let project = match object.get("project") {
            None => old_project,
            Some(Value::Null) => None,
            Some(sent) => clean_project(sent).or(old_project),
        };
        match project {
            Some(project) => object.insert("project".into(), project),
            None => object.remove("project"),
        };
        let folders = merge_folders(old.and_then(|t| t.get("folders")), object.get("folders"), &me.name);
        if folders.is_empty() {
            object.remove("folders");
        } else {
            object.insert("folders".into(), Value::Object(folders));
        }
        let old_repos = old.and_then(|t| t.get("repos")).and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
        let repos = match object.get("repos") {
            None => old_repos.to_vec(),
            Some(Value::Null) => Vec::new(),
            Some(sent) => clean_repos(sent, old_repos, &me.name),
        };
        if repos.is_empty() {
            object.remove("repos");
        } else {
            object.insert("repos".into(), Value::Array(repos));
        }
    }
    out
}

/// `{name: folder}` after `me`'s save: the others' as they were, `me`'s as
/// sent (as it was when the save says nothing of folders).
fn merge_folders(old: Option<&Value>, sent: Option<&Value>, me: &str) -> Map<String, Value> {
    let mut folders = old.and_then(Value::as_object).cloned().unwrap_or_default();
    folders.retain(|name, folder| name != me && clean_folder(folder).is_some());
    let mine = match sent {
        None => old.and_then(|f| f.get(me)).and_then(clean_folder),
        Some(sent) => sent.get(me).and_then(clean_folder),
    };
    if let Some(mine) = mine {
        folders.insert(me.to_string(), json!(mine));
    }
    folders
}

/// The most repos a workspace has besides its project (T-190).
const MAX_REPOS: usize = 10;

/// A workspace's other repos as `me` saved them (T-190): each with a name
/// of its own, an address and branch git takes (one that is not keeps what
/// it had), and the folders, of which `me` sets only their own.
fn clean_repos(sent: &Value, old: &[Value], me: &str) -> Vec<Value> {
    let Some(sent) = sent.as_array() else { return old.to_vec() };
    let name_of = |repo: &Value| repo.get("name").and_then(Value::as_str).map(str::trim).map(str::to_string);
    let mut out: Vec<Value> = Vec::new();
    for entry in sent {
        let Some(name) = name_of(entry).filter(|name| is_repo_name(name)) else { continue };
        if out.len() == MAX_REPOS || out.iter().any(|repo| name_of(repo).is_some_and(|n| n.eq_ignore_ascii_case(&name))) {
            continue;
        }
        let before = old.iter().find(|repo| name_of(repo).as_deref() == Some(name.as_str()));
        let Some(Value::Object(project)) = clean_project(entry).or_else(|| before.and_then(clean_project)) else { continue };
        let mut repo = Map::new();
        repo.insert("name".into(), json!(name));
        repo.extend(project);
        let folders = merge_folders(before.and_then(|r| r.get("folders")), entry.get("folders"), me);
        if !folders.is_empty() {
            repo.insert("folders".into(), Value::Object(folders));
        }
        out.push(Value::Object(repo));
    }
    out
}

/// A repo's name in a workspace: `nervis-api`, at most 40 letters, digits, `-`, `_` and `.`.
fn is_repo_name(name: &str) -> bool {
    (1..=40).contains(&name.len()) && !name.starts_with('.') && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

/// `{repo, branch?}` with a repo address and a branch name git takes, or nothing.
fn clean_project(sent: &Value) -> Option<Value> {
    let repo = sent.get("repo")?.as_str()?.trim();
    pitwall_proto::valid_repo(repo).ok()?;
    let branch = sent.get("branch").and_then(Value::as_str).map(str::trim).filter(|b| !b.is_empty());
    if let Some(branch) = branch {
        pitwall_proto::valid_branch(branch).ok()?;
    }
    Some(match branch {
        Some(branch) => json!({ "repo": repo, "branch": branch }),
        None => json!({ "repo": repo }),
    })
}

/// A folder on someone's computer: an absolute path on one line, at most 500 characters.
fn clean_folder(folder: &Value) -> Option<String> {
    let folder = folder.as_str()?.trim();
    let absolute = folder.starts_with('/') || folder.as_bytes().get(1..3).is_some_and(|b| b[0] == b':' && (b[1] == b'\\' || b[1] == b'/'));
    (absolute && folder.len() <= 500 && !folder.chars().any(char::is_control)).then(|| folder.to_string())
}

/// Owners (D-019) on what a save made of the board: a new node is its
/// maker's, whatever it was sent with; a node keeps the owner it had. A
/// member's save leaves other people's nodes as they were, and the wires
/// between two of them: changed back, removed ones put back (while their
/// tab is there), added ones dropped.
fn keep_owners(stored: &Value, mut out: Value, me: &Member) -> Value {
    let before: HashMap<&str, &Value> = nodes_of(stored).iter().filter_map(|n| Some((id_of(n)?, n))).collect();
    let foreign: HashSet<&str> = if me.sees_all() {
        HashSet::new()
    } else {
        before.iter().filter(|(_, n)| owner_of(n).is_some_and(|o| o != me.name)).map(|(id, _)| *id).collect()
    };
    let tabs: HashSet<String> = tabs_of(&out).iter().filter_map(id_of).map(str::to_string).collect();
    let mut nodes: Vec<Value> = nodes_of(&out).to_vec();
    for node in nodes.iter_mut() {
        let Some(id) = id_of(node).map(str::to_string) else { continue };
        match before.get(id.as_str()) {
            None => set_owner(node, Some(&me.name)),
            Some(old) if foreign.contains(id.as_str()) => *node = (*old).clone(),
            Some(old) => set_owner(node, owner_of(old)),
        }
    }
    let present: HashSet<String> = nodes.iter().filter_map(id_of).map(str::to_string).collect();
    for id in &foreign {
        let old = before[id];
        if !present.contains(*id) && tab_of(old).is_some_and(|t| tabs.contains(t)) {
            nodes.push(old.clone());
        }
    }

    let theirs = |e: &Value| matches!(ends_of(e), (Some(a), Some(b)) if foreign.contains(a) && foreign.contains(b));
    let stored_theirs: HashMap<&str, &Value> = edges_of(stored).iter().filter(|e| theirs(e)).filter_map(|e| Some((id_of(e)?, e))).collect();
    let mut edges: Vec<Value> = Vec::new();
    for edge in edges_of(&out) {
        if !theirs(edge) {
            edges.push(edge.clone());
        } else if let Some(old) = id_of(edge).and_then(|id| stored_theirs.get(id)) {
            edges.push((*old).clone());
        }
    }
    let kept: HashSet<String> = edges.iter().filter_map(id_of).map(str::to_string).collect();
    let exists: HashSet<String> = nodes.iter().filter_map(id_of).map(str::to_string).collect();
    for (id, old) in &stored_theirs {
        if !kept.contains(*id) && matches!(ends_of(old), (Some(a), Some(b)) if exists.contains(a) && exists.contains(b)) {
            edges.push((*old).clone());
        }
    }

    if let Some(object) = out.as_object_mut() {
        object.insert("nodes".into(), Value::Array(nodes));
        object.insert("edges".into(), Value::Array(edges));
    }
    out
}

/// Root or an admin: they see everything, so what they send is the board;
/// only `members` needs care.
fn apply_all(stored: &Value, mut incoming: Value, me: &Member) -> Value {
    let stored_tabs: HashMap<&str, &Value> = tabs_of(stored).iter().filter_map(|t| Some((id_of(t)?, t))).collect();
    let sent_ids: HashSet<String> = tabs_of(&incoming).iter().filter_map(id_of).map(str::to_string).collect();
    // A merge: a tab went and its nodes moved to another, whose members it joins.
    let gone: HashSet<&str> = stored_tabs.keys().copied().filter(|id| !sent_ids.contains(*id)).collect();
    let was_on: HashMap<&str, &str> = nodes_of(stored).iter().filter_map(|n| Some((id_of(n)?, tab_of(n)?))).collect();
    let mut joined: HashMap<String, Vec<String>> = HashMap::new();
    for node in nodes_of(&incoming) {
        let (Some(id), Some(now_on)) = (id_of(node), tab_of(node)) else { continue };
        if let Some(before) = was_on.get(id).filter(|before| gone.contains(**before) && **before != now_on)
            && let Some(members) = stored_tabs.get(before).and_then(|t| members_of(t))
        {
            add_members(joined.entry(now_on.to_string()).or_default(), &members);
        }
    }
    let Some(tabs) = incoming.get_mut("orch").and_then(|o| o.get_mut("tabs")).and_then(Value::as_array_mut) else {
        return incoming;
    };
    for tab in tabs.iter_mut() {
        let Some(id) = id_of(tab).map(str::to_string) else { continue };
        let mut members = match tab.get("members").and_then(Value::as_array) {
            Some(sent) => Some(clean_members(sent)),
            // Pages that do not know `members` leave them out: they stay as they were.
            None => match stored_tabs.get(id.as_str()) {
                Some(before) => members_of(before),
                None => Some(vec![me.name.clone()]),
            },
        };
        if let Some(more) = joined.get(&id) {
            add_members(members.get_or_insert_with(Vec::new), more);
        }
        if let Some(object) = tab.as_object_mut() {
            match members {
                Some(members) => object.insert("members".into(), json!(members)),
                None => object.remove("members"),
            };
        }
    }
    incoming
}

/// A member: their view is replaced, nothing they cannot see is touched.
fn apply_member(stored: &Value, incoming: Value, me: &Member) -> Value {
    let all_tabs: HashSet<&str> = tabs_of(stored).iter().filter_map(id_of).collect();
    let mine: HashSet<&str> = tabs_of(stored).iter().filter(|t| is_in(t, &me.name)).filter_map(id_of).collect();
    let mut sent_tabs: Vec<&Value> = Vec::new();
    let mut sent_seen: HashSet<&str> = HashSet::new();
    // A save without `orch.tabs` leaves the member's tabs as they are.
    let has_tabs = incoming.get("orch").and_then(|o| o.get("tabs")).is_some_and(Value::is_array);
    let their_tabs: Vec<&Value> = if has_tabs {
        tabs_of(&incoming).iter().collect()
    } else {
        tabs_of(stored).iter().filter(|t| is_in(t, &me.name)).collect()
    };
    for tab in their_tabs {
        if let Some(id) = id_of(tab)
            && sent_seen.insert(id)
        {
            sent_tabs.push(tab);
        }
    }
    // Tabs kept and changed, tabs new, and the member's tabs they closed. A
    // closed tab others are in stays as it was, with its nodes: it is theirs too.
    let kept: HashSet<&str> = sent_seen.iter().copied().filter(|id| mine.contains(id)).collect();
    let new_tabs: Vec<&Value> = sent_tabs.iter().copied().filter(|t| id_of(t).is_some_and(|id| !all_tabs.contains(id))).collect();
    let stored_by_id: HashMap<&str, &Value> = tabs_of(stored).iter().filter_map(|t| Some((id_of(t)?, t))).collect();
    let closed_alone: HashSet<&str> = mine
        .iter()
        .copied()
        .filter(|id| !sent_seen.contains(id))
        .filter(|id| stored_by_id.get(id).and_then(|t| members_of(t)).is_some_and(|m| m.iter().all(|n| *n == me.name)))
        .collect();
    let writable: HashSet<&str> = kept.iter().copied().chain(new_tabs.iter().filter_map(|t| id_of(t))).collect();
    let replaced: HashSet<&str> = kept.union(&closed_alone).copied().collect();
    let held: HashSet<&str> = mine.iter().copied().filter(|id| !replaced.contains(id)).collect();

    // Nodes: those on replaced tabs give way to what was sent; the rest stay.
    let untouched: Vec<Value> = nodes_of(stored).iter().filter(|n| !tab_of(n).is_some_and(|t| replaced.contains(t))).cloned().collect();
    let untouched_ids: HashSet<&str> = untouched.iter().filter_map(id_of).collect();
    let mut taken: HashSet<&str> = HashSet::new();
    let accepted: Vec<Value> = nodes_of(&incoming)
        .iter()
        .filter(|n| tab_of(n).is_some_and(|t| writable.contains(t)))
        .filter(|n| id_of(n).is_some_and(|id| !untouched_ids.contains(id) && taken.insert(id)))
        .cloned()
        .collect();
    let accepted_ids: HashSet<&str> = accepted.iter().filter_map(id_of).collect();
    let held_ids: HashSet<&str> = nodes_of(stored).iter().filter(|n| tab_of(n).is_some_and(|t| held.contains(t))).filter_map(id_of).collect();
    let seen_before: HashSet<&str> = nodes_of(stored).iter().filter(|n| tab_of(n).is_some_and(|t| mine.contains(t))).filter_map(id_of).collect();

    // Edges: those the member saw are replaced, but for the ones inside a held tab.
    let both = |e: &Value, set: &HashSet<&str>| matches!(ends_of(e), (Some(a), Some(b)) if set.contains(a) && set.contains(b));
    let mut edges: Vec<Value> = edges_of(stored).iter().filter(|e| !both(e, &seen_before) || both(e, &held_ids)).cloned().collect();
    let edge_ids: HashSet<String> = edges.iter().filter_map(id_of).map(str::to_string).collect();
    let reachable: HashSet<&str> = accepted_ids.union(&held_ids).copied().collect();
    edges.extend(
        edges_of(&incoming)
            .iter()
            .filter(|e| both(e, &reachable) && !both(e, &held_ids))
            .filter(|e| id_of(e).is_some_and(|id| !edge_ids.contains(id)))
            .cloned(),
    );
    let mut nodes = untouched;
    nodes.extend(accepted);
    let exists: HashSet<String> = nodes.iter().filter_map(id_of).map(str::to_string).collect();
    edges.retain(|e| matches!(ends_of(e), (Some(a), Some(b)) if exists.contains(a) && exists.contains(b)));

    // Tabs: in board order; kept ones in the order sent, with their members as they were.
    let mut kept_sent = sent_tabs.iter().filter(|t| id_of(t).is_some_and(|id| kept.contains(id)));
    let mut tabs: Vec<Value> = Vec::new();
    for tab in tabs_of(stored) {
        let id = id_of(tab).unwrap_or_default();
        if closed_alone.contains(id) {
            continue;
        }
        if kept.contains(id) {
            if let Some(sent) = kept_sent.next() {
                let mut sent = (*sent).clone();
                let members = stored_by_id.get(id_of(&sent).unwrap_or_default()).and_then(|t| members_of(t)).unwrap_or_default();
                if let Some(object) = sent.as_object_mut() {
                    object.insert("members".into(), json!(members));
                }
                tabs.push(sent);
            }
            continue;
        }
        tabs.push(tab.clone());
    }
    for tab in &new_tabs {
        let mut tab = (*tab).clone();
        if let Some(object) = tab.as_object_mut() {
            object.insert("members".into(), json!([me.name]));
        }
        tabs.push(tab);
    }

    // Paused terminals: the member's own say goes for theirs.
    let sessions_before: HashSet<&str> = nodes_of(stored).iter().filter(|n| tab_of(n).is_some_and(|t| replaced.contains(t))).filter_map(session_of).collect();
    let sessions_now: HashSet<&str> = nodes.iter().filter(|n| tab_of(n).is_some_and(|t| writable.contains(t))).filter_map(session_of).collect();
    let stored_paused = stored.get("orch").and_then(|o| o.get("paused")).and_then(Value::as_array);
    let sent_paused = incoming.get("orch").and_then(|o| o.get("paused")).and_then(Value::as_array);
    let mut paused: Vec<Value> =
        stored_paused.into_iter().flatten().filter(|s| !s.as_str().is_some_and(|s| sessions_before.contains(s))).cloned().collect();
    for session in sent_paused.into_iter().flatten() {
        if session.as_str().is_some_and(|s| sessions_now.contains(s)) && !paused.contains(session) {
            paused.push(session.clone());
        }
    }

    let mut out = stored.clone();
    if let Some(object) = out.as_object_mut() {
        object.insert("nodes".into(), Value::Array(nodes));
        object.insert("edges".into(), Value::Array(edges));
    }
    let had_paused = stored_paused.is_some() || sent_paused.is_some();
    let sent_active = incoming.get("orch").and_then(|o| o.get("active")).and_then(Value::as_str).filter(|a| writable.contains(a) || held.contains(a)).map(str::to_string);
    let orch = orch_mut(&mut out);
    orch.insert("tabs".into(), Value::Array(tabs));
    if had_paused {
        orch.insert("paused".into(), Value::Array(paused));
    }
    // `apply` moves it to `active_of`.
    match sent_active {
        Some(active) => orch.insert("active".into(), Value::String(active)),
        None => orch.remove("active"),
    };
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::team::Role;

    fn person(name: &str, role: Role) -> Member {
        Member { name: name.into(), display: name.to_uppercase(), role, admin_until: None }
    }

    fn node(id: &str, tab: &str) -> Value {
        json!({ "id": id, "type": "text", "text": id, "x": 0, "y": 0, "width": 10, "height": 10, "orch": { "kind": "note", "tab": tab } })
    }

    fn terminal(id: &str, tab: &str, session: &str) -> Value {
        json!({ "id": id, "type": "text", "x": 0, "y": 0, "width": 10, "height": 10, "orch": { "kind": "terminal", "tab": tab, "session": session } })
    }

    fn edge(id: &str, from: &str, to: &str) -> Value {
        json!({ "id": id, "fromNode": from, "toNode": to })
    }

    fn ids(list: &Value) -> Vec<&str> {
        list.as_array().unwrap().iter().filter_map(id_of).collect()
    }

    /// Root's old tab, Bəşir's, Ömər's; a wire across Bəşir's and Ömər's.
    fn board() -> Value {
        json!({
            "nodes": [node("r1", "w1"), node("b1", "ws-besir"), node("b2", "ws-besir"), terminal("o1", "ws-omer", "s-o")],
            "edges": [edge("e1", "b1", "b2"), edge("x", "b1", "o1")],
            "orch": {
                "version": 1, "project": "Pitwall", "active": "w1", "paused": ["s-o"],
                "tabs": [
                    { "id": "w1", "name": "Main" },
                    { "id": "ws-besir", "name": "Bəşir", "members": ["besir"] },
                    { "id": "ws-omer", "name": "Ömər", "members": ["omer"] }
                ]
            }
        })
    }

    #[test]
    fn a_tabs_other_repos_are_kept_and_each_person_sets_only_their_own_folder_in_them() {
        let besir = person("besir", Role::Member);
        let omer = person("omer", Role::Member);
        let mut stored = board();
        let tab = |board: &Value| tabs_of(board).iter().find(|t| id_of(t) == Some("ws-besir")).cloned().unwrap();
        let set = |board: &mut Value, key: &str, value: Value| {
            let tabs = board["orch"]["tabs"].as_array_mut().unwrap();
            let tab = tabs.iter_mut().find(|t| id_of(t) == Some("ws-besir")).unwrap();
            tab.as_object_mut().unwrap().insert(key.into(), value);
        };
        set(&mut stored, "members", json!(["besir", "omer"]));
        set(&mut stored, "project", json!({ "repo": "git@github.com:team/nervis.git" }));

        // Bəşir adds the API's repo with his folder; Ömər's folder, a bad name, a bad address and a twin are not taken.
        let mut sent = view(&stored, &besir);
        set(&mut sent, "repos", json!([
            { "name": "nervis-api", "repo": "https://github.com/team/nervis-api.git", "branch": "dev",
              "folders": { "besir": "/home/besir/nervis-api", "omer": "/tmp/evil" } },
            { "name": "../x", "repo": "git@github.com:team/x.git" },
            { "name": "bad", "repo": "ext::sh -c x" },
            { "name": "NERVIS-API", "repo": "git@github.com:team/other.git" },
        ]));
        let stored = apply(&stored, sent, &besir);
        assert_eq!(tab(&stored)["repos"], json!([{ "name": "nervis-api", "repo": "https://github.com/team/nervis-api.git", "branch": "dev", "folders": { "besir": "/home/besir/nervis-api" } }]));
        assert_eq!(tab(&stored)["project"]["repo"], "git@github.com:team/nervis.git", "the project is as it was");

        // Ömər sets his folder; a page from before T-190 leaves the repos as they are.
        let mut sent = view(&stored, &omer);
        let mut repos = tab(&sent)["repos"].clone();
        repos[0]["folders"] = json!({ "omer": "C:\\code\\nervis-api", "besir": "/tmp/evil" });
        set(&mut sent, "repos", repos);
        let stored = apply(&stored, sent, &omer);
        assert_eq!(tab(&stored)["repos"][0]["folders"], json!({ "besir": "/home/besir/nervis-api", "omer": "C:\\code\\nervis-api" }));
        let mut old_page = view(&stored, &besir);
        old_page["orch"]["tabs"].as_array_mut().unwrap().iter_mut().for_each(|t| {
            t.as_object_mut().unwrap().remove("repos");
        });
        let stored = apply(&stored, old_page, &besir);
        assert_eq!(tab(&stored)["repos"][0]["folders"]["omer"], "C:\\code\\nervis-api");

        // A bad address keeps what the repo had; removing it takes its folders too.
        let mut sent = view(&stored, &besir);
        let mut repos = tab(&sent)["repos"].clone();
        repos[0]["repo"] = json!("--upload-pack=x");
        set(&mut sent, "repos", repos);
        let stored = apply(&stored, sent, &besir);
        assert_eq!(tab(&stored)["repos"][0]["repo"], "https://github.com/team/nervis-api.git");
        let mut sent = view(&stored, &besir);
        set(&mut sent, "repos", json!([]));
        let stored = apply(&stored, sent, &besir);
        assert!(tab(&stored).get("repos").is_none());
    }

    #[test]
    fn a_tabs_project_is_set_by_its_people_and_each_sets_only_their_own_folder() {
        let besir = person("besir", Role::Member);
        let omer = person("omer", Role::Member);
        let root = person("k4", Role::Root);
        let mut stored = board();
        let tab = |board: &Value| tabs_of(board).iter().find(|t| id_of(t) == Some("ws-besir")).cloned().unwrap();
        let set = |board: &mut Value, key: &str, value: Value| {
            let tabs = board["orch"]["tabs"].as_array_mut().unwrap();
            let tab = tabs.iter_mut().find(|t| id_of(t) == Some("ws-besir")).unwrap();
            tab.as_object_mut().unwrap().insert(key.into(), value);
        };
        let drop = |board: &mut Value, key: &str| {
            let tabs = board["orch"]["tabs"].as_array_mut().unwrap();
            tabs.iter_mut().find(|t| id_of(t) == Some("ws-besir")).unwrap().as_object_mut().unwrap().remove(key);
        };
        set(&mut stored, "members", json!(["besir", "omer"]));

        // Bəşir sets the project and his folder; Ömər's he cannot set.
        let mut sent = view(&stored, &besir);
        set(&mut sent, "project", json!({ "repo": "git@github.com:team/app.git", "branch": "main" }));
        set(&mut sent, "folders", json!({ "besir": "/home/besir/app", "omer": "/tmp/evil" }));
        let stored = apply(&stored, sent, &besir);
        assert_eq!(tab(&stored)["project"], json!({ "repo": "git@github.com:team/app.git", "branch": "main" }));
        assert_eq!(tab(&stored)["folders"], json!({ "besir": "/home/besir/app" }));

        // Ömər sets his; a page that does not know projects leaves both as they are.
        let mut sent = view(&stored, &omer);
        set(&mut sent, "folders", json!({ "omer": "C:\\code\\app" }));
        let stored = apply(&stored, sent, &omer);
        assert_eq!(tab(&stored)["folders"], json!({ "besir": "/home/besir/app", "omer": "C:\\code\\app" }));
        let mut old_page = view(&stored, &besir);
        drop(&mut old_page, "project");
        drop(&mut old_page, "folders");
        let stored = apply(&stored, old_page, &besir);
        assert_eq!(tab(&stored)["project"]["repo"], "git@github.com:team/app.git");
        assert_eq!(tab(&stored)["folders"]["besir"], "/home/besir/app");

        // A bad address or folder is not taken; root clears the project but not Bəşir's folder.
        let mut sent = view(&stored, &besir);
        set(&mut sent, "project", json!({ "repo": "ext::sh -c x" }));
        set(&mut sent, "folders", json!({ "besir": "relative/path" }));
        let stored = apply(&stored, sent, &besir);
        assert_eq!(tab(&stored)["project"]["repo"], "git@github.com:team/app.git");
        assert_eq!(tab(&stored)["folders"], json!({ "omer": "C:\\code\\app" }), "a bad folder clears one's own");
        let mut sent = stored.clone();
        set(&mut sent, "project", Value::Null);
        set(&mut sent, "folders", json!({}));
        let stored = apply(&stored, sent, &root);
        assert!(tab(&stored).get("project").is_none());
        assert_eq!(tab(&stored)["folders"], json!({ "omer": "C:\\code\\app" }));
    }

    #[test]
    fn a_member_sees_their_tabs_only() {
        let besir = person("besir", Role::Member);
        let seen = view(&board(), &besir);
        assert_eq!(ids(&seen["orch"]["tabs"]), ["ws-besir"]);
        assert_eq!(ids(&seen["nodes"]), ["b1", "b2"]);
        assert_eq!(ids(&seen["edges"]), ["e1"]);
        assert_eq!(seen["orch"]["active"], "ws-besir");
        assert_eq!(seen["orch"]["paused"], json!([]));
        let root = view(&board(), &person("k4", Role::Root));
        assert_eq!(ids(&root["nodes"]).len(), 4);
        assert_eq!(root["orch"]["active"], "w1");
        let admin = view(&board(), &person("omer", Role::Admin));
        assert_eq!(ids(&admin["orch"]["tabs"]).len(), 3, "an admin sees every tab");
    }

    #[test]
    fn a_members_save_touches_nothing_they_cannot_see() {
        let besir = person("besir", Role::Member);
        let mut sent = view(&board(), &besir);
        // b2 goes, b3 comes; a node forged onto Ömər's tab and one reusing his id are dropped.
        sent["nodes"] = json!([node("b1", "ws-besir"), node("b3", "ws-besir"), node("evil", "ws-omer"), node("o1", "ws-besir")]);
        sent["edges"] = json!([edge("e2", "b1", "b3"), edge("e3", "b3", "o1")]);
        sent["orch"]["tabs"][0]["members"] = json!(["besir", "omer"]);
        sent["orch"]["tabs"][0]["name"] = json!("Bəşirin işi");
        let after = apply(&board(), sent, &besir);
        assert_eq!(ids(&after["nodes"]), ["r1", "o1", "b1", "b3"]);
        assert_eq!(after["nodes"][1]["orch"]["tab"], "ws-omer", "Ömər's node is his still");
        // e1 went with b2; the old wire to Ömər's node stays, a new one is not made.
        assert_eq!(ids(&after["edges"]), ["x", "e2"]);
        assert_eq!(after["orch"]["tabs"][1]["name"], "Bəşirin işi");
        assert_eq!(after["orch"]["tabs"][1]["members"], json!(["besir"]), "a member does not change members");
        assert_eq!(after["orch"]["paused"], json!(["s-o"]));
        assert_eq!(after["orch"]["active"], "w1", "root's open tab stays");
        assert_eq!(after["orch"]["active_of"]["besir"], "ws-besir");
        assert_eq!(view(&after, &person("omer", Role::Member)), view(&board(), &person("omer", Role::Member)));
    }

    #[test]
    fn a_save_without_tabs_keeps_them() {
        let besir = person("besir", Role::Member);
        let after = apply(&board(), json!({ "nodes": [node("b9", "ws-besir")], "edges": [] }), &besir);
        assert_eq!(ids(&after["orch"]["tabs"]), ["w1", "ws-besir", "ws-omer"]);
        assert_eq!(ids(&after["nodes"]), ["r1", "o1", "b9"]);
    }

    #[test]
    fn a_new_tab_is_its_makers() {
        let besir = person("besir", Role::Member);
        let mut sent = view(&board(), &besir);
        sent["orch"]["tabs"].as_array_mut().unwrap().push(json!({ "id": "w-new", "name": "Yeni", "members": ["omer"] }));
        sent["orch"]["tabs"].as_array_mut().unwrap().push(json!({ "id": "ws-omer", "name": "taken" }));
        sent["nodes"].as_array_mut().unwrap().push(node("n1", "w-new"));
        sent["orch"]["active"] = json!("w-new");
        let after = apply(&board(), sent, &besir);
        let tabs = &after["orch"]["tabs"];
        assert_eq!(ids(tabs), ["w1", "ws-besir", "ws-omer", "w-new"]);
        assert_eq!(tabs[3]["members"], json!(["besir"]));
        assert_eq!(tabs[2]["name"], "Ömər", "another's tab id is not taken over");
        assert_eq!(view(&after, &besir)["orch"]["active"], "w-new");
        assert!(ids(&after["nodes"]).contains(&"n1"));
    }

    #[test]
    fn closing_a_shared_tab_leaves_it_to_the_others() {
        let besir = person("besir", Role::Member);
        let mut shared = board();
        shared["orch"]["tabs"][2]["members"] = json!(["omer", "besir"]);
        let mut sent = view(&shared, &besir);
        sent["orch"]["tabs"] = json!([sent["orch"]["tabs"][0].clone()]);
        sent["nodes"] = json!([node("b1", "ws-besir"), node("b2", "ws-besir")]);
        let after = apply(&shared, sent, &besir);
        assert_eq!(ids(&after["orch"]["tabs"]), ["w1", "ws-besir", "ws-omer"]);
        assert!(ids(&after["nodes"]).contains(&"o1"));
        assert_eq!(after["orch"]["paused"], json!(["s-o"]));
        // Closing the one only they are in deletes it and its nodes.
        let mut sent = view(&after, &besir);
        sent["orch"]["tabs"] = json!([]);
        sent["nodes"] = json!([]);
        let after = apply(&after, sent, &besir);
        assert_eq!(ids(&after["orch"]["tabs"]), ["w1", "ws-omer"]);
        assert_eq!(ids(&after["nodes"]), ["r1", "o1"]);
    }

    #[test]
    fn merging_shares_the_target_with_both() {
        let root = person("k4", Role::Root);
        let mut sent = view(&board(), &root);
        // As the page does it: Ömər's tab goes, its node moves; the page sends no members at all.
        let tabs: Vec<Value> = sent["orch"]["tabs"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|t| t["id"] != "ws-omer")
            .map(|t| json!({ "id": t["id"], "name": t["name"] }))
            .collect();
        sent["orch"]["tabs"] = json!(tabs);
        sent["nodes"][3]["orch"]["tab"] = json!("ws-besir");
        let after = apply(&board(), sent, &root);
        assert_eq!(after["orch"]["tabs"][1]["members"], json!(["besir", "omer"]));
        assert!(after["orch"]["tabs"][0].get("members").is_none(), "root's old tab stays root's");
        let omer = view(&after, &person("omer", Role::Member));
        assert_eq!(ids(&omer["nodes"]), ["b1", "b2", "o1"]);
        assert_eq!(ids(&omer["edges"]), ["e1", "x"]);
        assert_eq!(view(&after, &person("besir", Role::Member))["nodes"], omer["nodes"]);
    }

    #[test]
    fn root_sets_members_and_its_new_tabs_are_its_own() {
        let root = person("k4", Role::Root);
        let mut sent = view(&board(), &root);
        sent["orch"]["tabs"][2]["members"] = json!(["omer", "besir", "Bad Name", "omer"]);
        sent["orch"]["tabs"].as_array_mut().unwrap().push(json!({ "id": "r2", "name": "Root 2" }));
        sent["orch"]["active"] = json!("r2");
        let after = apply(&board(), sent, &root);
        assert_eq!(after["orch"]["tabs"][2]["members"], json!(["omer", "besir"]));
        assert_eq!(after["orch"]["tabs"][3]["members"], json!(["k4"]));
        assert_eq!(after["orch"]["active"], "r2");
        // An admin's open tab is their own.
        let admin = person("omer", Role::Admin);
        let mut sent = view(&after, &admin);
        sent["orch"]["active"] = json!("ws-omer");
        let later = apply(&after, sent, &admin);
        assert_eq!(later["orch"]["active"], "r2");
        assert_eq!(view(&later, &admin)["orch"]["active"], "ws-omer");
        assert!(view(&later, &root)["orch"].get("active_of").is_none());
    }

    #[test]
    fn everyone_gets_a_workspace_once() {
        let mut empty = json!({ "nodes": [], "edges": [] });
        let besir = person("besir", Role::Member);
        assert!(ensure_own_tab(&mut empty, &besir));
        assert!(!ensure_own_tab(&mut empty, &besir));
        assert_eq!(empty["orch"]["tabs"], json!([{ "id": "ws-besir", "name": "BESIR", "members": ["besir"] }]));
        let root = person("k4", Role::Root);
        assert!(ensure_own_tab(&mut empty, &root));
        assert_eq!(empty["orch"]["tabs"][1]["id"], "ws-k4");
        let mut old = board();
        assert!(!ensure_own_tab(&mut old, &root), "an old tab without members is root's");
        // A taken id gets a number.
        let mut taken = json!({ "nodes": [], "edges": [], "orch": { "tabs": [{ "id": "ws-ali", "members": ["k4"] }] } });
        assert!(ensure_tab(&mut taken, "ali", "Əli"));
        assert_eq!(taken["orch"]["tabs"][1]["id"], "ws-ali-2");
    }

    #[test]
    fn the_version_follows_the_view() {
        let besir = person("besir", Role::Member);
        let omer = person("omer", Role::Member);
        let before = board();
        let mut sent = view(&before, &omer);
        sent["nodes"].as_array_mut().unwrap().push(node("o2", "ws-omer"));
        let after = apply(&before, sent, &omer);
        assert_eq!(version(&view(&before, &besir)), version(&view(&after, &besir)), "Ömər's save does not change Bəşir's view");
        assert_ne!(version(&view(&before, &omer)), version(&view(&after, &omer)));
    }
}
