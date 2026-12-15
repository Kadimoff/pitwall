//! `orch`, Pitwall's old name (D-012): the same commands, so agent configs
//! written by `orch connect` and scripts that call `orch` keep working.

fn main() -> std::process::ExitCode {
    pitwall_cli::run(true)
}
