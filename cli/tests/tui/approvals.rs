use crate::scenario_http::Gate;
use crate::scenario_http::HttpResponse;
use crate::scenario_http::ScenarioServer;
use crate::tui_process::Fixture;
use crate::tui_process::LARGE_SIZE;
use crate::tui_process::TuiProcess;
use std::fs;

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
    approve.wait_for_stable_screen("> Allow once");
    approve.assert_snapshot("real/03-approval/00-approve-request");
    approve.down();
    approve.wait_for_stable_screen("> Don't ask again for this action this session");
    approve.up();
    approve.wait_for_stable_screen("> Allow once");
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
    decline.wait_for_stable_screen("> Allow once");
    decline.down();
    decline.wait_for_screen("> Don't ask again for this action this session");
    decline.down();
    decline.wait_for_screen("> This session, allow edits to ");
    assert!(
        decline.screen().lines().any(|row| {
            row.contains("> This session, allow edits to ") && row.contains("declined-by-tui.txt")
        }),
        "{}",
        decline.screen()
    );
    decline.down();
    decline.wait_for_screen("> Don't ask again for this action in future sessions");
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
