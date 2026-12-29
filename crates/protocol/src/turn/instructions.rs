//! Versioned instruction assets and their immutable composition for an accepted Turn.

use schemars::JsonSchema;
use serde::Deserialize;
use serde::Serialize;
use std::collections::BTreeMap;
use std::error::Error;
use std::fmt;
use ts_rs::TS;

/// The workbench window that submitted a Turn.
#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum WorkbenchWindow {
    Ide,
    AgentWindow,
}

/// Immutable instructions selected before one Agent Turn is durably accepted.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TurnInstructions {
    owner: String,
    id: String,
    revision: String,
    body: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    shared: Vec<InstructionText>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    model_guidance: Option<ModelInstructionSelection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    task_instructions: Option<InstructionText>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    window_instructions: Option<InstructionText>,
    /// Task approach resolved by the host for this execution, from a command or owning workflow.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    task_command: Option<crate::TaskExecution>,
}

impl TurnInstructions {
    /// Creates and validates one frozen instruction snapshot.
    pub fn new(
        owner: impl Into<String>,
        id: impl Into<String>,
        revision: impl Into<String>,
        body: impl Into<String>,
    ) -> Result<Self, InvalidTurnInstructions> {
        let instructions = Self {
            owner: owner.into(),
            id: id.into(),
            revision: revision.into(),
            body: body.into(),
            shared: Vec::new(),
            model_guidance: None,
            task_instructions: None,
            window_instructions: None,
            task_command: None,
        };
        instructions.validate()?;
        Ok(instructions)
    }

    /// Validates values received through a serialized protocol boundary.
    pub fn validate(&self) -> Result<(), InvalidTurnInstructions> {
        if self.owner.trim().is_empty() {
            return Err(InvalidTurnInstructions("owner"));
        }
        if self.id.trim().is_empty() {
            return Err(InvalidTurnInstructions("id"));
        }
        if self.revision.trim().is_empty() {
            return Err(InvalidTurnInstructions("revision"));
        }
        if self.body.trim().is_empty() {
            return Err(InvalidTurnInstructions("body"));
        }
        for shared in &self.shared {
            shared.validate()?;
        }
        if let Some(window) = &self.window_instructions {
            window.validate()?;
        }
        if let Some(task) = &self.task_instructions {
            task.validate()?;
        }
        if self.task_command == Some(crate::TaskExecution::Agent) {
            return Err(InvalidTurnInstructions("task command"));
        }
        if let Some(ModelInstructionSelection::Specialized {
            instructions,
            digest,
            messages,
            ..
        }) = &self.model_guidance
        {
            instructions.validate()?;
            if crate::ContentDigest::sha256(instructions.body.as_bytes()) != *digest {
                return Err(InvalidTurnInstructions("model guidance digest"));
            }
            if let Some(messages) = messages {
                if messages
                    .persistent_turn_budget
                    .as_ref()
                    .is_some_and(|budget| {
                        budget.budget_seconds == 0
                            || !budget.deadline_template.body.contains("{{ deadline }}")
                    })
                {
                    return Err(InvalidTurnInstructions("persistent turn budget"));
                }
                for asset in messages.assets() {
                    asset.validate()?;
                    if crate::ContentDigest::sha256(asset.body.as_bytes()).as_str()
                        != asset.revision
                    {
                        return Err(InvalidTurnInstructions("model message digest"));
                    }
                }
            }
        }
        Ok(())
    }

    /// Includes a shared asset once, retaining its exact identity and revision.
    pub fn with_shared(mut self, shared: &Self) -> Self {
        for text in shared
            .shared
            .iter()
            .cloned()
            .chain(std::iter::once(shared.as_text()))
        {
            if text.id != self.id && !self.shared.iter().any(|existing| existing == &text) {
                self.shared.push(text);
            }
        }
        self
    }

    /// Replaces any inherited window guidance before a new Turn is accepted.
    pub fn with_window(mut self, instructions: Option<InstructionText>) -> Self {
        self.window_instructions = instructions;
        self
    }

    pub fn window_instructions(&self) -> Option<&InstructionText> {
        self.window_instructions.as_ref()
    }

    /// Records the model instruction decision made before this Turn was accepted.
    pub fn with_model_guidance(mut self, selection: ModelInstructionSelection) -> Self {
        self.model_guidance = Some(selection);
        self
    }

    /// Sets instructions for the selected task command or delegated execution.
    /// Keeping it separate prevents copying a parent's coordinating approach into worker rules.
    pub fn with_task_instructions(mut self, instructions: &Self) -> Self {
        self.task_instructions = Some(instructions.as_text());
        self
    }

    pub fn task_instructions(&self) -> Option<&InstructionText> {
        self.task_instructions.as_ref()
    }

    pub fn with_task_command(mut self, command: Option<crate::TaskExecution>) -> Self {
        self.task_command = command;
        self
    }

    pub fn task_command(&self) -> Option<crate::TaskExecution> {
        self.task_command
    }

    /// Returns the frozen common assets preceding the primary instruction body.
    pub fn shared(&self) -> &[InstructionText] {
        &self.shared
    }

    pub fn model_guidance(&self) -> Option<&ModelInstructionSelection> {
        self.model_guidance.as_ref()
    }

    /// Copies one asset into the flat representation used by composed instructions.
    pub fn as_text(&self) -> InstructionText {
        InstructionText {
            owner: self.owner.clone(),
            id: self.id.clone(),
            revision: self.revision.clone(),
            body: self.body.clone(),
        }
    }

    /// Returns the capability crate that owns these instructions.
    pub fn owner(&self) -> &str {
        &self.owner
    }

    /// Returns the stable logical prompt identifier.
    pub fn id(&self) -> &str {
        &self.id
    }

    /// Returns the authored semantic revision.
    pub fn revision(&self) -> &str {
        &self.revision
    }

    /// Returns the exact model-facing instruction body.
    pub fn body(&self) -> &str {
        &self.body
    }
}

/// Identifies an invalid field in a frozen Turn instruction snapshot.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct InvalidTurnInstructions(&'static str);

impl fmt::Display for InvalidTurnInstructions {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "invalid Turn instructions field: {}", self.0)
    }
}

impl Error for InvalidTurnInstructions {}

/// One immutable asset in an instruction composition; it cannot contain nested compositions.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct InstructionText {
    pub owner: String,
    pub id: String,
    pub revision: String,
    pub body: String,
}

impl InstructionText {
    fn validate(&self) -> Result<(), InvalidTurnInstructions> {
        if self.owner.trim().is_empty()
            || self.id.trim().is_empty()
            || self.revision.trim().is_empty()
            || self.body.trim().is_empty()
        {
            return Err(InvalidTurnInstructions("shared asset"));
        }
        Ok(())
    }
}

/// The model guidance chosen for an invocation. Generic is an explicit supported choice.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ModelInstructionSelection {
    Generic {
        model: Option<crate::ModelRef>,
    },
    Specialized {
        model: crate::ModelRef,
        instructions: InstructionText,
        digest: crate::ContentDigest,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        messages: Option<ModelInstructionMessages>,
    },
}

impl ModelInstructionSelection {
    /// Returns model-owned wording captured with this selection, never a live catalog lookup.
    pub fn messages(&self) -> Option<&ModelInstructionMessages> {
        match self {
            Self::Specialized { messages, .. } => messages.as_ref(),
            Self::Generic { .. } => None,
        }
    }
    /// The exact model selected before these instructions were frozen.
    pub fn model(&self) -> Option<&crate::ModelRef> {
        match self {
            Self::Generic { model } => model.as_ref(),
            Self::Specialized { model, .. } => Some(model),
        }
    }
}

/// Advisory reasoning window for a Persistent root Turn. This never changes execution limits.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PersistentTurnBudget {
    pub instructions: InstructionText,
    pub deadline_template: InstructionText,
    pub budget_seconds: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub refresh_interval_seconds: Option<u32>,
}

/// Model-owned guidance frozen at selection by task command, Agent identity and available tools.
#[derive(Clone, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModelInstructionMessages {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub persistent_turn_budget: Option<PersistentTurnBudget>,
    /// Guidance used only when producing a context checkpoint.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub compact: Option<InstructionText>,
    /// Guidance for Code Review. The built-in role owns permissions and the response schema.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub review: Option<InstructionText>,
    pub tools: BTreeMap<crate::ToolName, InstructionText>,
    pub task_commands: BTreeMap<crate::TaskExecution, InstructionText>,
    pub root: Option<InstructionText>,
    pub subagent: Option<InstructionText>,
}

impl ModelInstructionMessages {
    /// Iterates every frozen text for boundary validation and aggregate catalog limits.
    pub fn assets(&self) -> impl Iterator<Item = &InstructionText> {
        self.tools
            .values()
            .chain(self.task_commands.values())
            .chain(self.root.iter())
            .chain(self.subagent.iter())
            .chain(self.compact.iter())
            .chain(self.review.iter())
            .chain(
                self.persistent_turn_budget
                    .iter()
                    .flat_map(|budget| [&budget.instructions, &budget.deadline_template]),
            )
    }
}

#[cfg(test)]
#[path = "instructions_tests.rs"]
mod tests;
