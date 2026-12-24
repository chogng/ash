use super::update_broker::UpdateBroker;
use ash_async_utils::CancellationSource;
use ash_config::ConfigChange;
use ash_config::ConfigStore;
use ash_hooks::DeclarativeHookRuntime;
use ash_protocol::HookEvent;
use core_api::HookEventRequest;
use core_api::HookEventScope;
use core_api::HookService;
use std::sync::Arc;
use std::sync::RwLock;

#[derive(Clone)]
struct LanguageConfigurationTarget {
    config: Arc<ConfigStore>,
    runtime: std::sync::Weak<std::sync::Mutex<super::language_runtime::AppServerLanguageRuntime>>,
}

pub(super) struct ConfigWatcher {
    _subscription: ConfigSubscription,
    extensions: Arc<RwLock<Arc<ash_extension_api::ExtensionRegistry>>>,
    hooks: Arc<RwLock<Option<Arc<DeclarativeHookRuntime>>>>,
    language: Arc<RwLock<Option<LanguageConfigurationTarget>>>,
}

pub(super) enum ConfigNotifications {
    Standalone(Arc<UpdateBroker>),
    // A composed AppServer can outlive the profile handle supplied by its caller.
    Profile {
        _subscription: Arc<ConfigSubscription>,
    },
}

impl ConfigWatcher {
    pub(super) fn start(
        config: &ConfigStore,
        notifications: ConfigNotifications,
        extensions: Arc<ash_extension_api::ExtensionRegistry>,
        hooks: Option<Arc<DeclarativeHookRuntime>>,
    ) -> Self {
        let extensions = Arc::new(RwLock::new(extensions));
        let current_extensions = Arc::clone(&extensions);
        let hooks = Arc::new(RwLock::new(hooks));
        let current_hooks = Arc::clone(&hooks);
        let language = Arc::new(RwLock::new(None::<LanguageConfigurationTarget>));
        let current_language = Arc::clone(&language);
        let subscription = ConfigSubscription::start(config, move |change| {
            let current_language = Arc::clone(&current_language);
            crate::host_runtime::blocking(|| {
                if let Some(target) = current_language
                    .read()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .clone()
                    && let Some(owner) = target.runtime.upgrade()
                    && let Ok(snapshot) = target.config.read_snapshot()
                    && let Ok(mut runtime) = owner.lock()
                {
                    runtime.reconcile_configuration(&snapshot.values.language_servers);
                }
            });
            let extensions = current_extensions
                .read()
                .expect("extension registry lock poisoned")
                .clone();
            extensions.config_changed(change.generation.get());
            if let ConfigNotifications::Standalone(notifications) = &notifications {
                notifications.publish_config_changed(change);
            }
            let hooks = current_hooks
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .clone();
            async move {
                if let Some(hooks) = hooks {
                    let cancellation = CancellationSource::new();
                    if let Err(error) = hooks
                        .event(
                            &HookEventRequest {
                                event: HookEvent::ConfigChange,
                                scope: HookEventScope::User,
                                subject: None,
                                tool_name: None,
                            },
                            &cancellation.token(),
                        )
                        .await
                    {
                        log::warn!("ConfigChange Hook failed: {error}");
                    }
                }
            }
        });
        Self {
            _subscription: subscription,
            extensions,
            hooks,
            language,
        }
    }

    pub(super) async fn shutdown(&self) {
        self._subscription._worker.shutdown().await;
    }
    pub(super) fn bind_language(
        &self,
        config: Arc<ConfigStore>,
        language: &Arc<std::sync::Mutex<super::language_runtime::AppServerLanguageRuntime>>,
    ) {
        *self
            .language
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) =
            Some(LanguageConfigurationTarget {
                config,
                runtime: Arc::downgrade(language),
            });
    }

    pub(super) fn bind_hooks(&self, hooks: Arc<DeclarativeHookRuntime>) {
        *self
            .hooks
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(hooks);
    }

    /// Keep one subscriber while composition replaces the extension registry.
    pub(super) fn replace_extensions(&self, extensions: Arc<ash_extension_api::ExtensionRegistry>) {
        *self
            .extensions
            .write()
            .expect("extension registry lock poisoned") = extensions;
    }
}

pub(crate) struct ConfigSubscription {
    _worker: crate::server::subscription_worker::SubscriptionWorker,
}

impl ConfigSubscription {
    pub(crate) fn start<F: Future<Output = ()> + Send + 'static>(
        config: &ConfigStore,
        on_change: impl Fn(ConfigChange) -> F + Send + 'static,
    ) -> Self {
        let (changes, unsubscribe) = config.subscribe_changes_cancellable();
        let worker = crate::server::subscription_worker::SubscriptionWorker::start(
            changes,
            unsubscribe,
            on_change,
        );
        Self { _worker: worker }
    }
}

#[cfg(test)]
#[path = "config_runtime_tests.rs"]
mod tests;
