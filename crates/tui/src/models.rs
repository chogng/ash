mod effort_selector;
mod picker;
mod reasoning_effort;
mod request;

/// A completed model operation delivered to the TUI state owner.
pub(crate) enum Event {
    SummaryReceived(ModelSummary),
    PickerOpened(ModelChoices),
    PickerUpdated(ModelChoices),
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum Command {
    SetModel {
        preference: String,
    },
    OpenEffortPicker,
    DecreaseEffort,
    IncreaseEffort,
    SetEffort {
        effort: ReasoningEffort,
    },
    Pin {
        preference: String,
        pinned: bool,
    },
    Configure {
        preference: String,
        revision: u64,
        option: ModelOption,
    },
}

use ash_app_server_client::ClientError;
use ash_app_server_protocol::protocol::config::ModelRefDto;
use ash_app_server_protocol::protocol::model::ModelCatalogEntry;
use ash_app_server_protocol::protocol::model::ModelListResult;
use ash_protocol::ReasoningEffort;
use std::fmt;

pub(crate) use effort_selector::EffortSelector;
pub(crate) use effort_selector::Outcome as EffortSelectorOutcome;
pub(crate) use effort_selector::Target as EffortSelectorTarget;
pub(crate) use picker::ModelChoices;
pub(crate) use picker::ModelOption;
pub(crate) use picker::ModelPickerData;
pub(crate) use picker::ModelSelectionAction;
pub(crate) use picker::model_choices;
pub(crate) use picker::pinned_models;
pub(crate) use request::execute;
pub(crate) use request::remove_provider_pins;
#[cfg(test)]
#[cfg(all(test, feature = "in-process-tests"))]
pub(crate) use request::set_model;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct ModelSummary {
    model: Option<ModelRefDto>,
    display_name: Option<String>,
    model_reasoning_effort: Option<ReasoningEffort>,
    context_capacity: Option<u64>,
}

// The saved choice may predate a change to the current connection's capabilities.
fn current_effort(
    entry: &ModelCatalogEntry,
    saved: Option<ReasoningEffort>,
) -> Option<ReasoningEffort> {
    saved
        .filter(|effort| {
            entry.supported_reasoning_efforts.is_empty()
                || entry
                    .supported_reasoning_efforts
                    .iter()
                    .any(|option| option.effort == *effort)
        })
        .or(entry.default_reasoning_effort)
}

impl ModelSummary {
    pub(crate) fn from_catalog(
        model: Option<ModelRefDto>,
        model_reasoning_effort: Option<ReasoningEffort>,
        catalog: Option<&ModelListResult>,
    ) -> Self {
        let entry = model.as_ref().and_then(|selected| {
            catalog.and_then(|catalog| {
                catalog.models.iter().find(|entry| {
                    entry.model.provider.as_str() == selected.provider
                        && entry.model.model.as_str() == selected.model
                })
            })
        });
        let (display_name, model_reasoning_effort, context_capacity) = match entry {
            Some(entry) => (
                Some(entry.display_name.clone()),
                current_effort(entry, model_reasoning_effort),
                entry.available_context_window.map(u64::from),
            ),
            None => (None, model_reasoning_effort, None),
        };
        Self {
            model,
            display_name,
            model_reasoning_effort,
            context_capacity,
        }
    }

    pub(crate) fn model(&self) -> Option<&ModelRefDto> {
        self.model.as_ref()
    }

    pub(crate) const fn model_reasoning_effort(&self) -> Option<ReasoningEffort> {
        self.model_reasoning_effort
    }

    pub(crate) const fn context_capacity(&self) -> Option<u64> {
        self.context_capacity
    }

    pub(crate) fn model_label(&self) -> String {
        self.model
            .as_ref()
            .map(|model| format!("{}/{}", model.provider, model.model))
            .unwrap_or_else(|| "Automatic model".into())
    }

    pub(crate) fn model_and_effort_label(&self) -> String {
        let model = self
            .display_name
            .as_deref()
            .or_else(|| self.model.as_ref().map(|model| model.model.as_str()))
            .unwrap_or("Automatic model");
        match self.model_reasoning_effort {
            Some(effort) => format!("{model} ({})", effort.as_str()),
            None => model.into(),
        }
    }
}

#[derive(Debug)]
pub(crate) struct ModelUpdate {
    pub(crate) summary: ModelSummary,
    pub(crate) notice: ModelNotice,
    pub(crate) picker: Option<ModelChoices>,
    pub(crate) config: ash_app_server_protocol::protocol::config::ConfigReadResult,
    pub(crate) catalog: Option<ModelListResult>,
}

#[derive(Debug)]
pub(crate) enum ModelNotice {
    /// The status line shows effort changes and boundaries without a duplicate notice.
    Silent,
    Command(crate::nls::Text),
}

#[derive(Debug)]
pub(crate) struct ModelCommandError(String);

impl fmt::Display for ModelCommandError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl From<ClientError> for ModelCommandError {
    fn from(error: ClientError) -> Self {
        Self(error.to_string())
    }
}

#[cfg(test)]
#[path = "models_tests.rs"]
mod tests;
