//! A connection-scoped view of the catalog. Inference diagnostics never determine membership.
use super::ConfigBackedModelService;
use super::catalog_result;
use super::runtime_catalog_entry;
use ash_app_server_protocol::protocol::model::ModelCatalogScope;
use ash_app_server_protocol::protocol::model::ModelListResult;
use ash_app_server_protocol::protocol::model::ModelPickerRead;
use ash_models_manager::CatalogReadPolicy;
use ash_models_manager::CatalogReadSource;
use ash_models_manager::CatalogWarningCode;
use ash_protocol::ModelCatalogFreshness;
use ash_protocol::ModelInputModality;
use ash_protocol::ModelRef;
use core_api::CoreError;
use model_provider_info::ProviderAccessMode;
use std::collections::BTreeSet;

impl ConfigBackedModelService {
    pub(super) async fn picker_catalog(
        &self,
        read: ModelPickerRead,
    ) -> Result<ModelListResult, CoreError> {
        let (mut config, preferred) = self
            .resolve_config_connections(&self.config_snapshot()?)
            .await?;
        // Do not contact optional local endpoints merely because an adapter is installed.
        config.providers = preferred
            .into_iter()
            .filter(|(_, provider)| {
                provider.access_mode() == ProviderAccessMode::Subscription
                    || config.connections.contains_key(&provider.connection)
            })
            .collect();
        let registry = self
            .provider_configs
            .with_configs(config.providers.values())
            .map_err(|error| CoreError::Model(error.to_string()))?;
        let manager = self.models_manager.with_registry(registry);
        // The subscription observer refreshes on login. Keyed connections discover on their
        // first picker read, using the endpoint and credential-scoped cache on later reads.
        let mut loads = Vec::new();
        for provider in config.providers.values() {
            if read == ModelPickerRead::Auto
                && provider.access_mode() == ProviderAccessMode::Subscription
            {
                continue;
            }
            let Ok(Some(binding)) = self.catalog_provider.catalog_binding(provider).await else {
                continue;
            };
            let manager = manager.clone();
            loads.push(async move {
                let scope = binding.scope().clone();
                // The manager records discovery errors on this connection's snapshot. One
                // unavailable endpoint must not discard other providers or manual declarations.
                match read {
                    ModelPickerRead::Auto => {
                        manager
                            .read(
                                scope,
                                CatalogReadPolicy::RequireFresh,
                                CatalogReadSource::dynamic(binding.source()),
                            )
                            .await
                    }
                    ModelPickerRead::Refresh => manager.refresh(scope, binding.source()).await,
                }
            });
        }
        futures::future::join_all(loads).await;
        let contexts = self.context_catalog(&config).await?;
        let scopes = ["kimi-desktop", "kimi-cli"]
            .into_iter()
            .map(|connection| ModelCatalogScope {
                connection: connection.into(),
                identity: contexts.scope(connection),
            })
            .collect();
        let mut models = Vec::new();
        for provider in config.providers.values() {
            let snapshot = contexts
                .catalog_snapshots()
                .find(|(connection, _)| *connection == provider.connection.as_str())
                .map(|(_, snapshot)| snapshot);
            let observed = snapshot.is_some_and(|snapshot| {
                matches!(
                    snapshot.freshness(),
                    ModelCatalogFreshness::Fresh | ModelCatalogFreshness::StaleUsable
                )
            });
            let mut seen = BTreeSet::new();
            let mut append = async |model: &ModelRef, discovered: bool| -> Result<(), CoreError> {
                if !seen.insert(model.model.clone()) || is_non_chat_model(model) {
                    return Ok(());
                }
                let Ok(entry) = contexts.execution_entry(model) else {
                    return Ok(());
                };
                if entry
                    .info()
                    .settings
                    .input_modalities
                    .as_ref()
                    .is_some_and(|m| !m.contains(&ModelInputModality::Text))
                {
                    return Ok(());
                }
                let mut row = runtime_catalog_entry(
                    &entry,
                    &config,
                    contexts.registry(),
                    &self.catalog_provider,
                )
                .await?;
                row.discovered = Some(discovered);
                models.push(row);
                Ok(())
            };
            if observed {
                // A successful empty list is authoritative. Never fill it with product seeds.
                for entry in contexts.discovered(&provider.provider) {
                    append(entry.model(), true).await?;
                }
            } else if provider.custom.is_none()
                && snapshot.is_none_or(|snapshot| {
                    snapshot.freshness() == ModelCatalogFreshness::StaticOnly
                        && snapshot.warnings().iter().any(|warning| {
                            warning.code() == CatalogWarningCode::DiscoveryUnsupported
                        })
                })
            {
                for spec in model_provider_info::STATIC_MODEL_CATALOG.iter() {
                    let model = spec.model_ref();
                    if model.provider == provider.provider {
                        append(&model, false).await?;
                    }
                }
            }
            // A custom endpoint can accept explicit model IDs even without a listing API.
            if provider.custom.is_some() {
                for id in provider.model_context.keys() {
                    append(&ModelRef::new(provider.provider.clone(), id.clone()), false).await?;
                }
            }
        }
        Ok(catalog_result(&contexts, models, scopes))
    }
}

// The public OpenAI listing includes non-chat endpoints without modality metadata.
// Custom providers may use identical IDs for their own deployments.
fn is_non_chat_model(model: &ModelRef) -> bool {
    let id = model.model.as_str();
    model.provider.as_str() == "openai"
        && [
            "text-embedding-",
            "whisper-",
            "tts-",
            "dall-e-",
            "gpt-image-",
            "omni-moderation-",
            "text-moderation-",
            "babbage-",
            "davinci-",
            "sora-",
            "gpt-realtime",
            "gpt-4o-realtime-",
            "gpt-4o-mini-realtime-",
            "gpt-4o-mini-tts",
            "gpt-4o-transcribe",
            "gpt-4o-mini-transcribe",
        ]
        .iter()
        .any(|prefix| id.starts_with(prefix))
}
