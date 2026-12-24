use super::update_broker::UpdateBroker;
use ash_core_plugins::PluginActivationAuthority;
use ash_skills_extension::SkillCatalogReload;
use ash_skills_extension::SkillRuntime;
use std::sync::Arc;

pub(super) struct PluginWatcher {
    _worker: crate::server::subscription_worker::SubscriptionWorker,
}

impl PluginWatcher {
    pub(super) async fn shutdown(&self) {
        self._worker.shutdown().await;
    }
    pub(super) fn start(
        authority: &PluginActivationAuthority,
        updates: Arc<UpdateBroker>,
        skills: Option<Arc<SkillRuntime>>,
    ) -> Self {
        let (changes, unsubscribe) = authority.subscribe_cancellable();
        let worker = crate::server::subscription_worker::SubscriptionWorker::start(
            changes,
            unsubscribe,
            move |change| {
                updates.publish_plugins_changed(change.revision, change.activation_generation);
                let skills = skills.clone();
                async move {
                    if let Some(skills) = skills {
                        match tokio::task::spawn_blocking(move || {
                            skills.list(SkillCatalogReload::Refresh)
                        })
                        .await
                        {
                            Ok(Ok(_)) => {}
                            Ok(Err(error)) => {
                                log::error!("failed to reconcile Plugin Skill sources: {error}")
                            }
                            Err(error) => log::error!("Plugin Skill refresh failed: {error}"),
                        }
                    }
                }
            },
        );
        Self { _worker: worker }
    }
}
