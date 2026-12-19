//! A message for an agent waits while its person types in that terminal
//! (D-021, T-186). An agent's `send_message`, and what the page types for
//! the board by itself, go through [`Typing::message`]: typed at once when
//! nobody is typing there, else queued and typed in order once the person
//! stops. What the person types is only noted ([`Typing::human`]), never held.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

/// Between a message and its Enter: a TUI takes a quick Enter as part of a
/// paste (the page waits as long, `ENTER_DELAY_MS`).
pub const ENTER_DELAY: Duration = Duration::from_millis(120);

/// How many messages may wait for one terminal.
pub const MAX_WAITING: usize = 20;

/// After an Enter, how long the person must stay still before a message goes
/// (`PITWALL_TYPING_QUIET_MS`).
const QUIET_MS: u64 = 2_000;

/// With a line typed but not sent, how long the person must stay still
/// (`PITWALL_TYPING_OPEN_MS`): a menu answered with one key leaves no Enter.
const OPEN_MS: u64 = 30_000;

/// Between two queued messages.
const GAP: Duration = Duration::from_millis(400);

/// How often a waiting queue looks again.
const POLL: Duration = Duration::from_millis(200);

/// Where a message is typed: a session.
pub trait Sink: Send + Sync + 'static {
    fn id(&self) -> &str;
    fn put(&self, bytes: Vec<u8>) -> Result<(), String>;
    fn ended(&self) -> bool;
}

impl Sink for crate::sessions::Live {
    fn id(&self) -> &str {
        &self.id
    }

    fn put(&self, bytes: Vec<u8>) -> Result<(), String> {
        self.write(bytes)
    }

    fn ended(&self) -> bool {
        self.exited()
    }
}

/// What became of a message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Delivery {
    Typed,
    /// Waits for the person; `place` in the queue, from 1.
    Queued { place: usize },
}

#[derive(Default)]
struct Seat {
    /// When the person last pressed a key there.
    last: Option<Instant>,
    /// Characters typed since their last Enter (or Ctrl+C, Ctrl+U).
    open: usize,
    /// A message is being typed now.
    writing: bool,
    /// A task types the queue.
    draining: bool,
    queue: VecDeque<Queued>,
}

struct Queued {
    text: String,
    enter: bool,
}

impl Seat {
    /// How long until the person counts as done; `None`: they are.
    fn wait(&self, quiet: Duration, open: Duration) -> Option<Duration> {
        let last = self.last?;
        let window = if self.open > 0 { open } else { quiet };
        window.checked_sub(last.elapsed()).filter(|left| !left.is_zero())
    }
}

pub struct Typing {
    seats: Mutex<HashMap<String, Seat>>,
    quiet: Duration,
    open: Duration,
}

impl Default for Typing {
    fn default() -> Self {
        let ms = |name: &str, default: u64| std::env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(default);
        Self::new(Duration::from_millis(ms("PITWALL_TYPING_QUIET_MS", QUIET_MS)), Duration::from_millis(ms("PITWALL_TYPING_OPEN_MS", OPEN_MS)))
    }
}

impl Typing {
    pub fn new(quiet: Duration, open: Duration) -> Self {
        Self { seats: Mutex::default(), quiet, open }
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, Seat>> {
        self.seats.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Notes what the person typed into session `id`. Reports the terminal
    /// sends by itself (focus, mouse, cursor position, colours) are not typing.
    pub fn human(&self, id: &str, bytes: &[u8]) {
        let mut seats = self.lock();
        let open = seats.get(id).map_or(0, |seat| seat.open);
        let Some(open) = keys(bytes, open) else { return };
        let seat = seats.entry(id.to_string()).or_default();
        seat.last = Some(Instant::now());
        seat.open = open;
    }

    /// Forgets a session that was closed.
    pub fn forget(&self, id: &str) {
        self.lock().remove(id);
    }

    /// Types `text` (then, with `enter`, an Enter a moment later) into
    /// `sink`, or queues it while its person types there.
    pub async fn message<S: Sink>(self: &Arc<Self>, sink: &Arc<S>, text: String, enter: bool) -> Result<Delivery, String> {
        let id = sink.id().to_string();
        {
            let mut seats = self.lock();
            let seat = seats.entry(id.clone()).or_default();
            if seat.writing || !seat.queue.is_empty() || seat.wait(self.quiet, self.open).is_some() {
                // The Enter of a message just queued (a page that types the text, then the Enter).
                if text.is_empty()
                    && enter
                    && let Some(last) = seat.queue.back_mut()
                    && !last.enter
                {
                    last.enter = true;
                    return Ok(Delivery::Queued { place: seat.queue.len() });
                }
                if seat.queue.len() >= MAX_WAITING {
                    return Err(format!("its person is typing there and {MAX_WAITING} messages already wait; try again later"));
                }
                seat.queue.push_back(Queued { text, enter });
                let place = seat.queue.len();
                if !seat.draining {
                    seat.draining = true;
                    tokio::spawn(Arc::clone(self).drain(Arc::clone(sink)));
                }
                return Ok(Delivery::Queued { place });
            }
            seat.writing = true;
        }
        let typed = type_out(sink.as_ref(), &text, enter).await;
        self.written(&id);
        typed.map(|()| Delivery::Typed)
    }

    fn written(&self, id: &str) {
        if let Some(seat) = self.lock().get_mut(id) {
            seat.writing = false;
        }
    }

    /// Types the queue of `sink` in order, each message once its person has stopped.
    async fn drain<S: Sink>(self: Arc<Self>, sink: Arc<S>) {
        let id = sink.id().to_string();
        loop {
            let next = {
                let mut seats = self.lock();
                let Some(seat) = seats.get_mut(&id) else { return };
                if sink.ended() || seat.queue.is_empty() {
                    if !seat.queue.is_empty() {
                        tracing::info!(session = %id, dropped = seat.queue.len(), "queued messages dropped: the session ended");
                    }
                    seat.queue.clear();
                    seat.draining = false;
                    return;
                }
                match seat.wait(self.quiet, self.open) {
                    _ if seat.writing => Err(POLL),
                    Some(left) => Err(left.min(POLL)),
                    None => {
                        seat.writing = true;
                        Ok(seat.queue.pop_front().expect("the queue is not empty"))
                    }
                }
            };
            match next {
                Err(pause) => tokio::time::sleep(pause).await,
                Ok(message) => {
                    if let Err(err) = type_out(sink.as_ref(), &message.text, message.enter).await {
                        tracing::debug!(session = %id, %err, "queued message not typed");
                    }
                    self.written(&id);
                    tokio::time::sleep(GAP).await;
                }
            }
        }
    }
}

async fn type_out<S: Sink + ?Sized>(sink: &S, text: &str, enter: bool) -> Result<(), String> {
    if !text.is_empty() {
        sink.put(text.as_bytes().to_vec())?;
    }
    if enter {
        if !text.is_empty() {
            tokio::time::sleep(ENTER_DELAY).await;
        }
        sink.put(b"\r".to_vec())?;
    }
    Ok(())
}

/// What `bytes` from the person's terminal do to their line of `open`
/// characters; `None`: no key of theirs, only reports the terminal sent.
fn keys(bytes: &[u8], mut open: usize) -> Option<usize> {
    let mut pressed = false;
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == 0x1b {
            let (len, key) = escape(&bytes[i..]);
            pressed |= key;
            i += len;
            continue;
        }
        pressed = true;
        match bytes[i] {
            b'\r' | b'\n' | 0x03 | 0x04 | 0x15 => open = 0,
            0x7f | 0x08 => open = open.saturating_sub(1),
            0x20..=0x7e => open += 1,
            // One character of UTF-8 counts once, at its first byte.
            b if b >= 0xc0 => open += 1,
            _ => {}
        }
        i += 1;
    }
    pressed.then_some(open)
}

/// The length of the escape sequence `s` starts with, and whether a key
/// sent it rather than the terminal answering or reporting by itself.
fn escape(s: &[u8]) -> (usize, bool) {
    match s.get(1) {
        None => (1, true),
        Some(b'[') => {
            let mut end = 2;
            while end < s.len() && (0x20..=0x3f).contains(&s[end]) {
                end += 1;
            }
            let Some(&last) = s.get(end) else { return (s.len(), false) };
            let params = &s[2..end];
            // X10 mouse: three raw bytes follow.
            if last == b'M' && params.is_empty() {
                return ((end + 4).min(s.len()), false);
            }
            let mouse = params.first() == Some(&b'<') && matches!(last, b'M' | b'm');
            // Focus in and out, cursor position, device attributes and status, window reports.
            let report = mouse || matches!(last, b'I' | b'O' | b'R' | b'c' | b'n' | b't' | b'y');
            (end + 1, !report)
        }
        // OSC, DCS, APC, PM: strings the terminal answers queries with (colours).
        Some(b']' | b'P' | b'_' | b'^') => {
            let mut end = 2;
            while end < s.len() {
                if s[end] == 0x07 {
                    return (end + 1, false);
                }
                if s[end] == 0x1b && s.get(end + 1) == Some(&b'\\') {
                    return (end + 2, false);
                }
                end += 1;
            }
            (s.len(), false)
        }
        // SS3: arrows and F1–F4 in application mode.
        Some(b'O') => (3.min(s.len()), true),
        // Alt and a key.
        Some(_) => (2, true),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_open_and_close_a_line() {
        assert_eq!(keys(b"abc", 0), Some(3));
        assert_eq!(keys(b"abc\r", 0), Some(0), "Enter sends the line");
        assert_eq!(keys(b"x", 4), Some(5));
        assert_eq!(keys(b"\x7f\x7f", 2), Some(0), "rubbed out");
        assert_eq!(keys(b"\x03", 7), Some(0), "Ctrl+C");
        assert_eq!(keys(b"\x15", 7), Some(0), "Ctrl+U");
        assert_eq!(keys("şə".as_bytes(), 0), Some(2), "a character is one, whatever its bytes");
        assert_eq!(keys(b"\x1b[A", 3), Some(3), "an arrow is a key, but types nothing");
        assert_eq!(keys(b"\x1bOB", 0), Some(0));
        assert_eq!(keys(b"\x1b", 2), Some(2), "Esc");
        assert_eq!(keys(b"\x1b[200~hi\x1b[201~", 0), Some(2), "a paste");
    }

    #[test]
    fn reports_from_the_terminal_are_not_typing() {
        for report in [&b"\x1b[I"[..], b"\x1b[O", b"\x1b[12;40R", b"\x1b[?1;2c", b"\x1b[<0;10;5M", b"\x1b[<0;10;5m", b"\x1b[M !!", b"\x1b]11;rgb:0000/0000/0000\x07", b"\x1b]10;rgb:ffff/ffff/ffff\x1b\\", b"\x1b[I\x1b[O"] {
            assert_eq!(keys(report, 3), None, "{report:?}");
        }
        assert_eq!(keys(b"\x1b[Ia", 0), Some(1), "a key after a report counts");
    }

    struct Screen {
        typed: Mutex<Vec<String>>,
        ended: std::sync::atomic::AtomicBool,
    }

    impl Screen {
        fn new() -> Arc<Self> {
            Arc::new(Self { typed: Mutex::default(), ended: false.into() })
        }

        fn text(&self) -> String {
            self.typed.lock().unwrap().concat()
        }
    }

    impl Sink for Screen {
        fn id(&self) -> &str {
            "s-1"
        }

        fn put(&self, bytes: Vec<u8>) -> Result<(), String> {
            self.typed.lock().unwrap().push(String::from_utf8(bytes).unwrap());
            Ok(())
        }

        fn ended(&self) -> bool {
            self.ended.load(std::sync::atomic::Ordering::Relaxed)
        }
    }

    const QUIET: Duration = Duration::from_millis(150);
    const OPEN: Duration = Duration::from_millis(600);

    #[tokio::test]
    async fn nobody_typing_the_message_goes_at_once() {
        let typing = Arc::new(Typing::new(QUIET, OPEN));
        let screen = Screen::new();
        assert_eq!(typing.message(&screen, "[a]: hi".into(), true).await, Ok(Delivery::Typed));
        assert_eq!(screen.text(), "[a]: hi\r");
    }

    #[tokio::test]
    async fn while_the_person_types_messages_wait_and_go_in_order() {
        let typing = Arc::new(Typing::new(QUIET, OPEN));
        let screen = Screen::new();
        typing.human("s-1", b"git st");
        assert_eq!(typing.message(&screen, "[a]: one".into(), true).await, Ok(Delivery::Queued { place: 1 }));
        assert_eq!(typing.message(&screen, "[b]: two".into(), true).await, Ok(Delivery::Queued { place: 2 }));
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(screen.text(), "", "an open line waits longer than the quiet after an Enter");
        typing.human("s-1", b"atus\r");
        tokio::time::sleep(Duration::from_millis(60)).await;
        assert_eq!(screen.text(), "", "still within the quiet after the Enter");
        tokio::time::sleep(Duration::from_millis(1200)).await;
        assert_eq!(screen.text(), "[a]: one\r[b]: two\r", "in the order they came, each with its Enter");
    }

    #[tokio::test]
    async fn a_line_left_unsent_lets_the_message_go_after_a_long_silence() {
        let typing = Arc::new(Typing::new(QUIET, OPEN));
        let screen = Screen::new();
        typing.human("s-1", b"1");
        assert!(matches!(typing.message(&screen, "[a]: hi".into(), true).await, Ok(Delivery::Queued { .. })));
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(screen.text(), "");
        tokio::time::sleep(Duration::from_millis(600)).await;
        assert_eq!(screen.text(), "[a]: hi\r");
    }

    #[tokio::test]
    async fn the_queue_has_a_limit_and_ends_with_the_session() {
        let typing = Arc::new(Typing::new(QUIET, OPEN));
        let screen = Screen::new();
        typing.human("s-1", b"x");
        for n in 1..=MAX_WAITING {
            assert_eq!(typing.message(&screen, format!("{n}"), true).await, Ok(Delivery::Queued { place: n }));
        }
        assert!(typing.message(&screen, "one more".into(), true).await.unwrap_err().contains("already wait"));
        screen.ended.store(true, std::sync::atomic::Ordering::Relaxed);
        tokio::time::sleep(Duration::from_millis(900)).await;
        assert_eq!(screen.text(), "", "nothing is typed into a session that ended");
        assert!(typing.lock().get("s-1").is_some_and(|seat| seat.queue.is_empty() && !seat.draining));
    }

    #[tokio::test]
    async fn an_old_page_sends_the_enter_on_its_own_and_it_joins_its_message() {
        let typing = Arc::new(Typing::new(QUIET, OPEN));
        let screen = Screen::new();
        typing.human("s-1", b"ls\r");
        assert_eq!(typing.message(&screen, "[a]: hi".into(), false).await, Ok(Delivery::Queued { place: 1 }));
        assert_eq!(typing.message(&screen, String::new(), true).await, Ok(Delivery::Queued { place: 1 }));
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert_eq!(screen.text(), "[a]: hi\r");
    }

    #[tokio::test]
    async fn the_persons_reports_do_not_hold_a_message() {
        let typing = Arc::new(Typing::new(QUIET, OPEN));
        let screen = Screen::new();
        typing.human("s-1", b"\x1b[I");
        assert_eq!(typing.message(&screen, "[a]: hi".into(), true).await, Ok(Delivery::Typed));
    }
}
