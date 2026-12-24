use crate::scenario_http::HttpResponse;
use crate::scenario_http::ScenarioServer;
use crate::tui_process::Fixture;
use crate::tui_process::LARGE_SIZE;
use crate::tui_process::TuiProcess;
use ash_app_server_protocol::protocol::session::SessionThreadReadParams;
use ash_protocol::SessionExecutionTarget;
use std::fs;
use std::process::Command;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn actual_tui_rewinds_files_after_cli_exports_turn_changes() {
    let fixture = Fixture::new();
    let workspace = fixture.workspace();
    let path = "checkpoint.txt";
    fs::write(workspace.join(path), "baseline\n").unwrap();
    for args in [
        &["init", "-b", "main"][..],
        &["add", "--", path],
        &[
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "commit",
            "-m",
            "Baseline",
        ],
    ] {
        let output = Command::new("git")
            .args(args)
            .current_dir(workspace)
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
    }

    let server = ScenarioServer::start([
        HttpResponse::tool_call(
            "read-checkpoint",
            "read_file",
            serde_json::json!({"path":path,"offset":null,"limit":null}),
        ),
        HttpResponse::tool_call(
            "write-checkpoint",
            "write_file",
            serde_json::json!({"path":path,"content":"agent change\n"}),
        ),
        HttpResponse::streaming(["Fixture edit completed."], None),
    ]);
    fixture.write_config(&server.base_url());
    let export = workspace.parent().unwrap().join("changes.json");
    let output = fixture
        .cli_command()
        .args([
            "exec",
            "--dangerously-bypass-permissions",
            "--changes-output",
        ])
        .arg(&export)
        .arg("Update checkpoint file")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let changes: serde_json::Value = serde_json::from_slice(&fs::read(export).unwrap()).unwrap();
    assert_eq!(changes["formatVersion"], 1);
    assert_eq!(
        changes["changeSets"][0]["summary"]["turnId"],
        changes["turnId"]
    );
    let file = &changes["changeSets"][0]["files"][0];
    assert_eq!(file["file"]["path"], path, "{changes}");
    assert_eq!(file["content"]["before"], "baseline\n");
    assert_eq!(file["content"]["after"], "agent change\n");

    let session_id = changes["sessionId"].as_str().unwrap();
    let thread_id = changes["threadId"].as_str().unwrap();
    let mut process = TuiProcess::start(&fixture, &["resume", session_id, thread_id], LARGE_SIZE);
    process.wait_for_stable_screen("Fixture edit completed.");
    process.submit("/diff");
    process.wait_for_stable_screen("Diff");
    process.wait_for_stable_screen("Modified · +1 −1");
    let sidebar = process.screen();
    assert!(sidebar.contains("Fixture edit completed."), "{sidebar}");
    let file_row = sidebar
        .lines()
        .find(|line| line.contains("Modified · +1 −1"))
        .unwrap();
    let (before_path, _) = file_row.rsplit_once("checkpoint.txt").unwrap();
    assert!(before_path.chars().count() >= 50, "{file_row}");
    process.enter();
    process.wait_for_stable_screen("+ agent change");
    assert!(process.screen().contains("- baseline"));
    process.escape();
    process.wait_for_stable_screen("Modified · +1 −1");
    process.escape();
    process.submit("/rewind");
    process.wait_for_stable_screen("/ to search");
    process.type_text("/Before user");
    process.wait_for_stable_screen("Enter/Esc/Ctrl+C to return");
    process.enter();
    process.wait_for_stable_screen("> Before user: Update checkpoint file");
    process.enter();
    process.wait_for_stable_screen("Restored Before: user: Update checkpoint file");

    let reopened = fixture.sessions().await;
    let restored = reopened
        .iter()
        .flat_map(|session| session.threads.iter().map(move |thread| (session, thread)))
        .find(|(_, thread)| thread.thread_id.as_str() != thread_id)
        .unwrap();
    let inspector = fixture.connect().await;
    let restored = inspector
        .client()
        .read_session_thread(SessionThreadReadParams {
            session_id: restored.0.session_id.clone(),
            thread_id: restored.1.thread_id.clone(),
            history: None,
        })
        .await
        .unwrap();
    let Some(SessionExecutionTarget::Local { root }) = restored.directory else {
        panic!(
            "Rewind did not restore a local directory: {:?}",
            restored.directory
        );
    };
    assert_eq!(
        fs::read_to_string(std::path::Path::new(&root).join(path)).unwrap(),
        "baseline\n"
    );
    inspector.shutdown().await.unwrap();
    process.quit();
    assert_eq!(
        server.request_count(),
        3,
        "Reopening and rewinding use saved checkpoints"
    );
}

#[test]
fn actual_tui_searches_the_session_directory_after_cd() {
    let fixture = Fixture::new();
    let original = fixture.workspace();
    let next = original.parent().unwrap().join("next-workspace");
    fs::create_dir(&next).unwrap();
    fs::write(original.join("cwd-marker-before.txt"), "before").unwrap();
    fs::write(next.join("cwd-marker-after.txt"), "after").unwrap();
    let server = ScenarioServer::start([HttpResponse::streaming(["Ready for cd."], None)]);
    fixture.write_config(&server.base_url());

    let mut process = TuiProcess::start(&fixture, &[], LARGE_SIZE);
    process.wait_for_stable_screen("Ash Code v");
    process.submit("Start a session");
    process.wait_for_stable_screen("Ready for cd.");
    process.submit("/cd ../next-workspace");
    process.wait_for_stable_screen("Moved session to");
    process.type_text("@cwd-marker");
    process.wait_for_stable_screen("cwd-marker-after.txt");
    assert!(!process.screen().contains("cwd-marker-before.txt"));
    process.escape();
    process.quit();
}

#[test]
fn actual_tui_displays_git_branch_and_changes() {
    let fixture = Fixture::new();
    let initialized = Command::new("git")
        .args(["init", "--quiet", "--initial-branch=main"])
        .current_dir(fixture.workspace())
        .status()
        .unwrap();
    assert!(initialized.success());
    fs::write(fixture.workspace().join("changed.txt"), "uncommitted\n").unwrap();
    let server = ScenarioServer::start([]);
    fixture.write_config(&server.base_url());

    let mut process = TuiProcess::start(&fixture, &[], LARGE_SIZE);
    process.wait_for_stable_screen("1 change");
    process.wait_for_stable_screen("⏸ Manual");
    let screen = process.screen();
    let mut rows = screen.lines();
    assert!(!rows.next().unwrap().contains("main"), "{screen}");
    let statusline = rows.find(|row| row.contains("1 change")).unwrap();
    assert!(statusline.contains("main"), "{statusline}");
    assert!(statusline.contains("[Dashboard]"), "{statusline}");
    process.wait_for_screen_to_omit("Type a task to begin, or use Tab to choose an action.");
    process.assert_snapshot("real/08-git/00-branch-and-change");
    process.quit();
}
