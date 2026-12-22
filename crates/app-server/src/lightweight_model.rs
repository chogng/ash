use crate::model_catalog::ModelCatalog;
use ash_app_server_protocol::protocol::model::ModelCatalogEntry;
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
    pub(crate) fn resolve<'a>(
        self,
        config: &ResolvedConfig,
        catalog: &dyn ModelCatalog,
        service: &'a dyn ModelService,
        conversation: &ModelRef,
    ) -> Option<LightweightModelService<'a>> {
        let selected = self.selection(config, catalog, conversation)?;
        Some(LightweightModelService::new(
            service,
            selected.model,
            selected.reasoning_effort,
        ))
    }

    fn selection(
        self,
        config: &ResolvedConfig,
        catalog: &dyn ModelCatalog,
        conversation: &ModelRef,
    ) -> Option<TaskModelSelection> {
        let task = match self {
            Self::ThreadTitle | Self::ActivityTitle => config.thread_title_model.as_ref(),
            Self::ThreadRecap => config.thread_recap_model.as_ref(),
        };
        // A saved destination is authoritative even if catalog discovery is unavailable.
        // Never silently reroute user content to a different provider after a failure.
        if let Some(selected) = task.or(config.lightweight_model.as_ref()) {
            let entries = catalog.list().unwrap_or_default();
            let entry = entries.iter().find(|entry| entry.model == selected.model);
            return Some(TaskModelSelection {
                model: selected.model.clone(),
                reasoning_effort: lightweight_effort(entry, selected.reasoning_effort),
            });
        }
        let candidates = catalog
            .lightweight_candidates(&conversation.provider)
            .ok()?;
        let entry = candidates.iter().find(|entry| {
            entry.model.provider == conversation.provider
                && entry.retirement.is_none()
                && entry.discovered != Some(false)
                && catalog
                    .current_access(&entry.model)
                    .is_ok_and(|access| access != ModelAccess::Unknown)
        })?;
        Some(TaskModelSelection {
            model: entry.model.clone(),
            reasoning_effort: lightweight_effort(Some(entry), None),
        })
    }
}

/// Titles and recaps favor the least expensive advertised effort unless the user chose one.
fn lightweight_effort(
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

#[cfg(test)]
#[path = "lightweight_model_tests.rs"]
mod tests;
