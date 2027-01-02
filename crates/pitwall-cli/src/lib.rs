//! The `pitwall` command; `orch`, its old name, runs the same code (D-012).

mod connect;
mod init;

use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::Arc;

use clap::{Args, Parser, Subcommand};
use connect::{AgentCli, Connect};
use tracing_subscriber::EnvFilter;

#[derive(Parser)]
#[command(name = "pitwall", version, about = "The pit wall for your AI coding agents: one board for their terminals and tasks")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Start the board server
    Serve(ServeArgs),
    /// Register the task tools (/mcp) with an agent CLI
    Connect(ConnectArgs),
    /// Print an agent's token, for `export PITWALL_TOKEN="$(pitwall token <agent>)"`
    Token(TokenArgs),
    /// Make the task folders and notes in a project, so `pitwall serve` there has task tools
    Init(InitArgs),
}

#[derive(Args)]
struct InitArgs {
    /// The project's folder
    #[arg(default_value = ".")]
    dir: PathBuf,
}

#[derive(Args)]
struct ServeArgs {
    /// Local mode: listen on 127.0.0.1 only, no login
    #[arg(long)]
    local: bool,

    /// Server mode: the address people open, e.g. https://pitwall.example.com (the only allowed Origin).
    /// Needs --data, and PITWALL_ROOT_TOKEN in the environment
    #[arg(long, env = "PITWALL_PUBLIC_URL", value_name = "URL")]
    public_url: Option<String>,

    /// Server mode: the folder that keeps everything (team.json, board.canvas, vault/); made if missing
    #[arg(long, env = "PITWALL_DATA", value_name = "DIR")]
    data: Option<PathBuf>,

    /// Server mode: the address to listen on
    #[arg(long, env = "PITWALL_LISTEN", default_value = "0.0.0.0:7777", value_name = "ADDR")]
    listen: SocketAddr,

    /// Local mode: the port to listen on
    #[arg(long, default_value_t = pitwall_server::DEFAULT_PORT)]
    port: u16,

    /// Built web UI to serve at /; when the folder is not there, the board built into this binary
    #[arg(long, default_value = "web/dist")]
    web_dir: PathBuf,

    /// Task folder for the MCP task tools at /mcp
    #[arg(long, default_value = init::TASKS)]
    tasks: PathBuf,

    /// Journal folder: each task transition is noted in the day's file
    #[arg(long, default_value = init::JOURNAL)]
    journal: PathBuf,

    /// Board layout (JSON Canvas), kept across page reloads
    #[arg(long, default_value = BOARD)]
    board: PathBuf,

    /// Agent tokens and roles; created with fresh tokens if missing
    /// [default: ~/.config/pitwall/agents.yaml, else the old ~/.config/orch/agents.yaml;
    /// in server mode <data>/agents.yaml]
    #[arg(long)]
    agents: Option<PathBuf>,
}

#[derive(Args)]
struct ConnectArgs {
    /// Agent CLI to connect; it uses the token of the agent with the same name
    #[arg(value_enum)]
    agent: AgentCli,

    /// Run the command now instead of showing it
    #[arg(long)]
    apply: bool,

    /// Address of the task tools
    #[arg(long, default_value_t = format!("http://127.0.0.1:{}{}", pitwall_server::DEFAULT_PORT, pitwall_mcp::PATH))]
    url: String,

    /// Name of the MCP server in the agent's config
    #[arg(long, default_value = "tasks")]
    name: String,

    /// Agent tokens and roles; created with fresh tokens if missing
    /// [default: ~/.config/pitwall/agents.yaml, else the old ~/.config/orch/agents.yaml]
    #[arg(long)]
    agents: Option<PathBuf>,
}

#[derive(Args)]
struct TokenArgs {
    /// Agent name, as in agents.yaml
    agent: String,

    /// Agent tokens and roles; created with fresh tokens if missing
    /// [default: ~/.config/pitwall/agents.yaml, else the old ~/.config/orch/agents.yaml]
    #[arg(long)]
    agents: Option<PathBuf>,
}

/// The board file when `--board` is not given.
const BOARD: &str = ".pitwall/board.canvas";
/// Where the board and its projects lived before the rename (D-012).
const OLD_STATE: &str = ".orch";

/// Runs the command line. `old_name`: started as `orch`, the name before Pitwall.
#[tokio::main]
pub async fn run(old_name: bool) -> ExitCode {
    // Logs go to stderr, so `$(pitwall token …)` captures only the token.
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info,rmcp=warn")))
        .with_writer(std::io::stderr)
        .init();

    match Cli::parse().command {
        Command::Serve(args) => {
            if old_name {
                eprintln!("orch is now called pitwall; `orch` keeps working");
            }
            serve(args).await
        }
        Command::Connect(args) => connect(args),
        Command::Token(args) => token(args),
        Command::Init(args) => make_folders(&args.dir),
    }
}

fn make_folders(dir: &Path) -> ExitCode {
    let made = match init::init(dir) {
        Ok(made) => made,
        Err(err) => {
            eprintln!("pitwall: cannot make the task folders in {}: {err}", dir.display());
            return ExitCode::FAILURE;
        }
    };
    println!("pitwall init: {}", dir.display());
    for path in &made.created {
        println!("  created  {}", path.display());
    }
    for path in &made.kept {
        println!("  kept     {}", path.display());
    }
    println!();
    println!("Next, in {}:", dir.display());
    println!("  pitwall serve --local              # the board: http://127.0.0.1:{}", pitwall_server::DEFAULT_PORT);
    println!("  pitwall connect claude --apply     # once per agent CLI: claude, codex, agy, opencode");
    println!();
    println!("Point your agents at the rules, e.g. in AGENTS.md or CLAUDE.md:");
    println!("  Manage tasks with the `tasks` MCP tools; the rules are in obsidian/Proses/Agent protokolu.md.");
    ExitCode::SUCCESS
}

fn connect(args: ConnectArgs) -> ExitCode {
    let path = match agents_file(args.agents.as_deref()) {
        Ok(path) => path,
        Err(message) => return fail(&message),
    };
    let agents = match load_agents_at(&path) {
        Ok(agents) => agents,
        Err(message) => return fail(&message),
    };
    let name = args.agent.name();
    let orch = connect::self_command();
    // A file from before this CLI was listed (opencode) has no token for it:
    // `--apply` adds one; showing needs none, and says how to get one.
    let token = match (agents.token_of(name), args.apply) {
        (Some(token), _) => Some(token.to_owned()),
        (None, true) => match add_agent(&path, name) {
            Ok(token) => Some(token),
            Err(message) => return fail(&message),
        },
        (None, false) => None,
    };
    let connect = Connect {
        cli: args.agent,
        server: &args.name,
        url: &args.url,
        token: token.as_deref().unwrap_or_default(),
        orch: &orch,
    };
    if args.apply {
        connect.apply()
    } else {
        println!("{}", connect.instructions());
        if token.is_none() {
            println!(
                "\n{} has no agent named {name} yet: `{orch} connect {name} --apply` adds it with a fresh token.",
                path.display()
            );
        }
        ExitCode::SUCCESS
    }
}

/// Adds `name` to `agents.yaml` at `path` with its default roles and a fresh
/// token; returns the token, which is never printed.
fn add_agent(path: &Path, name: &str) -> Result<String, String> {
    let roles = pitwall_mcp::default_roles(name).ok_or_else(|| format!("agents.yaml has no agent named {name}"))?;
    let agents = pitwall_mcp::Agents::add(path, name, roles).map_err(|err| format!("cannot add {name} to agents.yaml: {err}"))?;
    let token = agents.token_of(name).ok_or_else(|| format!("agents.yaml has no agent named {name}"))?;
    let roles: Vec<&str> = roles.iter().map(|r| r.as_str()).collect();
    println!(
        "Added {name} to {} with a fresh token (roles: {}). A running `pitwall serve` reads tokens when it starts: \
         restart it so {name} can use the task tools.",
        path.display(),
        roles.join(", ")
    );
    Ok(token.to_owned())
}

fn token(args: TokenArgs) -> ExitCode {
    let agents = match load_agents(args.agents.as_deref()) {
        Ok(agents) => agents,
        Err(message) => return fail(&message),
    };
    match agents.token_of(&args.agent) {
        Some(token) => {
            println!("{token}");
            ExitCode::SUCCESS
        }
        None => fail(&format!("agents.yaml has no agent named {}", args.agent)),
    }
}

fn fail(message: &str) -> ExitCode {
    eprintln!("pitwall: {message}");
    ExitCode::FAILURE
}

/// The usage error of `pitwall serve` without a mode.
const NO_MODE: &str = "pitwall serve needs a mode:\n  \
    pitwall serve --local                                    # this computer only, no login\n  \
    pitwall serve --public-url https://… --data <folder>     # server mode, with PITWALL_ROOT_TOKEN set";

async fn serve(args: ServeArgs) -> ExitCode {
    if args.local {
        if args.public_url.is_some() || args.data.is_some() {
            tracing::warn!("--local: --public-url and --data (or PITWALL_PUBLIC_URL, PITWALL_DATA) are for server mode; not used");
        }
        return serve_local(args).await;
    }
    match args.public_url.clone() {
        Some(public_url) => serve_team(args, public_url).await,
        None => {
            eprintln!("pitwall: {NO_MODE}");
            ExitCode::from(2)
        }
    }
}

/// The board built into the binary, or the `--web-dir` folder, if either is there.
fn web_dir_of(dir: PathBuf) -> Option<PathBuf> {
    if dir.is_dir() {
        Some(dir)
    } else if pitwall_server::web::built_in() {
        tracing::info!(
            path = %dir.display(),
            files = pitwall_server::web::file_count(),
            "no web UI folder here; serving the board built into this binary"
        );
        Some(dir)
    } else {
        tracing::warn!(
            path = %dir.display(),
            "web UI not found, and this binary has no board built in: run `npm --prefix web run build`, \
             then build pitwall again (or pass --web-dir). Serving terminals only."
        );
        None
    }
}

/// Server mode (`docs/server-rejimi.md` §3): everything lives in `--data`;
/// root is `PITWALL_ROOT` (default k4) with the token `PITWALL_ROOT_TOKEN`.
async fn serve_team(args: ServeArgs, public_url: String) -> ExitCode {
    let Some(data) = args.data.clone() else {
        eprintln!("pitwall: server mode needs --data <folder> (or PITWALL_DATA): where team.json, the board and the vault live");
        return ExitCode::from(2);
    };
    if let Err(why) = pitwall_server::public_origin(&public_url) {
        eprintln!("pitwall: {why}");
        return ExitCode::from(2);
    }
    let root = std::env::var("PITWALL_ROOT").ok().filter(|r| !r.trim().is_empty()).unwrap_or_else(|| pitwall_server::DEFAULT_ROOT.into());
    let Some(root_token) = std::env::var("PITWALL_ROOT_TOKEN").ok().filter(|t| !t.is_empty()) else {
        eprintln!(
            "pitwall: server mode needs PITWALL_ROOT_TOKEN, root's login token ({}+ characters), in the environment",
            pitwall_server::MIN_ROOT_TOKEN
        );
        return ExitCode::from(2);
    };
    if let Some(problem) = pitwall_server::root_token_problem(&root_token) {
        eprintln!("pitwall: {problem}");
        return ExitCode::from(2);
    }
    let board = match prepare_data(&data) {
        Ok(board) => board,
        Err(message) => return fail(&message),
    };
    let team = match pitwall_server::Team::open(&pitwall_server::TeamConfig {
        public_url: public_url.clone(),
        data: data.clone(),
        root: root.clone(),
        root_token,
    }) {
        Ok(team) => team,
        Err(err) => return fail(&format!("cannot start server mode: {err}")),
    };

    let obsidian = data.join(VAULT).join("obsidian");
    let agents = args.agents.clone().unwrap_or_else(|| data.join("agents.yaml"));
    let mcp = match mcp_config(&obsidian.join("Tapşırıqlar"), &obsidian.join("Jurnal"), Some(&agents)) {
        Ok(mcp) => mcp,
        Err(message) => return fail(&message),
    };
    let listener = match tokio::net::TcpListener::bind(args.listen).await {
        Ok(listener) => listener,
        Err(err) => return fail(&format!("cannot listen on {}: {err}", args.listen)),
    };
    let addr = listener.local_addr().unwrap_or(args.listen);
    tracing::info!(root = %root, data = %data.display(), "server mode: the board at {public_url}");
    tracing::info!("listening on http://{addr}");
    let config = pitwall_server::Config {
        web_dir: web_dir_of(args.web_dir),
        // The server opens no terminal of its own in server mode.
        default_cwd: data,
        mcp,
        board: Some(board),
    };
    let shutdown = async {
        let _ = tokio::signal::ctrl_c().await;
        tracing::info!("shutting down");
    };
    match pitwall_server::serve_with(listener, config, pitwall_server::Mode::Team(Arc::new(team)), shutdown).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => fail(&format!("server error: {err}")),
    }
}

/// The vault folder inside `--data`.
const VAULT: &str = "vault";

/// Makes what server mode keeps in `data` (§3) and is missing: the folder,
/// `board.canvas` and the vault (`pitwall init <data>/vault`). `team.json` is
/// made by the server. Returns the board file.
fn prepare_data(data: &Path) -> Result<PathBuf, String> {
    let vault = data.join(VAULT);
    std::fs::create_dir_all(&vault).map_err(|err| format!("cannot make {}: {err}", vault.display()))?;
    let made = init::init(&vault).map_err(|err| format!("cannot make the vault in {}: {err}", vault.display()))?;
    if !made.created.is_empty() {
        tracing::info!(path = %vault.display(), files = made.created.len(), "made the vault");
    }
    let board = data.join("board.canvas");
    if !board.exists() {
        std::fs::write(&board, "{\"nodes\": [], \"edges\": []}\n").map_err(|err| format!("cannot make {}: {err}", board.display()))?;
    }
    Ok(board)
}

async fn serve_local(args: ServeArgs) -> ExitCode {
    if args.board == Path::new(BOARD) {
        carry_old_state(Path::new(OLD_STATE), Path::new(BOARD).parent().unwrap_or(Path::new(".")));
    }

    let default_cwd = match std::env::current_dir() {
        Ok(dir) => dir,
        Err(err) => {
            eprintln!("pitwall: cannot read the current directory: {err}");
            return ExitCode::FAILURE;
        }
    };
    let web_dir = web_dir_of(args.web_dir);

    let mcp = match mcp_config(&args.tasks, &args.journal, args.agents.as_deref()) {
        Ok(mcp) => mcp,
        Err(message) => {
            eprintln!("pitwall: {message}");
            return ExitCode::FAILURE;
        }
    };

    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, args.port));
    let listener = match tokio::net::TcpListener::bind(addr).await {
        Ok(listener) => listener,
        Err(err) => {
            eprintln!("pitwall: cannot listen on {addr}: {err}");
            return ExitCode::FAILURE;
        }
    };
    let addr = listener.local_addr().unwrap_or(addr);
    tracing::info!("listening on http://{addr}");
    if let Some(mcp) = &mcp {
        let names: Vec<&str> = mcp.agents.agents().map(|a| a.name.as_str()).collect();
        tracing::info!(agents = %names.join(", "), "task tools at http://{addr}{}", pitwall_mcp::PATH);
    }

    let config = pitwall_server::Config {
        web_dir,
        default_cwd,
        mcp,
        board: Some(args.board.clone()),
    };
    let shutdown = async {
        let _ = tokio::signal::ctrl_c().await;
        tracing::info!("shutting down");
    };
    let served = match kept_terminals(addr.port(), &args.board) {
        Some(tmux) => pitwall_server::serve_kept(listener, config, tmux, shutdown).await,
        None => pitwall_server::serve(listener, config, shutdown).await,
    };
    match served {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("pitwall: server error: {err}");
            ExitCode::FAILURE
        }
    }
}

/// With `PITWALL_TMUX=1`, the tmux that terminals run in so they outlive the
/// server (T-220). Without a tmux that will do they end with it, as ever.
fn kept_terminals(port: u16, board: &Path) -> Option<pitwall_server::tmux::Tmux> {
    if !std::env::var("PITWALL_TMUX").is_ok_and(|v| v == "1") {
        return None;
    }
    match pitwall_server::tmux::Tmux::find(port, board) {
        Ok(tmux) => {
            tracing::info!("terminals outlive the server: tmux -L {} attach", tmux.socket());
            Some(tmux)
        }
        Err(why) => {
            tracing::warn!("PITWALL_TMUX: terminals will end with the server: {why}");
            None
        }
    }
}

/// The task folder and agent tokens for `/mcp`. A missing task folder only
/// turns the tools off; a broken tokens file stops the server.
fn mcp_config(tasks: &Path, journal: &Path, agents: Option<&Path>) -> Result<Option<pitwall_mcp::McpConfig>, String> {
    if !tasks.is_dir() {
        tracing::warn!(
            path = %tasks.display(),
            "task folder not found; the MCP task tools are off. Run `pitwall init` in the project to make it, then start again."
        );
        return Ok(None);
    }
    let mut vault = pitwall_core::Vault::open(tasks).map_err(|err| err.to_string())?;
    if journal.is_dir() {
        tracing::info!(path = %journal.display(), "task transitions go to the journal");
        vault = vault.with_journal(journal);
    } else {
        tracing::warn!(path = %journal.display(), "journal folder not found; transitions are not journaled");
    }
    Ok(Some(pitwall_mcp::McpConfig {
        vault: Arc::new(vault),
        agents: load_agents(agents)?,
        board: None,
    }))
}

/// `agents.yaml`: `path` if given, else the default one.
fn agents_file(path: Option<&Path>) -> Result<PathBuf, String> {
    match path {
        Some(path) => Ok(path.to_path_buf()),
        None => pitwall_mcp::default_path().ok_or_else(|| "cannot find a config folder: set HOME or pass --agents".into()),
    }
}

/// Reads `agents.yaml`, creating it with fresh tokens if it is missing.
fn load_agents(path: Option<&Path>) -> Result<pitwall_mcp::Agents, String> {
    load_agents_at(&agents_file(path)?)
}

/// Reads the `agents.yaml` at `path`, creating it with fresh tokens if it is missing.
fn load_agents_at(path: &Path) -> Result<pitwall_mcp::Agents, String> {
    if path.exists() {
        return pitwall_mcp::Agents::load(path).map_err(|err| format!("cannot read agent tokens: {err}"));
    }
    let agents =
        pitwall_mcp::Agents::create_default(path).map_err(|err| format!("cannot create {}: {err}", path.display()))?;
    tracing::info!(path = %path.display(), "created agent tokens (keep this file private)");
    Ok(agents)
}

/// The board, its projects and handoffs lived in `.orch/` before the rename
/// (D-012). On the first start without `.pitwall/` they are copied over; the
/// old folder is left as it was, so a server still running from it loses
/// nothing.
fn carry_old_state(old: &Path, new: &Path) {
    if new.exists() || !old.is_dir() {
        return;
    }
    match copy_tree(old, new) {
        Ok(()) => tracing::info!("copied {} to {} (the old name's folder is kept)", old.display(), new.display()),
        Err(err) => eprintln!("pitwall: cannot copy {} to {}: {err}", old.display(), new.display()),
    }
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let target = to.join(entry.file_name());
        if kind.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else if kind.is_file() {
            std::fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_old_folder_is_copied_once_and_kept() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join(".orch");
        std::fs::create_dir_all(old.join("boards")).unwrap();
        std::fs::write(old.join("board.canvas"), "{}").unwrap();
        std::fs::write(old.join("boards/x.canvas"), "[]").unwrap();
        let new = dir.path().join(".pitwall");
        carry_old_state(&old, &new);
        assert_eq!(std::fs::read_to_string(new.join("board.canvas")).unwrap(), "{}");
        assert_eq!(std::fs::read_to_string(new.join("boards/x.canvas")).unwrap(), "[]");
        assert!(old.join("board.canvas").exists(), "the old folder stays");
        // A second start does not copy over what the new folder now holds.
        std::fs::write(new.join("board.canvas"), "{\"nodes\": []}").unwrap();
        carry_old_state(&old, &new);
        assert_eq!(std::fs::read_to_string(new.join("board.canvas")).unwrap(), "{\"nodes\": []}");
    }
}
