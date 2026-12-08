use crate::keymap::KeyEvent;
use crate::keymap::bindings;
use crate::nls::Language;
use crate::nls::Text;
use crate::thread::ThreadRequestKind;
use crate::thread::ThreadRequestResponse;
use crate::widgets::navigation::Navigation;
use ash_protocol::ActionApprovalCapability;
use ash_protocol::ActionApprovalCapabilityKind;
use ash_protocol::ActionApprovalCommand;
use ash_protocol::ActionApprovalDecision;
use ash_protocol::ActionApprovalRequest;
use ash_protocol::ActionApprovalResponse;
use ash_protocol::AgentResponse;
use ash_protocol::RequestId;
use ash_protocol::TurnId;
use crossterm::event::KeyCode;
use crossterm::event::KeyEventKind;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum ApprovalDecision {
    ApproveOnce,
    ApproveForSession,
    ApproveFileWriteForSession,
    ApproveCommandPrefixForSession,
    ApproveAndSaveRule,
    Decline,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct ApprovalSpec {
    pub(crate) title: String,
    pub(crate) reason: String,
    pub(crate) details: Vec<crate::nls::Text>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum ApprovalOutcome {
    Consumed,
    Respond(ApprovalDecision),
    Unhandled,
}

#[derive(Debug)]
pub(crate) struct Approval {
    turn_id: TurnId,
    request_id: RequestId,
    spec: ApprovalSpec,
    choices: Vec<ApprovalChoice>,
    selected: ApprovalDecision,
    submitting: bool,
    error: Option<String>,
}

#[derive(Debug)]
struct ApprovalChoice {
    decision: ApprovalDecision,
    label: &'static str,
    target: Option<String>,
}

impl Approval {
    pub(crate) fn open(
        turn_id: TurnId,
        request_id: RequestId,
        request: ActionApprovalRequest,
    ) -> Self {
        let mut file_writes = request
            .capabilities
            .iter()
            .filter(|capability| capability.kind == ActionApprovalCapabilityKind::FileWrite);
        let file = match (file_writes.next(), file_writes.next()) {
            (Some(write), None) => Some(write.scope.as_str()),
            _ => None,
        };
        let choices = [
            ApprovalDecision::ApproveOnce,
            ApprovalDecision::ApproveForSession,
            ApprovalDecision::ApproveFileWriteForSession,
            ApprovalDecision::ApproveCommandPrefixForSession,
            ApprovalDecision::ApproveAndSaveRule,
            ApprovalDecision::Decline,
        ]
        .into_iter()
        .filter(|decision| request.allowed_decisions.contains(&decision.protocol()))
        .map(|decision| decision.choice(file, request.session_command_prefix.as_ref()))
        .collect::<Vec<_>>();
        let mut details = Vec::new();
        if let Some(command) = request.command {
            details.push(crate::nls::Text::literal(format!(
                "{} {}",
                command.program,
                serde_json::to_string(&command.arguments).unwrap_or_default()
            )));
        }
        details.extend(request.capabilities.iter().map(capability_detail));
        let selected = choices
            .first()
            .map(|choice| choice.decision)
            .unwrap_or(ApprovalDecision::Decline);
        Self {
            turn_id,
            request_id,
            choices,
            spec: ApprovalSpec {
                title: "Approval required".into(),
                reason: request.reason,
                details,
            },
            selected,
            submitting: false,
            error: None,
        }
    }

    #[cfg(test)]
    pub(crate) fn new(spec: ApprovalSpec) -> Self {
        Self {
            turn_id: TurnId::new("test-turn").expect("the test Turn ID is valid"),
            request_id: RequestId::new("test-request").expect("the test request ID is valid"),
            spec,
            choices: [ApprovalDecision::ApproveOnce, ApprovalDecision::Decline]
                .into_iter()
                .map(|decision| decision.choice(None, None))
                .collect(),
            selected: ApprovalDecision::ApproveOnce,
            submitting: false,
            error: None,
        }
    }

    pub(crate) fn matches_request(&self, turn_id: &TurnId, request_id: &RequestId) -> bool {
        &self.turn_id == turn_id && &self.request_id == request_id
    }

    pub(crate) fn request_id(&self) -> &RequestId {
        &self.request_id
    }

    pub(crate) fn response(&self, decision: ApprovalDecision) -> ThreadRequestResponse {
        let decision = decision.protocol();
        ThreadRequestResponse {
            kind: ThreadRequestKind::Approval,
            turn_id: self.turn_id.clone(),
            request_id: self.request_id.clone(),
            response: AgentResponse::Approval {
                response: ActionApprovalResponse { decision },
            },
        }
    }

    pub(crate) fn handle_key(&mut self, key: KeyEvent) -> ApprovalOutcome {
        if self.submitting {
            return ApprovalOutcome::Consumed;
        }
        if let Some(navigation) = Navigation::from_key(key) {
            let index = self
                .choices
                .iter()
                .position(|choice| choice.decision == self.selected)
                .unwrap_or_default();
            if !self.choices.is_empty() {
                self.selected =
                    self.choices[navigation.offset(index, self.choices.len() - 1, 1)].decision;
            }
            return ApprovalOutcome::Consumed;
        }
        if key.kind != KeyEventKind::Press {
            return ApprovalOutcome::Consumed;
        }
        match key.code {
            _ if bindings::APPROVE.matches(key) => {
                self.submitting = true;
                self.error = None;
                ApprovalOutcome::Respond(self.selected)
            }
            KeyCode::Esc => ApprovalOutcome::Consumed,
            _ => ApprovalOutcome::Unhandled,
        }
    }

    pub(crate) fn activate(&mut self, index: usize) -> ApprovalOutcome {
        let Some(choice) = self.choices.get(index) else {
            return ApprovalOutcome::Consumed;
        };
        self.selected = choice.decision;
        self.handle_key(KeyEvent::new(
            KeyCode::Enter,
            crossterm::event::KeyModifiers::NONE,
        ))
    }

    pub(crate) fn submission_failed(&mut self, error: String) {
        self.submitting = false;
        self.error = Some(error);
    }

    pub(crate) fn view(&self) -> ApprovalView<'_> {
        ApprovalView {
            title: &self.spec.title,
            reason: &self.spec.reason,
            details: &self.spec.details,
            selected: self.selected,
            choices: &self.choices,
            submitting: self.submitting,
            error: self.error.as_deref(),
        }
    }
}

impl ApprovalDecision {
    fn protocol(self) -> ActionApprovalDecision {
        match self {
            Self::ApproveOnce => ActionApprovalDecision::ApproveOnce,
            Self::ApproveForSession => ActionApprovalDecision::ApproveForSession,
            Self::ApproveFileWriteForSession => ActionApprovalDecision::ApproveFileWriteForSession,
            Self::ApproveCommandPrefixForSession => {
                ActionApprovalDecision::ApproveCommandPrefixForSession
            }
            Self::ApproveAndSaveRule => ActionApprovalDecision::ApproveAndSaveRule,
            Self::Decline => ActionApprovalDecision::Decline,
        }
    }
    fn choice(self, file: Option<&str>, prefix: Option<&ActionApprovalCommand>) -> ApprovalChoice {
        let (label, target) = match (self, file, prefix) {
            (Self::ApproveOnce, _, _) => ("Allow once", None),
            (Self::ApproveForSession, _, _) => {
                ("Don't ask again for this action this session", None)
            }
            (Self::ApproveFileWriteForSession, Some(file), _) => (
                "This session, allow edits to {0}",
                Some(if file.chars().any(char::is_control) {
                    format!("{file:?}")
                } else {
                    file.to_owned()
                }),
            ),
            (Self::ApproveFileWriteForSession, None, _) => {
                ("Allow edits to this file this session", None)
            }
            (Self::ApproveCommandPrefixForSession, _, Some(prefix)) => (
                "This session, allow commands starting with {0}",
                Some(
                    std::iter::once(&prefix.program)
                        .chain(&prefix.arguments)
                        .map(|word| {
                            if word.is_empty()
                                || word.contains(['"', '\'', '\\'])
                                || word.chars().any(|c| c.is_whitespace() || c.is_control())
                            {
                                format!("{word:?}")
                            } else {
                                word.clone()
                            }
                        })
                        .collect::<Vec<_>>()
                        .join(" "),
                ),
            ),
            (Self::ApproveCommandPrefixForSession, _, None) => {
                ("Allow this command prefix this session", None)
            }
            (Self::ApproveAndSaveRule, _, _) => {
                ("Don't ask again for this action in future sessions", None)
            }
            (Self::Decline, _, _) => ("Decline", None),
        };
        ApprovalChoice {
            decision: self,
            label,
            target,
        }
    }
}

impl ApprovalChoice {
    fn render_label(&self, language: Language, width: usize) -> String {
        let Some(target) = &self.target else {
            return truncate_with_ellipsis(&crate::nls::localize(language, self.label), width);
        };
        let mut template = Text::template(self.label, vec![Text::literal("")]);
        template.localize(language);
        let target_width = width.saturating_sub(display_width(&template));
        let target = if self.decision == ApprovalDecision::ApproveFileWriteForSession
            && target_width > 1
            && display_width(target) > target_width
        {
            // Keep the filename visible when the absolute path cannot fit in the choice row.
            let mut first = target.len();
            let mut remaining = target_width - 1;
            for (index, glyph) in target.grapheme_indices(true).rev() {
                let cells = display_width(glyph);
                if cells > remaining {
                    break;
                }
                remaining -= cells;
                first = index;
            }
            format!("…{}", &target[first..])
        } else {
            truncate_with_ellipsis(target, target_width)
        };
        let mut label = Text::template(self.label, vec![Text::literal(target)]);
        label.localize(language);
        truncate_with_ellipsis(&label, width)
    }
}

fn capability_detail(capability: &ActionApprovalCapability) -> crate::nls::Text {
    crate::nls::Text::template(
        "{0}  ·  {1}",
        vec![
            capability_kind(capability.kind).into(),
            crate::nls::Text::literal(capability.scope.clone()),
        ],
    )
}

fn capability_kind(kind: ActionApprovalCapabilityKind) -> &'static str {
    match kind {
        ActionApprovalCapabilityKind::FileRead => "File read",
        ActionApprovalCapabilityKind::FileWrite => "File write",
        ActionApprovalCapabilityKind::ProcessSpawn => "Process spawn",
        ActionApprovalCapabilityKind::Network => "Network",
        ActionApprovalCapabilityKind::CredentialUse => "Credential use",
        ActionApprovalCapabilityKind::ExternalMutation => "External mutation",
        ActionApprovalCapabilityKind::SystemConfiguration => "System configuration",
        ActionApprovalCapabilityKind::UserInterface => "User interface",
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct ApprovalView<'a> {
    pub(crate) title: &'a str,
    pub(crate) reason: &'a str,
    pub(crate) details: &'a [crate::nls::Text],
    pub(crate) selected: ApprovalDecision,
    choices: &'a [ApprovalChoice],
    pub(crate) submitting: bool,
    pub(crate) error: Option<&'a str>,
}

use crate::render::InteractionState;
use crate::render::InteractionTarget;
use crate::render::RenderContext;
use crate::render::display_width;
use crate::render::interaction_style;
use crate::render::selection_marker;
use crate::render::truncate_with_ellipsis;
use ratatui::Frame;
use ratatui::layout::Rect;
use ratatui::style::Modifier;
use ratatui::style::Style;
use ratatui::text::Line;
use ratatui::text::Span;
use ratatui::widgets::Block;
use ratatui::widgets::Borders;
use ratatui::widgets::Paragraph;
use unicode_segmentation::UnicodeSegmentation;

const MAX_DETAIL_ROWS: usize = 5;

pub(crate) fn desired_height(view: ApprovalView<'_>) -> u16 {
    let content_rows = 2usize
        .saturating_add(view.choices.len())
        .saturating_add(view.details.len().min(MAX_DETAIL_ROWS))
        .saturating_add(usize::from(view.error.is_some()));
    u16::try_from(content_rows.saturating_add(2)).unwrap_or(u16::MAX)
}

pub(crate) fn draw(
    frame: &mut Frame<'_>,
    area: Rect,
    view: ApprovalView<'_>,
    hovered: Option<usize>,
    pressed: Option<usize>,
    context: RenderContext<'_>,
) {
    let states = view
        .choices
        .iter()
        .enumerate()
        .map(|(index, choice)| {
            choice_state(index, view.selected == choice.decision, hovered, pressed)
        })
        .collect::<Vec<_>>();
    let mut lines = vec![Line::styled(
        view.reason,
        Style::default().add_modifier(Modifier::BOLD),
    )];
    lines.extend(view.details.iter().take(MAX_DETAIL_ROWS).map(|detail| {
        let mut detail = detail.clone();
        detail.localize(context.language());
        Line::styled(detail.to_string(), Style::default().fg(context.muted()))
    }));
    let choice_width = usize::from(area.width.saturating_sub(4));
    for (choice, state) in view.choices.iter().zip(&states) {
        lines.push(choice_line(
            choice.render_label(context.language(), choice_width),
            *state,
            context,
        ));
    }
    if view.submitting {
        lines.push(Line::styled(
            context.localize("Submitting…"),
            Style::default().fg(context.muted()),
        ));
    } else if let Some(error) = view.error {
        lines.push(Line::styled(error, Style::default().fg(context.danger())));
    }
    frame.render_widget(
        Paragraph::new(lines).block(
            Block::default()
                .title(context.localize(view.title))
                .borders(Borders::ALL)
                .style(Style::default().bg(context.background())),
        ),
        area,
    );
    for (index, state) in states.into_iter().enumerate() {
        let row = choice_row(area, view, index);
        if row < area.bottom().saturating_sub(1) {
            frame.buffer_mut().set_style(
                Rect::new(
                    area.x.saturating_add(1),
                    row,
                    area.width.saturating_sub(2),
                    1,
                ),
                interaction_style(context, state),
            );
        }
    }
}

pub(crate) fn choice_at(
    area: Rect,
    view: ApprovalView<'_>,
    position: ratatui::layout::Position,
) -> Option<usize> {
    if view.submitting {
        return None;
    }
    (0..view.choices.len()).find(|index| {
        Rect::new(
            area.x.saturating_add(1),
            choice_row(area, view, *index),
            area.width.saturating_sub(2),
            1,
        )
        .contains(position)
    })
}

fn choice_row(area: Rect, view: ApprovalView<'_>, index: usize) -> u16 {
    area.y
        .saturating_add(2)
        .saturating_add(view.details.len().min(MAX_DETAIL_ROWS) as u16)
        .saturating_add(index as u16)
}

fn choice_line(
    label: String,
    state: InteractionState,
    context: RenderContext<'_>,
) -> Line<'static> {
    let marker = selection_marker(state.selected);
    let style = interaction_style(context, state);
    Line::from(vec![
        Span::styled(marker, style),
        Span::styled(label, style),
    ])
}

fn choice_state(
    index: usize,
    selected: bool,
    hovered: Option<usize>,
    pressed: Option<usize>,
) -> InteractionState {
    InteractionState {
        target: InteractionTarget::Rest,
        selected,
        hovered: hovered == Some(index),
        pressed: pressed == Some(index),
    }
}

#[cfg(test)]
#[path = "approval_tests.rs"]
mod tests;
