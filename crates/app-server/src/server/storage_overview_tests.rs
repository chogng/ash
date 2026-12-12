use super::StorageWorktreeCleanupParams;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_async_utils::CancellationSource;
use ash_protocol::CommandId;
use ash_protocol::SessionExecutionTarget;
use ash_protocol::SessionKind;
use ash_protocol::ThreadArchiveReason;
use core_api::AgentRuntime;
use core_api::StartThreadRequest;
use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::Arc;

#[test]
fn storage_measures_only_the_active_project_folder_without_double_counting() {
    let fixture = tempfile::tempdir().unwrap();
    let profile = fixture.path().join("profile");
    let database = profile.join("state.sqlite3");
    let worktrees = profile.join("worktrees");
    let default_copies = profile.join("Project Files");
    let external_copies = fixture.path().join("external");
    let nested_copies = worktrees.join("copies");
    for (folder, name, size) in [
        (&profile, "state.sqlite3", 10),
        (&profile, "settings.json", 20),
        (&default_copies, "paper.pdf", 30),
        (&worktrees, "checkout.txt", 40),
        (&external_copies, "notes.txt", 50),
        (&nested_copies, "research.txt", 60),
    ] {
        fs::create_dir_all(folder).unwrap();
        fs::write(folder.join(name), vec![0_u8; size]).unwrap();
    }
    let cancellation = CancellationSource::new();
    let measure = |copies: &Path| {
        let overview = super::measure(
            &profile,
            &database,
            &worktrees,
            Some(copies),
            Vec::new(),
            &cancellation.token(),
        )
        .unwrap();
        assert!(overview.complete);
        assert_eq!(overview.session_bytes, 10);
        (
            overview.worktree_bytes,
            overview.project_files_bytes,
            overview.other_bytes,
        )
    };
    assert_eq!(measure(&default_copies), (100, 30, 20));
    assert_eq!(measure(&external_copies), (100, 50, 50));
    assert_eq!(measure(&nested_copies), (40, 60, 50));
    assert_eq!(measure(&profile.join("missing")), (100, 0, 50));
    assert_eq!(measure(&profile), (100, 50, 0));
}

#[test]
fn storage_cleanup_rechecks_archive_after_restore_from_another_directory_host() {
    let profile = tempfile::tempdir().unwrap();
    let repo = tempfile::tempdir().unwrap();
    let other_directory = tempfile::tempdir().unwrap();
    for args in [
        &["init", "--quiet", "--initial-branch=main"][..],
        &[
            "-c",
            "user.name=Ash Test",
            "-c",
            "user.email=ash@example.test",
            "commit",
            "--quiet",
            "--allow-empty",
            "-m",
            "initial",
        ],
    ] {
        let output = Command::new("git")
            .current_dir(repo.path())
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env(
                "GIT_CONFIG_GLOBAL",
                if cfg!(windows) { "NUL" } else { "/dev/null" },
            )
            .args(args)
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
    }
    let profile_runtime = Arc::new(crate::LocalProfileRuntime::open(profile.path()).unwrap());
    let open = |directory: &Path| {
        crate::open_app_server(
            crate::AppServerOptions::new(profile.path())
                .without_built_in_skills()
                .with_profile_runtime(Arc::clone(&profile_runtime))
                .with_dir_root(directory),
            ash_app_server_diff::compute,
        )
        .unwrap()
    };
    let storage_host = open(repo.path());
    let restore_host = open(other_directory.path());
    let thread = storage_host
        .start_thread(StartThreadRequest {
            kind: SessionKind::Code,
            execution_target: Some(SessionExecutionTarget::Local {
                root: repo.path().to_path_buf(),
            }),
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("storage-create").unwrap(),
            title: "Storage fixture".into(),
        })
        .unwrap();
    let connection = storage_host.product_host_connection();
    let cancellation = CancellationSource::new();
    let inventory = storage_host
        .storage_worktrees(&connection, &cancellation.token())
        .unwrap();
    assert_eq!(inventory["preferences"]["keepCount"], 15);
    assert_eq!(inventory["items"][0]["active"], true);
    assert!(inventory["items"][0]["cleanup"].is_null());
    let settings_request = |preferences| {
        serde_json::from_value(serde_json::json!({
            "commandId": "worktree-storage-settings",
            "expectedRevision": inventory["revision"],
            "preferences": preferences,
        }))
        .unwrap()
    };
    let mut settings = inventory["preferences"].clone();
    settings["root"] = serde_json::json!(profile.path().join("moved"));
    assert!(
        storage_host
            .configure_storage_worktrees(&connection, settings_request(settings))
            .is_err()
    );
    let mut settings = inventory["preferences"].clone();
    settings["keepCount"] = serde_json::json!(9);
    settings["confirmDelete"] = serde_json::json!(false);
    storage_host
        .configure_storage_worktrees(&connection, settings_request(settings))
        .unwrap();
    let updated = storage_host
        .storage_worktrees(&connection, &cancellation.token())
        .unwrap();
    assert_eq!(updated["preferences"]["keepCount"], 9);
    assert_eq!(updated["preferences"]["confirmDelete"], false);

    storage_host
        .agent_runtime()
        .archive_session(
            &thread.session_id,
            &CommandId::new("storage-archive").unwrap(),
            ThreadArchiveReason::Completed,
        )
        .unwrap();
    let overview = storage_host
        .storage_overview(
            &storage_host.product_host_connection(),
            Default::default(),
            &CancellationSource::new().token(),
        )
        .unwrap();
    let params: StorageWorktreeCleanupParams =
        serde_json::from_value(overview["worktrees"][0]["identity"].clone()).unwrap();
    let archived_inventory = storage_host
        .storage_worktrees(&connection, &cancellation.token())
        .unwrap();
    assert_eq!(archived_inventory["items"][0]["active"], false);
    assert_eq!(
        archived_inventory["items"][0]["cleanup"],
        overview["worktrees"][0]["identity"]
    );
    storage_host.validate_archived_worktree(&params).unwrap();

    // Restore between the pre-hook check and the protected removal phase.
    restore_host
        .agent_runtime()
        .restore_session(&thread.session_id)
        .unwrap();

    let runtime = storage_host.git_turn_changes.as_ref().unwrap();
    let refused = storage_host
        .remove_authorized_worktree(runtime, &params)
        .unwrap_err();
    assert_eq!(refused.message, AppServerErrorName::CommandConflict);
    assert!(Path::new(&params.checkout_root).is_dir());

    let mut settings = updated["preferences"].clone();
    settings["keepCount"] = serde_json::json!(1);
    storage_host
        .configure_storage_worktrees(
            &connection,
            serde_json::from_value(serde_json::json!({
                "commandId": "worktree-storage-quota",
                "expectedRevision": updated["revision"],
                "preferences": settings,
            }))
            .unwrap(),
        )
        .unwrap();
    storage_host
        .start_thread(StartThreadRequest {
            kind: SessionKind::Code,
            execution_target: Some(SessionExecutionTarget::Local {
                root: repo.path().to_path_buf(),
            }),
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("storage-create-active").unwrap(),
            title: "Active worktree".into(),
        })
        .unwrap();
    storage_host
        .agent_runtime()
        .archive_session(
            &thread.session_id,
            &CommandId::new("storage-archive-again").unwrap(),
            ThreadArchiveReason::Completed,
        )
        .unwrap();
    runtime.enforce_cleanup_policy().unwrap();
    assert!(!Path::new(&params.checkout_root).exists());
    assert!(
        storage_host
            .threads
            .read_session_catalog(&thread.session_id)
            .unwrap()
            .is_some()
    );
    let remaining = storage_host
        .storage_worktrees(&connection, &cancellation.token())
        .unwrap();
    assert_eq!(remaining["items"].as_array().unwrap().len(), 1);
    assert_eq!(remaining["items"][0]["title"], "Active worktree");
}

#[test]
fn worktree_root_change_cannot_overtake_checkout_creation() {
    let profile = tempfile::tempdir().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let server = crate::open_app_server(
        crate::AppServerOptions::new(profile.path())
            .without_built_in_skills()
            .with_dir_root(directory.path()),
        ash_app_server_diff::compute,
    )
    .unwrap();
    let connection = server.product_host_connection();
    let cancellation = CancellationSource::new();
    let inventory = server
        .storage_worktrees(&connection, &cancellation.token())
        .unwrap();
    let mut preferences = inventory["preferences"].clone();
    preferences["root"] = serde_json::json!(profile.path().join("moved"));
    let configure = || {
        server.configure_storage_worktrees(
            &connection,
            serde_json::from_value(serde_json::json!({
                "commandId": "switch-worktree-root",
                "expectedRevision": inventory["revision"],
                "preferences": preferences,
            }))
            .unwrap(),
        )
    };
    let checkout = worktree::WorktreeSettings::defaults(profile.path())
        .root
        .join("manual")
        .join("in-flight");
    let (leased, acquired) = std::sync::mpsc::channel();
    let (finish, resume) = std::sync::mpsc::channel();
    let dirs = server.dir_services.as_ref().unwrap();
    let creator = {
        let dirs = Arc::clone(dirs);
        let checkout = checkout.clone();
        std::thread::spawn(move || {
            let (_lease, _) = dirs.worktree_creation_preferences().unwrap();
            leased.send(()).unwrap();
            resume.recv().unwrap();
            std::fs::create_dir_all(checkout).unwrap();
        })
    };

    acquired.recv().unwrap();
    let during_creation = configure();
    finish.send(()).unwrap();
    creator.join().unwrap();
    assert!(
        during_creation.is_err(),
        "cannot switch roots while the old root is still empty"
    );
    assert!(
        configure().is_err(),
        "the completed checkout protects the old root"
    );

    std::fs::remove_dir(&checkout).unwrap();
    configure().unwrap();
    let updated = server
        .storage_worktrees(&connection, &cancellation.token())
        .unwrap();
    assert_eq!(updated["preferences"]["root"], preferences["root"]);
    assert!(
        dirs.worktree_creation_preferences().is_err(),
        "a host using the previous root must restart"
    );
}
