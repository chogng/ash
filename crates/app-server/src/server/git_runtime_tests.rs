use super::GitRuntime;
use crate::server::notification_queue::NotificationQueue;
use crate::server::update_broker::UpdateBroker;
use ash_config::ConfigCommandRequest;
use ash_config::ConfigRevision;
use ash_config::ConfigStore;
use ash_config::GitAutoFetchMode;
use ash_config::GitConfig;
use ash_config::PreferencesUpdate;
use ash_config::UserConfigCommand;
use ash_file_access::Authorization;
use ash_file_access::Dir;
use ash_file_access::Grant;
use ash_file_access::GrantSource;
use ash_file_access::Permission;
use ash_file_access::Permissions;
use ash_git::GitCommitRequest;
use ash_protocol::CommandId;
use ash_protocol::Patch;
use std::path::Path;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn retiring_a_pending_discovery_subscription_prevents_the_first_scan() {
    let registration = Arc::new(super::DiscoveryRegistration::default());
    let worker = Arc::clone(&registration);
    let (started, waiting) = std::sync::mpsc::channel();
    let (unblock, blocked) = std::sync::mpsc::channel();
    let (published, result) = std::sync::mpsc::channel();
    let host = crate::host_runtime::HostRuntime::current().unwrap();
    let mut watcher = super::GitWatcher::default();
    watcher.discovery_registration = Some(registration);
    let stopped = watcher.cancellation.token();
    watcher.tasks.spawn_blocking_on(
        move || {
            let subscription = worker.register(|| {
                started.send(()).unwrap();
                blocked.recv_timeout(Duration::from_secs(5)).unwrap();
            });
            published.send(subscription.is_some()).unwrap();
        },
        host.handle(),
    );
    waiting.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(watcher.cancel_pending_registration());
    assert!(stopped.is_cancelled());
    unblock.send(()).unwrap();
    drop(watcher);
    assert!(!result.recv().unwrap());
}

#[test]
fn an_active_discovery_worker_still_requires_synchronous_shutdown() {
    let registration = Arc::new(super::DiscoveryRegistration::default());
    let mut watcher = super::GitWatcher::default();
    watcher.discovery_registration = Some(Arc::clone(&registration));
    assert!(!watcher.cancel_pending_registration());
    assert_eq!(registration.register(|| 42), Some(42));
    assert!(!watcher.cancel_pending_registration());
    assert!(!super::GitWatcher::default().cancel_pending_registration());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn repository_context_reads_head_and_remotes_without_status_or_stashes() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.git(&[
        "remote",
        "add",
        "origin",
        "https://github.com/ash/example.git",
    ]);
    std::fs::write(repository.root().join("untracked.txt"), "dirty").unwrap();
    let authorization = inspection_authorization(repository.root());
    let cancellation = ash_async_utils::CancellationSource::new();
    let (contexts, timings) = crate::git_service::observe_request(async {
        super::repository_contexts(
            test_host.handle(),
            &authorization,
            None,
            &cancellation.token(),
        )
        .await
    })
    .await;
    let contexts = contexts.unwrap();
    assert_eq!(contexts.len(), 1);
    assert_eq!(contexts[0].remotes.len(), 1);
    let operations: Vec<_> = timings
        .records
        .iter()
        .map(|timing| timing.kind.name())
        .collect();
    assert!(operations.contains(&"for-each-ref"), "{operations:?}");
    assert!(!operations.contains(&"status"), "{operations:?}");
    assert!(!operations.contains(&"stash"), "{operations:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn deferred_directory_git_is_discovered_by_the_first_query() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    let runtime = GitRuntime::new_deferred(
        test_host.handle(),
        inspection_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    );
    assert!(!runtime.has_discovered().unwrap());
    assert!(runtime.repositories().repositories.is_empty());

    // Status and discovery can arrive in either order on the first connection.
    let (discovered, status) =
        tokio::try_join!(runtime.discover_for(1, None), runtime.status_for(None)).unwrap();
    assert_eq!(discovered.repositories.len(), 1);
    assert_eq!(discovered.repositories[0].id, status.repository_id);
    assert!(runtime.has_discovered().unwrap());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn discovery_reuses_repository_probes_across_distinct_scan_policies() {
    let repository = TestRepository::init();
    repository.git(&["init", "-b", "main", "nested"]);
    let authorization = inspection_authorization(repository.root());
    let root = authorization.dir().canonical_path();
    let cancellation = ash_async_utils::CancellationSource::new();
    let ((), timings) = crate::git_service::observe_request(async {
        let mut scans = super::GitDiscoveryScans::default();
        let discover = async |options, scans: &mut super::GitDiscoveryScans| {
            super::discover_repository_roots(&authorization, &options, scans, &cancellation.token())
                .await
                .unwrap()
        };
        assert_eq!(
            discover(super::GitDiscoveryOptions::default(), &mut scans).await,
            [root.to_path_buf(), root.join("nested")]
        );
        let shallow = super::GitDiscoveryOptions {
            max_depth: 0,
            ..Default::default()
        };
        assert_eq!(discover(shallow, &mut scans).await, [root.to_path_buf()]);
    })
    .await;
    assert_eq!(
        timings
            .records
            .iter()
            .filter(|timing| timing.kind.name() == "rev-parse")
            .count(),
        2,
        "the shallow scan must reuse the root probe from the default scan"
    );
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn discovery_reuses_equal_scans_within_one_request_but_observes_new_repositories_next_time() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use std::os::unix::fs::PermissionsExt;

    let repository = TestRepository::init();
    let runtime = GitRuntime::new(
        test_host.handle(),
        inspection_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    let scripts = tempfile::tempdir().unwrap();
    let log = scripts.path().join("commands");
    let executable = scripts.path().join("git");
    let quote = |path: &Path| format!("'{}'", path.display().to_string().replace('\'', "'\\''"));
    let git = ash_git::GitClient::system().executable().unwrap();
    std::fs::write(
        &executable,
        format!(
            "#!/bin/sh\nfor arg do if [ \"$arg\" = --version ]; then exec {2} \"$@\"; fi; done\nprintf '%s ' \"$@\" >> {}\nprintf '\\n' >> {}\nexec {} \"$@\"\n",
            quote(&log),
            quote(&log),
            quote(&git),
        ),
    )
    .unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let client =
        ash_git::GitClient::with_executable(executable, ash_git::GitExecutionLimits::default())
            .unwrap();
    let discover = async |connection| {
        crate::git_service::with_client(client.clone(), async {
            runtime
                .discover_for(
                    connection,
                    Some(vec![super::GitDiscoveryOptions::default()]),
                )
                .await
        })
        .await
        .unwrap()
    };
    assert_eq!(discover(1).await.repositories.len(), 1);
    let first = std::fs::read_to_string(&log).unwrap();
    std::fs::write(&log, "").unwrap();
    assert_eq!(discover(2).await.repositories.len(), 1);
    let second = std::fs::read_to_string(&log).unwrap();
    assert!(!first.is_empty());
    assert_eq!(
        first, second,
        "another equal client policy must not add scans"
    );

    repository.git(&["init", "-b", "main", "nested"]);
    assert_eq!(
        discover(2).await.repositories.len(),
        2,
        "a later request must scan again"
    );
    let shallow = runtime
        .discover_for(
            3,
            Some(vec![super::GitDiscoveryOptions {
                max_depth: 0,
                ..Default::default()
            }]),
        )
        .await
        .unwrap();
    assert_eq!(
        shallow.repositories.len(),
        1,
        "distinct policies stay isolated"
    );
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn discovery_cancellation_stops_an_inflight_probe_without_caching_partial_roots() {
    use std::os::unix::fs::PermissionsExt;

    let repository = TestRepository::init();
    let scripts = tempfile::tempdir().unwrap();
    let marker = scripts.path().join("started");
    let gate = scripts.path().join("hold");
    let executable = scripts.path().join("git");
    let quote = |path: &Path| format!("'{}'", path.display().to_string().replace('\'', "'\\''"));
    let git = ash_git::GitClient::system().executable().unwrap();
    std::fs::write(&gate, "").unwrap();
    std::fs::write(
        &executable,
        format!(
            "#!/bin/sh\nfor arg do if [ \"$arg\" = rev-parse ] && [ -e {gate} ]; then printf '%s' \"$$\" > {marker}; while [ -e {gate} ]; do sleep 0.05; done; fi; done\nexec {git} \"$@\"\n",
            gate = quote(&gate), marker = quote(&marker), git = quote(&git),
        ),
    ).unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let client = ash_git::GitClient::with_executable(
        executable,
        ash_git::GitExecutionLimits::new(
            Duration::from_secs(30),
            Duration::from_secs(30),
            1024 * 1024,
        )
        .unwrap(),
    )
    .unwrap();
    let authorization = inspection_authorization(repository.root());
    let cancellation = ash_async_utils::CancellationSource::new();
    let _cancel_on_exit = cancellation.cancel_on_drop();
    let token = cancellation.token();
    let (completed, result) = std::sync::mpsc::channel();
    let (stopped_sender, stopped_result) = std::sync::mpsc::channel();
    let (retry, retry_ready) = tokio::sync::oneshot::channel();
    let worker = tokio::spawn(async move {
        crate::git_service::with_client(client, async move {
            let mut scans = super::GitDiscoveryScans::default();
            let stopped = super::discover_repository_roots(
                &authorization,
                &super::GitDiscoveryOptions::default(),
                &mut scans,
                &token,
            )
            .await;
            assert!(matches!(
                stopped,
                Err(super::GitRuntimeError::Service(
                    crate::git_service::GitServiceError::Cancelled
                ))
            ));
            assert!(
                scans.roots_by_policy.is_empty() && scans.opened_repositories.is_empty(),
                "a cancelled scan cannot publish partial discovery"
            );
            stopped_sender.send(()).unwrap();
            retry_ready.await.unwrap();
            // Retry against the same cache and real repository with a fresh lease.
            let roots = super::discover_repository_roots(
                &authorization,
                &super::GitDiscoveryOptions::default(),
                &mut scans,
                &ash_async_utils::CancellationSource::new().token(),
            )
            .await
            .unwrap();
            completed.send(roots).unwrap();
        })
        .await;
    });
    let deadline = Instant::now() + Duration::from_secs(10);
    while !marker.exists() {
        assert!(Instant::now() < deadline, "discovery probe did not start");
        std::thread::sleep(Duration::from_millis(10));
    }
    cancellation.cancel();
    let stopped = stopped_result.recv_timeout(Duration::from_secs(3));
    // Release the fixture even when the shutdown assertion fails.
    std::fs::remove_file(gate).unwrap();
    stopped.expect("shutdown must cancel the probe before its 30-second timeout");
    retry.send(()).unwrap();
    let roots = result
        .recv_timeout(Duration::from_secs(3))
        .expect("fresh discovery must complete after cancellation");
    assert_eq!(roots, [repository.root().canonicalize().unwrap()]);
    worker.await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn published_startup_status_requires_live_post_registration_watch_coverage() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("tracked.txt", "initial\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    let descriptors = runtime.repositories().repositories;
    assert!(
        runtime
            .published_statuses_for(&descriptors)
            .await
            .unwrap()
            .is_empty()
    );
    runtime.status().await.unwrap();
    assert!(
        runtime
            .published_statuses_for(&descriptors)
            .await
            .unwrap()
            .is_empty()
    );

    repository.write("tracked.txt", "changed before watch\n");
    let watcher = runtime.start_watching(None, vec![watch_authorization(repository.root())]);
    let deadline = Instant::now() + Duration::from_secs(10);
    let initial = loop {
        let states = runtime.published_statuses_for(&descriptors).await.unwrap();
        if let Some(state) = states.first() {
            assert_eq!(state.changes.len(), 1);
            break state.clone();
        }
        assert!(
            Instant::now() < deadline,
            "post-registration scan did not publish"
        );
        std::thread::sleep(Duration::from_millis(10));
    };
    assert_eq!(
        runtime.published_statuses_for(&descriptors).await.unwrap(),
        [initial.clone()]
    );
    assert!(
        runtime
            .published_statuses_for(&[])
            .await
            .unwrap()
            .is_empty()
    );

    // Explicit status remains authoritative, even without waiting for a watcher hint.
    repository.git(&["add", "tracked.txt"]);
    let staged = runtime
        .status_for(Some(&initial.repository_id))
        .await
        .unwrap();
    assert_eq!(
        staged.changes[0].index_status,
        super::GitChangeStatusDto::Modified
    );
    assert!(staged.revision > initial.revision);
    drop(watcher);
    assert!(
        runtime
            .published_statuses_for(&descriptors)
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelled_watch_coverage_cannot_publish_old_status_to_a_new_client() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    let owner = runtime.repository(None).await.unwrap();
    runtime.status().await.unwrap();
    let watcher = runtime.start_watching(None, vec![watch_authorization(repository.root())]);
    let deadline = Instant::now() + Duration::from_secs(10);
    while owner.published_status().unwrap().is_none() {
        assert!(
            Instant::now() < deadline,
            "watcher did not establish coverage"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    watcher.signal_shutdown();
    assert!(owner.published_status().unwrap().is_none());
    assert!(owner.status_watchers.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revoked_watch_permission_disables_cached_status_without_disabling_explicit_queries() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    let grant = Grant::for_environment(
        Dir::open_local(repository.root()).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([Permission::WatchFiles]),
    );
    let _watcher =
        runtime.start_watching(None, vec![grant.authorize(Permission::WatchFiles).unwrap()]);
    let descriptors = runtime.repositories().repositories;
    let deadline = Instant::now() + Duration::from_secs(10);
    while runtime
        .published_statuses_for(&descriptors)
        .await
        .unwrap()
        .is_empty()
    {
        assert!(
            Instant::now() < deadline,
            "watcher did not establish coverage"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    grant.revoke();
    assert!(
        runtime
            .published_statuses_for(&descriptors)
            .await
            .unwrap()
            .is_empty()
    );
    repository.write("after.txt", "explicit queries still work\n");
    assert!(!runtime.status().await.unwrap().changes.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn scoped_commit_publishes_real_index_changes_to_all_connections_after_failure() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("tracked.txt", "initial\n");
    repository.git(&["add", "tracked.txt"]);
    repository.git(&["commit", "-m", "initial"]);
    let head = repository.git_output(&["rev-parse", "HEAD"]);
    repository.write("tracked.txt", "changed\n");
    repository.write("new.txt", "new\n");
    repository.git(&["config", "user.name", ""]);
    repository.git(&["config", "user.email", ""]);
    let broker = Arc::new(UpdateBroker::default());
    let first = NotificationQueue::default();
    let second = NotificationQueue::default();
    broker.register(1, false, &first);
    broker.register(2, false, &second);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        broker,
    )
    .await
    .unwrap();
    let initial = runtime.status().await.unwrap();
    first.drain();
    second.drain();
    let failure = runtime
        .commit_for(
            Some(&initial.repository_id),
            GitCommitRequest::new("retry after fixing identity".into())
                .unwrap()
                .with_untracked_changes()
                .sign_off(),
        )
        .await;
    assert!(matches!(
        failure,
        Err(super::GitRuntimeError::Service(
            crate::git_service::GitServiceError::Git(_)
        ))
    ));
    assert_eq!(repository.git_output(&["rev-parse", "HEAD"]), head);
    assert_eq!(repository.git_output(&["show", ":tracked.txt"]), "changed");
    assert_eq!(repository.git_output(&["show", ":new.txt"]), "new");
    let events = first.drain();
    assert_eq!(events, second.drain());
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["method"], "git/statusChanged");
    assert_eq!(
        events[0]["params"]["status"]["repositoryId"],
        initial.repository_id
    );
    assert_eq!(
        events[0]["params"]["status"]["revision"],
        initial.revision + 1
    );
    assert_eq!(
        events[0]["params"]["status"]["changes"][0]["indexStatus"],
        "added"
    );
    assert_eq!(
        events[0]["params"]["status"]["changes"][1]["indexStatus"],
        "modified"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn failed_commit_preserves_original_error_with_poisoned_graph_cache() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("tracked.txt", "initial\n");
    repository.git(&["add", "tracked.txt"]);
    repository.git(&["commit", "-m", "initial"]);
    let head = repository.git_output(&["rev-parse", "HEAD"]);
    repository.write("tracked.txt", "changed\n");
    repository.write("new.txt", "new\n");
    repository.git(&["config", "user.name", ""]);
    repository.git(&["config", "user.email", ""]);
    let broker = Arc::new(UpdateBroker::default());
    let queue = NotificationQueue::default();
    broker.register(1, false, &queue);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        broker,
    )
    .await
    .unwrap();
    let initial = runtime.status().await.unwrap();
    queue.drain();
    let owner = runtime
        .repository(Some(&initial.repository_id))
        .await
        .unwrap();
    poison_graph_cache(&owner);

    let failure = runtime
        .commit_for(
            Some(&initial.repository_id),
            GitCommitRequest::new("retain original commit failure".into())
                .unwrap()
                .with_untracked_changes()
                .sign_off(),
        )
        .await;
    let error = failure
        .err()
        .expect("commit must fail without Git identity");
    assert!(
        matches!(
            error,
            super::GitRuntimeError::Service(crate::git_service::GitServiceError::Git(_))
        ),
        "graph invalidation must not replace the commit error: {error:?}"
    );
    assert_eq!(repository.git_output(&["rev-parse", "HEAD"]), head);
    assert_eq!(repository.git_output(&["show", ":tracked.txt"]), "changed");
    assert_eq!(repository.git_output(&["show", ":new.txt"]), "new");
    assert_eq!(
        std::fs::read_to_string(repository.root().join("tracked.txt")).unwrap(),
        "changed\n"
    );
    // Index-only failure recovery does not touch the broken, unrelated history cache.
    let accepted =
        serde_json::to_value(owner.state.lock().unwrap().status.as_ref().unwrap()).unwrap();
    assert_eq!(accepted["revision"], initial.revision + 1);
    assert_eq!(accepted["changes"][0]["indexStatus"], "added");
    assert_eq!(accepted["changes"][1]["indexStatus"], "modified");
    assert_eq!(accepted["historyRevision"], initial.history_revision);
    let notifications = queue.drain();
    assert_eq!(notifications.len(), 1);
    assert_eq!(notifications[0]["params"]["status"], accepted);
    assert!(owner.graph_sessions.is_poisoned());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn successful_commit_reports_poisoned_graph_cache_invalidation() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("tracked.txt", "initial\n");
    repository.git(&["add", "tracked.txt"]);
    repository.git(&["commit", "-m", "initial"]);
    let head = repository.git_output(&["rev-parse", "HEAD"]);
    repository.write("tracked.txt", "changed\n");
    repository.git(&["add", "tracked.txt"]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    runtime.status().await.unwrap();
    let owner = runtime.repository(None).await.unwrap();
    poison_graph_cache(&owner);

    let failure = runtime
        .commit_for(
            None,
            GitCommitRequest::new("commit succeeded before invalidation".into()).unwrap(),
        )
        .await;
    assert!(matches!(
        failure,
        Err(super::GitRuntimeError::Service(
            crate::git_service::GitServiceError::Runtime
        ))
    ));
    assert_ne!(repository.git_output(&["rev-parse", "HEAD"]), head);
    assert_eq!(
        repository.git_output(&["log", "-1", "--format=%s"]),
        "commit succeeded before invalidation"
    );
    assert_eq!(
        repository.git_output(&["diff", "--cached", "--name-only"]),
        ""
    );
}

fn poison_graph_cache(owner: &super::GitRepositoryRuntime) {
    // Unwind while holding the actual owner lock, rather than mocking its error result.
    let poisoned = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _cache = owner.graph_sessions.lock().unwrap();
        panic!("poison graph cache for commit error preservation");
    }));
    assert!(poisoned.is_err());
    assert!(owner.graph_sessions.is_poisoned());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn commit_amend_and_undo_use_one_repository_owner_and_return_complete_messages() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("tracked.txt", "initial\n");
    repository.git(&["add", "tracked.txt"]);
    repository.git(&["commit", "-m", "initial"]);
    let parent = repository.git_output(&["rev-parse", "HEAD"]);
    repository.write("tracked.txt", "changed\n");
    repository.write("new.txt", "untracked\n");
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    let repository_id = runtime.status().await.unwrap().repository_id;
    let committed = runtime
        .commit_for(
            Some(&repository_id),
            GitCommitRequest::new("Second subject\n\nComplete body.".into())
                .unwrap()
                .with_tracked_changes(),
        )
        .await
        .unwrap();
    assert_eq!(repository.git_output(&["ls-files", "new.txt"]), "");
    let amended = runtime
        .commit_for(
            Some(&repository_id),
            GitCommitRequest::new("Amended subject\n\nComplete body.".into())
                .unwrap()
                .amend()
                .sign_off(),
        )
        .await
        .unwrap();
    assert_ne!(committed.object_id, amended.object_id);
    assert_eq!(repository.git_output(&["rev-parse", "HEAD^"]), parent);
    assert_eq!(
        runtime
            .commit_message_for(Some(&repository_id), &amended.object_id)
            .await
            .unwrap(),
        "Amended subject\n\nComplete body.\n\nSigned-off-by: Ash Test <ash@example.invalid>"
    );
    let (undone, outcome) = runtime
        .command_for(
            Some(&repository_id),
            &ash_git::GitCommand::UndoCommit {
                expected_head: amended.object_id,
            },
            &ash_async_utils::CancellationSource::new().token(),
        )
        .await
        .unwrap();
    assert_eq!(outcome, ash_git::GitCommandOutcome::Completed);
    assert_eq!(undone.repository_id, repository_id);
    assert_eq!(repository.git_output(&["rev-parse", "HEAD"]), parent);
    assert_eq!(repository.git_output(&["show", ":tracked.txt"]), "changed");
    assert_eq!(repository.git_output(&["ls-files", "new.txt"]), "");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelled_and_stale_undo_leave_the_head_and_index_unchanged() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    for message in ["initial", "second"] {
        repository.write("tracked.txt", message);
        repository.git(&["add", "tracked.txt"]);
        repository.git(&["commit", "-m", message]);
    }
    let head = repository.git_output(&["rev-parse", "HEAD"]);
    let parent = repository.git_output(&["rev-parse", "HEAD^"]);
    let index = repository.git_output(&["ls-files", "--stage"]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    let cancellation = ash_async_utils::CancellationSource::new();
    cancellation.cancel();
    assert!(
        runtime
            .command_for(
                None,
                &ash_git::GitCommand::UndoCommit {
                    expected_head: head.clone()
                },
                &cancellation.token()
            )
            .await
            .is_err()
    );
    assert!(
        runtime
            .command_for(
                None,
                &ash_git::GitCommand::UndoCommit {
                    expected_head: parent
                },
                &ash_async_utils::CancellationSource::new().token()
            )
            .await
            .is_err()
    );
    assert_eq!(repository.git_output(&["rev-parse", "HEAD"]), head);
    assert_eq!(repository.git_output(&["ls-files", "--stage"]), index);
    assert_eq!(
        std::fs::read_to_string(repository.root().join("tracked.txt")).unwrap(),
        "second"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ignore_changes_keep_directory_scope_and_do_not_cross_authorized_connections() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use ash_file_watcher::FileWatcherEvent;
    let repository = TestRepository::init();
    repository.write("nested/.gitignore", "*.log\n");
    let external = TestRepository::init();
    external.write("rules", "*.cache\n");
    let rules = external.root().join("rules");
    repository.git(&["config", "core.excludesFile", rules.to_str().unwrap()]);
    let broker = Arc::new(UpdateBroker::default());
    let queue = NotificationQueue::default();
    let unrelated = NotificationQueue::default();
    broker.register(1, false, &queue);
    broker.fork_scope().register(2, false, &unrelated);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        broker,
    )
    .await
    .unwrap();
    let owner = runtime.repository(None).await.unwrap();
    for (paths, expected) in [
        (
            vec![owner.service.dir_root().join("nested/.gitignore")],
            serde_json::json!(["nested"]),
        ),
        (
            vec![owner.service.dir_root().join("nested/file.log")],
            serde_json::json!(["nested/file.log"]),
        ),
        (
            vec![owner.identity.git_dir().join("index")],
            serde_json::json!([]),
        ),
        (vec![rules.clone()], serde_json::json!([])),
    ] {
        let change = owner
            .ignore_change(&FileWatcherEvent::PathsChanged { paths })
            .await
            .unwrap()
            .unwrap();
        owner.updates.publish_git_ignore_changed(change);
        let events = queue.drain();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["method"], "git/ignoreChanged");
        assert_eq!(events[0]["params"]["repositoryId"], owner.descriptor.id);
        assert_eq!(events[0]["params"]["paths"], expected);
        assert!(unrelated.drain().is_empty());
    }
    assert!(
        owner
            .ignore_change(&FileWatcherEvent::PathsChanged {
                paths: vec![owner.identity.git_dir().join("refs/heads/main")],
            })
            .await
            .unwrap()
            .is_none()
    );
    assert!(queue.drain().is_empty());
    assert!(
        owner
            .watched_paths()
            .iter()
            .any(|watch| watch.path == rules && !watch.recursive)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn branch_labels_refresh_all_connections_and_preserve_history_cursors() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    for value in ["initial", "updated"] {
        repository.write("tracked.txt", value);
        repository.git(&["add", "tracked.txt"]);
        repository.git(&["commit", "-m", value]);
    }
    let broker = Arc::new(UpdateBroker::default());
    let first = NotificationQueue::default();
    let second = NotificationQueue::default();
    broker.register(1, false, &first);
    broker.register(2, false, &second);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        broker,
    )
    .await
    .unwrap();
    let initial = runtime.status().await.unwrap();
    first.drain();
    second.drain();
    let limit = std::num::NonZeroUsize::new(1).unwrap();

    for (created, expected_revision) in
        [(true, initial.revision + 1), (false, initial.revision + 2)]
    {
        let initial_graph = runtime.graph(1, limit, None).await.unwrap();
        let cursor = initial_graph.next_cursor.unwrap();
        let branches = if created {
            runtime.create_branch_for(None, "topic").await.unwrap()
        } else {
            runtime.delete_branch_for(None, "topic").await.unwrap()
        };
        assert_eq!(
            branches.iter().any(|branch| branch.name == "topic"),
            created
        );
        assert_eq!(repository.git_output(&["branch", "--show-current"]), "main");
        let notifications = first.drain();
        assert_eq!(notifications, second.drain());
        assert_eq!(notifications.len(), 1);
        assert_eq!(notifications[0]["method"], "git/statusChanged");
        assert_eq!(
            notifications[0]["params"]["status"]["revision"],
            expected_revision
        );
        let next = runtime.graph(1, limit, Some(&cursor)).await.unwrap();
        assert_eq!(next.graph_revision, initial_graph.graph_revision);
        assert_eq!(
            next.references
                .iter()
                .any(|reference| reference.name == "topic"),
            created
        );
    }

    assert!(runtime.delete_branch_for(None, "main").await.is_err());
    assert!(first.drain().is_empty());
    assert!(second.drain().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn automatic_fetch_runs_from_shared_config_without_a_frontend() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let source = TestRepository::init();
    source.write("tracked.txt", "remote commit\n");
    source.git(&["add", "tracked.txt"]);
    source.git(&["commit", "-m", "remote commit"]);
    let expected = source.git_output(&["rev-parse", "HEAD"]);

    let consumer = TestRepository::init();
    consumer.git(&["remote", "add", "origin", source.root().to_str().unwrap()]);
    let config_path = consumer.root().join("autofetch.sqlite3");
    std::fs::write(
        config_path.with_extension("toml"),
        "schemaVersion = 5\n[git]\nautofetch = 'off'\nautofetchPeriod = 1\n",
    )
    .unwrap();
    let config = Arc::new(ConfigStore::open(&config_path).unwrap());
    let broker = Arc::new(UpdateBroker::default());
    let queue = NotificationQueue::default();
    broker.register(1, false, &queue);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(consumer.root()),
        broker,
    )
    .await
    .unwrap();
    runtime.status().await.unwrap();
    queue.drain();
    let watcher = runtime.start_watching(
        Some(config.clone()),
        vec![watch_authorization(consumer.root())],
    );
    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("enable-autofetch").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                worktrees: None,
                execution: Patch::Missing,
                context: Patch::Missing,
                time_context: Patch::Missing,
                features: Patch::Missing,
                model: Patch::Missing,
                model_reasoning_effort: Patch::Missing,
                approval_review_model: Patch::Missing,
                thread_title_model: Patch::Missing,
                thread_recap_model: Patch::Missing,
                thread_recap_enabled: Patch::Missing,
                code_review_model: Patch::Missing,
                commit_message_model: Patch::Missing,
                commit_message_enabled: Patch::Missing,
                commit_message_instructions: Patch::Missing,
                advisor: Patch::Missing,
                tool_mode: Patch::Missing,
                grep_backend: Patch::Missing,
                trace: Patch::Missing,
                git: Patch::Value(GitConfig {
                    autofetch: GitAutoFetchMode::Default,
                    autofetch_period: 60,
                    rebase_when_sync: false,
                }),
                gui: Patch::Missing,
                tui: Patch::Missing,
            }),
        })
        .unwrap();

    let deadline = Instant::now() + Duration::from_secs(10);
    let mut notified = false;
    loop {
        let output = Command::new("git")
            .args(["rev-parse", "--verify", "refs/remotes/origin/main"])
            .current_dir(consumer.root())
            .output()
            .unwrap();
        for notification in queue.drain() {
            if notification["method"] == "git/statusChanged"
                && notification["params"]["status"]["historyChangeSilent"] == true
            {
                notified = true;
            }
        }
        if output.status.success() && notified {
            assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), expected);
            break;
        }
        assert!(
            Instant::now() < deadline,
            "App Server did not automatically fetch"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    let stopping = Instant::now();
    drop(watcher);
    assert!(
        stopping.elapsed() < Duration::from_millis(750),
        "stopping an idle automatic fetch worker took {:?}",
        stopping.elapsed()
    );
    assert!(
        notified,
        "completed automatic fetch must publish its status before stop"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn runtime_revisions_and_notifies_only_for_changed_repository_state() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("repository/tracked.txt", "initial\n");
    repository.write("outside.txt", "initial\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    let broker = Arc::new(UpdateBroker::default());
    let queue = NotificationQueue::default();
    broker.register(1, false, &queue);
    let authorization = mutation_authorization(&repository.root().join("repository"));
    let dir_root = authorization.dir().canonical_path().to_path_buf();
    let repository_root = Dir::open_local(repository.root())
        .unwrap()
        .canonical_path()
        .to_path_buf();
    let runtime = GitRuntime::new(test_host.handle(), authorization, broker)
        .await
        .unwrap();

    let initial = runtime.status().await.unwrap();
    assert_eq!(initial.revision, 1);
    assert_eq!(initial.history_revision, 1);
    assert_eq!(initial.path, "repository");
    assert!(initial.changes.is_empty());
    assert_eq!(queue.drain().len(), 1);
    let watched_paths = runtime.watched_paths();
    assert!(
        watched_paths
            .iter()
            .any(|watch| { watch.path == dir_root && watch.recursive })
    );
    assert!(
        watched_paths
            .iter()
            .any(|watch| { watch.path == repository_root.join(".gitignore") && !watch.recursive })
    );
    assert!(
        watched_paths
            .iter()
            .any(|watch| { watch.path == repository_root.join(".git") && watch.recursive })
    );

    repository.write("outside.txt", "outside change\n");
    let outside_only = runtime.status().await.unwrap();
    assert_eq!(outside_only.stream_instance_id, initial.stream_instance_id);
    assert_eq!(outside_only.revision, 1);
    assert!(outside_only.changes.is_empty());
    assert!(queue.drain().is_empty());

    repository.write("repository/tracked.txt", "repository change\n");
    let changed = runtime.status().await.unwrap();
    assert_eq!(changed.stream_instance_id, initial.stream_instance_id);
    assert_eq!(changed.revision, 2);
    assert_eq!(changed.history_revision, initial.history_revision);
    assert_eq!(changed.changes.len(), 1);
    let notifications = queue.drain();
    assert_eq!(notifications.len(), 1);
    assert_eq!(notifications[0]["method"], "git/statusChanged");
    assert_eq!(
        notifications[0]["params"]["status"]["streamInstanceId"],
        initial.stream_instance_id.as_str()
    );
    assert_eq!(notifications[0]["params"]["status"]["revision"], 2);

    let unchanged = runtime.status().await.unwrap();
    assert_eq!(unchanged.revision, 2);
    assert_eq!(unchanged.history_revision, initial.history_revision);
    assert!(queue.drain().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restricted_runtime_exposes_read_only_git_and_rejects_mutations() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("tracked.txt", "initial\n");
    repository.git(&["add", "tracked.txt"]);
    repository.git(&["commit", "-m", "initial"]);
    repository.write("tracked.txt", "changed\n");
    let runtime = GitRuntime::new(
        test_host.handle(),
        inspection_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();

    let status = runtime.status().await.unwrap();
    assert_eq!(status.changes.len(), 1);
    assert_eq!(runtime.recent_commits().await.unwrap().len(), 1);
    assert_eq!(runtime.local_branches().await.unwrap().len(), 1);
    assert!(runtime.text_diff().await.is_ok());
    assert!(matches!(
        runtime.stage(vec![PathBuf::from("tracked.txt")]).await,
        Err(super::GitRuntimeError::Service(
            crate::git_service::GitServiceError::Permission
        ))
    ));
    assert!(runtime.switch_branch("main").await.is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn runtime_incarnations_use_distinct_revision_scopes() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    let broker = Arc::new(UpdateBroker::default());
    let first = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::clone(&broker),
    )
    .await
    .unwrap();
    let second = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        broker,
    )
    .await
    .unwrap();

    let first_status = first.status().await.unwrap();
    let second_status = second.status().await.unwrap();

    assert!(first_status.path.is_empty());
    assert_ne!(
        first_status.stream_instance_id,
        second_status.stream_instance_id
    );
    assert_eq!(first_status.revision, 1);
    assert_eq!(second_status.revision, 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn incremental_watcher_merges_edits_clean_paths_and_directory_changes() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    for path in ["left/file.txt", "left/second.txt", "right/file.txt"] {
        repository.write(path, "initial\n");
    }
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    repository.write("right/file.txt", "unrelated dirty file\n");
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    runtime.status().await.unwrap();

    repository.write("left/file.txt", "updated\n");
    assert_incremental_matches_full(&runtime, vec![repository.root().join("left/file.txt")]).await;
    repository.write("left/file.txt", "initial\n");
    assert_incremental_matches_full(&runtime, vec![repository.root().join("left/file.txt")]).await;
    repository.write("left/new.txt", "new\n");
    repository.write("left/nested/new.txt", "new\n");
    assert_incremental_matches_full(
        &runtime,
        vec![
            repository.root().join("left"),
            repository.root().join("left/new.txt"),
        ],
    )
    .await;
    std::fs::rename(
        repository.root().join("left/nested"),
        repository.root().join("right/moved"),
    )
    .unwrap();
    assert_incremental_matches_full(
        &runtime,
        vec![
            repository.root().join("left/nested"),
            repository.root().join("right/moved"),
        ],
    )
    .await;
    std::fs::remove_file(repository.root().join("left/second.txt")).unwrap();
    assert_incremental_matches_full(&runtime, vec![repository.root().join("left/second.txt")])
        .await;
    repository.write(".gitignore", "left/new.txt\nright/moved/\n");
    assert_incremental_matches_full(&runtime, vec![repository.root().join(".gitignore")]).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn incremental_watcher_reconciles_cross_directory_index_renames_and_late_head_hints() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("left/file.txt", "original content\n");
    repository.write("right/keep.txt", "unchanged\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    runtime.status().await.unwrap();

    repository.git(&["mv", "left/file.txt", "right/renamed.txt"]);
    // Only one endpoint's hint has arrived; scoped rename pairing is insufficient.
    assert_incremental_matches_full(&runtime, vec![repository.root().join("right/renamed.txt")])
        .await;
    assert_eq!(
        runtime.status().await.unwrap().changes[0]
            .original_path
            .as_deref(),
        Some("left/file.txt")
    );
    repository.write("right/renamed.txt", "worktree edit after staged rename\n");
    assert_incremental_matches_full(&runtime, vec![repository.root().join("right/renamed.txt")])
        .await;
    repository.git(&["reset", "HEAD", "--", "left/file.txt", "right/renamed.txt"]);
    assert_incremental_matches_full(&runtime, vec![repository.root().join("right/renamed.txt")])
        .await;
    repository.git(&["commit", "--allow-empty", "-m", "external head"]);
    assert_incremental_matches_full(&runtime, vec![repository.root().join("right/renamed.txt")])
        .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelled_incremental_refresh_keeps_the_previous_snapshot() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("file.txt", "initial\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    let initial = runtime.status().await.unwrap();
    let owner = runtime.repository(None).await.unwrap();
    repository.write("file.txt", "updated\n");
    let cancellation = ash_async_utils::CancellationSource::new();
    cancellation.cancel();
    assert!(matches!(
        owner
            .refresh_from_watcher_for_request(
                &ash_file_watcher::FileWatcherEvent::PathsChanged {
                    paths: vec![repository.root().join("file.txt")],
                },
                &cancellation.token(),
            )
            .await,
        Err(super::GitRuntimeError::Service(
            crate::git_service::GitServiceError::Cancelled
        ))
    ));
    let retained = owner.state.lock().unwrap().status.clone().unwrap();
    assert_eq!(retained.changes, initial.changes);
    assert_eq!(retained.revision, initial.revision);
    assert!(!runtime.status().await.unwrap().changes.is_empty());
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn warm_edits_and_known_renames_each_need_only_one_scoped_git_process() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use std::os::unix::fs::PermissionsExt;

    let repository = TestRepository::init();
    repository.write("left/before.txt", "original\n");
    repository.write("tracked.txt", "initial\n");
    let submodule = TestRepository::init();
    submodule.write("tracked.txt", "initial\n");
    submodule.git(&["add", "."]);
    submodule.git(&["commit", "-m", "submodule"]);
    repository.git(&[
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "add",
        submodule.root().to_str().unwrap(),
        "sub",
    ]);
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    repository.git(&["mv", "left/before.txt", "after.txt"]);
    repository.git(&["config", "core.fsmonitor", "this-helper-must-never-run"]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    runtime.status().await.unwrap();
    let owner = runtime.repository(None).await.unwrap();
    let scripts = tempfile::tempdir().unwrap();
    let log = scripts.path().join("commands");
    let executable = scripts.path().join("git");
    let quote = |path: &Path| format!("'{}'", path.display().to_string().replace('\'', "'\\''"));
    let git = ash_git::GitClient::system().executable().unwrap();
    std::fs::write(
        &executable,
        format!(
            "#!/bin/sh\nfor arg do if [ \"$arg\" = --version ]; then exec {2} \"$@\"; fi; done\nprintf '%s ' \"$@\" >> {}\nprintf '\\n' >> {}\nexec {} \"$@\"\n",
            quote(&log),
            quote(&log),
            quote(&git),
        ),
    )
    .unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let client =
        ash_git::GitClient::with_executable(executable, ash_git::GitExecutionLimits::default())
            .unwrap();
    for path in ["tracked.txt", "after.txt", "sub/tracked.txt"] {
        repository.write(path, "edited in working tree\n");
        crate::git_service::with_client(client.clone(), async {
            owner
                .refresh_from_watcher_for_request(
                    &ash_file_watcher::FileWatcherEvent::PathsChanged {
                        paths: vec![repository.root().join(path)],
                    },
                    &ash_async_utils::CancellationSource::new().token(),
                )
                .await
                .unwrap();
        })
        .await;
        let incremental = owner.state.lock().unwrap().status.clone().unwrap();
        assert_eq!(incremental.changes, runtime.status().await.unwrap().changes);
    }
    let commands = std::fs::read_to_string(log).unwrap();
    let commands = commands.lines().collect::<Vec<_>>();
    assert_eq!(commands.len(), 3, "{commands:?}");
    for command in &commands {
        assert!(command.contains("--literal-pathspecs status "), "{command}");
        assert!(command.contains("core.fsmonitor=false"), "{command}");
    }
    assert!(commands[1].contains("after.txt"));
    assert!(commands[1].contains("left/before.txt"));
    assert!(
        commands[2].ends_with("-- sub "),
        "A submodule edit queries its gitlink prefix: {}",
        commands[2]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn incremental_watcher_keeps_authorized_subdirectory_paths_relative() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("scope/file.txt", "initial\n");
    repository.write("outside.txt", "outside\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        inspection_authorization(&repository.root().join("scope")),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    runtime.status().await.unwrap();
    repository.write("scope/file.txt", "inside change\n");
    repository.write("outside.txt", "outside change\n");
    assert_incremental_matches_full(&runtime, vec![repository.root().join("scope/file.txt")]).await;
    let status = runtime.status().await.unwrap();
    assert_eq!(status.changes.len(), 1);
    assert_eq!(status.changes[0].path, "file.txt");
    assert_eq!(status.path, "scope");
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ignore_answers_reuse_identity_and_survive_unrelated_edits_but_not_rule_or_index_changes() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use std::os::unix::fs::PermissionsExt;

    let repository = TestRepository::init();
    repository.write(".gitignore", "*.log\n");
    repository.write("tracked.txt", "initial\n");
    repository.write("ignored.log", "ignored\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    runtime.status().await.unwrap();
    let owner = runtime.repository(None).await.unwrap();
    let scripts = tempfile::tempdir().unwrap();
    let log = scripts.path().join("commands");
    let executable = scripts.path().join("git");
    let quote = |path: &Path| format!("'{}'", path.display().to_string().replace('\'', "'\\''"));
    let git = ash_git::GitClient::system().executable().unwrap();
    std::fs::write(
        &executable,
        format!(
            "#!/bin/sh\nfor arg do if [ \"$arg\" = --version ]; then exec {2} \"$@\"; fi; done\nprintf '%s ' \"$@\" >> {}\nprintf '\\n' >> {}\nexec {} \"$@\"\n",
            quote(&log),
            quote(&log),
            quote(&git),
        ),
    )
    .unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let client =
        ash_git::GitClient::with_executable(executable, ash_git::GitExecutionLimits::default())
            .unwrap();
    let token = ash_async_utils::CancellationSource::new().token();
    let paths = vec![PathBuf::from("tracked.txt"), PathBuf::from("ignored.log")];
    let query = async || {
        crate::git_service::with_client(client.clone(), async {
            runtime
                .check_ignore_for(None, &paths, &token)
                .await
                .unwrap()
        })
        .await
    };
    let commands = || std::fs::read_to_string(&log).unwrap();
    assert_eq!(query().await, vec![PathBuf::from("ignored.log")]);
    assert_eq!(query().await, vec![PathBuf::from("ignored.log")]);
    assert_eq!(commands().lines().count(), 1);
    assert!(!commands().contains("rev-parse"));

    owner
        .ignore_change(&ash_file_watcher::FileWatcherEvent::PathsChanged {
            paths: vec![repository.root().join("unrelated.txt")],
        })
        .await
        .unwrap();
    assert_eq!(query().await, vec![PathBuf::from("ignored.log")]);
    assert_eq!(commands().lines().count(), 1);

    repository.git(&["add", "--force", "ignored.log"]);
    owner
        .ignore_change(&ash_file_watcher::FileWatcherEvent::PathsChanged {
            paths: vec![owner.identity.git_dir().join("index")],
        })
        .await
        .unwrap();
    assert!(query().await.is_empty());
    assert_eq!(commands().lines().count(), 2);
    repository.git(&["reset", "--quiet", "HEAD", "--", "ignored.log"]);
    // A caller may force refresh before the index watcher catches up.
    runtime.status().await.unwrap();
    assert_eq!(query().await, vec![PathBuf::from("ignored.log")]);
    assert_eq!(commands().lines().count(), 3);

    repository.write(".gitignore", "*.txt\n");
    owner
        .ignore_change(&ash_file_watcher::FileWatcherEvent::PathsChanged {
            paths: vec![repository.root().join(".gitignore")],
        })
        .await
        .unwrap();
    assert!(
        query().await.is_empty(),
        "Tracked files remain excluded from ignore decorations"
    );
    assert_eq!(commands().lines().count(), 4);
    let cancelled = ash_async_utils::CancellationSource::new();
    cancelled.cancel();
    assert!(matches!(
        runtime
            .check_ignore_for(None, &paths, &cancelled.token())
            .await,
        Err(super::GitRuntimeError::Service(
            crate::git_service::GitServiceError::Cancelled
        ))
    ));
    assert_eq!(commands().lines().count(), 4);
}

async fn assert_incremental_matches_full(runtime: &GitRuntime, paths: Vec<PathBuf>) {
    let owner = runtime.repository(None).await.unwrap();
    owner
        .refresh_from_watcher_for_request(
            &ash_file_watcher::FileWatcherEvent::PathsChanged { paths },
            &ash_async_utils::CancellationSource::new().token(),
        )
        .await
        .unwrap();
    let incremental = owner.state.lock().unwrap().status.clone().unwrap();
    let full = runtime.status().await.unwrap();
    assert_eq!(incremental.head, full.head);
    assert_eq!(incremental.changes, full.changes);
    assert_eq!(
        incremental.revision, full.revision,
        "A full read after an equivalent delta must not notify again"
    );
    assert_eq!(incremental.history_revision, full.history_revision);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ignore_cache_is_bounded_and_preserves_complete_batched_answers() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write(".gitignore", "*.log\n");
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    let paths = (0..5000)
        .map(|index| PathBuf::from(format!("logs/{index}.log")))
        .collect::<Vec<_>>();
    let token = ash_async_utils::CancellationSource::new().token();
    assert_eq!(
        runtime
            .check_ignore_for(None, &paths, &token)
            .await
            .unwrap(),
        paths
    );
    assert_eq!(
        runtime
            .check_ignore_for(None, &paths, &token)
            .await
            .unwrap(),
        paths
    );
    assert!(
        runtime
            .repository(None)
            .await
            .unwrap()
            .ignore_cache
            .lock()
            .unwrap()
            .paths
            .len()
            <= 4096
    );
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ignore_query_finishing_after_invalidation_cannot_repopulate_the_cache() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use std::os::unix::fs::PermissionsExt;
    struct ReleaseOnDrop(PathBuf);
    impl Drop for ReleaseOnDrop {
        fn drop(&mut self) {
            let _ = std::fs::write(&self.0, "release");
        }
    }
    let repository = TestRepository::init();
    repository.write(".gitignore", "*.log\n");
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    let owner = runtime.repository(None).await.unwrap();
    let scripts = tempfile::tempdir().unwrap();
    let started = scripts.path().join("started");
    let release = ReleaseOnDrop(scripts.path().join("release"));
    let executable = scripts.path().join("git");
    let quote = |path: &Path| format!("'{}'", path.display().to_string().replace('\'', "'\\''"));
    let git = ash_git::GitClient::system().executable().unwrap();
    std::fs::write(&executable, format!(
        "#!/bin/sh\nfor arg do if [ \"$arg\" = --version ]; then exec {2} \"$@\"; fi; done\nprintf 'start\\n' >> {}\nwhile ! test -f {}; do sleep 0.01; done\nexec {} \"$@\"\n",
        quote(&started), quote(&release.0), quote(&git),
    )).unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let client =
        ash_git::GitClient::with_executable(executable, ash_git::GitExecutionLimits::default())
            .unwrap();
    let token = ash_async_utils::CancellationSource::new().token();
    let paths = vec![PathBuf::from("ignored.log")];
    {
        let _release_on_failure = ReleaseOnDrop(release.0.clone());
        let query = async {
            crate::git_service::with_client(client.clone(), async {
                runtime
                    .check_ignore_for(None, &paths, &token)
                    .await
                    .unwrap()
            })
            .await
        };
        let (query, ()) = tokio::join!(query, async {
            let deadline = Instant::now() + Duration::from_secs(5);
            while !started.exists() {
                assert!(Instant::now() < deadline, "Ignore query did not start");
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            owner
                .ignore_change(&ash_file_watcher::FileWatcherEvent::PathsChanged {
                    paths: vec![repository.root().join("ignored.log")],
                })
                .await
                .unwrap();
            std::fs::write(&release.0, "release").unwrap();
        });
        assert_eq!(query, paths);
    };
    assert_eq!(
        crate::git_service::with_client(client, async {
            runtime
                .check_ignore_for(None, &paths, &token)
                .await
                .unwrap()
        })
        .await,
        paths
    );
    assert_eq!(std::fs::read_to_string(started).unwrap().lines().count(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn checkpoint_watch_hints_preserve_external_edits_and_rescans() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use ash_async_utils::CancellationSource;
    use ash_file_watcher::FileWatcherEvent;

    let repository = TestRepository::init();
    repository.write("tracked.txt", "original\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    runtime.status().await.unwrap();
    let owner = runtime.repository(None).await.unwrap();
    let git_dir = owner.identity.common_dir();
    let private_paths = vec![
        git_dir.join("ash-tree-index-test.lock"),
        git_dir.join("refs/ash/messages/checkpoint.lock"),
        git_dir.join("refs/ash/changes/change/after"),
        git_dir.join("objects/pack/pack-test.pack"),
    ];
    let event = |paths| FileWatcherEvent::PathsChanged { paths };
    assert!(
        owner
            .relevant_status_hints(event(private_paths.clone()))
            .is_none()
    );

    repository.write("tracked.txt", "external edit\n");
    repository.git(&["branch", "external"]);
    let mut paths = private_paths;
    paths.extend([
        repository.root().join("tracked.txt"),
        git_dir.join("refs/heads/external"),
    ]);
    let event = owner.relevant_status_hints(event(paths)).unwrap();
    owner
        .refresh_from_watcher_for_request(&event, &CancellationSource::new().token())
        .await
        .unwrap();
    let state = owner.state.lock().unwrap();
    assert_eq!(
        state.status.as_ref().unwrap().changes[0].path,
        "tracked.txt"
    );
    assert!(
        state
            .references
            .as_ref()
            .unwrap()
            .references
            .iter()
            .any(|reference| reference.name() == "external")
    );
    drop(state);
    let overflow = FileWatcherEvent::RescanRequired {
        watched_paths: vec![git_dir.to_path_buf()],
    };
    assert_eq!(
        owner.relevant_status_hints(overflow.clone()),
        Some(overflow)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn live_git_watcher_reports_external_edits_and_branch_switch() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("tracked.txt", "original\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    repository.git(&["branch", "external"]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    let descriptors = runtime.repositories().repositories;
    let _watcher = runtime.start_watching(None, vec![watch_authorization(repository.root())]);
    let wait_for_status = async |predicate: &dyn Fn(&super::GitStatusResult) -> bool| {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let statuses = runtime.published_statuses_for(&descriptors).await.unwrap();
            if let Some(status) = statuses.first().filter(|status| predicate(status)) {
                return status.clone();
            }
            assert!(
                Instant::now() < deadline,
                "watcher did not publish: {statuses:?}"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    };
    let initial = wait_for_status(&|status| status.changes.is_empty()).await;

    repository.write("tracked.txt", "external edit\n");
    repository.write("new.txt", "untracked\n");
    let edited = wait_for_status(&|status| status.changes.len() == 2).await;
    assert!(edited.revision > initial.revision);

    repository.git(&["switch", "external"]);
    let switched = wait_for_status(
        &|status| matches!(&status.head, super::GitHeadDto::Branch { name, .. } if name == "external"),
    ).await;
    assert_eq!(switched.changes, edited.changes);
    assert!(switched.revision > edited.revision);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn watcher_file_updates_reuse_refs_until_metadata_changes_or_head_moves() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("tracked.txt", "initial\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    let broker = Arc::new(UpdateBroker::default());
    let queue = NotificationQueue::default();
    broker.register(1, false, &queue);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        broker,
    )
    .await
    .unwrap();
    let initial = runtime.status().await.unwrap();
    queue.drain();
    let owner = runtime.repository(None).await.unwrap();
    let token = ash_async_utils::CancellationSource::new().token();
    let edit = ash_file_watcher::FileWatcherEvent::PathsChanged {
        paths: vec![repository.root().join("tracked.txt")],
    };

    // A metadata notification may arrive after the file notification. Only that
    // later notification needs to scan refs; file state should be visible first.
    repository.git(&["branch", "external"]);
    repository.write("tracked.txt", "updated\n");
    owner
        .refresh_from_watcher_for_request(&edit, &token)
        .await
        .unwrap();
    let events = queue.drain();
    assert_eq!(events.len(), 1);
    assert_eq!(
        events[0]["params"]["status"]["changes"][0]["path"],
        "tracked.txt"
    );
    assert_eq!(
        events[0]["params"]["status"]["historyRevision"],
        initial.history_revision
    );
    assert!(
        !owner
            .state
            .lock()
            .unwrap()
            .references
            .as_ref()
            .unwrap()
            .references
            .iter()
            .any(|reference| reference.name() == "external")
    );

    owner
        .refresh_from_watcher_for_request(
            &ash_file_watcher::FileWatcherEvent::PathsChanged {
                paths: vec![owner.identity.common_dir().join("refs/heads/external")],
            },
            &token,
        )
        .await
        .unwrap();
    assert_eq!(queue.drain().len(), 1);
    {
        let state = owner.state.lock().unwrap();
        assert_eq!(state.history_revision, initial.history_revision + 1);
        assert!(
            state
                .references
                .as_ref()
                .unwrap()
                .references
                .iter()
                .any(|reference| reference.name() == "external")
        );
    }

    // A new HEAD invalidates cached refs even if only the file hint has arrived.
    repository.git(&["commit", "--allow-empty", "-m", "external head"]);
    owner
        .refresh_from_watcher_for_request(&edit, &token)
        .await
        .unwrap();
    assert_eq!(queue.drain().len(), 1);
    let state = owner.state.lock().unwrap();
    assert_ne!(state.status.as_ref().unwrap().head, initial.head);
    assert_eq!(state.history_revision, initial.history_revision + 2);
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn file_read_finishes_during_background_ref_scan_while_writes_remain_excluded() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use std::os::unix::fs::PermissionsExt;
    struct ReleaseOnDrop(PathBuf);
    impl Drop for ReleaseOnDrop {
        fn drop(&mut self) {
            let _ = std::fs::write(&self.0, "release");
        }
    }
    let repository = TestRepository::init();
    repository.write("tracked.txt", "index baseline\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    repository.write("tracked.txt", "working contents\n");
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    runtime.status().await.unwrap();
    let owner = runtime.repository(None).await.unwrap();
    let scripts = tempfile::tempdir().unwrap();
    let started = scripts.path().join("started");
    let release = ReleaseOnDrop(scripts.path().join("release"));
    let executable = scripts.path().join("git");
    let quote = |path: &Path| format!("'{}'", path.display().to_string().replace('\'', "'\\''"));
    let git = ash_git::GitClient::system().executable().unwrap();
    std::fs::write(&executable, format!(
        "#!/bin/sh\nfor arg do if [ \"$arg\" = for-each-ref ]; then touch {}; while ! test -f {}; do sleep 0.01; done; break; fi; done\nexec {} \"$@\"\n",
        quote(&started), quote(&release.0), quote(&git),
    )).unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let client =
        ash_git::GitClient::with_executable(executable, ash_git::GitExecutionLimits::default())
            .unwrap();
    let token = ash_async_utils::CancellationSource::new().token();
    {
        // Release the fixture even when an assertion fails.
        let _release = ReleaseOnDrop(release.0.clone());
        let refresh = async {
            crate::git_service::with_client(client, async {
                owner
                    .refresh_from_watcher_for_request(
                        &ash_file_watcher::FileWatcherEvent::RescanRequired {
                            watched_paths: vec![repository.root().to_path_buf()],
                        },
                        &token,
                    )
                    .await
            })
            .await
        };
        let (refresh, contents) = tokio::join!(refresh, async {
            let deadline = Instant::now() + Duration::from_secs(5);
            while !started.exists() {
                assert!(Instant::now() < deadline, "background scan did not start");
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            assert!(
                matches!(owner.operation.try_lock(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
            );
            let read = owner.change_file(
                Path::new("tracked.txt"),
                ash_app_server_protocol::protocol::git::GitChangeFileComparisonDto::Unstaged,
            );
            tokio::pin!(read);
            let early = tokio::time::timeout(Duration::from_secs(2), &mut read).await;
            std::fs::write(&release.0, "release").unwrap();
            early
                .expect("file read must complete during the scan")
                .unwrap()
        });
        refresh.unwrap();
        assert!(
            matches!(contents.original, ash_app_server_protocol::protocol::git::GitCommitFileContentDto::Text { text } if text == "index baseline\n")
        );
        assert!(
            matches!(contents.modified, ash_app_server_protocol::protocol::git::GitCommitFileContentDto::Text { text } if text == "working contents\n")
        );
    };
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn watcher_config_sources_and_rescans_refresh_refs() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("tracked.txt", "initial\n");
    repository.write(
        "included.config",
        "[remote \"origin\"]\nurl = https://example.invalid/first\n",
    );
    repository.git(&["config", "include.path", "../included.config"]);
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    let broker = Arc::new(UpdateBroker::default());
    let queue = NotificationQueue::default();
    broker.register(1, false, &queue);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        broker,
    )
    .await
    .unwrap();
    let initial = runtime.status().await.unwrap();
    queue.drain();
    let owner = runtime.repository(None).await.unwrap();
    let token = ash_async_utils::CancellationSource::new().token();

    // Included config can live inside the worktree, but changing it invalidates
    // remote metadata rather than taking the ordinary file refresh path.
    repository.write(
        "included.config",
        "[remote \"renamed\"]\nurl = https://example.invalid/second\n",
    );
    owner
        .refresh_from_watcher_for_request(
            &ash_file_watcher::FileWatcherEvent::PathsChanged {
                paths: vec![repository.root().join("included.config")],
            },
            &token,
        )
        .await
        .unwrap();
    assert_eq!(queue.drain().len(), 1);
    assert_eq!(
        owner
            .state
            .lock()
            .unwrap()
            .references
            .as_ref()
            .unwrap()
            .catalog
            .remotes,
        vec!["renamed"]
    );

    repository.git(&["tag", "external"]);
    owner
        .refresh_from_watcher_for_request(
            &ash_file_watcher::FileWatcherEvent::RescanRequired {
                watched_paths: vec![repository.root().to_path_buf()],
            },
            &token,
        )
        .await
        .unwrap();
    assert_eq!(queue.drain().len(), 1);
    let state = owner.state.lock().unwrap();
    assert_eq!(state.history_revision, initial.history_revision + 2);
    assert_eq!(
        state.references.as_ref().unwrap().catalog.tags[0].0,
        "external"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn staged_preview_waits_for_watcher_publication_but_shares_the_summary_lease() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("before.txt", "base\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    repository.git(&["mv", "before.txt", "after.txt"]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    runtime.status().await.unwrap();
    let owner = runtime.repository(None).await.unwrap();
    let scan = owner.watcher_scan.write().await;
    let _summary = owner.operation.read().await.unwrap();
    let read = owner.change_file(
        Path::new("after.txt"),
        super::GitChangeFileComparisonDto::Staged,
    );
    tokio::pin!(read);
    assert!(
        tokio::time::timeout(Duration::from_millis(100), &mut read)
            .await
            .is_err()
    );
    drop(scan);
    let file = tokio::time::timeout(Duration::from_secs(3), read)
        .await
        .expect("staged preview queued behind the summary")
        .unwrap();
    assert!(
        matches!(file.original, super::GitCommitFileContentDto::Text { text } if text == "base\n")
    );
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn staged_read_does_not_use_a_rename_mapping_waiting_for_background_publication() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use std::os::unix::fs::PermissionsExt;
    struct ReleaseOnDrop(PathBuf);
    impl Drop for ReleaseOnDrop {
        fn drop(&mut self) {
            let _ = std::fs::write(&self.0, "release");
        }
    }
    let repository = TestRepository::init();
    repository.write("before.txt", "base\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    repository.git(&["mv", "before.txt", "after.txt"]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    runtime.status().await.unwrap();
    let owner = runtime.repository(None).await.unwrap();
    // The old resource maps HEAD:before.txt to index:after.txt. A subsequent
    // external commit makes HEAD:after.txt the correct baseline for that path.
    repository.git(&["commit", "-m", "rename"]);
    repository.write("after.txt", "fresh index\n");
    repository.git(&["add", "."]);
    let scripts = tempfile::tempdir().unwrap();
    let started = scripts.path().join("started");
    let release = ReleaseOnDrop(scripts.path().join("release"));
    let executable = scripts.path().join("git");
    let quote = |path: &Path| format!("'{}'", path.display().to_string().replace('\'', "'\\''"));
    let git = ash_git::GitClient::system().executable().unwrap();
    std::fs::write(&executable, format!(
        "#!/bin/sh\nfor arg do if [ \"$arg\" = for-each-ref ]; then touch {}; while ! test -f {}; do sleep 0.01; done; break; fi; done\nexec {} \"$@\"\n",
        quote(&started), quote(&release.0), quote(&git),
    )).unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let client =
        ash_git::GitClient::with_executable(executable, ash_git::GitExecutionLimits::default())
            .unwrap();
    let token = ash_async_utils::CancellationSource::new().token();
    {
        let _release = ReleaseOnDrop(release.0.clone());
        let refresh = async {
            crate::git_service::with_client(client, async {
                owner
                    .refresh_from_watcher_for_request(
                        &ash_file_watcher::FileWatcherEvent::RescanRequired {
                            watched_paths: vec![repository.root().to_path_buf()],
                        },
                        &token,
                    )
                    .await
            })
            .await
        };
        let (refresh, contents) = tokio::join!(refresh, async {
            let deadline = Instant::now() + Duration::from_secs(5);
            while !started.exists() {
                assert!(Instant::now() < deadline, "background scan did not start");
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            let read = owner.change_file(
                Path::new("after.txt"),
                ash_app_server_protocol::protocol::git::GitChangeFileComparisonDto::Staged,
            );
            tokio::pin!(read);
            let early = tokio::time::timeout(Duration::from_millis(200), &mut read).await;
            std::fs::write(&release.0, "release").unwrap();
            match early {
                Ok(file) => file,
                Err(_) => tokio::time::timeout(Duration::from_secs(2), read)
                    .await
                    .unwrap(),
            }
            .unwrap()
        });
        refresh.unwrap();
        assert!(
            matches!(contents.original, ash_app_server_protocol::protocol::git::GitCommitFileContentDto::Text { text } if text == "base\n")
        );
        assert!(
            matches!(contents.modified, ash_app_server_protocol::protocol::git::GitCommitFileContentDto::Text { text } if text == "fresh index\n")
        );
    };
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unchanged_watcher_refresh_keeps_graph_cursor_alive() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("tracked.txt", "initial\n");
    repository.git(&["add", "tracked.txt"]);
    repository.git(&["commit", "-m", "initial"]);
    repository.write("tracked.txt", "updated\n");
    repository.git(&["add", "tracked.txt"]);
    repository.git(&["commit", "-m", "updated"]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    runtime.status().await.unwrap();

    let first_page = runtime
        .graph(1, std::num::NonZeroUsize::new(1).unwrap(), None)
        .await
        .unwrap();
    let cursor = first_page.next_cursor.expect("graph continuation cursor");

    runtime
        .repository(None)
        .await
        .unwrap()
        .refresh_from_watcher()
        .await;

    let final_page = runtime
        .graph(1, std::num::NonZeroUsize::new(1).unwrap(), Some(&cursor))
        .await
        .unwrap();
    assert_eq!(final_page.commits.len(), 1);
    assert!(!final_page.has_more);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn worktree_and_index_changes_preserve_history_revision_and_graph_cursor() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    for message in ["first", "second", "third", "fourth"] {
        repository.write("tracked.txt", message);
        repository.git(&["add", "."]);
        repository.git(&["commit", "-m", message]);
    }
    let broker = Arc::new(UpdateBroker::default());
    let queue = NotificationQueue::default();
    broker.register(1, false, &queue);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        broker,
    )
    .await
    .unwrap();
    let initial = runtime.status().await.unwrap();
    queue.drain();
    let limit = std::num::NonZeroUsize::new(1).unwrap();
    let mut page = runtime.graph(1, limit, None).await.unwrap();
    let mut previous = initial.clone();
    repository.write("tracked.txt", "worktree edit\n");
    for mutation in 0..3 {
        let status = match mutation {
            0 => runtime.status().await.unwrap(),
            1 => runtime
                .stage(vec![PathBuf::from("tracked.txt")])
                .await
                .unwrap(),
            2 => runtime
                .unstage_for(None, vec![PathBuf::from("tracked.txt")])
                .await
                .unwrap(),
            _ => unreachable!(),
        };
        assert!(status.revision > previous.revision);
        assert_eq!(status.history_revision, initial.history_revision);
        assert_eq!(status.head, initial.head);
        let notifications = queue.drain();
        assert_eq!(notifications.len(), 1);
        assert_eq!(
            notifications[0]["params"]["status"]["historyRevision"],
            initial.history_revision
        );
        let cursor = page.next_cursor.unwrap();
        page = runtime.graph(1, limit, Some(&cursor)).await.unwrap();
        previous = status;
    }
    assert!(!page.has_more);
    let cursor = runtime
        .graph(1, limit, None)
        .await
        .unwrap()
        .next_cursor
        .unwrap();
    let fetched = runtime
        .fetch(&ash_async_utils::CancellationSource::new().token())
        .await
        .unwrap();
    assert_eq!(fetched.history_revision, initial.history_revision);
    assert!(runtime.graph(1, limit, Some(&cursor)).await.is_ok());
    let cursor = runtime
        .graph(1, limit, None)
        .await
        .unwrap()
        .next_cursor
        .unwrap();
    runtime
        .stage(vec![PathBuf::from("tracked.txt")])
        .await
        .unwrap();
    repository.git(&["config", "user.name", ""]);
    repository.git(&["config", "user.email", ""]);
    assert!(
        runtime
            .commit_for(None, GitCommitRequest::new("failed".into()).unwrap())
            .await
            .is_err()
    );
    assert_eq!(
        runtime.status().await.unwrap().history_revision,
        initial.history_revision
    );
    assert!(
        runtime.graph(1, limit, Some(&cursor)).await.is_ok(),
        "A failed commit that only staged files preserves history"
    );
    repository.git(&["config", "user.name", "History Test"]);
    repository.git(&["config", "user.email", "history@example.invalid"]);
    let cursor = runtime
        .graph(1, limit, None)
        .await
        .unwrap()
        .next_cursor
        .unwrap();
    let committed = runtime
        .commit_for(None, GitCommitRequest::new("fifth".into()).unwrap())
        .await
        .unwrap();
    assert!(committed.status.history_revision > initial.history_revision);
    assert!(matches!(
        runtime.graph(1, limit, Some(&cursor)).await,
        Err(super::GitRuntimeError::InvalidGraphCursor)
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn status_publications_capture_upstream_commits_and_preserve_missing_refs() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("file.txt", "first\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "first"]);
    let base = repository.git_output(&["rev-parse", "HEAD"]);
    repository.write("file.txt", "second\n");
    repository.git(&["commit", "-am", "second"]);
    let tip = repository.git_output(&["rev-parse", "HEAD"]);
    repository.git(&["remote", "add", "origin", "/unused-synthetic-remote"]);
    repository.git(&["update-ref", "refs/remotes/origin/main", &base]);
    repository.git(&["branch", "--set-upstream-to=origin/main", "main"]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    let mut previous_revision = 0;
    for expected in [Some(base.as_str()), Some(tip.as_str()), None] {
        if let Some(object_id) = expected {
            repository.git(&["update-ref", "refs/remotes/origin/main", object_id]);
        } else {
            repository.git(&["update-ref", "-d", "refs/remotes/origin/main"]);
        }
        let status = runtime.status().await.unwrap();
        let ash_app_server_protocol::protocol::git::GitHeadDto::Branch {
            upstream: Some(upstream),
            ..
        } = status.head
        else {
            panic!("Expected a configured upstream, including after its ref is deleted");
        };
        assert_eq!(upstream.object_id.as_deref(), expected);
        assert!(status.history_revision > previous_revision);
        previous_revision = status.history_revision;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn history_refresh_reads_metadata_without_scanning_or_replacing_working_tree_state() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    for message in ["first", "second"] {
        repository.write("file.txt", message);
        repository.git(&["add", "."]);
        repository.git(&["commit", "-m", message]);
    }
    repository.write("file.txt", "modified\n");
    let broker = Arc::new(UpdateBroker::default());
    let queue = NotificationQueue::default();
    broker.register(1, false, &queue);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        broker,
    )
    .await
    .unwrap();
    let initial = runtime.status().await.unwrap();
    queue.drain();
    repository.write("new.txt", "not scanned by history\n");
    repository.git(&["tag", "new-label", "HEAD"]);
    let ((refs, graph), timings) = crate::git_service::observe_request(async {
        let refs = runtime.history_refs_for(None).await.unwrap();
        let graph = runtime
            .graph(1, std::num::NonZeroUsize::new(1).unwrap(), None)
            .await
            .unwrap();
        (refs, graph)
    })
    .await;
    assert_eq!(
        refs.status.changes, initial.changes,
        "History preserves the last authoritative path snapshot"
    );
    assert!(
        refs.references
            .iter()
            .any(|reference| reference.name == "new-label")
    );
    assert_eq!(graph.commits[0].subject, "second");
    let tag = refs
        .references
        .iter()
        .find(|reference| reference.name == "new-label")
        .unwrap();
    let details = tag
        .commit_details
        .as_ref()
        .expect("reference metadata reaches the protocol");
    assert_eq!(details.subject, "second");
    assert!(!details.author_name.is_empty());
    assert_eq!(
        serde_json::to_value(tag).unwrap()["commitDetails"]["timestampSeconds"].as_i64(),
        Some(details.timestamp_seconds)
    );
    assert!(!timings.records.is_empty());
    assert!(
        timings
            .records
            .iter()
            .all(|record| !matches!(record.kind, ash_git::GitProcessKind::Status)),
        "{timings:?}"
    );
    assert_eq!(
        queue.drain().len(),
        1,
        "Reference changes still notify other history consumers"
    );
    let updated = runtime.status().await.unwrap();
    assert!(
        updated
            .changes
            .iter()
            .any(|change| change.path == "new.txt")
    );
    queue.drain();
    let ((refs, _), timings) = crate::git_service::observe_request(async {
        (
            runtime.history_refs_for(None).await.unwrap(),
            runtime
                .graph(1, std::num::NonZeroUsize::new(1).unwrap(), None)
                .await
                .unwrap(),
        )
    })
    .await;
    assert_eq!(refs.status, updated);
    assert!(
        queue.drain().is_empty(),
        "An unchanged history refresh publishes no status update"
    );
    assert!(
        timings
            .records
            .iter()
            .all(|record| !matches!(record.kind, ash_git::GitProcessKind::Status)),
        "{timings:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn new_graph_observes_external_changes_before_a_late_watcher_refresh() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    for message in ["first", "second"] {
        repository.write("file.txt", message);
        repository.git(&["add", "."]);
        repository.git(&["commit", "-m", message]);
    }
    repository.git(&[
        "remote",
        "add",
        "origin",
        "https://github.com/example/old.git",
    ]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    runtime.status().await.unwrap();

    // The graph request reaches the backend before the remote edit's watcher event.
    repository.git(&[
        "remote",
        "set-url",
        "origin",
        "https://github.com/example/new.git",
    ]);
    let limit = std::num::NonZeroUsize::new(1).unwrap();
    let first_page = runtime.graph(1, limit, None).await.unwrap();
    assert_eq!(
        first_page.remotes[0].identity.as_ref().unwrap().repository,
        "new"
    );
    let cursor = first_page.next_cursor.unwrap();
    runtime
        .repository(None)
        .await
        .unwrap()
        .refresh_from_watcher()
        .await;

    let final_page = runtime.graph(1, limit, Some(&cursor)).await.unwrap();
    assert_eq!(final_page.commits.len(), 1);
    assert_ne!(
        first_page.commits[0].object_id,
        final_page.commits[0].object_id
    );
    assert!(!final_page.has_more);
    assert!(final_page.next_cursor.is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn external_ref_and_remote_changes_publish_without_head_or_file_changes() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    for message in ["first", "second"] {
        repository.write("file.txt", message);
        repository.git(&["add", "."]);
        repository.git(&["commit", "-m", message]);
    }
    let broker = Arc::new(UpdateBroker::default());
    let first = NotificationQueue::default();
    let second = NotificationQueue::default();
    broker.register(1, false, &first);
    broker.register(2, false, &second);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        broker,
    )
    .await
    .unwrap();
    let initial = runtime.status().await.unwrap();
    first.drain();
    second.drain();
    let limit = std::num::NonZeroUsize::new(1).unwrap();
    let commands: &[&[&str]] = &[
        &["branch", "external"],
        &["tag", "external-tag"],
        &["remote", "add", "origin", "https://example.invalid/first"],
        &[
            "remote",
            "set-url",
            "origin",
            "https://example.invalid/second",
        ],
        &["update-ref", "refs/remotes/origin/topic", "HEAD"],
        &["tag", "-d", "external-tag"],
        &["branch", "-d", "external"],
        &["update-ref", "-d", "refs/remotes/origin/topic"],
    ];
    for (index, command) in commands.iter().enumerate() {
        let cursor = runtime
            .graph(1, limit, None)
            .await
            .unwrap()
            .next_cursor
            .unwrap();
        repository.git(command);
        let status = runtime.status().await.unwrap();
        assert_eq!(status.head, initial.head);
        assert_eq!(status.changes, initial.changes);
        assert_eq!(status.revision, initial.revision + index as u64 + 1);
        assert_eq!(
            status.history_revision,
            initial.history_revision + index as u64 + 1
        );
        let notifications = first.drain();
        assert_eq!(notifications, second.drain());
        assert_eq!(notifications.len(), 1);
        let next = runtime.graph(1, limit, Some(&cursor)).await.unwrap();
        assert_eq!(
            next.graph_revision, 1,
            "Label and remote metadata changes preserve the traversal"
        );
    }
    let cursor = runtime
        .graph(1, limit, None)
        .await
        .unwrap()
        .next_cursor
        .unwrap();
    repository.git(&["pack-refs", "--all", "--prune"]);
    runtime.status().await.unwrap();
    assert!(first.drain().is_empty());
    assert!(second.drain().is_empty());
    assert!(runtime.graph(1, limit, Some(&cursor)).await.is_ok());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn default_reference_changes_publish_without_changing_head_or_traversal() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("file.txt", "base");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "base"]);
    repository.git(&[
        "remote",
        "add",
        "origin",
        "https://example.invalid/repository",
    ]);
    repository.git(&["update-ref", "refs/remotes/origin/main", "HEAD"]);
    repository.git(&["update-ref", "refs/remotes/origin/release", "HEAD"]);
    let broker = Arc::new(UpdateBroker::default());
    let queue = NotificationQueue::default();
    broker.register(1, false, &queue);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        broker,
    )
    .await
    .unwrap();
    let initial = runtime.history_refs_for(None).await.unwrap();
    assert!(initial.base_reference.is_none());
    queue.drain();
    for name in ["main", "release"] {
        repository.git(&[
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            &format!("refs/remotes/origin/{name}"),
        ]);
        let refs = runtime.history_refs_for(None).await.unwrap();
        assert_eq!(refs.status.head, initial.status.head);
        assert_eq!(refs.graph_revision, initial.graph_revision);
        assert_eq!(refs.base_reference.unwrap().name, format!("origin/{name}"));
        assert_eq!(queue.drain().len(), 1);
    }
    repository.git(&["symbolic-ref", "--delete", "refs/remotes/origin/HEAD"]);
    assert!(
        runtime
            .history_refs_for(None)
            .await
            .unwrap()
            .base_reference
            .is_none()
    );
    assert_eq!(queue.drain().len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ref_snapshots_preserve_ancestor_labels_but_invalidate_added_and_removed_histories() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    for value in ["first", "second", "third"] {
        repository.write("tracked.txt", value);
        repository.git(&["add", "tracked.txt"]);
        repository.git(&["commit", "-m", value]);
    }
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    let limit = std::num::NonZeroUsize::new(1).unwrap();
    let first = runtime.graph(1, limit, None).await.unwrap();
    let cursor = first.next_cursor.as_deref().unwrap();
    let original_head = runtime.status().await.unwrap().head;
    for command in [
        &["tag", "label", "HEAD~1"][..],
        &["branch", "ancestor", "HEAD~2"][..],
        &["tag", "-f", "label", "HEAD~2"][..],
        &["tag", "-d", "label"][..],
        &["branch", "-D", "ancestor"][..],
    ] {
        repository.git(command);
        let refs = runtime.history_refs_for(None).await.unwrap();
        assert_eq!(refs.graph_revision, first.graph_revision);
        assert_eq!(refs.status.head, original_head);
    }
    assert_eq!(
        runtime.graph(1, limit, Some(cursor)).await.unwrap().commits[0].subject,
        "second"
    );
    assert_eq!(
        runtime.graph(1, limit, Some(cursor)).await.unwrap().commits[0].subject,
        "first"
    );
    let cursor = runtime
        .graph(1, limit, None)
        .await
        .unwrap()
        .next_cursor
        .unwrap();
    let separate = repository.git_output(&["commit-tree", "HEAD^{tree}", "-m", "separate history"]);
    repository.git(&["update-ref", "refs/heads/separate", &separate]);
    let added = runtime.history_refs_for(None).await.unwrap();
    assert!(added.graph_revision > first.graph_revision);
    assert_eq!(added.status.head, original_head);
    assert!(matches!(
        runtime.graph(1, limit, Some(&cursor)).await,
        Err(super::GitRuntimeError::InvalidGraphCursor)
    ));
    let all = runtime
        .graph(1, std::num::NonZeroUsize::new(10).unwrap(), None)
        .await
        .unwrap();
    assert!(
        all.commits
            .iter()
            .any(|commit| commit.object_id == separate)
    );
    let cursor = runtime
        .graph(1, limit, None)
        .await
        .unwrap()
        .next_cursor
        .unwrap();
    repository.git(&["branch", "-D", "separate"]);
    let removed = runtime.history_refs_for(None).await.unwrap();
    assert!(removed.graph_revision > added.graph_revision);
    assert!(matches!(
        runtime.graph(1, limit, Some(&cursor)).await,
        Err(super::GitRuntimeError::InvalidGraphCursor)
    ));
    let all = runtime
        .graph(1, std::num::NonZeroUsize::new(10).unwrap(), None)
        .await
        .unwrap();
    assert_eq!(
        all.commits
            .iter()
            .map(|commit| commit.subject.as_str())
            .collect::<Vec<_>>(),
        ["third", "second", "first"]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn head_moves_with_retained_history_update_metadata_without_retiring_cursors() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    for index in 0..8 {
        repository.write("tracked.txt", &format!("{index}\n"));
        repository.git(&["add", "."]);
        repository.git(&["commit", "-m", &format!("retained {index}")]);
    }
    let tip = repository.git_output(&["rev-parse", "HEAD"]);
    let ancestor = repository.git_output(&["rev-parse", "HEAD~3"]);
    repository.git(&["tag", "retained-tip", &tip]);
    repository.git(&["branch", "same-tip", &tip]);
    repository.git(&["branch", "ancestor", &ancestor]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    let limit = std::num::NonZeroUsize::new(1).unwrap();
    let initial = runtime.graph(1, limit, None).await.unwrap();
    let mut previous = runtime.status().await.unwrap();
    let cancellation = ash_async_utils::CancellationSource::new();
    for (index, expected_name, expected_id) in [
        (0, Some("same-tip"), &tip),
        (1, Some("ancestor"), &ancestor),
        (2, None, &tip),
        (3, Some("main"), &tip),
        (4, Some("main"), &ancestor),
        (5, Some("main"), &tip),
        (6, Some("main"), &ancestor),
        (7, Some("main"), &tip),
    ] {
        let cursor = runtime
            .graph(1, limit, None)
            .await
            .unwrap()
            .next_cursor
            .unwrap();
        let status = match index {
            0 => runtime.switch_branch("same-tip").await.unwrap(),
            1 => runtime.switch_branch("ancestor").await.unwrap(),
            2 => {
                runtime
                    .command_for(
                        None,
                        &ash_git::GitCommand::CheckoutDetached {
                            object_id: tip.clone(),
                        },
                        &cancellation.token(),
                    )
                    .await
                    .unwrap()
                    .0
            }
            3 => runtime.switch_branch("main").await.unwrap(),
            4 | 6 => {
                repository.git(&[
                    "reset",
                    if index == 4 { "--soft" } else { "--mixed" },
                    &ancestor,
                ]);
                runtime.status().await.unwrap()
            }
            5 | 7 => {
                repository.git(&["reset", "--hard", &tip]);
                runtime.status().await.unwrap()
            }
            _ => unreachable!(),
        };
        assert!(status.history_revision > previous.history_revision);
        match &status.head {
            ash_app_server_protocol::protocol::git::GitHeadDto::Branch {
                name, object_id, ..
            } => {
                assert_eq!(Some(name.as_str()), expected_name);
                assert_eq!(object_id, expected_id);
            }
            ash_app_server_protocol::protocol::git::GitHeadDto::Detached { object_id } => {
                assert_eq!(expected_name, None);
                assert_eq!(object_id, expected_id);
            }
            head => panic!("unexpected HEAD: {head:?}"),
        }
        let refs = runtime.history_refs_for(None).await.unwrap();
        assert_eq!(refs.graph_revision, initial.graph_revision);
        let current = refs
            .branches
            .iter()
            .filter(|branch| branch.current)
            .collect::<Vec<_>>();
        assert_eq!(current.len(), usize::from(expected_name.is_some()));
        if let Some(name) = expected_name {
            assert_eq!(current[0].name, name);
        }
        let rest = runtime
            .graph(1, std::num::NonZeroUsize::new(20).unwrap(), Some(&cursor))
            .await
            .unwrap();
        assert_eq!(rest.graph_revision, initial.graph_revision);
        assert_eq!(rest.history_revision, status.history_revision);
        assert_eq!(
            rest.commits
                .iter()
                .map(|commit| commit.subject.as_str())
                .collect::<Vec<_>>(),
            [
                "retained 6",
                "retained 5",
                "retained 4",
                "retained 3",
                "retained 2",
                "retained 1",
                "retained 0"
            ]
        );
        assert!(!rest.has_more);
        previous = status;
    }
    let cursor = runtime
        .graph(1, limit, None)
        .await
        .unwrap()
        .next_cursor
        .unwrap();
    let amended = runtime
        .commit_for(
            None,
            GitCommitRequest::new("amended tip".into()).unwrap().amend(),
        )
        .await
        .unwrap();
    let refs = runtime.history_refs_for(None).await.unwrap();
    assert!(refs.graph_revision > initial.graph_revision);
    assert!(matches!(
        runtime.graph(1, limit, Some(&cursor)).await,
        Err(super::GitRuntimeError::InvalidGraphCursor)
    ));
    repository.git(&["tag", "retained-amend", &amended.object_id]);
    let retained = runtime.history_refs_for(None).await.unwrap();
    let cursor = runtime
        .graph(1, limit, None)
        .await
        .unwrap()
        .next_cursor
        .unwrap();
    repository.git(&["reset", "--hard", &tip]);
    let reset = runtime.history_refs_for(None).await.unwrap();
    assert_eq!(reset.graph_revision, retained.graph_revision);
    assert!(runtime.graph(1, limit, Some(&cursor)).await.is_ok());
    let cursor = runtime
        .graph(1, limit, None)
        .await
        .unwrap()
        .next_cursor
        .unwrap();
    repository.git(&["tag", "-d", "retained-amend"]);
    let removed = runtime.history_refs_for(None).await.unwrap();
    assert!(removed.graph_revision > reset.graph_revision);
    assert!(matches!(
        runtime.graph(1, limit, Some(&cursor)).await,
        Err(super::GitRuntimeError::InvalidGraphCursor)
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fetch_then_pull_reuses_fetched_history_and_ref_only_fetch_preserves_cursors() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let source = TestRepository::init();
    for message in ["first", "second"] {
        source.write("tracked.txt", message);
        source.git(&["add", "."]);
        source.git(&["commit", "-m", message]);
    }
    let second = source.git_output(&["rev-parse", "HEAD"]);
    let consumer = TestRepository::init();
    consumer.git(&["remote", "add", "origin", source.root().to_str().unwrap()]);
    consumer.git(&["fetch", "origin"]);
    consumer.git(&["switch", "-C", "main", "--track", "origin/main"]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(consumer.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    let limit = std::num::NonZeroUsize::new(1).unwrap();
    let initial = runtime.graph(1, limit, None).await.unwrap();
    let cursor = initial.next_cursor.as_deref().unwrap();
    let status = runtime.status().await.unwrap();
    let cancellation = ash_async_utils::CancellationSource::new();
    let noop = runtime.fetch(&cancellation.token()).await.unwrap();
    assert_eq!(noop.history_revision, status.history_revision);
    assert!(runtime.graph(1, limit, Some(cursor)).await.is_ok());
    let cursor = runtime
        .graph(1, limit, None)
        .await
        .unwrap()
        .next_cursor
        .unwrap();
    source.write("tracked.txt", "third");
    source.git(&["add", "."]);
    source.git(&["commit", "-m", "third"]);
    let third = source.git_output(&["rev-parse", "HEAD"]);
    let fetched = runtime.fetch(&cancellation.token()).await.unwrap();
    assert!(fetched.history_revision > status.history_revision);
    assert!(
        !fetched.history_change_silent,
        "Explicit fetch is an active history update"
    );
    assert!(matches!(
        runtime.graph(1, limit, Some(&cursor)).await,
        Err(super::GitRuntimeError::InvalidGraphCursor)
    ));
    let page = runtime.graph(1, limit, None).await.unwrap();
    assert_eq!(page.commits[0].object_id, third);
    let pulled = runtime
        .pull_for(
            None,
            ash_git::GitPullMode::Configured,
            &cancellation.token(),
        )
        .await
        .unwrap();
    assert_ne!(pulled.head, fetched.head);
    let refs = runtime.history_refs_for(None).await.unwrap();
    assert_eq!(refs.graph_revision, page.graph_revision);
    let rest = runtime
        .graph(1, limit, page.next_cursor.as_deref())
        .await
        .unwrap();
    assert_eq!(rest.commits[0].object_id, second);
    assert_eq!(rest.history_revision, pulled.history_revision);
    assert!(
        refs.references
            .iter()
            .filter(|reference| reference.object_id == third)
            .any(|reference| reference.current)
    );
    // A forced remote rewind changes labels and ahead/behind, but local HEAD retains its commits.
    source.git(&["reset", "--hard", &second]);
    let cursor = runtime
        .graph(1, limit, None)
        .await
        .unwrap()
        .next_cursor
        .unwrap();
    let rewound = runtime.fetch(&cancellation.token()).await.unwrap();
    assert!(rewound.history_revision > pulled.history_revision);
    assert_eq!(
        runtime.history_refs_for(None).await.unwrap().graph_revision,
        page.graph_revision
    );
    let rest = runtime
        .graph(1, std::num::NonZeroUsize::new(10).unwrap(), Some(&cursor))
        .await
        .unwrap();
    assert_eq!(
        rest.commits
            .iter()
            .map(|commit| commit.subject.as_str())
            .collect::<Vec<_>>(),
        ["second", "first"]
    );
    assert!(
        rest.references
            .iter()
            .any(|reference| reference.name == "origin/main" && reference.object_id == second)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn discovery_watches_empty_dirs_and_preserves_existing_repository_owners() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    std::fs::remove_dir_all(repository.root().join(".git")).unwrap();
    let broker = Arc::new(UpdateBroker::default());
    let first = NotificationQueue::default();
    let second = NotificationQueue::default();
    broker.register(1, false, &first);
    broker.register(2, false, &second);
    let runtime = GitRuntime::new(
        test_host.handle(),
        inspection_authorization(repository.root()),
        broker,
    )
    .await
    .unwrap();
    assert!(runtime.repositories().repositories.is_empty());
    let watcher = runtime.start_watching(None, vec![watch_authorization(repository.root())]);
    repository.git(&["init", "-b", "main"]);
    await_repository_count(&runtime, 1);
    let owner = runtime.repository(None).await.unwrap();
    let status = owner.status().await.unwrap();
    assert!(
        first
            .drain()
            .iter()
            .any(|event| event["method"] == "git/repositoriesChanged")
    );
    assert!(
        second
            .drain()
            .iter()
            .any(|event| event["method"] == "git/repositoriesChanged")
    );
    std::fs::create_dir(repository.root().join("nested")).unwrap();
    repository.git_at("nested", &["init", "-b", "nested"]);
    await_repository_count(&runtime, 2);
    assert!(Arc::ptr_eq(
        &owner,
        &runtime.repository(None).await.unwrap()
    ));
    assert_eq!(
        owner.status().await.unwrap().stream_instance_id,
        status.stream_instance_id
    );
    assert!(matches!(
        runtime.create_branch_for(None, "denied").await,
        Err(super::GitRuntimeError::Service(
            crate::git_service::GitServiceError::Permission
        ))
    ));
    await_directory_change(|| {
        std::fs::rename(
            repository.root().join("nested"),
            repository.root().join("moved"),
        )
    });
    let deadline = Instant::now() + Duration::from_secs(10);
    while !runtime
        .repositories()
        .repositories
        .iter()
        .any(|repo| repo.path == "moved")
    {
        assert!(
            Instant::now() < deadline,
            "moved repository was not discovered"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    await_directory_change(|| std::fs::remove_dir_all(repository.root().join("moved")));
    await_repository_count(&runtime, 1);
    await_directory_change(|| std::fs::remove_dir_all(repository.root().join(".git")));
    await_repository_count(&runtime, 0);
    repository.git(&["init", "-b", "recreated"]);
    await_repository_count(&runtime, 1);
    let recreated = runtime.status().await.unwrap();
    assert_eq!(recreated.repository_id, status.repository_id);
    assert_ne!(recreated.stream_instance_id, status.stream_instance_id);
    drop(watcher);
}

fn await_repository_count(runtime: &GitRuntime, count: usize) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while runtime.repositories().repositories.len() != count {
        assert!(Instant::now() < deadline, "expected {count} repositories");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn await_directory_change(change: impl Fn() -> std::io::Result<()>) {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        match change() {
            Ok(()) => return,
            // A Git query can pin its working directory on Windows. Both access denied
            // and sharing violations must clear before the deadline.
            Err(error) if cfg!(windows) && matches!(error.raw_os_error(), Some(5 | 32)) => {
                assert!(
                    Instant::now() < deadline,
                    "Git query kept the directory busy: {error}"
                );
            }
            Err(error) => panic!("unable to change repository directory: {error}"),
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn discovery_skips_deep_worktrees_but_accepts_them_when_opened_directly() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("tracked.txt", "initial\n");
    repository.git(&["add", "tracked.txt"]);
    repository.git(&["commit", "-m", "initial"]);
    let worktree_path = ".delta/worktrees/review/ash";
    repository.git(&["worktree", "add", "-b", "review", worktree_path]);
    repository.git(&[
        "worktree",
        "add",
        "-b",
        "topic",
        "tools/worktrees/topic/ash",
    ]);

    let runtime = GitRuntime::new(
        test_host.handle(),
        inspection_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    assert_eq!(
        runtime
            .repositories()
            .repositories
            .iter()
            .map(|descriptor| descriptor.path.as_str())
            .collect::<Vec<_>>(),
        vec![""]
    );

    let worktree = GitRuntime::new(
        test_host.handle(),
        inspection_authorization(&repository.root().join(worktree_path)),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    assert_eq!(worktree.repositories().repositories.len(), 1);
    assert_eq!(
        runtime.common_dir_for(None).await.unwrap(),
        worktree.common_dir_for(None).await.unwrap()
    );
    assert!(matches!(
        worktree.status().await.unwrap().head,
        ash_app_server_protocol::protocol::git::GitHeadDto::Branch { name, .. } if name == "review"
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn enabling_worktree_discovery_wakes_idle_watchers_without_another_directory_event() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("tracked.txt", "initial\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    repository.git(&["worktree", "add", "-b", "linked", "linked"]);
    let broker = Arc::new(UpdateBroker::default());
    let queue = NotificationQueue::default();
    broker.register(1, false, &queue);
    let runtime = GitRuntime::new(
        test_host.handle(),
        inspection_authorization(repository.root()),
        broker,
    )
    .await
    .unwrap();
    assert_eq!(runtime.repositories().repositories.len(), 1);
    let watcher = runtime.start_watching(None, vec![watch_authorization(repository.root())]);
    let detected = runtime
        .discover_for(
            1,
            Some(vec![super::GitDiscoveryOptions {
                detect_worktrees: true,
                ..Default::default()
            }]),
        )
        .await
        .unwrap();
    let linked = detected
        .repositories
        .iter()
        .find(|repository| repository.path == "linked")
        .unwrap();
    let owner = runtime.repository(Some(&linked.id)).await.unwrap();
    // Starting the newly admitted watcher publishes its first authoritative state.
    // No directory creation or metadata change occurs after updating the policy.
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        if queue.drain().iter().any(|event| {
            event["method"] == "git/statusChanged"
                && event["params"]["status"]["repositoryId"] == linked.id
        }) {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "Newly discovered worktree was never watched"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    repository.write("linked/tracked.txt", "changed\n");
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let changed = owner
            .state
            .lock()
            .unwrap()
            .status
            .as_ref()
            .is_some_and(|status| {
                status
                    .changes
                    .iter()
                    .any(|change| change.path == "tracked.txt")
            });
        if changed {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "Worktree file edit did not reach its owner"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    drop(watcher);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn runtime_discovers_nested_repositories_and_routes_operations_by_repository_id() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write(".gitignore", "nested/\n");
    repository.write("root.txt", "root before\n");
    repository.git(&["add", ".gitignore", "root.txt"]);
    repository.git(&["commit", "-m", "root initial"]);

    std::fs::create_dir_all(repository.root().join("nested")).unwrap();
    repository.git_at("nested", &["init", "--initial-branch=main"]);
    repository.git_at("nested", &["config", "user.name", "Ash Test"]);
    repository.git_at("nested", &["config", "user.email", "ash@example.invalid"]);
    repository.write("nested/nested.txt", "nested before\n");
    repository.git_at("nested", &["add", "nested.txt"]);
    repository.git_at("nested", &["commit", "-m", "nested initial"]);

    repository.write("root.txt", "root after\n");
    repository.write("nested/nested.txt", "nested after\n");
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    let descriptors = runtime.repositories().repositories;

    assert_eq!(
        descriptors
            .iter()
            .map(|descriptor| descriptor.path.as_str())
            .collect::<Vec<_>>(),
        vec!["", "nested"]
    );
    let root_id = descriptors
        .iter()
        .find(|descriptor| descriptor.path.is_empty())
        .unwrap()
        .id
        .clone();
    let nested_id = descriptors
        .iter()
        .find(|descriptor| descriptor.path == "nested")
        .unwrap()
        .id
        .clone();

    assert_eq!(
        runtime.common_dir_for(None).await.unwrap(),
        runtime.common_dir_for(Some(&root_id)).await.unwrap()
    );
    assert_ne!(
        runtime.common_dir_for(Some(&root_id)).await.unwrap(),
        runtime.common_dir_for(Some(&nested_id)).await.unwrap()
    );

    let root_status = runtime.status_for(Some(&root_id)).await.unwrap();
    let nested_status = runtime.status_for(Some(&nested_id)).await.unwrap();
    assert_eq!(root_status.repository_id, root_id);
    assert_eq!(nested_status.repository_id, nested_id);
    assert_eq!(root_status.changes.len(), 1);
    assert_eq!(root_status.changes[0].path, "root.txt");
    assert_eq!(nested_status.changes.len(), 1);
    assert_eq!(nested_status.changes[0].path, "nested.txt");

    let staged = runtime
        .stage_for(Some(&nested_id), vec![PathBuf::from("nested.txt")])
        .await
        .unwrap();
    assert_eq!(staged.repository_id, nested_id);
    assert_ne!(
        staged.changes[0].index_status,
        staged.changes[0].worktree_status
    );
    assert!(matches!(
        runtime.status_for(Some("repo_missing")).await,
        Err(super::GitRuntimeError::RepositoryNotFound)
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn worktrees_share_the_repository_admission_identity() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("tracked.txt", "initial\n");
    repository.git(&["add", "tracked.txt"]);
    repository.git(&["commit", "-m", "initial"]);
    let worktree = tempfile::tempdir().unwrap();
    repository.git(&[
        "worktree",
        "add",
        "--detach",
        worktree.path().to_str().unwrap(),
    ]);
    let main = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    let linked = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(worktree.path()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    assert_eq!(
        main.common_dir_for(None).await.unwrap(),
        linked.common_dir_for(None).await.unwrap()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn runtime_projects_text_diffs_and_switches_only_existing_local_branches() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("tracked.txt", "before\n");
    repository.git(&["add", "tracked.txt"]);
    repository.git(&["commit", "-m", "initial"]);
    repository.git(&["branch", "topic"]);
    repository.git(&[
        "remote",
        "add",
        "origin",
        "https://github.com/example/ash.git",
    ]);
    let head = repository.git_output(&["rev-parse", "HEAD"]);
    repository.git(&["update-ref", "refs/remotes/origin/main", &head]);
    repository.write("tracked.txt", "after\n");
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();

    let projection = runtime.text_diff().await.unwrap();

    assert_eq!(projection.status.changes.len(), 1);
    assert_eq!(projection.diffs.len(), 1);
    assert_eq!(projection.diffs[0].path, "tracked.txt");
    assert_eq!(projection.diffs[0].original, "before\n");
    assert_eq!(projection.diffs[0].modified, "after\n");
    assert_eq!(projection.statistics.files, 1);
    let summary = runtime.text_diff_summary_for(None).await.unwrap();
    assert!(summary.diffs.is_empty());
    assert_eq!(summary.statistics, projection.statistics);
    assert_eq!(summary.status.changes, projection.status.changes);

    let history = runtime.recent_commits().await.unwrap();
    assert_eq!(history.len(), 1);
    assert_eq!(history[0].subject, "initial");
    assert_eq!(history[0].object_id.len(), 40);
    assert!(history[0].parent_object_ids.is_empty());
    let branches = runtime.local_branches().await.unwrap();
    assert!(
        branches
            .iter()
            .any(|branch| branch.name == "main" && branch.current)
    );
    assert!(
        branches
            .iter()
            .any(|branch| branch.name == "topic" && !branch.current)
    );
    let graph = runtime
        .graph(1, std::num::NonZeroUsize::new(50).unwrap(), None)
        .await
        .unwrap();
    assert!(graph.references.iter().any(|reference| {
        reference.name == "origin/main"
            && reference.kind
                == ash_app_server_protocol::protocol::git::GitReferenceKindDto::RemoteBranch
    }));
    assert_eq!(graph.remotes[0].name, "origin");
    assert_eq!(
        graph.remotes[0]
            .identity
            .as_ref()
            .expect("remote identity")
            .provider,
        ash_app_server_protocol::protocol::git::GitRemoteProviderDto::Github
    );

    let switched = runtime.switch_branch("topic").await.unwrap();
    assert!(matches!(
        switched.head,
        ash_app_server_protocol::protocol::git::GitHeadDto::Branch { ref name, .. }
            if name == "topic"
    ));
    assert!(runtime.switch_branch("missing").await.is_err());
}

struct TestRepository {
    root: PathBuf,
}

impl TestRepository {
    fn init() -> Self {
        let root = std::env::temp_dir().join(format!(
            "ash-app-server-git-runtime-{}-{}",
            std::process::id(),
            unique_sequence()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let repository = Self { root };
        repository.git(&["init", "--initial-branch=main"]);
        // Checkout bytes must not inherit the developer's line-ending preference.
        repository.git(&["config", "core.autocrlf", "false"]);
        repository.git(&["config", "user.name", "Ash Test"]);
        repository.git(&["config", "user.email", "ash@example.invalid"]);
        repository
    }

    fn root(&self) -> &Path {
        &self.root
    }

    fn write(&self, relative: &str, contents: &str) {
        let path = self.root.join(relative);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        std::fs::write(path, contents).unwrap();
    }

    fn git(&self, arguments: &[&str]) {
        self.git_output(arguments);
    }

    fn git_at(&self, relative: &str, arguments: &[&str]) {
        let output = Command::new("git")
            .args(arguments)
            .current_dir(self.root.join(relative))
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_TERMINAL_PROMPT", "0")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git -C {} {} failed: {}",
            relative,
            arguments.join(" "),
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn git_output(&self, arguments: &[&str]) -> String {
        let output = Command::new("git")
            .args(arguments)
            .current_dir(&self.root)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_TERMINAL_PROMPT", "0")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {} failed: {}",
            arguments.join(" "),
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    }
}

impl Drop for TestRepository {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn unique_sequence() -> u64 {
    use std::sync::atomic::AtomicU64;
    use std::sync::atomic::Ordering;
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

fn mutation_authorization(root: &Path) -> Authorization {
    Grant::for_environment(
        Dir::open_local(root).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([Permission::MutateRepository]),
    )
    .authorize(Permission::MutateRepository)
    .unwrap()
}

fn inspection_authorization(root: &Path) -> Authorization {
    Grant::for_environment(
        Dir::open_local(root).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([Permission::InspectRepository]),
    )
    .authorize(Permission::InspectRepository)
    .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stopping_watchers_cancels_an_active_automatic_fetch_before_joining_refresh() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use std::io::Read;
    use std::net::TcpListener;
    let repository = TestRepository::init();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("git://{}/repo.git", listener.local_addr().unwrap());
    repository.git(&["remote", "add", "origin", &url]);
    listener.set_nonblocking(true).unwrap();
    let config_path = repository.root().join("autofetch.sqlite3");
    std::fs::write(
        config_path.with_extension("toml"),
        "schemaVersion = 5\n[git]\nautofetch = 'off'\nautofetchPeriod = 60\n",
    )
    .unwrap();
    let config = Arc::new(ConfigStore::open(&config_path).unwrap());
    let broker = Arc::new(UpdateBroker::default());
    let notifications = NotificationQueue::default();
    broker.register(1, false, &notifications);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        broker,
    )
    .await
    .unwrap();
    runtime.status().await.unwrap();
    notifications.drain();
    repository.write("watcher-ready.txt", "ready\n");
    let watcher = runtime.start_watching(
        Some(config.clone()),
        vec![watch_authorization(repository.root())],
    );
    // Observe subscription readiness before starting the blocked fetch. The stop deadline
    // below still includes every owned worker and remains three seconds.
    let ready_deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if notifications
            .drain()
            .iter()
            .any(|event| event["method"] == "git/statusChanged")
        {
            break;
        }
        assert!(
            Instant::now() < ready_deadline,
            "Git watcher did not finish initialization"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    // Time the listening phase after setup; profile migration and repository discovery are
    // unrelated to the cancellation deadline asserted below.
    let accepting = std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            match listener.accept() {
                Ok((stream, _)) => return stream,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    assert!(Instant::now() < deadline, "automatic fetch did not connect");
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(error) => panic!("listener failed: {error}"),
            }
        }
    });
    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("start-blocked-fetch").unwrap(),
            expected_revision: config.read_snapshot().unwrap().revision,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                worktrees: None,
                execution: Patch::Missing,
                context: Patch::Missing,
                time_context: Patch::Missing,
                features: Patch::Missing,
                model: Patch::Missing,
                model_reasoning_effort: Patch::Missing,
                approval_review_model: Patch::Missing,
                thread_title_model: Patch::Missing,
                thread_recap_model: Patch::Missing,
                thread_recap_enabled: Patch::Missing,
                code_review_model: Patch::Missing,
                commit_message_model: Patch::Missing,
                commit_message_enabled: Patch::Missing,
                commit_message_instructions: Patch::Missing,
                advisor: Patch::Missing,
                tool_mode: Patch::Missing,
                grep_backend: Patch::Missing,
                trace: Patch::Missing,
                gui: Patch::Missing,
                tui: Patch::Missing,
                git: Patch::Value(GitConfig {
                    autofetch: GitAutoFetchMode::All,
                    autofetch_period: 60,
                    rebase_when_sync: false,
                }),
            }),
        })
        .unwrap();
    let mut remote = accepting.join().unwrap();
    remote.set_nonblocking(false).unwrap();
    remote
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    let mut bytes = [0; 256];
    assert!(remote.read(&mut bytes).unwrap() > 0);
    // Force a refresh request that competes with the active network operation's lock.
    repository.write("during-fetch.txt", "refresh\n");
    let (done, completed) = std::sync::mpsc::channel();
    let closing = std::thread::spawn(move || {
        drop(watcher);
        done.send(()).unwrap();
    });
    let stopped = completed.recv_timeout(Duration::from_secs(3));
    if stopped.is_err() {
        // Release this fixture's blocked peer before reporting failure, so its owned workers
        // cannot leak into the next test. The original three-second stop assertion stays intact.
        let _ = remote.shutdown(std::net::Shutdown::Both);
    }
    closing.join().unwrap();
    stopped.unwrap();
    // Killing the Git process can close its TCP connection with FIN or RST; both prove that
    // cancellation released the active fetch. A timeout or additional data still fails.
    match remote.read(&mut bytes) {
        Ok(0) => {}
        Err(error)
            if matches!(
                error.kind(),
                std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::ConnectionAborted
            ) => {}
        result => panic!("automatic fetch connection stayed open after cancellation: {result:?}"),
    }
    assert!(runtime.status().await.is_ok());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn partially_failed_fetch_invalidates_the_graph_after_a_remote_ref_was_updated() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use ash_async_utils::CancellationSource;
    let repository = TestRepository::init();
    for value in ["initial", "updated"] {
        repository.write("tracked.txt", value);
        repository.git(&["add", "tracked.txt"]);
        repository.git(&["commit", "-m", value]);
    }
    let remote = TestRepository::init();
    remote.write("remote.txt", "remote commit\n");
    remote.git(&["add", "remote.txt"]);
    remote.git(&["commit", "-m", "remote commit"]);
    repository.git(&["remote", "add", "first", remote.root().to_str().unwrap()]);
    let missing = repository.root().join("missing-remote");
    repository.git(&["remote", "add", "second", missing.to_str().unwrap()]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    runtime.status().await.unwrap();
    let page = runtime
        .graph(1, std::num::NonZeroUsize::new(1).unwrap(), None)
        .await
        .unwrap();
    let cursor = page.next_cursor.unwrap();
    let cancellation = CancellationSource::new();
    assert!(runtime.fetch(&cancellation.token()).await.is_err());
    assert_eq!(
        repository.git_output(&["rev-parse", "refs/remotes/first/main"]),
        remote.git_output(&["rev-parse", "HEAD"])
    );
    assert!(matches!(
        runtime
            .graph(1, std::num::NonZeroUsize::new(1).unwrap(), Some(&cursor))
            .await,
        Err(super::GitRuntimeError::InvalidGraphCursor)
    ));
    assert!(
        runtime
            .graph(1, std::num::NonZeroUsize::new(10).unwrap(), None)
            .await
            .is_ok()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn repository_intents_publish_conflicts_and_refs_to_every_connection_and_reject_read_only() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use ash_async_utils::CancellationSource;
    use ash_git::GitCommand;
    use ash_git::GitCommandOutcome;
    let repository = TestRepository::init();
    repository.write("file.txt", "base\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "Base"]);
    repository.git(&["switch", "-c", "topic"]);
    repository.write("file.txt", "topic\n");
    repository.git(&["commit", "-am", "Topic"]);
    repository.git(&["switch", "main"]);
    repository.write("file.txt", "main\n");
    repository.git(&["commit", "-am", "Main"]);
    let broker = Arc::new(UpdateBroker::default());
    let first = NotificationQueue::default();
    let second = NotificationQueue::default();
    broker.register(1, false, &first);
    broker.register(2, false, &second);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        broker,
    )
    .await
    .unwrap();
    runtime.status().await.unwrap();
    first.drain();
    second.drain();
    let token = CancellationSource::new();
    let (status, outcome) = runtime
        .command_for(
            None,
            &GitCommand::Merge {
                reference: "topic".into(),
            },
            &token.token(),
        )
        .await
        .unwrap();
    assert_eq!(outcome, GitCommandOutcome::Conflicted);
    let integration = status.integration.as_ref().unwrap();
    assert_eq!(
        integration.operation,
        super::integration_dto(ash_git::GitIntegration::Merge)
    );
    assert!(status.changes.iter().any(|change| change.conflicted));
    assert_eq!(first.drain(), second.drain());
    runtime
        .command_for(
            None,
            &GitCommand::Abort {
                operation: ash_git::GitIntegration::Merge,
                expected_version: Some(integration.version.clone()),
            },
            &token.token(),
        )
        .await
        .unwrap();
    first.drain();
    second.drain();
    let before = runtime.status().await.unwrap();
    let (after, _) = runtime
        .command_for(
            None,
            &GitCommand::CreateTag {
                name: "review".into(),
                reference: "HEAD".into(),
            },
            &token.token(),
        )
        .await
        .unwrap();
    assert_eq!(after.revision, before.revision + 1);
    let updates = first.drain();
    assert_eq!(updates, second.drain());
    assert_eq!(updates.len(), 1);
    assert_eq!(runtime.catalog_for(None).await.unwrap().tags[0].0, "review");
    let read_only = GitRuntime::new(
        test_host.handle(),
        inspection_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    assert!(read_only.catalog_for(None).await.is_ok());
    assert!(matches!(
        read_only
            .command_for(
                None,
                &GitCommand::DeleteTag {
                    name: "review".into()
                },
                &token.token()
            )
            .await,
        Err(super::GitRuntimeError::Service(
            crate::git_service::GitServiceError::Permission
        ))
    ));
    assert_eq!(repository.git_output(&["tag", "--list"]), "review");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn external_rebase_restores_its_conflict_progress_and_rejects_a_stale_step() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use ash_app_server_protocol::protocol::git::GitIntegrationDto;
    use ash_async_utils::CancellationSource;
    use ash_git::GitCommand;
    use ash_git::GitCommandOutcome;
    use ash_git::GitIntegration;

    let repository = TestRepository::init();
    for path in ["one.txt", "two.txt"] {
        repository.write(path, "base\n");
    }
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "Base"]);
    repository.git(&["switch", "-c", "topic"]);
    for path in ["one.txt", "two.txt"] {
        repository.write(path, "topic\n");
    }
    repository.git(&["commit", "-am", "Topic"]);
    repository.git(&["switch", "main"]);
    for path in ["one.txt", "two.txt"] {
        repository.write(path, "main\n");
    }
    repository.git(&["commit", "-am", "Main"]);
    repository.git(&["switch", "topic"]);

    let start_rebase = || {
        let output = std::process::Command::new("git")
            .current_dir(repository.root())
            .args(["rebase", "main"])
            .output()
            .unwrap();
        assert!(!output.status.success());
    };
    start_rebase();
    let reopen = async || {
        GitRuntime::new(
            test_host.handle(),
            mutation_authorization(repository.root()),
            Arc::new(UpdateBroker::default()),
        )
        .await
        .unwrap()
    };
    let initial = reopen().await.status().await.unwrap();
    let conflict_count = |status: &ash_app_server_protocol::protocol::git::GitStatusResult| {
        status
            .changes
            .iter()
            .filter(|change| change.conflicted)
            .count()
    };
    assert_eq!(conflict_count(&initial), 2);
    let stale_version = initial.integration.unwrap().version;
    repository.git(&["rebase", "--abort"]);
    start_rebase();

    let runtime = reopen().await;
    let token = CancellationSource::new();
    assert!(
        runtime
            .command_for(
                None,
                &GitCommand::Abort {
                    operation: GitIntegration::Rebase,
                    expected_version: Some(stale_version),
                },
                &token.token(),
            )
            .await
            .is_err()
    );
    let initial = runtime.status().await.unwrap();
    let integration = initial.integration.unwrap();
    assert_eq!(integration.operation, GitIntegrationDto::Rebase);

    repository.write("one.txt", "resolved one\n");
    repository.git(&["add", "one.txt"]);
    let runtime = reopen().await;
    let partial = runtime.status().await.unwrap();
    assert_eq!(conflict_count(&partial), 1);
    assert_eq!(partial.integration.as_ref(), Some(&integration));
    repository.write("two.txt", "resolved two\n");
    repository.git(&["add", "two.txt"]);
    assert_eq!(conflict_count(&runtime.status().await.unwrap()), 0);
    let (finished, outcome) = runtime
        .command_for(
            None,
            &GitCommand::Continue {
                operation: GitIntegration::Rebase,
                expected_version: Some(integration.version),
            },
            &token.token(),
        )
        .await
        .unwrap();
    assert_eq!(outcome, GitCommandOutcome::Completed);
    assert!(finished.integration.is_none());
    assert!(finished.changes.is_empty());
    assert_eq!(
        repository.git_output(&["branch", "--show-current"]),
        "topic"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn watched_preview_reuses_status_and_reconciles_external_changes() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use super::super::git_previews::GitPreviews;
    use super::super::git_previews::PreviewRead;
    let repository = TestRepository::init();
    repository.write("note.txt", "base\n");
    repository.write("clean.txt", "base\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "Base"]);
    repository.write("note.txt", "edit\n");
    let grant = Grant::for_environment(
        Dir::open_local(repository.root()).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([Permission::InspectRepository, Permission::WatchFiles]),
    );
    let inspect = grant.authorize(Permission::InspectRepository).unwrap();
    let watch = grant.authorize(Permission::WatchFiles).unwrap();
    let pool = GitPreviews::default();
    let service = super::GitService::new(
        test_host.handle(),
        inspect.clone(),
        inspect.dir().canonical_path().to_owned(),
    )
    .unwrap();
    let cancellation = ash_async_utils::CancellationSource::new();
    let read = async |observe: bool| {
        PreviewRead::load(
            Some(pool.scope(observe.then(|| watch.clone()), None, None)),
            &service,
            &inspect,
            super::COMPARISON_BYTES,
            &cancellation.token(),
        )
        .await
        .unwrap()
    };
    // A newly initialized checkout can still report .git directory metadata
    // changes during the first scan. Check every result, including conservative
    // rescans, and require an actual cache hit once those events settle.
    let verify = async |expected: &[u8], cold: bool| {
        for attempt in 0..5 {
            let current = read(true).await;
            let hit = current.files.is_some();
            if cold && attempt == 0 {
                assert!(!hit);
            }
            let files = match current.files {
                Some(files) => files,
                None => service
                    .preview_files(
                        &current.preview.as_ref().unwrap().store,
                        &current.repository,
                        &current.snapshot,
                        super::COMPARISON_BYTES,
                        &cancellation.token(),
                    )
                    .await
                    .unwrap(),
            };
            assert_eq!(files[Path::new("note.txt")].modified().unwrap(), expected);
            if hit {
                return;
            }
        }
        panic!("a quiescent checkout never reused its status");
    };
    verify(b"edit\n", true).await;
    repository.write("note.txt", "next\n");
    verify(b"next\n", false).await;
    repository.write("note.txt", "base\n");
    assert!(read(true).await.snapshot.is_clean());
    repository.write("note.txt", "edit\n");
    assert_eq!(read(true).await.snapshot.changes().len(), 1);
    repository.git(&["add", "note.txt"]);
    let staged = read(true).await;
    assert!(staged.files.is_none());
    assert_eq!(
        staged.snapshot.changes()[0].index_status(),
        ash_git::GitChangeStatus::Modified
    );
    repository.write("clean.txt", "also changed\n");
    let until = Instant::now() + std::time::Duration::from_secs(5);
    while read(true).await.snapshot.changes().len() != 2 {
        assert!(Instant::now() < until);
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    assert!(read(false).await.files.is_none());
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "Update"]);
    assert!(read(true).await.snapshot.is_clean());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn native_previews_reference_only_the_acknowledged_original_for_this_request() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use super::super::git_previews::GitPreviews;
    use ash_app_server_protocol::protocol::git::GitCommitFileContentDto;
    use ash_app_server_protocol::protocol::git::GitComparisonTargetDto;
    use ash_app_server_protocol::protocol::git::GitSessionComparisonDto;
    use ash_app_server_protocol::protocol::git::GitSessionComparisonResult;
    use ash_app_server_protocol::protocol::git::GitWorktreeChangesQuery;
    use ash_app_server_protocol::protocol::git::GitWorktreeChangesResult;
    let repository = TestRepository::init();
    repository.write("note.txt", "first\nbase\nlast\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "Base"]);
    repository.write("note.txt", "first\nedit\nlast\n");
    let grant = inspection_authorization(repository.root());
    let cancellation = ash_async_utils::CancellationSource::new();
    let token = cancellation.token();
    let pool = GitPreviews::default();
    let read = async |known: &[String]| {
        let GitWorktreeChangesResult::Diff { mut files } = super::worktree_changes(
            test_host.handle(),
            &grant,
            GitWorktreeChangesQuery::Diff,
            Some(pool.scope(None, None, Some(known))),
            &token,
            None,
        )
        .await
        .unwrap() else {
            panic!("expected diff")
        };
        assert_eq!(files.len(), 1);
        files.remove(0)
    };
    let first = read(&[]).await;
    let id = first.baseline_id.clone().unwrap();
    assert_eq!(id.len(), 64);
    assert!(
        matches!(&first.original, Some(GitCommitFileContentDto::Text { text }) if text.contains("base"))
    );
    assert_eq!(read(&["0".repeat(64)]).await, first);
    assert_eq!(read(&vec![id.clone(); 33]).await, first);
    let known = [id];
    repository.write("note.txt", "first\nnext\nlast\n");
    let second = read(&known).await;
    assert_eq!(second.original, None);
    assert!(
        matches!(&second.modified, GitComparisonTargetDto::Delta { line_edits, .. }
        if line_edits[0].replacement.as_deref() == Some("next"))
    );
    let repository_id = super::repository_descriptor(None, &grant, grant.dir().canonical_path())
        .unwrap()
        .id;
    let GitSessionComparisonResult::Changes { files } = super::session_comparison(
        test_host.handle(),
        &grant,
        &repository_id,
        GitSessionComparisonDto::Uncommitted,
        Some(pool.scope(None, None, Some(&known))),
        &token,
    )
    .await
    .unwrap() else {
        panic!("expected session diff")
    };
    assert_eq!(files, [second]);
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "Update base"]);
    repository.write("note.txt", "first\nmore\nlast\n");
    let revised = read(&known).await;
    assert_ne!(revised.baseline_id, first.baseline_id);
    assert!(
        matches!(revised.original, Some(GitCommitFileContentDto::Text { text }) if text.contains("next"))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_comparison_reports_the_remote_default_without_switching_branches() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use ash_app_server_protocol::protocol::git::GitSessionComparisonDto;
    use ash_app_server_protocol::protocol::git::GitSessionComparisonResult;

    let repository = TestRepository::init();
    repository.write("note.txt", "content");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "Base"]);
    repository.git(&["remote", "add", "origin", "."]);
    repository.git(&["update-ref", "refs/remotes/origin/stable", "HEAD"]);
    repository.git(&["remote", "set-head", "origin", "stable"]);
    let head = repository.git_output(&["symbolic-ref", "HEAD"]);
    let authorization = inspection_authorization(repository.root());
    let cancellation = ash_async_utils::CancellationSource::new();
    let repository_id =
        super::repository_descriptor(None, &authorization, authorization.dir().canonical_path())
            .unwrap()
            .id;
    let GitSessionComparisonResult::Branches {
        references,
        default_ref,
    } = super::session_comparison(
        test_host.handle(),
        &authorization,
        &repository_id,
        GitSessionComparisonDto::Branches,
        None,
        &cancellation.token(),
    )
    .await
    .unwrap()
    else {
        panic!("expected comparison branches")
    };
    assert_eq!(default_ref.as_deref(), Some("origin/stable"));
    assert!(references.iter().any(|entry| entry.name == "origin/stable"));
    assert_eq!(repository.git_output(&["symbolic-ref", "HEAD"]), head);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn branch_comparison_tracks_the_fork_point_and_final_worktree() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use ash_app_server_protocol::protocol::git::GitSessionComparisonDto;
    use ash_app_server_protocol::protocol::git::GitSessionComparisonResult;

    let repository = TestRepository::init();
    repository.write("shared", "base");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "Base"]);
    repository.git(&["branch", "feature-review"]);
    repository.git(&["checkout", "-b", "base-review"]);
    repository.write("upstream", "only upstream");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "Upstream"]);
    repository.git(&["checkout", "feature-review"]);
    repository.write("feature", "committed");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "Feature"]);
    repository.write("staged", "staged");
    repository.git(&["add", "staged"]);
    repository.write("shared", "unstaged");
    repository.write("new", "untracked");
    let grant = inspection_authorization(repository.root());
    let cancellation = ash_async_utils::CancellationSource::new();
    let id = super::repository_descriptor(None, &grant, grant.dir().canonical_path())
        .unwrap()
        .id;
    let compare = async || {
        let GitSessionComparisonResult::Changes { files } = super::session_comparison(
            test_host.handle(),
            &grant,
            &id,
            GitSessionComparisonDto::Branch {
                base_ref: "refs/heads/base-review".into(),
            },
            None,
            &cancellation.token(),
        )
        .await
        .unwrap() else {
            panic!("expected branch changes")
        };
        let mut paths: Vec<_> = files.into_iter().map(|file| file.path).collect();
        paths.sort();
        paths
    };
    assert_eq!(compare().await, ["feature", "new", "shared", "staged"]);
    repository.git(&["branch", "-f", "base-review", "HEAD"]);
    assert_eq!(compare().await, ["new", "shared", "staged"]);
    assert_eq!(
        repository.git_output(&["diff", "--cached", "--name-only"]),
        "staged"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn native_comparison_uses_the_merge_base_and_final_worktree() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use ash_app_server_protocol::protocol::git::GitCommitFileContentDto;
    use ash_app_server_protocol::protocol::git::GitComparisonTargetDto;
    use ash_app_server_protocol::protocol::git::GitSessionComparisonDto;
    use ash_app_server_protocol::protocol::git::GitSessionComparisonResult;
    use ash_app_server_protocol::protocol::git::GitWorktreeChangesQuery;
    use ash_app_server_protocol::protocol::git::GitWorktreeChangesResult;

    let repository = TestRepository::init();
    repository.write("note.txt", "first\nbase\nlast\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "Base"]);
    repository.git(&["branch", "base-review"]);
    repository.write("note.txt", "first\nstaged\nlast\n");
    repository.git(&["add", "."]);
    repository.write("note.txt", "first\nworktree\nlast\n");
    let authorization = inspection_authorization(repository.root());
    let cancellation = ash_async_utils::CancellationSource::new();
    let token = cancellation.token();
    let repository_id =
        super::repository_descriptor(None, &authorization, authorization.dir().canonical_path())
            .unwrap()
            .id;
    let assert_delta =
        |file: &ash_app_server_protocol::protocol::git::GitSessionComparisonFileDto,
         expected: &str| {
            assert!(
                matches!(&file.original, Some(GitCommitFileContentDto::Text { text }) if text.replace("\r\n", "\n") == "first\nbase\nlast\n")
            );
            let GitComparisonTargetDto::Delta {
                line_edits,
                trim_compatible,
                ..
            } = &file.modified
            else {
                panic!("expected delta")
            };
            assert!(*trim_compatible);
            assert_eq!(line_edits.len(), 1);
            assert_eq!((line_edits[0].start, line_edits[0].end), (1, 2));
            assert_eq!(line_edits[0].replacement.as_deref(), Some(expected));
        };
    let GitWorktreeChangesResult::Diff { files } = super::worktree_changes(
        test_host.handle(),
        &authorization,
        GitWorktreeChangesQuery::Diff,
        Some(super::super::git_previews::GitPreviews::default().scope(None, None, None)),
        &token,
        None,
    )
    .await
    .unwrap() else {
        panic!("expected files")
    };
    assert_delta(&files[0], "worktree");
    repository.git(&["commit", "-m", "Staged"]);
    let GitSessionComparisonResult::Changes { files } = super::session_comparison(
        test_host.handle(),
        &authorization,
        &repository_id,
        GitSessionComparisonDto::Branch {
            base_ref: "refs/heads/base-review".into(),
        },
        Some(super::super::git_previews::GitPreviews::default().scope(None, None, None)),
        &token,
    )
    .await
    .unwrap() else {
        panic!("expected branch snapshot")
    };
    assert_delta(&files[0], "worktree");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn repository_comparisons_preserve_files_when_preview_limits_are_exceeded() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use ash_app_server_protocol::protocol::git::GitCommitFileContentDto;
    use ash_app_server_protocol::protocol::git::GitComparisonOmissionDto;
    use ash_app_server_protocol::protocol::git::GitComparisonTargetDto;
    use ash_app_server_protocol::protocol::git::GitSessionComparisonDto;
    use ash_app_server_protocol::protocol::git::GitSessionComparisonFileDto;
    use ash_app_server_protocol::protocol::git::GitSessionComparisonResult;
    use ash_app_server_protocol::protocol::git::GitWorktreeChangesQuery;
    use ash_app_server_protocol::protocol::git::GitWorktreeChangesResult;

    const MIB: usize = 1024 * 1024;
    let repository = TestRepository::init();
    let sizes = [
        ("a-large.txt", 2 * MIB + 1),
        ("b-exact.txt", 2 * MIB),
        ("c-medium.txt", MIB + MIB / 2),
        ("d-over-budget.txt", MIB),
        ("e-small.txt", 5),
    ];
    for (path, size) in sizes {
        let original_size = if path == "a-large.txt" { 1 } else { size };
        repository.write(path, &"a".repeat(original_size));
    }
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "Base"]);
    repository.git(&["branch", "base-review"]);
    for (path, size) in sizes {
        repository.write(path, &"b".repeat(size));
    }

    let authorization = inspection_authorization(repository.root());
    let cancellation = ash_async_utils::CancellationSource::new();
    let token = cancellation.token();
    let root = authorization.dir().canonical_path();
    let repository_id = super::repository_descriptor(None, &authorization, root)
        .unwrap()
        .id;
    let assert_previews = |files: Vec<GitSessionComparisonFileDto>| {
        assert_eq!(files.len(), sizes.len());
        let find = |path| files.iter().find(|file| file.path == path).unwrap();
        assert_eq!(
            find("a-large.txt").omission,
            Some(GitComparisonOmissionDto::FileSizeLimit),
        );
        assert!(matches!(
            &find("b-exact.txt").modified,
            GitComparisonTargetDto::Full(GitCommitFileContentDto::Text { text }) if text.len() == 2 * MIB
        ));
        assert_eq!(find("c-medium.txt").omission, None);
        let skipped = find("d-over-budget.txt");
        assert_eq!(
            skipped.omission,
            Some(GitComparisonOmissionDto::ComparisonSizeLimit)
        );
        assert_eq!(skipped.original, Some(GitCommitFileContentDto::Missing));
        assert_eq!(
            skipped.modified,
            GitComparisonTargetDto::Full(GitCommitFileContentDto::Missing)
        );
        let small = find("e-small.txt");
        assert_eq!(small.omission, None);
        assert_eq!(
            small.original,
            Some(GitCommitFileContentDto::Text {
                text: "aaaaa".into()
            })
        );
        assert_eq!(
            small.modified,
            GitComparisonTargetDto::Full(GitCommitFileContentDto::Text {
                text: "bbbbb".into()
            })
        );
    };

    let GitWorktreeChangesResult::Diff { files } = super::worktree_changes(
        test_host.handle(),
        &authorization,
        GitWorktreeChangesQuery::Diff,
        None,
        &token,
        None,
    )
    .await
    .unwrap() else {
        panic!("expected a worktree diff");
    };
    assert_previews(files);

    repository.git(&["add", "."]);
    let GitSessionComparisonResult::Changes { files } = super::session_comparison(
        test_host.handle(),
        &authorization,
        &repository_id,
        GitSessionComparisonDto::Uncommitted,
        None,
        &token,
    )
    .await
    .unwrap() else {
        panic!("expected staged changes");
    };
    assert_previews(files);

    repository.git(&["commit", "-m", "Modified files"]);
    let GitSessionComparisonResult::Changes { files } = super::session_comparison(
        test_host.handle(),
        &authorization,
        &repository_id,
        GitSessionComparisonDto::Branch {
            base_ref: "refs/heads/base-review".into(),
        },
        None,
        &token,
    )
    .await
    .unwrap() else {
        panic!("expected branch changes");
    };
    assert_previews(files);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn graph_comparisons_preserve_pagination_and_directory_read_authorization() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use ash_app_server_protocol::protocol::git::GitCommitFileContentDto;
    let repository = TestRepository::init();
    repository.write("scope/old.txt", "inside unchanged content\n");
    repository.write("outside.txt", "outside before\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "Base"]);
    let base = repository.git_output(&["rev-parse", "HEAD"]);
    repository.git(&["mv", "scope/old.txt", "scope/new.txt"]);
    repository.write("outside.txt", "outside after\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "Rename", "-m", "Complete body."]);
    let selected = repository.git_output(&["rev-parse", "HEAD"]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        inspection_authorization(&repository.root().join("scope")),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    let page = runtime
        .graph(1, std::num::NonZeroUsize::new(1).unwrap(), None)
        .await
        .unwrap();
    let comparison = runtime
        .compare_changes_for(None, &selected, &base, ash_git::GitComparisonMode::Direct)
        .await
        .unwrap();
    assert_eq!(comparison.base_object_id, base);
    assert_eq!(comparison.changes.len(), 1);
    assert_eq!(comparison.changes[0].path, "new.txt");
    assert_eq!(
        comparison.changes[0].original_path.as_deref(),
        Some("old.txt")
    );
    let file = runtime
        .commit_file_for(None, &selected, Path::new("new.txt"), Some(&base))
        .await
        .unwrap();
    assert_eq!(
        file.original,
        GitCommitFileContentDto::Text {
            text: "inside unchanged content\n".into()
        }
    );
    assert_eq!(file.modified, file.original);
    assert!(
        runtime
            .commit_file_for(None, &selected, Path::new("../outside.txt"), Some(&base))
            .await
            .is_err()
    );
    assert_eq!(
        runtime.commit_message_for(None, &selected).await.unwrap(),
        "Rename\n\nComplete body."
    );
    let next = runtime
        .graph(
            1,
            std::num::NonZeroUsize::new(1).unwrap(),
            page.next_cursor.as_deref(),
        )
        .await
        .unwrap();
    assert_eq!(next.commits[0].object_id, base);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn blame_uses_the_open_documents_encoding_for_unsaved_text() {
    let repository = TestRepository::init();
    std::fs::write(repository.root().join("legacy.txt"), b"caf\xe9\nold\n").unwrap();
    repository.git(&["add", "legacy.txt"]);
    repository.git(&["commit", "-m", "original"]);
    let head = repository.git_output(&["rev-parse", "HEAD"]);
    let server = crate::AppServer::new(
        Arc::new(ash_core::ThreadController::with_store(Arc::new(
            ash_core::InMemoryThreadStore::default(),
        ))),
        Arc::new(crate::local::ProviderModelService::new(Arc::new(
            ash_model_provider::EchoModel,
        ))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_ephemeral_environment_state()
    .with_git_root(inspection_authorization(repository.root()))
    .await
    .unwrap();
    let connection = crate::ConnectionState::default();
    let git = server.git_processor(&connection, None, None);
    let mut params = serde_json::json!({
        "repositoryId": null, "path": "legacy.txt", "line": 1, "ignoreWhitespace": false,
        "contents": "café\nnew\n", "encoding": "windows1252"
    });
    assert_eq!(git.git_blame(&params).await.unwrap()["objectId"], head);
    params["line"] = serde_json::json!(2);
    assert_eq!(
        git.git_blame(&params).await.unwrap()["objectId"],
        "0".repeat(head.len())
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn filtered_graph_cursor_is_bound_to_selection_and_binary_history_retains_bytes() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use ash_app_server_protocol::protocol::git::GitCommitFileContentDto;
    use base64::Engine;
    let repository = TestRepository::init();
    repository.write("tracked.txt", "base\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "base"]);
    let base = repository.git_output(&["rev-parse", "HEAD"]);
    repository.git(&["switch", "-c", "topic"]);
    std::fs::write(repository.root().join("image.bin"), [0, 1, 255]).unwrap();
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "binary topic"]);
    let topic = repository.git_output(&["rev-parse", "HEAD"]);
    repository.git(&["switch", "main"]);
    repository.write("tracked.txt", "main\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "unselected main"]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    let roots = vec![topic.clone()];
    let limit = std::num::NonZeroUsize::new(1).unwrap();
    let first = runtime
        .graph_for(None, 7, limit, None, Some(&roots))
        .await
        .unwrap();
    assert_eq!(first.commits[0].object_id, topic);
    let cursor = first.next_cursor.unwrap();
    assert!(matches!(
        runtime.graph_for(None, 7, limit, Some(&cursor), None).await,
        Err(super::GitRuntimeError::InvalidGraphCursor)
    ));
    let last = runtime
        .graph_for(None, 7, limit, Some(&cursor), Some(&roots))
        .await
        .unwrap();
    assert_eq!(last.commits[0].object_id, base);
    assert!(!last.has_more);
    let file = runtime
        .commit_file_for(None, &topic, Path::new("image.bin"), None)
        .await
        .unwrap();
    let GitCommitFileContentDto::Binary { data: Some(data) } = file.modified else {
        panic!("binary bytes expected")
    };
    assert_eq!(
        base64::engine::general_purpose::STANDARD
            .decode(data)
            .unwrap(),
        [0, 1, 255]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sync_tag_conflicts_are_structured_and_replacement_is_explicit() {
    let (source, target) = pull_test_repositories();
    source.git(&["tag", "release"]);
    target.git(&["tag", "release"]);
    let before = target.git_output(&["rev-parse", "HEAD"]);
    source.write("upstream.txt", "upstream\n");
    source.git(&["add", "."]);
    source.git(&["commit", "-m", "upstream"]);
    source.git(&["tag", "--force", "release"]);
    let server = crate::AppServer::new(
        Arc::new(ash_core::ThreadController::with_store(Arc::new(
            ash_core::InMemoryThreadStore::default(),
        ))),
        Arc::new(crate::local::ProviderModelService::new(Arc::new(
            ash_model_provider::EchoModel,
        ))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_ephemeral_environment_state()
    .with_git_root(mutation_authorization(target.root()))
    .await
    .unwrap();
    let connection = crate::ConnectionState::default();
    let git = server.git_processor(&connection, None, None);
    let cancellation = ash_async_utils::CancellationSource::new();
    let head = git.git_status(&serde_json::json!({})).await.unwrap()["head"].clone();
    let mut request = serde_json::json!({"operationId":"tag-conflict","repositoryId":null,
        "transport":ash_app_server_protocol::protocol::git::GitTransportOptionsDto::default(),
        "operation":{"kind":"pull","mode":"configured","expectedHead":head}});
    request["transport"]["pullTags"] = serde_json::json!(true);
    let conflict = git
        .git_transport(&request, &cancellation.token())
        .await
        .unwrap();
    assert_eq!(
        conflict["outcome"],
        serde_json::json!({"kind":"tagConflict","tags":["release"]})
    );
    assert_eq!(conflict["status"]["head"]["objectId"], before);
    request["transport"]["replaceTags"] = serde_json::json!(true);
    let completed = git
        .git_transport(&request, &cancellation.token())
        .await
        .unwrap();
    assert_eq!(
        completed["outcome"],
        serde_json::json!({"kind":"completed"})
    );
    assert_eq!(
        target.git_output(&["rev-parse", "release"]),
        source.git_output(&["rev-parse", "release"])
    );
    source.write("implicit.txt", "auto-follow tags\n");
    source.git(&["add", "."]);
    source.git(&["commit", "-m", "auto-follow tags"]);
    source.git(&["tag", "implicit"]);
    target.git(&["config", "remote.origin.tagOpt", "--tags"]);
    request["operation"]["expectedHead"] = completed["status"]["head"].clone();
    request["transport"]["pullTags"] = serde_json::json!(false);
    request["transport"]["replaceTags"] = serde_json::json!(false);
    git.git_transport(&request, &cancellation.token())
        .await
        .unwrap();
    assert_eq!(
        target.git_output(&["rev-parse", "implicit"]),
        source.git_output(&["rev-parse", "implicit"])
    );
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_version_reports_an_unsupported_installation_and_operations_require_an_upgrade() {
    use std::os::unix::fs::PermissionsExt;
    let repository = TestRepository::init();
    let scripts = tempfile::tempdir().unwrap();
    let executable = scripts.path().join("git");
    let unexpected = scripts.path().join("unexpected-command");
    std::fs::write(&executable, format!(
        "#!/bin/sh\nfor arg do if [ \"$arg\" = --version ]; then printf '%s\\n' 'git version 2.39.9'; exit 0; fi; done\ntouch '{}'\nexit 1\n",
        unexpected.display().to_string().replace('\'', "'\\''")
    )).unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let client =
        ash_git::GitClient::with_executable(executable, ash_git::GitExecutionLimits::default())
            .unwrap();
    let server = crate::AppServer::new(
        Arc::new(ash_core::ThreadController::with_store(Arc::new(
            ash_core::InMemoryThreadStore::default(),
        ))),
        Arc::new(crate::local::ProviderModelService::new(Arc::new(
            ash_model_provider::EchoModel,
        ))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_ephemeral_environment_state()
    .with_git_root(mutation_authorization(repository.root()))
    .await
    .unwrap();
    let connection = crate::ConnectionState::default();
    let git = server.git_processor(&connection, None, None);
    let version = crate::git_service::with_invocation(
        ash_async_utils::CancellationSource::new().token(),
        Some(client.clone()),
        git.git_version(&serde_json::json!({})),
    )
    .await
    .unwrap();
    assert_eq!(
        version["installation"],
        serde_json::json!({
            "kind":"unsupported", "version":"git version 2.39.9", "minimumVersion":"2.40.0"
        })
    );
    let error = crate::git_service::with_client(client, async {
        git.git_status(&serde_json::json!({})).await
    })
    .await
    .unwrap_err();
    assert!(
        error.to_string().contains("requires Git 2.40.0 or newer"),
        "{error}"
    );
    assert!(error.to_string().contains("Upgrade Git"), "{error}");
    assert!(
        !unexpected.exists(),
        "repository commands must not run with unsupported Git"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reviewed_sync_pull_reaches_the_explicit_target_and_rejects_changed_tracking() {
    let (source, target) = pull_test_repositories();
    let server = crate::AppServer::new(
        Arc::new(ash_core::ThreadController::with_store(Arc::new(
            ash_core::InMemoryThreadStore::default(),
        ))),
        Arc::new(crate::local::ProviderModelService::new(Arc::new(
            ash_model_provider::EchoModel,
        ))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_ephemeral_environment_state()
    .with_git_root(mutation_authorization(target.root()))
    .await
    .unwrap();
    let connection = crate::ConnectionState::default();
    let git = server.git_processor(&connection, None, None);
    let head = git.git_status(&serde_json::json!({})).await.unwrap()["head"].clone();
    let before = target.git_output(&["rev-parse", "HEAD"]);
    source.write("remote.txt", "upstream update\n");
    source.git(&["add", "."]);
    source.git(&["commit", "-m", "upstream update"]);
    let cancellation = ash_async_utils::CancellationSource::new();
    let request = serde_json::json!({
        "operationId":"reviewed-sync-pull", "repositoryId":null,
        "transport":ash_app_server_protocol::protocol::git::GitTransportOptionsDto::default(),
        "operation":{"kind":"pull","mode":"configured","expectedHead":head}
    });
    target.git(&["config", "branch.main.merge", "refs/heads/other"]);
    assert!(
        git.git_transport(&request, &cancellation.token())
            .await
            .is_err()
    );
    assert_eq!(target.git_output(&["rev-parse", "HEAD"]), before);
    target.git(&["config", "branch.main.merge", "refs/heads/main"]);
    let pulled = git
        .git_transport(&request, &cancellation.token())
        .await
        .unwrap();
    assert_eq!(
        pulled["status"]["head"]["objectId"],
        source.git_output(&["rev-parse", "HEAD"])
    );
    assert_eq!(
        std::fs::read_to_string(target.root().join("remote.txt")).unwrap(),
        "upstream update\n"
    );

    let mut invalid = request;
    invalid["operation"]["expectedHead"] = serde_json::json!({"type":"detached","objectId":before});
    assert!(
        git.git_transport(&invalid, &cancellation.token())
            .await
            .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pull_sync_reads_the_current_shared_preference_without_changing_plain_pull() {
    let (source, target) = pull_test_repositories();
    target.git(&["config", "pull.rebase", "false"]);
    let directory = tempfile::tempdir().unwrap();
    let config = Arc::new(ConfigStore::open(directory.path().join("config.sqlite3")).unwrap());
    let server = crate::AppServer::new(
        Arc::new(ash_core::ThreadController::with_store(Arc::new(
            ash_core::InMemoryThreadStore::default(),
        ))),
        Arc::new(crate::local::ProviderModelService::new(Arc::new(
            ash_model_provider::EchoModel,
        ))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_ephemeral_environment_state()
    .with_config_store(config)
    .with_git_root(mutation_authorization(target.root()))
    .await
    .unwrap();
    let connection = crate::ConnectionState::default();
    let git = server.git_processor(&connection, None, None);
    let cancellation = ash_async_utils::CancellationSource::new();
    for (index, (mode, rebase_when_sync, merge)) in [
        ("sync", false, true),
        ("sync", true, false),
        ("configured", true, true),
        ("rebase", false, false),
    ]
    .into_iter()
    .enumerate()
    {
        let revision = server.config_processor().config_read().await.unwrap()["revision"].clone();
        server
            .config_processor()
            .config_update(&serde_json::json!({
                "commandId":format!("pull-policy-{index}"), "expectedRevision":revision,
                "git":{"autofetch":"off", "autofetchPeriod":180, "rebaseWhenSync":rebase_when_sync}
            }))
            .await
            .unwrap();
        assert_eq!(
            server.config_processor().config_read().await.unwrap()["git"]["rebaseWhenSync"],
            rebase_when_sync
        );
        source.write(&format!("remote-{index}.txt"), "remote\n");
        source.git(&["add", "."]);
        source.git(&["commit", "-m", "remote divergence"]);
        target.write(&format!("local-{index}.txt"), "local\n");
        target.git(&["add", "."]);
        target.git(&["commit", "-m", "local divergence"]);
        let old_head = target.git_output(&["rev-parse", "HEAD"]);
        let response = git
            .git_pull(&serde_json::json!({"mode":mode}), &cancellation.token())
            .await
            .unwrap();
        assert_eq!(response["status"]["head"]["type"], "branch");
        let parents = target.git_output(&["rev-list", "--parents", "-n", "1", "HEAD"]);
        assert_eq!(
            parents.split_whitespace().count(),
            if merge { 3 } else { 2 }
        );
        if merge {
            assert_eq!(target.git_output(&["rev-parse", "HEAD^1"]), old_head);
        } else {
            assert_ne!(target.git_output(&["rev-parse", "HEAD"]), old_head);
        }
        assert_eq!(
            std::fs::read_to_string(target.root().join(format!("remote-{index}.txt"))).unwrap(),
            "remote\n"
        );
        assert_eq!(
            std::fs::read_to_string(target.root().join(format!("local-{index}.txt"))).unwrap(),
            "local\n"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn conflicted_pull_publishes_scm_state_and_retains_continue_abort_operation() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use ash_git::GitCommand;
    use ash_git::GitIntegration;
    for (mode, operation) in [
        (ash_git::GitPullMode::Configured, GitIntegration::Merge),
        (ash_git::GitPullMode::Rebase, GitIntegration::Rebase),
    ] {
        let (source, target) = pull_test_repositories();
        target.git(&["config", "pull.rebase", "false"]);
        source.write("shared.txt", "remote\n");
        source.git(&["add", "."]);
        source.git(&["commit", "-m", "remote conflict"]);
        target.write("shared.txt", "local\n");
        target.git(&["add", "."]);
        target.git(&["commit", "-m", "local conflict"]);
        let original_head = target.git_output(&["rev-parse", "HEAD"]);
        let broker = Arc::new(UpdateBroker::default());
        let queue = NotificationQueue::default();
        broker.register(1, false, &queue);
        let runtime = GitRuntime::new(
            test_host.handle(),
            mutation_authorization(target.root()),
            broker,
        )
        .await
        .unwrap();
        queue.drain();
        let cancellation = ash_async_utils::CancellationSource::new();
        assert!(
            runtime
                .pull_for(None, mode, &cancellation.token())
                .await
                .is_err()
        );
        let updates = queue.drain();
        let status = &updates
            .iter()
            .find(|event| event["method"] == "git/statusChanged")
            .unwrap()["params"]["status"];
        assert!(
            status["changes"]
                .as_array()
                .unwrap()
                .iter()
                .any(|change| change["conflicted"] == true)
        );
        assert_eq!(
            runtime.catalog_for(None).await.unwrap().operation,
            Some(operation)
        );
        runtime
            .command_for(
                None,
                &GitCommand::Abort {
                    operation,
                    expected_version: None,
                },
                &cancellation.token(),
            )
            .await
            .unwrap();
        assert_eq!(runtime.catalog_for(None).await.unwrap().operation, None);
        assert_eq!(target.git_output(&["rev-parse", "HEAD"]), original_head);
    }
}

fn pull_test_repositories() -> (TestRepository, TestRepository) {
    let source = TestRepository::init();
    source.write("shared.txt", "base\n");
    source.git(&["add", "."]);
    source.git(&["commit", "-m", "base"]);
    let target = TestRepository::init();
    target.git(&["remote", "add", "origin", source.root().to_str().unwrap()]);
    target.git(&["fetch", "origin"]);
    target.git(&["switch", "-C", "main", "--track", "origin/main"]);
    (source, target)
}

fn watch_authorization(root: &Path) -> Authorization {
    Grant::for_environment(
        Dir::open_local(root).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([Permission::WatchFiles]),
    )
    .authorize(Permission::WatchFiles)
    .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn capability_scoped_git_watch_paths_exclude_other_roots_and_revoked_proofs() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let first = TestRepository::init();
    let second = TestRepository::init();
    let runtime = GitRuntime::new_for_dirs(
        test_host.handle(),
        vec![
            ("first".into(), inspection_authorization(first.root())),
            ("second".into(), inspection_authorization(second.root())),
        ],
        Arc::new(UpdateBroker::default()),
    );
    assert!(!runtime.has_discovered().unwrap());
    let grant = Grant::for_environment(
        Dir::open_local(second.root()).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([Permission::WatchFiles]),
    );
    let proofs = vec![grant.authorize(Permission::WatchFiles).unwrap()];
    let paths = runtime.discovery_paths(&proofs);
    assert!(paths.iter().any(|path| path.path == second.root()));
    assert!(!paths.iter().any(|path| path.path.starts_with(first.root())));
    runtime.ensure_discovered().await.unwrap();
    let watched = runtime.watched_repositories(&proofs);
    assert_eq!(watched.len(), 1);
    assert_eq!(watched[0].service.dir().id(), grant.dir().id());
    grant.revoke();
    assert!(runtime.discovery_paths(&proofs).is_empty());
    assert!(runtime.watched_repositories(&proofs).is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn caller_rename_threshold_does_not_replace_shared_status_or_publish_view_events() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    let original = (0..100)
        .map(|index| format!("original line {index}\n"))
        .collect::<String>();
    repository.write("before.txt", &original);
    repository.git(&["add", "before.txt"]);
    repository.git(&["commit", "-m", "initial"]);
    repository.git(&["mv", "before.txt", "after.txt"]);
    let modified = original.replace("original line 1", "modified line 1");
    repository.write("after.txt", &modified);
    repository.git(&["add", "after.txt"]);
    let broker = Arc::new(UpdateBroker::default());
    let notifications = NotificationQueue::default();
    broker.register(1, false, &notifications);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        broker,
    )
    .await
    .unwrap();
    let canonical = runtime.status().await.unwrap();
    assert_eq!(canonical.changes.len(), 1);
    assert_eq!(
        canonical.changes[0].index_status,
        ash_app_server_protocol::protocol::git::GitChangeStatusDto::Renamed
    );
    notifications.drain();
    let view = crate::git_service::with_client(
        ash_git::GitClient::system()
            .with_similarity_threshold(100)
            .unwrap(),
        async { runtime.status_view_for(None).await },
    )
    .await
    .unwrap();
    assert_eq!(view.changes.len(), 2);
    assert_eq!(view.revision, canonical.revision);
    assert_eq!(view.history_revision, canonical.history_revision);
    assert!(notifications.drain().is_empty());
    let reread = runtime.status().await.unwrap();
    assert_eq!(reread.changes, canonical.changes);
    assert_eq!(reread.revision, canonical.revision);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reviewed_removal_preserves_replacements_and_rejects_git_metadata_and_stale_heads() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("tracked.txt", "initial");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    repository.write("untracked.txt", "reviewed");
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    let reviewed = runtime
        .review_removal_for(None, vec!["untracked.txt".into()])
        .await
        .unwrap();
    assert!(!reviewed.entries[0].committed);
    repository.write("untracked.txt", "replacement");
    assert!(
        runtime
            .remove_files_for(
                None,
                reviewed
                    .entries
                    .iter()
                    .map(|entry| entry.file.clone())
                    .collect(),
                ash_file_system::FileRemovalMode::Permanent,
                &reviewed.head
            )
            .await
            .is_err()
    );
    assert_eq!(
        std::fs::read_to_string(repository.root().join("untracked.txt")).unwrap(),
        "replacement"
    );
    assert!(
        runtime
            .review_removal_for(None, vec![".git/config".into()])
            .await
            .is_err()
    );
    assert!(
        runtime
            .review_removal_for(None, vec!["../outside".into()])
            .await
            .is_err()
    );
    let reviewed = runtime
        .review_removal_for(None, vec!["untracked.txt".into()])
        .await
        .unwrap();
    repository.git(&["commit", "--allow-empty", "-m", "new head"]);
    assert!(
        runtime
            .remove_files_for(
                None,
                reviewed
                    .entries
                    .iter()
                    .map(|entry| entry.file.clone())
                    .collect(),
                ash_file_system::FileRemovalMode::Permanent,
                &reviewed.head
            )
            .await
            .is_err()
    );
    let reviewed = runtime
        .review_removal_for(None, vec!["untracked.txt".into()])
        .await
        .unwrap();
    runtime
        .remove_files_for(
            None,
            reviewed
                .entries
                .into_iter()
                .map(|entry| entry.file)
                .collect(),
            ash_file_system::FileRemovalMode::Permanent,
            &reviewed.head,
        )
        .await
        .unwrap();
    assert!(!repository.root().join("untracked.txt").exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ai_editor_evidence_is_bound_to_candidate_bytes_commit_scope_and_directory() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use crate::git_service::GitCommitScope;
    use crate::git_service::GitService;
    let repository = TestRepository::init();
    repository.write("nested/file.txt", "before");
    repository.write("outside.txt", "before");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    repository.write("nested/file.txt", "generated");
    repository.write("outside.txt", "outside generated");
    let authorization = mutation_authorization(repository.root());
    let nested = authorization.dir().canonical_path().join("nested");
    let service = GitService::new(test_host.handle(), authorization, nested).unwrap();
    let evidence = vec![(PathBuf::from("file.txt"), "generated".into())];
    assert!(
        service
            .has_ai_contribution(&[], GitCommitScope::Tracked, &evidence)
            .await
            .unwrap()
    );
    assert!(
        !service
            .has_ai_contribution(&[], GitCommitScope::Staged, &evidence)
            .await
            .unwrap()
    );
    assert!(
        !service
            .has_ai_contribution(
                &[],
                GitCommitScope::Tracked,
                &[(PathBuf::from("file.txt"), "stale".into())]
            )
            .await
            .unwrap()
    );
    assert!(
        !service
            .has_ai_contribution(
                &[],
                GitCommitScope::Tracked,
                &[(PathBuf::from("../outside.txt"), "outside generated".into())]
            )
            .await
            .unwrap()
    );
    repository.git(&["add", "nested/file.txt"]);
    assert!(
        service
            .has_ai_contribution(&[], GitCommitScope::Staged, &evidence)
            .await
            .unwrap()
    );
    repository.write("nested/file.txt", "manual change");
    assert!(
        !service
            .has_ai_contribution(&[], GitCommitScope::Tracked, &evidence)
            .await
            .unwrap()
    );
    assert!(
        service
            .has_ai_contribution(&[], GitCommitScope::Staged, &evidence)
            .await
            .unwrap()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn repository_context_projection_respects_cancellation_and_retired_authority() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    let grant = Grant::for_environment(
        Dir::open_local(repository.root()).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([Permission::InspectRepository]),
    );
    let authorization = grant.authorize(Permission::InspectRepository).unwrap();
    let cancellation = ash_async_utils::CancellationSource::new();
    cancellation.cancel();
    assert!(matches!(
        super::repository_contexts(
            test_host.handle(),
            &authorization,
            None,
            &cancellation.token()
        )
        .await,
        Err(super::GitRuntimeError::Service(
            crate::git_service::GitServiceError::Cancelled
        ))
    ));
    grant.revoke();
    let cancellation = ash_async_utils::CancellationSource::new();
    assert!(matches!(
        super::repository_contexts(
            test_host.handle(),
            &authorization,
            None,
            &cancellation.token()
        )
        .await,
        Err(super::GitRuntimeError::Service(
            crate::git_service::GitServiceError::Permission
        ))
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn changes_summary_reads_fresh_counts_without_publishing_status_or_history() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("tracked.txt", "base\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    let broker = Arc::new(UpdateBroker::default());
    let queue = NotificationQueue::default();
    broker.register(1, false, &queue);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        broker,
    )
    .await
    .unwrap();
    let published = runtime.status().await.unwrap();
    queue.drain();
    repository.write("tracked.txt", "fresh\nsecond\n");
    repository.write("binary.bin", "\0binary");
    let summary = runtime.changes_summary_for(None).await.unwrap();
    assert_eq!(summary.files, 2);
    assert_eq!(summary.statistics.files, 1);
    assert_eq!(summary.statistics.additions, 2);
    assert_eq!(summary.statistics.deletions, 1);
    assert!(queue.drain().is_empty());
    let owner = runtime.repository(None).await.unwrap();
    assert_eq!(
        owner.state.lock().unwrap().status.as_ref(),
        Some(&published)
    );
    // A second read must see external changes even without a watcher notification.
    repository.write("tracked.txt", "base\n");
    let fresh = runtime.changes_summary_for(None).await.unwrap();
    assert_eq!(fresh.files, 1);
    assert_eq!(fresh.statistics.files, 0);
    assert!(queue.drain().is_empty());
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn changes_summary_allows_file_reads_excludes_writes_and_skips_reference_queries() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use std::os::unix::fs::PermissionsExt;
    struct ReleaseOnDrop(PathBuf);
    impl Drop for ReleaseOnDrop {
        fn drop(&mut self) {
            let _ = std::fs::write(&self.0, "release");
        }
    }
    let repository = TestRepository::init();
    repository.write("tracked.txt", "baseline\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    repository.write("tracked.txt", "working\n");
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    runtime.status().await.unwrap();
    let owner = runtime.repository(None).await.unwrap();
    let scripts = tempfile::tempdir().unwrap();
    let started = scripts.path().join("started");
    let release = ReleaseOnDrop(scripts.path().join("release"));
    let log = scripts.path().join("commands");
    let executable = scripts.path().join("git");
    let quote = |path: &Path| format!("'{}'", path.display().to_string().replace('\'', "'\\''"));
    let git = ash_git::GitClient::system().executable().unwrap();
    std::fs::write(&executable, format!(
        "#!/bin/sh\nprintf '%s ' \"$@\" >> {0}\nprintf '\\n' >> {0}\nfor arg do if [ \"$arg\" = cat-file ] || [ \"$arg\" = show ]; then touch {1}; while ! test -f {2}; do sleep 0.01; done; break; fi; done\nexec {3} \"$@\"\n",
        quote(&log), quote(&started), quote(&release.0), quote(&git),
    )).unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let client =
        ash_git::GitClient::with_executable(executable, ash_git::GitExecutionLimits::default())
            .unwrap();
    {
        let _release = ReleaseOnDrop(release.0.clone());
        let summary = async {
            crate::git_service::with_client(client, async {
                runtime.changes_summary_for(None).await
            })
            .await
        };
        let (summary, contents) = tokio::join!(summary, async {
            let deadline = Instant::now() + Duration::from_secs(5);
            while !started.exists() {
                assert!(
                    Instant::now() < deadline,
                    "summary did not reach content read"
                );
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            assert!(
                matches!(owner.operation.try_lock(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
            );
            let read = owner.change_file(
                Path::new("tracked.txt"),
                super::GitChangeFileComparisonDto::Unstaged,
            );
            tokio::pin!(read);
            let early = tokio::time::timeout(Duration::from_secs(2), &mut read).await;
            std::fs::write(&release.0, "release").unwrap();
            early
                .expect("file read must complete during the scan")
                .unwrap()
        });
        let statistics = summary.unwrap();
        assert!(
            matches!(contents.original, super::GitCommitFileContentDto::Text { text } if text == "baseline\n")
        );
        assert!(
            matches!(contents.modified, super::GitCommitFileContentDto::Text { text } if text == "working\n")
        );
        assert_eq!(
            (
                statistics.files,
                statistics.statistics.additions,
                statistics.statistics.deletions
            ),
            (1, 1, 1)
        );
    };
    let commands = std::fs::read_to_string(log).unwrap();
    for unrelated in ["for-each-ref", " stash ", " remote "] {
        assert!(
            !commands.contains(unrelated),
            "unexpected summary metadata query: {commands}"
        );
    }
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn concurrent_watcher_refreshes_union_paths_and_run_one_status_scan() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use std::os::unix::fs::PermissionsExt;
    let repository = TestRepository::init();
    for i in 0..8 {
        repository.write(&format!("file-{i}.txt"), "before\n");
    }
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    runtime.status().await.unwrap();
    let owner = runtime.repository(None).await.unwrap();
    let scripts = tempfile::tempdir().unwrap();
    let count = scripts.path().join("status-count");
    let executable = scripts.path().join("git");
    let quote = |path: &Path| format!("'{}'", path.display().to_string().replace('\'', "'\\''"));
    let git = ash_git::GitClient::system().executable().unwrap();
    std::fs::write(&executable, format!("#!/bin/sh\nfor arg do if [ \"$arg\" = status ]; then echo scan >> {}; break; fi; done\nexec {} \"$@\"\n", quote(&count), quote(&git))).unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let client =
        ash_git::GitClient::with_executable(executable, ash_git::GitExecutionLimits::default())
            .unwrap();
    for i in 0..8 {
        repository.write(&format!("file-{i}.txt"), "after\n");
    }
    {
        let scan = owner.watcher_scan.write().await;
        let handles: Vec<_> = (0..8)
            .map(|i| {
                let owner = Arc::clone(&owner);
                let client = client.clone();
                let path = repository.root().join(format!("file-{i}.txt"));
                tokio::spawn(async move {
                    crate::git_service::with_client(client, async {
                        owner
                            .refresh_from_watcher_for_request(
                                &ash_file_watcher::FileWatcherEvent::PathsChanged {
                                    paths: vec![path],
                                },
                                &ash_async_utils::CancellationSource::new().token(),
                            )
                            .await
                    })
                    .await
                })
            })
            .collect();
        let deadline = Instant::now() + Duration::from_secs(5);
        while owner.watcher_refresh.lock().unwrap().requested < 8 {
            assert!(Instant::now() < deadline, "watcher requests did not arrive");
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        drop(scan);
        for handle in handles {
            handle.await.unwrap().unwrap();
        }
    };
    assert_eq!(std::fs::read_to_string(&count).unwrap().lines().count(), 1);
    let paths = owner
        .state
        .lock()
        .unwrap()
        .status
        .as_ref()
        .unwrap()
        .changes
        .iter()
        .map(|change| change.path.clone())
        .collect::<std::collections::BTreeSet<_>>();
    assert_eq!(paths, (0..8).map(|i| format!("file-{i}.txt")).collect());
    // A later invalidation cannot be satisfied by the earlier batch.
    repository.write("file-0.txt", "before\n");
    owner
        .refresh_from_watcher_for_request(
            &ash_file_watcher::FileWatcherEvent::PathsChanged {
                paths: vec![repository.root().join("file-0.txt")],
            },
            &ash_async_utils::CancellationSource::new().token(),
        )
        .await
        .unwrap();
    assert_eq!(
        owner
            .state
            .lock()
            .unwrap()
            .status
            .as_ref()
            .unwrap()
            .changes
            .len(),
        7
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelled_watcher_refresh_retains_paths_for_the_next_scan() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    for file in ["first.txt", "second.txt"] {
        repository.write(file, "before\n");
    }
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    let runtime = GitRuntime::new(
        test_host.handle(),
        mutation_authorization(repository.root()),
        Arc::new(UpdateBroker::default()),
    )
    .await
    .unwrap();
    runtime.status().await.unwrap();
    let owner = runtime.repository(None).await.unwrap();
    repository.write("first.txt", "after\n");
    repository.write("second.txt", "after\n");
    let cancelled = ash_async_utils::CancellationSource::new();
    cancelled.cancel();
    assert!(
        owner
            .refresh_from_watcher_for_request(
                &ash_file_watcher::FileWatcherEvent::PathsChanged {
                    paths: vec![repository.root().join("first.txt")]
                },
                &cancelled.token()
            )
            .await
            .is_err()
    );
    owner
        .refresh_from_watcher_for_request(
            &ash_file_watcher::FileWatcherEvent::PathsChanged {
                paths: vec![repository.root().join("second.txt")],
            },
            &ash_async_utils::CancellationSource::new().token(),
        )
        .await
        .unwrap();
    assert_eq!(
        owner
            .state
            .lock()
            .unwrap()
            .status
            .as_ref()
            .unwrap()
            .changes
            .len(),
        2
    );
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hints_during_a_running_scan_are_refreshed_even_if_that_scan_is_cancelled() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use std::os::unix::fs::PermissionsExt;
    struct ReleaseOnDrop(PathBuf);
    impl Drop for ReleaseOnDrop {
        fn drop(&mut self) {
            let _ = std::fs::write(&self.0, "release");
        }
    }
    for cancel in [false, true] {
        let repository = TestRepository::init();
        for file in ["first.txt", "second.txt"] {
            repository.write(file, "before\n");
        }
        repository.git(&["add", "."]);
        repository.git(&["commit", "-m", "initial"]);
        let runtime = GitRuntime::new(
            test_host.handle(),
            mutation_authorization(repository.root()),
            Arc::new(UpdateBroker::default()),
        )
        .await
        .unwrap();
        runtime.status().await.unwrap();
        let owner = runtime.repository(None).await.unwrap();
        let scripts = tempfile::tempdir().unwrap();
        let started = scripts.path().join("started");
        let release = ReleaseOnDrop(scripts.path().join("release"));
        let executable = scripts.path().join("git");
        let quote =
            |path: &Path| format!("'{}'", path.display().to_string().replace('\'', "'\\''"));
        let git = ash_git::GitClient::system().executable().unwrap();
        std::fs::write(&executable, format!("#!/bin/sh\nfor arg do if [ \"$arg\" = for-each-ref ]; then touch {}; while ! test -f {}; do sleep 0.01; done; break; fi; done\nexec {} \"$@\"\n", quote(&started), quote(&release.0), quote(&git))).unwrap();
        std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
        let client =
            ash_git::GitClient::with_executable(executable, ash_git::GitExecutionLimits::default())
                .unwrap();
        let source = ash_async_utils::CancellationSource::new();
        repository.write("first.txt", "after\n");
        {
            let _release = ReleaseOnDrop(release.0.clone());
            let first = async {
                crate::git_service::with_client(client, async {
                    owner
                        .refresh_from_watcher_for_request(
                            &ash_file_watcher::FileWatcherEvent::RescanRequired {
                                watched_paths: Vec::new(),
                            },
                            &source.token(),
                        )
                        .await
                })
                .await
            };
            let (first, second) = tokio::join!(first, async {
                let deadline = Instant::now() + Duration::from_secs(5);
                while !started.exists() {
                    assert!(Instant::now() < deadline, "first scan did not start");
                    tokio::time::sleep(Duration::from_millis(1)).await;
                }
                repository.write("second.txt", "after\n");
                let second = async {
                    owner
                        .refresh_from_watcher_for_request(
                            &ash_file_watcher::FileWatcherEvent::PathsChanged {
                                paths: vec![repository.root().join("second.txt")],
                            },
                            &ash_async_utils::CancellationSource::new().token(),
                        )
                        .await
                };
                let (second, ()) = tokio::join!(second, async {
                    while owner.watcher_refresh.lock().unwrap().requested < 2 {
                        assert!(Instant::now() < deadline, "follow-up hint did not arrive");
                        tokio::time::sleep(Duration::from_millis(1)).await;
                    }
                    if cancel {
                        source.cancel();
                    }
                    std::fs::write(&release.0, "release").unwrap();
                });
                second
            });
            assert_eq!(first.is_err(), cancel);
            second.unwrap();
        };
        assert_eq!(
            owner
                .state
                .lock()
                .unwrap()
                .status
                .as_ref()
                .unwrap()
                .changes
                .len(),
            2
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn immutable_history_queries_do_not_wait_for_repository_mutations() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let repository = TestRepository::init();
    repository.write("scope/file.txt", "before\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "Before"]);
    let base = repository.git_output(&["rev-parse", "HEAD"]);
    repository.write("scope/file.txt", "after\n");
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "After"]);
    let head = repository.git_output(&["rev-parse", "HEAD"]);
    let runtime = Arc::new(
        GitRuntime::new(
            test_host.handle(),
            inspection_authorization(&repository.root().join("scope")),
            Arc::new(UpdateBroker::default()),
        )
        .await
        .unwrap(),
    );
    let owner = runtime.repository(None).await.unwrap();
    let mutation = owner.operation.lock().await.unwrap();
    let worker = runtime.clone();
    let (send, receive) = std::sync::mpsc::channel();
    let thread = tokio::spawn(async move {
        let comparison = worker.commit_changes_for(None, &head).await.unwrap();
        assert_eq!(comparison.changes.len(), 1);
        assert_eq!(
            worker
                .compare_changes_for(None, &head, &base, ash_git::GitComparisonMode::Direct)
                .await
                .unwrap()
                .changes
                .len(),
            1
        );
        assert_eq!(
            worker.commit_message_for(None, &head).await.unwrap(),
            "After"
        );
        assert_eq!(
            worker
                .commit_details_for(None, &head)
                .await
                .unwrap()
                .statistics
                .files,
            1
        );
        let (file, timings) = crate::git_service::observe_request(async {
            worker
                .commit_file_for(None, &head, Path::new("file.txt"), Some(&base))
                .await
                .unwrap()
        })
        .await;
        assert!(
            matches!(file.modified, ash_app_server_protocol::protocol::git::GitCommitFileContentDto::Text { text } if text == "after\n")
        );
        assert_eq!(
            timings
                .records
                .iter()
                .filter(|timing| !matches!(timing.kind, ash_git::GitProcessKind::Show))
                .count(),
            0,
            "A cached comparison and blob reader must not rediscover the owned repository or run per-file Git queries"
        );
        send.send(()).unwrap();
    });
    let result = receive.recv_timeout(Duration::from_secs(5));
    // Release even on failure so a regressed history read fails promptly
    // instead of leaving a blocked thread behind the regression assertion.
    drop(mutation);
    thread.await.unwrap();
    result.expect("History must complete while a mutation holds the repository lease");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelling_git_lock_wait_does_not_wait_for_background_repository_work() {
    let lock = tokio::sync::Mutex::new(());
    let held = lock.lock().await;
    let cancellation = ash_async_utils::CancellationSource::new();
    let token = cancellation.token();
    let wait = super::acquire_repository_lock(async { Ok(lock.lock().await) }, Some(&token));
    tokio::pin!(wait);
    assert!(futures::poll!(&mut wait).is_pending());
    cancellation.cancel();
    assert!(matches!(
        tokio::time::timeout(Duration::from_secs(3), wait)
            .await
            .unwrap(),
        Err(crate::git_service::GitServiceError::Cancelled)
    ));
    drop(held);
}
