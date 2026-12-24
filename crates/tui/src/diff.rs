//! Read-only review of the active Thread's recorded changes.

use crate::keymap::KeyEvent;
use crate::keymap::bindings;
use crate::nls;
use crate::nls::Language;
use crate::nls::Text;
use crate::render::RenderContext;
use crate::widgets::key_hint::KeyHints;
use crate::widgets::list_selection::ListSelection;
use crate::widgets::list_selection::ListSelectionGroup;
use crate::widgets::list_selection::ListSelectionItem;
use crate::widgets::list_selection::ListSelectionItemId;
use crate::widgets::list_selection::ListSelectionModel;
use crate::widgets::list_selection::ListSelectionOutcome;
use crate::widgets::list_selection::ListSelectionState;
use crate::widgets::navigation::Navigation;
use ash_app_server_client::AppServerClient;
use ash_app_server_client::ClientError;
use ash_app_server_client::JsonRpcTransport;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::turn_changes::TurnChangeFileKindDto;
use ash_app_server_protocol::protocol::turn_changes::TurnChangesListParams;
use ash_app_server_protocol::protocol::turn_changes::TurnChangesSummaryFileParams;
use ash_diff::DiffDocument;
use ash_diff::DiffOptions;
use ash_diff::DiffRowKind;
use ash_diff::InlineDiffMode;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use crossterm::event::KeyEventKind;
use ratatui::Frame;
use ratatui::layout::Rect;
use ratatui::style::Modifier;
use ratatui::style::Style;
use ratatui::text::Line;
use ratatui::widgets::Paragraph;
use ratatui::widgets::Wrap;
use std::collections::BTreeMap;
use std::ops::Range;

const TITLE: &str = "Diff";
const EMPTY: &str = "No recorded changes in this session.";

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Scope {
    pub(crate) session_id: SessionId,
    pub(crate) thread_id: ThreadId,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum Command {
    Load(Scope),
    Read {
        scope: Scope,
        revision: String,
        repository: String,
        path: String,
        request: u64,
    },
}

pub(crate) enum Event {
    Loaded(Result<Summary, String>),
    Read {
        request: u64,
        result: Result<DiffDocument, FileError>,
    },
}

pub(crate) struct Summary {
    revision: String,
    files: Vec<File>,
    warning: Option<String>,
}

#[derive(Clone, Debug)]
struct File {
    repository: String,
    path: String,
    previous_path: Option<String>,
    kind: &'static str,
    additions: u64,
    deletions: u64,
}

#[derive(Debug)]
pub(crate) enum FileError {
    Binary,
    Truncated,
    Stale,
    Unavailable(String),
}

pub(crate) async fn execute<T: JsonRpcTransport>(
    client: &mut AppServerClient<T>,
    command: Command,
) -> Event {
    match command {
        Command::Load(scope) => Event::Loaded(
            client
                .summarize_thread_changes(TurnChangesListParams {
                    session_id: scope.session_id,
                    thread_id: scope.thread_id,
                })
                .await
                .map(|result| Summary {
                    revision: result.revision,
                    warning: (!result.warnings.is_empty()).then(|| result.warnings.join(" · ")),
                    files: result
                        .repositories
                        .into_iter()
                        .flat_map(|repository| {
                            repository.files.into_iter().map(move |file| File {
                                repository: repository.repository_id.clone(),
                                path: file.path,
                                previous_path: file.previous_path,
                                kind: match file.kind {
                                    TurnChangeFileKindDto::Added => "Added",
                                    TurnChangeFileKindDto::Modified => "Modified",
                                    TurnChangeFileKindDto::Deleted => "Deleted",
                                    TurnChangeFileKindDto::Renamed => "Renamed",
                                    TurnChangeFileKindDto::TypeChanged => "Type changed",
                                },
                                additions: file.additions,
                                deletions: file.deletions,
                            })
                        })
                        .collect(),
                })
                .map_err(|error| error.to_string()),
        ),
        Command::Read {
            scope,
            revision,
            repository,
            path,
            request,
        } => {
            let result = client
                .read_thread_change_file(TurnChangesSummaryFileParams {
                    session_id: scope.session_id,
                    thread_id: scope.thread_id,
                    revision,
                    repository_id: repository,
                    path,
                })
                .await
                .map_err(|error| match &error {
                    ClientError::Server { message, .. }
                        if message
                            == &format!(
                                "{:?}",
                                AppServerErrorName::TurnChangesRevisionConflict
                            ) =>
                    {
                        FileError::Stale
                    }
                    _ => FileError::Unavailable(error.to_string()),
                })
                .and_then(|file| {
                    if file.binary {
                        return Err(FileError::Binary);
                    }
                    if file.truncated {
                        return Err(FileError::Truncated);
                    }
                    DiffDocument::with_options(
                        file.before.as_deref().unwrap_or_default(),
                        file.after.as_deref().unwrap_or_default(),
                        DiffOptions::default().with_inline(InlineDiffMode::Disabled),
                    )
                    .map_err(|error| FileError::Unavailable(error.to_string()))
                });
            Event::Read { request, result }
        }
    }
}

#[derive(Debug)]
pub(crate) enum Outcome {
    Consumed,
    Dismiss,
    Load(Command),
}

#[derive(Debug)]
pub(crate) struct Panel {
    scope: Option<Scope>,
    revision: Option<String>,
    files: ListSelection<File>,
    page: Page,
    next_request: u64,
    language: Language,
    detail_hints: KeyHints,
}

#[derive(Debug)]
enum Page {
    Files,
    LoadingFile { path: String, request: u64 },
    File { path: String, content: Content },
}

#[derive(Debug)]
enum Content {
    Diff(DiffView),
    Notice(Text),
}

impl Panel {
    pub(crate) fn new(scope: Option<Scope>) -> Self {
        let message = if scope.is_some() { "Loading…" } else { EMPTY };
        Self {
            scope,
            revision: None,
            files: file_picker(Vec::new(), message),
            page: Page::Files,
            next_request: 0,
            language: Language::English,
            detail_hints: KeyHints::new()
                .with_action("↑/↓", "scroll")
                .with_action("←/→", "scroll horizontally")
                .with_action("Enter", "toggle unchanged lines")
                .with_binding(bindings::ESC_RETURN),
        }
    }

    pub(crate) fn scope(&self) -> Option<&Scope> {
        self.scope.as_ref()
    }

    pub(crate) fn files(&self) -> Option<&ListSelectionState> {
        matches!(self.page, Page::Files).then(|| self.files.state())
    }

    pub(crate) fn files_mut(&mut self) -> Option<&mut ListSelectionState> {
        matches!(self.page, Page::Files).then(|| self.files.state_mut())
    }

    pub(crate) fn title(&self) -> &str {
        match &self.page {
            Page::Files => TITLE,
            Page::LoadingFile { path, .. } | Page::File { path, .. } => path,
        }
    }

    pub(crate) fn parent_title(&self) -> Option<&'static str> {
        self.files().is_none().then_some(TITLE)
    }

    pub(crate) fn localize(&mut self, language: Language) {
        self.language = language;
        self.files.state_mut().localize(language);
        if let Page::File {
            content: Content::Notice(notice),
            ..
        } = &mut self.page
        {
            notice.localize(language);
        }
    }

    pub(crate) fn key_hints(&self) -> &KeyHints {
        match &self.page {
            Page::Files => self.files.key_hints(),
            Page::File {
                content: Content::Diff(_),
                ..
            } => &self.detail_hints,
            Page::LoadingFile { .. }
            | Page::File {
                content: Content::Notice(_),
                ..
            } => &bindings::RETURN_HINTS,
        }
    }

    pub(crate) fn finish(&mut self, event: Event) {
        match event {
            Event::Loaded(Ok(summary)) => {
                self.revision = Some(summary.revision);
                self.files = file_picker(summary.files, EMPTY);
                self.files.state_mut().localize(self.language);
                if let Some(warning) = summary.warning {
                    self.files
                        .state_mut()
                        .set_message(Some(terminal_text(&warning)));
                }
            }
            Event::Loaded(Err(error)) => {
                self.files = file_picker(Vec::new(), "Could not load session changes.");
                self.files.state_mut().localize(self.language);
                self.files
                    .state_mut()
                    .set_message(Some(terminal_text(&error)));
            }
            Event::Read { request, result } => {
                let Page::LoadingFile {
                    path,
                    request: expected,
                } = &self.page
                else {
                    return;
                };
                if request != *expected {
                    return;
                }
                let content = match result {
                    Ok(document) if document.hunks().is_empty() => {
                        self.notice(Text::from("No text differences."))
                    }
                    Ok(document) => Content::Diff(DiffView::new(document)),
                    Err(FileError::Binary) => {
                        self.notice(Text::from("Binary file. No text diff is available."))
                    }
                    Err(FileError::Truncated) => {
                        self.notice(Text::from("File is too large to show a complete diff."))
                    }
                    Err(FileError::Stale) => {
                        self.notice(Text::from("The session changed. Reopen /diff to refresh."))
                    }
                    Err(FileError::Unavailable(error)) => self.notice(Text::template(
                        "Could not open the diff: {0}",
                        vec![Text::literal(terminal_text(&error))],
                    )),
                };
                self.page = Page::File {
                    path: path.clone(),
                    content,
                };
            }
        }
    }

    fn notice(&self, mut text: Text) -> Content {
        text.localize(self.language);
        Content::Notice(text)
    }

    pub(crate) fn back(&mut self) {
        self.page = Page::Files;
    }

    pub(crate) fn handle_key(&mut self, key: KeyEvent, area: Rect) -> Outcome {
        match &mut self.page {
            Page::Files => match self.files.handle_key(key) {
                ListSelectionOutcome::Activate(file) => {
                    let (Some(scope), Some(revision)) = (&self.scope, &self.revision) else {
                        return Outcome::Consumed;
                    };
                    self.next_request += 1;
                    let request = self.next_request;
                    self.page = Page::LoadingFile {
                        path: terminal_text(&file.path),
                        request,
                    };
                    Outcome::Load(Command::Read {
                        scope: scope.clone(),
                        revision: revision.clone(),
                        repository: file.repository,
                        path: file.path,
                        request,
                    })
                }
                ListSelectionOutcome::Dismiss => Outcome::Dismiss,
                ListSelectionOutcome::Adjust(_, _)
                | ListSelectionOutcome::Consumed
                | ListSelectionOutcome::FocusPrevious => Outcome::Consumed,
            },
            _ if key.kind == KeyEventKind::Press && bindings::CLOSE.matches(key) => {
                self.back();
                Outcome::Consumed
            }
            Page::File {
                content: Content::Diff(view),
                ..
            } => {
                view.handle_key(key, area);
                Outcome::Consumed
            }
            Page::LoadingFile { .. }
            | Page::File {
                content: Content::Notice(_),
                ..
            } => Outcome::Consumed,
        }
    }

    pub(crate) fn body_rows(&self) -> u16 {
        match &self.page {
            Page::File {
                content: Content::Diff(view),
                ..
            } => u16::try_from(view.rows.len()).unwrap_or(u16::MAX),
            _ => 3,
        }
    }

    pub(crate) fn draw(&self, frame: &mut Frame<'_>, area: Rect, context: RenderContext<'_>) {
        match &self.page {
            Page::Files => {}
            Page::LoadingFile { .. } => frame.render_widget(
                Paragraph::new(nls::localize(context.language(), "Loading…")),
                area,
            ),
            Page::File {
                content: Content::Notice(notice),
                ..
            } => {
                frame.render_widget(
                    Paragraph::new(notice.to_string()).wrap(Wrap { trim: false }),
                    area,
                );
            }
            Page::File {
                content: Content::Diff(view),
                ..
            } => view.draw(frame, area, context),
        }
    }
}

fn file_picker(files: Vec<File>, message: &str) -> ListSelection<File> {
    let multiple_repositories = files
        .first()
        .is_some_and(|first| files.iter().any(|file| file.repository != first.repository));
    let mut actions = BTreeMap::new();
    let items = files
        .into_iter()
        .enumerate()
        .map(|(index, file)| {
            let id = ListSelectionItemId::new(index.to_string());
            let mut label = terminal_text(&file.path);
            if let Some(previous) = &file.previous_path {
                label = format!("{} → {label}", terminal_text(previous));
            }
            if multiple_repositories {
                label = format!("{}: {label}", terminal_text(&file.repository));
            }
            let description = Text::template(
                "{0} · +{1} −{2}",
                vec![
                    Text::from(file.kind),
                    Text::literal(file.additions.to_string()),
                    Text::literal(file.deletions.to_string()),
                ],
            );
            actions.insert(id.clone(), file);
            ListSelectionItem::new(Text::literal(label))
                .with_description(description)
                .with_id(id)
        })
        .collect();
    let model = ListSelectionModel::new(TITLE, vec![ListSelectionGroup::new(TITLE, items)])
        .without_tab_bar()
        .with_activation(bindings::SESSION_OPEN)
        .with_empty_message(message);
    ListSelection::new(model, actions)
}

#[derive(Debug)]
struct DiffView {
    document: DiffDocument,
    rows: Vec<Row>,
    folds: Vec<Fold>,
    selected: usize,
    first: usize,
    horizontal: u16,
}

#[derive(Clone, Copy, Debug)]
enum Row {
    Old(usize),
    New(usize),
    Fold(usize),
}

#[derive(Debug)]
struct Fold {
    range: Range<usize>,
    expanded: bool,
}

impl DiffView {
    fn new(document: DiffDocument) -> Self {
        let mut end = 0;
        let mut folds = Vec::new();
        // The shared diff engine defines the three context lines around each hunk.
        for hunk in document.hunks() {
            if end < hunk.row_start() {
                folds.push(Fold {
                    range: end..hunk.row_start(),
                    expanded: false,
                });
            }
            end = hunk.row_end();
        }
        if end < document.rows().len() {
            folds.push(Fold {
                range: end..document.rows().len(),
                expanded: false,
            });
        }
        let mut view = Self {
            document,
            rows: Vec::new(),
            folds,
            selected: 0,
            first: 0,
            horizontal: 0,
        };
        view.rebuild_rows();
        view
    }

    fn rebuild_rows(&mut self) {
        self.rows.clear();
        let mut folds = self.folds.iter().enumerate().peekable();
        let mut index = 0;
        while index < self.document.rows().len() {
            if let Some((id, fold)) = folds.peek().filter(|(_, fold)| fold.range.start == index) {
                self.rows.push(Row::Fold(*id));
                if fold.expanded {
                    self.rows.extend(fold.range.clone().map(Row::New));
                }
                index = fold.range.end;
                folds.next();
                continue;
            }
            match self.document.rows()[index].kind() {
                DiffRowKind::Context | DiffRowKind::Added => self.rows.push(Row::New(index)),
                DiffRowKind::Removed => self.rows.push(Row::Old(index)),
                DiffRowKind::Modified => self.rows.extend([Row::Old(index), Row::New(index)]),
            }
            index += 1;
        }
    }

    fn first_visible(&self, height: usize) -> usize {
        self.first
            .min(self.selected)
            .max(
                self.selected
                    .saturating_add(1)
                    .saturating_sub(height.max(1)),
            )
            .min(self.rows.len().saturating_sub(height.max(1)))
    }

    fn handle_key(&mut self, key: KeyEvent, area: Rect) {
        if key.kind == KeyEventKind::Release {
            return;
        }
        if let Some(navigation) = Navigation::from_key(key) {
            self.selected = navigation.offset(
                self.selected,
                self.rows.len().saturating_sub(1),
                usize::from(area.height),
            );
        } else if bindings::ACCEPT.matches(key)
            && let Some(Row::Fold(id)) = self.rows.get(self.selected)
        {
            let fold = &mut self.folds[*id];
            fold.expanded = !fold.expanded;
            self.rebuild_rows();
        } else if bindings::LEFT.matches(key) {
            self.horizontal = self.horizontal.saturating_sub(8);
        } else if bindings::RIGHT.matches(key) {
            self.horizontal = self.horizontal.saturating_add(8);
        }
        self.first = self.first_visible(usize::from(area.height));
    }

    fn draw(&self, frame: &mut Frame<'_>, area: Rect, context: RenderContext<'_>) {
        let first = self.first_visible(usize::from(area.height));
        let digits = self
            .document
            .old_line_count()
            .max(self.document.new_line_count())
            .to_string()
            .len();
        let rows = self
            .rows
            .iter()
            .enumerate()
            .skip(first)
            .take(usize::from(area.height));
        for (index, row) in rows {
            let selected = index == self.selected;
            let (text, color) = match *row {
                Row::Fold(id) => {
                    let fold = &self.folds[id];
                    let mut label = Text::template(
                        if fold.expanded {
                            "Collapse {0} unchanged lines"
                        } else {
                            "Expand {0} unchanged lines"
                        },
                        vec![Text::literal(fold.range.len().to_string())],
                    );
                    label.localize(context.language());
                    (format!("  … {}", &*label), context.muted())
                }
                Row::Old(row) => {
                    let row = &self.document.rows()[row];
                    let line = terminal_text(row.old_text().unwrap_or_default());
                    let number = row.old_line().unwrap_or_default();
                    (
                        format!("{number:>digits$} {:digits$} - {line}", ""),
                        context.removed_marker(),
                    )
                }
                Row::New(row) => {
                    let row = &self.document.rows()[row];
                    let line = terminal_text(row.new_text().unwrap_or_default());
                    let number = row.new_line_number().unwrap_or_default();
                    if row.kind() == DiffRowKind::Context {
                        let old = row.old_line().unwrap_or_default();
                        (
                            format!("{old:>digits$} {number:>digits$}   {line}"),
                            context.muted(),
                        )
                    } else {
                        (
                            format!("{:digits$} {number:>digits$} + {line}", ""),
                            context.inserted_marker(),
                        )
                    }
                }
            };
            let mut style = Style::default().fg(color);
            if selected {
                style = style
                    .bg(context.selection_background())
                    .add_modifier(Modifier::BOLD);
            }
            let horizontal = if matches!(row, Row::Fold(_)) {
                0
            } else {
                self.horizontal
            };
            let focus = if selected { '›' } else { ' ' };
            let row_area = Rect::new(area.x, area.y + (index - first) as u16, area.width, 1);
            frame.render_widget(
                Paragraph::new(Line::styled(format!("{focus} {text}"), style))
                    .style(style)
                    .scroll((0, horizontal)),
                row_area,
            );
        }
    }
}

/// Terminal text must never carry control sequences from a file or path.
fn terminal_text(value: &str) -> String {
    let mut text = String::with_capacity(value.len());
    for character in value.chars() {
        match character {
            '\t' => text.push_str("    "),
            character if character.is_control() => text.push('�'),
            character => text.push(character),
        }
    }
    text
}
