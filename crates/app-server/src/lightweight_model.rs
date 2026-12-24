use crate::model_catalog::ModelCatalog;
use ash_app_server_protocol::protocol::model::ModelCatalogEntry;
use ash_config::ActivityTitleMode;
use ash_config::ResolvedConfig;
use ash_config::TaskModelSelection;
use ash_core::LightweightModelService;
use ash_protocol::ModelAccess;
use ash_protocol::ModelRef;
use ash_protocol::ReasoningEffort;
use core_api::ModelService;

#[derive(Clone, Copy)]
pub(crate) enum LightweightTask {
    ThreadTitle,
    ActivityTitle,
    ThreadRecap,
}

impl LightweightTask {
    pub(crate) async fn resolve<'a>(
        self,
        config: &ResolvedConfig,
        catalog: &dyn ModelCatalog,
        service: &'a dyn ModelService,
        conversation: &ModelRef,
    ) -> Option<LightweightModelService<'a>> {
        let selected = self.selection(config, catalog, conversation).await?;
        Some(LightweightModelService::new(
            service,
            selected.model,
            selected.reasoning_effort,
        ))
    }

    async fn selection(
        self,
        config: &ResolvedConfig,
        catalog: &dyn ModelCatalog,
        conversation: &ModelRef,
    ) -> Option<TaskModelSelection> {
        let saved = |task: Option<&TaskModelSelection>| {
            task.map_or((None, None), |item| {
                (Some(item.model.clone()), item.reasoning_effort)
            })
        };
        let (model, effort) = match self {
            Self::ThreadTitle => saved(config.thread_title_model.as_ref()),
            Self::ThreadRecap => saved(config.thread_recap_model.as_ref()),
            Self::ActivityTitle => {
                let title = &config.activity_title;
                let provider = &conversation.provider;
                let model = match title.mode {
                    ActivityTitleMode::Off => return None,
                    ActivityTitleMode::Current => Some(conversation.clone()),
                    ActivityTitleMode::Auto => title
                        .providers
                        .get(provider)
                        .map(|item| ModelRef::new(provider.clone(), item.model.clone())),
                };
                (model, Some(title.reasoning_effort))
            }
        };
        // A saved destination is authoritative even if catalog discovery is unavailable.
        // Never silently reroute user content to a different provider after a failure.
        if let Some(model) = model {
            let entries = catalog.list().await.unwrap_or_default();
            let entry = entries.iter().find(|entry| entry.model == model);
            // Two model IDs under the same provider can route to different subscriptions.
            if matches!(self, Self::ActivityTitle)
                && model != *conversation
                && let Some(source) = entry.and_then(|entry| entry.source.as_ref())
                && let Some(active) = entries
                    .iter()
                    .find(|entry| entry.model == *conversation)
                    .and_then(|entry| entry.source.as_ref())
                && (source.provider_id != active.provider_id
                    || source.connection_id != active.connection_id)
            {
                return None;
            }
            return Some(TaskModelSelection {
                model,
                reasoning_effort: lightweight_effort(entry, effort),
            });
        }
        let candidates = catalog
            .lightweight_candidates(&conversation.provider)
            .await
            .ok()?;
        for entry in &candidates {
            if entry.model.provider == conversation.provider
                && entry.retirement.is_none()
                && entry.discovered != Some(false)
                && catalog
                    .current_access(&entry.model)
                    .await
                    .is_ok_and(|access| access != ModelAccess::Unknown)
            {
                return Some(TaskModelSelection {
                    model: entry.model.clone(),
                    reasoning_effort: lightweight_effort(Some(entry), effort),
                });
            }
        }
        None
    }
}

/// Titles and recaps favor the least expensive advertised effort unless the user chose one.
fn lightweight_effort(
    entry: Option<&ModelCatalogEntry>,
    requested: Option<ReasoningEffort>,
) -> Option<ReasoningEffort> {
    if entry.is_some_and(|entry| {
        entry.capabilities.reasoning == ash_protocol::CapabilitySupport::Unsupported
    }) {
        return None;
    }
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

#[cfg(test)]
#[path = "lightweight_model_tests.rs"]
mod tests;
