use crate::DiscoveredCatalog;
use crate::DiscoveryCoverage;
use crate::MetadataSource;
use crate::ModelCapabilitiesProvenance;
use crate::ModelCatalogEntry;
use crate::ModelMetadataPatch;
use crate::ModelMetadataProvenance;
use ash_protocol::CapabilitySupport;
use ash_protocol::ContextWindow;
use ash_protocol::ModelAvailability;
use ash_protocol::ModelId;
use ash_protocol::ModelInfo;
use ash_protocol::ModelLifecycle;
use ash_protocol::ModelMetadataQuality;
use ash_protocol::ModelRef;
use ash_protocol::ProviderId;
use ash_protocol::ReasoningEffort;
use model_provider_info::ProviderDefinition;
use std::collections::BTreeMap;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct CatalogRecord {
    info: ModelInfo,
    seed_display_name: Option<String>,
    catalog_order: Option<usize>,
    availability: ModelAvailability,
    lifecycle: ModelLifecycle,
    provenance: ModelMetadataProvenance,
    observation: Option<MetadataSource>,
}

impl CatalogRecord {
    fn from_seed(info: ModelInfo) -> Self {
        let capabilities = ModelCapabilitiesProvenance {
            tools: known_capability_source(info.capabilities.tools),
            agent_mode: known_capability_source(info.capabilities.agent_mode),
            reasoning: known_capability_source(info.capabilities.reasoning),
            parallel_tool_calls: known_capability_source(info.capabilities.parallel_tool_calls),
            personality: known_capability_source(info.capabilities.personality),
            image_detail_original: known_capability_source(info.capabilities.image_detail_original),
            fast_mode: known_capability_source(info.capabilities.fast_mode),
        };
        let provenance = ModelMetadataProvenance {
            settings: (info.settings != ash_protocol::ModelSettings::default())
                .then_some(MetadataSource::ProviderSeed),
            display_name: Some(MetadataSource::ProviderSeed),
            description: info
                .description
                .as_ref()
                .map(|_| MetadataSource::ProviderSeed),
            context_window: match info.context_window {
                ContextWindow::Known(_) => Some(MetadataSource::ProviderSeed),
                ContextWindow::Unknown => None,
            },
            auto_compact_token_limit: info
                .auto_compact_token_limit
                .map(|_| MetadataSource::ProviderSeed),
            capabilities,
            supported_reasoning_levels: (!info.supported_reasoning_levels.is_empty())
                .then_some(MetadataSource::ProviderSeed),
            default_reasoning_level: info
                .default_reasoning_level
                .map(|_| MetadataSource::ProviderSeed),
            default_personality: info
                .default_personality
                .map(|_| MetadataSource::ProviderSeed),
            lifecycle: None,
            retirement: info
                .retirement
                .as_ref()
                .map(|_| MetadataSource::ProviderSeed),
        };
        Self {
            seed_display_name: Some(info.display_name.clone()),
            info,
            catalog_order: None,
            availability: ModelAvailability::Unverified,
            lifecycle: ModelLifecycle::Unknown,
            provenance,
            observation: None,
        }
    }

    fn discovered(id: ModelId) -> Self {
        Self {
            info: ModelInfo::new(id.clone(), id.as_str()),
            seed_display_name: None,
            catalog_order: None,
            availability: ModelAvailability::Available,
            lifecycle: ModelLifecycle::Unknown,
            provenance: ModelMetadataProvenance::default(),
            observation: None,
        }
    }

    pub(crate) fn entry(&self, provider: &ProviderId) -> ModelCatalogEntry {
        let mut info = self.info.clone();
        let mut provenance = self.provenance.clone();
        // A temporary restriction hides the declaration until this connection offers it again.
        if info
            .default_reasoning_level
            .is_some_and(|effort| !self.supports_effort(effort))
        {
            info.default_reasoning_level = None;
            provenance.default_reasoning_level = None;
        }
        let quality = if let Some(source) = self.observation {
            source.quality()
        } else {
            highest_metadata_source(&provenance)
                .map(MetadataSource::quality)
                .unwrap_or(ModelMetadataQuality::Unknown)
        };
        ModelCatalogEntry::new(
            ModelRef::new(provider.clone(), self.info.id.clone()),
            info,
            self.catalog_order,
            self.availability,
            self.lifecycle,
            quality,
            provenance,
            Vec::new(),
        )
    }

    pub(crate) fn retain_observed_reasoning(
        &self,
        patch: &mut ModelMetadataPatch,
    ) -> Option<ReasoningEffort> {
        let observed = |source| {
            matches!(
                source,
                Some(MetadataSource::ProviderLive | MetadataSource::PersistedObservation)
            )
        };
        if patch.supported_reasoning_levels.is_none()
            && observed(self.provenance.supported_reasoning_levels)
        {
            patch.supported_reasoning_levels = Some(self.info.supported_reasoning_levels.clone());
        }
        // Keep defaults accepted against live support in the observation. Other accepted
        // defaults need independent storage so a narrower list or new seed cannot erase them.
        let accepted = self
            .info
            .default_reasoning_level
            .filter(|_| observed(self.provenance.default_reasoning_level));
        patch.default_reasoning_level = accepted.filter(|effort| {
            patch
                .supported_reasoning_levels
                .as_ref()
                .is_some_and(|options| options.iter().any(|option| option.effort == *effort))
        });
        accepted.filter(|_| patch.default_reasoning_level.is_none())
    }

    pub(crate) fn restore_observed_default(&mut self, effort: ReasoningEffort) {
        self.info.default_reasoning_level = Some(effort);
        self.provenance.default_reasoning_level = Some(MetadataSource::PersistedObservation);
    }

    fn supports_effort(&self, effort: ReasoningEffort) -> bool {
        self.info
            .supported_reasoning_levels
            .iter()
            .any(|option| option.effort == effort)
    }
}

pub(crate) fn seed_records(definition: &ProviderDefinition) -> BTreeMap<ModelId, CatalogRecord> {
    definition
        .models
        .iter()
        .cloned()
        .map(|model| (model.id.clone(), CatalogRecord::from_seed(model)))
        .collect()
}

pub(crate) fn apply_discovery(
    records: &mut BTreeMap<ModelId, CatalogRecord>,
    catalog: &DiscoveredCatalog,
    source: MetadataSource,
) {
    if catalog.coverage == DiscoveryCoverage::CompleteAgentCatalog {
        for record in records.values_mut() {
            record.availability = ModelAvailability::Unavailable;
        }
    }
    for (order, discovered) in catalog.models.iter().enumerate() {
        let record = records
            .entry(discovered.id.clone())
            .or_insert_with(|| CatalogRecord::discovered(discovered.id.clone()));
        record.observation = Some(source);
        record.catalog_order = Some(order);
        record.availability = ModelAvailability::Available;
        apply_patch(record, &discovered.metadata, source);
    }
}

pub(crate) fn mark_unverified(records: &mut BTreeMap<ModelId, CatalogRecord>) {
    for record in records.values_mut() {
        if record.availability == ModelAvailability::Available {
            record.availability = ModelAvailability::Unverified;
        }
    }
}

fn apply_patch(record: &mut CatalogRecord, patch: &ModelMetadataPatch, source: MetadataSource) {
    if patch.settings != ash_protocol::ModelSettings::default() {
        merge_settings(&mut record.info.settings, &patch.settings);
        record.provenance.settings = Some(source);
    }
    if let Some(access) = patch.access {
        record.info.access = access;
    }
    // A live withdrawal must remove persisted evidence too; omission is not a withdrawal.
    match &patch.retirement {
        ash_protocol::Patch::Missing => {}
        ash_protocol::Patch::Null => {
            record.info.retirement = None;
            record.provenance.retirement = Some(source);
        }
        ash_protocol::Patch::Value(retirement) => {
            record.info.retirement = Some(retirement.clone());
            record.provenance.retirement = Some(source);
        }
    }
    if let Some(description) = &patch.description {
        record.info.description = Some(description.clone());
        record.provenance.description = Some(source);
    }
    if let Some(display_name) = patch
        .display_name
        .as_ref()
        .filter(|display_name| !display_name.trim().is_empty())
    {
        record.info.display_name = display_name.clone();
        record.provenance.display_name = Some(source);
    } else if let Some(name) = &record.seed_display_name {
        record.info.display_name.clone_from(name);
        record.provenance.display_name = Some(MetadataSource::ProviderSeed);
    } else {
        // An ID-only listing must look the same before and after a cache restore.
        record.info.display_name = record.info.id.to_string();
        record.provenance.display_name = None;
    }
    if let Some(context_window @ ContextWindow::Known(_)) = patch.context_window {
        record.info.context_window = context_window;
        record.provenance.context_window = Some(source);
    }
    if let Some(limit) = patch.auto_compact_token_limit.filter(|limit| *limit > 0) {
        record.info.auto_compact_token_limit = Some(limit);
        record.provenance.auto_compact_token_limit = Some(source);
    }
    apply_capability(
        &mut record.info.capabilities.agent_mode,
        &mut record.provenance.capabilities.agent_mode,
        patch.capabilities.agent_mode,
        source,
    );
    apply_capability(
        &mut record.info.capabilities.tools,
        &mut record.provenance.capabilities.tools,
        patch.capabilities.tools,
        source,
    );
    apply_capability(
        &mut record.info.capabilities.reasoning,
        &mut record.provenance.capabilities.reasoning,
        patch.capabilities.reasoning,
        source,
    );
    apply_capability(
        &mut record.info.capabilities.parallel_tool_calls,
        &mut record.provenance.capabilities.parallel_tool_calls,
        patch.capabilities.parallel_tool_calls,
        source,
    );
    apply_capability(
        &mut record.info.capabilities.personality,
        &mut record.provenance.capabilities.personality,
        patch.capabilities.personality,
        source,
    );
    apply_capability(
        &mut record.info.capabilities.image_detail_original,
        &mut record.provenance.capabilities.image_detail_original,
        patch.capabilities.image_detail_original,
        source,
    );
    apply_capability(
        &mut record.info.capabilities.fast_mode,
        &mut record.provenance.capabilities.fast_mode,
        patch.capabilities.fast_mode,
        source,
    );
    if let Some(efforts) = &patch.supported_reasoning_levels {
        // A discovery result owns the supported set and its order. Missing explanation is
        // unknown evidence, so preserve known copy only for the same effort on this model.
        record.info.supported_reasoning_levels = efforts
            .iter()
            .map(|option| {
                let mut merged = option.clone();
                if merged.description.is_none() {
                    merged.description = record
                        .info
                        .supported_reasoning_levels
                        .iter()
                        .find(|previous| previous.effort == option.effort)
                        .and_then(|previous| previous.description.clone());
                }
                merged
            })
            .collect();
        record.info.multi_agent_reasoning_effort = match patch.multi_agent_reasoning_effort {
            ash_protocol::Patch::Missing => record.info.multi_agent_reasoning_effort,
            ash_protocol::Patch::Null => None,
            ash_protocol::Patch::Value(effort) => Some(effort),
        }
        .filter(|effort| record.supports_effort(*effort));
        if !record.supports_effort(ReasoningEffort::Ultra) {
            record.info.multi_agent_reasoning_effort = None;
        }
        if record.info.multi_agent_reasoning_effort.is_none() {
            record
                .info
                .supported_reasoning_levels
                .retain(|option| option.effort != ReasoningEffort::Ultra);
        }
        record.provenance.supported_reasoning_levels = Some(source);
    }
    if let Some(effort) = patch
        .default_reasoning_level
        .filter(|effort| record.supports_effort(*effort))
    {
        record.info.default_reasoning_level = Some(effort);
        record.provenance.default_reasoning_level = Some(source);
    }
    if let Some(personality) = patch.default_personality {
        record.info.default_personality = Some(personality);
        record.provenance.default_personality = Some(source);
    }
    if let Some(lifecycle) = patch
        .lifecycle
        .filter(|lifecycle| *lifecycle != ModelLifecycle::Unknown)
    {
        record.lifecycle = lifecycle;
        record.provenance.lifecycle = Some(source);
    }
}

fn apply_capability(
    current: &mut CapabilitySupport,
    provenance: &mut Option<MetadataSource>,
    incoming: Option<CapabilitySupport>,
    source: MetadataSource,
) {
    if let Some(incoming) = incoming.filter(|value| *value != CapabilitySupport::Unknown) {
        *current = incoming;
        *provenance = Some(source);
    }
}

fn known_capability_source(value: CapabilitySupport) -> Option<MetadataSource> {
    (value != CapabilitySupport::Unknown).then_some(MetadataSource::ProviderSeed)
}

fn highest_metadata_source(provenance: &ModelMetadataProvenance) -> Option<MetadataSource> {
    let sources = [
        provenance.settings,
        provenance.display_name,
        provenance.description,
        provenance.context_window,
        provenance.auto_compact_token_limit,
        provenance.capabilities.tools,
        provenance.capabilities.agent_mode,
        provenance.capabilities.reasoning,
        provenance.capabilities.parallel_tool_calls,
        provenance.capabilities.personality,
        provenance.capabilities.image_detail_original,
        provenance.capabilities.fast_mode,
        provenance.supported_reasoning_levels,
        provenance.default_reasoning_level,
        provenance.default_personality,
        provenance.lifecycle,
        provenance.retirement,
    ];
    sources
        .into_iter()
        .flatten()
        .max_by_key(|source| match source {
            MetadataSource::PersistedObservation => 1,
            MetadataSource::ProviderSeed => 2,
            MetadataSource::BuiltinCurated => 3,
            MetadataSource::ProviderLive => 4,
            MetadataSource::UserConfigured => 5,
        })
}

// Remote catalogs may omit settings that the bundled declaration already knows. Merge supplied
// fields only; an explicit unsupported parameter also removes its former default.
fn merge_settings(
    current: &mut ash_protocol::ModelSettings,
    incoming: &ash_protocol::ModelSettings,
) {
    if let Some(modalities) = &incoming.input_modalities {
        current.input_modalities = Some(modalities.clone());
    }
    if incoming.verbosity != CapabilitySupport::Unknown {
        current.verbosity = incoming.verbosity;
        if incoming.verbosity == CapabilitySupport::Unsupported {
            current.default_verbosity = None;
        }
    }
    if incoming.default_verbosity.is_some() {
        current.default_verbosity = incoming.default_verbosity;
    }
    if incoming.reasoning_summary != CapabilitySupport::Unknown {
        current.reasoning_summary = incoming.reasoning_summary;
        if incoming.reasoning_summary == CapabilitySupport::Unsupported {
            current.default_reasoning_summary = None;
        }
    }
    if incoming.default_reasoning_summary.is_some() {
        current.default_reasoning_summary = incoming.default_reasoning_summary;
    }
    if let Some(tiers) = &incoming.service_tiers {
        current.service_tiers = Some(tiers.clone());
        if let Some(ash_protocol::ModelAcceleration::ServiceTier { service_tier }) =
            &current.acceleration
            && !tiers.iter().any(|entry| &entry.id == service_tier)
        {
            current.acceleration = None;
        }
        if current
            .default_service_tier
            .as_ref()
            .is_some_and(|tier| !tiers.iter().any(|entry| &entry.id == tier))
        {
            current.default_service_tier = None;
        }
    }
    if incoming.default_service_tier.is_some() {
        current.default_service_tier = incoming.default_service_tier.clone();
    }
    if incoming.acceleration.is_some() {
        current.acceleration = incoming.acceleration.clone();
    }
    if incoming.tool_output_limit.is_some() {
        current.tool_output_limit = incoming.tool_output_limit;
    }
}
