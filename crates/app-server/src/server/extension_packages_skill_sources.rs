use std::sync::Arc;
use std::sync::Mutex;

use ash_core_plugins::CapabilityKind;
use ash_core_plugins::ExtensionPackageManager;
use ash_skills::SkillSourceRoot;
use ash_skills_extension::DynamicSkillSourceProvider;
use ash_skills_extension::DynamicSkillSourceSnapshot;

/// Projects installed Extensions Skill capabilities into the shared Skill runtime.
pub(super) struct ExtensionsSkillSourceProvider {
    manager: Arc<ExtensionPackageManager>,
    policy: Option<Arc<ash_core_plugins::EditorExtensionPolicy>>,
    state: Mutex<ProjectionState>,
}

#[derive(Default)]
struct ProjectionState {
    fingerprint: Vec<String>,
    generation: u64,
}

impl ExtensionsSkillSourceProvider {
    pub(super) fn new(
        manager: Arc<ExtensionPackageManager>,
        policy: Option<Arc<ash_core_plugins::EditorExtensionPolicy>>,
    ) -> Self {
        Self {
            manager,
            policy,
            state: Mutex::new(ProjectionState::default()),
        }
    }
}

impl DynamicSkillSourceProvider for ExtensionsSkillSourceProvider {
    fn snapshot(&self) -> Result<DynamicSkillSourceSnapshot, String> {
        let mut sources = self
            .manager
            .local_capability_sources(CapabilityKind::Skill)
            .map_err(|error| error.to_string())?;
        if let Some(policy) = &self.policy {
            sources.retain(|source| policy.is_extension_enabled(&source.package().id));
        }
        // Reinstalling the same release can change only its installation time between reads.
        let (fingerprint, roots): (Vec<_>, Vec<_>) = sources
            .iter()
            .filter_map(|source| {
                let root = source.skill_root()?;
                let key = format!(
                    "{}\0{}\0{}\0{}\0{:?}",
                    source.package().id,
                    source.package().version,
                    source.package().digest,
                    source.capability().id,
                    root.first_installed_at,
                );
                Some((key, root))
            })
            .unzip();
        let generation = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| "Extensions Skill projection lock poisoned".to_string())?;
            if state.fingerprint != fingerprint {
                state.fingerprint = fingerprint;
                state.generation = state.generation.checked_add(1).ok_or_else(|| {
                    "Extensions Skill projection generation exhausted".to_string()
                })?;
            }
            state.generation.max(1)
        };
        let roots = roots
            .into_iter()
            .map(SkillSourceRoot::from_plugin)
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?;
        Ok(DynamicSkillSourceSnapshot { generation, roots })
    }
}

/// Keeps independently owned dynamic Skill authorities composable.
pub(super) struct CombinedSkillSourceProvider {
    providers: Vec<Arc<dyn DynamicSkillSourceProvider>>,
    state: Mutex<ProjectionState>,
}

impl CombinedSkillSourceProvider {
    pub(super) fn new(providers: Vec<Arc<dyn DynamicSkillSourceProvider>>) -> Self {
        Self {
            providers,
            state: Mutex::new(ProjectionState::default()),
        }
    }
}

impl DynamicSkillSourceProvider for CombinedSkillSourceProvider {
    fn snapshot(&self) -> Result<DynamicSkillSourceSnapshot, String> {
        let mut roots = Vec::new();
        let mut fingerprint = Vec::new();
        for provider in &self.providers {
            let snapshot = provider.snapshot()?;
            fingerprint.push(snapshot.generation.to_string());
            for root in snapshot.roots {
                fingerprint.push(format!(
                    "{}\0{}",
                    root.view().id(),
                    root.host_root().display()
                ));
                roots.push(root);
            }
        }
        let generation = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| "combined Skill projection lock poisoned".to_string())?;
            if state.fingerprint != fingerprint {
                state.fingerprint = fingerprint;
                state.generation = state
                    .generation
                    .checked_add(1)
                    .ok_or_else(|| "combined Skill projection generation exhausted".to_string())?;
            }
            state.generation.max(1)
        };
        Ok(DynamicSkillSourceSnapshot { generation, roots })
    }
}
