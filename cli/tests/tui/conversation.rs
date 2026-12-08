use crate::scenario_http::Gate;
use crate::scenario_http::HttpResponse;
use crate::scenario_http::ScenarioServer;
use crate::tui_process::Fixture;
use crate::tui_process::LARGE_SIZE;
use crate::tui_process::TuiProcess;
use ash_app_server_protocol::protocol::session::SessionThreadReadParams;
use ash_protocol::SessionExecutionTarget;
use ash_protocol::TaskExecution;
use ash_protocol::TurnKind;
use ash_protocol::TurnStatus;
use std::fs;
use std::process::Command;
use std::time::Duration;
use std::time::Instant;

#[test]
fn actual_tui_rewinds_files_after_cli_exports_turn_changes() {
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

    let reopened = fixture.sessions();
    let restored = reopened
        .iter()
        .flat_map(|session| session.threads.iter().map(move |thread| (session, thread)))
        .find(|(_, thread)| thread.thread_id.as_str() != thread_id)
        .unwrap();
    let inspector = fixture.connect();
    let restored = inspector
        .client()
        .read_session_thread(SessionThreadReadParams {
            session_id: restored.0.session_id.clone(),
            thread_id: restored.1.thread_id.clone(),
            history: None,
        })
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
    inspector.shutdown().unwrap();
    process.quit();
    assert_eq!(
        server.request_count(),
        3,
        "Reopening and rewinding use saved checkpoints"
    );
}

#[test]
fn actual_tui_compact_waits_for_the_active_turn_without_sending_the_draft() {
    let fixture = Fixture::new();
    let first_turn = Gate::new();
    let server = ScenarioServer::start([
        HttpResponse::streaming(
            [
                "Initial response is streaming.",
                "Initial response finished.",
            ],
            Some(first_turn.clone()),
        ),
        HttpResponse::streaming(["A synthetic context summary."], None),
    ]);
    fixture.write_config(&server.base_url());
    let mut process = TuiProcess::start(&fixture, &[], LARGE_SIZE);
    process.wait_for_screen("Ash Code v");
    process.submit("Start a synthetic conversation");
    first_turn.wait_until_reached();
    process.wait_for_screen("Initial response is streaming.");

    let compact = "/compact Keep the project paths";
    process.submit(compact);
    process.wait_for_screen("Wait for the active turn to finish before compacting context.");
    assert!(process.screen().contains(compact));
    assert_eq!(server.request_count(), 1);

    let inspector = fixture.connect();
    let mut client = inspector.client();
    let session = client.list_sessions().unwrap().sessions.remove(0);
    let thread_request = || SessionThreadReadParams {
        session_id: session.session_id.clone(),
        thread_id: session.threads[0].thread_id.clone(),
        history: None,
    };
    first_turn.release();
    process.wait_for_stable_screen("Initial response finished.");
    assert_eq!(
        client
            .read_session_thread(thread_request())
            .unwrap()
            .thread
            .turns
            .len(),
        1
    );
    process.enter();

    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let thread = client.read_session_thread(thread_request()).unwrap().thread;
        if let [first, second] = thread.turns.as_slice() {
            assert_eq!(first.status, TurnStatus::Completed);
            assert_eq!(second.kind, TurnKind::ContextCompaction);
            break;
        }
        assert!(Instant::now() < deadline, "expected a compaction turn");
        std::thread::sleep(Duration::from_millis(20));
    }

    inspector.shutdown().unwrap();
    process.quit();
}

#[test]
fn actual_tui_swarm_delegates_and_restores_the_completed_turn() {
    let fixture = Fixture::new();
    let reply = "Swarm combined both findings.";
    let workers = [
        (
            "checklist",
            "Inspect the checklist.",
            "Checklist is complete.",
        ),
        (
            "interface",
            "Inspect the interface.",
            "Interface is consistent.",
        ),
    ];
    // Requests from the coordinator and workers may arrive in any order.
    let server = ScenarioServer::start_routed(6, move |request| {
        if request.contains("# Default task execution") {
            let Some((_, _, finding)) = workers.iter().find(|(_, task, _)| request.contains(*task))
            else {
                return HttpResponse::failure(422, "Unexpected Swarm worker task");
            };
            return HttpResponse::streaming([finding], None);
        }
        let (_, body) = request.split_once("\r\n\r\n").unwrap();
        let body: serde_json::Value = serde_json::from_str(body).unwrap();
        let messages = body["messages"].as_array().unwrap();
        let tool_result = |call_id: &str| {
            messages
                .iter()
                .find(|message| message["tool_call_id"] == call_id)
                .and_then(|message| message["content"].as_str())
        };
        if let Some(content) = tool_result("wait-for-findings") {
            let outcome: serde_json::Value = serde_json::from_str(content).unwrap();
            if outcome["status"] == "satisfied"
                && workers
                    .iter()
                    .all(|(_, _, finding)| content.contains(*finding))
            {
                return HttpResponse::streaming([reply], None);
            }
            return HttpResponse::failure(422, "Swarm wait did not return both findings");
        }
        let mut delegation_ids = Vec::new();
        for (name, task, _) in workers {
            let call_id = format!("spawn-{name}");
            let Some(content) = tool_result(&call_id) else {
                return HttpResponse::tool_call(
                    &call_id,
                    "spawn_agent",
                    serde_json::json!({"task": task, "name": name, "context": {"mode": "fresh"}}),
                );
            };
            let spawned: serde_json::Value = serde_json::from_str(content).unwrap();
            delegation_ids.push(spawned["delegation_id"].as_str().unwrap().to_owned());
        }
        HttpResponse::tool_call(
            "wait-for-findings",
            "wait_agent",
            serde_json::json!({"delegation_ids": delegation_ids, "policy": "all", "timeout_ms": 10000}),
        )
    });
    fixture.write_config(&server.base_url());
    fixture.append_config("\n[tui]\nstatusLine = [\"model\", \"permissions\"]\n");
    let mut process = TuiProcess::start(&fixture, &[], LARGE_SIZE);
    process.wait_for_screen("Ash Code v");
    process.submit("/swarm Coordinate a review of the synthetic checklist.");
    process.wait_for_stable_screen(reply);

    let inspector = fixture.connect();
    let mut client = inspector.client();
    let sessions = client.list_sessions().unwrap().sessions;
    assert_eq!(sessions.len(), 1);
    let session = &sessions[0];
    assert_eq!(session.threads.len(), workers.len() + 1);
    let root = session
        .threads
        .iter()
        .find(|thread| thread.parent_thread_id.is_none())
        .unwrap();
    for thread in &session.threads {
        let mode = if thread.thread_id == root.thread_id {
            TaskExecution::Swarm
        } else {
            assert_eq!(thread.parent_thread_id.as_ref(), Some(&root.thread_id));
            TaskExecution::Agent
        };
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let restored = client
                .read_session_thread(SessionThreadReadParams {
                    session_id: session.session_id.clone(),
                    thread_id: thread.thread_id.clone(),
                    history: None,
                })
                .unwrap();
            let turn = &restored.thread.turns[0];
            assert_eq!(turn.execution_approach(), mode);
            if turn.status == TurnStatus::Completed {
                break;
            }
            assert_ne!(turn.status, TurnStatus::Failed, "{restored:?}");
            assert!(Instant::now() < deadline, "{mode:?} turn did not complete");
            std::thread::yield_now();
        }
    }
    inspector.shutdown().unwrap();
    process.quit();
    let stopped = fixture.stop_daemon().unwrap();
    assert!(stopped.status.success(), "{stopped:?}");

    let bodies = server.request_bodies();
    assert_eq!(bodies.len(), 6);
    assert!(bodies[0].contains("# Task command: /swarm"));

    let mut resumed = TuiProcess::start(
        &fixture,
        &[
            "resume",
            session.session_id.as_str(),
            root.thread_id.as_str(),
        ],
        LARGE_SIZE,
    );
    resumed.wait_for_stable_screen(reply);
    resumed.wait_for_stable_screen("/swarm Coordinate a review of the synthetic checklist.");
    assert_eq!(server.request_count(), 6);
    resumed.quit();
}

#[test]
fn actual_tui_recalls_input_history_after_process_restart() {
    let fixture = Fixture::new();
    let server =
        ScenarioServer::start([HttpResponse::streaming(["Input saved and answered."], None)]);
    fixture.write_config(&server.base_url());
    let mut first = TuiProcess::start(&fixture, &[], LARGE_SIZE);
    first.wait_for_stable_screen("Ash Code v");
    first.submit("Remember this input across restarts");
    first.wait_for_stable_screen("Input saved and answered.");
    first.quit();

    let mut second = TuiProcess::start(&fixture, &[], LARGE_SIZE);
    second.wait_for_stable_screen("Ash Code v");
    second.up();
    second.wait_for_stable_screen("> Remember this input across restarts");
    second.wait_for_stable_screen("⏸ Manual");
    second.wait_for_screen_to_omit("Type a task to begin, or use Tab to choose an action.");
    second.assert_snapshot("real/14-input-history/recalled-after-restart");
    assert_eq!(server.request_count(), 1);
    second.down();
    second.send(&[0x12]);
    second.type_text("across");
    second.wait_for_stable_screen("History search: across · ↑/↓ browse");
    second.enter();
    second.wait_for_stable_screen("> Remember this input across restarts");
    assert_eq!(server.request_count(), 1);
    second.quit();
}

#[test]
fn actual_tui_runs_three_complete_conversation_turns() {
    let fixture = Fixture::new();
    let first = Gate::new();
    let second = Gate::new();
    let third = Gate::new();
    let server = ScenarioServer::start([
        HttpResponse::streaming(
            [
                "第一轮正在流式回答：",
                "Ash 已收到中文、English 与 emoji 🚀。",
            ],
            Some(first.clone()),
        ),
        HttpResponse::streaming(
            ["第二轮会引用上一轮：", "上下文仍然完整。"],
            Some(second.clone()),
        ),
        HttpResponse::streaming(
            ["第三轮最终结论：", "连续多轮对话已完成。"],
            Some(third.clone()),
        ),
    ]);
    fixture.write_config(&server.base_url());

    let mut process = TuiProcess::start(&fixture, &[], LARGE_SIZE);
    process.wait_for_screen("Start a task below, or continue a previous session.");
    process.wait_for_screen_to_omit("Type a task to begin, or use Tab to choose an action.");
    process.assert_snapshot("real/01-conversation/00-started");

    process.type_text("第一轮：请确认输入、流式输出和 Unicode 🚀");
    process.enter();
    first.wait_until_reached();
    process.wait_for_screen("第一轮正在流式回答");
    first.release();
    process.wait_for_stable_screen("Ash 已收到中文、English 与 emoji");

    process.type_text("第二轮：请明确引用上一轮上下文");
    process.enter();
    second.wait_until_reached();
    process.wait_for_screen("第二轮会引用上一轮");
    second.release();
    process.wait_for_stable_screen("上下文仍然完整");

    process.type_text("第三轮：总结前三轮是否稳定");
    process.enter();
    third.wait_until_reached();
    process.wait_for_screen("第三轮最终结论");
    third.release();
    process.wait_for_stable_screen("连续多轮对话已完成");
    process.confirm_current_permission();
    assert!(process.screen().contains("? for shortcuts"));
    process.assert_snapshot("real/01-conversation/02-third-turn-complete");

    let bodies = server.request_bodies();
    assert_eq!(bodies.len(), 3);
    assert!(bodies[1].contains("第一轮正在流式回答"));
    assert!(bodies[2].contains("第二轮会引用上一轮"));
    assert!(bodies[2].contains("第三轮：总结前三轮是否稳定"));
    let inspector = fixture.connect();
    let mut client = inspector.client();
    let sessions = client.list_sessions().unwrap().sessions;
    assert_eq!(sessions.len(), 1);
    let session = &sessions[0];
    let thread_id = &session.threads[0].thread_id;
    let restored = client
        .read_session_thread(SessionThreadReadParams {
            session_id: session.session_id.clone(),
            thread_id: thread_id.clone(),
            history: None,
        })
        .unwrap();
    assert_eq!(restored.thread.turns.len(), 3);
    for turn in restored.thread.turns {
        assert_eq!(turn.status, TurnStatus::Completed);
        assert_eq!(turn.execution_approach(), TaskExecution::Agent);
        assert!(turn.instructions.unwrap().task_command().is_none());
    }
    inspector.shutdown().unwrap();
    process.quit();
    let stopped = fixture.stop_daemon().unwrap();
    assert!(stopped.status.success(), "{stopped:?}");

    let mut resumed = TuiProcess::start(
        &fixture,
        &["resume", session.session_id.as_str(), thread_id.as_str()],
        LARGE_SIZE,
    );
    resumed.wait_for_stable_screen("连续多轮对话已完成");
    resumed.wait_for_stable_screen("第三轮：总结前三轮是否稳定");
    assert_eq!(server.request_count(), 3);
    resumed.quit();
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

#[test]
fn actual_tui_queues_restores_and_completes_messages() {
    let fixture = Fixture::new();
    let first_gate = Gate::new();
    let server = ScenarioServer::start([
        HttpResponse::streaming(
            ["首轮仍在运行，队列可以编辑。", "首轮现在完成。"],
            Some(first_gate.clone()),
        ),
        HttpResponse::streaming(["队列中保留的消息已经发送。"], None),
    ]);
    fixture.write_config(&server.base_url());
    let mut process = TuiProcess::start(&fixture, &[], LARGE_SIZE);
    process.wait_for_screen("Ash Code v");
    process.submit("首轮：保持运行以便操作队列");
    first_gate.wait_until_reached();
    process.wait_for_screen("首轮仍在运行");

    process.type_text("第二条：应该保留并自动发送");
    process.enter();
    process.wait_for_screen("第二条：应该保留并自动发送");
    process.type_text("第三条：稍后恢复到输入框");
    process.enter();
    process.wait_for_screen("第三条：稍后恢复到输入框");
    process.wait_for_screen("? for shortcuts");

    process.alt_up();
    process.wait_for_screen("> Queue 2: 第三条：稍后恢复到输入框");
    process.enter();
    process.wait_for_screen("> 第三条：稍后恢复到输入框");

    first_gate.release();
    process.wait_for_stable_screen("队列中保留的消息已经发送");
    assert_eq!(server.request_count(), 2);
    let bodies = server.request_bodies();
    assert!(bodies[1].contains("第二条：应该保留并自动发送"));
    assert!(!bodies[1].contains("第三条：稍后恢复到输入框"));
    process.quit();
}

#[test]
fn actual_tui_sandbox_approves_and_declines_real_file_tool_calls() {
    let approve_fixture = Fixture::new();
    let approve_gate = Gate::new();
    let approve_server = ScenarioServer::start([
        HttpResponse::tool_call(
            "call-approve",
            "write_file",
            serde_json::json!({
                "path": "approved-by-tui.txt",
                "content": "approved through the real TUI\n",
            }),
        ),
        HttpResponse::streaming(
            ["工具已获批准并执行。", "文件写入完成。"],
            Some(approve_gate.clone()),
        ),
    ]);
    approve_fixture.write_config(&approve_server.base_url());
    let mut approve = TuiProcess::start(&approve_fixture, &[], LARGE_SIZE);
    approve.wait_for_screen("Start a task below, or continue a previous session.");
    approve.type_text("请创建 approved-by-tui.txt");
    approve.enter();
    approve.wait_for_screen("Approval required");
    // Tool preparation can outlast the transient tip; capture the persistent approval UI.
    approve.wait_for_screen_to_omit("/permission to change permissions");
    approve.wait_for_stable_screen("> Approve once");
    approve.assert_snapshot("real/03-approval/00-approve-request");
    approve.down();
    approve.wait_for_stable_screen("> Approve same action this session");
    approve.up();
    approve.wait_for_stable_screen("> Approve once");
    approve.enter();
    approve_gate.wait_until_reached();
    approve.wait_for_screen("工具已获批准并执行");
    approve_gate.release();
    approve.wait_for_stable_screen("文件写入完成");
    approve.confirm_current_permission();
    approve.wait_for_stable_screen("Manual");
    approve.assert_snapshot("real/03-approval/01-approved-final");
    approve.control_up();
    approve.up();
    approve.space();
    approve.wait_for_screen("approved through the real TUI");
    approve.assert_snapshot("real/03-approval/04-ask-permissions-details");
    let approve_bodies = approve_server.request_bodies();
    assert!(
        approve_bodies[1].contains("wrote"),
        "tool result request: {}",
        approve_bodies[1]
    );
    let approved_thread_path = approve_fixture.find_file("approved-by-tui.txt").unwrap();
    assert_eq!(
        std::fs::read_to_string(approved_thread_path).unwrap(),
        "approved through the real TUI\n"
    );
    approve.quit();

    let decline_fixture = Fixture::new();
    let decline_gate = Gate::new();
    let decline_server = ScenarioServer::start([
        HttpResponse::tool_call(
            "call-decline",
            "write_file",
            serde_json::json!({
                "path": "declined-by-tui.txt",
                "content": "this must never be written\n",
            }),
        ),
        HttpResponse::streaming(
            ["工具调用被用户拒绝。", "没有写入文件。"],
            Some(decline_gate.clone()),
        ),
    ]);
    decline_fixture.write_config(&decline_server.base_url());
    let mut decline = TuiProcess::start(&decline_fixture, &[], LARGE_SIZE);
    decline.wait_for_screen("Start a task below, or continue a previous session.");
    decline.submit("请尝试创建 declined-by-tui.txt");
    decline.wait_for_stable_screen("> Approve once");
    decline.down();
    decline.wait_for_screen("> Approve same action this session");
    decline.down();
    decline.wait_for_screen("> Allow edits to this file this session");
    decline.down();
    decline.wait_for_screen("> Save approval for this exact action");
    decline.down();
    decline.wait_for_screen("> Decline");
    decline.wait_for_screen_to_omit("/permission to change permissions");
    decline.wait_for_stable_screen("> Decline");
    decline.assert_snapshot("real/03-approval/02-decline-selected");
    decline.enter();
    decline_gate.wait_until_reached();
    decline.wait_for_screen("工具调用被用户拒绝");
    decline_gate.release();
    decline.wait_for_stable_screen("没有写入文件");
    decline.confirm_current_permission();
    decline.wait_for_stable_screen("Manual");
    decline.assert_snapshot("real/03-approval/03-declined-final");
    assert!(decline_fixture.find_file("declined-by-tui.txt").is_none());
    assert!(decline_server.request_bodies()[1].contains("declin"));
    decline.quit();
}

#[test]
fn actual_tui_sandbox_approval_modes_change_file_tool_authority() {
    let auto_fixture = Fixture::new();
    let auto_gate = Gate::new();
    let auto_review = serde_json::json!({
        "recommendation": "deny",
        "reason": "the fixture automatic reviewer denied this file mutation",
    });
    let auto_server = ScenarioServer::start([
        HttpResponse::streaming(["AUTO-SETUP-DONE"], None),
        HttpResponse::tool_call(
            "call-auto-review",
            "write_file",
            serde_json::json!({
                "path": "auto-reviewed.txt",
                "content": "approved by automatic review\n",
            }),
        ),
        HttpResponse::streaming([auto_review.to_string()], None),
        HttpResponse::streaming(
            ["自动审查拒绝了工具。", "文件没有写入。"],
            Some(auto_gate.clone()),
        ),
    ]);
    auto_fixture.write_config(&auto_server.base_url());
    let mut auto = TuiProcess::start(&auto_fixture, &[], LARGE_SIZE);
    auto.wait_for_screen("Start a task below, or continue a previous session.");
    auto.submit("start a session before automatic review");
    auto.wait_for_stable_screen("AUTO-SETUP-DONE");
    auto.submit("/permission auto");
    auto.wait_for_stable_screen("Auto");
    auto.submit("请通过自动审查创建 auto-reviewed.txt");
    auto.wait_for_screen("自动审查拒绝了工具");
    auto_gate.wait_until_reached();
    assert!(auto_fixture.find_file("auto-reviewed.txt").is_none());
    auto.submit("/permission bypassPermissions");
    auto.wait_for_screen("Auto");
    // Inspect the review result after the follow-up turn can finish.
    auto_gate.release();
    auto.wait_for_stable_screen("文件没有写入");
    auto.control_up();
    auto.up();
    auto.space();
    auto.wait_for_screen("fixture automatic reviewer denied");
    let auto_bodies = auto_server.request_bodies();
    assert_eq!(auto_bodies.len(), 4);
    assert!(auto_bodies[2].contains("Return JSON matching this response schema"));
    assert!(auto_bodies[3].contains(r#"ash_action_policy_feedback:{\"kind\":\"denied\""#));
    auto.quit();

    let bypass_fixture = Fixture::new();
    let bypass_server = ScenarioServer::start([
        HttpResponse::streaming(["BYPASS-SETUP-DONE"], None),
        HttpResponse::tool_call(
            "call-bypass",
            "write_file",
            serde_json::json!({
                "path": "permission-bypassed.txt",
                "content": "written with permission bypass\n",
            }),
        ),
        HttpResponse::streaming(["权限确认已绕过。", "文件直接写入完成。"], None),
    ]);
    bypass_fixture.write_config(&bypass_server.base_url());
    let mut bypass = TuiProcess::start(&bypass_fixture, &[], LARGE_SIZE);
    bypass.wait_for_screen("Start a task below, or continue a previous session.");
    bypass.submit("start a session before permission bypass");
    bypass.wait_for_stable_screen("BYPASS-SETUP-DONE");
    bypass.submit("/permission bypassPermissions");
    bypass.wait_for_screen("Bypass permissions");
    bypass.submit("请直接创建 permission-bypassed.txt");
    bypass.wait_for_stable_screen("文件直接写入完成");
    bypass.confirm_current_permission();
    bypass.wait_for_stable_screen("Bypass permissions");
    bypass.assert_snapshot("real/03-approval/07-bypass-final");
    bypass.control_up();
    bypass.up();
    bypass.space();
    bypass.wait_for_stable_screen("written with permission bypass");
    bypass.wait_for_stable_screen("Space to expand");
    bypass.wait_for_screen_to_omit("/permission to change permissions");
    bypass.assert_snapshot("real/03-approval/08-bypass-details");
    let bypassed_thread_path = bypass_fixture.find_file("permission-bypassed.txt").unwrap();
    assert_eq!(
        fs::read_to_string(bypassed_thread_path).unwrap(),
        "written with permission bypass\n"
    );
    assert_eq!(bypass_server.request_count(), 3);
    assert!(bypass_server.request_bodies()[2].contains("wrote"));
    bypass.quit();
}
