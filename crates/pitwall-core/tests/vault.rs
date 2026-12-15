//! Every transition and every rule from `obsidian/Proses/Tapşırıq formatı.md`,
//! run against a temporary task folder.

use std::fs;
use std::sync::Arc;

use pitwall_core::{Actor, CONTEXT_LIMIT, Error, NewTask, Role, Status, Vault, Verdict};
use tempfile::TempDir;

const TODAY: &str = "2026-12-14";

fn vault() -> (TempDir, Vault) {
    let dir = tempfile::tempdir().unwrap();
    let vault = Vault::open(dir.path()).unwrap().with_clock(|| TODAY.into());
    (dir, vault)
}

fn claude() -> Actor {
    Actor::agent("claude", [Role::Planner, Role::Reviewer, Role::Backend])
}
fn agy() -> Actor {
    Actor::agent("agy", [Role::Frontend])
}
fn codex() -> Actor {
    Actor::agent("codex", [Role::Backend])
}
fn reviewer() -> Actor {
    Actor::agent("rev", [Role::Reviewer])
}

fn new_task(title: &str, role: Role, owner: Option<&str>, files: &[&str]) -> NewTask {
    NewTask {
        title: title.into(),
        role,
        owner: owner.map(String::from),
        files: files.iter().map(|f| f.to_string()).collect(),
        depends_on: vec![],
        phase: Some(1),
        task: "Do it.".into(),
        criteria: vec!["works".into(), "builds".into()],
        context: "See plan.".into(),
        workspace: None,
    }
}

fn create(vault: &Vault, task: NewTask) -> String {
    vault.create(&claude(), task).unwrap().meta.id
}

/// Takes a task from `todo` to `done`.
fn complete(vault: &Vault, id: &str, worker: &Actor) {
    vault.claim(worker, id).unwrap();
    vault.finish(worker, id, "Done.", &[]).unwrap();
    vault.review(&Actor::Human, id, Verdict::Approve { note: None }).unwrap();
}

fn lines(lines: &[&str]) -> String {
    lines.iter().map(|l| format!("{l}\n")).collect()
}

// --- create ---

#[test]
fn create_writes_the_template_with_the_next_id() {
    let (_dir, vault) = vault();
    let first = vault
        .create(&claude(), new_task("Terminal node", Role::Frontend, Some("agy"), &["web/**"]))
        .unwrap();
    let second = create(&vault, new_task("Core", Role::Backend, None, &["crates/pitwall-core/**"]));
    assert_eq!((first.meta.id.as_str(), second.as_str()), ("T-001", "T-002"));

    let expected = lines(&[
        "---",
        "id: T-001",
        "title: Terminal node",
        "status: todo",
        "role: frontend",
        "owner: agy",
        "claimed_by: ",
        "files: [\"web/**\"]",
        "depends_on: []",
        "phase: 1",
        "created: 2026-12-14",
        "updated: 2026-12-14",
        "tags: [tapşırıq]",
        "---",
        "## Tapşırıq",
        "Do it.",
        "",
        "## Meyar",
        "- [ ] works",
        "- [ ] builds",
        "",
        "## Kontekst",
        "See plan.",
        "",
        "## Nəticə",
        "",
        "",
        "## Review",
        "",
    ]);
    assert_eq!(first.text(), expected);
    assert_eq!(fs::read_to_string(vault.dir().join("T-001.md")).unwrap(), expected);
    assert_eq!(first.meta.status, Status::Todo);
    assert_eq!(first.meta.owner.as_deref(), Some("agy"));
    assert_eq!(first.meta.claimed_by, None);
}

#[test]
fn create_continues_after_the_highest_id() {
    let (_dir, vault) = vault();
    create(&vault, new_task("One", Role::Backend, None, &["a"]));
    fs::rename(vault.dir().join("T-001.md"), vault.dir().join("T-007.md")).unwrap();
    let text = fs::read_to_string(vault.dir().join("T-007.md")).unwrap();
    fs::write(vault.dir().join("T-007.md"), text.replace("id: T-001", "id: T-007")).unwrap();
    assert_eq!(create(&vault, new_task("Next", Role::Backend, None, &["b"])), "T-008");
}

#[test]
fn only_planners_and_people_create() {
    let (_dir, vault) = vault();
    let task = new_task("X", Role::Backend, None, &["a"]);
    assert!(matches!(vault.create(&agy(), task.clone()), Err(Error::Forbidden(_))));
    assert!(vault.create(&Actor::Human, task).is_ok());
}

#[test]
fn create_checks_its_input() {
    let (_dir, vault) = vault();
    let base = || new_task("X", Role::Backend, None, &["a"]);
    let refused = |task: NewTask| vault.create(&claude(), task).unwrap_err();

    // The limit counts characters, not bytes: «ə» is two bytes.
    let mut at_limit = base();
    at_limit.context = "ə".repeat(CONTEXT_LIMIT);
    assert!(vault.create(&claude(), at_limit).is_ok());
    let mut too_long = base();
    too_long.context = "ə".repeat(CONTEXT_LIMIT + 1);
    assert!(matches!(refused(too_long), Error::ContextTooLong { len: 3001, max: 3000 }));

    let cases: Vec<(&str, NewTask)> = vec![
        ("parent dir", NewTask { files: vec!["../x".into()], ..base() }),
        ("absolute", NewTask { files: vec!["/etc/passwd".into()], ..base() }),
        ("unknown dep", NewTask { depends_on: vec!["T-999".into()], ..base() }),
        ("bad dep id", NewTask { depends_on: vec!["../T-1".into()], ..base() }),
        ("no criteria", NewTask { criteria: vec![], ..base() }),
        ("bad owner", NewTask { owner: Some("Agy".into()), ..base() }),
        ("two-line title", NewTask { title: "a\nb".into(), ..base() }),
        ("empty task", NewTask { task: " ".into(), ..base() }),
        ("bad workspace", NewTask { workspace: Some("a b".into()), ..base() }),
    ];
    for (case, task) in cases {
        assert!(matches!(refused(task), Error::InvalidInput(_)), "{case}");
    }
}

#[test]
fn titles_that_need_quotes_round_trip() {
    let (_dir, vault) = vault();
    let id = create(&vault, new_task("pitwall-core: \"model\" #1", Role::Backend, None, &["a"]));
    assert_eq!(vault.get(&id).unwrap().meta.title, "pitwall-core: \"model\" #1");
}

// --- claim ---

#[test]
fn claim_by_the_owner_or_by_role() {
    let (_dir, vault) = vault();
    let owned = create(&vault, new_task("Owned", Role::Frontend, Some("agy"), &["web/**"]));
    let open = create(&vault, new_task("Open", Role::Backend, None, &["crates/**"]));

    assert!(matches!(vault.claim(&codex(), &owned), Err(Error::Forbidden(_))));
    let claimed = vault.claim(&agy(), &owned).unwrap();
    assert_eq!(claimed.meta.status, Status::InProgress);
    assert_eq!(claimed.meta.claimed_by.as_deref(), Some("agy"));

    assert!(matches!(vault.claim(&agy(), &open), Err(Error::Forbidden(_))));
    assert_eq!(vault.claim(&codex(), &open).unwrap().meta.claimed_by.as_deref(), Some("codex"));
}

#[test]
fn people_do_not_claim() {
    let (_dir, vault) = vault();
    let id = create(&vault, new_task("X", Role::Backend, None, &["a"]));
    assert!(matches!(vault.claim(&Actor::Human, &id), Err(Error::Forbidden(_))));
}

#[test]
fn claim_needs_todo() {
    let (_dir, vault) = vault();
    let id = create(&vault, new_task("X", Role::Backend, None, &["a"]));
    vault.claim(&codex(), &id).unwrap();
    let err = vault.claim(&codex(), &id).unwrap_err();
    assert!(matches!(err, Error::WrongStatus { status: Status::InProgress, action: "claim", .. }));
}

#[test]
fn claim_waits_for_dependencies() {
    let (_dir, vault) = vault();
    let first = create(&vault, new_task("First", Role::Backend, None, &["a"]));
    let second = create(
        &vault,
        NewTask {
            depends_on: vec![first.clone()],
            ..new_task("Second", Role::Backend, None, &["b"])
        },
    );
    match vault.claim(&codex(), &second) {
        Err(Error::Blocked { pending, .. }) => assert_eq!(pending, std::slice::from_ref(&first)),
        other => panic!("expected Blocked, got {other:?}"),
    }
    complete(&vault, &first, &codex());
    assert!(vault.claim(&codex(), &second).is_ok());
}

#[test]
fn claim_refuses_files_another_task_is_working_on() {
    let (_dir, vault) = vault();
    let web = create(&vault, new_task("Web", Role::Frontend, Some("agy"), &["web/**"]));
    let web_src = create(&vault, new_task("Web src", Role::Frontend, None, &["web/src/**"]));
    let crates = create(&vault, new_task("Crates", Role::Backend, None, &["crates/**"]));
    vault.claim(&agy(), &web).unwrap();

    let other_frontend = Actor::agent("gemini", [Role::Frontend]);
    match vault.claim(&other_frontend, &web_src) {
        Err(Error::FilesConflict { other, .. }) => assert_eq!(other, web),
        other => panic!("expected FilesConflict, got {other:?}"),
    }
    assert!(vault.claim(&codex(), &crates).is_ok(), "disjoint files are fine");

    // Once the first task leaves in_progress, the files are free again.
    vault.finish(&agy(), &web, "Done.", &[]).unwrap();
    assert!(vault.claim(&other_frontend, &web_src).is_ok());
}

// --- finish ---

#[test]
fn finish_writes_the_result_and_asks_for_review() {
    let (_dir, vault) = vault();
    let id = create(&vault, new_task("X", Role::Backend, None, &["a"]));
    vault.claim(&codex(), &id).unwrap();
    let task = vault.finish(&codex(), &id, "\nChanged a.\n\nCheck: cargo test\n", &[]).unwrap();
    assert_eq!(task.meta.status, Status::Review);
    assert_eq!(task.section("Nəticə"), Some("Changed a.\n\nCheck: cargo test\n\n"));
    assert!(task.text().contains("## Nəticə\nChanged a.\n\nCheck: cargo test\n\n## Review\n"));
}

#[test]
fn finish_ticks_the_criteria_met() {
    let (_dir, vault) = vault();
    let id = create(&vault, new_task("X", Role::Backend, None, &["a"]));
    vault.claim(&codex(), &id).unwrap();
    let before = fs::read_to_string(vault.dir().join(format!("{id}.md"))).unwrap();

    // A number with no item: nothing is written, the task stays in progress.
    let err = vault.finish(&codex(), &id, "Done.", &[1, 3]).unwrap_err();
    assert_eq!(err.to_string(), "invalid input: «Meyar» has 2 items; there is no item 3");
    assert_eq!(fs::read_to_string(vault.dir().join(format!("{id}.md"))).unwrap(), before);

    let task = vault.finish(&codex(), &id, "Done.", &[2]).unwrap();
    assert_eq!(task.meta.status, Status::Review);
    assert_eq!(task.section("Meyar"), Some("- [ ] works\n- [x] builds\n\n"));
    let expected = before
        .replace("status: in_progress\n", "status: review\n")
        .replace("- [ ] builds\n", "- [x] builds\n")
        .replace("## Nəticə\n\n\n", "## Nəticə\nDone.\n\n");
    assert_eq!(task.text(), expected);
}

#[test]
fn finish_rules() {
    let (_dir, vault) = vault();
    let id = create(&vault, new_task("X", Role::Backend, None, &["a"]));
    let err = vault.finish(&codex(), &id, "Done.", &[]).unwrap_err();
    assert!(matches!(err, Error::WrongStatus { action: "finish", .. }));

    vault.claim(&codex(), &id).unwrap();
    let other = Actor::agent("claude", [Role::Backend]);
    assert!(matches!(vault.finish(&other, &id, "Done.", &[]), Err(Error::Forbidden(_))));
    assert!(matches!(vault.finish(&Actor::Human, &id, "Done.", &[]), Err(Error::Forbidden(_))));
    assert!(matches!(vault.finish(&codex(), &id, "  \n ", &[]), Err(Error::InvalidInput(_))));
}

// --- review ---

#[test]
fn approve_marks_done_and_records_who() {
    let (_dir, vault) = vault();
    let a = create(&vault, new_task("A", Role::Backend, None, &["a"]));
    let b = create(&vault, new_task("B", Role::Backend, None, &["b"]));
    for id in [&a, &b] {
        vault.claim(&codex(), id).unwrap();
        vault.finish(&codex(), id, "Done.", &[]).unwrap();
    }

    let by_agent = vault.review(&reviewer(), &a, Verdict::Approve { note: None }).unwrap();
    assert_eq!(by_agent.meta.status, Status::Done);
    assert_eq!(by_agent.meta.claimed_by.as_deref(), Some("codex"), "kept for history");
    assert_eq!(by_agent.section("Review"), Some("- 2026-12-14 · rev: qəbul edildi\n"));

    let note = Some("looks\ngood".into());
    let by_person = vault.review(&Actor::Human, &b, Verdict::Approve { note }).unwrap();
    assert_eq!(by_person.section("Review"), Some("- 2026-12-14 · insan: qəbul edildi — looks good\n"));
}

#[test]
fn review_rules() {
    let (_dir, vault) = vault();
    let id = create(&vault, new_task("X", Role::Backend, None, &["a"]));
    let approve = || Verdict::Approve { note: None };
    assert!(matches!(vault.review(&reviewer(), &id, approve()), Err(Error::WrongStatus { .. })));

    vault.claim(&claude(), &id).unwrap();
    vault.finish(&claude(), &id, "Done.", &[]).unwrap();
    // claude is a reviewer, but did this work.
    assert!(matches!(vault.review(&claude(), &id, approve()), Err(Error::Forbidden(_))));
    // codex did not do the work, but is no reviewer.
    assert!(matches!(vault.review(&codex(), &id, approve()), Err(Error::Forbidden(_))));
    assert!(vault.review(&reviewer(), &id, approve()).is_ok());
}

#[test]
fn reject_sends_the_task_back_with_a_reason() {
    let (_dir, vault) = vault();
    let id = create(&vault, new_task("X", Role::Frontend, Some("agy"), &["web/**"]));
    vault.claim(&agy(), &id).unwrap();
    vault.finish(&agy(), &id, "Done.", &[]).unwrap();

    let empty = Verdict::Reject { reason: " ".into() };
    assert!(matches!(vault.review(&reviewer(), &id, empty), Err(Error::InvalidInput(_))));

    let reason = Verdict::Reject { reason: "no tests".into() };
    let task = vault.review(&reviewer(), &id, reason).unwrap();
    assert_eq!(task.meta.status, Status::Todo);
    assert_eq!(task.meta.claimed_by, None);
    assert_eq!(task.meta.owner.as_deref(), Some("agy"), "owner stays");
    assert_eq!(task.section("Review"), Some("- 2026-12-14 · rev: rədd edildi — no tests\n"));
    assert!(task.text().contains("claimed_by: \n"));

    vault.claim(&agy(), &id).unwrap();
    vault.finish(&agy(), &id, "Done, with tests.", &[]).unwrap();
    let task = vault.review(&reviewer(), &id, Verdict::Approve { note: None }).unwrap();
    assert_eq!(
        task.section("Review"),
        Some("- 2026-12-14 · rev: rədd edildi — no tests\n- 2026-12-14 · rev: qəbul edildi\n")
    );
}

// --- release ---

#[test]
fn people_can_take_back_a_stuck_task() {
    let (_dir, vault) = vault();
    let id = create(&vault, new_task("X", Role::Backend, None, &["a"]));
    let err = vault.release(&Actor::Human, &id, None).unwrap_err();
    assert!(matches!(err, Error::WrongStatus { action: "release", .. }));

    vault.claim(&codex(), &id).unwrap();
    assert!(matches!(vault.release(&codex(), &id, None), Err(Error::Forbidden(_))));
    let task = vault.release(&Actor::Human, &id, Some("stuck")).unwrap();
    assert_eq!(task.meta.status, Status::Todo);
    assert_eq!(task.meta.claimed_by, None);
    assert_eq!(task.section("Review"), Some("- 2026-12-14 · insan: geri qaytarıldı — stuck\n"));
}

// --- the store ---

#[test]
fn updated_follows_the_clock() {
    let (dir, vault) = vault();
    let id = create(&vault, new_task("X", Role::Backend, None, &["a"]));
    let tomorrow = Vault::open(dir.path()).unwrap().with_clock(|| "2026-12-15".into());
    let task = tomorrow.claim(&codex(), &id).unwrap();
    assert_eq!((task.meta.created.as_str(), task.meta.updated.as_str()), (TODAY, "2026-12-15"));
}

#[test]
fn list_gives_one_line_per_task_and_reports_broken_files() {
    let (_dir, vault) = vault();
    create(&vault, new_task("Terminal node", Role::Frontend, Some("agy"), &["web/**"]));
    let id = create(&vault, new_task("Core", Role::Backend, None, &["crates/**"]));
    vault.claim(&codex(), &id).unwrap();
    fs::write(vault.dir().join("T-003.md"), "no frontmatter\n").unwrap();
    fs::write(vault.dir().join("T-004.md"), lines(&["---", "id: T-004", "status: maybe", "---"])).unwrap();
    fs::write(vault.dir().join("notes.md"), "not a task\n").unwrap();

    let listing = vault.list();
    let summary: Vec<String> = listing.tasks.iter().map(|t| t.line()).collect();
    assert_eq!(
        summary,
        [
            "T-001 todo frontend agy — Terminal node",
            "T-002 in_progress backend codex — Core",
        ]
    );
    assert_eq!(listing.problems.len(), 2, "{:?}", listing.problems);
    assert!(listing.problems.iter().all(|p| matches!(p, Error::Invalid { .. })));
}

#[test]
fn transitions_change_only_their_lines() {
    let (_dir, vault) = vault();
    let original = lines(&[
        "---",
        "id: T-001",
        "title: Hand written",
        "# a comment Obsidian keeps",
        "status: todo",
        "role: backend",
        "owner: ",
        "claimed_by: ",
        "priority: high",
        "files:",
        "- crates/**",
        "depends_on: []",
        "phase: ",
        "created: 2026-12-01",
        "updated: 2026-12-01",
        "tags: [tapşırıq, extra]",
        "---",
        "## Tapşırıq",
        "Keep **everything**.",
        "",
        "## Meyar",
        "- [x] already done",
        "",
        "## Qeyd",
        "A section the format does not know.",
        "",
        "## Kontekst",
        "```sh",
        "## not a heading",
        "```",
        "",
        "## Nəticə",
        "",
        "",
        "## Review",
        "",
    ]);
    fs::write(vault.dir().join("T-001.md"), &original).unwrap();

    let task = vault.claim(&codex(), "T-001").unwrap();
    let expected = original
        .replace("status: todo\n", "status: in_progress\n")
        .replace("claimed_by: \n", "claimed_by: codex\n")
        .replace("updated: 2026-12-01\n", "updated: 2026-12-14\n");
    assert_eq!(task.text(), expected);
    assert_eq!(fs::read_to_string(vault.dir().join("T-001.md")).unwrap(), expected);
    assert_eq!(task.meta.files, ["crates/**"]);
}

#[test]
fn writes_leave_no_temporary_files() {
    let (_dir, vault) = vault();
    let id = create(&vault, new_task("X", Role::Backend, None, &["a"]));
    complete(&vault, &id, &codex());
    let names: Vec<String> = fs::read_dir(vault.dir())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, ["T-001.md"]);
}

#[test]
fn parallel_claims_have_one_winner() {
    let (_dir, vault) = vault();
    let id = create(&vault, new_task("Contested", Role::Backend, None, &["a"]));
    let vault = Arc::new(vault);
    let handles: Vec<_> = (0..8)
        .map(|n| {
            let (vault, id) = (Arc::clone(&vault), id.clone());
            std::thread::spawn(move || vault.claim(&Actor::agent(format!("agent{n}"), [Role::Backend]), &id))
        })
        .collect();
    let results: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    let winners = results.iter().filter(|r| r.is_ok()).count();
    assert_eq!(winners, 1, "{results:?}");
    assert!(
        results
            .iter()
            .filter_map(|r| r.as_ref().err())
            .all(|e| matches!(e, Error::WrongStatus { .. }))
    );
}

#[test]
fn ids_cannot_leave_the_folder() {
    let (_dir, vault) = vault();
    assert!(matches!(vault.get("../../etc/passwd"), Err(Error::InvalidInput(_))));
    assert!(matches!(vault.get("T-1/../../x"), Err(Error::InvalidInput(_))));
    assert!(matches!(vault.get("T-404"), Err(Error::NotFound(_))));
}

#[test]
fn errors_read_well() {
    let (_dir, vault) = vault();
    let first = create(&vault, new_task("First", Role::Backend, None, &["web/**"]));
    let second = create(
        &vault,
        NewTask {
            depends_on: vec![first.clone()],
            ..new_task("Second", Role::Backend, None, &["web/src/**"])
        },
    );
    let blocked = vault.claim(&codex(), &second).unwrap_err().to_string();
    assert_eq!(blocked, "T-002 waits on tasks that are not done: T-001");

    vault.claim(&codex(), &first).unwrap();
    let wrong = vault.claim(&codex(), &first).unwrap_err().to_string();
    assert_eq!(wrong, "T-001 is in_progress; claim needs todo");
}

// --- journal ---

/// A vault whose journal folder is `<tmp>/Jurnal`, with a clock the test moves.
fn journaled() -> (TempDir, Vault, Arc<std::sync::Mutex<String>>) {
    let dir = tempfile::tempdir().unwrap();
    let tasks = dir.path().join("Tapşırıqlar");
    let journal = dir.path().join("Jurnal");
    fs::create_dir(&tasks).unwrap();
    fs::create_dir(&journal).unwrap();
    let now = Arc::new(std::sync::Mutex::new("2026-12-15 09:05".to_string()));
    let clock = Arc::clone(&now);
    let vault = Vault::open(tasks)
        .unwrap()
        .with_time(move || clock.lock().unwrap().clone())
        .with_journal(journal);
    (dir, vault, now)
}

fn day(dir: &TempDir, date: &str) -> String {
    fs::read_to_string(dir.path().join("Jurnal").join(format!("{date}.md"))).unwrap()
}

#[test]
fn journal_notes_every_transition() {
    let (dir, vault, now) = journaled();
    let id = create(&vault, new_task("Core  model", Role::Backend, None, &["a"]));
    vault.claim(&codex(), &id).unwrap();
    vault.finish(&codex(), &id, "Done.", &[]).unwrap();
    *now.lock().unwrap() = "2026-12-15 09:40".into();
    let reason = "no tests".to_string();
    vault.review(&reviewer(), &id, Verdict::Reject { reason }).unwrap();
    vault.claim(&codex(), &id).unwrap();
    vault.release(&Actor::Human, &id, Some("stuck")).unwrap();

    assert_eq!(
        day(&dir, "2026-12-15"),
        lines(&[
            "---",
            "tags: [jurnal]",
            "---",
            "# 2026-12-15",
            "",
            "## Agent qeydləri",
            "- 09:05 · claude · T-001 → todo — Core model",
            "- 09:05 · codex · T-001 → in_progress — Core model",
            "- 09:05 · codex · T-001 → review — Core model",
            "- 09:40 · rev · T-001 → todo — Core model",
            "- 09:40 · codex · T-001 → in_progress — Core model",
            "- 09:40 · insan · T-001 → todo — Core model",
        ])
    );

    // A new day starts a new file; the task's `updated` follows the same clock.
    *now.lock().unwrap() = "2026-12-16 00:01".into();
    let task = vault.claim(&codex(), &id).unwrap();
    assert!(task.text().contains("updated: 2026-12-16\n"));
    vault.finish(&codex(), &id, "Done.", &[]).unwrap();
    vault.review(&Actor::Human, &id, Verdict::Approve { note: None }).unwrap();
    assert!(day(&dir, "2026-12-16").ends_with(&lines(&[
        "## Agent qeydləri",
        "- 00:01 · codex · T-001 → in_progress — Core model",
        "- 00:01 · codex · T-001 → review — Core model",
        "- 00:01 · insan · T-001 → done — Core model",
    ])));
    assert_eq!(day(&dir, "2026-12-15").lines().count(), 12, "yesterday is left alone");
}

#[test]
fn journal_keeps_the_rest_of_the_day_file() {
    let (dir, vault, _now) = journaled();
    let written_by_people = lines(&[
        "---",
        "tags: [jurnal]",
        "---",
        "# 2026-12-15",
        "",
        "## Nə etdik",
        "- [[T-001]] planlandı.\u{20}\u{20}",
        "",
        "## Agent qeydləri",
        "- 08:00 · claude · T-000 → done — earlier",
        "",
        "## Sonra",
        "```",
        "## not a heading",
        "```",
    ]);
    let path = dir.path().join("Jurnal").join("2026-12-15.md");
    fs::write(&path, &written_by_people).unwrap();

    create(&vault, new_task("X", Role::Backend, None, &["a"]));
    let expected = written_by_people.replace(
        "- 08:00 · claude · T-000 → done — earlier\n",
        "- 08:00 · claude · T-000 → done — earlier\n- 09:05 · claude · T-001 → todo — X\n",
    );
    assert_eq!(day(&dir, "2026-12-15"), expected);

    // A day file without the section gets it at the end.
    fs::write(&path, "---\ntags: [jurnal]\n---\n# 2026-12-15\n\n## Nə etdik\n- a\n").unwrap();
    create(&vault, new_task("Y", Role::Backend, None, &["b"]));
    assert_eq!(
        day(&dir, "2026-12-15"),
        "---\ntags: [jurnal]\n---\n# 2026-12-15\n\n## Nə etdik\n- a\n\n## Agent qeydləri\n- 09:05 · claude · T-002 → todo — Y\n"
    );
    let names: Vec<_> = fs::read_dir(dir.path().join("Jurnal")).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(names, ["2026-12-15.md"], "no temporary files are left");
}

#[test]
fn a_journal_that_cannot_be_written_does_not_undo_the_transition() {
    let (dir, vault, _now) = journaled();
    let journal = dir.path().join("Jurnal");

    // A day file that is not a note: left as it is, the task still moves.
    fs::write(journal.join("2026-12-15.md"), "no frontmatter\n").unwrap();
    let id = create(&vault, new_task("X", Role::Backend, None, &["a"]));
    assert_eq!(day(&dir, "2026-12-15"), "no frontmatter\n");

    // The journal folder is gone.
    fs::remove_dir_all(&journal).unwrap();
    let task = vault.claim(&codex(), &id).unwrap();
    assert_eq!(task.meta.status, Status::InProgress);
    assert_eq!(vault.get(&id).unwrap().meta.status, Status::InProgress);
    assert!(!journal.exists());
}

#[test]
fn concurrent_transitions_lose_no_journal_lines() {
    let (dir, vault, _now) = journaled();
    let vault = Arc::new(vault);
    let threads: Vec<_> = (0..8)
        .map(|n| {
            let vault = Arc::clone(&vault);
            std::thread::spawn(move || {
                let file = format!("f{n}");
                let id = create(&vault, new_task(&format!("Task {n}"), Role::Backend, None, &[file.as_str()]));
                vault.claim(&codex(), &id).unwrap();
            })
        })
        .collect();
    for thread in threads {
        thread.join().unwrap();
    }
    let text = day(&dir, "2026-12-15");
    assert_eq!(text.matches(" → todo — ").count(), 8);
    assert_eq!(text.matches(" → in_progress — ").count(), 8);
}

#[test]
fn no_journal_unless_asked() {
    let (dir, vault) = vault();
    let id = create(&vault, new_task("X", Role::Backend, None, &["a"]));
    vault.claim(&codex(), &id).unwrap();
    assert!(vault.journal().is_none());
    let names: Vec<_> = fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(names, ["T-001.md"]);
}

#[test]
fn a_task_keeps_its_workspace() {
    let (_dir, vault) = vault();
    let id = create(&vault, NewTask { workspace: Some("ws-2".into()), ..new_task("Scoped", Role::Frontend, None, &["web/a/**"]) });
    let task = vault.get(&id).unwrap();
    assert_eq!(task.meta.workspace.as_deref(), Some("ws-2"));
    assert!(task.text().contains("\nworkspace: ws-2\n"), "{}", task.text());
    let plain = create(&vault, new_task("Anywhere", Role::Frontend, None, &["web/b/**"]));
    assert_eq!(vault.get(&plain).unwrap().meta.workspace, None);
    assert!(!vault.get(&plain).unwrap().text().contains("workspace:"));
}
