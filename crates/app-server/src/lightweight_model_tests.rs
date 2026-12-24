use super::*;
use crate::model_catalog::ModelPreferencesCommand;
use crate::model_catalog::ModelPreferencesError;
use crate::model_catalog::UnavailableModelCatalog;
use ash_app_server_protocol::protocol::model::ModelCatalogSource;
use ash_config::ActivityTitleProvider;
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

#[async_trait::async_trait]
impl ModelCatalog for Candidates {
    async fn set_preferences(
        &self,
        _: ModelPreferencesCommand,
    ) -> Result<ash_config::ConfigCommandResult, ModelPreferencesError> {
        unreachable!()
    }
    async fn list(&self) -> Result<Vec<ModelCatalogEntry>, CoreError> {
        Ok(self.0.clone())
    }
    async fn lightweight_candidates(
        &self,
        _: &ProviderId,
    ) -> Result<Vec<ModelCatalogEntry>, CoreError> {
        Ok(self.0.clone())
    }
    async fn current_access(&self, model: &ModelRef) -> Result<ModelAccess, CoreError> {
        Ok(if model.model.as_str() == "locked" {
            ModelAccess::Unknown
        } else {
            ModelAccess::ApiKey
        })
    }
    async fn configured_default(&self) -> Result<Option<ModelRef>, CoreError> {
        Ok(None)
    }
}

fn choice(id: &str) -> TaskModelSelection {
    TaskModelSelection {
        model: entry("custom", id).model,
        reasoning_effort: Some(ReasoningEffort::High),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn explicit_task_models_survive_an_empty_catalog_without_affecting_other_tasks() {
    let mut config = ResolvedConfig::from(&ash_config::UserConfigDocument::default());
    let conversation = entry("other", "main").model;
    let select = async |task: LightweightTask, config: &ResolvedConfig| {
        task.selection(config, &UnavailableModelCatalog, &conversation)
            .await
    };
    assert!(
        select(LightweightTask::ActivityTitle, &config)
            .await
            .is_none()
    );
    config.thread_title_model = Some(choice("title"));
    config.thread_recap_model = Some(choice("recap"));
    assert_eq!(
        select(LightweightTask::ThreadTitle, &config).await,
        Some(choice("title"))
    );
    assert!(
        select(LightweightTask::ActivityTitle, &config)
            .await
            .is_none()
    );
    assert_eq!(
        select(LightweightTask::ThreadRecap, &config).await,
        Some(choice("recap"))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn activity_title_auto_uses_only_overrides_for_the_conversation_provider() {
    let main = entry("custom", "main").model;
    let mut small = entry("custom", "small");
    small.supported_reasoning_efforts = [ReasoningEffort::None, ReasoningEffort::Low]
        .into_iter()
        .map(Into::into)
        .collect();
    let catalog = Candidates(vec![entry("other", "small"), small]);
    let mut config = ResolvedConfig::default();
    config.thread_title_model = Some(choice("session-title"));
    config.activity_title.providers.insert(
        ProviderId::new("other").unwrap(),
        ActivityTitleProvider {
            model: ModelId::new("unrelated").unwrap(),
        },
    );
    let select = async |config: &ResolvedConfig| {
        LightweightTask::ActivityTitle
            .selection(config, &catalog, &main)
            .await
            .unwrap()
    };
    assert_eq!(
        select(&config).await,
        TaskModelSelection {
            model: choice("small").model,
            reasoning_effort: Some(ReasoningEffort::Low),
        }
    );
    config.activity_title.providers.insert(
        main.provider.clone(),
        ActivityTitleProvider {
            model: ModelId::new("scoped").unwrap(),
        },
    );
    config.activity_title.reasoning_effort = ReasoningEffort::Minimal;
    assert_eq!(
        select(&config).await,
        TaskModelSelection {
            model: choice("scoped").model,
            reasoning_effort: Some(ReasoningEffort::Minimal),
        }
    );
    assert_eq!(
        LightweightTask::ThreadTitle
            .selection(&config, &catalog, &main)
            .await,
        Some(choice("session-title"))
    );
    assert_eq!(
        LightweightTask::ThreadRecap
            .selection(&config, &catalog, &main)
            .await
            .unwrap()
            .model,
        choice("small").model
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn activity_title_override_cannot_change_the_resolved_connection() {
    let routed = |name: &str, connection: &str| {
        let mut item = entry("custom", name);
        item.source = Some(ModelCatalogSource {
            provider_id: item.model.provider.clone(),
            connection_id: ash_protocol::ModelConnectionId::new(connection).unwrap(),
            metadata: ash_protocol::ModelMetadataQuality::UserConfigured,
        });
        item
    };
    let main = routed("main", "first");
    let mut catalog = Candidates(vec![main.clone(), routed("scoped", "second")]);
    let mut config = ResolvedConfig::default();
    config.activity_title.providers.insert(
        main.model.provider.clone(),
        ActivityTitleProvider {
            model: ModelId::new("scoped").unwrap(),
        },
    );
    assert!(
        LightweightTask::ActivityTitle
            .selection(&config, &catalog, &main.model)
            .await
            .is_none()
    );
    catalog.0[1] = routed("scoped", "first");
    assert_eq!(
        LightweightTask::ActivityTitle
            .selection(&config, &catalog, &main.model)
            .await
            .unwrap()
            .model,
        choice("scoped").model
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn activity_title_off_and_current_bypass_automatic_selection() {
    let mut main = entry("custom", "main");
    main.supported_reasoning_efforts = [
        ReasoningEffort::Minimal,
        ReasoningEffort::Low,
        ReasoningEffort::High,
    ]
    .into_iter()
    .map(Into::into)
    .collect();
    let catalog = Candidates(vec![entry("custom", "small"), main.clone()]);
    let mut config = ResolvedConfig::default();
    let select = async |config: &ResolvedConfig| {
        LightweightTask::ActivityTitle
            .selection(config, &catalog, &main.model)
            .await
    };
    config.activity_title.providers.insert(
        main.model.provider.clone(),
        ActivityTitleProvider {
            model: ModelId::new("scoped").unwrap(),
        },
    );
    config.activity_title.mode = ActivityTitleMode::Off;
    assert!(select(&config).await.is_none());
    config.activity_title.mode = ActivityTitleMode::Current;
    assert_eq!(
        select(&config).await,
        Some(TaskModelSelection {
            model: main.model.clone(),
            reasoning_effort: Some(ReasoningEffort::Low),
        })
    );
    config.activity_title.reasoning_effort = ReasoningEffort::High;
    assert_eq!(select(&config).await, Some(choice("main")));
    config.activity_title.reasoning_effort = ReasoningEffort::Max;
    assert_eq!(
        select(&config).await.unwrap().reasoning_effort,
        Some(ReasoningEffort::Minimal)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn activity_title_skips_effort_for_models_without_reasoning() {
    let mut small = entry("custom", "small");
    small.capabilities.reasoning = ash_protocol::CapabilitySupport::Unsupported;
    let selected = LightweightTask::ActivityTitle
        .selection(
            &ResolvedConfig::default(),
            &Candidates(vec![small]),
            &choice("main").model,
        )
        .await
        .unwrap();
    assert_eq!(selected.reasoning_effort, None);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn automatic_stays_on_provider_and_skips_retiring_undiscovered_or_locked_candidates() {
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
    let config = ResolvedConfig::default();
    let conversation = entry("custom", "expensive").model;
    let other = entry("other", "main").model;
    let tasks = [
        LightweightTask::ThreadTitle,
        LightweightTask::ActivityTitle,
        LightweightTask::ThreadRecap,
    ];
    for task in tasks {
        assert!(
            task.selection(&config, &catalog, &conversation)
                .await
                .is_none()
        );
        assert_eq!(
            task.selection(&config, &catalog, &other)
                .await
                .unwrap()
                .model,
            entry("other", "small").model
        );
    }
    catalog
        .0
        .extend([entry("custom", "first"), entry("custom", "second")]);
    for task in tasks {
        assert_eq!(
            task.selection(&config, &catalog, &conversation)
                .await
                .unwrap()
                .model,
            choice("first").model
        );
    }
}
