use ash_app_server_protocol::protocol::model::ModelAvailabilityResult;
use ash_app_server_protocol::protocol::model::ModelCatalogEntry;
use ash_app_server_protocol::protocol::model::ModelExecutionAvailability;
use ash_async_utils::CancellationSource;
use ash_async_utils::CancellationToken;
use ash_protocol::ModelAccess;
use ash_protocol::ModelRef;
use ash_protocol::ReasoningEffort;
use core_api::CoreError;
use std::sync::Arc;

/// Keep unattended title and recap generation on known low-cost models of the same provider.
/// An explicit selection bypasses this list. Never substitute a more expensive conversation model.
pub(crate) fn automatic_short_text_model<'a>(
    entries: &'a [ModelCatalogEntry],
    conversation: &ModelRef,
    available: impl Fn(&ModelRef) -> bool,
) -> Option<&'a ModelCatalogEntry> {
    let candidates: &[&str] = match conversation.provider.as_str() {
        "openai" => &["gpt-6-luna", "gpt-5.6-luna"],
        "anthropic" => &["claude-haiku-4-5-20251001"],
        "google" => &["gemini-3.8-flash", "gemini-3.7-flash"],
        "deepseek" => &["deepseek-flash"],
        "bigmodel" | "zai" => &["glm-5.3-flash"],
        _ => return None,
    };
    candidates.iter().find_map(|id| {
        entries.iter().find(|entry| {
            entry.model.provider == conversation.provider
                && entry.model.model.as_str() == *id
                && entry.retirement.is_none()
                && entry.discovered != Some(false)
                && available(&entry.model)
        })
    })
}

/// Titles and recaps favor the least expensive advertised effort unless the user chose one.
pub(crate) fn short_text_reasoning_effort(
    entry: Option<&ModelCatalogEntry>,
    requested: Option<ReasoningEffort>,
) -> Option<ReasoningEffort> {
    let Some(entry) = entry.filter(|entry| !entry.supported_reasoning_efforts.is_empty()) else {
        return requested;
    };
    requested
        .into_iter()
        .chain([
            ReasoningEffort::None,
            ReasoningEffort::Minimal,
            ReasoningEffort::Low,
        ])
        .find(|effort| {
            entry
                .supported_reasoning_efforts
                .iter()
                .any(|option| option.effort == *effort)
        })
}

pub(crate) struct ModelPreferencesCommand {
    pub command_id: ash_protocol::CommandId,
    pub expected_revision: ash_config::ConfigRevision,
    pub model: ModelRef,
    pub update: ash_models_manager::ModelPreferencesUpdate,
}

#[derive(Debug)]
pub(crate) enum ModelPreferencesError {
    Catalog(CoreError),
    InvalidPreferences(model_provider_info::ProviderConfigError),
    Configuration(ash_config::ConfigCommandError),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum ModelCatalogRefreshError {
    Authentication,
    Permission,
    Unsupported,
    RateLimited,
    Unreachable,
    ProviderUnavailable,
    InvalidRequest,
    InvalidResponse,
    InvalidConfiguration,
    Cancelled,
    Unknown,
}

impl From<ash_models_manager::ModelsManagerError> for ModelCatalogRefreshError {
    fn from(error: ash_models_manager::ModelsManagerError) -> Self {
        use ash_models_manager::CatalogSourceErrorKind;
        use ash_models_manager::ModelsManagerError;
        match error {
            ModelsManagerError::Source { error, .. } => match error.kind() {
                CatalogSourceErrorKind::Authentication => Self::Authentication,
                CatalogSourceErrorKind::Permission => Self::Permission,
                CatalogSourceErrorKind::Unsupported => Self::Unsupported,
                CatalogSourceErrorKind::RateLimited => Self::RateLimited,
                CatalogSourceErrorKind::Unreachable => Self::Unreachable,
                CatalogSourceErrorKind::ProviderUnavailable => Self::ProviderUnavailable,
                CatalogSourceErrorKind::InvalidRequest => Self::InvalidRequest,
                CatalogSourceErrorKind::InvalidPayload => Self::InvalidResponse,
                CatalogSourceErrorKind::Cancelled => Self::Cancelled,
                CatalogSourceErrorKind::Transient => Self::Unknown,
            },
            ModelsManagerError::UnknownProvider(_) => Self::InvalidConfiguration,
            ModelsManagerError::DynamicSourceRequired(_) => Self::Unsupported,
            ModelsManagerError::ScopeMismatch { .. }
            | ModelsManagerError::DuplicateDiscoveredModel { .. }
            | ModelsManagerError::NotModifiedWithoutObservation(_) => Self::InvalidResponse,
            _ => Self::Unknown,
        }
    }
}

/// Supplies the product model catalog and configured default.
///
/// Catalog membership is presentation metadata, not evidence that a remote invocation will succeed.
/// Runtime configuration, authentication, entitlement, rate limits, and transport are checked by the
/// selected Turn backend and become errors on that Turn.
pub(crate) trait ModelCatalog: Send + Sync {
    /// Updates the active connection after validating the model's declared choices.
    fn set_preferences(
        &self,
        command: ModelPreferencesCommand,
    ) -> Result<ash_config::ConfigCommandResult, ModelPreferencesError>;
    fn refresh(
        &self,
        connection: &ash_protocol::ModelConnectionId,
    ) -> Result<Vec<ModelCatalogEntry>, ModelCatalogRefreshError> {
        self.refresh_with_cancellation(connection, &CancellationSource::new().token())
    }

    fn refresh_with_cancellation(
        &self,
        _connection: &ash_protocol::ModelConnectionId,
        _cancellation: &CancellationToken,
    ) -> Result<Vec<ModelCatalogEntry>, ModelCatalogRefreshError> {
        Err(ModelCatalogRefreshError::Unsupported)
    }
    fn list(&self) -> Result<Vec<ModelCatalogEntry>, CoreError>;

    /// Explicit task choices survive a failed catalog read. Automatic choices require current access.
    fn short_text_selection(
        &self,
        conversation: &ModelRef,
        selection: Option<&ash_config::TaskModelSelection>,
    ) -> Option<ash_config::TaskModelSelection> {
        let entries = self.list().unwrap_or_default();
        let (model, entry, requested) = match selection {
            Some(selected) => (
                &selected.model,
                entries.iter().find(|entry| entry.model == selected.model),
                selected.reasoning_effort,
            ),
            None => {
                let entry = automatic_short_text_model(&entries, conversation, |model| {
                    self.current_access(model)
                        .is_ok_and(|access| access != ModelAccess::Unknown)
                })?;
                (&entry.model, Some(entry), None)
            }
        };
        Some(ash_config::TaskModelSelection {
            model: model.clone(),
            reasoning_effort: short_text_reasoning_effort(entry, requested),
        })
    }

    fn execution_availability(
        &self,
        _model: Option<&ModelRef>,
    ) -> Result<ModelAvailabilityResult, CoreError> {
        Ok(ModelAvailabilityResult {
            selected: ModelExecutionAvailability::Unknown,
            configured_default: None,
            default_availability: ModelExecutionAvailability::Unknown,
        })
    }

    /// Captures current credential scopes with their cached rows, without network discovery.
    fn catalog_snapshot(
        &self,
    ) -> Result<ash_app_server_protocol::protocol::model::ModelListResult, CoreError> {
        Ok(ash_app_server_protocol::protocol::model::ModelListResult {
            models: self.list()?,
            catalog_statuses: Vec::new(),
            catalog_scopes: None,
        })
    }

    /// The picker uses active connections. Discovery must never submit a generation request.
    fn picker_snapshot(
        &self,
        _read: ash_app_server_protocol::protocol::model::ModelPickerRead,
    ) -> Result<ash_app_server_protocol::protocol::model::ModelListResult, CoreError> {
        self.catalog_snapshot()
    }

    /// Reads an external connection's opaque cache identity without refreshing it.
    fn external_scope(
        &self,
        _connection: &ash_protocol::ModelConnectionId,
    ) -> Result<Option<String>, ModelCatalogRefreshError> {
        Ok(None)
    }
    /// Reads the current request path for a model; catalog metadata can differ from the active account.
    fn current_access(&self, model: &ModelRef) -> Result<ModelAccess, CoreError>;
    fn configured_default(&self) -> Result<Option<ModelRef>, CoreError>;

    fn configured_default_for_turn(
        &self,
        _: Option<&ash_protocol::SessionExecutionTarget>,
    ) -> Result<Option<ModelRef>, CoreError> {
        self.configured_default()
    }
    fn select_automatic_model(
        &self,
        _input: &[ash_protocol::UserInput],
        _continuation: Option<AutomaticModelContinuation<'_>>,
    ) -> Result<Option<ModelRef>, CoreError> {
        Ok(None)
    }
}

pub(crate) struct AutomaticModelContinuation<'a> {
    pub model: &'a ModelRef,
    pub used_tokens: u64,
    pub effort: Option<ash_protocol::ReasoningEffort>,
}

pub(crate) struct UnavailableModelCatalog;

impl ModelCatalog for UnavailableModelCatalog {
    fn set_preferences(
        &self,
        _: ModelPreferencesCommand,
    ) -> Result<ash_config::ConfigCommandResult, ModelPreferencesError> {
        Err(ModelPreferencesError::Catalog(CoreError::Model(
            "model catalog unavailable".to_owned(),
        )))
    }
    fn list(&self) -> Result<Vec<ModelCatalogEntry>, CoreError> {
        Ok(Vec::new())
    }

    fn current_access(&self, _: &ModelRef) -> Result<ModelAccess, CoreError> {
        Ok(ModelAccess::Unknown)
    }

    fn configured_default(&self) -> Result<Option<ModelRef>, CoreError> {
        Ok(None)
    }
}

pub(crate) fn unavailable_model_catalog() -> Arc<dyn ModelCatalog> {
    Arc::new(UnavailableModelCatalog)
}
