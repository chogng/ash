use crate::scenario_http::Gate;
use crate::scenario_http::HttpResponse;
use crate::scenario_http::ScenarioServer;
use crate::tui_process::Fixture;
use crate::tui_process::LARGE_SIZE;
use crate::tui_process::TuiProcess;
use ash_app_server_protocol::protocol::session::SessionThreadReadParams;
use ash_protocol::TaskExecution;
use ash_protocol::TurnKind;
use ash_protocol::TurnStatus;
use std::time::Duration;
use std::time::Instant;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn actual_tui_compact_waits_for_the_active_turn_without_sending_the_draft() {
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

    let inspector = fixture.connect().await;
    let mut client = inspector.client();
    let session = client.list_sessions().await.unwrap().sessions.remove(0);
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
            .await
            .unwrap()
            .thread
            .turns
            .len(),
        1
    );
    process.enter();

    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let thread = client
            .read_session_thread(thread_request())
            .await
            .unwrap()
            .thread;
        if let [first, second] = thread.turns.as_slice() {
            assert_eq!(first.status, TurnStatus::Completed);
            assert_eq!(second.kind, TurnKind::ContextCompaction);
            break;
        }
        assert!(Instant::now() < deadline, "expected a compaction turn");
        std::thread::sleep(Duration::from_millis(20));
    }

    inspector.shutdown().await.unwrap();
    process.quit();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn actual_tui_swarm_delegates_and_restores_the_completed_turn() {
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

    let inspector = fixture.connect().await;
    let mut client = inspector.client();
    let sessions = client.list_sessions().await.unwrap().sessions;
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
                .await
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
    inspector.shutdown().await.unwrap();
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

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn actual_tui_runs_three_complete_conversation_turns() {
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
    let inspector = fixture.connect().await;
    let mut client = inspector.client();
    let sessions = client.list_sessions().await.unwrap().sessions;
    assert_eq!(sessions.len(), 1);
    let session = &sessions[0];
    let thread_id = &session.threads[0].thread_id;
    let restored = client
        .read_session_thread(SessionThreadReadParams {
            session_id: session.session_id.clone(),
            thread_id: thread_id.clone(),
            history: None,
        })
        .await
        .unwrap();
    assert_eq!(restored.thread.turns.len(), 3);
    for turn in restored.thread.turns {
        assert_eq!(turn.status, TurnStatus::Completed);
        assert_eq!(turn.execution_approach(), TaskExecution::Agent);
        assert!(turn.instructions.unwrap().task_command().is_none());
    }
    inspector.shutdown().await.unwrap();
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
