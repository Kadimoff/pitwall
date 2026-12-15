//! Lists a task folder the way `list_tasks` will, and checks that every task
//! reads back byte for byte. Read-only.
//!
//!     cargo run -p pitwall-core --example list -- obsidian/Tapşırıqlar

use std::process::ExitCode;

fn main() -> ExitCode {
    let Some(dir) = std::env::args_os().nth(1) else {
        eprintln!("usage: list <task folder>");
        return ExitCode::from(2);
    };
    let vault = match pitwall_core::Vault::open(dir) {
        Ok(vault) => vault,
        Err(err) => {
            eprintln!("{err}");
            return ExitCode::FAILURE;
        }
    };

    let listing = vault.list();
    let mut ok = listing.problems.is_empty();
    for meta in &listing.tasks {
        println!("{}", meta.line());
    }
    for problem in &listing.problems {
        eprintln!("problem: {problem}");
    }

    for meta in &listing.tasks {
        let path = vault.dir().join(format!("{}.md", meta.id));
        let on_disk = std::fs::read_to_string(&path).unwrap_or_default();
        match vault.get(&meta.id) {
            Ok(task) if task.text() == on_disk => {}
            Ok(_) => {
                eprintln!("{}: does not read back byte for byte", meta.id);
                ok = false;
            }
            Err(err) => {
                eprintln!("{}: {err}", meta.id);
                ok = false;
            }
        }
    }
    println!(
        "{} tasks, {} problems, round-trip {}",
        listing.tasks.len(),
        listing.problems.len(),
        if ok { "ok" } else { "FAILED" }
    );
    if ok { ExitCode::SUCCESS } else { ExitCode::FAILURE }
}
