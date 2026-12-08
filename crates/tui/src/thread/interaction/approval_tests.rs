use super::Approval;
use super::ApprovalDecision;
use super::ApprovalOutcome;
use super::ApprovalSpec;
use crate::keymap::KeyEvent;
use crossterm::event::KeyCode;
use crossterm::event::KeyModifiers;
use ratatui::Terminal;
use ratatui::backend::TestBackend;
use ratatui::layout::Rect;

#[test]
fn approval_uses_fixed_choices_and_blocks_duplicate_submission() {
    let mut approval = approval();
    approval.handle_key(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE));

    assert_eq!(
        approval.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE)),
        ApprovalOutcome::Respond(ApprovalDecision::Decline)
    );
    assert_eq!(
        approval.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE)),
        ApprovalOutcome::Consumed
    );
}

#[test]
fn submission_failure_restores_the_approval_and_exposes_the_error() {
    let mut approval = approval();
    approval.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE));

    approval.submission_failed("request failed".into());

    assert!(!approval.view().submitting);
    assert_eq!(approval.view().error, Some("request failed"));
    approval.handle_key(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE));
    assert_eq!(
        approval.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE)),
        ApprovalOutcome::Respond(ApprovalDecision::Decline)
    );
}

fn approval() -> Approval {
    Approval::new(ApprovalSpec {
        title: "Approval required".into(),
        reason: "Run command?".into(),
        details: vec!["Process spawn  ·  cargo test".into()],
    })
}

#[test]
fn navigation_repeats_never_submit_or_wrap_the_approval_choice() {
    let mut approval = approval();
    for _ in 0..3 {
        assert_eq!(
            approval.handle_key(KeyEvent::new_with_kind(
                KeyCode::Char('j'),
                KeyModifiers::NONE,
                crossterm::event::KeyEventKind::Repeat
            )),
            ApprovalOutcome::Consumed
        );
    }
    assert_eq!(approval.view().selected, ApprovalDecision::Decline);
    assert_eq!(
        approval.handle_key(KeyEvent::new_with_kind(
            KeyCode::Enter,
            KeyModifiers::NONE,
            crossterm::event::KeyEventKind::Repeat
        )),
        ApprovalOutcome::Consumed
    );
    assert!(!approval.view().submitting);
    approval.handle_key(KeyEvent::new(KeyCode::Home, KeyModifiers::NONE));
    assert_eq!(
        approval.handle_key(KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE)),
        ApprovalOutcome::Consumed
    );
    assert_eq!(approval.view().selected, ApprovalDecision::ApproveOnce);
}

#[test]
fn pointer_choice_uses_the_full_row_and_the_ordinary_activation_path() {
    let mut approval = approval();
    let area = Rect::new(0, 0, 40, super::desired_height(approval.view()));
    let decline_row = area.y + 4;
    assert_eq!(
        super::choice_at(
            area,
            approval.view(),
            ratatui::layout::Position::new(area.right() - 2, decline_row)
        ),
        Some(1)
    );
    let mut terminal = Terminal::new(TestBackend::new(area.width, area.height)).unwrap();
    terminal
        .draw(|frame| {
            super::draw(
                frame,
                area,
                approval.view(),
                Some(1),
                None,
                crate::render::test_context(),
            )
        })
        .unwrap();
    for column in area.x + 1..area.right() - 1 {
        assert_eq!(
            terminal.backend().buffer()[(column, decline_row)].bg,
            crate::render::test_context().hover_background()
        );
    }
    assert_eq!(
        approval.activate(1),
        ApprovalOutcome::Respond(ApprovalDecision::Decline)
    );
}

#[test]
fn reusable_approval_choices_render_and_submit_the_advertised_authority() {
    let mut approval = Approval::open(
        ash_protocol::TurnId::new("turn").unwrap(),
        ash_protocol::RequestId::new("approval").unwrap(),
        ash_protocol::ActionApprovalRequest {
            action_digest: "a".repeat(64),
            policy_revision: "policy".into(),
            reason: "Run exact command?".into(),
            capabilities: vec![ash_protocol::ActionApprovalCapability {
                kind: ash_protocol::ActionApprovalCapabilityKind::ProcessSpawn,
                scope: "/project".into(),
            }],
            allowed_decisions: vec![
                ash_protocol::ActionApprovalDecision::ApproveOnce,
                ash_protocol::ActionApprovalDecision::ApproveForSession,
                ash_protocol::ActionApprovalDecision::ApproveAndSaveRule,
                ash_protocol::ActionApprovalDecision::Decline,
            ],
            command: Some(ash_protocol::ActionApprovalCommand {
                program: "echo".into(),
                arguments: vec!["a b".into(), "<input>".into()],
            }),
            risk_assessment: None,
            session_command_prefix: None,
            sandbox_denial: None,
        },
    );
    let text = render_approval_in_chinese(&approval);
    insta::assert_snapshot!("reusable_approval_choices", text);
    let visible = text.replace(' ', "");
    assert!(visible.contains("仅这次允许"));
    assert!(visible.contains("本会话内，同一操作不再询问"));
    assert!(visible.contains("以后遇到同一操作，不再询问"));
    for decision in [
        ApprovalDecision::ApproveOnce,
        ApprovalDecision::ApproveForSession,
        ApprovalDecision::ApproveAndSaveRule,
        ApprovalDecision::Decline,
    ] {
        assert_eq!(approval.view().selected, decision);
        approval.handle_key(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE));
    }
    assert_eq!(approval.view().selected, ApprovalDecision::Decline);
    approval.handle_key(KeyEvent::new(KeyCode::Home, KeyModifiers::NONE));
    assert_eq!(approval.view().selected, ApprovalDecision::ApproveOnce);
    approval.handle_key(KeyEvent::new(KeyCode::End, KeyModifiers::NONE));
    assert_eq!(approval.view().selected, ApprovalDecision::Decline);
    assert_eq!(
        approval.activate(2),
        ApprovalOutcome::Respond(ApprovalDecision::ApproveAndSaveRule)
    );
    assert!(
        matches!(approval.response(ApprovalDecision::ApproveAndSaveRule).response, ash_protocol::AgentResponse::Approval { response }
        if response.decision == ash_protocol::ActionApprovalDecision::ApproveAndSaveRule)
    );
}

#[test]
fn file_write_approval_renders_and_submits_the_session_choice() {
    use ash_protocol::ActionApprovalDecision as Decision;

    let mut approval = Approval::open(
        ash_protocol::TurnId::new("turn").unwrap(),
        ash_protocol::RequestId::new("file-approval").unwrap(),
        ash_protocol::ActionApprovalRequest {
            action_digest: "a".repeat(64),
            policy_revision: "policy".into(),
            reason: "Write workspace configuration?".into(),
            capabilities: vec![ash_protocol::ActionApprovalCapability {
                kind: ash_protocol::ActionApprovalCapabilityKind::FileWrite,
                scope: "/project/.vscode/tasks.json".into(),
            }],
            allowed_decisions: vec![
                Decision::ApproveOnce,
                Decision::ApproveFileWriteForSession,
                Decision::Decline,
            ],
            command: None,
            risk_assessment: None,
            session_command_prefix: None,
            sandbox_denial: None,
        },
    );
    approval.handle_key(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE));
    let text = render_approval_in_chinese(&approval);
    insta::assert_snapshot!("file_write_approval", text);
    let visible = text.replace(' ', "");
    assert!(visible.contains(">本会话内允许编辑/project/.vscode/tasks.json"));
    assert_eq!(
        approval.view().choices[1].render_label(crate::nls::Language::English, 41),
        "This session, allow edits to …/tasks.json",
    );
    let ApprovalOutcome::Respond(decision) =
        approval.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE))
    else {
        panic!("selected file approval should submit");
    };
    assert!(matches!(
        approval.response(decision).response,
        ash_protocol::AgentResponse::Approval { response }
            if response.decision == Decision::ApproveFileWriteForSession
    ));
}

#[test]
fn shell_review_approval_displays_and_submits_the_session_prefix() {
    use ash_protocol::ActionApprovalCommand;
    use ash_protocol::ActionApprovalDecision as Decision;
    let mut approval = Approval::open(
        ash_protocol::TurnId::new("turn").unwrap(),
        ash_protocol::RequestId::new("shell-approval").unwrap(),
        ash_protocol::ActionApprovalRequest {
            action_digest: "a".repeat(64),
            policy_revision: "policy".into(),
            reason: "Run Git status?".into(),
            capabilities: vec![ash_protocol::ActionApprovalCapability {
                kind: ash_protocol::ActionApprovalCapabilityKind::ProcessSpawn,
                scope: "/project".into(),
            }],
            allowed_decisions: vec![
                Decision::ApproveOnce,
                Decision::ApproveCommandPrefixForSession,
                Decision::Decline,
            ],
            command: Some(ActionApprovalCommand {
                program: "bash".into(),
                arguments: vec!["-c".into(), "git -C 'work tree' status --short".into()],
            }),
            session_command_prefix: Some(ActionApprovalCommand {
                program: "git".into(),
                arguments: vec!["-C".into(), "work tree".into(), "status".into()],
            }),
            risk_assessment: None,
            sandbox_denial: None,
        },
    );
    approval.handle_key(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE));
    let text = render_approval_in_chinese(&approval);
    insta::assert_snapshot!("shell_command_prefix_approval", text);
    assert!(
        text.lines()
            .any(|line| { line.contains("> ") && line.contains("git -C \"work tree\" status") })
    );
    let ApprovalOutcome::Respond(decision) =
        approval.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE))
    else {
        panic!("expected session prefix approval to submit")
    };
    assert!(matches!(approval.response(decision).response,
        ash_protocol::AgentResponse::Approval { response } if response.decision == Decision::ApproveCommandPrefixForSession));
}

fn render_approval_in_chinese(approval: &Approval) -> String {
    let mut terminal = Terminal::new(TestBackend::new(72, 12)).unwrap();
    terminal
        .draw(|frame| {
            super::draw(
                frame,
                Rect::new(0, 0, 72, 12),
                approval.view(),
                None,
                None,
                crate::render::test_context().with_language(crate::nls::Language::Chinese),
            )
        })
        .unwrap();
    let buffer = terminal.backend().buffer();
    (0..12)
        .map(|row| {
            (0..72)
                .map(|column| buffer[(column, row)].symbol())
                .collect::<String>()
                .trim_end()
                .to_owned()
        })
        .collect::<Vec<_>>()
        .join("\n")
}
