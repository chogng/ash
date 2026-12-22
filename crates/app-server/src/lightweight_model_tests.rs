use super::*;
use crate::model_catalog::ModelPreferencesCommand;
use crate::model_catalog::ModelPreferencesError;
use crate::model_catalog::UnavailableModelCatalog;
use ash_protocol::ModelId;
use ash_protocol::ModelInfo;
use ash_protocol::ProviderId;
use core_api::CoreError;

fn entry(provider: &str, name: &str) -> ModelCatalogEntry {
    let model = ModelRef::new(
        ProviderId::new(provider).unwrap(),
        ModelId::new(name).unwrap(),
    );
    let info = ModelInfo::new(model.model.clone(), name);
    ModelCatalogEntry::from_info(model, &info)
}

#[test]
fn lightweight_effort_uses_the_explicit_choice_or_a_supported_low_cost_level() {
    let mut model = entry("openai", "gpt-6-luna");
    model.supported_reasoning_efforts = [ReasoningEffort::Low, ReasoningEffort::High]
        .into_iter()
        .map(Into::into)
        .collect();

    assert_eq!(
        lightweight_effort(Some(&model), Some(ReasoningEffort::High)),
        Some(ReasoningEffort::High)
    );
    assert_eq!(
        lightweight_effort(Some(&model), None),
        Some(ReasoningEffort::Low)
    );
    assert_eq!(
        lightweight_effort(Some(&model), Some(ReasoningEffort::Max)),
        Some(ReasoningEffort::Low)
    );
}

struct Candidates(Vec<ModelCatalogEntry>);

impl ModelCatalog for Candidates {
    fn set_preferences(
        &self,
        _: ModelPreferencesCommand,
    ) -> Result<ash_config::ConfigCommandResult, ModelPreferencesError> {
        unreachable!()
    }
    fn list(&self) -> Result<Vec<ModelCatalogEntry>, CoreError> {
        Ok(self.0.clone())
    }
    fn lightweight_candidates(&self, _: &ProviderId) -> Result<Vec<ModelCatalogEntry>, CoreError> {
        Ok(self.0.clone())
    }
    fn current_access(&self, model: &ModelRef) -> Result<ModelAccess, CoreError> {
        Ok(if model.model.as_str() == "locked" {
            ModelAccess::Unknown
        } else {
            ModelAccess::ApiKey
        })
    }
    fn configured_default(&self) -> Result<Option<ModelRef>, CoreError> {
        Ok(None)
    }
}

fn choice(id: &str) -> TaskModelSelection {
    TaskModelSelection {
        model: entry("custom", id).model,
        reasoning_effort: Some(ReasoningEffort::High),
    }
}

#[test]
fn task_then_global_override_survives_an_empty_catalog() {
    let mut config = ResolvedConfig::from(&ash_config::UserConfigDocument::default());
    let conversation = entry("other", "main").model;
    let select = |task: LightweightTask, config: &ResolvedConfig| {
        task.selection(config, &UnavailableModelCatalog, &conversation)
    };
    assert!(select(LightweightTask::ActivityTitle, &config).is_none());
    config.lightweight_model = Some(choice("shared"));
    for task in [
        LightweightTask::ThreadTitle,
        LightweightTask::ActivityTitle,
        LightweightTask::ThreadRecap,
    ] {
        assert_eq!(select(task, &config), Some(choice("shared")));
    }
    config.thread_title_model = Some(choice("title"));
    config.thread_recap_model = Some(choice("recap"));
    assert_eq!(
        select(LightweightTask::ThreadTitle, &config),
        Some(choice("title"))
    );
    assert_eq!(
        select(LightweightTask::ActivityTitle, &config),
        Some(choice("title"))
    );
    assert_eq!(
        select(LightweightTask::ThreadRecap, &config),
        Some(choice("recap"))
    );
}

#[test]
fn automatic_stays_on_provider_and_skips_retiring_undiscovered_or_locked_candidates() {
    let mut retiring = entry("custom", "retiring");
    retiring.retirement = Some(ash_protocol::ModelRetirement {
        shutdown_date: None,
    });
    let mut absent = entry("custom", "absent");
    absent.discovered = Some(false);
    let mut catalog = Candidates(vec![
        entry("other", "small"),
        retiring,
        absent,
        entry("custom", "locked"),
    ]);
    let mut config = ResolvedConfig::from(&ash_config::UserConfigDocument::default());
    let conversation = entry("custom", "expensive").model;
    let select = |config: &ResolvedConfig, catalog: &Candidates| {
        LightweightTask::ThreadRecap.selection(config, catalog, &conversation)
    };
    assert!(select(&config, &catalog).is_none());
    catalog
        .0
        .extend([entry("custom", "first"), entry("custom", "second")]);
    assert_eq!(
        select(&config, &catalog).unwrap().model,
        choice("first").model
    );
    config.lightweight_model = Some(choice("override"));
    assert_eq!(select(&config, &catalog), Some(choice("override")));
}
