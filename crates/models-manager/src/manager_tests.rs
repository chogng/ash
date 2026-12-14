use crate::CatalogDiscoveryOutcome;
use crate::CatalogFreshnessPolicy;
use crate::CatalogNotModified;
use crate::CatalogQuery;
use crate::CatalogReadPolicy;
use crate::CatalogReadSource;
use crate::CatalogScopeKey;
use crate::CatalogSourceError;
use crate::CatalogSourceErrorKind;
use crate::CatalogSourceFuture;
use crate::CatalogSourceScopeId;
use crate::CatalogWarningCode;
use crate::DiscoveredCatalog;
use crate::DiscoveredModel;
use crate::DiscoveryCoverage;
use crate::ModelCapabilitiesPatch;
use crate::ModelCatalogEntry;
use crate::ModelCatalogSource;
use crate::ModelMetadataPatch;
use crate::ModelRequirements;
use crate::ModelsManager;
use crate::ModelsManagerError;
use crate::UnknownCapabilityPolicy;
use crate::cache::Clock;
use ash_protocol::CapabilitySupport;
use ash_protocol::ContextWindow;
use ash_protocol::ModelAvailability;
use ash_protocol::ModelCatalogFreshness;
use ash_protocol::ModelId;
use ash_protocol::ModelInfo;
use ash_protocol::ModelMetadataQuality;
use ash_protocol::ModelRef;
use ash_protocol::ProviderId;
use ash_protocol::ReasoningEffort;
use model_provider_info::ApiProfile;
use model_provider_info::EndpointPolicy;
use model_provider_info::ModelCatalogPolicy;
use model_provider_info::ProviderAdapter;
use model_provider_info::ProviderConfigRegistry;
use model_provider_info::ProviderDefinition;
use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;
use std::time::Duration;
use std::time::SystemTime;
use tokio::sync::Notify;

const START: SystemTime = SystemTime::UNIX_EPOCH;

#[derive(Default)]
struct QueueSource {
    outcomes: Mutex<VecDeque<Result<CatalogDiscoveryOutcome, CatalogSourceError>>>,
    calls: AtomicUsize,
}

impl QueueSource {
    fn new(
        outcomes: impl IntoIterator<Item = Result<CatalogDiscoveryOutcome, CatalogSourceError>>,
    ) -> Self {
        Self {
            outcomes: Mutex::new(outcomes.into_iter().collect()),
            calls: AtomicUsize::new(0),
        }
    }
}

impl ModelCatalogSource for QueueSource {
    fn discover<'a>(&'a self, _: crate::CatalogDiscoveryRequest) -> CatalogSourceFuture<'a> {
        Box::pin(async move {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.outcomes
                .lock()
                .unwrap()
                .pop_front()
                .expect("test source must have an outcome")
        })
    }
}

struct GatedSource {
    calls: AtomicUsize,
    release: Notify,
    observed_at: SystemTime,
}

impl ModelCatalogSource for GatedSource {
    fn discover<'a>(&'a self, request: crate::CatalogDiscoveryRequest) -> CatalogSourceFuture<'a> {
        Box::pin(async move {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.release.notified().await;
            Ok(CatalogDiscoveryOutcome::Modified(DiscoveredCatalog::new(
                request.scope().clone(),
                DiscoveryCoverage::Partial,
                self.observed_at,
            )))
        })
    }
}

struct FakeClock {
    now: Mutex<SystemTime>,
}

impl FakeClock {
    fn new(now: SystemTime) -> Self {
        Self {
            now: Mutex::new(now),
        }
    }

    fn advance(&self, duration: Duration) {
        let mut now = self.now.lock().unwrap();
        *now += duration;
    }
}

impl Clock for FakeClock {
    fn now(&self) -> SystemTime {
        *self.now.lock().unwrap()
    }
}

#[test]
fn gpt_6_1_sol_is_selectable_and_resolves_its_declared_metadata() {
    let manager = ModelsManager::new(ProviderConfigRegistry::builtin());
    let model = model_ref("openai", "gpt-6.1-sol");
    let entries = manager
        .list_static(&[provider_id("openai")], &CatalogQuery::selectable())
        .unwrap();
    assert!(entries.iter().any(|entry| entry.model() == &model));
    let resolved = manager
        .resolve_static(&model, &ModelRequirements::agent())
        .unwrap();
    let info = resolved.entry().info();
    assert_eq!(info.display_name, "gpt-6.1-sol");
    assert_eq!(info.context_window, ContextWindow::Known(872_000));
    assert_eq!(info.capabilities.tools, CapabilitySupport::Supported);
    assert_eq!(info.default_reasoning_effort, Some(ReasoningEffort::Medium));
    assert!(
        !info
            .supported_reasoning_efforts
            .iter()
            .any(|option| option.effort == ReasoningEffort::None)
    );
    assert!(
        !info
            .supported_reasoning_efforts
            .iter()
            .any(|option| option.effort == ReasoningEffort::Minimal)
    );
}

#[test]
fn static_catalog_is_sorted_and_honors_provider_listing_policy() {
    let manager = ModelsManager::new(registry());
    let strict = provider_id("strict");
    let flexible = provider_id("flexible");
    let entries = manager
        .list_static(
            &[strict.clone(), flexible.clone()],
            &CatalogQuery::selectable(),
        )
        .unwrap();

    assert_eq!(
        entries
            .iter()
            .map(|entry| entry.model().to_owned())
            .collect::<Vec<_>>(),
        vec![model_ref("strict", "alpha"), model_ref("strict", "ash"),]
    );
    assert!(matches!(
        manager.resolve_static(&model_ref("strict", "other"), &ModelRequirements::agent()),
        Err(ModelsManagerError::ModelNotListed { .. })
    ));
    let unlisted = manager
        .resolve_static(
            &model_ref("flexible", "custom-model"),
            &ModelRequirements::agent(),
        )
        .unwrap();
    assert_eq!(
        unlisted.entry().metadata_quality(),
        ModelMetadataQuality::Unknown
    );
    assert!(
        unlisted
            .warnings()
            .iter()
            .any(|warning| warning.code() == CatalogWarningCode::UnlistedModel)
    );
}

#[tokio::test]
async fn effective_model_info_uses_the_live_window_without_rewriting_the_scope() {
    let manager = ModelsManager::new(registry());
    let scope = dynamic_scope("strict", "account-a");
    let source = Arc::new(QueueSource::new([Ok(modified(
        &scope,
        DiscoveryCoverage::Partial,
        [
            DiscoveredModel::new(model_id("alpha")).with_metadata(ModelMetadataPatch {
                context_window: Some(ContextWindow::Known(64_000)),
                ..Default::default()
            }),
        ],
    ))]));
    let snapshot = manager.refresh(scope.clone(), source).await.unwrap();
    let mut config = model_provider_info::ModelProviderConfig::new(provider_id("strict"));
    config.model_context.insert(
        model_id("alpha"),
        model_provider_info::ModelContextConfig {
            context_window: Some(100_000),
            long_context: None,
            auto_compact_token_limit: Some(90_000),
        },
    );
    let resolved = manager
        .resolve(&scope, &model_id("alpha"), &ModelRequirements::agent())
        .unwrap();
    let info = resolved.entry().model_info(&config).unwrap();
    assert_eq!(info.context_window, ContextWindow::Known(64_000));
    assert_eq!(info.auto_compact_token_limit, Some(57_600));
    assert_eq!(
        resolved.entry().provenance().context_window,
        Some(crate::MetadataSource::ProviderLive)
    );
    assert_eq!(manager.snapshot(&scope).unwrap(), snapshot);
}

#[tokio::test]
async fn partial_absence_is_preserved_but_complete_absence_is_unavailable() {
    let manager = ModelsManager::new(registry());
    let scope = dynamic_scope("strict", "account-a");
    let partial = modified(
        &scope,
        DiscoveryCoverage::Partial,
        [DiscoveredModel::new(model_id("alpha"))],
    );
    let complete = modified(
        &scope,
        DiscoveryCoverage::CompleteAgentCatalog,
        [DiscoveredModel::new(model_id("alpha"))],
    );
    let source = Arc::new(QueueSource::new([Ok(partial), Ok(complete)]));

    manager
        .refresh(scope.clone(), source.clone())
        .await
        .unwrap();
    let partial_snapshot = manager.snapshot(&scope).unwrap();
    assert_eq!(
        availability(&partial_snapshot, "alpha"),
        ModelAvailability::Available
    );
    assert_eq!(
        availability(&partial_snapshot, "ash"),
        ModelAvailability::Unverified
    );

    manager.refresh(scope.clone(), source).await.unwrap();
    let complete_snapshot = manager.snapshot(&scope).unwrap();
    assert_eq!(
        availability(&complete_snapshot, "alpha"),
        ModelAvailability::Available
    );
    assert_eq!(
        availability(&complete_snapshot, "ash"),
        ModelAvailability::Unavailable
    );
}

#[tokio::test]
async fn discovered_list_uses_latest_observation_without_static_seeds() {
    let manager = ModelsManager::new(registry());
    let scope = dynamic_scope("strict", "account-a");
    let source = Arc::new(QueueSource::new([
        Ok(modified(
            &scope,
            DiscoveryCoverage::Partial,
            [DiscoveredModel::new(model_id("alpha"))],
        )),
        Ok(modified(
            &scope,
            DiscoveryCoverage::Partial,
            [DiscoveredModel::new(model_id("remote"))],
        )),
    ]));

    assert!(
        manager
            .list_discovered(&[scope.clone()], &CatalogQuery::selectable())
            .unwrap()
            .is_empty()
    );
    manager
        .refresh(scope.clone(), source.clone())
        .await
        .unwrap();
    assert_eq!(
        manager
            .list_discovered(&[scope.clone()], &CatalogQuery::selectable())
            .unwrap()
            .iter()
            .map(|entry| entry.model().model.clone())
            .collect::<Vec<_>>(),
        vec![model_id("alpha")]
    );
    manager.refresh(scope.clone(), source).await.unwrap();
    assert_eq!(
        manager
            .list_discovered(&[scope], &CatalogQuery::selectable())
            .unwrap()
            .iter()
            .map(|entry| entry.model().model.clone())
            .collect::<Vec<_>>(),
        vec![model_id("remote")]
    );
}

#[tokio::test]
async fn discovered_entries_keep_catalog_order() {
    let manager = ModelsManager::new(registry());
    let scope = dynamic_scope("strict", "account-a");
    let source = Arc::new(QueueSource::new([Ok(modified(
        &scope,
        DiscoveryCoverage::Partial,
        [
            DiscoveredModel::new(model_id("later-alphabetically")),
            DiscoveredModel::new(model_id("earlier-alphabetically")),
        ],
    ))]));

    manager.refresh(scope.clone(), source).await.unwrap();
    let entries = manager
        .list_discovered(&[scope], &CatalogQuery::selectable())
        .unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].model().model, model_id("earlier-alphabetically"));
    assert_eq!(entries[0].catalog_order(), Some(1));
    assert_eq!(entries[1].model().model, model_id("later-alphabetically"));
    assert_eq!(entries[1].catalog_order(), Some(0));
}

#[tokio::test]
async fn unknown_live_fields_do_not_erase_known_seed_metadata() {
    let manager = ModelsManager::new(registry());
    let scope = dynamic_scope("strict", "account-a");
    let patch = ModelMetadataPatch {
        context_window: Some(ContextWindow::Unknown),
        capabilities: ModelCapabilitiesPatch {
            tools: Some(CapabilitySupport::Unknown),
            ..ModelCapabilitiesPatch::default()
        },
        ..ModelMetadataPatch::default()
    };
    let source = Arc::new(QueueSource::new([Ok(modified(
        &scope,
        DiscoveryCoverage::Partial,
        [DiscoveredModel::new(model_id("alpha")).with_metadata(patch)],
    ))]));

    manager.refresh(scope.clone(), source).await.unwrap();
    let snapshot = manager.snapshot(&scope).unwrap();
    let alpha = snapshot
        .entries()
        .iter()
        .find(|entry| entry.model().model == model_id("alpha"))
        .unwrap();
    assert_eq!(alpha.info().context_window, ContextWindow::Known(128_000));
    assert_eq!(
        alpha.info().capabilities.tools,
        CapabilitySupport::Supported
    );
    assert_eq!(
        alpha.info().recommended_for,
        vec![ash_protocol::ModelPurpose::Advisor]
    );
}

#[tokio::test]
async fn freshness_transitions_change_generation_without_sleeping() {
    let clock = Arc::new(FakeClock::new(START));
    let manager = ModelsManager::with_clock(
        registry(),
        CatalogFreshnessPolicy::new(Duration::from_secs(10), Duration::from_secs(20)),
        clock.clone(),
    );
    let scope = dynamic_scope("strict", "account-a");
    let source = Arc::new(QueueSource::new([Ok(modified_at(
        &scope,
        DiscoveryCoverage::Partial,
        [],
        START,
    ))]));
    let fresh = manager.refresh(scope.clone(), source).await.unwrap();
    assert_eq!(fresh.freshness(), ModelCatalogFreshness::Fresh);

    clock.advance(Duration::from_secs(11));
    let stale = manager.snapshot(&scope).unwrap();
    assert_eq!(stale.freshness(), ModelCatalogFreshness::StaleUsable);
    assert!(stale.generation() > fresh.generation());

    clock.advance(Duration::from_secs(10));
    let expired = manager.snapshot(&scope).unwrap();
    assert_eq!(expired.freshness(), ModelCatalogFreshness::Expired);
    assert!(expired.generation() > stale.generation());
}

#[tokio::test]
async fn not_modified_keeps_generation_when_snapshot_is_already_fresh() {
    let manager = ModelsManager::new(registry());
    let scope = dynamic_scope("strict", "account-a");
    let source = Arc::new(QueueSource::new([
        Ok(modified(
            &scope,
            DiscoveryCoverage::Partial,
            [DiscoveredModel::new(model_id("alpha"))],
        )),
        Ok(CatalogDiscoveryOutcome::NotModified(
            CatalogNotModified::new(scope.clone(), SystemTime::now()),
        )),
    ]));
    let first = manager
        .refresh(scope.clone(), source.clone())
        .await
        .unwrap();
    let second = manager.refresh(scope, source).await.unwrap();

    assert_eq!(second.generation(), first.generation());
}

#[tokio::test]
async fn concurrent_refreshes_for_one_scope_are_singleflight() {
    let manager = ModelsManager::new(registry());
    let scope = dynamic_scope("strict", "account-a");
    let source = Arc::new(GatedSource {
        calls: AtomicUsize::new(0),
        release: Notify::new(),
        observed_at: SystemTime::now(),
    });
    let releaser = {
        let source = source.clone();
        tokio::spawn(async move {
            while source.calls.load(Ordering::SeqCst) == 0 {
                tokio::task::yield_now().await;
            }
            tokio::task::yield_now().await;
            source.release.notify_one();
        })
    };
    let first = manager.refresh(scope.clone(), source.clone());
    let second = manager.refresh(scope, source.clone());
    let (first, second) = tokio::join!(first, second);
    releaser.await.unwrap();

    assert_eq!(source.calls.load(Ordering::SeqCst), 1);
    assert_eq!(first.unwrap().generation(), second.unwrap().generation());
}

#[tokio::test]
async fn authentication_failure_retains_metadata_and_downgrades_live_availability() {
    let manager = ModelsManager::new(registry());
    let scope = dynamic_scope("strict", "account-a");
    let source = Arc::new(QueueSource::new([
        Ok(modified(
            &scope,
            DiscoveryCoverage::CompleteAgentCatalog,
            [DiscoveredModel::new(model_id("alpha"))],
        )),
        Err(CatalogSourceError::new(
            CatalogSourceErrorKind::Authentication,
            "credential rejected",
        )),
    ]));
    manager
        .refresh(scope.clone(), source.clone())
        .await
        .unwrap();

    assert!(manager.refresh(scope.clone(), source).await.is_err());
    let fallback = manager.snapshot(&scope).unwrap();

    assert_eq!(
        availability(&fallback, "alpha"),
        ModelAvailability::Unverified
    );
    assert_eq!(
        fallback
            .entries()
            .iter()
            .find(|entry| entry.model().model == model_id("alpha"))
            .unwrap()
            .info()
            .context_window,
        ContextWindow::Known(128_000)
    );
    assert!(
        fallback
            .warnings()
            .iter()
            .any(|warning| warning.code() == CatalogWarningCode::AuthenticationRequired)
    );
}

#[tokio::test]
async fn require_fresh_performs_first_discovery_for_a_dynamic_scope() {
    let manager = ModelsManager::new(registry());
    let scope = dynamic_scope("strict", "account-a");
    let source = Arc::new(QueueSource::new([Ok(modified(
        &scope,
        DiscoveryCoverage::Partial,
        [DiscoveredModel::new(model_id("alpha"))],
    ))]));

    let snapshot = manager
        .read(
            scope,
            CatalogReadPolicy::RequireFresh,
            CatalogReadSource::dynamic(source.clone()),
        )
        .await
        .unwrap();

    assert_eq!(source.calls.load(Ordering::SeqCst), 1);
    assert_eq!(snapshot.freshness(), ModelCatalogFreshness::Fresh);
}

#[test]
fn required_unknown_capability_can_be_excluded() {
    let manager = ModelsManager::new(registry());
    let requirements = ModelRequirements::agent()
        .require_capability(crate::ModelCapability::Reasoning)
        .with_unknown_capability_policy(UnknownCapabilityPolicy::Exclude);

    assert!(matches!(
        manager.resolve_static(&model_ref("strict", "ash"), &requirements),
        Err(ModelsManagerError::CapabilityUnknown { .. })
    ));
}

#[test]
fn automatic_selection_preserves_order_and_requires_tools_media_and_budget() {
    use ash_protocol::ModelInputModality;

    let mut text = ModelInfo::new(model_id("text"), "Text");
    text.capabilities.tools = CapabilitySupport::Supported;
    text.settings.input_modalities = Some(vec![ModelInputModality::Text]);
    let mut image = text.clone();
    image.id = model_id("image");
    image.settings.input_modalities =
        Some(vec![ModelInputModality::Text, ModelInputModality::Image]);
    let mut unknown_tools = image.clone();
    unknown_tools.id = model_id("unknown-tools");
    unknown_tools.capabilities.tools = CapabilitySupport::Unknown;
    let mut unsupported_agent = image.clone();
    unsupported_agent.id = model_id("unsupported-agent");
    unsupported_agent.capabilities.agent_mode = CapabilitySupport::Unsupported;
    let manager = ModelsManager::new(
        ProviderConfigRegistry::from_definitions([definition(
            "strict",
            ModelCatalogPolicy::ListedOnly,
        )
        .with_models([text, image, unknown_tools, unsupported_agent])])
        .unwrap(),
    );
    let entry = |name| {
        manager
            .resolve_static(&model_ref("strict", name), &ModelRequirements::agent())
            .unwrap()
            .entry()
            .clone()
    };
    let select = |candidates: Vec<(ModelCatalogEntry, u32)>, modalities: &[ModelInputModality]| {
        crate::select_automatic_model(
            candidates
                .into_iter()
                .map(|(entry, usable)| (entry.model().clone(), entry, usable)),
            1000,
            modalities,
        )
    };
    let configured = model_ref("configured", "image");
    assert_eq!(
        crate::select_automatic_model([(configured.clone(), entry("image"), 2000)], 1000, &[]),
        Some(configured)
    );
    assert_eq!(
        select(vec![(entry("text"), 1000), (entry("image"), 2000)], &[]),
        Some(model_ref("strict", "text"))
    );
    assert_eq!(
        select(vec![(entry("text"), 999), (entry("image"), 2000)], &[]),
        Some(model_ref("strict", "image"))
    );
    assert_eq!(
        select(
            vec![
                (entry("text"), 2000),
                (entry("unknown-tools"), 2000),
                (entry("unsupported-agent"), 2000),
                (entry("image"), 2000),
            ],
            &[ModelInputModality::Image]
        ),
        Some(model_ref("strict", "image"))
    );
    assert_eq!(
        select(vec![(entry("text"), 2000)], &[ModelInputModality::Audio]),
        None
    );
    assert_eq!(select(Vec::new(), &[]), None);
}

fn registry() -> ProviderConfigRegistry {
    let mut alpha = ModelInfo::new(model_id("alpha"), "Alpha");
    alpha.context_window = ContextWindow::Known(128_000);
    alpha.capabilities.tools = CapabilitySupport::Supported;
    alpha.recommended_for = vec![ash_protocol::ModelPurpose::Advisor];
    let ash = ModelInfo::new(model_id("ash"), "Ash");
    ProviderConfigRegistry::from_definitions([
        definition("strict", ModelCatalogPolicy::ListedOnly).with_models([ash, alpha]),
        definition("flexible", ModelCatalogPolicy::AllowUnlisted),
    ])
    .unwrap()
}

fn definition(id: &str, policy: ModelCatalogPolicy) -> ProviderDefinition {
    ProviderDefinition::new(
        provider_id(id),
        id,
        ProviderAdapter::OpenAiCompatible,
        ApiProfile::OpenAiChatCompletions,
        EndpointPolicy::ConfiguredOnly,
        policy,
    )
}

fn modified(
    scope: &CatalogScopeKey,
    coverage: DiscoveryCoverage,
    models: impl IntoIterator<Item = DiscoveredModel>,
) -> CatalogDiscoveryOutcome {
    modified_at(scope, coverage, models, SystemTime::now())
}

fn modified_at(
    scope: &CatalogScopeKey,
    coverage: DiscoveryCoverage,
    models: impl IntoIterator<Item = DiscoveredModel>,
    observed_at: SystemTime,
) -> CatalogDiscoveryOutcome {
    CatalogDiscoveryOutcome::Modified(
        DiscoveredCatalog::new(scope.clone(), coverage, observed_at).with_models(models),
    )
}

fn dynamic_scope(provider: &str, scope: &str) -> CatalogScopeKey {
    CatalogScopeKey::new(
        provider_id(provider),
        CatalogSourceScopeId::new(scope).unwrap(),
    )
}

fn availability(snapshot: &crate::ModelCatalogSnapshot, model: &str) -> ModelAvailability {
    snapshot
        .entries()
        .iter()
        .find(|entry| entry.model().model == model_id(model))
        .unwrap()
        .availability()
}

fn model_ref(provider: &str, model: &str) -> ModelRef {
    ModelRef::new(provider_id(provider), model_id(model))
}

fn provider_id(value: &str) -> ProviderId {
    ProviderId::new(value).unwrap()
}

fn model_id(value: &str) -> ModelId {
    ModelId::new(value).unwrap()
}

#[tokio::test]
async fn changed_provider_definitions_replace_seed_cache_and_keep_unaffected_discovery() {
    let manager = ModelsManager::new(registry());
    assert_eq!(
        manager
            .static_snapshot(&provider_id("strict"))
            .unwrap()
            .entries()
            .len(),
        2
    );
    let scope = dynamic_scope("flexible", "endpoint");
    let source = Arc::new(QueueSource::new([Ok(modified(
        &scope,
        DiscoveryCoverage::CompleteAgentCatalog,
        [DiscoveredModel::new(model_id("remote"))],
    ))]));
    manager
        .refresh(scope.clone(), source.clone())
        .await
        .unwrap();
    let changed = ProviderConfigRegistry::from_definitions([
        definition("strict", ModelCatalogPolicy::ListedOnly)
            .with_models([ModelInfo::new(model_id("replacement"), "Replacement")]),
        definition("flexible", ModelCatalogPolicy::AllowUnlisted),
    ])
    .unwrap();
    let updated = manager.with_registry(changed);
    let snapshot = updated.static_snapshot(&provider_id("strict")).unwrap();
    assert!(snapshot.generation() > crate::CatalogGeneration::INITIAL);
    assert_eq!(snapshot.entries().len(), 1);
    assert_eq!(snapshot.entries()[0].model().model, model_id("replacement"));
    assert_eq!(
        updated.snapshot(&scope).unwrap().entries()[0].model().model,
        model_id("remote")
    );
    assert_eq!(
        manager
            .static_snapshot(&provider_id("strict"))
            .unwrap()
            .entries()
            .len(),
        2
    );
    assert_eq!(
        updated
            .static_snapshot(&provider_id("strict"))
            .unwrap()
            .entries()
            .len(),
        1
    );
    assert_eq!(source.calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn provider_names_override_bundled_metadata_and_survive_cache_restore() {
    let directory = tempfile::tempdir().unwrap();
    let manager = || {
        ModelsManager::new(ProviderConfigRegistry::builtin())
            .with_disk_cache(directory.path().into())
    };
    let scope = dynamic_scope("openai", "subscription");
    let discovered = |id, name: &str| {
        DiscoveredModel::new(model_id(id)).with_metadata(ModelMetadataPatch {
            display_name: Some(name.into()),
            ..Default::default()
        })
    };
    let current = manager();
    let live = current
        .refresh(
            scope.clone(),
            Arc::new(QueueSource::new([Ok(modified(
                &scope,
                DiscoveryCoverage::Partial,
                [
                    discovered("gpt-6.1-sol", "GPT-6.1 Sol"),
                    discovered("remote-only", "Provider model"),
                    discovered("gpt-6-luna", " "),
                    DiscoveredModel::new(model_id("id-only")),
                ],
            ))])),
        )
        .await
        .unwrap();
    let restored = manager().snapshot(&scope).unwrap();
    for snapshot in [live, restored] {
        for (id, name) in [
            ("gpt-6.1-sol", "GPT-6.1 Sol"),
            ("remote-only", "Provider model"),
            ("gpt-6-luna", "gpt-6-luna"),
            ("id-only", "id-only"),
        ] {
            let entry = snapshot
                .entries()
                .iter()
                .find(|entry| entry.model().model == model_id(id))
                .unwrap();
            assert_eq!(entry.info().display_name, name);
        }
    }
    let id_only = current
        .refresh(
            scope.clone(),
            Arc::new(QueueSource::new([Ok(modified(
                &scope,
                DiscoveryCoverage::Partial,
                [DiscoveredModel::new(model_id("gpt-6.1-sol"))],
            ))])),
        )
        .await
        .unwrap();
    for snapshot in [id_only, manager().snapshot(&scope).unwrap()] {
        let row = snapshot
            .entries()
            .iter()
            .find(|entry| entry.model().model == model_id("gpt-6.1-sol"))
            .unwrap();
        assert_eq!(row.info().display_name, "gpt-6.1-sol");
        assert_eq!(row.info().capabilities.tools, CapabilitySupport::Supported);
    }
}

#[tokio::test]
async fn disk_cache_restores_each_subscription_scope_after_restart() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("models");
    let manager = ModelsManager::new(registry()).with_disk_cache(directory.clone());
    for (scope_name, model_name) in [("account-a", "alpha-a"), ("account-b", "alpha-b")] {
        let scope = dynamic_scope("flexible", scope_name);
        manager
            .refresh(
                scope.clone(),
                Arc::new(QueueSource::new([Ok(modified(
                    &scope,
                    DiscoveryCoverage::CompleteAgentCatalog,
                    [DiscoveredModel::new(model_id(model_name)).with_metadata(
                        ModelMetadataPatch {
                            display_name: Some(format!("Model {model_name}")),
                            settings: ash_protocol::ModelSettings {
                                input_modalities: Some(vec![
                                    ash_protocol::ModelInputModality::Text,
                                ]),
                                acceleration: Some(ash_protocol::ModelAcceleration::Speed {
                                    speed: ash_protocol::ModelSpeed::Fast,
                                    name: "Fast".into(),
                                    description: "Faster responses".into(),
                                }),
                                ..Default::default()
                            },
                            ..Default::default()
                        },
                    )],
                ))])),
            )
            .await
            .unwrap();
    }

    assert!(directory.join("flexible.json").is_file());
    let restarted = ModelsManager::new(registry()).with_disk_cache(directory);
    for (scope_name, model_name) in [("account-a", "alpha-a"), ("account-b", "alpha-b")] {
        let scope = dynamic_scope("flexible", scope_name);
        let snapshot = restarted.snapshot(&scope).unwrap();
        assert_eq!(snapshot.entries().len(), 1);
        assert_eq!(snapshot.entries()[0].model().model, model_id(model_name));
        assert_eq!(
            snapshot.entries()[0].metadata_quality(),
            ash_protocol::ModelMetadataQuality::PersistedObservation
        );
        assert_eq!(
            snapshot.entries()[0].provenance().display_name,
            Some(crate::MetadataSource::PersistedObservation)
        );
        assert_eq!(
            snapshot.entries()[0].availability(),
            ModelAvailability::Available
        );
        assert_eq!(
            snapshot.entries()[0].info().display_name,
            format!("Model {model_name}")
        );
        assert_eq!(
            snapshot.entries()[0].info().settings.input_modalities,
            Some(vec![ash_protocol::ModelInputModality::Text])
        );
        assert!(matches!(
            &snapshot.entries()[0].info().settings.acceleration,
            Some(ash_protocol::ModelAcceleration::Speed {
                speed: ash_protocol::ModelSpeed::Fast,
                ..
            })
        ));
        assert_eq!(
            restarted
                .list_discovered(&[scope], &CatalogQuery::selectable())
                .unwrap()
                .iter()
                .map(|entry| entry.model().model.clone())
                .collect::<Vec<_>>(),
            vec![model_id(model_name)]
        );
    }
    assert!(
        restarted
            .snapshot(&dynamic_scope("flexible", "account-c"))
            .unwrap()
            .entries()
            .is_empty()
    );
}

#[tokio::test]
async fn previous_catalog_cache_version_requires_a_new_observation() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("models");
    let scope = dynamic_scope("flexible", "account-a");
    let manager = ModelsManager::new(registry()).with_disk_cache(directory.clone());
    manager
        .refresh(
            scope.clone(),
            Arc::new(QueueSource::new([Ok(modified(
                &scope,
                DiscoveryCoverage::CompleteAgentCatalog,
                [DiscoveredModel::new(model_id("previous-model"))],
            ))])),
        )
        .await
        .unwrap();
    let path = directory.join("flexible.json");
    let mut document: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    document["schema_version"] = serde_json::json!(3);
    std::fs::write(path, serde_json::to_vec(&document).unwrap()).unwrap();

    let restarted = ModelsManager::new(registry()).with_disk_cache(directory);
    assert!(restarted.snapshot(&scope).unwrap().entries().is_empty());
    restarted
        .refresh(
            scope.clone(),
            Arc::new(QueueSource::new([Ok(modified(
                &scope,
                DiscoveryCoverage::CompleteAgentCatalog,
                [DiscoveredModel::new(model_id("current-model"))],
            ))])),
        )
        .await
        .unwrap();
    assert_eq!(
        restarted.snapshot(&scope).unwrap().entries()[0]
            .model()
            .model,
        model_id("current-model")
    );
}

#[tokio::test]
async fn disk_cache_separates_providers_and_escapes_file_names() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("models");
    let providers = ProviderConfigRegistry::from_definitions([
        definition("first", ModelCatalogPolicy::AllowUnlisted),
        definition("second", ModelCatalogPolicy::AllowUnlisted),
        definition("../outside", ModelCatalogPolicy::AllowUnlisted),
    ])
    .unwrap();
    let manager = ModelsManager::new(providers.clone()).with_disk_cache(directory.clone());
    for (provider, model) in [
        ("first", "first-model"),
        ("second", "second-model"),
        ("../outside", "escaped-model"),
    ] {
        let scope = dynamic_scope(provider, "same-account");
        manager
            .refresh(
                scope.clone(),
                Arc::new(QueueSource::new([Ok(modified(
                    &scope,
                    DiscoveryCoverage::CompleteAgentCatalog,
                    [DiscoveredModel::new(model_id(model))],
                ))])),
            )
            .await
            .unwrap();
    }
    for (file, present, absent) in [
        ("first.json", "first-model", "second-model"),
        ("second.json", "second-model", "first-model"),
        ("%2E%2E%2Foutside.json", "escaped-model", "first-model"),
    ] {
        let content = std::fs::read_to_string(directory.join(file)).unwrap();
        assert!(content.contains(present));
        assert!(!content.contains(absent));
    }
    assert!(!root.path().join("outside.json").exists());
    let restarted = ModelsManager::new(providers).with_disk_cache(directory);
    for (provider, model) in [
        ("first", "first-model"),
        ("second", "second-model"),
        ("../outside", "escaped-model"),
    ] {
        let snapshot = restarted
            .snapshot(&dynamic_scope(provider, "same-account"))
            .unwrap();
        assert_eq!(snapshot.entries()[0].model().model, model_id(model));
    }
}

#[tokio::test]
async fn corrupt_disk_cache_is_rebuilt_from_discovery() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("models");
    std::fs::create_dir_all(&directory).unwrap();
    std::fs::write(directory.join("flexible.json"), b"invalid json").unwrap();
    let scope = dynamic_scope("flexible", "account-a");
    let manager = ModelsManager::new(registry()).with_disk_cache(directory.clone());
    assert!(manager.snapshot(&scope).unwrap().entries().is_empty());
    manager
        .refresh(
            scope.clone(),
            Arc::new(QueueSource::new([Ok(modified(
                &scope,
                DiscoveryCoverage::CompleteAgentCatalog,
                [DiscoveredModel::new(model_id("alpha-a"))],
            ))])),
        )
        .await
        .unwrap();
    assert_eq!(
        ModelsManager::new(registry())
            .with_disk_cache(directory)
            .snapshot(&scope)
            .unwrap()
            .entries()
            .len(),
        1
    );
}

#[tokio::test]
async fn model_settings_merge_preserves_known_fields_and_old_snapshots() {
    let mut seed = ModelInfo::new(model_id("alpha"), "Alpha");
    seed.description = Some("Seed overview".into());
    seed.supported_reasoning_efforts = vec![ash_protocol::ModelReasoningEffortOption {
        effort: ReasoningEffort::Medium,
        description: Some("Seed explanation".into()),
    }];
    seed.default_reasoning_effort = Some(ReasoningEffort::Medium);
    seed.settings.verbosity = CapabilitySupport::Supported;
    seed.settings.default_verbosity = Some(ash_protocol::ModelVerbosity::Low);
    seed.settings.service_tiers = Some(vec![ash_protocol::ModelServiceTier {
        id: "priority".into(),
        name: "Fast".into(),
        description: "Priority processing".into(),
    }]);
    seed.settings.default_service_tier = Some("priority".into());
    seed.settings.acceleration = Some(ash_protocol::ModelAcceleration::ServiceTier {
        service_tier: "priority".into(),
    });
    seed.settings.input_modalities = Some(vec![
        ash_protocol::ModelInputModality::Text,
        ash_protocol::ModelInputModality::Image,
    ]);
    let manager = ModelsManager::new(
        ProviderConfigRegistry::from_definitions([definition(
            "strict",
            ModelCatalogPolicy::ListedOnly,
        )
        .with_models([seed])])
        .unwrap(),
    );
    let scope = dynamic_scope("strict", "settings-account");
    let first = ModelMetadataPatch {
        supported_reasoning_efforts: Some(vec![ReasoningEffort::Medium.into()]),
        default_reasoning_effort: Some(ReasoningEffort::High),
        settings: ash_protocol::ModelSettings {
            tool_output_limit: Some(ash_protocol::ModelToolOutputLimit::Tokens(4000)),
            ..Default::default()
        },
        ..Default::default()
    };
    let unsupported = ModelMetadataPatch {
        description: Some("Live overview".into()),
        supported_reasoning_efforts: Some(vec![ash_protocol::ModelReasoningEffortOption {
            effort: ReasoningEffort::High,
            description: Some("Live explanation".into()),
        }]),
        settings: ash_protocol::ModelSettings {
            verbosity: CapabilitySupport::Unsupported,
            service_tiers: Some(vec![ash_protocol::ModelServiceTier {
                id: "flex".into(),
                name: "Flex".into(),
                description: "Flexible processing".into(),
            }]),
            ..Default::default()
        },
        ..Default::default()
    };
    let source = Arc::new(QueueSource::new([
        Ok(modified(
            &scope,
            DiscoveryCoverage::Partial,
            [DiscoveredModel::new(model_id("alpha")).with_metadata(first)],
        )),
        Ok(modified(
            &scope,
            DiscoveryCoverage::Partial,
            [DiscoveredModel::new(model_id("alpha")).with_metadata(unsupported)],
        )),
    ]));
    let before = manager
        .refresh(scope.clone(), source.clone())
        .await
        .unwrap();
    assert_eq!(
        before.entries()[0].info().settings.default_verbosity,
        Some(ash_protocol::ModelVerbosity::Low)
    );
    assert_eq!(
        before.entries()[0]
            .info()
            .settings
            .input_modalities
            .as_ref()
            .unwrap()
            .len(),
        2
    );
    let after = manager.refresh(scope, source).await.unwrap();
    assert_eq!(
        before.entries()[0].info().description.as_deref(),
        Some("Seed overview")
    );
    assert_eq!(
        before.entries()[0].info().supported_reasoning_efforts[0]
            .description
            .as_deref(),
        Some("Seed explanation")
    );
    assert_eq!(
        after.entries()[0].info().description.as_deref(),
        Some("Live overview")
    );
    assert_eq!(
        before.entries()[0].info().supported_reasoning_efforts[0].effort,
        ReasoningEffort::Medium
    );
    assert_eq!(
        before.entries()[0].info().default_reasoning_effort,
        Some(ReasoningEffort::Medium)
    );
    assert_eq!(after.entries()[0].info().default_reasoning_effort, None);
    assert_eq!(
        after.entries()[0].info().supported_reasoning_efforts[0]
            .description
            .as_deref(),
        Some("Live explanation")
    );
    assert_eq!(
        after.entries()[0].info().settings.verbosity,
        CapabilitySupport::Unsupported
    );
    assert_eq!(after.entries()[0].info().settings.default_verbosity, None);
    assert_eq!(
        after.entries()[0].info().settings.default_service_tier,
        None
    );
    assert_eq!(after.entries()[0].info().settings.acceleration, None);
    assert_eq!(
        before.entries()[0]
            .info()
            .settings
            .default_service_tier
            .as_deref(),
        Some("priority")
    );
    assert!(before.entries()[0].info().settings.acceleration.is_some());
    assert_eq!(
        after.entries()[0].info().settings.tool_output_limit,
        Some(ash_protocol::ModelToolOutputLimit::Tokens(4000))
    );
    assert!(after.generation() > before.generation());
    assert_eq!(
        before.entries()[0].info().settings.default_verbosity,
        Some(ash_protocol::ModelVerbosity::Low)
    );
}

#[tokio::test]
async fn catalog_default_returns_when_supported_again_without_restarting() {
    let directory = tempfile::tempdir().unwrap();
    let mut seed = ModelInfo::new(model_id("alpha"), "Alpha");
    seed.supported_reasoning_efforts = vec![ReasoningEffort::Medium.into()];
    seed.default_reasoning_effort = Some(ReasoningEffort::Medium);
    let providers = ProviderConfigRegistry::from_definitions([definition(
        "strict",
        ModelCatalogPolicy::ListedOnly,
    )
    .with_models([seed])])
    .unwrap();
    let manager = ModelsManager::new(providers.clone()).with_disk_cache(directory.path().into());
    let scope = dynamic_scope("strict", "effort-account");
    let source = Arc::new(QueueSource::new(
        [
            vec![ReasoningEffort::High.into()],
            vec![ReasoningEffort::High.into(), ReasoningEffort::Medium.into()],
        ]
        .map(|efforts| {
            Ok(modified(
                &scope,
                DiscoveryCoverage::Partial,
                [
                    DiscoveredModel::new(model_id("alpha")).with_metadata(ModelMetadataPatch {
                        supported_reasoning_efforts: Some(efforts),
                        ..Default::default()
                    }),
                ],
            ))
        }),
    ));
    let restricted = manager
        .refresh(scope.clone(), source.clone())
        .await
        .unwrap();
    assert_eq!(
        restricted.entries()[0].info().default_reasoning_effort,
        None
    );
    let restored = manager.refresh(scope.clone(), source).await.unwrap();
    let restarted = ModelsManager::new(providers).with_disk_cache(directory.path().into());
    for snapshot in [restored, restarted.snapshot(&scope).unwrap()] {
        assert_eq!(
            snapshot.entries()[0].info().default_reasoning_effort,
            Some(ReasoningEffort::Medium)
        );
    }
}

#[tokio::test]
async fn discovered_reasoning_default_survives_omission_and_restart() {
    let directory = tempfile::tempdir().unwrap();
    let restart = || ModelsManager::new(registry()).with_disk_cache(directory.path().into());
    let manager = restart();
    let scope = dynamic_scope("strict", "effort-account");
    let source = Arc::new(QueueSource::new(
        [
            ModelMetadataPatch {
                supported_reasoning_efforts: Some(vec![ReasoningEffort::High.into()]),
                default_reasoning_effort: Some(ReasoningEffort::High),
                ..Default::default()
            },
            ModelMetadataPatch::default(),
            ModelMetadataPatch {
                supported_reasoning_efforts: Some(vec![ReasoningEffort::Low.into()]),
                ..Default::default()
            },
            ModelMetadataPatch {
                supported_reasoning_efforts: Some(vec![ReasoningEffort::High.into()]),
                ..Default::default()
            },
        ]
        .map(|metadata| {
            Ok(modified(
                &scope,
                DiscoveryCoverage::Partial,
                [DiscoveredModel::new(model_id("alpha")).with_metadata(metadata)],
            ))
        }),
    ));
    let effort = |snapshot: Arc<crate::ModelCatalogSnapshot>| {
        snapshot.entries()[0].info().default_reasoning_effort
    };
    let first = manager
        .refresh(scope.clone(), source.clone())
        .await
        .unwrap();
    assert_eq!(effort(first), Some(ReasoningEffort::High));
    let omitted = manager
        .refresh(scope.clone(), source.clone())
        .await
        .unwrap();
    assert_eq!(effort(omitted), Some(ReasoningEffort::High));
    assert_eq!(
        effort(restart().snapshot(&scope).unwrap()),
        Some(ReasoningEffort::High)
    );
    let narrowed = manager
        .refresh(scope.clone(), source.clone())
        .await
        .unwrap();
    assert_eq!(effort(narrowed), None);
    let restarted = restart();
    assert_eq!(effort(restarted.snapshot(&scope).unwrap()), None);
    let restored = restarted.refresh(scope.clone(), source).await.unwrap();
    assert_eq!(effort(restored), Some(ReasoningEffort::High));
    assert_eq!(
        effort(restart().snapshot(&scope).unwrap()),
        Some(ReasoningEffort::High)
    );
}

#[tokio::test]
async fn invalid_settings_observation_does_not_replace_a_successful_catalog() {
    let manager = ModelsManager::new(registry());
    let scope = dynamic_scope("strict", "invalid-settings");
    let source = Arc::new(QueueSource::new([
        Ok(modified(
            &scope,
            DiscoveryCoverage::Partial,
            [DiscoveredModel::new(model_id("alpha"))],
        )),
        Ok(modified(
            &scope,
            DiscoveryCoverage::CompleteAgentCatalog,
            [
                DiscoveredModel::new(model_id("other")).with_metadata(ModelMetadataPatch {
                    settings: ash_protocol::ModelSettings {
                        tool_output_limit: Some(ash_protocol::ModelToolOutputLimit::Tokens(0)),
                        ..Default::default()
                    },
                    ..Default::default()
                }),
            ],
        )),
    ]));
    manager
        .refresh(scope.clone(), source.clone())
        .await
        .unwrap();
    assert!(
        matches!(manager.refresh(scope.clone(), source).await, Err(ModelsManagerError::Source { error, .. }) if error.kind() == CatalogSourceErrorKind::InvalidPayload)
    );
    let snapshot = manager
        .read(
            scope,
            CatalogReadPolicy::CacheOnly,
            CatalogReadSource::Offline,
        )
        .await
        .unwrap();
    assert!(
        snapshot
            .entries()
            .iter()
            .any(|entry| entry.model().model == model_id("alpha")
                && entry.availability() == ModelAvailability::Available)
    );
    assert!(
        !snapshot
            .entries()
            .iter()
            .any(|entry| entry.model().model == model_id("other"))
    );
}

#[tokio::test]
async fn retirement_updates_preserve_unknown_evidence_and_allow_withdrawal_within_one_scope() {
    let manager = ModelsManager::new(registry());
    let scope = dynamic_scope("strict", "account-a");
    let other_scope = dynamic_scope("strict", "account-b");
    let scheduled = ash_protocol::ModelRetirement {
        shutdown_date: Some("2027-01-31".into()),
    };
    let updates = [
        ash_protocol::Patch::Value(scheduled.clone()),
        ash_protocol::Patch::Missing,
        ash_protocol::Patch::Value(ash_protocol::ModelRetirement {
            shutdown_date: None,
        }),
        ash_protocol::Patch::Null,
    ];
    let source = Arc::new(QueueSource::new(updates.into_iter().map(|retirement| {
        Ok(modified(
            &scope,
            DiscoveryCoverage::Partial,
            [
                DiscoveredModel::new(model_id("alpha")).with_metadata(ModelMetadataPatch {
                    retirement,
                    ..Default::default()
                }),
            ],
        ))
    })));
    let other = Arc::new(QueueSource::new([Ok(modified(
        &other_scope,
        DiscoveryCoverage::Partial,
        [DiscoveredModel::new(model_id("alpha"))],
    ))]));
    manager.refresh(other_scope.clone(), other).await.unwrap();
    for expected in [
        Some(scheduled.clone()),
        Some(scheduled),
        Some(ash_protocol::ModelRetirement {
            shutdown_date: None,
        }),
        None,
    ] {
        let snapshot = manager
            .refresh(scope.clone(), source.clone())
            .await
            .unwrap();
        let entry = snapshot
            .entries()
            .iter()
            .find(|entry| entry.model().model == model_id("alpha"))
            .unwrap();
        assert_eq!(entry.info().retirement, expected);
        assert_eq!(entry.availability(), ModelAvailability::Available);
        assert_eq!(
            entry.provenance().retirement,
            Some(crate::MetadataSource::ProviderLive)
        );
        assert!(
            manager
                .snapshot(&other_scope)
                .unwrap()
                .entries()
                .iter()
                .all(|entry| entry.info().retirement.is_none())
        );
    }
}

#[test]
fn retirement_patch_round_trips_omission_withdrawal_and_undated_announcement() {
    for value in [
        serde_json::json!({"capabilities": {}}),
        serde_json::json!({"capabilities": {}, "retirement": null}),
        serde_json::json!({"capabilities": {}, "retirement": {"shutdown_date": null}}),
    ] {
        let patch: ModelMetadataPatch = serde_json::from_value(value.clone()).unwrap();
        let persisted = serde_json::to_value(&patch).unwrap();
        assert_eq!(persisted.get("retirement"), value.get("retirement"));
        assert_eq!(
            serde_json::from_value::<ModelMetadataPatch>(persisted).unwrap(),
            patch
        );
    }
}

#[tokio::test]
async fn agent_capability_preserves_unknown_and_explicit_negative_independently_of_tools() {
    let manager = ModelsManager::new(registry());
    let scope = dynamic_scope("strict", "account-a");
    let patch = ModelMetadataPatch {
        capabilities: ModelCapabilitiesPatch {
            agent_mode: Some(CapabilitySupport::Unsupported),
            ..Default::default()
        },
        ..Default::default()
    };
    let source = Arc::new(QueueSource::new([Ok(modified(
        &scope,
        DiscoveryCoverage::Partial,
        [DiscoveredModel::new(model_id("alpha")).with_metadata(patch)],
    ))]));
    manager.refresh(scope.clone(), source).await.unwrap();
    let snapshot = manager.snapshot(&scope).unwrap();
    let entry = snapshot
        .entries()
        .iter()
        .find(|entry| entry.model().model == model_id("alpha"))
        .unwrap();
    assert_eq!(
        entry.info().capabilities.agent_mode,
        CapabilitySupport::Unsupported
    );
    assert_eq!(
        entry.info().capabilities.tools,
        CapabilitySupport::Supported
    );
    assert_eq!(
        entry.provenance().capabilities.agent_mode,
        Some(crate::MetadataSource::ProviderLive)
    );
}
