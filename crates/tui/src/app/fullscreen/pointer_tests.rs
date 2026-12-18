use super::activate_pointer_item;
use super::handle_mouse;
use super::update_pointer_hover;
use crate::app::App;
use crate::app::AppCommand;
use crate::app::AppEvent;
use crate::app::frame;
use crate::app::fullscreen::pointer::PointerTarget;
use crate::keymap::KeyEvent;
use crate::sessions::Command as SessionCommand;
use crate::sessions::Event as SessionEvent;
use crate::terminal::MouseMode;
use crate::thread::Command as ThreadCommand;
use crate::thread::Event as ThreadEvent;
use crate::thread::composer::ChatComposerPointerTarget;
use crate::thread::composer::CompletionView;
use crate::thread::transcript::ChatHistoryPointerTarget;
use crate::thread::transcript::TranscriptScrollDirection;
use crate::widgets::list_selection::ListSelectionGroup;
use crate::widgets::list_selection::ListSelectionItem;
use crate::widgets::list_selection::ListSelectionModel;
use crate::widgets::search_box::SearchBoxModel;
use ash_protocol::Session;
use ash_protocol::SessionId;
use ash_protocol::SessionManagerInfo;
use ash_protocol::SessionStatus;
use ash_protocol::SessionThread;
use ash_protocol::ThreadId;
use ash_protocol::ThreadStatus;
use crossterm::event::KeyCode;
use crossterm::event::KeyModifiers;
use crossterm::event::MouseButton;
use crossterm::event::MouseEvent;
use crossterm::event::MouseEventKind;
use ratatui::layout::Rect;

#[test]
fn composer_footer_pointer_keeps_input_focus() {
    use ratatui::layout::Position;
    for (width, language) in [
        (80, crate::nls::Language::English),
        (24, crate::nls::Language::Chinese),
    ] {
        let mut app = App::new();
        let mut settings = crate::config::TerminalSettings::default();
        settings.set_language(language);
        app.update(crate::config::Event::SettingsReceived(settings));
        let area = Rect::new(0, 0, width, 20);
        let input = crate::app::fullscreen::layout(&app, area).input;
        let position = Position::new(input.right() - 2, input.bottom() - 1);
        assert_eq!(
            super::target_at(&app, area, position.x, position.y),
            Some(PointerTarget::Composer(ChatComposerPointerTarget::Input))
        );
        update_pointer_hover(&mut app, area, position.x, position.y);
        assert!(app.command_panel().is_none());
        activate_pointer_item(&mut app, area, position.x, position.y);
        assert!(app.command_panel().is_none());
        assert!(app.chat_input_focused());
    }
}

#[test]
fn clearing_fullscreen_cancels_the_drag_before_a_fresh_click_at_the_new_size() {
    let mut app = App::new();
    app.insert_text("/q");
    let old_area = Rect::new(0, 0, 80, 24);
    let old_row = crate::app::fullscreen::layout(&app, old_area).input.y - 1;
    let event = |kind, column, row| MouseEvent {
        kind,
        column,
        row,
        modifiers: KeyModifiers::NONE,
    };
    handle_mouse(&mut app, old_area, event(MouseEventKind::Moved, 2, old_row));
    handle_mouse(
        &mut app,
        old_area,
        event(MouseEventKind::Down(MouseButton::Left), 2, old_row),
    );
    assert!(app.fullscreen.pointer.pressed().is_some());
    handle_mouse(
        &mut app,
        old_area,
        event(MouseEventKind::Drag(MouseButton::Left), 8, old_row),
    );
    assert!(app.fullscreen.selection.range().is_some());

    // The terminal Resize event invalidates all full-screen interaction state.
    app.fullscreen.clear();
    let area = Rect::new(0, 0, 40, 12);
    assert!(matches!(
        handle_mouse(
            &mut app,
            area,
            event(MouseEventKind::Up(MouseButton::Left), 8, old_row),
        ),
        super::MouseAction::Selection(None)
    ));
    assert!(app.fullscreen.selection.range().is_none());
    assert!(app.fullscreen.pointer.hovered().is_none());
    assert!(app.fullscreen.pointer.pressed().is_none());
    assert_eq!(app.input(), "/q");

    let mut terminal =
        ratatui::Terminal::new(ratatui::backend::TestBackend::new(area.width, area.height))
            .unwrap();
    terminal.draw(|frame| frame::draw(frame, &app)).unwrap();
    let buffer = terminal.backend().buffer();
    assert!(
        buffer
            .content
            .iter()
            .all(|cell| { cell.bg != app.render_context().screen_selection_background() })
    );
    let text = buffer
        .content
        .chunks(usize::from(area.width))
        .map(|row| row.iter().map(|cell| cell.symbol()).collect::<String>())
        .collect::<Vec<_>>()
        .join("\n");
    crate::tui_assert_snapshot!(app = &app; "resized_completion_after_cancelled_selection", text);

    let row = crate::app::fullscreen::layout(&app, area).input.y - 1;
    assert_ne!(row, old_row);
    assert_eq!(
        super::target_at(&app, area, 2, row),
        Some(PointerTarget::Composer(
            ChatComposerPointerTarget::CompletionItem(0)
        ))
    );
    handle_mouse(
        &mut app,
        area,
        event(MouseEventKind::Down(MouseButton::Left), 2, row),
    );
    let super::MouseAction::Selection(Some(
        super::super::selection::ScreenSelectionOutcome::Click { position, count },
    )) = handle_mouse(
        &mut app,
        area,
        event(MouseEventKind::Up(MouseButton::Left), 2, row),
    )
    else {
        panic!("a fresh press and release must produce a click");
    };
    assert_eq!(count, super::super::selection::ClickCount::Single);
    assert_eq!(
        activate_pointer_item(&mut app, area, position.x, position.y),
        None
    );
    assert_eq!(app.input(), "/quit ");
}

#[test]
fn fullscreen_selection_copies_text_and_reports_the_clipboard_result() {
    for (name, result) in [
        ("fullscreen_selection_copied", Ok(())),
        (
            "fullscreen_selection_copy_failed",
            Err("clipboard unavailable".to_owned()),
        ),
    ] {
        let mut app = App::new();
        app.insert_text("copy me");
        let area = Rect::new(0, 0, 60, 16);
        let row = crate::app::fullscreen::layout(&app, area).input.y + 1;
        let mut terminal =
            ratatui::Terminal::new(ratatui::backend::TestBackend::new(area.width, area.height))
                .unwrap();
        terminal
            .draw(|frame| crate::app::frame::draw(frame, &app))
            .unwrap();
        let range = crate::terminal::text::ScreenSelectionRange::new(
            ratatui::layout::Position::new(4, row),
            ratatui::layout::Position::new(10, row),
        );
        let mut copied = None;
        super::super::selection::apply_screen_selection(
            &mut app,
            range,
            |range| crate::terminal::text::text_in_range(terminal.backend().buffer(), range),
            |text| {
                copied = Some(text.to_owned());
                result.clone()
            },
        );
        assert_eq!(copied.as_deref(), Some("copy me"));
        assert_eq!(app.fullscreen.selection.range(), Some(range));
        terminal
            .draw(|frame| crate::app::frame::draw(frame, &app))
            .unwrap();
        let buffer = terminal.backend().buffer();
        assert_eq!(
            buffer[(4, row)].bg,
            app.render_context().screen_selection_background()
        );
        let text = buffer
            .content
            .chunks(usize::from(area.width))
            .map(|row| row.iter().map(|cell| cell.symbol()).collect::<String>())
            .collect::<Vec<_>>()
            .join("\n");
        if result.is_ok() {
            assert!(text.contains("Copied 7 chars to clipboard"));
        } else {
            assert!(text.contains("clipboard unavailable"));
        }
        crate::tui_assert_snapshot!(app = &app; name, text);
    }
}

#[test]
fn input_click_moves_the_cursor_and_drag_selects_editable_text() {
    let mut app = App::new();
    app.insert_text("ab你cd");
    let area = Rect::new(0, 0, 60, 16);
    let row = crate::app::fullscreen::layout(&app, area).input.y + 1;
    let mouse = |kind, column| MouseEvent {
        kind,
        column,
        row,
        modifiers: KeyModifiers::NONE,
    };

    handle_mouse(
        &mut app,
        area,
        mouse(MouseEventKind::Down(MouseButton::Left), 5),
    );
    handle_mouse(
        &mut app,
        area,
        mouse(MouseEventKind::Up(MouseButton::Left), 5),
    );
    assert_eq!(app.input_state().cursor_display_width(), 1);
    assert_eq!(app.input_state().selection_range(), None);

    handle_mouse(
        &mut app,
        area,
        mouse(MouseEventKind::Down(MouseButton::Left), 5),
    );
    handle_mouse(
        &mut app,
        area,
        mouse(MouseEventKind::Drag(MouseButton::Left), 9),
    );
    let outcome = handle_mouse(
        &mut app,
        area,
        mouse(MouseEventKind::Up(MouseButton::Left), 9),
    );
    assert!(matches!(
        outcome,
        super::MouseAction::InputSelection(ref text) if text == "b你c"
    ));
    assert_eq!(app.input_state().selection_range(), Some(1..6));
    assert!(app.fullscreen.selection.range().is_none());

    let mut terminal =
        ratatui::Terminal::new(ratatui::backend::TestBackend::new(area.width, area.height))
            .unwrap();
    terminal.draw(|frame| frame::draw(frame, &app)).unwrap();
    let buffer = terminal.backend().buffer();
    assert_eq!(
        buffer[(5, row)].bg,
        app.render_context().selection_background()
    );
    assert_eq!(
        buffer[(6, row)].bg,
        app.render_context().selection_background()
    );
    assert_ne!(
        buffer[(4, row)].bg,
        app.render_context().selection_background()
    );
    assert_ne!(
        buffer[(9, row)].bg,
        app.render_context().selection_background()
    );
    let text = buffer
        .content
        .chunks(usize::from(area.width))
        .map(|row| row.iter().map(|cell| cell.symbol()).collect::<String>())
        .collect::<Vec<_>>()
        .join("\n");
    crate::tui_assert_snapshot!(app = &app; "input_pointer_selection", text);

    app.handle_paste("X".into());
    assert_eq!(app.input(), "aXd");
    assert_eq!(app.input_state().selection_range(), None);
}

#[test]
fn input_double_click_selects_a_word_and_triple_click_selects_the_line() {
    let mut app = App::new();
    app.insert_text("alpha beta");
    let area = Rect::new(0, 0, 60, 16);
    let input = crate::app::fullscreen::layout(&app, area).input;
    let row = input.y + 1;
    let column = (input.x..input.right())
        .find(|column| {
            super::chat_composer::cursor_at(
                input,
                app.input(),
                app.input_state().cursor_line(),
                app.input_state().cursor_display_width(),
                app.input_state().pointer_scroll_row(),
                ratatui::layout::Position::new(*column, row),
            )
            .byte
                == 8
        })
        .unwrap();
    let event = |kind| MouseEvent {
        kind,
        column,
        row,
        modifiers: KeyModifiers::NONE,
    };
    for click in 0..3 {
        handle_mouse(
            &mut app,
            area,
            event(MouseEventKind::Down(MouseButton::Left)),
        );
        let outcome = handle_mouse(&mut app, area, event(MouseEventKind::Up(MouseButton::Left)));
        match click {
            0 => assert!(matches!(outcome, super::MouseAction::Selection(None))),
            1 => assert!(
                matches!(outcome, super::MouseAction::InputSelection(ref text) if text == "beta")
            ),
            _ => assert!(
                matches!(outcome, super::MouseAction::InputSelection(ref text) if text == "alpha beta")
            ),
        }
    }
    assert_eq!(app.input_state().selection_range(), Some(0..10));
}

#[test]
fn input_double_click_uses_the_wide_glyph_under_the_pointer() {
    let mut app = App::new();
    app.insert_text("你!");
    let area = Rect::new(0, 0, 60, 16);
    let input = crate::app::fullscreen::layout(&app, area).input;
    let row = input.y + 1;
    let column = (input.x..input.right())
        .find(|column| {
            let hit = super::chat_composer::cursor_at(
                input,
                app.input(),
                app.input_state().cursor_line(),
                app.input_state().cursor_display_width(),
                app.input_state().pointer_scroll_row(),
                ratatui::layout::Position::new(*column, row),
            );
            hit.byte == "你".len() && hit.glyph_byte == Some(0)
        })
        .unwrap();
    let event = |kind| MouseEvent {
        kind,
        column,
        row,
        modifiers: KeyModifiers::NONE,
    };
    for click in 0..2 {
        handle_mouse(
            &mut app,
            area,
            event(MouseEventKind::Down(MouseButton::Left)),
        );
        let outcome = handle_mouse(&mut app, area, event(MouseEventKind::Up(MouseButton::Left)));
        if click == 1 {
            assert!(
                matches!(outcome, super::MouseAction::InputSelection(ref text) if text == "你")
            );
        }
    }
}

#[test]
fn input_key_between_clicks_starts_a_new_click_sequence() {
    let mut app = App::new();
    app.insert_text("alpha beta");
    let area = Rect::new(0, 0, 60, 16);
    let input = crate::app::fullscreen::layout(&app, area).input;
    let event = |kind| MouseEvent {
        kind,
        column: input.x + 6,
        row: input.y + 1,
        modifiers: KeyModifiers::NONE,
    };
    handle_mouse(
        &mut app,
        area,
        event(MouseEventKind::Down(MouseButton::Left)),
    );
    handle_mouse(&mut app, area, event(MouseEventKind::Up(MouseButton::Left)));
    app.handle_key(KeyEvent::new(KeyCode::Left, KeyModifiers::NONE));
    handle_mouse(
        &mut app,
        area,
        event(MouseEventKind::Down(MouseButton::Left)),
    );
    assert!(matches!(
        handle_mouse(&mut app, area, event(MouseEventKind::Up(MouseButton::Left))),
        super::MouseAction::Selection(None)
    ));
}

#[test]
fn dragging_in_a_scrolled_input_keeps_the_clicked_rows_in_place() {
    let mut app = App::new();
    app.insert_text("0\n1\n2\n3\n4\n5\n6\n7");
    let area = Rect::new(0, 0, 60, 24);
    let input = crate::app::fullscreen::layout(&app, area).input;
    let mouse = |kind, row| MouseEvent {
        kind,
        column: 4,
        row,
        modifiers: KeyModifiers::NONE,
    };

    handle_mouse(
        &mut app,
        area,
        mouse(MouseEventKind::Down(MouseButton::Left), input.y + 1),
    );
    assert_eq!(app.input_state().cursor_line(), 2);
    assert_eq!(app.input_state().pointer_scroll_row(), Some(2));
    handle_mouse(
        &mut app,
        area,
        mouse(MouseEventKind::Drag(MouseButton::Left), input.y + 2),
    );
    handle_mouse(
        &mut app,
        area,
        mouse(MouseEventKind::Up(MouseButton::Left), input.y + 2),
    );
    assert_eq!(app.input_state().selection_range(), Some(4..6));

    let mut terminal =
        ratatui::Terminal::new(ratatui::backend::TestBackend::new(area.width, area.height))
            .unwrap();
    terminal.draw(|frame| frame::draw(frame, &app)).unwrap();
    let buffer = terminal.backend().buffer();
    assert_eq!(buffer[(4, input.y + 1)].symbol(), "2");
    assert_eq!(buffer[(4, input.y + 2)].symbol(), "3");

    let mut settings = crate::config::TerminalSettings::default();
    settings.set_screen_mode(crate::terminal::ScreenMode::Inline);
    app.update(crate::config::Event::SettingsReceived(settings));
    assert_eq!(app.input_state().pointer_scroll_row(), None);
}

#[test]
fn input_focus_follows_clicks_and_clicking_modal_backdrop_closes_modal() {
    let mut app = App::new();
    app.insert_text("draft");
    let area = Rect::new(0, 0, 80, 24);
    let areas = crate::app::fullscreen::layout(&app, area);
    let input_position = ratatui::layout::Position::new(
        crate::thread::composer::content_area(areas.input).x,
        areas.input.y,
    );
    let page_position =
        ratatui::layout::Position::new(areas.session.transcript.x, areas.session.transcript.y);
    let mouse = |kind, position: ratatui::layout::Position| MouseEvent {
        kind,
        column: position.x,
        row: position.y,
        modifiers: KeyModifiers::NONE,
    };
    let input_border = |app: &App| {
        let mut terminal =
            ratatui::Terminal::new(ratatui::backend::TestBackend::new(area.width, area.height))
                .unwrap();
        terminal.draw(|frame| frame::draw(frame, app)).unwrap();
        terminal.backend().buffer()[input_position].fg
    };

    assert_eq!(
        super::target_at(&app, area, input_position.x, input_position.y),
        Some(PointerTarget::Composer(ChatComposerPointerTarget::Input))
    );
    assert!(app.chat_input_focused());
    assert_eq!(input_border(&app), app.render_context().foreground());

    handle_mouse(
        &mut app,
        area,
        mouse(MouseEventKind::Down(MouseButton::Left), page_position),
    );
    handle_mouse(
        &mut app,
        area,
        mouse(MouseEventKind::Up(MouseButton::Left), page_position),
    );
    assert!(!app.chat_input_focused());
    assert_eq!(input_border(&app), app.render_context().foreground());
    app.handle_key(KeyEvent::new(KeyCode::Char('x'), KeyModifiers::NONE));
    app.handle_paste("ignored".into());
    assert_eq!(app.input(), "draft");

    handle_mouse(
        &mut app,
        area,
        mouse(MouseEventKind::Down(MouseButton::Left), input_position),
    );
    handle_mouse(
        &mut app,
        area,
        mouse(MouseEventKind::Up(MouseButton::Left), input_position),
    );
    assert!(app.chat_input_focused());
    assert_eq!(input_border(&app), app.render_context().foreground());

    app.update(AppEvent::HelpOpened(ListSelectionModel::new(
        "Help",
        vec![ListSelectionGroup::new(
            "Commands",
            vec![ListSelectionItem::new("Help")],
        )],
    )));
    assert!(!app.chat_input_focused());
    let modal = super::super::modal::layout_for(&app, area).surface;
    let outside = ratatui::layout::Position::new(area.x, area.y);
    assert!(!modal.contains(outside));
    handle_mouse(
        &mut app,
        area,
        mouse(MouseEventKind::Down(MouseButton::Left), outside),
    );
    handle_mouse(
        &mut app,
        area,
        mouse(MouseEventKind::Up(MouseButton::Left), outside),
    );
    assert!(app.command_panel().is_none());
    assert!(app.chat_input_focused());
}

#[test]
fn command_modals_capture_mouse_and_keep_keyboard_navigation() {
    let mut app = App::new();
    app.update(AppEvent::HelpOpened(
        ListSelectionModel::new(
            "Items",
            vec![
                ListSelectionGroup::new(
                    "First",
                    (0..40)
                        .map(|index| ListSelectionItem::new(format!("Item {index}")))
                        .collect(),
                ),
                ListSelectionGroup::new("Second", vec![ListSelectionItem::new("Other")]),
            ],
        )
        .with_search(SearchBoxModel::new("Search")),
    ));
    for area in [Rect::new(0, 0, 80, 24), Rect::new(0, 0, 12, 3)] {
        let surface = super::super::modal::layout_for(&app, area).surface;
        assert!(super::overlay_contains(
            &app,
            area,
            ratatui::layout::Position::new(surface.x, surface.y)
        ));
        let outside = ratatui::layout::Position::new(0, 0);
        if surface.contains(outside) {
            assert!(super::target_at(&app, area, 0, 0).is_none());
        } else {
            assert_eq!(
                super::target_at(&app, area, 0, 0),
                Some(PointerTarget::Modal(super::super::modal::Target::Backdrop))
            );
        }
        let selection = app.list_selection().unwrap();
        assert_eq!(selection.active_tab().label(), "First");
        assert_eq!(selection.selected_visible_index(), Some(0));
        assert_eq!(selection.query(), "");
    }
    app.handle_key(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE));
    assert_eq!(
        app.list_selection().unwrap().selected_visible_index(),
        Some(1)
    );
    app.handle_key(KeyEvent::new(KeyCode::Char('/'), KeyModifiers::NONE));
    app.handle_key(KeyEvent::new(KeyCode::Char('2'), KeyModifiers::NONE));
    assert_eq!(app.list_selection().unwrap().query(), "2");
    app.handle_key(KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE));
    app.handle_key(KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE));
    assert!(app.command_panel().is_none());
}

fn assert_base_pointer_targets(app: &mut App, area: Rect) {
    assert_eq!(app.mouse_mode(), MouseMode::TuiCapture);
    for row in area.y..area.bottom() {
        for column in area.x..area.right() {
            assert!(!super::overlay_contains(
                app,
                area,
                ratatui::layout::Position::new(column, row)
            ));
            match super::target_at(app, area, column, row) {
                Some(PointerTarget::StatusLine(_))
                | Some(PointerTarget::Composer(ChatComposerPointerTarget::Input)) => {}
                None => assert_eq!(activate_pointer_item(app, area, column, row), None),
                target => panic!("unexpected base pointer target: {target:?}"),
            }
        }
    }
}

fn assert_fullscreen_pointer_cleared(app: &App) {
    assert_eq!(app.mouse_mode(), MouseMode::TerminalSelection);
    assert!(app.fullscreen.pointer.hovered().is_none());
    assert!(app.fullscreen.pointer.pressed().is_none());
    assert!(app.fullscreen.selection.range().is_none());
}

#[test]
fn inline_mode_stops_fullscreen_pointer_targets_and_keeps_keyboard_navigation() {
    let mut app = App::new();
    app.insert_text("/q");
    let area = Rect::new(0, 0, 80, 24);
    let target = (0..area.height)
        .flat_map(|row| (0..area.width).map(move |column| (column, row)))
        .find(|(column, row)| {
            matches!(
                super::target_at(&app, area, *column, *row),
                Some(PointerTarget::Composer(_))
            )
        })
        .expect("completion is clickable");
    let mut settings = crate::config::TerminalSettings::default();
    settings.set_screen_mode(crate::terminal::ScreenMode::Inline);
    app.update(crate::config::Event::SettingsReceived(settings));
    assert_fullscreen_pointer_cleared(&mut app);
    assert_eq!(super::target_at(&app, area, target.0, target.1), None);
    assert_eq!(app.input(), "/q");
    assert_eq!(
        app.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE)),
        None
    );
    assert_eq!(app.input(), "/quit ");
    assert_eq!(
        app.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE)),
        Some(AppCommand::Quit)
    );

    let mut app = App::new();
    app.insert_text("/q");
    assert_eq!(
        activate_pointer_item(&mut app, area, target.0, target.1),
        None
    );
    assert_eq!(app.input(), "/quit ");
}

#[test]
fn detail_overlay_captures_only_its_surface_and_releases_mouse_on_close() {
    let mut app = App::new();
    let area = Rect::new(0, 0, 80, 24);
    let before = crate::app::fullscreen::layout(&app, area).session.composer;
    app.show_overlay(crate::widgets::detail_list::DetailList::new(
        "Output",
        vec![crate::widgets::detail_list::DetailListRow::new(
            "stdout", "details",
        )],
    ));
    assert_eq!(
        crate::app::fullscreen::layout(&app, area).session.composer,
        before
    );
    assert_eq!(app.mouse_mode(), MouseMode::TuiCapture);
    let surface = super::super::modal::layout_for(&app, area).surface;
    let close = super::super::modal::layout_for(&app, area).close;
    update_pointer_hover(&mut app, area, close.x, close.y);
    let mut terminal =
        ratatui::Terminal::new(ratatui::backend::TestBackend::new(area.width, area.height))
            .unwrap();
    terminal.draw(|frame| frame::draw(frame, &app)).unwrap();
    for column in close.x..close.right() {
        assert_eq!(
            terminal.backend().buffer()[(column, close.y)].bg,
            app.render_context().hover_background()
        );
    }
    for row in 0..area.height {
        for column in 0..area.width {
            let position = ratatui::layout::Position::new(column, row);
            assert_eq!(
                super::overlay_contains(&app, area, position),
                surface.contains(position)
            );
            if close.contains(position) {
                assert_eq!(
                    super::target_at(&app, area, column, row),
                    Some(PointerTarget::Modal(super::super::modal::Target::Close))
                );
            } else if surface.contains(position) {
                let expected = super::super::modal::layout_for(&app, area)
                    .content
                    .contains(position)
                    .then_some(PointerTarget::Modal(super::super::modal::Target::Text));
                assert_eq!(super::target_at(&app, area, column, row), expected);
            } else {
                let hintline = super::super::layout(&app, area).session.footer.hintline;
                assert_eq!(
                    super::target_at(&app, area, column, row),
                    (!hintline.contains(position))
                        .then_some(PointerTarget::Modal(super::super::modal::Target::Backdrop))
                );
            }
        }
    }
    let outside = ratatui::layout::Position::new(area.x, area.y);
    assert!(!surface.contains(outside));
    assert_eq!(
        activate_pointer_item(&mut app, area, outside.x, outside.y),
        None
    );
    assert!(app.overlay().is_none());
    assert_base_pointer_targets(&mut app, area);
}

#[test]
fn pointer_move_tracks_hover_without_changing_the_keyboard_completion() {
    let mut app = App::new();
    app.insert_text("/");
    let area = Rect::new(0, 0, 80, 20);
    let third_completion_row = crate::app::fullscreen::layout(&app, area).input.y - 4;

    update_pointer_hover(&mut app, area, 2, third_completion_row);
    assert!(
        matches!(app.completion(), Some(CompletionView::Slash(view)) if view.selected == Some(0))
    );
    assert!(matches!(
        app.fullscreen.pointer.hovered(),
        Some(PointerTarget::Composer(
            ChatComposerPointerTarget::CompletionItem(2)
        ))
    ));

    update_pointer_hover(&mut app, area, 1, third_completion_row);
    assert!(
        matches!(app.completion(), Some(CompletionView::Slash(view)) if view.selected == Some(0))
    );
    assert!(app.fullscreen.pointer.hovered().is_none());
}

#[test]
fn mouse_wheel_scrolls_the_slash_command_completion() {
    let mut app = App::new();
    app.insert_text("/");
    let area = Rect::new(0, 0, 80, 20);
    let popup_row = crate::app::fullscreen::layout(&app, area).input.y - 1;

    assert!(
        matches!(app.completion(), Some(CompletionView::Slash(view)) if view.selected == Some(0))
    );
    assert!(matches!(
        handle_mouse(
            &mut app,
            area,
            MouseEvent {
                kind: MouseEventKind::ScrollDown,
                column: 79,
                row: popup_row,
                modifiers: KeyModifiers::NONE,
            },
        ),
        super::MouseAction::Command(None)
    ));
    assert!(
        matches!(app.completion(), Some(CompletionView::Slash(view)) if view.selected == Some(1))
    );

    handle_mouse(
        &mut app,
        area,
        MouseEvent {
            kind: MouseEventKind::ScrollUp,
            column: 2,
            row: popup_row,
            modifiers: KeyModifiers::NONE,
        },
    );
    assert!(
        matches!(app.completion(), Some(CompletionView::Slash(view)) if view.selected == Some(0))
    );
}

#[test]
fn mouse_wheel_scrolls_modal_list_by_rows_without_moving_keyboard_focus() {
    use crate::widgets::list_selection::ListSelectionItemId;

    let mut app = App::new();
    let mut items = vec![ListSelectionItem::new("Subscriptions").as_section_divider()];
    items.extend((0..14).map(|index| {
        ListSelectionItem::new(format!("Provider {index}"))
            .with_id(ListSelectionItemId::new(index.to_string()))
    }));
    app.update(AppEvent::HelpOpened(ListSelectionModel::new(
        "Providers",
        vec![ListSelectionGroup::new("All", items)],
    )));
    let area = Rect::new(0, 0, 80, 24);
    let body = super::super::modal::body_area(
        app.command_panel().unwrap(),
        super::super::modal::layout_for(&app, area).content,
    );
    let selected = app
        .command_panel()
        .unwrap()
        .list_selection()
        .unwrap()
        .selected_visible_index();

    assert!(matches!(
        handle_mouse(
            &mut app,
            area,
            MouseEvent {
                kind: MouseEventKind::ScrollDown,
                column: body.x,
                row: body.y + 3,
                modifiers: KeyModifiers::NONE,
            },
        ),
        super::MouseAction::Selection(None)
    ));
    let selection = app.command_panel().unwrap().list_selection().unwrap();
    assert_eq!(selection.selected_visible_index(), selected);
    assert!(selection.items_focused());
    let first_item = (body.y..body.bottom()).find_map(|row| {
        match super::super::modal::target_at(
            &app,
            area,
            ratatui::layout::Position::new(body.x, row),
        ) {
            Some(super::super::modal::Target::Panel(
                crate::app::command_panel::CommandPanelPointerTarget::List(
                    crate::widgets::list_selection::ListSelectionPointerTarget::Item(id),
                ),
            )) => Some(id),
            _ => None,
        }
    });
    assert_eq!(first_item, Some(ListSelectionItemId::new("0")));

    let mut terminal = ratatui::Terminal::new(ratatui::backend::TestBackend::new(80, 24)).unwrap();
    terminal.draw(|frame| frame::draw(frame, &app)).unwrap();
    crate::tui_assert_snapshot!(
        app = &app;
        "modal_list_wheel_row_scroll",
        terminal.backend().to_string()
    );

    app.handle_key_in_area(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE), area);
    let selection = app.command_panel().unwrap().list_selection().unwrap();
    assert_eq!(selection.selected_visible_index(), Some(2));
}

#[test]
fn mouse_wheel_scrolls_config_providers_without_switching_tabs() {
    use crate::widgets::list_selection::ListSelectionItemId;

    let mut app = App::new();
    let mut providers = vec![ListSelectionItem::new("Subscriptions").as_section_divider()];
    providers.extend((0..14).map(|index| {
        ListSelectionItem::new(format!("Provider {index}"))
            .with_id(ListSelectionItemId::new(index.to_string()))
    }));
    app.update(crate::config::Event::EditorOpened(
        crate::config::ConfigChoices {
            language: crate::nls::Language::English,
            model: ListSelectionModel::new(
                "Config",
                vec![
                    ListSelectionGroup::new("General", vec![ListSelectionItem::new("Settings")]),
                    ListSelectionGroup::new("Providers", providers),
                ],
            )
            .with_search(SearchBoxModel::new("Search settings")),
            actions: Default::default(),
        },
    ));
    let area = Rect::new(0, 0, 80, 24);
    app.handle_key_in_area(KeyEvent::new(KeyCode::Tab, KeyModifiers::NONE), area);
    app.handle_key_in_area(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE), area);
    app.handle_key_in_area(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE), area);
    let selected = app
        .command_panel()
        .unwrap()
        .list_selection()
        .unwrap()
        .selected_item()
        .unwrap()
        .label()
        .to_owned();
    let body = super::super::modal::body_area(
        app.command_panel().unwrap(),
        super::super::modal::layout_for(&app, area).content,
    );
    handle_mouse(
        &mut app,
        area,
        MouseEvent {
            kind: MouseEventKind::ScrollDown,
            column: body.x,
            row: body.y + 4,
            modifiers: KeyModifiers::NONE,
        },
    );

    let selection = app.command_panel().unwrap().list_selection().unwrap();
    assert_eq!(selection.active_tab().label(), "Providers");
    assert_eq!(selection.selected_item().unwrap().label(), selected);
    assert!(selection.items_focused());
    assert!((body.y..body.bottom()).any(|row| {
        matches!(
            super::super::modal::target_at(
                &app,
                area,
                ratatui::layout::Position::new(body.x, row),
            ),
            Some(super::super::modal::Target::Panel(crate::app::command_panel::CommandPanelPointerTarget::List(
                crate::widgets::list_selection::ListSelectionPointerTarget::Item(id)
            ))) if id == ListSelectionItemId::new("0")
        )
    }));
}

#[test]
fn session_manager_items_hover_and_activate_without_changing_the_draft() {
    let mut app = App::new();
    let session_id = SessionId::new("pointer-session").unwrap();
    let thread_id = ThreadId::new("pointer-thread").unwrap();
    app.update(SessionEvent::CatalogReceived(vec![Session {
        access: ash_protocol::SessionAccess::Workspace,
        source: None,
        model: None,
        session_id: session_id.clone(),
        title: "Pointer session".into(),
        status: SessionStatus::Active,
        execution_target: None,
        manager: SessionManagerInfo::default(),
        threads: vec![SessionThread {
            origin: None,
            recap: None,
            manager: None,
            thread_id: thread_id.clone(),
            title: "Pointer thread".into(),
            created_at_unix_ms: 0,
            last_activity_at_unix_ms: Some(0),
            completed_turn_duration_ms: 0,
            active_turn_started_at_unix_ms: None,
            usage: Default::default(),
            parent_thread_id: None,
            forked_from_id: None,
            status: ThreadStatus::Active,
        }],
    }]));
    app.update(ThreadEvent::ContextChanged {
        session_id,
        thread_id,
    });
    let area = Rect::new(0, 0, 80, 24);
    app.show_conversation();
    app.insert_text("keep this draft");
    app.show_session_manager();
    let target = (0..area.height)
        .flat_map(|row| (0..area.width).map(move |column| (column, row)))
        .find(|(column, row)| {
            matches!(
                super::target_at(&app, area, *column, *row),
                Some(PointerTarget::SessionManager(
                    crate::sessions::SessionManagerTarget::Session(id)
                )) if id.as_str() == "pointer-session"
            )
        })
        .expect("the visible session row is pointer-addressable");
    update_pointer_hover(&mut app, area, target.0, target.1);
    assert!(matches!(
        app.fullscreen.pointer.hovered(),
        Some(PointerTarget::SessionManager(
            crate::sessions::SessionManagerTarget::Session(id)
        )) if id.as_str() == "pointer-session"
    ));
    assert!(app.session_manager_focused());
    assert!(app.session_preview().is_none());
    assert!(app.session_manager_view().is_some());
    assert_eq!(app.input(), "keep this draft");
    assert_eq!(
        activate_pointer_item(&mut app, area, target.0, target.1),
        None
    );
    assert_eq!(
        app.session_navigation()
            .manager()
            .selected_session()
            .unwrap()
            .as_str(),
        "pointer-session"
    );
    assert!(
        matches!(app.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE)),
        Some(AppCommand::Sessions(SessionCommand::Resume { session_id, .. })) if session_id == "pointer-session")
    );
    let mouse = |kind| MouseEvent {
        kind,
        column: target.0,
        row: target.1,
        modifiers: KeyModifiers::NONE,
    };
    handle_mouse(
        &mut app,
        area,
        mouse(MouseEventKind::Down(MouseButton::Left)),
    );
    assert!(matches!(
        handle_mouse(&mut app, area, mouse(MouseEventKind::Up(MouseButton::Left))),
        super::MouseAction::Command(None)
    ));
    handle_mouse(
        &mut app,
        area,
        mouse(MouseEventKind::Down(MouseButton::Left)),
    );
    assert!(
        matches!(handle_mouse(&mut app, area, mouse(MouseEventKind::Up(MouseButton::Left))), super::MouseAction::Command(Some(AppCommand::Sessions(SessionCommand::Resume { session_id, .. }))) if session_id == "pointer-session")
    );
    assert!(app.session_manager_focused());
    assert_eq!(app.input(), "keep this draft");
}

#[test]
fn mouse_wheel_scrolls_the_full_screen_transcript() {
    let mut app = App::new();
    for index in 0..12 {
        app.update(ThreadEvent::FailureReported(format!("failure {index}")));
    }
    let area = Rect::new(0, 0, 50, 16);
    let transcript = crate::app::fullscreen::layout(&app, area)
        .session
        .transcript;

    assert!(matches!(
        handle_mouse(
            &mut app,
            area,
            MouseEvent {
                kind: MouseEventKind::ScrollUp,
                column: transcript.x,
                row: transcript.y,
                modifiers: KeyModifiers::NONE,
            }
        ),
        super::MouseAction::Command(None)
    ));
    assert!(app.transcript_scroll().anchor().is_some());
    app.handle_key_in_area(KeyEvent::new(KeyCode::End, KeyModifiers::CONTROL), area);
    assert!(app.transcript_scroll().anchor().is_none());

    app.update(AppEvent::HelpOpened(ListSelectionModel::new(
        "Help",
        vec![ListSelectionGroup::new(
            "Commands",
            vec![ListSelectionItem::new("Help")],
        )],
    )));
    let panel = crate::app::fullscreen::layout(&app, area).session.composer;
    assert!(matches!(
        handle_mouse(
            &mut app,
            area,
            MouseEvent {
                kind: MouseEventKind::ScrollUp,
                column: panel.x,
                row: panel.y,
                modifiers: KeyModifiers::NONE,
            }
        ),
        super::MouseAction::Selection(None)
    ));
    assert!(app.transcript_scroll().anchor().is_none());
}

#[test]
fn fullscreen_handler_ignores_inline_wheel_input() {
    let mut app = App::new();
    for index in 0..12 {
        app.update(ThreadEvent::FailureReported(format!("failure {index}")));
    }
    let mut settings = crate::config::TerminalSettings::default();
    settings.set_screen_mode(crate::terminal::ScreenMode::Inline);
    app.update(crate::config::Event::SettingsReceived(settings));
    let area = Rect::new(0, 0, 50, 16);
    let transcript = crate::app::fullscreen::layout(&app, area)
        .session
        .transcript;

    assert!(matches!(
        handle_mouse(
            &mut app,
            area,
            MouseEvent {
                kind: MouseEventKind::ScrollUp,
                column: transcript.x,
                row: transcript.y,
                modifiers: KeyModifiers::NONE,
            }
        ),
        super::MouseAction::Selection(None)
    ));
    assert!(app.transcript_scroll().anchor().is_none());
    assert_fullscreen_pointer_cleared(&mut app);
}

#[test]
fn fullscreen_drag_over_blank_transcript_leaves_clipboard_and_screen_unchanged() {
    let mut app = App::new();
    let mut settings = crate::config::TerminalSettings::default();
    settings.set_language(crate::nls::Language::Chinese);
    app.update(crate::config::Event::SettingsReceived(settings));
    app.insert_text("draft");
    let area = Rect::new(0, 0, 50, 16);
    let event = |kind, column, row| MouseEvent {
        kind,
        column,
        row,
        modifiers: KeyModifiers::NONE,
    };
    let mut terminal =
        ratatui::Terminal::new(ratatui::backend::TestBackend::new(area.width, area.height))
            .unwrap();

    handle_mouse(
        &mut app,
        area,
        event(MouseEventKind::Down(MouseButton::Left), 2, 1),
    );
    handle_mouse(
        &mut app,
        area,
        event(MouseEventKind::Drag(MouseButton::Left), 8, 4),
    );
    terminal.draw(|frame| frame::draw(frame, &app)).unwrap();
    assert!(
        terminal
            .backend()
            .buffer()
            .content
            .iter()
            .all(|cell| { cell.bg != app.render_context().screen_selection_background() })
    );

    let super::MouseAction::Selection(Some(super::ScreenSelectionOutcome::Selection(range))) =
        handle_mouse(
            &mut app,
            area,
            event(MouseEventKind::Up(MouseButton::Left), 8, 4),
        )
    else {
        panic!("releasing a drag must resolve the selected text");
    };
    super::super::selection::apply_screen_selection(
        &mut app,
        range,
        |range| crate::terminal::text::text_in_range(terminal.backend().buffer(), range),
        |_| panic!("dragging over empty rows must not write to the clipboard"),
    );
    assert!(app.fullscreen.selection.range().is_none());
    assert!(app.fullscreen.pointer.hovered().is_none());
    assert!(app.fullscreen.pointer.pressed().is_none());

    terminal.draw(|frame| frame::draw(frame, &app)).unwrap();
    let text = terminal
        .backend()
        .buffer()
        .content
        .chunks(usize::from(area.width))
        .map(|row| {
            row.iter()
                .map(|cell| cell.symbol())
                .collect::<String>()
                .trim_end()
                .to_owned()
        })
        .collect::<Vec<_>>()
        .join("\n");
    crate::tui_assert_snapshot!(app = &app; "blank_transcript_after_drag", text);
}

#[test]
fn overlays_block_background_wheel_and_selection_until_dismissed() {
    for detail in [false, true] {
        let mut app = App::new();
        let area = Rect::new(0, 0, 80, 24);
        for index in 0..30 {
            app.update(ThreadEvent::FailureReported(format!("failure {index}")));
        }
        app.handle_key_in_area(KeyEvent::new(KeyCode::PageUp, KeyModifiers::NONE), area);
        let anchor = app.transcript_scroll().anchor().cloned();
        if detail {
            app.show_overlay(crate::widgets::detail_list::DetailList::new(
                "Output",
                vec![crate::widgets::detail_list::DetailListRow::new(
                    "stdout", "details",
                )],
            ));
        } else {
            app.insert_text("/q");
            assert!(app.completion_visible());
        }
        let transcript = crate::app::fullscreen::layout(&app, area)
            .session
            .transcript;
        let outside = (transcript.y..transcript.bottom())
            .map(|row| ratatui::layout::Position::new(transcript.x, row))
            .find(|position| !super::overlay_contains(&app, area, *position))
            .unwrap();
        for kind in [
            MouseEventKind::ScrollUp,
            MouseEventKind::ScrollDown,
            MouseEventKind::Down(MouseButton::Left),
            MouseEventKind::Drag(MouseButton::Left),
            MouseEventKind::Up(MouseButton::Left),
        ] {
            assert!(matches!(
                handle_mouse(
                    &mut app,
                    area,
                    MouseEvent {
                        kind,
                        column: outside.x,
                        row: outside.y,
                        modifiers: KeyModifiers::NONE,
                    }
                ),
                super::MouseAction::Selection(None)
            ));
            assert!(app.fullscreen.selection.range().is_none());
            if !detail || kind != MouseEventKind::Down(MouseButton::Left) {
                assert!(app.fullscreen.pointer.pressed().is_none());
            } else {
                assert_eq!(
                    app.fullscreen.pointer.pressed(),
                    Some(&PointerTarget::Modal(super::super::modal::Target::Backdrop))
                );
            }
            assert_eq!(app.transcript_scroll().anchor(), anchor.as_ref());
        }
        let inside = (0..area.height)
            .flat_map(|row| {
                (0..area.width).map(move |column| ratatui::layout::Position::new(column, row))
            })
            .find(|position| super::overlay_contains(&app, area, *position))
            .unwrap();
        handle_mouse(
            &mut app,
            area,
            MouseEvent {
                kind: MouseEventKind::Down(MouseButton::Left),
                column: inside.x,
                row: inside.y,
                modifiers: KeyModifiers::NONE,
            },
        );
        handle_mouse(
            &mut app,
            area,
            MouseEvent {
                kind: MouseEventKind::Drag(MouseButton::Left),
                column: outside.x,
                row: outside.y,
                modifiers: KeyModifiers::NONE,
            },
        );
        assert!(app.fullscreen.selection.range().is_none());
        assert!(matches!(
            handle_mouse(
                &mut app,
                area,
                MouseEvent {
                    kind: MouseEventKind::Up(MouseButton::Left),
                    column: inside.x,
                    row: inside.y,
                    modifiers: KeyModifiers::NONE
                }
            ),
            super::MouseAction::Selection(None)
        ));
        app.handle_key(KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE));
        handle_mouse(
            &mut app,
            area,
            MouseEvent {
                kind: MouseEventKind::ScrollDown,
                column: outside.x,
                row: outside.y,
                modifiers: KeyModifiers::NONE,
            },
        );
        assert_ne!(app.transcript_scroll().anchor(), anchor.as_ref());
    }
}

#[test]
fn detail_overlay_still_scrolls_its_own_content_with_the_mouse() {
    let mut app = App::new();
    let area = Rect::new(0, 0, 80, 24);
    app.show_overlay(crate::widgets::detail_list::DetailList::new(
        "Output",
        vec![crate::widgets::detail_list::DetailListRow::new(
            "stdout",
            (0..40)
                .map(|index| format!("line {index:02}"))
                .collect::<Vec<_>>()
                .join("\n"),
        )],
    ));
    let surface = super::super::modal::layout_for(&app, area).surface;
    let render = |app: &App| {
        let mut terminal =
            ratatui::Terminal::new(ratatui::backend::TestBackend::new(area.width, area.height))
                .unwrap();
        terminal.draw(|frame| frame::draw(frame, app)).unwrap();
        terminal.backend().to_string()
    };
    let before = render(&app);
    handle_mouse(
        &mut app,
        area,
        MouseEvent {
            kind: MouseEventKind::ScrollDown,
            column: surface.x,
            row: surface.y + 1,
            modifiers: KeyModifiers::NONE,
        },
    );
    assert_ne!(render(&app), before);
    assert!(app.transcript_scroll().anchor().is_none());
}

#[test]
fn issue_manager_blocks_background_transcript_scroll_and_clicks() {
    let mut app = App::new();
    let area = Rect::new(0, 0, 80, 24);
    for index in 0..30 {
        app.update(ThreadEvent::FailureReported(format!("failure {index}")));
    }
    app.handle_key_in_area(KeyEvent::new(KeyCode::PageUp, KeyModifiers::NONE), area);
    let anchor = app.transcript_scroll().anchor().cloned();
    assert!(anchor.is_some());
    app.insert_text("/issue");
    assert!(matches!(
        app.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE)),
        Some(AppCommand::Issues(_))
    ));
    assert!(app.issue_manager().is_some());
    let content = crate::app::fullscreen::layout(&app, area)
        .session
        .transcript;
    handle_mouse(
        &mut app,
        area,
        MouseEvent {
            kind: MouseEventKind::ScrollUp,
            column: content.x,
            row: content.y,
            modifiers: KeyModifiers::NONE,
        },
    );
    for column in content.x..content.right() {
        assert!(super::target_at(&app, area, column, content.bottom() - 1).is_none());
        activate_pointer_item(&mut app, area, column, content.bottom() - 1);
    }
    assert_eq!(app.transcript_scroll().anchor(), anchor.as_ref());
}

#[test]
fn jump_control_click_and_keyboard_restore_latest_without_changing_the_draft() {
    for width in [16, 50] {
        let mut app = App::new();
        for index in 0..12 {
            app.update(ThreadEvent::FailureReported(format!("failure {index}")));
        }
        app.insert_text("keep this draft");
        let area = Rect::new(0, 0, width, 16);
        app.handle_key_in_area(KeyEvent::new(KeyCode::PageUp, KeyModifiers::NONE), area);
        let transcript = crate::app::fullscreen::layout(&app, area)
            .session
            .transcript;
        let row = transcript.bottom() - 1;
        let columns = (0..width)
            .filter(|column| {
                super::target_at(&app, area, *column, row)
                    == Some(PointerTarget::Transcript(
                        ChatHistoryPointerTarget::JumpToBottom,
                    ))
            })
            .collect::<Vec<_>>();
        assert!(!columns.is_empty());
        for column in [columns[0], *columns.last().unwrap()] {
            app.handle_key_in_area(KeyEvent::new(KeyCode::PageUp, KeyModifiers::NONE), area);
            let event = |kind| MouseEvent {
                kind,
                column,
                row,
                modifiers: KeyModifiers::NONE,
            };
            handle_mouse(&mut app, area, event(MouseEventKind::Moved));
            assert_eq!(
                app.fullscreen.pointer.hovered(),
                Some(&PointerTarget::Transcript(
                    ChatHistoryPointerTarget::JumpToBottom
                ))
            );
            handle_mouse(
                &mut app,
                area,
                event(MouseEventKind::Down(MouseButton::Left)),
            );
            assert_eq!(
                app.fullscreen.pointer.pressed(),
                Some(&PointerTarget::Transcript(
                    ChatHistoryPointerTarget::JumpToBottom
                ))
            );
            let super::MouseAction::Selection(Some(
                crate::app::fullscreen::selection::ScreenSelectionOutcome::Click {
                    position, ..
                },
            )) = handle_mouse(&mut app, area, event(MouseEventKind::Up(MouseButton::Left)))
            else {
                panic!("expected a click");
            };
            activate_pointer_item(&mut app, area, position.x, position.y);
            assert!(app.transcript_scroll().anchor().is_none());
            assert!(super::target_at(&app, area, column, row).is_none());
            assert_eq!(app.input(), "keep this draft");
        }
        app.handle_key_in_area(KeyEvent::new(KeyCode::PageUp, KeyModifiers::NONE), area);
        let anchor = app.transcript_scroll().anchor().cloned();
        app.show_overlay(crate::widgets::detail_list::DetailList::new(
            "Output",
            vec![crate::widgets::detail_list::DetailListRow::new(
                "stdout", "details",
            )],
        ));
        activate_pointer_item(&mut app, area, columns[0], row);
        app.handle_key_in_area(KeyEvent::new(KeyCode::End, KeyModifiers::CONTROL), area);
        assert_eq!(app.transcript_scroll().anchor(), anchor.as_ref());
        app.handle_key(KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE));
        let mut settings = crate::config::TerminalSettings::default();
        settings.set_screen_mode(crate::terminal::ScreenMode::Inline);
        app.update(crate::config::Event::SettingsReceived(settings));
        assert!(app.transcript_scroll().anchor().is_none());
        app.handle_key_in_area(KeyEvent::new(KeyCode::PageUp, KeyModifiers::NONE), area);
        let inline_anchor = app.transcript_scroll().anchor().cloned();
        activate_pointer_item(&mut app, area, columns[0], row);
        assert_eq!(app.transcript_scroll().anchor(), inline_anchor.as_ref());
        assert!(app.transcript_scroll().anchor().is_some());
        app.handle_key_in_area(KeyEvent::new(KeyCode::End, KeyModifiers::CONTROL), area);
        assert!(app.transcript_scroll().anchor().is_none());
    }
}
#[test]
fn transcript_keyboard_navigation_still_requests_older_history() {
    let mut app = App::new();
    app.update(ThreadEvent::FailureReported("only loaded message".into()));
    let area = Rect::new(0, 0, 50, 16);

    assert_eq!(
        app.navigate_transcript(TranscriptScrollDirection::Up, area),
        Some(AppCommand::Thread(ThreadCommand::LoadOlderHistory))
    );
    assert!(app.transcript_scroll().anchor().is_some());
}

#[test]
fn switching_to_main_screen_during_a_drag_discards_the_pending_copy() {
    let mut app = App::new();
    app.insert_text("/");
    let area = Rect::new(0, 0, 80, 24);
    let row = crate::app::fullscreen::layout(&app, area).input.y - 1;
    let event = |kind, column| MouseEvent {
        kind,
        column,
        row,
        modifiers: KeyModifiers::NONE,
    };
    handle_mouse(&mut app, area, event(MouseEventKind::Moved, 2));
    handle_mouse(
        &mut app,
        area,
        event(MouseEventKind::Down(MouseButton::Left), 2),
    );
    assert!(app.fullscreen.pointer.hovered().is_some());
    assert!(app.fullscreen.pointer.pressed().is_some());
    handle_mouse(
        &mut app,
        area,
        event(MouseEventKind::Drag(MouseButton::Left), 8),
    );
    assert!(app.fullscreen.selection.range().is_some());
    let mut settings = crate::config::TerminalSettings::default();
    settings.set_screen_mode(crate::terminal::ScreenMode::Inline);
    app.update(crate::config::Event::SettingsReceived(settings));
    assert!(matches!(
        handle_mouse(
            &mut app,
            area,
            event(MouseEventKind::Up(MouseButton::Left), 8)
        ),
        super::MouseAction::Selection(None)
    ));
    assert_eq!(app.mouse_mode(), MouseMode::TerminalSelection);
    assert!(app.fullscreen.pointer.hovered().is_none());
    assert!(app.fullscreen.pointer.pressed().is_none());
    assert!(app.fullscreen.selection.range().is_none());
    assert_eq!(app.input(), "/");
}

use super::PointerInteraction;

#[test]
fn pointer_hover_is_transient_and_has_no_selection_side_effect() {
    let mut pointer = PointerInteraction::default();

    pointer.update_hover(Some("second"));
    assert_eq!(pointer.hovered(), Some(&"second"));
    pointer.update_pressed(Some("second"));
    assert_eq!(pointer.pressed(), Some(&"second"));

    pointer.cancel_click();
    assert_eq!(pointer.hovered(), Some(&"second"));
    assert_eq!(pointer.pressed(), None);
    pointer.clear();
    assert_eq!(pointer.pressed(), None);
}

#[test]
fn completed_clicks_pair_by_target_and_time_and_cancel_on_drag_or_missed_release() {
    use crate::widgets::list_selection::ListSelectionClick;
    use std::time::Duration;
    use std::time::Instant;
    let mut pointer = super::PointerInteraction::default();
    let start = Instant::now();
    for (target, millis, expected) in [
        (1, 0, ListSelectionClick::Single),
        (1, 501, ListSelectionClick::Single),
        (2, 550, ListSelectionClick::Single),
        (2, 600, ListSelectionClick::Double),
        (2, 650, ListSelectionClick::Single),
    ] {
        pointer.update_pressed(Some(target));
        assert_eq!(
            pointer.finish_click(Some(target), start + Duration::from_millis(millis)),
            Some(expected)
        );
    }
    pointer.update_pressed(Some(2));
    pointer.cancel_click();
    assert_eq!(
        pointer.finish_click(Some(2), start + Duration::from_millis(700)),
        None
    );
    pointer.update_pressed(Some(2));
    assert_eq!(
        pointer.finish_click(Some(2), start + Duration::from_millis(750)),
        Some(ListSelectionClick::Single)
    );
    pointer.update_pressed(Some(2));
    assert_eq!(
        pointer.finish_click(Some(3), start + Duration::from_millis(800)),
        None
    );
    pointer.update_pressed(Some(2));
    assert_eq!(
        pointer.finish_click(Some(2), start + Duration::from_millis(850)),
        Some(ListSelectionClick::Single)
    );
    pointer.clear();
    pointer.update_pressed(Some(2));
    assert_eq!(
        pointer.finish_click(Some(2), start + Duration::from_millis(900)),
        Some(ListSelectionClick::Single)
    );
}
