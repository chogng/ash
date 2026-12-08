use crate::app::App;
use crate::app::chat_view::Content;
use crate::app::chat_view::MIN_TRANSCRIPT_ROWS;
use crate::app::chat_view::Presentation;
use crate::app::chat_view::SessionAreas;
use crate::app::chat_view::session_areas;
use crate::app::command_panel::CommandPanel;
use crate::thread::composer as chat_input;
use ratatui::layout::Rect;

pub(in crate::app) fn layout(app: &App, terminal_area: Rect) -> Layout {
    let (announcement, page) = crate::app::announcement::split(app, terminal_area);
    let chat = diff_sidebar(app, terminal_area).map_or(page, |sidebar| Rect {
        width: sidebar.x.saturating_sub(page.x).saturating_sub(1),
        ..page
    });
    let mut areas = page_layout(app, chat, terminal_area);
    areas.announcement = announcement;
    if super::modal::is_open(app) {
        areas.session.footer.hintline = modal_hintline(app, terminal_area);
    }
    areas
}

/// Keep room for both the conversation and source lines. Smaller terminals use the regular panel.
pub(super) fn diff_sidebar(app: &App, area: Rect) -> Option<Rect> {
    const MIN_CHAT_COLUMNS: u16 = 50;
    const MIN_DIFF_COLUMNS: u16 = 49;
    if area.width < MIN_CHAT_COLUMNS + MIN_DIFF_COLUMNS + 1
        || app.overlay().is_some()
        || !matches!(app.command_panel(), Some(CommandPanel::Diff(_)))
    {
        return None;
    }
    let (_, page) = crate::app::announcement::split(app, area);
    let y = page.y;
    let height = modal_hintline(app, area).y.saturating_sub(y);
    if height < 10 {
        return None;
    }
    let width = (area.width.saturating_mul(2) / 5).clamp(MIN_DIFF_COLUMNS, 88);
    Some(Rect::new(area.right() - width, y, width, height))
}

/// The page reserves hints independently of modal chrome, including wrapped localized text.
pub(super) fn modal_hintline(app: &App, area: Rect) -> Rect {
    let available = Rect {
        height: area.height.saturating_sub(1),
        ..area
    };
    let height = crate::app::footer::modal_hint_lines(app, available).len() as u16;
    Rect::new(area.x, area.bottom() - height, area.width, height)
}

fn page_layout(app: &App, terminal_area: Rect, screen_area: Rect) -> Layout {
    if matches!(
        app.command_panel(),
        Some(crate::app::command_panel::CommandPanel::Effort(_))
    ) {
        let dock = super::modal::layout_for(app, screen_area);
        let tip_rows = u16::from(dock.surface.y > terminal_area.y);
        let tip_y = dock.surface.y.saturating_sub(tip_rows);
        return Layout {
            announcement: Rect::default(),
            input: Rect::default(),
            session: SessionAreas {
                transcript: Rect {
                    height: tip_y.saturating_sub(terminal_area.y),
                    ..terminal_area
                },
                tipline: Rect::new(terminal_area.x, tip_y, terminal_area.width, tip_rows),
                ..SessionAreas::default()
            },
        };
    }
    if app.session_manager_view().is_some() && app.session_preview().is_none() {
        return Layout {
            announcement: Rect::default(),
            input: Rect::default(),
            session: session_areas(terminal_area, 0, 0, 0, 0, 0, 0, 2, 0, 0),
        };
    }
    if app.issue_manager().is_some() {
        let footer_rows = terminal_area.height.min(2);
        return Layout {
            announcement: Rect::default(),
            input: Rect::default(),
            session: SessionAreas {
                transcript: Rect {
                    height: terminal_area.height.saturating_sub(footer_rows),
                    ..terminal_area
                },
                footer: crate::app::footer::Layout::new(Rect::new(
                    terminal_area.x,
                    terminal_area.bottom().saturating_sub(footer_rows),
                    terminal_area.width,
                    footer_rows,
                )),
                ..SessionAreas::default()
            },
        };
    }
    if app.session_preview().is_some() {
        let session = session_areas(terminal_area, 0, 0, 0, 0, 0, 1, 2, 0, MIN_TRANSCRIPT_ROWS);
        return Layout {
            announcement: Rect::default(),
            input: Rect::default(),
            session,
        };
    }
    let chat = crate::app::chat_view::layout(
        app,
        terminal_area,
        Presentation {
            chrome: chat_input::ChatInputChrome::Fullscreen,
            margin: 2,
            placeholder: Some("Build anything"),
            content: if app.fullscreen.home_visible() || app.session_manager_view().is_some() {
                Content::Navigation
            } else {
                Content::Conversation
            },
            footer_rows: 2,
            min_transcript_rows: MIN_TRANSCRIPT_ROWS,
        },
    );
    Layout {
        announcement: Rect::default(),
        session: chat.session,
        input: chat.input,
    }
}

pub(in crate::app) struct Layout {
    pub(in crate::app) announcement: Rect,
    pub(in crate::app) session: SessionAreas,
    pub(in crate::app) input: Rect,
}

impl Layout {
    pub(in crate::app) fn completion_area(&self) -> Rect {
        Rect {
            x: self.session.transcript.x,
            y: self.session.transcript.y,
            width: self.session.transcript.width,
            height: self.input.y.saturating_sub(self.session.transcript.y),
        }
    }
}
