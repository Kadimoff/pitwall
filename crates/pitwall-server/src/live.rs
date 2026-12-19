//! Server mode: the board live (T-208), `/ws/board` in
//! `docs/server-rejimi.md` §5. Asking every two seconds (T-157) let a change
//! reach the others in one to three seconds, and a dragged card only moved
//! for them once it was let go. On this socket:
//!
//! - when anyone's save is stored, every page gets its person's own view of
//!   the board at once (`{"t":"board","version","board"}`), the same one
//!   `GET /api/board` gives, and only when that view changed;
//! - a page dragging cards sends where they are (`{"t":"move","tab","nodes"}`)
//!   a few dozen times a second; the server passes it on to the other pages
//!   that see the tab, which show the cards there until the save comes. Only
//!   cards the sender may move go on: their own, those from before owners, any
//!   for root and admins. Nothing of a move is written down.
//!
//! The page keeps asking now and then, so a socket that drops loses nothing.

use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::broadcast::{self, error::RecvError};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use crate::board_view;
use crate::team::Member;

/// Most cards one move may carry, and the longest card id.
const MAX_CARDS: usize = 200;
const MAX_ID: usize = 128;
/// Moves closer together than this are dropped: the page sends about 25 a second.
const MOVE_GAP: Duration = Duration::from_millis(20);
/// A ping this often keeps proxies (Cloudflare closes a quiet socket at 100 s) from ending the socket.
const PING_EVERY: Duration = Duration::from_secs(25);

/// What happened to the board, for every open socket.
#[derive(Clone)]
pub(crate) enum Event {
    /// The team's board as it was just stored.
    Saved(Arc<Value>),
    /// Cards someone is dragging, from socket `from`.
    Moved { from: u64, by: Arc<str>, tab: Arc<str>, nodes: Arc<Value> },
}

/// The board's open sockets.
pub(crate) struct Live {
    events: broadcast::Sender<Event>,
    next: AtomicU64,
}

impl Default for Live {
    fn default() -> Self {
        Self { events: broadcast::channel(256).0, next: AtomicU64::new(1) }
    }
}

impl Live {
    /// Tells every open socket the board was stored as `board`.
    pub(crate) fn saved(&self, board: &Value) {
        // No socket open is fine: nobody to tell.
        let _ = self.events.send(Event::Saved(Arc::new(board.clone())));
    }

    /// What a socket hears; take it before reading the board it starts from,
    /// so a save in between is not missed.
    pub(crate) fn listen(&self) -> broadcast::Receiver<Event> {
        self.events.subscribe()
    }

    fn id(&self) -> u64 {
        self.next.fetch_add(1, Ordering::Relaxed)
    }
}

#[derive(Debug, Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
enum FromPage {
    Move { tab: String, nodes: Vec<Place> },
}

#[derive(Debug, Deserialize)]
struct Place {
    id: String,
    x: f64,
    y: f64,
}

/// The cards of a move `me` may pass on: on tab `tab`, which `me` sees, and
/// theirs to move. `None` when nothing of it may go.
fn allowed(board: &Value, me: &Member, tab: &str, places: &[Place]) -> Option<Value> {
    if !board_view::sees_tab(board, me, tab) {
        return None;
    }
    let nodes = board.get("nodes").and_then(Value::as_array)?;
    let kept: Vec<Value> = places
        .iter()
        .take(MAX_CARDS)
        .filter(|p| p.id.len() <= MAX_ID && p.x.is_finite() && p.y.is_finite())
        .filter(|p| {
            nodes.iter().any(|node| {
                node.get("id").and_then(Value::as_str) == Some(p.id.as_str())
                    && node.get("orch").and_then(|o| o.get("tab")).and_then(Value::as_str) == Some(tab)
                    && (me.sees_all() || board_view::owner_of(node).is_none_or(|owner| owner == me.name))
            })
        })
        .map(|p| json!({ "id": p.id, "x": p.x, "y": p.y }))
        .collect();
    (!kept.is_empty()).then_some(Value::Array(kept))
}

/// One page's socket: `me`'s view after every save, others' moves on the
/// tabs `me` sees; `me`'s own moves out. `board` is the board as it was
/// when `events` started listening.
pub(crate) async fn serve(mut socket: WebSocket, me: Member, live: Arc<Live>, mut events: broadcast::Receiver<Event>, board: Value, stop: CancellationToken) {
    let id = live.id();
    let mut board = Arc::new(board);
    let mut sent = crate::view_version(&board_view::view(&board, &me));
    // The page compares it with its own and asks if it is behind.
    if send(&mut socket, json!({ "t": "hello", "version": sent })).await.is_err() {
        return;
    }
    let by: Arc<str> = Arc::from(me.name.as_str());
    let mut last_move: Option<Instant> = None;
    let mut ping = tokio::time::interval_at(Instant::now() + PING_EVERY, PING_EVERY);
    loop {
        tokio::select! {
            () = stop.cancelled() => break,
            _ = ping.tick() => {
                if socket.send(Message::Ping(Vec::new().into())).await.is_err() {
                    break;
                }
            }
            event = events.recv() => match event {
                Ok(Event::Saved(stored)) => {
                    board = stored;
                    let view = board_view::view(&board, &me);
                    let version = crate::view_version(&view);
                    if version != sent {
                        if send(&mut socket, json!({ "t": "board", "version": version, "board": view })).await.is_err() {
                            break;
                        }
                        sent = version;
                    }
                }
                Ok(Event::Moved { from, by: who, tab, nodes }) => {
                    if from != id && board_view::sees_tab(&board, &me, &tab)
                        && send(&mut socket, json!({ "t": "move", "by": &*who, "tab": &*tab, "nodes": &*nodes })).await.is_err()
                    {
                        break;
                    }
                }
                // Too slow to keep up: the page asks for the board itself.
                Err(RecvError::Lagged(_)) => {
                    if send(&mut socket, json!({ "t": "behind" })).await.is_err() {
                        break;
                    }
                }
                Err(RecvError::Closed) => break,
            },
            message = socket.recv() => match message {
                Some(Ok(Message::Text(text))) => match serde_json::from_str::<FromPage>(&text) {
                    Ok(FromPage::Move { tab, nodes }) => {
                        let now = Instant::now();
                        if last_move.is_some_and(|at| now.duration_since(at) < MOVE_GAP) {
                            continue;
                        }
                        last_move = Some(now);
                        if let Some(nodes) = allowed(&board, &me, &tab, &nodes) {
                            let _ = live.events.send(Event::Moved { from: id, by: Arc::clone(&by), tab: Arc::from(tab.as_str()), nodes: Arc::new(nodes) });
                        }
                    }
                    Err(err) => tracing::debug!(%err, "ignoring a board socket message"),
                },
                // axum answers pings itself.
                Some(Ok(Message::Binary(_) | Message::Ping(_) | Message::Pong(_))) => {}
                Some(Ok(Message::Close(_)) | Err(_)) | None => break,
            },
        }
    }
}

async fn send(socket: &mut WebSocket, message: Value) -> Result<(), axum::Error> {
    socket.send(Message::Text(message.to_string().into())).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::team::Role;

    fn person(name: &str, role: Role) -> Member {
        Member { name: name.into(), display: name.into(), role, admin_until: None }
    }

    fn place(id: &str) -> Place {
        Place { id: id.into(), x: 10.0, y: 20.0 }
    }

    fn board() -> Value {
        json!({
            "nodes": [
                { "id": "mine", "orch": { "tab": "shared", "owner": "besir" } },
                { "id": "theirs", "orch": { "tab": "shared", "owner": "k4" } },
                { "id": "old", "orch": { "tab": "shared" } },
                { "id": "hidden", "orch": { "tab": "k4-only", "owner": "k4" } },
            ],
            "edges": [],
            "orch": { "tabs": [ { "id": "shared", "members": ["k4", "besir"] }, { "id": "k4-only", "members": ["k4"] } ] },
        })
    }

    fn ids(value: Option<Value>) -> Vec<String> {
        value.map_or_else(Vec::new, |v| v.as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap().to_string()).collect())
    }

    #[test]
    fn a_member_moves_only_their_own_and_ownerless_cards_on_tabs_they_see() {
        let besir = person("besir", Role::Member);
        let all = [place("mine"), place("theirs"), place("old"), place("gone")];
        assert_eq!(ids(allowed(&board(), &besir, "shared", &all)), ["mine", "old"]);
        assert_eq!(allowed(&board(), &besir, "k4-only", &[place("hidden")]), None);
        assert_eq!(allowed(&board(), &besir, "shared", &[place("theirs")]), None);
    }

    #[test]
    fn root_and_admins_move_any_card_but_only_on_its_own_tab() {
        let k4 = person("k4", Role::Root);
        assert_eq!(ids(allowed(&board(), &k4, "shared", &[place("mine"), place("theirs"), place("hidden")])), ["mine", "theirs"]);
        let admin = person("omer", Role::Admin);
        assert_eq!(ids(allowed(&board(), &admin, "k4-only", &[place("hidden")])), ["hidden"]);
    }

    #[test]
    fn a_place_that_is_not_a_number_or_an_overlong_id_is_dropped() {
        let k4 = person("k4", Role::Root);
        let bad = [Place { id: "mine".into(), x: f64::NAN, y: 0.0 }, Place { id: "x".repeat(MAX_ID + 1), x: 0.0, y: 0.0 }];
        assert_eq!(allowed(&board(), &k4, "shared", &bad), None);
    }
}
