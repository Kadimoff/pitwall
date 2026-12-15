//! The desk between agents and the board page (T-046).
//!
//! An agent's board tool (`pitwall-mcp`'s `board.rs`) becomes an *ask*: the page
//! open in the browser takes it with a long poll (`GET /api/desk`), carries
//! it out (places a card, types a message, shows a question) and answers
//! (`POST /api/desk/{id}`); the answer is the tool's result. Each ask goes to
//! one page only, so two open tabs never start the same agent twice. With no
//! page open the tool says so at once.
//!
//! `read_terminal` asks the page only which session a card name stands for,
//! then reads the screen here, from the session's recent output, so it works
//! for cards the page is not showing.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use pitwall_mcp::{Board, BoardCaller, BoardFuture};
use serde::Serialize;
use serde_json::{Value, json};
use tokio::sync::{Notify, oneshot};

use crate::sessions::Sessions;

/// How long a page's poll waits for an ask before answering with none.
pub const POLL_WAIT: Duration = Duration::from_secs(20);

/// A page that has not polled for this long is taken as gone.
const PAGE_GONE: Duration = Duration::from_secs(8);

/// How long an agent waits for the page to carry out an ask.
const ASK_TIMEOUT: Duration = Duration::from_secs(45);

/// Lines `read_terminal` gives without being told, and at most.
const SCREEN_LINES: usize = 60;
const SCREEN_LINES_MAX: usize = 200;

/// One board call, as the page sees it.
#[derive(Debug, Clone, Serialize)]
pub struct Ask {
    pub id: u64,
    pub tool: String,
    /// The calling agent's name.
    pub agent: String,
    /// Its terminal session, if its client said.
    pub session: Option<String>,
    pub args: Value,
}

struct Open {
    ask: Ask,
    taken: bool,
    reply: oneshot::Sender<Result<String, String>>,
}

#[derive(Default)]
struct Inner {
    next: u64,
    open: VecDeque<Open>,
    /// Polls waiting now; while one waits a page is there.
    polling: usize,
    last_poll: Option<Instant>,
}

#[derive(Default)]
pub struct Desk {
    inner: Mutex<Inner>,
    changed: Notify,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Counts a poll as waiting until it is dropped (answered or cancelled).
struct Polling<'a>(&'a Desk);

impl Drop for Polling<'_> {
    fn drop(&mut self) {
        let mut inner = lock(&self.0.inner);
        inner.polling -= 1;
        inner.last_poll = Some(Instant::now());
    }
}

impl Desk {
    fn page_there(inner: &Inner) -> bool {
        inner.polling > 0 || inner.last_poll.is_some_and(|at| at.elapsed() < PAGE_GONE)
    }

    /// Hands `tool` to a page and waits for its answer.
    pub async fn ask(&self, caller: &BoardCaller, tool: &str, args: Value, timeout: Duration) -> Result<String, String> {
        let (reply, answer) = oneshot::channel();
        let id = {
            let mut inner = lock(&self.inner);
            if !Self::page_there(&inner) {
                return Err("the board is not open in a browser: ask the person to open Pitwall's page, then try again".into());
            }
            inner.next += 1;
            let id = inner.next;
            let ask = Ask {
                id,
                tool: tool.into(),
                agent: caller.agent.clone(),
                session: caller.session.clone(),
                args,
            };
            inner.open.push_back(Open { ask, taken: false, reply });
            id
        };
        self.changed.notify_waiters();
        match tokio::time::timeout(timeout, answer).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err("the board dropped the request".into()),
            Err(_) => {
                lock(&self.inner).open.retain(|open| open.ask.id != id);
                Err("the board did not answer in time: is its page still open?".into())
            }
        }
    }

    /// The asks no page has taken yet, waiting up to `wait` for one; they
    /// are this page's now. Empty when the wait runs out.
    pub async fn poll(&self, wait: Duration) -> Vec<Ask> {
        lock(&self.inner).polling += 1;
        let _polling = Polling(self);
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            // Registered before looking, so an ask made in between still wakes us.
            let changed = self.changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            {
                let mut inner = lock(&self.inner);
                let fresh: Vec<Ask> = inner
                    .open
                    .iter_mut()
                    .filter(|open| !open.taken)
                    .map(|open| {
                        open.taken = true;
                        open.ask.clone()
                    })
                    .collect();
                if !fresh.is_empty() {
                    return fresh;
                }
            }
            if tokio::time::timeout_at(deadline, changed).await.is_err() {
                return Vec::new();
            }
        }
    }

    /// The page's answer to ask `id`. False if there is no such open ask.
    pub fn answer(&self, id: u64, result: Result<String, String>) -> bool {
        let open = {
            let mut inner = lock(&self.inner);
            let Some(index) = inner.open.iter().position(|open| open.ask.id == id) else {
                return false;
            };
            inner.open.remove(index)
        };
        open.is_some_and(|open| open.reply.send(result).is_ok())
    }
}

/// The board tools, carried out through the desk and the sessions.
pub struct DeskBoard {
    pub desk: Arc<Desk>,
    pub sessions: Arc<Sessions>,
}

impl Board for DeskBoard {
    fn call(&self, caller: BoardCaller, tool: &'static str, args: Value) -> BoardFuture<'_> {
        Box::pin(async move {
            if tool != "read_terminal" {
                return self.desk.ask(&caller, tool, args, ASK_TIMEOUT).await;
            }
            let lines = args
                .get("lines")
                .and_then(Value::as_u64)
                .map_or(SCREEN_LINES, |n| (n as usize).clamp(1, SCREEN_LINES_MAX));
            let name = args.get("name").cloned().unwrap_or(Value::Null);
            let session = self.desk.ask(&caller, "resolve", json!({ "name": name }), ASK_TIMEOUT).await?;
            let live = self
                .sessions
                .get(session.trim())
                .ok_or("that card has no running process")?;
            let screen = live.screen(lines);
            Ok(if screen.is_empty() { "(the screen is empty)".into() } else { screen })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn caller() -> BoardCaller {
        BoardCaller {
            agent: "claude".into(),
            session: Some("1-1".into()),
        }
    }

    #[tokio::test]
    async fn without_a_page_an_ask_fails_at_once() {
        let desk = Desk::default();
        let err = desk.ask(&caller(), "board_status", json!({}), ASK_TIMEOUT).await.unwrap_err();
        assert!(err.contains("not open"), "{err}");
    }

    #[tokio::test]
    async fn a_page_takes_an_ask_once_and_its_answer_is_the_result() {
        let desk = Arc::new(Desk::default());
        let page = {
            let desk = Arc::clone(&desk);
            tokio::spawn(async move {
                let asks = desk.poll(Duration::from_secs(5)).await;
                assert_eq!(asks.len(), 1);
                assert_eq!(asks[0].tool, "send_message");
                assert_eq!(asks[0].session.as_deref(), Some("1-1"));
                // A second page sees nothing: the ask is taken.
                assert!(desk.poll(Duration::from_millis(50)).await.is_empty());
                assert!(desk.answer(asks[0].id, Ok("sent".into())));
                assert!(!desk.answer(asks[0].id, Ok("again".into())));
            })
        };
        // Let the page start polling.
        tokio::time::sleep(Duration::from_millis(50)).await;
        let result = desk.ask(&caller(), "send_message", json!({"to": "x"}), ASK_TIMEOUT).await;
        assert_eq!(result.as_deref(), Ok("sent"));
        page.await.unwrap();
    }

    #[tokio::test]
    async fn an_unanswered_ask_times_out_and_is_forgotten() {
        let desk = Arc::new(Desk::default());
        let poller = {
            let desk = Arc::clone(&desk);
            tokio::spawn(async move { desk.poll(Duration::from_secs(5)).await })
        };
        tokio::time::sleep(Duration::from_millis(50)).await;
        let err = desk
            .ask(&caller(), "spawn_agent", json!({}), Duration::from_millis(100))
            .await
            .unwrap_err();
        assert!(err.contains("in time"), "{err}");
        let taken = poller.await.unwrap();
        assert!(!desk.answer(taken[0].id, Ok("late".into())));
    }

    #[tokio::test]
    async fn a_page_that_stopped_polling_is_gone() {
        let desk = Desk::default();
        lock(&desk.inner).last_poll = Some(Instant::now() - PAGE_GONE - Duration::from_secs(1));
        assert!(desk.ask(&caller(), "board_status", json!({}), ASK_TIMEOUT).await.is_err());
    }
}
