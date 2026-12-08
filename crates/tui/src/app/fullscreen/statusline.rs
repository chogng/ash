use crate::app::App;
use crate::render::RenderContext;
use crate::status::StatusLineItem;
use ratatui::Frame;
use ratatui::layout::Position;
use ratatui::layout::Rect;
use ratatui::style::Modifier;
use ratatui::style::Style;
use ratatui::text::Line;
use ratatui::text::Span;
use ratatui::widgets::Paragraph;
use unicode_width::UnicodeWidthStr;

const DASHBOARD: &str = "Dashboard";
const MIN_ENVIRONMENT_WIDTH: u16 = 14;

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(in crate::app) enum Target {
    Branch,
    Workspace,
    Context,
    Dashboard,
}

impl Target {
    pub(in crate::app) const fn label(self) -> &'static str {
        match self {
            Self::Branch => "Project branches",
            Self::Workspace => "Switch project folder",
            Self::Context => "Context usage",
            Self::Dashboard => "Dashboard",
        }
    }
}

#[derive(Debug, Default)]
pub(in crate::app) struct State {
    selected: Option<Target>,
}

impl State {
    pub(in crate::app) fn selected(&self) -> Option<Target> {
        self.selected
    }

    pub(super) fn select(&mut self, target: Target) {
        self.selected = Some(target);
    }

    pub(super) fn clear(&mut self) {
        self.selected = None;
    }
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
struct StatuslineLayout {
    branch: Rect,
    workspace: Rect,
    git_changes: Rect,
    summary: Rect,
    context: Rect,
    dashboard: Rect,
}

pub(in crate::app) fn draw(
    frame: &mut Frame<'_>,
    area: Rect,
    app: &App,
    context: RenderContext<'_>,
) {
    let areas = statusline_layout(area, app, context);

    if !areas.branch.is_empty()
        && let Some(branch) = app.status_line().branch_label()
    {
        let marker_prefix = format!("{} ", app.status_line().branch_marker());
        let text = crate::render::truncate_with_ellipsis(
            &format!("{marker_prefix}{branch}"),
            usize::from(areas.branch.width),
        );
        let (marker, branch) = if let Some(branch) = text.strip_prefix(&marker_prefix) {
            (marker_prefix.as_str(), branch)
        } else {
            (text.as_str(), "")
        };
        let style = Style::default()
            .fg(context.foreground())
            .patch(action_surface(
                app,
                Target::Branch,
                branch_enabled(app),
                context,
            ));
        // Only the branch name gets the link underline; the marker identifies the control.
        let line = Line::from(vec![
            Span::styled(marker, style.remove_modifier(Modifier::UNDERLINED)),
            Span::styled(branch, style),
        ]);
        frame.render_widget(Paragraph::new(line), areas.branch);
    }

    if !areas.workspace.is_empty() {
        let path = compact_directory(
            app.welcome().directory(),
            usize::from(areas.workspace.width),
        );
        frame.render_widget(
            Paragraph::new(path).style(Style::default().fg(context.muted()).patch(action_surface(
                app,
                Target::Workspace,
                workspace_enabled(app),
                context,
            ))),
            areas.workspace,
        );
    }

    if !areas.git_changes.is_empty() {
        let status = crate::status::git_changes_line(
            app.status_line(),
            usize::from(areas.git_changes.width),
            app.status_line_runtime(),
            context,
        );
        frame.render_widget(Paragraph::new(status), areas.git_changes);
    }

    if !areas.summary.is_empty() && crate::app::footer::chat_visible(app) {
        let line = crate::status::fullscreen_summary_line(
            usize::from(areas.summary.width),
            app.status_line(),
            app.status_line_runtime(),
            context,
        );
        frame.render_widget(Paragraph::new(line), areas.summary);
    }

    if !areas.context.is_empty() {
        let selected = app.fullscreen.statusline.selected() == Some(Target::Context);
        let hovered = app.fullscreen.pointer.hovered()
            == Some(&super::pointer::PointerTarget::StatusLine(Target::Context));
        let surface = action_surface(app, Target::Context, true, context);
        let line = crate::status::context_action_line(
            app.status_line(),
            selected || hovered,
            context,
            surface,
        );
        let line = if line.width() > usize::from(areas.context.width) {
            crate::status::context_action_line(app.status_line(), false, context, surface)
        } else {
            line
        };
        frame.render_widget(Paragraph::new(line), areas.context);
    }

    draw_action(
        frame,
        areas.dashboard,
        &format!("[{}]", context.localize(DASHBOARD)),
        app,
        Target::Dashboard,
        true,
        context,
    );
}

pub(in crate::app) fn visible_process_resources(
    app: &App,
    area: Rect,
) -> Option<ash_memory_diagnostics::ProcessResourceMetrics> {
    let area = statusline_layout(area, app, app.render_context()).summary;
    app.status_line()
        .fullscreen_summary_process_resources(usize::from(area.width), app.status_line_runtime())
}

fn draw_action(
    frame: &mut Frame<'_>,
    area: Rect,
    label: &str,
    app: &App,
    target: Target,
    enabled: bool,
    context: RenderContext<'_>,
) {
    if !area.is_empty() {
        frame.render_widget(
            Paragraph::new(label).style(
                Style::default()
                    .fg(context.muted())
                    .patch(action_surface(app, target, enabled, context)),
            ),
            area,
        );
    }
}

fn action_surface(app: &App, target: Target, enabled: bool, context: RenderContext<'_>) -> Style {
    let pointer = super::pointer::PointerTarget::StatusLine(target);
    let state = app.fullscreen.pointer.interaction_state(&pointer);
    if !enabled {
        return Style::default()
            .fg(context.disabled_foreground())
            .add_modifier(Modifier::DIM);
    }
    if state.pressed {
        return Style::default().fg(context.pressed_foreground());
    }
    if app.fullscreen.statusline.selected() == Some(target) {
        return Style::default()
            .fg(context.focus())
            .underline_color(context.hover_foreground())
            .add_modifier(Modifier::UNDERLINED);
    }
    if state.hovered {
        return Style::default()
            .fg(context.hover_foreground())
            .underline_color(context.hover_foreground())
            .add_modifier(Modifier::UNDERLINED);
    }
    Style::default()
}

pub(super) fn target_at(app: &App, area: Rect, position: Position) -> Option<Target> {
    visible_targets(app, area).find_map(|(target, area)| area.contains(position).then_some(target))
}

pub(super) fn keyboard_targets(app: &App, area: Rect) -> Vec<Target> {
    visible_targets(app, area)
        .map(|(target, _)| target)
        .collect()
}

fn visible_targets(app: &App, area: Rect) -> impl Iterator<Item = (Target, Rect)> + '_ {
    let areas = statusline_layout(area, app, app.render_context());
    [
        (Target::Branch, areas.branch),
        (Target::Workspace, areas.workspace),
        (Target::Context, areas.context),
        (Target::Dashboard, areas.dashboard),
    ]
    .into_iter()
    .filter(|(target, rect)| !rect.is_empty() && target_enabled(app, *target))
}

pub(super) fn target_enabled(app: &App, target: Target) -> bool {
    match target {
        Target::Branch => branch_enabled(app),
        Target::Workspace => workspace_enabled(app),
        Target::Context => context_enabled(app),
        Target::Dashboard => true,
    }
}

fn branch_enabled(app: &App) -> bool {
    app.workspace_mutation_available()
        && app.status_line().item_enabled(StatusLineItem::GitBranch)
        && app.status_line().branch_label().is_some()
}

fn context_enabled(app: &App) -> bool {
    app.status_line().item_enabled(StatusLineItem::Context)
}

fn workspace_enabled(app: &App) -> bool {
    app.workspace_mutation_available() && app.workspace_switch_available()
}

fn statusline_layout(area: Rect, app: &App, context: RenderContext<'_>) -> StatuslineLayout {
    let area = crate::render::horizontal_margin(area, 2);
    if area.is_empty() {
        return StatuslineLayout::default();
    }

    // Keep actions reachable before spending cells on resource metrics or a long path.
    let dashboard_width = (context.localize(DASHBOARD).width() + 2) as u16;
    let dashboard_width = if area.width >= 24 && dashboard_width <= area.width {
        dashboard_width
    } else {
        0
    };
    let dashboard = Rect::new(area.right() - dashboard_width, area.y, dashboard_width, 1);
    let context_end = dashboard.x.saturating_sub(u16::from(dashboard_width > 0));

    let context_width = if context_enabled(app) {
        let ratio =
            crate::status::context_action_line(app.status_line(), false, context, Style::default());
        let expanded =
            crate::status::context_action_line(app.status_line(), true, context, Style::default());
        let maximum = context_end
            .saturating_sub(area.x)
            .saturating_sub(MIN_ENVIRONMENT_WIDTH);
        let ratio = ratio.width() as u16;
        if ratio <= maximum {
            (expanded.width() as u16).max(ratio).min(maximum)
        } else {
            0
        }
    } else {
        0
    };
    let context_area = Rect::new(context_end - context_width, area.y, context_width, 1);
    let left_end = context_area.x.saturating_sub(u16::from(context_width > 0));
    let left_width = left_end.saturating_sub(area.x);
    let runtime = app.status_line_runtime();
    // Preserve space for branch and workspace navigation, then reserve room for the mode label.
    let permission_budget = if crate::app::footer::chat_visible(app) {
        app.status_line().permission_width(runtime).min(usize::from(
            left_width.saturating_sub(MIN_ENVIRONMENT_WIDTH + 1),
        )) as u16
    } else {
        0
    };
    let environment_width =
        left_width.saturating_sub(permission_budget + u16::from(permission_budget > 0));
    let git_budget = environment_width
        .saturating_sub(MIN_ENVIRONMENT_WIDTH)
        .min(24);
    let git_width = crate::status::git_changes_line(
        app.status_line(),
        usize::from(git_budget),
        runtime,
        context,
    )
    .width() as u16;
    let identity_width = environment_width.saturating_sub(git_width + u16::from(git_width > 0));

    let branch_width = if app.status_line().item_enabled(StatusLineItem::GitBranch) {
        app.status_line().branch_label().map_or(0, |label| {
            (label.width() as u16 + app.status_line().branch_marker().width() as u16 + 1)
                .min(identity_width / 2)
        })
    } else {
        0
    };
    let branch = Rect::new(area.x, area.y, branch_width, 1);
    let path_start = branch.right() + u16::from(branch_width > 0);
    let path_budget = identity_width.saturating_sub(path_start - area.x);
    let path_width =
        compact_directory(app.welcome().directory(), usize::from(path_budget)).width() as u16;
    let workspace = Rect::new(path_start, area.y, path_width, 1);

    let git_start = workspace.right() + u16::from(git_width > 0 && path_width > 0);
    let git_changes = Rect::new(git_start, area.y, git_width, 1);
    let summary_start = git_changes
        .right()
        .saturating_add(u16::from(git_changes.right() > area.x));
    let summary = Rect::new(
        summary_start,
        area.y,
        left_end.saturating_sub(summary_start),
        1,
    );

    StatuslineLayout {
        branch,
        workspace,
        git_changes,
        summary,
        context: context_area,
        dashboard,
    }
}

fn compact_directory(path: &str, width: usize) -> String {
    use crate::render::truncate_with_ellipsis;
    if path.width() <= width {
        return path.into();
    }
    // The workspace can live on another OS, so the local Path parser is not authoritative here.
    let path = path.trim_end_matches(['/', '\\']);
    let Some(index) = path.rfind(['/', '\\']) else {
        return truncate_with_ellipsis(path, width);
    };
    let shortened = format!("…{}", &path[index..]);
    if shortened.width() <= width {
        shortened
    } else {
        truncate_with_ellipsis(&path[index + 1..], width)
    }
}

#[cfg(test)]
#[path = "statusline_tests.rs"]
mod tests;
