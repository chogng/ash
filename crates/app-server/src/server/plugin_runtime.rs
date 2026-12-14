use super::update_broker::UpdateBroker;
use ash_core_plugins::PluginActivationAuthority;
use ash_skills_extension::SkillCatalogReload;
use ash_skills_extension::SkillRuntime;
use std::sync::Arc;

pub(super) struct PluginWatcher {
    _worker: crate::server::subscription_worker::SubscriptionWorker,
}

impl PluginWatcher {
    pub(super) fn start(
        authority: &PluginActivationAuthority,
        updates: Arc<UpdateBroker>,
        skills: Option<Arc<SkillRuntime>>,
    ) -> Self {
        let (changes, unsubscribe) = authority.subscribe_cancellable();
        let worker = crate::server::subscription_worker::SubscriptionWorker::start(
            "ash-plugin-notifications",
            unsubscribe,
            move || {
                for change in changes {
                    updates.publish_plugins_changed(change.revision, change.activation_generation);
                    if let Some(skills) = &skills
                        && let Err(error) = skills.list(SkillCatalogReload::Refresh)
                    {
                        log::error!("failed to reconcile Plugin Skill sources: {error}");
                    }
                }
            },
        );
        Self { _worker: worker }
    }
}
