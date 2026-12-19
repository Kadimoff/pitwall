use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Args, Parser, Subcommand};
use pitwall_runner::agents::Lookup;
use pitwall_runner::config::{self, Given, Token};
use pitwall_runner::connect::{self, AgentCli};
use pitwall_runner::link::{self, Timing};
use pitwall_runner::terms::Local;
use pitwall_runner::{bridge, log, update};

/// Runs your Pitwall terminals on this computer, for a Pitwall server.
///
/// The token comes from PITWALL_RUNNER_TOKEN or runner.toml (better than
/// --token, which other users of this computer can see in the process list).
#[derive(Parser)]
#[command(name = "pitwall-runner", version, args_conflicts_with_subcommands = true)]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
    #[command(flatten)]
    run: RunArgs,
}

#[derive(Args)]
struct RunArgs {
    /// The server, e.g. https://pitwall.example.com [env: PITWALL_RUNNER_SERVER]
    #[arg(long)]
    server: Option<String>,
    /// Your member token (pitwall_m_…) [env: PITWALL_RUNNER_TOKEN]
    #[arg(long)]
    token: Option<String>,
    /// This computer's name on the board (default: its host name)
    #[arg(long)]
    host: Option<String>,
    /// The program for Shell terminals, e.g. pwsh (default: your login shell; %COMSPEC% on Windows)
    #[arg(long)]
    shell: Option<String>,
    /// Settings file (default: ~/.config/pitwall/runner.toml; %APPDATA%\pitwall\runner.toml on Windows)
    #[arg(long)]
    config: Option<PathBuf>,
}

#[derive(Subcommand)]
enum Command {
    /// Set up an agent CLI to reach the server's task tools from your terminals
    Connect {
        agent: AgentCli,
        /// Make the change now (else the commands are only shown)
        #[arg(long)]
        apply: bool,
        /// The server, for CLIs that need its address (codex)
        #[arg(long)]
        server: Option<String>,
        /// Settings file to read the server from
        #[arg(long)]
        config: Option<PathBuf>,
    },
    /// MCP over stdio to $PITWALL_URL with $PITWALL_TOKEN, for CLIs that
    /// cannot read variables in their config (agy starts it)
    Mcp,
    /// Install the latest release in place of this binary, checked against its SHA256SUMS
    Update {
        /// Only say whether there is a newer release
        #[arg(long)]
        check: bool,
    },
}

fn read_config(path: Option<PathBuf>) -> Result<Option<config::File>, String> {
    let explicit = path.is_some();
    let Some(path) = path.or_else(config::default_path) else { return Ok(None) };
    match config::read_file(&path)? {
        None if explicit => Err(format!("{}: no such file", path.display())),
        file => Ok(file),
    }
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    match cli.command {
        Some(Command::Connect { agent, apply, server, config }) => connect_cli(agent, apply, server, config),
        Some(Command::Mcp) => bridge::main(),
        Some(Command::Update { check }) => update_cli(check),
        None => run(cli.run),
    }
}

fn connect_cli(agent: AgentCli, apply: bool, server: Option<String>, config: Option<PathBuf>) -> ExitCode {
    let file = match read_config(config) {
        Ok(file) => file,
        Err(err) => {
            eprintln!("pitwall-runner: {err}");
            return ExitCode::FAILURE;
        }
    };
    let server = server
        .or_else(|| std::env::var(config::SERVER_VAR).ok().filter(|s| !s.trim().is_empty()))
        .or_else(|| file.and_then(|f| f.server));
    let server = match server.as_deref().map(config::Server::parse).transpose() {
        Ok(server) => server,
        Err(err) => {
            eprintln!("pitwall-runner: {err}");
            return ExitCode::FAILURE;
        }
    };
    let runner = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("pitwall-runner"));
    let home = config::home();
    let steps = match connect::plan(agent, server.as_ref(), &runner, home.as_deref()) {
        Ok(steps) => steps,
        Err(err) => {
            eprintln!("pitwall-runner: {err}");
            return ExitCode::FAILURE;
        }
    };
    if apply {
        connect::apply(agent, &steps, &Lookup::from_env())
    } else {
        println!("{}", connect::instructions(agent, &steps));
        ExitCode::SUCCESS
    }
}

/// How often `runner.toml` is read again for a new token.
const TOKEN_FILE_EVERY: std::time::Duration = std::time::Duration::from_secs(5);

/// New tokens for the runner once its old one was renewed (T-170): a line
/// pasted into this window, or a token that changed in `runner.toml`.
fn new_tokens(config: Option<PathBuf>, first: Option<Token>) -> tokio::sync::mpsc::Receiver<Token> {
    let (tx, rx) = tokio::sync::mpsc::channel(4);
    // Its own thread: a read of stdin blocks, and must not hold the runtime
    // up when it stops. Lines that are not a token are dropped when used.
    let typed = tx.clone();
    std::thread::spawn(move || {
        for line in std::io::stdin().lines() {
            let Ok(line) = line else { return };
            let line = line.trim();
            if !line.is_empty() && typed.blocking_send(Token::new(line)).is_err() {
                return;
            }
        }
    });
    if let Some(path) = config {
        tokio::spawn(async move {
            let mut last = first;
            loop {
                tokio::time::sleep(TOKEN_FILE_EVERY).await;
                let Ok(Some(file)) = config::read_file(&path) else { continue };
                if file.token.is_some() && file.token != last {
                    last = file.token.clone();
                    if let Some(token) = file.token
                        && tx.send(token).await.is_err()
                    {
                        return;
                    }
                }
            }
        });
    }
    rx
}

/// `pitwall-runner update [--check]` (D-021, T-191).
fn update_cli(check: bool) -> ExitCode {
    let current = env!("CARGO_PKG_VERSION");
    let Some(release) = update::Release::github() else {
        eprintln!(
            "pitwall-runner: there is no release file for {}/{}: build it from source (cargo install --path crates/pitwall-runner)",
            std::env::consts::OS,
            std::env::consts::ARCH
        );
        return ExitCode::FAILURE;
    };
    let exe = match std::env::current_exe() {
        Ok(exe) => exe,
        Err(err) => {
            eprintln!("pitwall-runner: cannot tell where this binary is: {err}");
            return ExitCode::FAILURE;
        }
    };
    let runtime = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(err) => {
            eprintln!("pitwall-runner: {err}");
            return ExitCode::FAILURE;
        }
    };
    let tag = match runtime.block_on(release.latest()) {
        Ok(tag) => tag,
        Err(err) => {
            eprintln!("pitwall-runner: cannot find the latest release: {err}");
            return ExitCode::FAILURE;
        }
    };
    let latest = update::version_of(&tag);
    if !update::newer(latest, current) {
        println!("pitwall-runner {current} is the latest release.");
        return ExitCode::SUCCESS;
    }
    if check {
        println!("pitwall-runner {current}: {latest} is out. `pitwall-runner update` installs it.");
        return ExitCode::SUCCESS;
    }
    // Asked before the file changes: afterwards the running one's path no longer matches.
    let running = update::running(&exe);
    println!("Downloading pitwall-runner {latest} ({})…", release.asset);
    if let Err(err) = runtime.block_on(release.install(&tag, &exe)) {
        eprintln!("pitwall-runner: {err}");
        return ExitCode::FAILURE;
    }
    println!("pitwall-runner {latest} is installed at {} (checked against SHA256SUMS).", exe.display());
    let restart = if cfg!(windows) {
        "Ctrl+C in its window and start it again, or Stop-ScheduledTask / Start-ScheduledTask 'Pitwall runner'"
    } else {
        "systemctl --user restart pitwall-runner, or Ctrl+C in its window and start it again"
    };
    match running {
        Some(pids) if pids.is_empty() => {}
        Some(pids) => {
            let pids = pids.iter().map(u32::to_string).collect::<Vec<_>>().join(", ");
            println!(
                "pitwall-runner is running here (pid {pids}): it keeps {current} until it is restarted, and its terminals close when it stops. Restart it once its agents are done: {restart}."
            );
        }
        None => println!(
            "If pitwall-runner is running, it keeps {current} until it is restarted, and its terminals close when it stops. Restart it once its agents are done: {restart}."
        ),
    }
    ExitCode::SUCCESS
}

fn run(args: RunArgs) -> ExitCode {
    // What an update on Windows left: the old exe, free to go now (T-191).
    if let Ok(exe) = std::env::current_exe() {
        update::tidy(&exe);
    }
    let config_path = args.config.clone().or_else(config::default_path);
    let file_token = config_path.as_deref().and_then(|path| config::read_file(path).ok().flatten()).and_then(|file| file.token);
    let settings = read_config(args.config).and_then(|file| {
        let given = Given { server: args.server, token: args.token, host: args.host, shell: args.shell };
        config::resolve(given, |name| std::env::var(name).ok(), file)
    });
    let settings = match settings {
        Ok(settings) => settings,
        Err(err) => {
            eprintln!("pitwall-runner: {err}");
            return ExitCode::FAILURE;
        }
    };
    if settings.server.plain_and_remote() {
        log(&format!("warning: {} is plain http; your token crosses the network unencrypted. Use https.", settings.server));
    }
    let lookup = Lookup::from_env();
    let agents = lookup.agents();
    log(&format!(
        "{} {}: {} as «{}»; agents here: {}",
        env!("CARGO_PKG_NAME"),
        env!("CARGO_PKG_VERSION"),
        settings.server,
        settings.host,
        if agents.is_empty() { "none (only Shell)".to_string() } else { agents.join(", ") }
    ));
    let local = Local {
        lookup,
        shell: settings.shell.clone(),
        home: config::home(),
        env_remove: config::inherited_noise(),
    };

    let runtime = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(err) => {
            eprintln!("pitwall-runner: cannot start: {err}");
            return ExitCode::FAILURE;
        }
    };
    runtime.block_on(async {
        tokio::select! {
            reason = link::run_with(settings, local, Timing::default(), Some(new_tokens(config_path, file_token))) => {
                log(&format!("{reason}; stopping"));
                ExitCode::FAILURE
            }
            _ = tokio::signal::ctrl_c() => {
                log("stopping; the terminals on this computer end");
                ExitCode::SUCCESS
            }
        }
    })
}
