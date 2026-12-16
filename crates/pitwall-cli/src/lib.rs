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
    /// Local mode: listen on 127.0.0.1 only, no login. Required until server mode exists.
    #[arg(long)]
    local: bool,

    /// Port to listen on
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
    /// [default: ~/.config/pitwall/agents.yaml, else the old ~/.config/orch/agents.yaml]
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
    println!("  pitwall connect claude --apply     # once per agent CLI: claude, codex, agy");
    println!();
    println!("Point your agents at the rules, e.g. in AGENTS.md or CLAUDE.md:");
    println!("  Manage tasks with the `tasks` MCP tools; the rules are in obsidian/Proses/Agent protokolu.md.");
    ExitCode::SUCCESS
}

fn connect(args: ConnectArgs) -> ExitCode {
    let agents = match load_agents(args.agents.as_deref()) {
        Ok(agents) => agents,
        Err(message) => return fail(&message),
    };
    let name = args.agent.name();
    let Some(token) = agents.token_of(name) else {
        return fail(&format!("agents.yaml has no agent named {name}"));
    };
    let orch = connect::self_command();
    let connect = Connect {
        cli: args.agent,
        server: &args.name,
        url: &args.url,
        token,
        orch: &orch,
    };
    if args.apply {
        connect.apply()
    } else {
        println!("{}", connect.instructions());
        ExitCode::SUCCESS
    }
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

async fn serve(args: ServeArgs) -> ExitCode {
    if !args.local {
        eprintln!("pitwall: server mode is not built yet; run `pitwall serve --local`");
        return ExitCode::from(2);
    }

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
    let web_dir = if args.web_dir.is_dir() {
        Some(args.web_dir)
    } else if pitwall_server::web::built_in() {
        tracing::info!(
            path = %args.web_dir.display(),
            files = pitwall_server::web::file_count(),
            "no web UI folder here; serving the board built into this binary"
        );
        Some(args.web_dir)
    } else {
        tracing::warn!(
            path = %args.web_dir.display(),
            "web UI not found, and this binary has no board built in: run `npm --prefix web run build`, \
             then build pitwall again (or pass --web-dir). Serving terminals only."
        );
        None
    };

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
        board: Some(args.board),
    };
    let shutdown = async {
        let _ = tokio::signal::ctrl_c().await;
        tracing::info!("shutting down");
    };
    match pitwall_server::serve(listener, config, shutdown).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("pitwall: server error: {err}");
            ExitCode::FAILURE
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

/// Reads `agents.yaml`, creating it with fresh tokens if it is missing.
fn load_agents(path: Option<&Path>) -> Result<pitwall_mcp::Agents, String> {
    let path = match path {
        Some(path) => path.to_path_buf(),
        None => pitwall_mcp::default_path().ok_or("cannot find a config folder: set HOME or pass --agents")?,
    };
    if path.exists() {
        return pitwall_mcp::Agents::load(&path).map_err(|err| format!("cannot read agent tokens: {err}"));
    }
    let agents =
        pitwall_mcp::Agents::create_default(&path).map_err(|err| format!("cannot create {}: {err}", path.display()))?;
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
