use crate::app::App;
use crate::app::AppCommand;
use crate::keymap::KeyEvent;
use ash_app_server_protocol::protocol::git::GitChangeStatusDto;
use ash_app_server_protocol::protocol::git::GitHeadDto;
use ash_app_server_protocol::protocol::git::GitRepositoryChangeDto;
use ash_app_server_protocol::protocol::git::GitStatusResult;
use ash_app_server_protocol::protocol::git::GitSubmoduleStateDto;
use crossterm::event::KeyCode;
use crossterm::event::KeyModifiers;
use ratatui::Terminal;
use ratatui::backend::TestBackend;
use ratatui::layout::Position;
use ratatui::layout::Rect;
use ratatui::style::Modifier;
use unicode_width::UnicodeWidthStr;

fn app_with_branch() -> App {
    app_with_changes(Vec::new())
}

fn app_with_changes(changes: Vec<GitRepositoryChangeDto>) -> App {
    let mut app = App::for_dir(std::path::Path::new("/work/ash"));
    let mut status = crate::status::StatusLineSettings::default();
    status.set(crate::status::StatusLineItem::Context, true);
    app.update(crate::status::Event::LineSettingsReceived(status));
    app.update(crate::status::Event::GitStatusReceived(GitStatusResult {
        repository_id: "repository".into(),
        stream_instance_id: ash_protocol::StreamInstanceId::new("git-stream").unwrap(),
        history_revision: 1,
        history_change_silent: false,
        revision: 1,
        path: "/work/ash".into(),
        head: GitHeadDto::Unborn {
            name: "main".into(),
        },
        changes,
        integration: None,
    }));
    app
}

#[test]
fn statusline_keeps_workspace_visible_outside_the_transcript() {
    let app = App::for_dir(std::path::Path::new("/work/ash"));
    let mut terminal = Terminal::new(TestBackend::new(80, 24)).unwrap();
    terminal
        .draw(|frame| crate::app::frame::draw(frame, &app))
        .unwrap();
    let statusline = super::super::layout(&app, terminal.backend().buffer().area)
        .session
        .footer
        .statusline;
    let offset = usize::from(statusline.y) * 80;
    let row = terminal.backend().buffer().content[offset..offset + 80]
        .iter()
        .map(|cell| cell.symbol())
        .collect::<String>();
    assert!(row.starts_with("  /work/ash"));
    assert!(
        !terminal.backend().buffer().content[..80]
            .iter()
            .map(|cell| cell.symbol())
            .collect::<String>()
            .contains("/work/ash")
    );
    assert!(statusline.y > 0);
    assert!(!row.contains("Ash Code"));
}

#[test]
fn statusline_places_branch_and_path_on_the_bottom_row_once() {
    let mut app = app_with_branch();
    let mut terminal = Terminal::new(TestBackend::new(80, 20)).unwrap();
    terminal
        .draw(|frame| crate::app::frame::draw(frame, &app))
        .unwrap();
    let buffer = terminal.backend().buffer();
    let statusline = super::super::layout(&app, buffer.area)
        .session
        .footer
        .statusline;
    let text = buffer
        .content
        .chunks(80)
        .map(|row| row.iter().map(|cell| cell.symbol()).collect::<String>())
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        text.lines()
            .nth(usize::from(statusline.y))
            .unwrap()
            .starts_with("  \u{e0a0} main /work/ash")
    );
    assert_eq!(text.matches("main").count(), 1);
    assert_eq!(text.matches("/work/ash").count(), 1);
    assert_eq!(buffer[(2, statusline.y)].symbol(), "\u{e0a0}");
    assert_eq!(
        buffer[(2, statusline.y)].fg,
        app.render_context().foreground()
    );
    assert!(!buffer[(2, statusline.y)].modifier.contains(Modifier::BOLD));
    assert_eq!(buffer[(9, statusline.y)].fg, app.render_context().muted());
    crate::tui_assert_snapshot!(app = &app; "workspace_statusline_and_hintbar", text);

    let area = Rect::new(0, 0, 80, 20);
    let statusline = super::super::layout(&app, area).session.footer.statusline;
    assert_eq!(
        super::target_at(&app, statusline, Position::new(2, statusline.y)),
        Some(super::Target::Branch)
    );
    assert_eq!(
        super::target_at(&app, statusline, Position::new(9, statusline.y)),
        Some(super::Target::Workspace)
    );
    super::super::pointer::activate_pointer_item(&mut app, area, 2, statusline.y);
    assert!(app.command_panel().is_some());
}

#[test]
fn statusline_keeps_git_changes_with_navigation_and_fits_statistics_to_remaining_width() {
    let mut app = app_with_changes(vec![GitRepositoryChangeDto {
        path: "src/main.rs".into(),
        original_path: None,
        index_status: GitChangeStatusDto::Unmodified,
        worktree_status: GitChangeStatusDto::Modified,
        conflicted: false,
        submodule: GitSubmoduleStateDto {
            is_submodule: false,
            commit_changed: false,
            tracked_changes: false,
            untracked_changes: false,
        },
    }]);
    let mut settings = crate::status::StatusLineSettings::default();
    settings.set(crate::status::StatusLineItem::Context, true);
    settings.set(crate::status::StatusLineItem::Memory, true);
    app.update(crate::status::Event::LineSettingsReceived(settings));

    for (width, show_memory) in [(100, true), (40, false)] {
        let area = Rect::new(0, 0, width, 20);
        let line = super::super::layout(&app, area).session.footer.statusline;
        let mut terminal = Terminal::new(TestBackend::new(width, area.height)).unwrap();
        terminal
            .draw(|frame| crate::app::frame::draw(frame, &app))
            .unwrap();
        let buffer = terminal.backend().buffer();
        let row: String = (0..width).map(|x| buffer[(x, line.y)].symbol()).collect();
        assert!(row.contains("main"), "{row}");
        assert!(row.contains("[Dashboard]"), "{row}");
        if show_memory {
            assert!(
                row.contains("/work/ash") && row.contains("1 change"),
                "{row}"
            );
        }
        assert_eq!(row.contains("mem"), show_memory, "{row}");
        assert_eq!(
            super::visible_process_resources(&app, line).is_some(),
            show_memory
        );
    }
}

#[test]
fn shrinking_the_terminal_does_not_activate_the_hidden_statusline_action() {
    let mut app = app_with_branch();
    let wide = Rect::new(0, 0, 100, 20);
    let narrow = Rect::new(0, 0, 20, 20);
    app.handle_key_in_area(KeyEvent::new(KeyCode::F(6), KeyModifiers::NONE), wide);
    assert_eq!(
        app.fullscreen.statusline.selected(),
        Some(super::Target::Dashboard)
    );
    let area = super::super::layout(&app, narrow).session.footer.statusline;
    assert!(!super::keyboard_targets(&app, area).contains(&super::Target::Dashboard));
    assert_eq!(
        app.handle_key_in_area(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE), narrow),
        None
    );
    assert!(app.session_manager_view().is_none());
    assert_eq!(
        app.fullscreen.statusline.selected(),
        Some(super::Target::Branch)
    );
}

#[test]
fn plain_glyph_set_updates_the_statusline_and_its_hit_targets() {
    let mut app = app_with_branch();
    let mut settings = crate::config::TerminalSettings::default();
    settings.set_glyph_set(crate::config::GlyphSet::Plain);
    app.update(crate::config::Event::SettingsReceived(settings));

    let mut terminal = Terminal::new(TestBackend::new(80, 20)).unwrap();
    terminal
        .draw(|frame| crate::app::frame::draw(frame, &app))
        .unwrap();
    let statusline = super::super::layout(&app, terminal.backend().buffer().area)
        .session
        .footer
        .statusline;
    let text = terminal
        .backend()
        .buffer()
        .content
        .chunks(80)
        .map(|row| row.iter().map(|cell| cell.symbol()).collect::<String>())
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        text.lines()
            .nth(usize::from(statusline.y))
            .unwrap()
            .starts_with("  git main /work/ash")
    );
    crate::tui_assert_snapshot!(app = &app; "workspace_statusline_plain_marker", text);

    let statusline = super::super::layout(&app, Rect::new(0, 0, 80, 20))
        .session
        .footer
        .statusline;
    assert_eq!(
        super::target_at(&app, statusline, Position::new(2, statusline.y)),
        Some(super::Target::Branch)
    );
    assert_eq!(
        super::target_at(&app, statusline, Position::new(11, statusline.y)),
        Some(super::Target::Workspace)
    );
}

#[test]
fn every_statusline_action_has_its_own_hit_target_and_activation() {
    let area = Rect::new(0, 0, 100, 20);
    let positions = |app: &App| {
        let statusline = super::super::layout(app, area).session.footer.statusline;
        (0..area.width)
            .filter_map(|column| {
                let position = Position::new(column, statusline.y);
                super::target_at(app, statusline, position).map(|target| (target, position))
            })
            .fold(std::collections::BTreeMap::new(), |mut positions, pair| {
                positions.entry(pair.0).or_insert(pair.1);
                positions
            })
    };
    let app = app_with_branch();
    let targets = positions(&app);
    for target in [
        super::Target::Branch,
        super::Target::Workspace,
        super::Target::Context,
        super::Target::Dashboard,
    ] {
        assert!(targets.contains_key(&target), "missing {target:?}");
    }

    let activate = |target| {
        let mut app = app_with_branch();
        let position = positions(&app)[&target];
        let command =
            super::super::pointer::activate_pointer_item(&mut app, area, position.x, position.y);
        (app, command)
    };
    assert!(matches!(
        activate(super::Target::Branch).1,
        Some(AppCommand::Git(crate::git::Command::OpenPicker))
    ));
    assert!(matches!(
        activate(super::Target::Workspace).1,
        Some(AppCommand::Projects(crate::projects::Command::OpenRoots))
    ));
    assert!(matches!(
        activate(super::Target::Context).1,
        Some(AppCommand::Usage(crate::usage::Command::Open))
    ));
    let (app, command) = activate(super::Target::Dashboard);
    assert!(command.is_none());
    assert!(app.session_manager_view().is_some());
}

#[test]
fn clicking_dashboard_twice_returns_to_the_active_session() {
    let mut app = app_with_branch();
    app.update(crate::thread::Event::ContextChanged {
        session_id: ash_protocol::SessionId::new("current").unwrap(),
        thread_id: ash_protocol::ThreadId::new("current").unwrap(),
    });
    let area = Rect::new(0, 0, 100, 20);
    let statusline = super::super::layout(&app, area).session.footer.statusline;
    let position = (0..area.width)
        .map(|column| Position::new(column, statusline.y))
        .find(|position| {
            super::target_at(&app, statusline, *position) == Some(super::Target::Dashboard)
        })
        .unwrap();

    app.fullscreen.focus_statusline(super::Target::Dashboard);
    assert_eq!(
        super::super::pointer::activate_pointer_item(&mut app, area, position.x, position.y),
        None
    );
    assert!(app.session_manager_view().is_some());
    assert!(app.session_manager_focused());
    assert!(app.session_manager_hint().text().ends_with("Esc to return"));

    app.fullscreen.focus_statusline(super::Target::Dashboard);
    assert_eq!(
        super::super::pointer::activate_pointer_item(&mut app, area, position.x, position.y),
        None
    );
    assert!(app.session_manager_view().is_none());
    assert!(app.chat_input_focused());
    assert_eq!(
        app.sessions.active_session_id().unwrap().as_str(),
        "current"
    );
}

#[test]
fn keyboard_focus_reaches_statusline_and_context_uses_the_existing_progress_bar() {
    use ash_app_server_protocol::protocol::config::ModelRefDto;
    use ash_protocol::ModelContextUsage;
    use ash_protocol::ModelContextUsageSource;
    let mut app = app_with_branch();
    let selected = ModelRefDto {
        provider: "provider".into(),
        model: "model".into(),
    };
    app.chat_panel
        .status_line_mut()
        .apply_context_capacity(Some(&selected), Some(100));
    app.chat_panel.status_line_mut().apply_context_usage(Some((
        ash_protocol::ModelRef::new(
            ash_protocol::ProviderId::new("provider").unwrap(),
            ash_protocol::ModelId::new("model").unwrap(),
        ),
        ModelContextUsage {
            used_tokens: 40,
            source: ModelContextUsageSource::ProviderReported,
        },
    )));

    app.handle_key(KeyEvent::new(KeyCode::F(6), KeyModifiers::NONE));
    assert!(app.fullscreen.statusline_focused());
    assert_eq!(
        app.fullscreen.statusline.selected(),
        Some(super::Target::Dashboard)
    );
    app.handle_key(KeyEvent::new(KeyCode::Left, KeyModifiers::NONE));
    assert_eq!(
        app.fullscreen.statusline.selected(),
        Some(super::Target::Context)
    );

    let mut terminal = Terminal::new(TestBackend::new(100, 20)).unwrap();
    terminal
        .draw(|frame| crate::app::frame::draw(frame, &app))
        .unwrap();
    let statusline = super::super::layout(&app, terminal.backend().buffer().area)
        .session
        .footer
        .statusline;
    let offset = usize::from(statusline.y) * 100;
    let row = terminal.backend().buffer().content[offset..offset + 100]
        .iter()
        .map(|cell| cell.symbol())
        .collect::<String>();
    assert!(row.contains("[████░░░░░░ 40%] [Dashboard]"));
    let statusline = super::super::layout(&app, Rect::new(0, 0, 100, 20))
        .session
        .footer
        .statusline;
    let context_position = (0..100)
        .map(|column| Position::new(column, statusline.y))
        .find(|position| {
            super::target_at(&app, statusline, *position) == Some(super::Target::Context)
        })
        .unwrap();
    let context_cell = &terminal.backend().buffer()[(context_position.x, context_position.y)];
    assert_eq!(context_cell.bg, app.render_context().background());
    assert!(context_cell.modifier.contains(Modifier::UNDERLINED));
    assert!(matches!(
        app.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE)),
        Some(AppCommand::Usage(crate::usage::Command::Open))
    ));
}

#[test]
fn hiding_a_focused_status_item_returns_to_input_and_removes_its_targets() {
    let mut app = app_with_branch();
    app.handle_key(KeyEvent::new(KeyCode::F(6), KeyModifiers::NONE));
    app.handle_key(KeyEvent::new(KeyCode::Left, KeyModifiers::NONE));
    assert_eq!(
        app.fullscreen.statusline.selected(),
        Some(super::Target::Context)
    );

    let mut settings = crate::status::StatusLineSettings::default();
    settings.set(crate::status::StatusLineItem::GitBranch, false);
    app.update(crate::status::Event::LineSettingsReceived(settings));
    assert!(app.fullscreen.input_focused());
    assert_eq!(app.fullscreen.statusline.selected(), None);
    for target in [super::Target::Branch, super::Target::Context] {
        let statusline = super::super::layout(&app, Rect::new(0, 0, 100, 20))
            .session
            .footer
            .statusline;
        assert!(!super::keyboard_targets(&app, statusline).contains(&target));
        assert!(!(0..100).any(|x| super::target_at(
            &app,
            statusline,
            Position::new(x, statusline.y)
        ) == Some(target)));
    }
    assert_eq!(app.status_line().branch_label(), Some("main"));
    app.insert_text("still editing");
    assert_eq!(app.input(), "still editing");
}

#[test]
fn statusline_hovers_underline_only_the_target_without_background_or_keyboard_selection() {
    let area = Rect::new(0, 0, 100, 20);
    let mut identity_hover_style = None;
    for target in [
        super::Target::Branch,
        super::Target::Workspace,
        super::Target::Context,
        super::Target::Dashboard,
    ] {
        let mut app = app_with_branch();
        let statusline = super::super::layout(&app, area).session.footer.statusline;
        let position = (0..area.width)
            .map(|column| Position::new(column, statusline.y))
            .find(|position| super::target_at(&app, statusline, *position) == Some(target))
            .unwrap();
        app.fullscreen.pointer.update_hover(Some(
            super::super::pointer::PointerTarget::StatusLine(target),
        ));
        let mut terminal = Terminal::new(TestBackend::new(100, 20)).unwrap();
        terminal
            .draw(|frame| crate::app::frame::draw(frame, &app))
            .unwrap();
        let text_position = |target, position: Position| {
            if target == super::Target::Branch {
                Position::new(
                    position.x + app.status_line().branch_marker().width() as u16 + 1,
                    position.y,
                )
            } else {
                position
            }
        };
        let label_position = text_position(target, position);
        let cell = &terminal.backend().buffer()[(label_position.x, label_position.y)];
        if target != super::Target::Context {
            assert_eq!(cell.fg, app.render_context().hover_foreground());
        }
        assert!(cell.modifier.contains(Modifier::UNDERLINED));
        assert_eq!(
            cell.underline_color,
            app.render_context().hover_foreground()
        );
        assert_eq!(cell.bg, app.render_context().background());
        assert_eq!(app.fullscreen.statusline.selected(), None);
        if target == super::Target::Branch || target == super::Target::Workspace {
            let style = (cell.fg, cell.bg, cell.modifier);
            if let Some(previous) = identity_hover_style {
                assert_eq!(style, previous);
            } else {
                identity_hover_style = Some(style);
            }
            if target == super::Target::Branch {
                for column in position.x..label_position.x {
                    assert!(
                        !terminal.backend().buffer()[(column, position.y)]
                            .modifier
                            .contains(Modifier::UNDERLINED)
                    );
                }
            }
            let other = if target == super::Target::Branch {
                super::Target::Workspace
            } else {
                super::Target::Branch
            };
            let other_position = (0..area.width)
                .map(|column| Position::new(column, statusline.y))
                .find(|position| super::target_at(&app, statusline, *position) == Some(other))
                .unwrap();
            let other_position = text_position(other, other_position);
            let other_cell = &terminal.backend().buffer()[(other_position.x, other_position.y)];
            assert!(!other_cell.modifier.contains(Modifier::UNDERLINED));
        }
    }
}

#[test]
fn branch_and_workspace_keyboard_focus_keep_the_same_underline_color_as_hover() {
    let area = Rect::new(0, 0, 100, 20);
    for target in [super::Target::Branch, super::Target::Workspace] {
        let mut app = app_with_branch();
        app.fullscreen.focus_statusline(target);
        let statusline = super::super::layout(&app, area).session.footer.statusline;
        let position = (0..area.width)
            .map(|column| Position::new(column, statusline.y))
            .find(|position| super::target_at(&app, statusline, *position) == Some(target))
            .unwrap();
        let label_x = if target == super::Target::Branch {
            position.x + app.status_line().branch_marker().width() as u16 + 1
        } else {
            position.x
        };
        let mut terminal = Terminal::new(TestBackend::new(100, 20)).unwrap();
        terminal
            .draw(|frame| crate::app::frame::draw(frame, &app))
            .unwrap();
        let cell = &terminal.backend().buffer()[(label_x, position.y)];
        assert_eq!(cell.fg, app.render_context().focus());
        assert_eq!(
            cell.underline_color,
            app.render_context().hover_foreground()
        );
        assert!(cell.modifier.contains(Modifier::UNDERLINED));
    }
}

#[test]
fn workspace_mutations_are_not_pointer_targets_while_a_turn_is_starting() {
    let mut app = app_with_branch();
    app.insert_text("start work");
    assert!(matches!(
        app.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE)),
        Some(AppCommand::Thread(
            crate::thread::Command::SubmitTurn { .. }
        ))
    ));
    let area = Rect::new(0, 0, 100, 20);
    let statusline = super::super::layout(&app, area).session.footer.statusline;
    let visible = (0..area.width)
        .filter_map(|column| {
            super::target_at(&app, statusline, Position::new(column, statusline.y))
        })
        .collect::<std::collections::BTreeSet<_>>();
    assert!(!visible.contains(&super::Target::Branch));
    assert!(!visible.contains(&super::Target::Workspace));
    assert!(visible.contains(&super::Target::Context));
    assert!(visible.contains(&super::Target::Dashboard));
}

#[test]
fn workspace_path_truncates_with_ellipsis_when_exceeding_width() {
    let long_path = "/Volumes/1t/ash/very/deep/and/extremely/long/nested/directory/path/that/exceeds/terminal/width";
    let app = App::for_dir(std::path::Path::new(long_path));
    let mut terminal = Terminal::new(TestBackend::new(80, 20)).unwrap();
    terminal
        .draw(|frame| crate::app::frame::draw(frame, &app))
        .unwrap();
    let statusline = super::super::layout(&app, terminal.backend().buffer().area)
        .session
        .footer
        .statusline;
    let offset = usize::from(statusline.y) * 80;
    let row = terminal.backend().buffer().content[offset..offset + 80]
        .iter()
        .map(|cell| cell.symbol())
        .collect::<String>();
    assert!(row.contains("…/width"));
    assert!(!row.contains("[+]"));
    let area = Rect::new(0, 0, 80, 20);
    let statusline = super::super::layout(&app, area).session.footer.statusline;
    let workspace_pos = (0..80)
        .map(|col| Position::new(col, statusline.y))
        .find(|pos| super::target_at(&app, statusline, *pos) == Some(super::Target::Workspace));
    assert!(workspace_pos.is_some());
}

#[test]
fn dashboard_action_has_depth_contrast_on_hover_and_no_bold_on_press_or_selection() {
    let app = app_with_branch();
    let area = Rect::new(0, 0, 100, 20);
    let statusline = super::super::layout(&app, area).session.footer.statusline;
    let dashboard_pos = (0..area.width)
        .map(|col| Position::new(col, statusline.y))
        .find(|pos| super::target_at(&app, statusline, *pos) == Some(super::Target::Dashboard))
        .unwrap();

    let mut terminal = Terminal::new(TestBackend::new(100, 20)).unwrap();
    terminal
        .draw(|frame| crate::app::frame::draw(frame, &app))
        .unwrap();
    let cell = &terminal.backend().buffer()[(dashboard_pos.x, dashboard_pos.y)];
    assert_eq!(cell.fg, app.render_context().muted());
    assert!(!cell.modifier.contains(Modifier::BOLD));

    let mut hovered_app = app_with_branch();
    hovered_app.fullscreen.pointer.update_hover(Some(
        super::super::pointer::PointerTarget::StatusLine(super::Target::Dashboard),
    ));
    terminal
        .draw(|frame| crate::app::frame::draw(frame, &hovered_app))
        .unwrap();
    let hovered_cell = &terminal.backend().buffer()[(dashboard_pos.x, dashboard_pos.y)];
    assert_eq!(hovered_cell.fg, app.render_context().hover_foreground());
    assert_ne!(hovered_cell.fg, app.render_context().muted());
    assert!(!hovered_cell.modifier.contains(Modifier::BOLD));

    let mut pressed_app = app_with_branch();
    pressed_app.fullscreen.pointer.update_pressed(Some(
        super::super::pointer::PointerTarget::StatusLine(super::Target::Dashboard),
    ));
    terminal
        .draw(|frame| crate::app::frame::draw(frame, &pressed_app))
        .unwrap();
    let pressed_cell = &terminal.backend().buffer()[(dashboard_pos.x, dashboard_pos.y)];
    assert_eq!(pressed_cell.fg, app.render_context().pressed_foreground());
    assert!(!pressed_cell.modifier.contains(Modifier::BOLD));

    let mut selected_app = app_with_branch();
    selected_app
        .fullscreen
        .focus_statusline(super::Target::Dashboard);
    terminal
        .draw(|frame| crate::app::frame::draw(frame, &selected_app))
        .unwrap();
    let selected_cell = &terminal.backend().buffer()[(dashboard_pos.x, dashboard_pos.y)];
    assert_eq!(selected_cell.fg, app.render_context().focus());
    assert!(selected_cell.modifier.contains(Modifier::UNDERLINED));
    assert!(!selected_cell.modifier.contains(Modifier::BOLD));
}
