use ash_app_server_protocol::protocol::model::ModelAvailabilityResult;
use ash_app_server_protocol::protocol::model::ModelCatalogEntry;
use ash_app_server_protocol::protocol::model::ModelExecutionAvailability;
use ash_async_utils::CancellationSource;
use ash_async_utils::CancellationToken;
use ash_protocol::ModelAccess;
use ash_protocol::ModelRef;
use core_api::CoreError;
use std::sync::Arc;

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
#[async_trait::async_trait]
pub(crate) trait ModelCatalog: Send + Sync {
    /// Updates the active connection after validating the model's declared choices.
    async fn set_preferences(
        &self,
        command: ModelPreferencesCommand,
    ) -> Result<ash_config::ConfigCommandResult, ModelPreferencesError>;
    async fn refresh(
        &self,
        connection: &ash_protocol::ModelConnectionId,
    ) -> Result<Vec<ModelCatalogEntry>, ModelCatalogRefreshError> {
        self.refresh_with_cancellation(connection, &CancellationSource::new().token())
            .await
    }

    async fn refresh_with_cancellation(
        &self,
        _connection: &ash_protocol::ModelConnectionId,
        _cancellation: &CancellationToken,
    ) -> Result<Vec<ModelCatalogEntry>, ModelCatalogRefreshError> {
        Err(ModelCatalogRefreshError::Unsupported)
    }
    async fn list(&self) -> Result<Vec<ModelCatalogEntry>, CoreError>;

    /// Returns only the active connection's declared candidates, in preference order.
    async fn lightweight_candidates(
        &self,
        _provider: &ash_protocol::ProviderId,
    ) -> Result<Vec<ModelCatalogEntry>, CoreError> {
        Ok(Vec::new())
    }

    async fn execution_availability(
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
    async fn catalog_snapshot(
        &self,
    ) -> Result<ash_app_server_protocol::protocol::model::ModelListResult, CoreError> {
        Ok(ash_app_server_protocol::protocol::model::ModelListResult {
            models: self.list().await?,
            catalog_statuses: Vec::new(),
            catalog_scopes: None,
        })
    }

    /// The picker uses active connections. Discovery must never submit a generation request.
    async fn picker_snapshot(
        &self,
        _read: ash_app_server_protocol::protocol::model::ModelPickerRead,
    ) -> Result<ash_app_server_protocol::protocol::model::ModelListResult, CoreError> {
        self.catalog_snapshot().await
    }

    /// Reads an external connection's opaque cache identity without refreshing it.
    async fn external_scope(
        &self,
        _connection: &ash_protocol::ModelConnectionId,
    ) -> Result<Option<String>, ModelCatalogRefreshError> {
        Ok(None)
    }
    /// Reads the current request path for a model; catalog metadata can differ from the active account.
    async fn current_access(&self, model: &ModelRef) -> Result<ModelAccess, CoreError>;
    async fn configured_default(&self) -> Result<Option<ModelRef>, CoreError>;

    async fn configured_default_for_turn(
        &self,
        _: Option<&ash_protocol::SessionExecutionTarget>,
    ) -> Result<Option<ModelRef>, CoreError> {
        self.configured_default().await
    }
    async fn select_automatic_model(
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

#[async_trait::async_trait]
impl ModelCatalog for UnavailableModelCatalog {
    async fn set_preferences(
        &self,
        _: ModelPreferencesCommand,
    ) -> Result<ash_config::ConfigCommandResult, ModelPreferencesError> {
        Err(ModelPreferencesError::Catalog(CoreError::Model(
            "model catalog unavailable".to_owned(),
        )))
    }
    async fn list(&self) -> Result<Vec<ModelCatalogEntry>, CoreError> {
        Ok(Vec::new())
    }

    async fn current_access(&self, _: &ModelRef) -> Result<ModelAccess, CoreError> {
        Ok(ModelAccess::Unknown)
    }

    async fn configured_default(&self) -> Result<Option<ModelRef>, CoreError> {
        Ok(None)
    }
}

pub(crate) fn unavailable_model_catalog() -> Arc<dyn ModelCatalog> {
    Arc::new(UnavailableModelCatalog)
}
