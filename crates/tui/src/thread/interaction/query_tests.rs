use super::Query;
use super::QueryChoice;
use super::QueryCustomAnswer;
use super::QueryOutcome;
use super::QueryQuestion;
use crate::keymap::KeyEvent;
use crossterm::event::KeyCode;
use crossterm::event::KeyModifiers;
use ratatui::Terminal;
use ratatui::backend::TestBackend;
use ratatui::layout::Rect;

#[test]
fn fixed_answers_advance_pages_and_complete_once() {
    let mut query = Query::new(vec![question("one"), question("two")]).unwrap();

    assert_eq!(
        query.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE)),
        QueryOutcome::Consumed
    );
    let outcome = query.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE));

    let QueryOutcome::Completed(answers) = outcome else {
        panic!("expected completed query");
    };
    assert_eq!(answers[0].question_id, "one");
    assert_eq!(answers[1].question_id, "two");
    assert_eq!(answers[0].value, "Yes");
    assert_eq!(
        query.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE)),
        QueryOutcome::Consumed
    );
}

#[test]
fn custom_answer_keeps_the_question_until_text_is_submitted() {
    let mut query = Query::new(vec![QueryQuestion {
        required: true,
        id: "custom".into(),
        header: "Choice".into(),
        prompt: "What should happen?".into(),
        choices: vec![QueryChoice {
            label: "Default".into(),
            description: "Use the default".into(),
        }],
        custom_answer: QueryCustomAnswer::Allowed,
    }])
    .unwrap();

    query.handle_key(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE));
    assert_eq!(
        query.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE)),
        QueryOutcome::Consumed
    );
    assert_eq!(query.view().current, 0);
    for character in "jk/i p".chars() {
        assert_eq!(
            query.handle_key(KeyEvent::new(KeyCode::Char(character), KeyModifiers::NONE,)),
            QueryOutcome::Consumed
        );
    }
    let QueryOutcome::Completed(answers) =
        query.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE))
    else {
        panic!("expected completed query");
    };
    assert_eq!(answers[0].value, "jk/i p");
}

#[test]
fn final_custom_answer_remains_renderable_and_retry_keeps_the_answer() {
    let mut query = Query::new(vec![
        question("first"),
        QueryQuestion {
            required: true,
            id: "last".into(),
            header: "Last".into(),
            prompt: "What next?".into(),
            choices: vec![QueryChoice {
                label: "Default".into(),
                description: "Use the default".into(),
            }],
            custom_answer: QueryCustomAnswer::Allowed,
        },
    ])
    .unwrap();
    query.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE));
    query.handle_key(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE));
    query.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE));
    query.handle_paste("keep this answer".into());

    let first = query.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE));
    assert_eq!(query.view().current, 1);
    assert!(query.view().submitting);
    assert_eq!(query.view().custom_answer, Some("keep this answer"));

    query.submission_failed("offline".into());
    assert_eq!(query.view().current, 1);
    assert!(!query.view().submitting);
    assert_eq!(query.view().error, Some("offline"));
    assert_eq!(query.view().custom_answer, Some("keep this answer"));
    assert_eq!(
        query.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE)),
        first
    );
}

#[test]
fn paste_is_owned_by_the_custom_answer_editor() {
    let mut query = Query::new(vec![QueryQuestion {
        required: true,
        id: "custom".into(),
        header: "Choice".into(),
        prompt: "What should happen?".into(),
        choices: Vec::new(),
        custom_answer: QueryCustomAnswer::Allowed,
    }])
    .unwrap();

    assert_eq!(
        query.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE)),
        QueryOutcome::Consumed
    );
    query.handle_paste("first\r\nsecond".into());

    assert_eq!(query.view().custom_answer, Some("first second"));
}

#[test]
fn keyboard_activation_answers_the_selected_choice() {
    let mut query = Query::new(vec![QueryQuestion {
        required: true,
        id: "choice".into(),
        header: "Choose".into(),
        prompt: "Which one?".into(),
        choices: vec![
            QueryChoice {
                label: "First".into(),
                description: "First choice".into(),
            },
            QueryChoice {
                label: "Second".into(),
                description: "Second choice".into(),
            },
        ],
        custom_answer: QueryCustomAnswer::Unavailable,
    }])
    .unwrap();

    query.handle_key(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE));
    let QueryOutcome::Completed(answers) =
        query.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE))
    else {
        panic!("expected the selected choice to complete the query");
    };
    assert_eq!(answers[0].value, "Second");
}

#[test]
fn pointer_choice_uses_the_full_row_and_the_ordinary_activation_path() {
    let mut query = Query::new(vec![QueryQuestion {
        required: true,
        id: "choice".into(),
        header: "Choose".into(),
        prompt: "Which one?".into(),
        choices: vec![
            QueryChoice {
                label: "First".into(),
                description: "First choice".into(),
            },
            QueryChoice {
                label: "Second".into(),
                description: "Second choice".into(),
            },
        ],
        custom_answer: QueryCustomAnswer::Unavailable,
    }])
    .unwrap();
    let area = Rect::new(0, 0, 50, super::desired_height(query.view()));
    let second_row = area.y + 3;
    assert_eq!(
        super::choice_at(
            area,
            query.view(),
            ratatui::layout::Position::new(area.right() - 2, second_row)
        ),
        Some(1)
    );
    let mut terminal = Terminal::new(TestBackend::new(area.width, area.height)).unwrap();
    terminal
        .draw(|frame| {
            super::draw(
                frame,
                area,
                query.view(),
                Some(1),
                None,
                crate::render::test_context(),
            )
        })
        .unwrap();
    for column in area.x + 1..area.right() - 1 {
        assert_eq!(
            terminal.backend().buffer()[(column, second_row)].bg,
            crate::render::test_context().hover_background()
        );
    }
    let QueryOutcome::Completed(answers) = query.activate(1) else {
        panic!("clicking a fixed answer must use its ordinary activation path")
    };
    assert_eq!(answers[0].value, "Second");
}

fn question(id: &str) -> QueryQuestion {
    QueryQuestion {
        required: true,
        id: id.into(),
        header: "Confirm".into(),
        prompt: "Continue?".into(),
        choices: vec![QueryChoice {
            label: "Yes".into(),
            description: "Continue".into(),
        }],
        custom_answer: QueryCustomAnswer::Unavailable,
    }
}

#[test]
fn optional_answers_skip_without_values_and_retry_preserves_earlier_answers() {
    let mut optional = question("optional");
    optional.required = false;
    let mut query = Query::new(vec![question("required"), optional]).unwrap();
    assert_eq!(query.activate(0), QueryOutcome::Consumed);
    let QueryOutcome::Completed(answers) = query.activate(0) else {
        panic!("skipping the optional final question must complete the form");
    };
    let ash_protocol::AgentResponse::UserInput { response } =
        query.response(answers.clone()).response
    else {
        panic!("a query must return user input");
    };
    assert_eq!(response.answers.len(), 1);
    assert_eq!(response.answers["required"].value, "Yes");
    assert!(!response.answers.contains_key("optional"));
    query.submission_failed("offline".into());
    assert_eq!(query.activate(0), QueryOutcome::Completed(answers));
}

#[test]
fn optional_custom_answer_can_be_blank_while_required_answers_stay_required() {
    let custom = QueryQuestion {
        required: true,
        id: "name".into(),
        header: "Name".into(),
        prompt: "Enter a name".into(),
        choices: Vec::new(),
        custom_answer: QueryCustomAnswer::Allowed,
    };
    let mut query = Query::new(vec![custom.clone()]).unwrap();
    query.activate(0);
    assert_eq!(
        query.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE)),
        QueryOutcome::Consumed
    );
    assert!(!query.view().submitting);

    let mut optional = custom;
    optional.required = false;
    let mut query = Query::new(vec![optional]).unwrap();
    query.activate(1);
    let QueryOutcome::Completed(answers) =
        query.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE))
    else {
        panic!("an optional blank answer must complete the form");
    };
    let ash_protocol::AgentResponse::UserInput { response } = query.response(answers).response
    else {
        panic!("a query must return user input");
    };
    assert!(response.answers.is_empty());
}

#[test]
fn optional_question_projects_the_protocol_and_preserves_explicit_false() {
    let mut query = Query::open(
        ash_protocol::TurnId::new("turn").unwrap(),
        ash_protocol::RequestId::new("request").unwrap(),
        ash_protocol::RequestUserInput {
            plan_review: None,
            questions: vec![ash_protocol::UserInputQuestion {
                required: false,
                id: "notify".into(),
                header: "Notify".into(),
                question: "Send a notification?".into(),
                options: ["true", "false"]
                    .into_iter()
                    .map(|label| ash_protocol::UserInputOption {
                        preview: None,
                        label: label.into(),
                        description: String::new(),
                    })
                    .collect(),
                allow_free_form: false,
                validation: None,
            }],
        },
    )
    .unwrap();
    assert!(!query.view().question.required);
    let area = Rect::new(0, 0, 70, super::desired_height(query.view()));
    assert_eq!(
        super::choice_at(area, query.view(), ratatui::layout::Position::new(1, 2)),
        Some(0)
    );
    query.handle_key(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE));
    query.handle_key(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE));
    let QueryOutcome::Completed(answers) =
        query.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE))
    else {
        panic!("the explicitly selected false answer must complete the form");
    };
    let ash_protocol::AgentResponse::UserInput { response } = query.response(answers).response
    else {
        panic!("a query must return user input");
    };
    assert_eq!(response.answers["notify"].value, "false");
}

#[test]
fn result_review_displays_literal_evidence_and_returns_only_the_selected_decision() {
    for (selection, expected) in [
        (0, ash_protocol::ToolResultReviewDecision::Skip),
        (1, ash_protocol::ToolResultReviewDecision::Share),
    ] {
        let mut query = Query::open_result_review(
            ash_protocol::TurnId::new("turn").unwrap(),
            ash_protocol::RequestId::new("review").unwrap(),
            ash_protocol::ToolResultReviewRequest {
                tool_call_id: ash_protocol::ToolCallId::new("call").unwrap(),
                tool_name: ash_protocol::ToolName::new("read_resource").unwrap(),
                review: ash_protocol::ToolResultReview {
                    reason: "Share sensitive evidence?".into(),
                    content: vec![ash_protocol::ContentPart::Text("literal <data>".into())],
                    is_error: false,
                },
            },
        )
        .unwrap();
        assert!(query.view().question.prompt.contains("literal <data>"));
        let QueryOutcome::Completed(answers) = query.activate(selection) else {
            panic!("expected a result decision");
        };
        assert!(
            matches!(query.response(answers).response, ash_protocol::AgentResponse::ToolResultReview { response } if response.decision == expected)
        );
    }
}

#[test]
fn result_review_scrolls_long_evidence_and_localizes_controls() {
    let mut query = Query::open_result_review(
        ash_protocol::TurnId::new("turn").unwrap(),
        ash_protocol::RequestId::new("review").unwrap(),
        ash_protocol::ToolResultReviewRequest {
            tool_call_id: ash_protocol::ToolCallId::new("call").unwrap(),
            tool_name: ash_protocol::ToolName::new("capture_result").unwrap(),
            review: ash_protocol::ToolResultReview {
                reason: "Review captured output".into(),
                content: vec![ash_protocol::ContentPart::Text(
                    (1..=18)
                        .map(|line| format!("Literal evidence line {line}"))
                        .collect::<Vec<_>>()
                        .join("\n"),
                )],
                is_error: false,
            },
        },
    )
    .unwrap();
    let mut terminal = Terminal::new(TestBackend::new(96, 16)).unwrap();
    let mut render = |query: &Query| {
        terminal
            .draw(|frame| {
                super::draw(
                    frame,
                    Rect::new(0, 0, 96, 16),
                    query.view(),
                    None,
                    None,
                    crate::render::test_context().with_language(crate::nls::Language::Chinese),
                )
            })
            .unwrap();
        let buffer = terminal.backend().buffer();
        (0..16)
            .map(|row| {
                (0..96)
                    .map(|column| buffer[(column, row)].symbol())
                    .collect::<String>()
                    .trim_end()
                    .to_owned()
            })
            .collect::<Vec<_>>()
            .join("\n")
    };
    let initial = render(&query);
    assert!(initial.contains("Literal evidence line 1"));
    insta::assert_snapshot!("result_review_initial_zh", initial);
    for _ in 0..3 {
        assert_eq!(
            query.handle_key(KeyEvent::new(KeyCode::PageDown, KeyModifiers::NONE)),
            QueryOutcome::Consumed
        );
    }
    assert_eq!(query.view().selected, 0);
    let scrolled = render(&query);
    assert!(scrolled.contains("Literal evidence line 18"));
    insta::assert_snapshot!("result_review_scrolled_zh", scrolled);
    assert_eq!(
        super::choice_at(
            Rect::new(0, 0, 96, 16),
            query.view(),
            ratatui::layout::Position::new(90, 13)
        ),
        Some(0)
    );
}

#[test]
fn english_punctuation_converts_typed_custom_answers_and_preserves_paste() {
    let mut query = Query::new(vec![QueryQuestion {
        required: true,
        id: "custom".into(),
        header: "Choice".into(),
        prompt: "Choose".into(),
        choices: vec![],
        custom_answer: QueryCustomAnswer::Allowed,
    }])
    .unwrap();
    query.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE));
    query.handle_paste("粘贴，".into());
    for character in "中文。".chars() {
        let modifiers = if character == '。' {
            KeyModifiers::SHIFT
        } else {
            KeyModifiers::NONE
        };
        let mut key = KeyEvent::new(KeyCode::Char(character), modifiers);
        key.set_english_punctuation(true);
        query.handle_key(key);
    }
    let QueryOutcome::Completed(answers) =
        query.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE))
    else {
        panic!("custom answer must submit")
    };
    assert_eq!(answers[0].value, "粘贴，中文.");
}

#[test]
fn permission_query_returns_a_subset_and_shorter_lifetime_with_chinese_controls() {
    let request = ash_protocol::PermissionRequest {
        environment_id: "local".into(),
        duration: ash_protocol::PermissionGrantDuration::Session,
        directories: vec![ash_protocol::RequestedDirectoryGrant {
            path: "/project".into(),
            permissions: vec![
                ash_protocol::DirectoryCapability::ReadFiles,
                ash_protocol::DirectoryCapability::WriteFiles,
            ],
        }],
        network_hosts: vec!["api.example.test".into()],
        reason: "Read this project".into(),
    };
    let mut query = Query::open_permissions(
        ash_protocol::TurnId::new("turn").unwrap(),
        ash_protocol::RequestId::new("permissions").unwrap(),
        request.clone(),
    )
    .unwrap();
    let mut terminal = Terminal::new(TestBackend::new(70, 12)).unwrap();
    terminal
        .draw(|frame| {
            super::draw(
                frame,
                Rect::new(0, 0, 70, 12),
                query.view(),
                None,
                None,
                crate::render::test_context().with_language(crate::nls::Language::Chinese),
            )
        })
        .unwrap();
    // Wide glyphs retain padding cells in the backend buffer; compare the displayed text.
    let visible = terminal
        .backend()
        .buffer()
        .content
        .iter()
        .map(|cell| cell.symbol())
        .collect::<String>()
        .replace(' ', "");
    assert!(visible.contains("读取文件"), "{visible}");
    assert!(visible.contains("允许"), "{visible}");
    assert!(visible.contains("拒绝"));
    assert_eq!(query.activate(1), QueryOutcome::Consumed);
    assert_eq!(query.activate(0), QueryOutcome::Consumed);
    assert_eq!(query.activate(0), QueryOutcome::Consumed);
    let QueryOutcome::Completed(answers) = query.activate(0) else {
        panic!("duration must finish the permission query");
    };
    let ash_protocol::AgentResponse::Permissions { response } = query.response(answers).response
    else {
        panic!("permission response required");
    };
    assert!(request.accepts(&response));
    assert_eq!(
        response.duration,
        ash_protocol::PermissionGrantDuration::Turn
    );
    assert_eq!(
        response.directories[0].permissions,
        vec![ash_protocol::DirectoryCapability::ReadFiles]
    );
    assert!(response.network_hosts.is_empty());
}
