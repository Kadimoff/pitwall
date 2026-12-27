//! The one socket to the server, kept open for as long as the runner runs.
//!
//! The runner dials `wss://<server>/ws/runner` with the member's token,
//! says `Hello` (with the terminals it still holds) and waits for `Welcome`.
//! Then it does what the server asks until the socket drops, and dials
//! again after 1, 2, 4 … 30 s; the terminals live on meanwhile. A socket
//! that hears nothing for 60 s (it pings every 20 s) counts as dropped. A
//! `Refused`, or a token the server does not take, ends the runner, with
//! one exception: a token the server took before and no longer takes was
//! renewed (T-170). Then the terminals keep running for `token_grace`
//! while the runner waits for the new token (pasted, or in `runner.toml`).

use std::sync::{Arc, OnceLock};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use pitwall_proto::{ToRunner, ToServer, VERSION, decode_frame};
use tokio::sync::mpsc;
use tokio::time::Instant;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::{HeaderValue, StatusCode, header};
use tokio_tungstenite::tungstenite::{Bytes, Error as WsError, Message};
use tokio_tungstenite::{Connector, connect_async_tls_with_config};

use crate::config::{Settings, Token};
use crate::fs;
use crate::log;
use crate::terms::{Local, StartSpec, Terms, text};

/// Messages queued for the socket before senders wait.
const OUT_QUEUE: usize = 256;

/// The runner's clocks; tests shorten them.
#[derive(Debug, Clone)]
pub struct Timing {
    pub ping: Duration,
    /// Silence after which the socket counts as dropped.
    pub dead: Duration,
    /// The first wait before dialing again; it doubles up to `max_backoff`.
    pub backoff: Duration,
    pub max_backoff: Duration,
    /// For the connection and for `Welcome`.
    pub handshake: Duration,
    /// How long the terminals wait for a new token once the server stopped
    /// taking the one it took before.
    pub token_grace: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            ping: Duration::from_secs(20),
            dead: Duration::from_secs(60),
            backoff: Duration::from_secs(1),
            max_backoff: Duration::from_secs(30),
            handshake: Duration::from_secs(15),
            token_grace: Duration::from_secs(30 * 60),
        }
    }
}

/// How one socket ended.
enum Ended {
    /// Dial again.
    Lost { welcomed: bool, why: String },
    /// Do not: the server will not take this runner.
    Refused(String),
    /// The server does not take the token (401).
    TokenRefused(String),
}

/// Holds the socket and the terminals until the server refuses the runner;
/// returns why. Needs a Tokio runtime.
pub async fn run(settings: Settings, local: Local, timing: Timing) -> String {
    run_with(settings, local, timing, None).await
}

/// [`run`], taking a new token from `tokens` when the server stops taking
/// the one it took before (it was renewed): the terminals keep running
/// meanwhile, for [`Timing::token_grace`].
pub async fn run_with(mut settings: Settings, local: Local, timing: Timing, mut tokens: Option<mpsc::Receiver<Token>>) -> String {
    let terms = Arc::new(Terms::default());
    let mut wait = timing.backoff;
    // Whether this token, or one before it, was ever taken.
    let mut taken = false;
    loop {
        let ended = connect(&settings, &local, &terms, &timing).await;
        terms.unlink();
        match ended {
            Ended::TokenRefused(reason) if taken && !terms.held().is_empty() => {
                match wait_for_token(&terms, &timing, tokens.as_mut(), &reason).await {
                    Some(token) => {
                        settings.token = token;
                        wait = timing.backoff;
                        continue;
                    }
                    None => {
                        terms.stop_all();
                        let minutes = timing.token_grace.as_secs_f32() / 60.0;
                        return format!("{reason}; no new token came in {minutes} min, so the terminals ended");
                    }
                }
            }
            Ended::Refused(reason) | Ended::TokenRefused(reason) => {
                terms.stop_all();
                return reason;
            }
            Ended::Lost { welcomed, why } => {
                if welcomed {
                    taken = true;
                    wait = timing.backoff;
                }
                log(&format!("{why}; connecting again in {} s", wait.as_secs_f32()));
            }
        }
        tokio::time::sleep(wait).await;
        wait = (wait * 2).min(timing.max_backoff);
    }
}

/// Waits up to `token_grace` for a new token; `None` if none comes (or
/// nothing can bring one).
async fn wait_for_token(terms: &Terms, timing: &Timing, tokens: Option<&mut mpsc::Receiver<Token>>, reason: &str) -> Option<Token> {
    let tokens = tokens?;
    let held = terms.held().len();
    let minutes = timing.token_grace.as_secs_f32() / 60.0;
    log(&format!(
        "{reason}. It was probably renewed: your {held} terminal(s) keep running for {minutes} min. \
Paste the new token here and press Enter (or put it in runner.toml)."
    ));
    let deadline = Instant::now() + timing.token_grace;
    loop {
        match tokio::time::timeout_at(deadline, tokens.recv()).await {
            Ok(Some(token)) if token.looks_right() => {
                log("trying the new token");
                return Some(token);
            }
            Ok(Some(_)) => log("that is not a member token (pitwall_m_…); paste it again"),
            Ok(None) | Err(_) => return None,
        }
    }
}

/// rustls with ring and the Mozilla roots: no system TLS library needed.
///
/// rustls 0.23.48 deprecates ring's provider for lacking post-quantum key
/// exchange; aws-lc-rs has it but needs cmake and a C toolchain for every
/// target (Windows included), and a stolen recording of this socket is worth
/// little once the member's token is rotated.
#[allow(deprecated)]
pub(crate) fn tls() -> Arc<rustls::ClientConfig> {
    static CONFIG: OnceLock<Arc<rustls::ClientConfig>> = OnceLock::new();
    CONFIG
        .get_or_init(|| {
            let roots = rustls::RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
            let config = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
                .with_safe_default_protocol_versions()
                .expect("ring supports TLS 1.2 and 1.3")
                .with_root_certificates(roots)
                .with_no_client_auth();
            Arc::new(config)
        })
        .clone()
}

fn lost(welcomed: bool, why: impl Into<String>) -> Ended {
    Ended::Lost { welcomed, why: why.into() }
}

/// One socket, from dialing to its end.
async fn connect(settings: &Settings, local: &Local, terms: &Arc<Terms>, timing: &Timing) -> Ended {
    let mut request = match settings.server.socket_url().into_client_request() {
        Ok(request) => request,
        Err(err) => return Ended::Refused(format!("bad server address: {err}")),
    };
    let Ok(bearer) = HeaderValue::from_str(&format!("Bearer {}", settings.token.expose())) else {
        return Ended::Refused("the token has characters a header cannot carry; copy it again".into());
    };
    let headers = request.headers_mut();
    headers.insert(header::AUTHORIZATION, bearer);
    headers.insert(header::USER_AGENT, HeaderValue::from_static(concat!("pitwall-runner/", env!("CARGO_PKG_VERSION"))));
    let connector = if settings.server.tls() { Connector::Rustls(tls()) } else { Connector::Plain };

    let dialed = tokio::time::timeout(timing.handshake, connect_async_tls_with_config(request, None, true, Some(connector))).await;
    let socket = match dialed {
        Err(_) => return lost(false, format!("{} did not answer", settings.server)),
        Ok(Err(WsError::Http(response))) => {
            let status = response.status();
            let body = response.body().as_deref().map(String::from_utf8_lossy).unwrap_or_default();
            let said = body.trim().chars().take(200).collect::<String>();
            let said = if said.is_empty() { String::new() } else { format!(": {said}") };
            return match status {
                StatusCode::UNAUTHORIZED => Ended::TokenRefused(format!("the server does not take this token ({status}{said}); ask for a new one")),
                StatusCode::FORBIDDEN => Ended::Refused(format!("the server refused this runner ({status}{said})")),
                _ => lost(false, format!("the server answered {status}{said}")),
            };
        }
        Ok(Err(err)) => return lost(false, format!("cannot reach {}: {err}", settings.server)),
        Ok(Ok((socket, _))) => socket,
    };

    let (mut sink, mut stream) = socket.split();
    let (out, mut queue) = mpsc::channel::<Message>(OUT_QUEUE);
    let mut writer = tokio::spawn(async move {
        while let Some(message) = queue.recv().await {
            if sink.send(message).await.is_err() {
                return;
            }
        }
        let _ = sink.close().await;
    });
    // Ends the writer (and with it every terminal's hold on this socket)
    // however this function returns.
    let _writer_guard = AbortOnDrop(writer.abort_handle());

    let hello = ToServer::Hello {
        proto: VERSION,
        host: settings.host.clone(),
        os: std::env::consts::OS.into(),
        home: local.home.as_deref().map(fs::shown).unwrap_or_default(),
        agents: local.lookup.agents(),
        sessions: terms.held(),
        features: features(&local.lookup),
    };
    if out.send(text(&hello)).await.is_err() {
        return lost(false, "the connection closed");
    }

    let first = tokio::time::timeout(timing.handshake, async {
        loop {
            match stream.next().await {
                Some(Ok(Message::Text(text))) => return Ok(text),
                Some(Ok(Message::Close(_))) | None => return Err("the server closed the connection".to_string()),
                Some(Ok(_)) => {}
                Some(Err(err)) => return Err(format!("connection lost: {err}")),
            }
        }
    })
    .await;
    let first = match first {
        Err(_) => return lost(false, "the server did not welcome this runner"),
        Ok(Err(why)) => return lost(false, why),
        Ok(Ok(first)) => first,
    };
    match serde_json::from_str::<ToRunner>(&first) {
        Ok(ToRunner::Welcome { member, runner }) => {
            let held = terms.held().len();
            log(&format!("connected to {} as {runner} (member {member}); {held} terminal(s) held", settings.server));
        }
        Ok(ToRunner::Refused { reason }) => return Ended::Refused(format!("the server refused this runner: {reason}")),
        Ok(_) => return lost(false, "the server did not start with Welcome"),
        Err(_) => return lost(false, "the server's first message is not one this runner knows"),
    }
    terms.link(out.clone());

    let mut ping = tokio::time::interval_at(Instant::now() + timing.ping, timing.ping);
    let mut heard = Instant::now();
    loop {
        tokio::select! {
            frame = stream.next() => {
                let frame = match frame {
                    None | Some(Ok(Message::Close(_))) => return lost(true, "the server closed the connection"),
                    Some(Err(err)) => return lost(true, format!("connection lost: {err}")),
                    Some(Ok(frame)) => frame,
                };
                heard = Instant::now();
                match frame {
                    Message::Text(text) => match serde_json::from_str::<ToRunner>(&text) {
                        Ok(message) => {
                            if let Some(reason) = handle(message, local, terms, &out).await {
                                return Ended::Refused(reason);
                            }
                        }
                        // Not the text: it may carry a session's token.
                        Err(err) => log(&format!("a message from the server was not understood ({:?} error)", err.classify())),
                    },
                    Message::Binary(frame) => {
                        if let Ok((sid, bytes)) = decode_frame(&frame)
                            && let Some(term) = terms.get(sid)
                        {
                            let _ = term.write(bytes);
                        }
                    }
                    // tungstenite answers pings itself; a pong only says the server is there.
                    _ => {}
                }
            }
            _ = ping.tick() => {
                let _ = out.try_send(Message::Ping(Bytes::new()));
            }
            () = tokio::time::sleep_until(heard + timing.dead) => {
                return lost(true, format!("no word from the server for {} s", timing.dead.as_secs()));
            }
            _ = &mut writer => return lost(true, "cannot write to the server"),
        }
    }
}

struct AbortOnDrop(tokio::task::AbortHandle);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// Does what one message asks; `Some(reason)` when the server refuses the runner.
async fn handle(message: ToRunner, local: &Local, terms: &Arc<Terms>, out: &mpsc::Sender<Message>) -> Option<String> {
    match message {
        ToRunner::Welcome { .. } => {}
        ToRunner::Refused { reason } => return Some(format!("the server refused this runner: {reason}")),
        ToRunner::Start { sid, agent, program, cwd, cols, rows, env, worktree } => {
            let spec = StartSpec {
                sid,
                agent,
                program,
                cwd,
                size: pitwall_pty::Size { cols, rows },
                env,
                worktree,
            };
            if spec.worktree.is_some() {
                // git may take a while: the socket keeps being read meanwhile.
                let (terms, local, out) = (Arc::clone(terms), local.clone(), out.clone());
                tokio::spawn(async move { start(&terms, &local, spec, &out).await });
            } else {
                start(terms, local, spec, out).await;
            }
        }
        ToRunner::Resize { sid, cols, rows } => {
            if let Some(term) = terms.get(&sid)
                && let Err(err) = term.resize(pitwall_pty::Size { cols, rows })
            {
                log(&format!("resize of {sid} failed: {err}"));
            }
        }
        ToRunner::Signal { sid, signal } => {
            if let Some(term) = terms.get(&sid)
                && let Err(err) = term.signal(signal)
            {
                log(&format!("signal to {sid} failed: {err}"));
            }
        }
        ToRunner::Stop { sid } => {
            if terms.stop(&sid) {
                log(&format!("stopped {sid}"));
            }
        }
        ToRunner::Replay { sid } => {
            terms.replay(&sid);
        }
        ToRunner::Ask { req, ask } => {
            let out = out.clone();
            let home = local.home.clone();
            let git = match ask {
                pitwall_proto::Ask::Clone { .. } | pitwall_proto::Ask::Changes { .. } | pitwall_proto::Ask::Repo { .. } => {
                    Some(crate::worktree::Git::find(&local.lookup))
                }
                _ => None,
            };
            // `gh`, with the member's own login: the GitHub panel (D-023), and clones from github.com (D-025).
            let gh = match ask {
                pitwall_proto::Ask::Github { .. } | pitwall_proto::Ask::Clone { .. } => local.lookup.find("gh"),
                _ => None,
            };
            // A terminal's folder, for what it changed.
            let folder = match &ask {
                pitwall_proto::Ask::Changes { sid } => terms.get(sid).map(|term| term.folder().to_path_buf()),
                _ => None,
            };
            tokio::spawn(async move {
                let answer = tokio::task::spawn_blocking(move || match (&ask, git) {
                    (pitwall_proto::Ask::Github { query }, _) => {
                        let said = match gh {
                            Some(gh) => pitwall_proto::github::run(&gh, query),
                            None => pitwall_proto::github::without_gh(query),
                        };
                        match said {
                            Ok(value) => pitwall_proto::Answer::Value { value },
                            Err(message) => pitwall_proto::Answer::Error { message },
                        }
                    }
                    (pitwall_proto::Ask::Clone { repo, branch, path }, Some(git)) => crate::clone::answer(git, gh.as_deref(), repo, branch.as_deref(), path, home.as_deref()),
                    (pitwall_proto::Ask::Repo { root }, Some(git)) => crate::repo::answer(git, root),
                    (pitwall_proto::Ask::Changes { sid }, Some(git)) => match folder {
                        Some(folder) => crate::changes::answer(git, &folder),
                        None => pitwall_proto::Answer::Error { message: format!("this computer has no terminal {sid}") },
                    },
                    _ => fs::answer(&ask, home.as_deref()),
                })
                    .await
                    .unwrap_or_else(|err| pitwall_proto::Answer::Error { message: format!("the runner failed: {err}") });
                let _ = out.send(text(&ToServer::Answer { req, answer })).await;
            });
        }
    }
    None
}

/// What this runner answers besides terminals: a clone, a card's changes,
/// a repo card's git state (D-024), the GitHub sign-in (D-025), and the
/// GitHub panel when this computer has `gh` (D-023).
fn features(lookup: &crate::agents::Lookup) -> Vec<String> {
    let mut features: Vec<String> =
        [pitwall_proto::FEATURE_CLONE, pitwall_proto::FEATURE_CHANGES, pitwall_proto::FEATURE_REPO, pitwall_proto::FEATURE_GITHUB_LOGIN].map(String::from).into();
    if lookup.find("gh").is_some() {
        features.push(pitwall_proto::FEATURE_GITHUB.into());
    }
    features
}

/// Starts a terminal and tells the server how it went.
async fn start(terms: &Terms, local: &Local, spec: StartSpec, out: &mpsc::Sender<Message>) {
    let (sid, agent) = (spec.sid.clone(), spec.agent.clone());
    let worktree = spec.worktree.clone();
    match terms.open(spec, local).await {
        Ok(Some(term)) => {
            let pid = term.pid();
            let _ = out.send(text(&ToServer::Started { sid: sid.clone(), pid })).await;
            terms.go_live(&term);
            let place = worktree.map(|branch| format!(" in the worktree of {branch}")).unwrap_or_default();
            log(&format!("started {agent} ({sid}){place}"));
        }
        Ok(None) => log(&format!("{sid} was stopped before it started")),
        Err(error) => {
            log(&format!("could not start {agent} ({sid}): {error}"));
            let _ = out.send(text(&ToServer::Failed { sid, error })).await;
        }
    }
}
