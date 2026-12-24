use super::AgentEnvironmentSource;
use super::RepositoryInspection;
use ash_agent_environment::HostEnvironment;
use ash_agent_environment::RepositoryEnvironment;
use ash_config::ConfigCommandRequest;
use ash_config::ConfigStore;
use ash_config::UserConfigCommand;
use ash_core::HarnessContextProvider;
use ash_core::HarnessContextRequest;
use ash_core::HarnessContextScope;
use ash_file_access::Dir;
use ash_file_access::Grant;
use ash_file_access::GrantSource;
use ash_file_access::Permission;
use ash_file_access::Permissions;
use ash_protocol::CommandId;
use std::path::Path;
use std::process::Command;
use std::sync::Arc;

fn git(root: &Path, args: &[&str]) -> String {
    let output = Command::new(ash_git::GitClient::system().executable().unwrap())
        .current_dir(root)
        .args([
            "-c",
            if cfg!(windows) {
                "core.hooksPath=NUL"
            } else {
                "core.hooksPath=/dev/null"
            },
            "-c",
            "commit.gpgsign=false",
            "-c",
            "user.name=Environment Test",
            "-c",
            "user.email=environment@example.invalid",
        ])
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn inspection_only_directory_open_and_environment_move_do_not_run_repository_helpers() {
    let profile = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    git(
        root.path(),
        &["init", "--quiet", "--initial-branch=environment-test"],
    );
    std::fs::write(root.path().join("tracked.txt"), "initial\n").unwrap();
    git(root.path(), &["add", "tracked.txt"]);
    git(
        root.path(),
        &["commit", "--quiet", "-m", "Environment baseline"],
    );
    git(
        root.path(),
        &[
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/main",
        ],
    );
    std::fs::write(root.path().join("tracked.txt"), "changed\n").unwrap();
    let marker = root.path().join(".git/environment-helper-ran");
    std::fs::write(
        root.path().join(".git/environment-helper"),
        "#!/bin/sh\nprintf invoked > .git/environment-helper-ran\nexit 1\n",
    )
    .unwrap();
    git(
        root.path(),
        &["config", "core.fsmonitor", "sh .git/environment-helper"],
    );
    let index = std::fs::read(root.path().join(".git/index")).unwrap();

    let state = ash_state::StateRuntime::open(profile.path()).unwrap();
    let config =
        ConfigStore::open_with_paths(state.database_path(), profile.path().join("config.toml"))
            .unwrap();
    let directory = Dir::open_local(root.path()).unwrap();
    let permissions = Permissions::new([Permission::InspectRepository]);
    assert!(!permissions.allows(Permission::ExecuteCommands));
    assert!(!permissions.allows(Permission::MutateRepository));
    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("inspect-environment").unwrap(),
            expected_revision: config.read_snapshot().unwrap().revision,
            command: UserConfigCommand::SetDirectoryGrant {
                dir: directory.id(),
                permissions,
                display_path: None,
            },
        })
        .unwrap();
    let runtime = Arc::new(
        crate::LocalProfileRuntime::open(profile.path())
            .await
            .unwrap(),
    );
    let server = crate::open_app_server(
        crate::AppServerOptions::new(profile.path())
            .with_profile_runtime(runtime)
            .with_user_config_dir_root(root.path())
            .without_built_in_skills(),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    assert_eq!(
        server
            .environment_runtime
            .read()
            .unwrap()
            .selected_grant
            .as_ref()
            .unwrap()
            .permissions(),
        &Permissions::new([Permission::InspectRepository])
    );
    let contributions = server
        .environment_runtime
        .read()
        .unwrap()
        ._dir_contributions
        .clone()
        .unwrap();
    let context = contributions
        .snapshot(&HarnessContextRequest {
            scope: HarnessContextScope::Environment,
            read_paths: &[],
        })
        .await
        .unwrap();
    assert_repository_facts(context.environment().unwrap().repository());
    assert!(
        !marker.exists(),
        "directory open executed a repository helper"
    );

    let moved = contributions
        .environment_for_directory(directory.canonical_path(), RepositoryInspection::Allowed)
        .await
        .unwrap()
        .snapshot([directory.canonical_path().to_path_buf()])
        .await
        .unwrap();
    assert_repository_facts(moved.repository());
    assert!(
        !marker.exists(),
        "environment move executed a repository helper"
    );
    assert_eq!(
        std::fs::read(root.path().join(".git/index")).unwrap(),
        index
    );
}

fn assert_repository_facts(repository: &RepositoryEnvironment) {
    let RepositoryEnvironment::Git {
        branch,
        main_branch,
        status,
        recent_commits,
    } = repository
    else {
        panic!("repository context was omitted");
    };
    assert_eq!(branch.as_deref(), Some("environment-test"));
    assert_eq!(main_branch.as_deref(), Some("main"));
    assert!(status.contains("M tracked.txt"), "{status}");
    assert!(
        recent_commits.contains("Environment baseline"),
        "{recent_commits}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn environment_capture_preserves_unborn_detached_and_plain_directories() {
    let root = tempfile::tempdir().unwrap();
    let capture = async || {
        AgentEnvironmentSource::capture(root.path(), RepositoryInspection::Allowed)
            .await
            .unwrap()
            .repository()
            .await
            .unwrap()
    };
    assert_eq!(capture().await, RepositoryEnvironment::NotDetected);
    git(
        root.path(),
        &["init", "--quiet", "--initial-branch=environment-test"],
    );
    assert_eq!(
        capture().await,
        RepositoryEnvironment::git(
            Some("environment-test".into()),
            Some("environment-test".into()),
            "(clean)".into(),
            "(none)".into(),
        )
        .unwrap()
    );
    git(
        root.path(),
        &["commit", "--quiet", "--allow-empty", "-m", "Initial"],
    );
    git(root.path(), &["checkout", "--quiet", "--detach"]);
    let RepositoryEnvironment::Git {
        branch,
        main_branch,
        status,
        recent_commits,
    } = capture().await
    else {
        panic!("detached repository was omitted");
    };
    assert!(branch.is_none());
    assert!(main_branch.is_none());
    assert_eq!(status, "(clean)");
    assert!(recent_commits.contains("Initial"));
    assert_eq!(
        AgentEnvironmentSource::capture(root.path(), RepositoryInspection::Omit)
            .await
            .unwrap()
            .repository()
            .await
            .unwrap(),
        RepositoryEnvironment::NotDetected
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn directory_projections_reuse_installation_checks_without_reusing_repository_facts() {
    let source_dir = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    git(
        source_dir.path(),
        &["init", "--quiet", "--initial-branch=source"],
    );
    let (source, initial) = crate::git_service::observe_request(async {
        AgentEnvironmentSource::capture(source_dir.path(), RepositoryInspection::Allowed)
            .await
            .unwrap()
    })
    .await;
    assert_eq!(
        initial
            .records
            .iter()
            .filter(|record| matches!(record.kind, ash_git::GitProcessKind::Version))
            .count(),
        1
    );
    let mut source = source;
    source.host = HostEnvironment::new(
        source_dir.path().to_path_buf(),
        "host-platform".into(),
        "host-version".into(),
        "host-shell".into(),
    )
    .unwrap();
    git(
        target.path(),
        &["init", "--quiet", "--initial-branch=projection"],
    );
    std::fs::write(target.path().join("first.txt"), "first\n").unwrap();
    let (projected, reads) = crate::git_service::observe_request(async {
        source
            .for_directory(target.path(), RepositoryInspection::Allowed)
            .await
            .unwrap()
    })
    .await;
    assert!(
        !reads
            .records
            .iter()
            .any(|record| matches!(record.kind, ash_git::GitProcessKind::Version))
    );
    assert!(
        reads
            .records
            .iter()
            .any(|record| matches!(record.kind, ash_git::GitProcessKind::RevParse))
    );
    assert_eq!(projected.host.cwd(), target.path());
    assert_eq!(projected.host.platform(), "host-platform");
    assert_eq!(projected.host.os_version(), "host-version");
    assert_eq!(projected.host.shell(), "host-shell");
    assert!(
        matches!(projected.repository().await.unwrap(), RepositoryEnvironment::Git { branch, status, .. } if branch.as_deref() == Some("projection") && status.contains("first.txt"))
    );
    git(
        target.path(),
        &["symbolic-ref", "HEAD", "refs/heads/updated"],
    );
    std::fs::write(target.path().join("second.txt"), "second\n").unwrap();
    let refreshed = projected
        .for_directory(target.path(), RepositoryInspection::Allowed)
        .await
        .unwrap();
    assert!(
        matches!(refreshed.repository().await.unwrap(), RepositoryEnvironment::Git { branch, status, .. } if branch.as_deref() == Some("updated") && status.contains("second.txt"))
    );
    assert!(
        matches!(source.repository().await.unwrap(), RepositoryEnvironment::Git { branch, .. } if branch.as_deref() == Some("source"))
    );
    let (omitted, reads) = crate::git_service::observe_request(async {
        refreshed
            .for_directory(source_dir.path(), RepositoryInspection::Omit)
            .await
            .unwrap()
    })
    .await;
    assert!(reads.records.is_empty());
    assert_eq!(
        omitted.repository().await.unwrap(),
        RepositoryEnvironment::NotDetected
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn workspace_repository_context_is_captured_on_first_use_and_revoked_with_its_grant() {
    let root = tempfile::tempdir().unwrap();
    let dir = Dir::open_local(root.path()).unwrap();
    let grant = Grant::for_environment(
        dir.clone(),
        GrantSource::ExplicitUser,
        Permissions::new([Permission::InspectRepository]),
    );
    let mut source = AgentEnvironmentSource::capture(
        dir.canonical_path(),
        RepositoryInspection::OnSnapshot(grant.authorize(Permission::InspectRepository).unwrap()),
    )
    .await
    .unwrap();

    git(
        root.path(),
        &["init", "--quiet", "--initial-branch=on-demand"],
    );
    let repository = source.repository().await.unwrap();
    assert!(matches!(
        &repository,
        RepositoryEnvironment::Git { branch, .. } if branch.as_deref() == Some("on-demand")
    ));
    assert_eq!(source.clone().repository().await.unwrap(), repository);

    grant.revoke();
    assert_eq!(
        source.repository().await.unwrap(),
        RepositoryEnvironment::NotDetected
    );
    git(
        root.path(),
        &["symbolic-ref", "HEAD", "refs/heads/new-grant"],
    );
    let replacement = Grant::for_environment(
        dir,
        GrantSource::ExplicitUser,
        Permissions::new([Permission::InspectRepository]),
    );
    source.replace_repository_grant(&replacement);
    assert!(matches!(
        source.repository().await.unwrap(),
        RepositoryEnvironment::Git { branch, .. } if branch.as_deref() == Some("new-grant")
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn environment_capture_omits_content_queries_that_can_start_repository_programs() {
    let root = tempfile::tempdir().unwrap();
    git(root.path(), &["init", "--quiet", "--initial-branch=main"]);
    std::fs::write(root.path().join("tracked.txt"), "initial\n").unwrap();
    git(root.path(), &["add", "tracked.txt"]);
    git(root.path(), &["commit", "--quiet", "-m", "Initial"]);
    std::fs::write(root.path().join("tracked.txt"), "modified contents\n").unwrap();
    std::fs::write(
        root.path().join(".gitattributes"),
        "tracked.txt filter=environment\n",
    )
    .unwrap();
    std::fs::write(
        root.path().join(".git/content-helper"),
        "#!/bin/sh\nprintf invoked > .git/content-helper-ran\ncat\n",
    )
    .unwrap();
    git(
        root.path(),
        &[
            "config",
            "filter.environment.clean",
            "sh .git/content-helper",
        ],
    );
    let capture = async || {
        AgentEnvironmentSource::capture(root.path(), RepositoryInspection::Allowed)
            .await
            .unwrap()
            .repository()
            .await
            .unwrap()
    };
    let RepositoryEnvironment::Git {
        branch,
        status,
        recent_commits,
        ..
    } = capture().await
    else {
        panic!("repository metadata was omitted");
    };
    assert_eq!(branch.as_deref(), Some("main"));
    assert_eq!(status, "(none)");
    assert!(recent_commits.contains("Initial"));
    assert!(!root.path().join(".git/content-helper-ran").exists());

    // A partial clone must not fetch objects merely to supply optional context.
    git(root.path(), &["config", "remote.origin.promisor", "true"]);
    let RepositoryEnvironment::Git {
        branch,
        status,
        recent_commits,
        ..
    } = capture().await
    else {
        panic!("repository metadata was omitted");
    };
    assert_eq!(branch.as_deref(), Some("main"));
    assert_eq!(status, "(none)");
    assert_eq!(recent_commits, "(none)");
    assert!(!root.path().join(".git/content-helper-ran").exists());
}
