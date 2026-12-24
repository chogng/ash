use super::*;
use std::sync::mpsc;
use std::time::Duration;

#[test]
fn inventory_excludes_staged_packages_until_atomic_publication() {
    let root = tempfile::tempdir().unwrap();
    let manager = DictationModelManager::default();
    let before = manager.list(root.path()).unwrap();
    let staging = root.path().join(".incoming.installing");
    std::fs::create_dir(&staging).unwrap();
    for name in [
        "dictation-model.json",
        "encoder.onnx",
        "decoder.onnx",
        "tokens.txt",
    ] {
        std::fs::write(staging.join(name), "fixture").unwrap();
    }

    // The manifest exists while inference validates the package, before publication.
    assert_eq!(manager.list(root.path()).unwrap(), before);
    std::fs::rename(staging, root.path().join("incoming")).unwrap();
    let mut after = before;
    after.push("incoming".into());
    after.sort();
    assert_eq!(manager.list(root.path()).unwrap(), after);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn warming_an_uninstalled_model_leaves_the_inventory_and_capture_untouched() {
    let root = tempfile::tempdir().unwrap();
    let dictation = DictationManager::default();
    let manager = DictationModelManager::with_dictation(&dictation);
    let (send, receive) = mpsc::channel();
    manager
        .start(
            1,
            "warmup".into(),
            ModelRequest {
                home: root.path().into(),
                media_network: test_media_network(),
                model_root: root.path().into(),
                model_id: BUILTIN_MODELS[0].id.clone(),
                operation: ModelOperation::Warm,
            },
            move |event| send.send(event).unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        receive.recv_timeout(Duration::from_secs(5)).unwrap(),
        ModelProgress::Ready
    );
    manager.stop(1, "warmup").await.unwrap();
    assert_eq!(manager.progress(&BUILTIN_MODELS[0].id), None);
    assert!(!dictation.is_active());
    assert_eq!(root.path().read_dir().unwrap().count(), 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn failed_import_is_terminal_and_does_not_publish_or_keep_a_staging_directory() {
    let root = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    let manager = DictationModelManager::default();
    let (send, receive) = mpsc::channel();
    manager
        .start(
            1,
            "import-1".into(),
            ModelRequest {
                home: root.path().into(),
                media_network: test_media_network(),
                model_root: root.path().into(),
                model_id: "imported-model".into(),
                operation: ModelOperation::Import {
                    source: source.path().into(),
                },
            },
            move |event| {
                send.send(event).unwrap();
            },
        )
        .await
        .unwrap();
    let mut events = Vec::new();
    loop {
        let event = receive.recv_timeout(Duration::from_secs(5)).unwrap();
        let terminal = matches!(
            event,
            ModelProgress::Ready | ModelProgress::Cancelled | ModelProgress::Failed { .. }
        );
        events.push(event);
        if terminal {
            break;
        }
    }
    assert!(matches!(
        events.as_slice(),
        [ModelProgress::Checking, ModelProgress::Failed { .. }]
    ));
    manager.stop(1, "import-1").await.unwrap();
    manager.stop(1, "import-1").await.unwrap();
    assert!(!root.path().join("imported-model").exists());
    assert!(!root.path().join(".imported-model.installing").exists());
    assert!(receive.try_recv().is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_process_owned_task_per_model_can_be_cancelled_from_another_connection() {
    let root = tempfile::tempdir().unwrap();
    let manager = DictationModelManager::default();
    let (permit, gate) = mpsc::channel();
    let gate = Mutex::new(gate);
    let (send, receive) = mpsc::channel();
    let request = || ModelRequest {
        home: root.path().into(),
        media_network: test_media_network(),
        model_root: root.path().into(),
        model_id: "shared".into(),
        operation: ModelOperation::Import {
            source: root.path().join("absent"),
        },
    };
    manager
        .start(1, "owner".into(), request(), move |event| {
            let checking = event == ModelProgress::Checking;
            send.send(event).unwrap();
            if checking {
                gate.lock().unwrap().recv().unwrap();
            }
        })
        .await
        .unwrap();
    assert_eq!(
        receive.recv_timeout(Duration::from_secs(5)).unwrap(),
        ModelProgress::Checking
    );
    assert_eq!(manager.progress("shared"), Some(ModelProgress::Checking));
    assert!(
        manager
            .start(2, "other".into(), request(), |_| {})
            .await
            .is_err()
    );
    assert!(manager.remove(root.path(), "shared").await.is_err());
    // Releasing an unrelated connection resource must leave this task running.
    manager.stop(2, "owner").await.unwrap();
    let token = manager
        .operations
        .lock()
        .await
        .get(&(1, "owner".into()))
        .unwrap()
        .cancellation
        .token();
    let (result, ()) = tokio::join!(manager.cancel_model("shared"), async {
        token.cancelled().await;
        permit.send(()).unwrap();
    });
    result.unwrap();
    assert_eq!(
        receive.recv_timeout(Duration::from_secs(5)).unwrap(),
        ModelProgress::Cancelled
    );
    assert_eq!(manager.progress("shared"), Some(ModelProgress::Cancelled));
    assert!(!root.path().join(".shared.installing").exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn deletion_only_removes_managed_files_and_preserves_import_sources_and_unrelated_content() {
    let root = tempfile::tempdir().unwrap();
    let manager = DictationModelManager::default();
    let installed = root.path().join("installed");
    std::fs::create_dir(&installed).unwrap();
    for name in [
        "encoder.onnx",
        "decoder.onnx",
        "tokens.txt",
        "dictation-model.json",
    ] {
        std::fs::write(installed.join(name), "model").unwrap();
    }
    std::fs::write(installed.join("notes.txt"), "keep").unwrap();
    assert!(manager.remove(root.path(), "installed").await.is_err());
    assert!(installed.join("encoder.onnx").exists());
    std::fs::remove_file(installed.join("notes.txt")).unwrap();
    let source = tempfile::tempdir().unwrap();
    std::fs::write(source.path().join("encoder.onnx"), "source").unwrap();
    manager.remove(root.path(), "installed").await.unwrap();
    assert!(!installed.exists());
    assert!(source.path().join("encoder.onnx").exists());
    assert!(manager.remove(root.path(), "../outside").await.is_err());
}

#[test]
fn model_availability_checks_the_package_without_starting_inference_or_network() {
    let root = tempfile::tempdir().unwrap();
    assert!(!DictationModelManager::is_available(root.path(), "missing").unwrap());
    assert!(DictationModelManager::is_available(root.path(), "../outside").is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stop_cancels_a_running_import_and_acknowledges_after_its_terminal_event() {
    let root = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    let manager = DictationModelManager::default();
    let (send, receive) = mpsc::channel();
    let (permit, gate) = mpsc::channel();
    let gate = Mutex::new(gate);
    manager
        .start(
            1,
            "import".into(),
            ModelRequest {
                home: root.path().into(),
                media_network: test_media_network(),
                model_root: root.path().into(),
                model_id: "cancelled-model".into(),
                operation: ModelOperation::Import {
                    source: source.path().into(),
                },
            },
            move |event| {
                let checking = event == ModelProgress::Checking;
                send.send(event).unwrap();
                if checking {
                    gate.lock().unwrap().recv().unwrap();
                }
            },
        )
        .await
        .unwrap();
    assert_eq!(
        receive.recv_timeout(Duration::from_secs(5)).unwrap(),
        ModelProgress::Checking
    );
    let token = manager
        .operations
        .lock()
        .await
        .get(&(1, "import".into()))
        .unwrap()
        .cancellation
        .token();
    let (result, ()) = tokio::join!(manager.stop(1, "import"), async {
        token.cancelled().await;
        permit.send(()).unwrap();
    });
    result.unwrap();
    assert_eq!(
        receive.recv_timeout(Duration::from_secs(5)).unwrap(),
        ModelProgress::Cancelled
    );
    assert!(receive.try_recv().is_err());
    assert!(!root.path().join(".cancelled-model.installing").exists());
}

fn test_media_network() -> http_client::OutboundNetworkSnapshot {
    http_client::OutboundNetworkSnapshot::with_policy(
        http_client::HttpClientConfig::default(),
        http_client::OutboundNetworkPolicy::default(),
    )
    .unwrap()
}
