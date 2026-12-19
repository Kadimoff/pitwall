//! `pitwall-runner mcp`: the task tools over stdio, for a CLI that cannot
//! read variables in its MCP config (agy sends `${PITWALL_TOKEN}` as it is).
//!
//! The CLI starts it as a stdio MCP server in a terminal the runner opened,
//! so it inherits `PITWALL_URL` and `PITWALL_TOKEN`. Each JSON-RPC message
//! read from stdin is POSTed to `$PITWALL_URL` (MCP's Streamable HTTP
//! transport) with `Authorization: Bearer $PITWALL_TOKEN`; what comes back,
//! as JSON or as a stream of events, is written to stdout one message per
//! line. When the server has forgotten the MCP session (it restarted), the
//! bridge opens a new one with the CLI's own `initialize` and sends the
//! message again, so the tools keep working through a deploy.
//!
//! Only what the CLI asks is carried: the server's own stream (`GET`, for
//! requests and notifications it starts) is not opened.

use std::io;
use std::process::ExitCode;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::sync::mpsc;

use crate::log;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// The longest response head and the longest chunk-size line.
const MAX_HEAD: usize = 64 * 1024;

pub(crate) trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}

/// Where requests go: the parts of `PITWALL_URL`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    tls: bool,
    host: String,
    port: u16,
    /// `host[:port]`, for the `Host` header.
    authority: String,
    path: String,
}

impl Target {
    pub fn parse(url: &str) -> Result<Self, String> {
        let bad = || format!("{url:?} is not an http(s) URL");
        let (tls, rest) = match url.split_once("://") {
            Some(("https", rest)) => (true, rest),
            Some(("http", rest)) => (false, rest),
            _ => return Err(bad()),
        };
        let (authority, path) = match rest.find('/') {
            Some(i) => (&rest[..i], &rest[i..]),
            None => (rest, "/"),
        };
        if authority.is_empty() || authority.contains('@') || path.contains(['#', ' ']) {
            return Err(bad());
        }
        let default = if tls { 443 } else { 80 };
        let (host, port) = if let Some(v6) = authority.strip_prefix('[') {
            let (host, after) = v6.split_once(']').ok_or_else(bad)?;
            let port = after.strip_prefix(':').map(str::parse).transpose().map_err(|_| bad())?;
            (host.to_string(), port.unwrap_or(default))
        } else {
            match authority.split_once(':') {
                Some((host, port)) => (host.to_string(), port.parse().map_err(|_| bad())?),
                None => (authority.to_string(), default),
            }
        };
        Ok(Self { tls, host, port, authority: authority.to_string(), path: path.to_string() })
    }
}

/// How a response's body ends.
enum Framing {
    Chunked,
    Length(u64),
    Close,
}

/// A response with its body still to read.
pub(crate) struct Reply {
    pub(crate) status: u16,
    headers: Vec<(String, String)>,
    reader: BufReader<Box<dyn Io>>,
    framing: Framing,
    /// The last chunk was read.
    done: bool,
}

impl Reply {
    pub(crate) fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(n, _)| n.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }

    /// The next piece of the body; `None` at its end.
    pub(crate) async fn chunk(&mut self) -> io::Result<Option<Vec<u8>>> {
        if self.done {
            return Ok(None);
        }
        match &mut self.framing {
            Framing::Chunked => {
                let line = read_line(&mut self.reader).await?;
                let size = line.split(';').next().unwrap_or_default().trim();
                let size = usize::from_str_radix(size, 16).map_err(|_| bad_reply("bad chunk size"))?;
                if size == 0 {
                    // Trailers, up to the blank line.
                    while !read_line(&mut self.reader).await?.is_empty() {}
                    self.done = true;
                    return Ok(None);
                }
                let mut chunk = vec![0; size];
                self.reader.read_exact(&mut chunk).await?;
                read_line(&mut self.reader).await?;
                Ok(Some(chunk))
            }
            Framing::Length(left) => {
                if *left == 0 {
                    self.done = true;
                    return Ok(None);
                }
                let mut chunk = vec![0; usize::try_from((*left).min(16 * 1024)).unwrap_or(16 * 1024)];
                let n = self.reader.read(&mut chunk).await?;
                if n == 0 {
                    return Err(bad_reply("the body ended early"));
                }
                *left -= n as u64;
                chunk.truncate(n);
                Ok(Some(chunk))
            }
            Framing::Close => {
                let mut chunk = vec![0; 16 * 1024];
                let n = self.reader.read(&mut chunk).await?;
                if n == 0 {
                    self.done = true;
                    return Ok(None);
                }
                chunk.truncate(n);
                Ok(Some(chunk))
            }
        }
    }

    async fn body(&mut self) -> io::Result<Vec<u8>> {
        let mut body = Vec::new();
        while let Some(chunk) = self.chunk().await? {
            body.extend(chunk);
        }
        Ok(body)
    }
}

fn bad_reply(why: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, why.to_string())
}

/// One line without its `\r\n`; refuses a line longer than [`MAX_HEAD`].
async fn read_line(reader: &mut BufReader<Box<dyn Io>>) -> io::Result<String> {
    let mut line = Vec::new();
    let n = (&mut *reader).take(MAX_HEAD as u64).read_until(b'\n', &mut line).await?;
    if n == 0 {
        return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "the connection closed"));
    }
    if !line.ends_with(b"\n") {
        return Err(bad_reply("a line too long"));
    }
    while line.last().is_some_and(|b| *b == b'\n' || *b == b'\r') {
        line.pop();
    }
    String::from_utf8(line).map_err(|_| bad_reply("not UTF-8"))
}

/// One HTTP/1.1 request on its own connection.
pub(crate) async fn request(target: &Target, method: &str, headers: &[(&str, String)], body: &[u8]) -> io::Result<Reply> {
    let tcp = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect((target.host.as_str(), target.port)))
        .await
        .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "the server did not answer"))??;
    let _ = tcp.set_nodelay(true);
    let mut stream: Box<dyn Io> = if target.tls {
        let name = rustls::pki_types::ServerName::try_from(target.host.clone())
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "bad host name"))?;
        Box::new(tokio_rustls::TlsConnector::from(crate::link::tls()).connect(name, tcp).await?)
    } else {
        Box::new(tcp)
    };

    let mut head = format!("{method} {} HTTP/1.1\r\nHost: {}\r\n", target.path, target.authority);
    for (name, value) in headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str(&format!(
        "User-Agent: pitwall-runner/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        env!("CARGO_PKG_VERSION"),
        body.len()
    ));
    stream.write_all(head.as_bytes()).await?;
    stream.write_all(body).await?;
    stream.flush().await?;

    let mut reader = BufReader::new(stream);
    let status_line = read_line(&mut reader).await?;
    let status: u16 = status_line
        .split(' ')
        .nth(1)
        .and_then(|code| code.parse().ok())
        .filter(|_| status_line.starts_with("HTTP/1."))
        .ok_or_else(|| bad_reply("not an HTTP response"))?;
    let mut headers = Vec::new();
    let mut size = status_line.len();
    loop {
        let line = read_line(&mut reader).await?;
        size += line.len();
        if size > MAX_HEAD {
            return Err(bad_reply("response head too long"));
        }
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            headers.push((name.trim().to_string(), value.trim().to_string()));
        }
    }
    let get = |name: &str| headers.iter().find(|(n, _)| n.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str());
    let framing = if method == "HEAD" || status == 204 || status == 304 || (100..200).contains(&status) {
        Framing::Length(0)
    } else if get("transfer-encoding").is_some_and(|v| v.to_ascii_lowercase().contains("chunked")) {
        Framing::Chunked
    } else if let Some(length) = get("content-length") {
        Framing::Length(length.parse().map_err(|_| bad_reply("bad Content-Length"))?)
    } else {
        Framing::Close
    };
    Ok(Reply { status, headers, reader, framing, done: false })
}

/// Server-sent events, fed in pieces: the `data` of each complete event.
#[derive(Default)]
struct Events {
    buffer: Vec<u8>,
    data: Vec<String>,
}

impl Events {
    fn feed(&mut self, bytes: &[u8]) -> Vec<String> {
        self.buffer.extend_from_slice(bytes);
        let mut done = Vec::new();
        while let Some(end) = self.buffer.iter().position(|b| *b == b'\n') {
            let mut line: Vec<u8> = self.buffer.drain(..=end).collect();
            line.pop();
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            let line = String::from_utf8_lossy(&line);
            if line.is_empty() {
                // An event without data (a server primes its stream with one) carries nothing.
                let data = self.data.join("\n");
                self.data.clear();
                if !data.trim().is_empty() {
                    done.push(data);
                }
            } else if let Some(data) = line.strip_prefix("data:") {
                self.data.push(data.strip_prefix(' ').unwrap_or(data).to_string());
            }
        }
        done
    }
}

#[derive(Default)]
struct Session {
    id: Option<String>,
    protocol: Option<String>,
    /// The CLI's `initialize`, to open a new session after a restart.
    initialize: Option<Value>,
}

/// Carries one CLI's messages to the server.
pub struct Bridge {
    target: Target,
    token: String,
    session: Mutex<Session>,
    /// One session renewal at a time.
    renewing: tokio::sync::Mutex<()>,
}

/// What became of one POST.
enum Sent {
    Done,
    /// The server does not know the session any more.
    Forgotten,
}

impl Bridge {
    pub fn new(target: Target, token: String) -> Self {
        Self { target, token, session: Mutex::new(Session::default()), renewing: tokio::sync::Mutex::new(()) }
    }

    fn session(&self) -> std::sync::MutexGuard<'_, Session> {
        self.session.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// POSTs `message` and writes what comes back to `out`.
    async fn post(&self, message: &Value, out: &mpsc::Sender<String>) -> io::Result<Sent> {
        let initialize = message.get("method").and_then(Value::as_str) == Some("initialize");
        let (session_id, protocol) = {
            let session = self.session();
            (session.id.clone(), session.protocol.clone())
        };
        let mut headers = vec![
            ("Content-Type", "application/json".to_string()),
            ("Accept", "application/json, text/event-stream".to_string()),
            ("Authorization", format!("Bearer {}", self.token)),
        ];
        if !initialize {
            headers.extend(session_id.clone().map(|id| ("Mcp-Session-Id", id)));
            headers.extend(protocol.map(|p| ("MCP-Protocol-Version", p)));
        }
        let body = serde_json::to_vec(message).map_err(io::Error::other)?;
        let mut reply = request(&self.target, "POST", &headers, &body).await?;

        if reply.status == 404 && session_id.is_some() && !initialize {
            return Ok(Sent::Forgotten);
        }
        if !(200..300).contains(&reply.status) {
            let body = reply.body().await.unwrap_or_default();
            let said: String = String::from_utf8_lossy(&body).trim().chars().take(300).collect();
            return Err(io::Error::other(format!("the server answered {}{}", reply.status, if said.is_empty() { String::new() } else { format!(": {said}") })));
        }
        if initialize {
            let mut session = self.session();
            session.id = reply.header("mcp-session-id").map(str::to_string);
            session.initialize = Some(message.clone());
        }
        let events = reply.header("content-type").is_some_and(|t| t.to_ascii_lowercase().starts_with("text/event-stream"));
        if events {
            let mut parser = Events::default();
            while let Some(chunk) = reply.chunk().await? {
                for data in parser.feed(&chunk) {
                    self.deliver(&data, initialize, out).await;
                }
            }
        } else {
            let body = reply.body().await?;
            if !body.iter().all(u8::is_ascii_whitespace) {
                self.deliver(&String::from_utf8_lossy(&body), initialize, out).await;
            }
        }
        Ok(Sent::Done)
    }

    /// Writes one message from the server to the CLI, as one line.
    async fn deliver(&self, data: &str, initialize: bool, out: &mpsc::Sender<String>) {
        let Ok(value) = serde_json::from_str::<Value>(data) else {
            log("mcp: the server sent something that is not JSON; left out");
            return;
        };
        if initialize && let Some(version) = value.pointer("/result/protocolVersion").and_then(Value::as_str) {
            self.session().protocol = Some(version.to_string());
        }
        let _ = out.send(value.to_string()).await;
    }

    /// Opens a new session with the CLI's own `initialize`, unless another
    /// task already did since `stale`.
    async fn renew(&self, stale: Option<String>) -> io::Result<()> {
        let _one = self.renewing.lock().await;
        let initialize = {
            let session = self.session();
            if session.id != stale {
                return Ok(());
            }
            session.initialize.clone()
        };
        let Some(mut initialize) = initialize else {
            return Err(io::Error::other("the server forgot the session and the CLI never opened one"));
        };
        initialize["id"] = json!("pitwall-runner-renew");
        // The CLI already has its answer to `initialize`: this one is dropped.
        let (discard, _) = mpsc::channel(1);
        if let Sent::Forgotten = self.post(&initialize, &discard).await? {
            return Err(io::Error::other("the server refused a new session"));
        }
        let initialized = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
        self.post(&initialized, &discard).await?;
        log("mcp: the server had restarted; opened a new session");
        Ok(())
    }

    /// Carries one message from the CLI; a request that cannot be carried
    /// gets an error response, so the CLI does not wait forever.
    pub async fn handle(&self, message: Value, out: &mpsc::Sender<String>) {
        let id = message.get("method").and(message.get("id")).cloned();
        let mut result = self.post(&message, out).await;
        if let Ok(Sent::Forgotten) = result {
            let stale = self.session().id.clone();
            result = match self.renew(stale).await {
                Ok(()) => self.post(&message, out).await,
                Err(err) => Err(err),
            };
        }
        let failure = match result {
            Ok(Sent::Done) => return,
            Ok(Sent::Forgotten) => "the server forgot the session again".to_string(),
            Err(err) => err.to_string(),
        };
        log(&format!("mcp: {failure}"));
        if let Some(id) = id {
            let error = json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32603, "message": format!("pitwall: {failure}") } });
            let _ = out.send(error.to_string()).await;
        }
    }

    /// Ends the session on the server, if there is one.
    async fn close(&self) {
        let Some(id) = self.session().id.clone() else { return };
        let headers = [("Authorization", format!("Bearer {}", self.token)), ("Mcp-Session-Id", id)];
        let closing = async {
            if let Ok(mut reply) = request(&self.target, "DELETE", &headers, b"").await {
                let _ = reply.body().await;
            }
        };
        let _ = tokio::time::timeout(Duration::from_secs(2), closing).await;
    }
}

/// `pitwall-runner mcp`.
pub fn main() -> ExitCode {
    let url = std::env::var("PITWALL_URL").ok().filter(|v| !v.is_empty());
    let token = std::env::var("PITWALL_TOKEN").ok().filter(|v| !v.is_empty());
    let (Some(url), Some(token)) = (url, token) else {
        log("mcp: PITWALL_URL and PITWALL_TOKEN are not set; the task tools work in terminals pitwall-runner opens");
        return ExitCode::FAILURE;
    };
    let target = match Target::parse(&url) {
        Ok(target) => target,
        Err(err) => {
            log(&format!("mcp: PITWALL_URL: {err}"));
            return ExitCode::FAILURE;
        }
    };
    let runtime = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(err) => {
            log(&format!("mcp: cannot start: {err}"));
            return ExitCode::FAILURE;
        }
    };
    runtime.block_on(serve(Arc::new(Bridge::new(target, token))));
    ExitCode::SUCCESS
}

/// Reads the CLI's messages until stdin closes.
async fn serve(bridge: Arc<Bridge>) {
    let (out, mut lines) = mpsc::channel::<String>(64);
    let writer = tokio::spawn(async move {
        let mut stdout = tokio::io::stdout();
        while let Some(line) = lines.recv().await {
            let written = async {
                stdout.write_all(line.as_bytes()).await?;
                stdout.write_all(b"\n").await?;
                stdout.flush().await
            };
            if written.await.is_err() {
                break;
            }
        }
    });

    let mut stdin = BufReader::new(tokio::io::stdin()).lines();
    let mut tasks = tokio::task::JoinSet::new();
    while let Ok(Some(line)) = stdin.next_line().await {
        if line.trim().is_empty() {
            continue;
        }
        let Ok(message) = serde_json::from_str::<Value>(&line) else {
            log("mcp: a line from the CLI is not JSON; left out");
            continue;
        };
        let bridge = Arc::clone(&bridge);
        let out = out.clone();
        // `initialize` first and alone: every other message needs its session.
        if message.get("method").and_then(Value::as_str) == Some("initialize") {
            bridge.handle(message, &out).await;
        } else {
            tasks.spawn(async move { bridge.handle(message, &out).await });
        }
    }
    while tasks.join_next().await.is_some() {}
    bridge.close().await;
    drop(out);
    let _ = writer.await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn urls() {
        let target = Target::parse("https://p.example.com/mcp").unwrap();
        assert_eq!((target.tls, target.host.as_str(), target.port, target.path.as_str()), (true, "p.example.com", 443, "/mcp"));
        let local = Target::parse("http://127.0.0.1:7777/mcp").unwrap();
        assert_eq!((local.tls, local.port, local.authority.as_str()), (false, 7777, "127.0.0.1:7777"));
        let v6 = Target::parse("http://[::1]:8080/x").unwrap();
        assert_eq!((v6.host.as_str(), v6.port), ("::1", 8080));
        assert_eq!(Target::parse("https://h").unwrap().path, "/");
        for bad in ["ftp://h/mcp", "h/mcp", "https://u:p@h/mcp", "http://h:port/mcp", "${PITWALL_URL}"] {
            assert!(Target::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn events_arrive_in_pieces() {
        let mut events = Events::default();
        assert!(events.feed(b": keep-alive\n\nid: 1\nevent: message\ndata: {\"a\"").is_empty());
        assert_eq!(events.feed(b":1}\r\n\r\ndata: x\ndata: y\n"), ["{\"a\":1}"]);
        assert_eq!(events.feed(b"\n"), ["x\ny"]);
        assert!(events.feed(b"id: 0\ndata:\n\nretry: 3000\n\n").is_empty(), "a priming event");
    }

    /// What the fake server saw of one request.
    #[derive(Debug, Clone)]
    struct Seen {
        method: String,
        session: Option<String>,
        auth: Option<String>,
        body: Value,
    }

    /// A small MCP server: sessions `s1`, `s2`, …; it forgets them all once
    /// when `forget` is set.
    async fn fake_server(seen: Arc<Mutex<Vec<Seen>>>, forget_after: usize) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let mut sessions = 0;
            let mut forgotten = false;
            loop {
                let (stream, _) = listener.accept().await.unwrap();
                let mut reader = BufReader::new(stream);
                let mut head = Vec::new();
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).await.unwrap();
                    if line == "\r\n" {
                        break;
                    }
                    head.push(line.trim_end().to_string());
                }
                let header = |name: &str| {
                    head.iter().find_map(|l| l.split_once(':').filter(|(n, _)| n.eq_ignore_ascii_case(name)).map(|(_, v)| v.trim().to_string()))
                };
                let length: usize = header("content-length").unwrap().parse().unwrap();
                let mut body = vec![0; length];
                reader.read_exact(&mut body).await.unwrap();
                let body: Value = if body.is_empty() { Value::Null } else { serde_json::from_slice(&body).unwrap() };
                let session = header("mcp-session-id");
                let method = head[0].split(' ').next().unwrap().to_string();
                let count = {
                    let mut list = seen.lock().unwrap();
                    list.push(Seen { method: method.clone(), session: session.clone(), auth: header("authorization"), body: body.clone() });
                    list.len()
                };
                if count == forget_after && !forgotten {
                    forgotten = true;
                    sessions += 10;
                }
                let stream = reader.get_mut();
                let rpc = body["method"].as_str().unwrap_or_default().to_string();
                let reply = if rpc == "initialize" {
                    sessions += 1;
                    let result = json!({"jsonrpc": "2.0", "id": body["id"], "result": {"protocolVersion": "2025-06-18"}}).to_string();
                    let event = format!("data: {result}\n\n");
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nMcp-Session-Id: s{sessions}\r\nTransfer-Encoding: chunked\r\n\r\n{:x}\r\n{event}\r\n0\r\n\r\n",
                        event.len()
                    )
                } else if session.as_deref() != Some(&format!("s{sessions}")) {
                    "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n".to_string()
                } else if body.get("id").is_none() {
                    "HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\n\r\n".to_string()
                } else {
                    let result = json!({"jsonrpc": "2.0", "id": body["id"], "result": {"tools": []}}).to_string();
                    format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{result}", result.len())
                };
                stream.write_all(reply.as_bytes()).await.unwrap();
                stream.shutdown().await.unwrap();
            }
        });
        format!("http://{addr}/mcp")
    }

    async fn line(rx: &mut mpsc::Receiver<String>) -> Value {
        let line = tokio::time::timeout(Duration::from_secs(5), rx.recv()).await.unwrap().unwrap();
        serde_json::from_str(&line).unwrap()
    }

    #[tokio::test]
    async fn messages_go_over_http_and_a_forgotten_session_is_renewed() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        // The 4th request finds the server restarted.
        let url = fake_server(Arc::clone(&seen), 4).await;
        let bridge = Bridge::new(Target::parse(&url).unwrap(), "pitwall_s_t".into());
        let (out, mut rx) = mpsc::channel(16);

        bridge.handle(json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}), &out).await;
        assert_eq!(line(&mut rx).await["result"]["protocolVersion"], "2025-06-18");
        bridge.handle(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}), &out).await;
        bridge.handle(json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}), &out).await;
        assert_eq!(line(&mut rx).await["id"], 2);

        // The server restarted: the bridge opens a new session and asks again.
        bridge.handle(json!({"jsonrpc": "2.0", "id": 3, "method": "tools/list"}), &out).await;
        assert_eq!(line(&mut rx).await["id"], 3);
        assert!(rx.try_recv().is_err(), "the renewal's own answer is not passed on");

        let seen = seen.lock().unwrap().clone();
        let calls: Vec<(String, Option<String>)> =
            seen.iter().map(|s| (s.body["method"].as_str().unwrap_or_default().to_string(), s.session.clone())).collect();
        assert_eq!(
            calls,
            [
                ("initialize".into(), None),
                ("notifications/initialized".into(), Some("s1".into())),
                ("tools/list".into(), Some("s1".into())),
                ("tools/list".into(), Some("s1".into())),
                ("initialize".into(), None),
                ("notifications/initialized".into(), Some("s12".into())),
                ("tools/list".into(), Some("s12".into())),
            ]
        );
        assert!(seen.iter().all(|s| s.method == "POST" && s.auth.as_deref() == Some("Bearer pitwall_s_t")));
    }

    #[tokio::test]
    async fn a_request_that_cannot_go_gets_an_error_response() {
        // Nothing listens on this port.
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/mcp", listener.local_addr().unwrap());
        drop(listener);
        let bridge = Bridge::new(Target::parse(&url).unwrap(), "pitwall_s_secret".into());
        let (out, mut rx) = mpsc::channel(16);
        bridge.handle(json!({"jsonrpc": "2.0", "id": 9, "method": "tools/list"}), &out).await;
        let error = line(&mut rx).await;
        assert_eq!(error["id"], 9);
        let message = error["error"]["message"].as_str().unwrap();
        assert!(message.starts_with("pitwall: ") && !message.contains("secret"), "{message}");
        bridge.handle(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}), &out).await;
        assert!(rx.try_recv().is_err(), "a notification gets no answer");
    }
}
