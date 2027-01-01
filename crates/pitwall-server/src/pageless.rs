//! The board tools an agent keeps while its person's page is closed (T-173).
//!
//! The page carries out the board tools, so a person who closes the browser
//! at night used to leave every agent with «the board is not open». In
//! server mode the board file and the sessions are on the server, which is
//! enough for three of them:
//!
//! - `board_status`: the agent's workspace, its teams and who it may message;
//! - `read_terminal`: a card's screen, found by name in the agent's tab;
//! - `send_message`: `[name]: text` and Enter into a card wired to the agent.
//!
//! The rules are the page's (`web/src/team.ts`): a card is found by name in
//! the caller's tab, and messages go only along wires, through an
//! orchestrator the two share or between lead and worker. Spawning,
//! stopping, web tiles and questions change the board, which only the page
//! does: they wait for it.

use std::collections::HashSet;

use serde_json::Value;

/// A terminal card as the board file keeps it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Card {
    pub id: String,
    pub tab: String,
    pub name: String,
    pub agent: String,
    pub session: Option<String>,
    pub lead: Option<String>,
    pub group: Option<String>,
    pub main: bool,
}

fn nodes(board: &Value) -> &[Value] {
    board.get("nodes").and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

fn edges(board: &Value) -> &[Value] {
    board.get("edges").and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

fn orch<'a>(node: &'a Value, key: &str) -> Option<&'a str> {
    node.get("orch").and_then(|o| o.get(key)).and_then(Value::as_str)
}

fn id(node: &Value) -> &str {
    node.get("id").and_then(Value::as_str).unwrap_or_default()
}

/// The terminal cards, in board order.
pub fn cards(board: &Value) -> Vec<Card> {
    nodes(board)
        .iter()
        .filter(|node| orch(node, "kind") == Some("terminal"))
        .map(|node| Card {
            id: id(node).to_string(),
            tab: orch(node, "tab").unwrap_or_default().to_string(),
            name: orch(node, "name").unwrap_or_default().to_string(),
            agent: orch(node, "agent").unwrap_or_default().to_string(),
            session: orch(node, "session").filter(|s| !s.is_empty()).map(str::to_string),
            lead: orch(node, "lead").map(str::to_string),
            group: orch(node, "group").map(str::to_string),
            main: node.get("orch").and_then(|o| o.get("main")).and_then(Value::as_bool) == Some(true),
        })
        .collect()
}

/// The card of terminal `session`.
pub fn card_of(board: &Value, session: &str) -> Option<Card> {
    cards(board).into_iter().find(|card| card.session.as_deref() == Some(session))
}

/// A card in `tab` by its name, as `board_view::session_named` matches it.
pub fn card_named(board: &Value, tab: &str, name: &str) -> Option<Card> {
    let sid = crate::board_view::session_named(board, tab, name);
    let wanted = name.trim().to_lowercase().replace('\u{307}', "");
    cards(board)
        .into_iter()
        .filter(|card| card.tab == tab)
        .find(|card| match &sid {
            Some(sid) => card.session.as_deref() == Some(sid.as_str()),
            None => card.name.trim().to_lowercase().replace('\u{307}', "") == wanted,
        })
}

/// The workspace's name.
pub fn tab_name(board: &Value, tab: &str) -> String {
    board
        .get("orch")
        .and_then(|o| o.get("tabs"))
        .and_then(Value::as_array)
        .and_then(|tabs| tabs.iter().find(|t| t.get("id").and_then(Value::as_str) == Some(tab)))
        .and_then(|t| t.get("name"))
        .and_then(Value::as_str)
        .unwrap_or(tab)
        .to_string()
}

/// The orchestrators (id, name) wired to `card` or to its group.
pub fn hubs_of(board: &Value, card: &Card) -> Vec<(String, String)> {
    let ends: Vec<&str> = std::iter::once(card.id.as_str()).chain(card.group.as_deref()).collect();
    let wired: HashSet<&str> = edges(board)
        .iter()
        .filter(|e| orch(e, "kind") == Some("wire"))
        .filter(|e| e.get("toNode").and_then(Value::as_str).is_some_and(|to| ends.contains(&to)))
        .filter_map(|e| e.get("fromNode").and_then(Value::as_str))
        .collect();
    nodes(board)
        .iter()
        .filter(|node| orch(node, "kind") == Some("orchestrator") && wired.contains(id(node)))
        .map(|node| (id(node).to_string(), orch(node, "name").unwrap_or_default().to_string()))
        .collect()
}

/// The cards of orchestrator `hub`'s team: wired to it, or in a group wired to it.
fn team(board: &Value, hub: &str) -> Vec<Card> {
    let members: HashSet<&str> = edges(board)
        .iter()
        .filter(|e| orch(e, "kind") == Some("wire") && e.get("fromNode").and_then(Value::as_str) == Some(hub))
        .filter_map(|e| e.get("toNode").and_then(Value::as_str))
        .collect();
    cards(board)
        .into_iter()
        .filter(|card| members.contains(card.id.as_str()) || card.group.as_deref().is_some_and(|g| members.contains(g)))
        .collect()
}

/// May `from` message `to`: one leads the other, or they share an orchestrator.
pub fn may_talk(board: &Value, from: &Card, to: &Card) -> bool {
    if from.id == to.id {
        return false;
    }
    if to.lead.as_deref() == Some(from.id.as_str()) || from.lead.as_deref() == Some(to.id.as_str()) {
        return true;
    }
    let mine: HashSet<String> = hubs_of(board, from).into_iter().map(|(id, _)| id).collect();
    hubs_of(board, to).into_iter().any(|(id, _)| mine.contains(&id))
}

/// Reminds the main agent to say what it does, and that its results go to the person with `reply`.
/// The page's `board_status` (`web/src/team.ts`, `SAY_MAIN` and `SAY`) has the same words: change both (T-213, T-216).
pub const SAY_MAIN: &str = "At each step of your work call say with one short line about what you are doing now, e.g. «App.tsx oxuyuram» or «testlər keçdi». Answers, results and suggestions do not go in say: write them to the person with reply.";

/// The same for every other agent: most have no `reply`, their results go to their lead.
pub const SAY: &str = "At each step of your work call say with one short line about what you are doing now, e.g. «App.tsx oxuyuram» or «testlər keçdi». Answers, results and suggestions do not go in say: send them to your lead with send_message.";

/// What the page says when it is closed, at the end of `board_status`.
pub const CLOSED: &str = "The person's board page is closed, so the server answers: board_status, read_terminal, send_message, card_changes and the task tools work, ask_human leaves the question for the person and reply leaves your words in their Thread; say is not kept; spawn_agent, stop_agent and open_web wait until the page is open again.";

/// `board_status` without the page: `state` says how a card is (working, ready, ended).
pub fn describe(board: &Value, me: &Card, state: impl Fn(&Card) -> &'static str) -> String {
    let all = cards(board);
    let here: Vec<&Card> = all.iter().filter(|card| card.tab == me.tab).collect();
    let line = |card: &Card| {
        let lead = card.lead.as_deref().and_then(|lead| all.iter().find(|c| c.id == lead)).map(|c| format!(", lead «{}»", c.name)).unwrap_or_default();
        let you = if card.id == me.id { " (you)" } else { "" };
        format!("- «{}»{you}: {}, {}{lead}", card.name, card.agent, state(card))
    };
    let mut out = vec![format!("Workspace «{}». You are «{}» ({}).", tab_name(board, &me.tab), me.name, me.agent)];
    if me.main {
        out.push("You are the main agent of this workspace: the person gives you tasks from the board's command bar.".into());
    }
    let mut seen = HashSet::new();
    let hubs = nodes(board).iter().filter(|node| orch(node, "kind") == Some("orchestrator") && orch(node, "tab") == Some(me.tab.as_str()));
    for hub in hubs {
        let members = team(board, id(hub));
        let yours = if members.iter().any(|c| c.id == me.id) { " (your team)" } else { "" };
        out.push(String::new());
        out.push(format!("Orchestrator «{}»{yours}:", orch(hub, "name").unwrap_or_default()));
        if members.is_empty() {
            out.push("- (nobody wired)".into());
        }
        for card in &members {
            seen.insert(card.id.clone());
            out.push(line(card));
        }
    }
    let loose: Vec<&&Card> = here.iter().filter(|card| !seen.contains(&card.id)).collect();
    if !loose.is_empty() {
        out.push(String::new());
        out.push("Not wired to an orchestrator:".into());
        for card in loose {
            out.push(line(card));
        }
    }
    let talk: Vec<String> = here.iter().filter(|card| may_talk(board, me, card)).map(|card| format!("«{}»", card.name)).collect();
    out.push(String::new());
    out.push(format!("You may message: {}.", if talk.is_empty() { "nobody yet".to_string() } else { talk.join(", ") }));
    out.push(if me.main { SAY_MAIN } else { SAY }.into());
    out.push(CLOSED.into());
    out.join("\n")
}

/// The message as it is typed: one line, at most 4000 characters, `[from]: …`.
pub fn message(from: &str, text: &str) -> Option<String> {
    let body: String = text.trim().chars().take(4000).collect();
    let body = body.split('\n').map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>().join(" ⏎ ");
    (!body.is_empty()).then(|| format!("[{from}]: {body}"))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    /// A workspace with a planner leading a team through an orchestrator,
    /// a group wired to it, a loose card, and a card in another tab.
    fn board() -> Value {
        json!({
            "nodes": [
                { "id": "hub", "orch": { "kind": "orchestrator", "tab": "ws", "name": "Planner komandası" } },
                { "id": "p", "orch": { "kind": "terminal", "tab": "ws", "name": "Planner", "agent": "claude", "session": "s-p", "main": true, "group": null } },
                { "id": "w", "orch": { "kind": "terminal", "tab": "ws", "name": "İşçi 1", "agent": "codex", "session": "s-w", "lead": "p", "group": null } },
                { "id": "g", "orch": { "kind": "group", "tab": "ws" } },
                { "id": "t", "orch": { "kind": "terminal", "tab": "ws", "name": "Test", "agent": "agy", "session": "s-t", "group": "g" } },
                { "id": "loose", "orch": { "kind": "terminal", "tab": "ws", "name": "Tək", "agent": "shell", "session": "s-l", "group": null } },
                { "id": "other", "orch": { "kind": "terminal", "tab": "ws-2", "name": "Gizli", "agent": "claude", "session": "s-o", "group": null } }
            ],
            "edges": [
                { "id": "e1", "fromNode": "hub", "toNode": "p", "orch": { "kind": "wire" } },
                { "id": "e2", "fromNode": "hub", "toNode": "w", "orch": { "kind": "wire" } },
                { "id": "e3", "fromNode": "hub", "toNode": "g", "orch": { "kind": "wire" } },
                { "id": "a1", "fromNode": "loose", "toNode": "p", "orch": { "kind": "arrow" } }
            ],
            "orch": { "tabs": [{ "id": "ws", "name": "Komanda" }, { "id": "ws-2", "name": "Başqa" }] }
        })
    }

    #[test]
    fn the_status_says_the_team_and_whom_to_message() {
        let board = board();
        let me = card_of(&board, "s-p").unwrap();
        let state = |card: &Card| if card.id == "t" { "ended" } else { "working" };
        let text = describe(&board, &me, state);
        assert_eq!(
            text,
            format!(
                "Workspace «Komanda». You are «Planner» (claude).\n\
                 You are the main agent of this workspace: the person gives you tasks from the board's command bar.\n\
                 \n\
                 Orchestrator «Planner komandası» (your team):\n\
                 - «Planner» (you): claude, working\n\
                 - «İşçi 1»: codex, working, lead «Planner»\n\
                 - «Test»: agy, ended\n\
                 \n\
                 Not wired to an orchestrator:\n\
                 - «Tək»: shell, working\n\
                 \n\
                 You may message: «İşçi 1», «Test».\n{SAY_MAIN}\n{CLOSED}"
            )
        );
        let worker = describe(&board, &card_of(&board, "s-w").unwrap(), state);
        assert!(worker.ends_with(&format!("\n{SAY}\n{CLOSED}")), "{worker}");
        assert!(!worker.contains(SAY_MAIN), "{worker}");
    }

    #[test]
    fn the_page_reminds_of_say_in_the_same_words() {
        let page = include_str!("../../../web/src/team.ts");
        for (name, words) in [("SAY_MAIN", SAY_MAIN), ("SAY", SAY)] {
            assert!(page.contains(&format!("const {name} = '{words}'")), "web/src/team.ts: {name} differs");
        }
    }

    #[test]
    fn messages_go_along_wires_and_names_stay_in_their_tab() {
        let board = board();
        let card = |sid: &str| card_of(&board, sid).unwrap();
        assert!(may_talk(&board, &card("s-w"), &card("s-p")), "worker to lead");
        assert!(may_talk(&board, &card("s-t"), &card("s-w")), "through the group's orchestrator");
        assert!(!may_talk(&board, &card("s-l"), &card("s-p")), "an arrow is not a wire");
        assert!(!may_talk(&board, &card("s-p"), &card("s-p")), "not to oneself");
        assert_eq!(card_named(&board, "ws", " işçi 1 ").map(|c| c.id), Some("w".into()));
        assert_eq!(card_named(&board, "ws", "Gizli"), None);
        assert_eq!(tab_name(&board, "ws-2"), "Başqa");
    }

    #[test]
    fn a_message_is_one_line_with_its_sender() {
        assert_eq!(message("İşçi 1", "  hazırdır\n\n  testlər keçir \n").as_deref(), Some("[İşçi 1]: hazırdır ⏎ testlər keçir"));
        assert_eq!(message("x", " \n "), None);
        assert_eq!(message("x", &"a".repeat(5000)).unwrap().len(), "[x]: ".len() + 4000);
    }
}
