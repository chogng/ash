//! Slash, mention, and Skill completion owned by `ChatInput`.

mod mention;
mod skill;
mod view;

use super::slash_commands::TuiSlashCommandAction;
use super::state::ChatInput;
use super::state::ChatInputItem;
use super::state::ChatInputOutcome;
use super::state::SlashCommandAvailability;
use crate::keymap::KeyEvent;
use ash_file_search::PathSearchSnapshot;
use ash_protocol::SkillRef;
use ash_slash_commands::SlashCommandCatalog;
use ash_slash_commands::SlashCommandDefinition;
use ash_slash_commands::SlashCommandInput;
use ash_slash_commands::SlashCommandInvocation;
use ash_slash_commands::SlashCommandOrigin;
use ash_slash_commands::SlashCommandsState;
use ash_slash_commands::SlashCommandsView;
use crossterm::event::KeyCode;
pub(crate) use mention::MentionPluginItem;
pub(crate) use mention::MentionPopupView;
use mention::Mentions;
pub(crate) use skill::SkillCompletionItem;
use skill::SkillCompletionState;
pub(crate) use skill::SkillCompletionView;
use std::ops::Range;
pub(crate) use view::contains;
pub(crate) use view::draw;
pub(crate) use view::index_at;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct ChatInputCatalog {
    slash_commands: SlashCommandCatalog,
    skills: Vec<SkillCompletionItem>,
    plugins: Vec<MentionPluginItem>,
}

impl ChatInputCatalog {
    pub(crate) fn new(
        slash_commands: SlashCommandCatalog,
        skills: Vec<SkillCompletionItem>,
        plugins: Vec<MentionPluginItem>,
    ) -> Self {
        Self {
            slash_commands: slash_commands.with_local_completion_prefix("debug-context", "debug"),
            skills,
            plugins,
        }
    }

    pub(crate) fn with_slash_commands(slash_commands: SlashCommandCatalog) -> Self {
        Self::new(slash_commands, Vec::new(), Vec::new())
    }

    pub(crate) fn slash_commands(&self) -> &SlashCommandCatalog {
        &self.slash_commands
    }

    #[cfg(test)]
    pub(crate) fn skills(&self) -> &[SkillCompletionItem] {
        &self.skills
    }

    #[cfg(test)]
    pub(crate) fn plugins(&self) -> &[MentionPluginItem] {
        &self.plugins
    }
}

impl Default for ChatInputCatalog {
    fn default() -> Self {
        let slash_commands = crate::thread::composer::slash_command_registry(&[])
            .expect("the TUI built-in Slash Commands catalog is valid");
        Self::with_slash_commands(slash_commands)
    }
}

#[derive(Debug)]
pub(super) struct CompletionState {
    slash_commands: SlashCommandsState,
    mentions: Mentions,
    skills: SkillCompletionState,
}

#[derive(Debug)]
pub(super) enum CompletionInputOutcome {
    Completed(CompletionEdit),
    CompleteAndSubmit(CompletionEdit),
    Consumed,
    Unhandled,
}

#[derive(Debug)]
pub(super) enum CompletionEdit {
    Text {
        range: Range<usize>,
        replacement: String,
    },
    Element {
        range: Range<usize>,
        value: String,
        binding: Option<CompletionBinding>,
    },
}

#[derive(Debug)]
pub(super) enum CompletionBinding {
    Skill(SkillRef),
    Context(ChatInputItem),
}

pub(crate) enum CompletionView<'a> {
    Slash(SlashCommandsView<'a>),
    Mention(MentionPopupView<'a>),
    Skill(SkillCompletionView<'a>),
}

impl CompletionState {
    pub(super) fn new(catalog: ChatInputCatalog) -> Self {
        Self {
            slash_commands: SlashCommandsState::new(catalog.slash_commands),
            mentions: Mentions::default(),
            skills: SkillCompletionState::default(),
        }
        .with_catalog_entries(catalog.skills, catalog.plugins)
    }

    fn handle_key(&mut self, key: KeyEvent, draft: &str) -> CompletionInputOutcome {
        if self.skills.view().is_some() {
            return match key.code {
                KeyCode::Esc => {
                    self.skills.dismiss();
                    CompletionInputOutcome::Consumed
                }
                KeyCode::Up => {
                    self.skills.select_previous();
                    CompletionInputOutcome::Consumed
                }
                KeyCode::Down => {
                    self.skills.select_next();
                    CompletionInputOutcome::Consumed
                }
                KeyCode::Tab => self
                    .skills
                    .complete_selected()
                    .map(skill_edit)
                    .map(CompletionInputOutcome::Completed)
                    .unwrap_or(CompletionInputOutcome::Consumed),
                KeyCode::Enter if key.modifiers.is_empty() => self
                    .skills
                    .complete_selected()
                    .map(skill_edit)
                    .map(CompletionInputOutcome::Completed)
                    .unwrap_or(CompletionInputOutcome::Unhandled),
                _ => CompletionInputOutcome::Unhandled,
            };
        }

        if self.mentions.view().is_some() {
            return match key.code {
                KeyCode::Esc => {
                    self.mentions.dismiss();
                    CompletionInputOutcome::Consumed
                }
                KeyCode::Up => {
                    self.mentions.select_previous();
                    CompletionInputOutcome::Consumed
                }
                KeyCode::Down => {
                    self.mentions.select_next();
                    CompletionInputOutcome::Consumed
                }
                KeyCode::Tab => self
                    .mentions
                    .complete_selected()
                    .map(mention_edit)
                    .map(CompletionInputOutcome::Completed)
                    .unwrap_or(CompletionInputOutcome::Consumed),
                KeyCode::Enter if key.modifiers.is_empty() => self
                    .mentions
                    .complete_selected()
                    .map(mention_edit)
                    .map(CompletionInputOutcome::Completed)
                    .unwrap_or(CompletionInputOutcome::Unhandled),
                _ => CompletionInputOutcome::Unhandled,
            };
        }

        if let Some(view) = self.slash_commands.view() {
            return match key.code {
                KeyCode::Esc => {
                    self.slash_commands.dismiss();
                    CompletionInputOutcome::Consumed
                }
                KeyCode::Up => {
                    self.slash_commands.select_previous();
                    CompletionInputOutcome::Consumed
                }
                KeyCode::Down => {
                    self.slash_commands.select_next();
                    CompletionInputOutcome::Consumed
                }
                KeyCode::Tab => self
                    .slash_commands
                    .selected_command()
                    .and_then(|command| self.slash_edit(command))
                    .map(CompletionInputOutcome::Completed)
                    .unwrap_or(CompletionInputOutcome::Consumed),
                KeyCode::Enter if key.modifiers.is_empty() => {
                    let Some(command) = self.slash_commands.selected_command() else {
                        return CompletionInputOutcome::Unhandled;
                    };
                    // The query covers only the prefix before the caret. Submit the written
                    // command if it parses and the caret is inside its name or on its exact match.
                    let cursor = 1 + view.query.len();
                    if self
                        .slash_commands
                        .invocation(draft)
                        .is_some_and(|invocation| {
                            command.name == view.query || cursor < invocation.command_range.end
                        })
                    {
                        return CompletionInputOutcome::Unhandled;
                    }
                    let Some(edit) = self.slash_edit(command) else {
                        return CompletionInputOutcome::Unhandled;
                    };
                    // Preserve any suffix in the draft. Submitting an argument-free command with
                    // extra text would send a prompt instead of opening its panel.
                    if self.slash_commands.catalog().origin(&command.name)
                        == Some(SlashCommandOrigin::Local)
                        && command
                            .name
                            .parse::<TuiSlashCommandAction>()
                            .is_ok_and(TuiSlashCommandAction::opens_panel_from_completion)
                        && matches!(&edit, CompletionEdit::Text { range, .. }
                            if draft.get(range.end..).is_some_and(|suffix| suffix.trim().is_empty()))
                    {
                        CompletionInputOutcome::CompleteAndSubmit(edit)
                    } else {
                        CompletionInputOutcome::Completed(edit)
                    }
                }
                _ => CompletionInputOutcome::Unhandled,
            };
        }

        CompletionInputOutcome::Unhandled
    }

    pub(super) fn sync_textarea(
        &mut self,
        text: &str,
        cursor: usize,
        slash_command_element_active: bool,
    ) {
        self.mentions.sync(text, cursor);
        self.skills.sync(text, cursor);
        if slash_command_element_active {
            self.slash_commands.clear();
        } else {
            self.slash_commands.sync_input(text, cursor);
        }
    }

    pub(super) fn view(&self) -> Option<CompletionView<'_>> {
        self.slash_commands
            .view()
            .map(CompletionView::Slash)
            .or_else(|| self.mentions.view().map(CompletionView::Mention))
            .or_else(|| self.skills.view().map(CompletionView::Skill))
    }

    pub(super) fn mention_query(&self) -> Option<&str> {
        self.mentions.query()
    }

    pub(super) fn replace_catalog(&mut self, catalog: ChatInputCatalog) {
        self.slash_commands.set_catalog(catalog.slash_commands);
        self.skills.replace_catalog(catalog.skills);
        self.mentions.replace_plugin_catalog(catalog.plugins);
    }

    fn activate(&mut self, index: usize) -> Option<CompletionEdit> {
        match self.view()? {
            CompletionView::Slash(_) => {
                let command = self.slash_commands.command_at(index)?.clone();
                self.slash_edit(&command)
            }
            CompletionView::Mention(_) => self.mentions.complete_at(index).map(mention_edit),
            CompletionView::Skill(_) => self.skills.complete_at(index).map(skill_edit),
        }
    }

    pub(super) fn invocation(&self, text: &str) -> Option<SlashCommandInvocation> {
        self.slash_commands.invocation(text)
    }

    pub(super) fn unknown_command(&self, text: &str) -> Option<(String, Option<String>)> {
        let catalog = self.slash_commands.catalog();
        let name = SlashCommandInput::for_submission(text, catalog).unknown_command_name()?;
        let suggestion = catalog
            .suggested_command(name)
            .map(|command| command.name.clone());
        Some((name.to_owned(), suggestion))
    }

    pub(super) fn command_element_range(&self, text: &str, cursor: usize) -> Option<Range<usize>> {
        self.slash_commands.command_element_range(text, cursor)
    }

    pub(super) fn argument_hint(&self, text: &str, cursor: usize) -> Option<&str> {
        SlashCommandInput::at_cursor(text, cursor, self.slash_commands.catalog()).argument_hint()
    }

    pub(super) fn clear(&mut self) {
        self.slash_commands.clear();
        self.mentions.clear();
        self.skills.clear();
    }

    fn slash_edit(&self, command: &SlashCommandDefinition) -> Option<CompletionEdit> {
        let completion = self.slash_commands.completion(command)?;
        Some(CompletionEdit::Text {
            range: completion.range,
            replacement: completion.replacement,
        })
    }

    fn with_catalog_entries(
        mut self,
        skills: Vec<SkillCompletionItem>,
        plugins: Vec<MentionPluginItem>,
    ) -> Self {
        self.skills.replace_catalog(skills);
        self.mentions.replace_plugin_catalog(plugins);
        self
    }
}

fn mention_edit(completion: mention::MentionCompletion) -> CompletionEdit {
    let (value, binding) = match completion.value {
        mention::MentionValue::Plugin(value) => (value, None),
        mention::MentionValue::Context(item) => {
            (completion.label, Some(CompletionBinding::Context(item)))
        }
    };
    CompletionEdit::Element {
        range: completion.range,
        value,
        binding,
    }
}

fn skill_edit(completion: skill::SkillCompletion) -> CompletionEdit {
    CompletionEdit::Element {
        range: completion.range,
        value: completion.value,
        binding: Some(CompletionBinding::Skill(completion.skill)),
    }
}

impl ChatInput {
    pub(crate) fn completion(&self) -> Option<CompletionView<'_>> {
        self.completion.view()
    }

    pub(crate) fn mention_query(&self) -> Option<&str> {
        self.completion.mention_query()
    }

    pub(crate) fn replace_catalog(&mut self, catalog: ChatInputCatalog) {
        self.completion.replace_catalog(catalog);
        self.sync_completion();
    }

    pub(crate) fn apply_file_search_snapshot(
        &mut self,
        root: &std::path::Path,
        snapshot: PathSearchSnapshot,
    ) {
        self.completion
            .mentions
            .apply_search_snapshot(root, snapshot);
    }

    pub(crate) fn refresh_conversation_mentions(
        &mut self,
        catalog: &[ash_protocol::Session],
        current: Option<&ash_protocol::ThreadId>,
    ) {
        if let Some(query) = self.completion.mention_query() {
            let matches = mention::conversation_matches(catalog, current, query);
            self.completion
                .mentions
                .replace_conversation_matches(matches);
        }
    }

    pub(crate) fn activate_completion(&mut self, index: usize) -> Option<ChatInputOutcome> {
        let edit = self.completion.activate(index)?;
        self.apply_completion_edit(edit);
        Some(ChatInputOutcome::Consumed)
    }

    pub(super) fn handle_completion_key(
        &mut self,
        key: KeyEvent,
        availability: SlashCommandAvailability,
    ) -> Option<ChatInputOutcome> {
        match self.completion.handle_key(key, self.textarea.text()) {
            CompletionInputOutcome::Completed(edit) => {
                self.apply_completion_edit(edit);
                Some(ChatInputOutcome::Consumed)
            }
            CompletionInputOutcome::CompleteAndSubmit(edit) => {
                self.apply_completion_edit(edit);
                Some(if self.accepts_submission_key() {
                    self.submit_current(availability)
                } else {
                    ChatInputOutcome::Consumed
                })
            }
            CompletionInputOutcome::Consumed => Some(ChatInputOutcome::Consumed),
            CompletionInputOutcome::Unhandled => None,
        }
    }

    pub(super) fn sync_completion(&mut self) {
        let desired_command = self
            .completion
            .command_element_range(self.textarea.text(), self.textarea.cursor())
            .filter(|command| {
                self.dictation_range().is_none_or(|dictation| {
                    command.end <= dictation.start || dictation.end <= command.start
                })
            });
        self.reconcile_completion_bindings(desired_command);
        self.completion.sync_textarea(
            self.textarea.text(),
            self.textarea.cursor(),
            self.slash_command_element.is_some(),
        );
    }

    pub(super) fn current_command(&self) -> Option<SlashCommandInvocation> {
        self.submission_display_text()
            .and_then(|text| self.completion.invocation(&text))
    }

    fn apply_completion_edit(&mut self, edit: CompletionEdit) {
        self.reset_history_navigation();
        match edit {
            CompletionEdit::Text { range, replacement } => {
                self.textarea.replace_range(range, &replacement);
            }
            CompletionEdit::Element {
                range,
                value,
                binding,
            } => {
                self.textarea.replace_range(range, "");
                let element_id = self.textarea.insert_element(&value);
                match binding {
                    Some(CompletionBinding::Skill(skill)) => {
                        self.skill_bindings.push((element_id, skill))
                    }
                    Some(CompletionBinding::Context(context)) => {
                        self.contexts.push((element_id, context))
                    }
                    None => {}
                }
                if !self.textarea.text()[self.textarea.cursor()..]
                    .chars()
                    .next()
                    .is_some_and(char::is_whitespace)
                {
                    self.textarea.insert_text(" ");
                }
            }
        }
        self.sync_completion();
    }

    fn reconcile_completion_bindings(&mut self, desired_command: Option<Range<usize>>) {
        self.pending_pastes.retain_present_in(&self.textarea);
        self.attachments.reconcile(&mut self.textarea);
        self.skill_bindings
            .retain(|(element_id, _)| self.textarea.has_element(*element_id));
        if let Some(element_id) = self.slash_command_element {
            let current = self.textarea.element_range(element_id);
            if current.is_none() || current != desired_command {
                self.textarea.unmark_element(element_id);
                self.slash_command_element = None;
            }
        }
        if self.slash_command_element.is_none()
            && let Some(range) = desired_command
        {
            self.slash_command_element = Some(self.textarea.mark_element(range));
        }
    }
}
