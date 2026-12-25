use super::ConfigNotifications;
use super::ConfigSubscription;
use super::ConfigWatcher;
use super::UpdateBroker;
use ash_config::ConfigCommandRequest;
use ash_config::ConfigRevision;
use ash_config::ConfigStore;
use ash_config::PreferencesUpdate;
use ash_config::UserConfigCommand;
use ash_extension_api::ExtensionRegistry;
use ash_extension_api::ExtensionRegistryBuilder;
use ash_extension_api::LifecycleObserver;
use ash_extension_api::ThreadContext;
use ash_extension_api::ThreadLifecycle;
use ash_protocol::CommandId;
use ash_protocol::Patch;
use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;

struct ConfigObserver(mpsc::UnboundedSender<u64>);

impl LifecycleObserver for ConfigObserver {
    fn thread_changed(&self, _: ThreadContext<'_>, _: &ThreadLifecycle) {}

    fn config_changed(&self, generation: u64) {
        self.0.send(generation).unwrap();
    }
}

fn registry(sender: mpsc::UnboundedSender<u64>) -> Arc<ExtensionRegistry> {
    let mut builder = ExtensionRegistryBuilder::new();
    builder.lifecycle_observer("config-watcher-test", Arc::new(ConfigObserver(sender)));
    Arc::new(builder.build())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn config_changes_reach_each_current_extension_registry_once() {
    let directory = tempfile::tempdir().unwrap();
    let config = ConfigStore::open(directory.path().join("config.sqlite3")).unwrap();
    let (first_sender, mut first_receiver) = mpsc::unbounded_channel();
    let (second_sender, mut second_receiver) = mpsc::unbounded_channel();
    let (third_sender, mut third_receiver) = mpsc::unbounded_channel();
    let watcher = ConfigWatcher::start(
        &config,
        ConfigNotifications::Standalone(Arc::new(UpdateBroker::default())),
        registry(first_sender),
        None,
    );
    update_gui(&config, 0).await;
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(2), first_receiver.recv())
            .await
            .unwrap()
            .unwrap(),
        1
    );

    watcher.replace_extensions(registry(second_sender));
    update_gui(&config, 1).await;
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(2), second_receiver.recv())
            .await
            .unwrap()
            .unwrap(),
        2
    );

    watcher.replace_extensions(registry(third_sender));
    update_gui(&config, 2).await;
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(2), third_receiver.recv())
            .await
            .unwrap()
            .unwrap(),
        3
    );
    assert!(first_receiver.try_recv().is_err());
    assert!(second_receiver.try_recv().is_err());
    assert!(third_receiver.try_recv().is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn profile_config_changes_keep_publishing_while_a_directory_watcher_is_live() {
    let directory = tempfile::tempdir().unwrap();
    let config = ConfigStore::open(directory.path().join("config.sqlite3")).unwrap();
    let (published, mut changes) = mpsc::unbounded_channel();
    let subscription = Arc::new(ConfigSubscription::start(&config, move |change| {
        published.send(change).unwrap();
        std::future::ready(())
    }));
    let (observed, mut extension_changes) = mpsc::unbounded_channel();
    let watcher = ConfigWatcher::start(
        &config,
        ConfigNotifications::Profile {
            _subscription: subscription,
        },
        registry(observed),
        None,
    );

    update_gui(&config, 0).await;
    let change = tokio::time::timeout(Duration::from_secs(2), changes.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(change.generation.get(), 1);
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(2), extension_changes.recv())
            .await
            .unwrap()
            .unwrap(),
        1
    );
    drop(watcher);
    assert!(
        tokio::time::timeout(Duration::from_secs(2), changes.recv())
            .await
            .unwrap()
            .is_none()
    );
}

async fn update_gui(config: &ConfigStore, revision: u64) {
    config
        .apply_async(ConfigCommandRequest {
            command_id: CommandId::new(format!("change-gui-{revision}")).unwrap(),
            expected_revision: ConfigRevision::new(revision),
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                gui: Patch::Value(BTreeMap::from([(
                    "theme".into(),
                    serde_json::json!(format!("ash-dark-{revision}")),
                )])),
                ..PreferencesUpdate::default()
            }),
        })
        .await
        .unwrap();
}
