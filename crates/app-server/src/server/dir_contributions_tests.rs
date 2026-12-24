use super::*;
use crate::server::fs_watcher::DirFileChangeSink;
use ash_file_access::Authorization;
use ash_file_access::Dir;
use ash_file_access::Grant;
use ash_file_access::GrantSource;
use ash_home::AshHome;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_protocol::TurnId;
use ash_utils_absolute_path::AbsolutePathBuf;
use std::fs;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use tempfile::TempDir;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn instruction_permission_does_not_authorize_repository_environment_capture() {
    let root = TempDir::new().unwrap();
    assert!(
        std::process::Command::new("git")
            .args(["init", "--quiet", "--initial-branch", "private-branch"])
            .current_dir(root.path())
            .status()
            .unwrap()
            .success()
    );
    fs::write(root.path().join("AGENTS.md"), "Allowed instruction.").unwrap();
    let contributions = DirContributions::discover(
        root.path(),
        Arc::new(DirGrants::default()),
        Some(load_instructions_authorization(root.path())),
        None,
        RepositoryInspection::Omit,
    )
    .await
    .unwrap();
    let snapshot =
        instruction_snapshot(contributions.as_ref(), "instruction-only-environment").await;
    assert!(
        snapshot
            .instructions()
            .directory_instructions()
            .unwrap()
            .contains("Allowed instruction.")
    );
    let environment = snapshot.environment().unwrap();
    assert_eq!(
        environment.repository(),
        &ash_agent_environment::RepositoryEnvironment::NotDetected
    );
    assert!(!environment.render().contains("private-branch"));
    assert_eq!(
        dunce::canonicalize(environment.host().cwd()).unwrap(),
        dunce::canonicalize(root.path()).unwrap()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn draft_instruction_sources_exclude_other_sessions_and_revoked_environment_grants() {
    let root = TempDir::new().unwrap();
    let extra = TempDir::new().unwrap();
    write_instruction(root.path(), "root", "on-demand", "Root rule");
    write_instruction(extra.path(), "extra", "on-demand", "Private Session rule");
    let grant = Grant::for_environment(
        Dir::open_local(root.path()).unwrap(),
        GrantSource::HostConfiguration,
        ash_file_access::Permissions::new([ash_file_access::Permission::LoadInstructions]),
    );
    let authorization = grant
        .authorize(ash_file_access::Permission::LoadInstructions)
        .unwrap();
    let contributions = DirContributions::discover(
        root.path(),
        Arc::new(crate::dir_grants::DirGrants::default()),
        Some(authorization),
        None,
        RepositoryInspection::Allowed,
    )
    .await
    .unwrap();
    let session = SessionId::new("other-session").unwrap();
    let session_grant = Grant::for_session_tree(
        session.clone(),
        Dir::open_local(extra.path()).unwrap(),
        GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([ash_file_access::Permission::LoadInstructions]),
    );
    contributions.reconcile_session(
        &session,
        vec![
            session_grant
                .authorize(ash_file_access::Permission::LoadInstructions)
                .unwrap(),
        ],
    );
    assert_eq!(contributions.directory_instruction_sources(None).len(), 1);
    assert_eq!(
        contributions
            .directory_instruction_sources(Some(&session))
            .len(),
        2
    );
    grant.revoke();
    assert!(contributions.directory_instruction_sources(None).is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn global_instructions_are_injected_but_other_load_policies_are_not() {
    let dir = TempDir::new().unwrap();
    write_instruction(
        dir.path(),
        "global",
        "global",
        "Always use the project formatter.",
    );
    write_instruction(
        dir.path(),
        "rust-files",
        "contextual\npatterns:\n  - '**/*.rs'",
        "Use Rust-specific review guidance.",
    );
    fs::write(
        dir.path().join("AGENTS.md"),
        "Shared root instructions must be injected.",
    )
    .unwrap();

    let customizations = customizations(dir.path()).await;
    let harness = instruction_snapshot(customizations.as_ref(), "session-global").await;

    assert_eq!(customizations.instruction_snapshot().entries().len(), 2);
    let injected = harness.instructions().directory_instructions().unwrap();
    assert!(harness.instructions().system_body().is_empty());
    assert!(injected.contains("Always use the project formatter."));
    assert!(!injected.contains("Rust-specific review guidance."));
    assert!(injected.contains("Shared root instructions"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn user_instructions_are_present_with_authorized_directory_instructions() {
    let home_root = TempDir::new().unwrap();
    let dir = TempDir::new().unwrap();
    fs::create_dir(home_root.path().join("instructions")).unwrap();
    fs::write(
        home_root.path().join("instructions/user.md"),
        "---\nname: user\nload: global\n---\n\nUser guidance.\n",
    )
    .unwrap();
    fs::write(
        home_root.path().join("AGENTS.md"),
        "Personal shared guidance.",
    )
    .unwrap();
    fs::write(home_root.path().join("ASH.md"), "Personal Ash guidance.").unwrap();
    fs::write(dir.path().join("AGENTS.md"), "Workspace shared guidance.").unwrap();
    fs::write(dir.path().join("ASH.md"), "Workspace Ash guidance.").unwrap();
    write_instruction(dir.path(), "global", "global", "Directory guidance.");
    let home = Arc::new(AshHome::new(
        AbsolutePathBuf::from_absolute(home_root.path()).unwrap(),
    ));
    let contributions = DirContributions::discover(
        dir.path(),
        Arc::new(crate::dir_grants::DirGrants::default()),
        Some(load_instructions_authorization(dir.path())),
        Some(home),
        RepositoryInspection::Allowed,
    )
    .await
    .unwrap();

    let harness = instruction_snapshot(contributions.as_ref(), "session-home").await;
    let user = harness.instructions().user_instructions().unwrap();
    let directory = harness.instructions().directory_instructions().unwrap();
    assert!(user.find("Personal shared guidance.") < user.find("Personal Ash guidance."));
    assert!(user.find("Personal Ash guidance.") < user.find("User guidance."));
    assert!(
        directory.find("Workspace shared guidance.") < directory.find("Workspace Ash guidance.")
    );
    assert!(directory.find("Workspace Ash guidance.") < directory.find("Directory guidance."));
    assert_eq!(user.matches("Personal shared guidance.").count(), 1);
    assert_eq!(directory.matches("Workspace shared guidance.").count(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn contextual_instructions_match_only_confirmed_files_in_their_scope() {
    let home_root = TempDir::new().unwrap();
    let dir = TempDir::new().unwrap();
    let unrelated = TempDir::new().unwrap();
    fs::create_dir(home_root.path().join("instructions")).unwrap();
    fs::create_dir(dir.path().join("src")).unwrap();
    fs::create_dir(unrelated.path().join("src")).unwrap();
    let selected = dir.path().join("src/lib.rs");
    let outside = unrelated.path().join("src/lib.rs");
    fs::write(&selected, "").unwrap();
    fs::write(&outside, "").unwrap();
    fs::write(dir.path().join("src/AGENTS.md"), "Nested shared rule.").unwrap();
    fs::write(
        home_root.path().join("instructions/user-rust.md"),
        "---\nname: user-rust\nload: contextual\npatterns:\n  - '**/*.rs'\n---\n\nUser Rust rule.\n",
    )
    .unwrap();
    write_instruction(
        dir.path(),
        "workspace-rust",
        "contextual\npatterns:\n  - '**/*.rs'",
        "Workspace Rust rule.",
    );
    write_instruction(dir.path(), "manual", "on-demand", "Manual rule.");
    let home = Arc::new(AshHome::new(
        AbsolutePathBuf::from_absolute(home_root.path()).unwrap(),
    ));
    let contributions = DirContributions::discover(
        dir.path(),
        Arc::new(crate::dir_grants::DirGrants::default()),
        Some(load_instructions_authorization(dir.path())),
        Some(home),
        RepositoryInspection::Allowed,
    )
    .await
    .unwrap();

    let none = instruction_snapshot_with_paths(contributions.as_ref(), "session-match", &[]).await;
    assert!(
        !none
            .instructions()
            .user_instructions()
            .unwrap()
            .contains("User Rust rule.")
    );
    assert!(
        !none
            .instructions()
            .directory_instructions()
            .unwrap()
            .contains("Workspace Rust rule.")
    );

    let outside =
        instruction_snapshot_with_paths(contributions.as_ref(), "session-match", &[outside]).await;
    assert!(
        !outside
            .instructions()
            .user_instructions()
            .unwrap()
            .contains("User Rust rule.")
    );
    assert!(
        !outside
            .instructions()
            .directory_instructions()
            .unwrap()
            .contains("Workspace Rust rule.")
    );

    let matched =
        instruction_snapshot_with_paths(contributions.as_ref(), "session-match", &[selected]).await;
    assert!(
        matched
            .instructions()
            .user_instructions()
            .unwrap()
            .contains("User Rust rule.")
    );
    let directory = matched.instructions().directory_instructions().unwrap();
    assert!(directory.contains("Workspace Rust rule."));
    assert!(directory.contains("Nested shared rule."));
    assert!(!directory.contains("Manual rule."));
    assert_eq!(
        contributions
            .instruction_snapshots_for(&SessionId::new("session-match").unwrap())
            .len(),
        2
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn root_agent_can_explicitly_reference_on_demand_user_instruction() {
    let home_root = TempDir::new().unwrap();
    let dir = TempDir::new().unwrap();
    fs::create_dir(home_root.path().join("instructions")).unwrap();
    fs::write(
        home_root.path().join("instructions/review-policy.md"),
        "---\nname: review-policy\nload: on-demand\n---\n\nReview the changed behavior.\n",
    )
    .unwrap();
    fs::create_dir_all(dir.path().join(".ash/agents")).unwrap();
    let agent_file = dir.path().join(".ash/agents/reviewer.md");
    fs::write(
        &agent_file,
        "---\nname: reviewer\ndescription: Reviews changes\ninstructions:\n  - review-policy\n---\n\nReview only actionable issues.\n",
    )
    .unwrap();
    let home = Arc::new(AshHome::new(
        AbsolutePathBuf::from_absolute(home_root.path()).unwrap(),
    ));
    let contributions = DirContributions::discover(
        dir.path(),
        Arc::new(crate::dir_grants::DirGrants::default()),
        Some(load_instructions_authorization(dir.path())),
        Some(home),
        RepositoryInspection::Allowed,
    )
    .await
    .unwrap();
    let roles = contributions.agent_snapshot();
    let id = match roles.entries()[0].source() {
        agent_roles::AgentRoleSource::Directory { id } => id.clone(),
        agent_roles::AgentRoleSource::BuiltIn | agent_roles::AgentRoleSource::User => {
            unreachable!()
        }
    };
    let selected = agent::resolve_configured_agent(
        &ash_protocol::AgentRoleSelection::Exact {
            source: ash_protocol::AgentRoleSource::Directory { id },
            name: "reviewer".into(),
        },
        None,
        Default::default(),
        &[roles],
        &contributions.instruction_snapshots(),
        None,
        &ash_models_manager::ModelInstructionCatalog::built_in(),
        agent::AgentLaunch::Session,
    )
    .unwrap()
    .unwrap();
    assert!(
        selected
            .role
            .unwrap()
            .instructions
            .contains("Review the changed behavior.")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cwd_without_load_instructions_does_not_load_contributions() {
    let dir = TempDir::new().unwrap();
    write_instruction(dir.path(), "global", "global", "Must not be loaded.");
    fs::write(
        dir.path().join("AGENTS.md"),
        "Shared rule must not be loaded.",
    )
    .unwrap();
    write_agent(
        dir.path(),
        "reviewer",
        "Reviews code",
        "Must not be loaded.",
    );

    let contributions = DirContributions::discover(
        dir.path(),
        Arc::new(crate::dir_grants::DirGrants::default()),
        None,
        None,
        RepositoryInspection::Allowed,
    )
    .await
    .unwrap();

    assert!(contributions.instruction_snapshot().entries().is_empty());
    assert!(contributions.agent_snapshot().entries().is_empty());
    assert!(
        instruction_snapshot(contributions.as_ref(), "session-without-authorization")
            .await
            .instructions()
            .directory_instructions()
            .is_none()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn file_changes_refresh_instruction_and_agent_snapshots() {
    let dir = TempDir::new().unwrap();
    write_instruction(dir.path(), "global", "global", "First version.");
    write_agent(dir.path(), "reviewer", "Reviews code", "Review carefully.");
    let customizations = customizations(dir.path()).await;
    let instruction_generation = customizations.instruction_snapshot().generation();
    let agent_generation = customizations.agent_snapshot().generation();

    write_instruction(dir.path(), "global", "global", "Second version.");
    fs::write(dir.path().join("AGENTS.md"), "Shared refresh.").unwrap();
    fs::write(dir.path().join("ASH.md"), "Ash refresh.").unwrap();
    write_agent(
        dir.path(),
        "reviewer",
        "Reviews code and tests",
        "Review carefully.",
    );
    customizations.files_changed(&FsChanged::PathsChanged {
        dir_id: None,
        paths: vec![
            PathBuf::from(".ash/instructions/global.md"),
            PathBuf::from("AGENTS.md"),
            PathBuf::from("ASH.md"),
            PathBuf::from(".ash/agents/reviewer.md"),
        ],
    });

    assert!(customizations.instruction_snapshot().generation() > instruction_generation);
    assert!(customizations.agent_snapshot().generation() > agent_generation);
    assert!(
        instruction_snapshot(customizations.as_ref(), "session-refresh")
            .await
            .instructions()
            .directory_instructions()
            .unwrap()
            .contains("Second version.")
    );
    let content = instruction_snapshot(customizations.as_ref(), "session-refresh")
        .await
        .instructions()
        .directory_instructions()
        .unwrap()
        .to_owned();
    assert!(content.contains("Shared refresh."));
    assert!(content.contains("Ash refresh."));
    assert_eq!(
        customizations.agent_snapshot().entries()[0].description(),
        "Reviews code and tests"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dirs_are_rendered_only_for_the_matching_session() {
    let cwd = TempDir::new().unwrap();
    let dir = TempDir::new().unwrap();
    let access = Arc::new(crate::dir_grants::DirGrants::default());
    let first = SessionId::new("session-with-dir").unwrap();
    let second = SessionId::new("session-without-dir").unwrap();
    let authorization = Grant::for_session_tree(
        first.clone(),
        Dir::open_local(dir.path()).unwrap(),
        GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([ash_file_access::Permission::ReadFiles]),
    );
    access.add_dir(first.clone(), authorization).unwrap();
    let customizations = DirContributions::discover(
        cwd.path(),
        Arc::clone(&access),
        None,
        None,
        RepositoryInspection::Allowed,
    )
    .await
    .unwrap();

    let first_environment = instruction_snapshot(customizations.as_ref(), first.as_str())
        .await
        .environment()
        .unwrap()
        .render();
    let second_snapshot = instruction_snapshot(customizations.as_ref(), second.as_str()).await;

    let dir_path = dunce::canonicalize(dir.path())
        .unwrap()
        .display()
        .to_string();
    assert!(first_environment.contains(&dir_path));
    assert!(first_environment.contains("<dirs>"));
    assert!(first_environment.contains("do not grant file or command permissions"));
    assert!(first_environment.contains("Relative paths resolve from cwd"));
    assert!(
        !second_snapshot
            .environment()
            .unwrap()
            .render()
            .contains(&dir_path)
    );

    access.clear_session(&first);
    assert!(
        !instruction_snapshot(customizations.as_ref(), first.as_str())
            .await
            .environment()
            .unwrap()
            .render()
            .contains(&dir_path)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn directory_copy_environment_excludes_the_repository_holding_the_profile() {
    let source = TempDir::new().unwrap();
    let outer = TempDir::new().unwrap();
    assert!(
        std::process::Command::new("git")
            .args(["init", "--quiet", "--initial-branch", "outer"])
            .current_dir(outer.path())
            .status()
            .unwrap()
            .success()
    );
    fs::write(outer.path().join("unrelated-change.txt"), "outside").unwrap();
    let copy = outer.path().join("profile/worktrees/copy/dir");
    fs::create_dir_all(&copy).unwrap();
    let dir = Dir::open_local(&copy).unwrap();
    let thread = ThreadId::new("dir-contributions-thread").unwrap();
    let grants = Arc::new(DirGrants::default());
    let contributions = DirContributions::discover(
        source.path(),
        Arc::clone(&grants),
        Some(load_instructions_authorization(source.path())),
        None,
        RepositoryInspection::Allowed,
    )
    .await
    .unwrap();
    let snapshot = async || instruction_snapshot(&contributions, "copy-session").await;
    grants.bind_managed_thread_dir(thread.clone(), dir.clone(), ManagedDirKind::Directory);
    let context = snapshot().await;
    let environment = context.environment().unwrap();
    assert_eq!(environment.host().cwd(), dir.canonical_path());
    assert_eq!(
        environment.repository(),
        &ash_agent_environment::RepositoryEnvironment::NotDetected
    );
    assert!(!environment.render().contains("unrelated-change.txt"));

    // A selected subdirectory of a real worktree still needs the containing repository.
    grants.bind_managed_thread_dir(thread, dir, ManagedDirKind::Git);
    assert!(
        snapshot()
            .await
            .environment()
            .unwrap()
            .render()
            .contains("unrelated-change.txt")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn thread_environment_matches_execution_authority_without_changing_session_roots() {
    let source = TempDir::new().unwrap();
    let managed = TempDir::new().unwrap();
    let extra = TempDir::new().unwrap();
    for (path, branch) in [
        (source.path(), "source-main"),
        (managed.path(), "managed-root"),
    ] {
        assert!(
            std::process::Command::new("git")
                .args(["init", "--quiet", "--initial-branch", branch])
                .current_dir(path)
                .status()
                .unwrap()
                .success()
        );
    }
    fs::write(
        source.path().join("AGENTS.md"),
        "Source-owned instructions.",
    )
    .unwrap();
    fs::write(
        managed.path().join("AGENTS.md"),
        "Checkout-owned instructions.",
    )
    .unwrap();
    fs::write(managed.path().join("managed-only.txt"), "Managed contents.").unwrap();
    fs::write(extra.path().join("AGENTS.md"), "Other folder instructions.").unwrap();
    let session = SessionId::new("thread-environment-session").unwrap();
    let thread = ThreadId::new("thread-environment-root").unwrap();
    let grants = Arc::new(DirGrants::default());
    let extra_dir = Dir::open_local(extra.path()).unwrap();
    grants
        .add_dir(
            session.clone(),
            Grant::for_session_tree(
                session.clone(),
                extra_dir.clone(),
                GrantSource::ExplicitUser,
                ash_file_access::Permissions::new([ash_file_access::Permission::InspectRepository]),
            ),
        )
        .unwrap();
    let managed_dir = Dir::open_local(managed.path()).unwrap();
    grants.bind_thread_dir(thread.clone(), managed_dir.clone());
    let contributions = DirContributions::discover(
        Dir::open_local(source.path()).unwrap().canonical_path(),
        grants,
        Some(load_instructions_authorization(source.path())),
        None,
        RepositoryInspection::Allowed,
    )
    .await
    .unwrap();
    let turn_id = TurnId::new("thread-environment-turn").unwrap();
    let snapshot = HarnessContextProvider::snapshot(
        contributions.as_ref(),
        &HarnessContextRequest {
            scope: ash_core::HarnessContextScope::Turn {
                session_id: &session,
                thread_id: &thread,
                turn_id: &turn_id,
            },
            read_paths: &[],
        },
    )
    .await
    .unwrap();
    let environment = snapshot.environment().unwrap();
    assert_eq!(environment.host().cwd(), managed_dir.canonical_path());
    let expected = ash_agent_environment::Dirs::new([
        extra_dir.canonical_path().to_path_buf(),
        managed_dir.canonical_path().to_path_buf(),
    ])
    .unwrap();
    assert_eq!(environment.dirs(), &expected);
    let rendered = environment.render();
    assert!(rendered.contains("<git_branch>managed-root</git_branch>"));
    assert!(rendered.contains("managed-only.txt"));
    assert!(!rendered.contains("<git_branch>source-main</git_branch>"));
    let instructions = snapshot.instructions().directory_instructions().unwrap();
    assert!(instructions.contains("Checkout-owned instructions."));
    assert!(!instructions.contains("Source-owned instructions."));
    assert!(!instructions.contains("Other folder instructions."));
    assert_eq!(
        contributions.workspace_environment().cwd(),
        Dir::open_local(source.path()).unwrap().canonical_path()
    );
    let thread_snapshot = HarnessContextProvider::snapshot(
        contributions.as_ref(),
        &HarnessContextRequest {
            scope: ash_core::HarnessContextScope::Thread {
                session_id: &session,
                thread_id: &thread,
            },
            read_paths: &[],
        },
    )
    .await
    .unwrap();
    assert_eq!(
        thread_snapshot.environment().unwrap().host().cwd(),
        managed_dir.canonical_path()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn thread_environment_preserves_child_isolation_rebinding_and_snapshot_lifetime() {
    let source = TempDir::new().unwrap();
    let parent_root = TempDir::new().unwrap();
    let child_root = TempDir::new().unwrap();
    let next_root = TempDir::new().unwrap();
    let session = SessionId::new("thread-environment-family").unwrap();
    let parent = ThreadId::new("thread-environment-parent").unwrap();
    let child = ThreadId::new("thread-environment-child").unwrap();
    let grants = Arc::new(DirGrants::default());
    let parent_dir = Dir::open_local(parent_root.path()).unwrap();
    let child_dir = Dir::open_local(child_root.path()).unwrap();
    let next_dir = Dir::open_local(next_root.path()).unwrap();
    grants.bind_thread_dir(parent.clone(), parent_dir.clone());
    grants.bind_thread_dir(child.clone(), child_dir.clone());
    let contributions = DirContributions::discover(
        Dir::open_local(source.path()).unwrap().canonical_path(),
        Arc::clone(&grants),
        None,
        None,
        RepositoryInspection::Allowed,
    )
    .await
    .unwrap();
    let turn = TurnId::new("thread-environment-family-turn").unwrap();
    let snapshot = async |thread| {
        HarnessContextProvider::snapshot(
            contributions.as_ref(),
            &HarnessContextRequest {
                scope: ash_core::HarnessContextScope::Turn {
                    session_id: &session,
                    thread_id: thread,
                    turn_id: &turn,
                },
                read_paths: &[],
            },
        )
        .await
        .unwrap()
    };
    let previous = snapshot(&parent).await;
    assert_eq!(
        previous.environment().unwrap().host().cwd(),
        parent_dir.canonical_path()
    );
    assert_eq!(
        snapshot(&child).await.environment().unwrap().host().cwd(),
        child_dir.canonical_path()
    );
    grants.bind_thread_dir(parent.clone(), next_dir.clone());
    assert_eq!(
        snapshot(&parent).await.environment().unwrap().host().cwd(),
        next_dir.canonical_path()
    );
    assert_eq!(
        snapshot(&child).await.environment().unwrap().host().cwd(),
        child_dir.canonical_path()
    );
    assert_eq!(
        previous.environment().unwrap().host().cwd(),
        parent_dir.canonical_path()
    );
    grants.bind_thread_dir(parent.clone(), parent_dir.clone());
    assert_eq!(
        snapshot(&parent).await.environment().unwrap().host().cwd(),
        parent_dir.canonical_path()
    );
    grants.unbind_thread_dir(&parent);
    assert_eq!(
        snapshot(&parent).await.environment().unwrap().host().cwd(),
        Dir::open_local(source.path()).unwrap().canonical_path()
    );
    assert_eq!(
        snapshot(&child).await.environment().unwrap().host().cwd(),
        child_dir.canonical_path()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn thread_environment_without_binding_keeps_session_move_and_inspection_permissions() {
    let source = TempDir::new().unwrap();
    let selected = TempDir::new().unwrap();
    assert!(
        std::process::Command::new("git")
            .args([
                "init",
                "--quiet",
                "--initial-branch",
                "private-session-branch"
            ])
            .current_dir(selected.path())
            .status()
            .unwrap()
            .success()
    );
    let session = SessionId::new("thread-environment-moved-session").unwrap();
    let other = SessionId::new("thread-environment-other-session").unwrap();
    let thread = ThreadId::new("thread-environment-without-binding").unwrap();
    let contributions = DirContributions::discover(
        Dir::open_local(source.path()).unwrap().canonical_path(),
        Arc::new(DirGrants::default()),
        None,
        None,
        RepositoryInspection::Allowed,
    )
    .await
    .unwrap();
    let environment = contributions
        .environment_for_directory(
            Dir::open_local(selected.path()).unwrap().canonical_path(),
            RepositoryInspection::Omit,
        )
        .await
        .unwrap();
    contributions.move_session(session.clone(), environment);
    let snapshot = async |session| {
        HarnessContextProvider::snapshot(
            contributions.as_ref(),
            &HarnessContextRequest {
                scope: ash_core::HarnessContextScope::Thread {
                    session_id: session,
                    thread_id: &thread,
                },
                read_paths: &[],
            },
        )
        .await
        .unwrap()
    };
    let moved = snapshot(&session).await;
    let environment = moved.environment().unwrap();
    assert_eq!(
        environment.host().cwd(),
        Dir::open_local(selected.path()).unwrap().canonical_path()
    );
    assert_eq!(
        environment.dirs().as_slice(),
        &[AbsolutePathBuf::from_absolute(environment.host().cwd()).unwrap()]
    );
    assert!(!environment.render().contains("private-session-branch"));
    assert!(
        environment
            .render()
            .contains("<is_git_repo>false</is_git_repo>")
    );
    assert_eq!(
        snapshot(&other).await.environment().unwrap().host().cwd(),
        Dir::open_local(source.path()).unwrap().canonical_path()
    );
    let global = HarnessContextProvider::snapshot(
        contributions.as_ref(),
        &HarnessContextRequest {
            scope: ash_core::HarnessContextScope::Environment,
            read_paths: &[],
        },
    )
    .await
    .unwrap();
    assert_eq!(
        global.environment().unwrap().host().cwd(),
        Dir::open_local(source.path()).unwrap().canonical_path()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn authorized_dir_contributions_are_session_scoped_refreshable_and_revocable() {
    let cwd = TempDir::new().unwrap();
    let dir = TempDir::new().unwrap();
    write_instruction(dir.path(), "extra", "global", "Directory guidance.");
    write_agent(
        dir.path(),
        "extra-reviewer",
        "Reviews directory files",
        "Review the directory.",
    );
    let access = Arc::new(crate::dir_grants::DirGrants::default());
    let first = SessionId::new("session-with-dir-contributions").unwrap();
    let second = SessionId::new("session-without-dir-contributions").unwrap();
    let root = Dir::open_local(dir.path()).unwrap();
    access
        .add_dir(
            first.clone(),
            Grant::for_session_tree(
                first.clone(),
                root.clone(),
                GrantSource::ExplicitUser,
                ash_file_access::Permissions::new([
                    ash_file_access::Permission::ReadFiles,
                    ash_file_access::Permission::LoadInstructions,
                ]),
            ),
        )
        .unwrap();
    let customizations = DirContributions::discover(
        cwd.path(),
        Arc::clone(&access),
        None,
        None,
        RepositoryInspection::Allowed,
    )
    .await
    .unwrap();
    let authorizations = access
        .snapshot_for(&first, ash_file_access::Permission::LoadInstructions)
        .unwrap()
        .unwrap()
        .authorizations()
        .to_vec();
    customizations.reconcile_session(&first, authorizations);

    assert!(
        instruction_snapshot(customizations.as_ref(), first.as_str())
            .await
            .instructions()
            .directory_instructions()
            .unwrap()
            .contains("Directory guidance.")
    );
    assert!(
        instruction_snapshot(customizations.as_ref(), second.as_str())
            .await
            .instructions()
            .directory_instructions()
            .is_none()
    );
    assert_eq!(customizations.agent_snapshots_for(&first).len(), 1);
    assert!(customizations.agent_snapshots_for(&second).is_empty());

    write_instruction(
        dir.path(),
        "extra",
        "global",
        "Refreshed directory guidance.",
    );
    customizations.dir_files_changed(
        &first,
        root.canonical_path(),
        &FsChanged::PathsChanged {
            dir_id: None,
            paths: vec![PathBuf::from(".ash/instructions/extra.md")],
        },
    );
    assert!(
        instruction_snapshot(customizations.as_ref(), first.as_str())
            .await
            .instructions()
            .directory_instructions()
            .unwrap()
            .contains("Refreshed directory guidance.")
    );

    access
        .set_permissions(
            &first,
            root.canonical_path(),
            1,
            ash_file_access::Permissions::new([ash_file_access::Permission::ReadFiles]),
        )
        .unwrap();
    customizations.reconcile_session(&first, Vec::new());
    assert!(
        instruction_snapshot(customizations.as_ref(), first.as_str())
            .await
            .instructions()
            .directory_instructions()
            .is_none()
    );
}

async fn customizations(dir: &Path) -> Arc<DirContributions> {
    DirContributions::discover(
        dir,
        Arc::new(crate::dir_grants::DirGrants::default()),
        Some(load_instructions_authorization(dir)),
        None,
        RepositoryInspection::Allowed,
    )
    .await
    .unwrap()
}

fn load_instructions_authorization(dir: &Path) -> Authorization {
    Grant::for_environment(
        Dir::open_local(dir).unwrap(),
        GrantSource::HostConfiguration,
        ash_file_access::Permissions::new([ash_file_access::Permission::LoadInstructions]),
    )
    .authorize(ash_file_access::Permission::LoadInstructions)
    .unwrap()
}

async fn instruction_snapshot(
    customizations: &DirContributions,
    session_id: &str,
) -> Arc<HarnessContext> {
    instruction_snapshot_with_paths(customizations, session_id, &[]).await
}

async fn instruction_snapshot_with_paths(
    customizations: &DirContributions,
    session_id: &str,
    read_paths: &[PathBuf],
) -> Arc<HarnessContext> {
    let session_id = SessionId::new(session_id).unwrap();
    let thread_id = ThreadId::new("dir-contributions-thread").unwrap();
    let turn_id = TurnId::new("dir-contributions-turn").unwrap();
    HarnessContextProvider::snapshot(
        customizations,
        &HarnessContextRequest {
            scope: ash_core::HarnessContextScope::Turn {
                session_id: &session_id,
                thread_id: &thread_id,
                turn_id: &turn_id,
            },
            read_paths,
        },
    )
    .await
    .unwrap()
}

fn write_instruction(dir: &Path, name: &str, load: &str, body: &str) {
    let root = dir.join(".ash/instructions");
    fs::create_dir_all(&root).unwrap();
    fs::write(
        root.join(format!("{name}.md")),
        format!("---\nname: {name}\nload: {load}\n---\n\n{body}\n"),
    )
    .unwrap();
}

fn write_agent(dir: &Path, name: &str, description: &str, body: &str) {
    let root = dir.join(".ash/agents");
    fs::create_dir_all(&root).unwrap();
    fs::write(
        root.join(format!("{name}.md")),
        format!("---\nname: {name}\ndescription: {description}\n---\n\n{body}\n"),
    )
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revoked_environment_grant_removes_cached_harness_instructions() {
    let dir = TempDir::new().unwrap();
    write_instruction(dir.path(), "global", "global", "Revocable guidance.");
    let grant = Grant::for_environment(
        Dir::open_local(dir.path()).unwrap(),
        GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([ash_file_access::Permission::LoadInstructions]),
    );
    let contributions = DirContributions::discover(
        dir.path(),
        Arc::new(crate::dir_grants::DirGrants::default()),
        Some(
            grant
                .authorize(ash_file_access::Permission::LoadInstructions)
                .unwrap(),
        ),
        None,
        RepositoryInspection::Allowed,
    )
    .await
    .unwrap();
    assert!(
        instruction_snapshot(contributions.as_ref(), "session")
            .await
            .instructions()
            .directory_instructions()
            .is_some()
    );
    grant.revoke();
    assert!(
        instruction_snapshot(contributions.as_ref(), "session")
            .await
            .instructions()
            .directory_instructions()
            .is_none()
    );
    assert!(contributions.instruction_snapshot().entries().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_valid_authorization_for_another_directory_cannot_load_contributions() {
    let authorized = TempDir::new().unwrap();
    let other = TempDir::new().unwrap();
    write_instruction(other.path(), "global", "global", "Must not be loaded.");
    let grant = Grant::for_environment(
        Dir::open_local(authorized.path()).unwrap(),
        GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([ash_file_access::Permission::LoadInstructions]),
    );
    let contributions = DirContributions::discover(
        other.path(),
        Arc::new(crate::dir_grants::DirGrants::default()),
        Some(
            grant
                .authorize(ash_file_access::Permission::LoadInstructions)
                .unwrap(),
        ),
        None,
        RepositoryInspection::Allowed,
    )
    .await
    .unwrap();
    assert!(contributions.instruction_snapshot().entries().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn new_file_preflight_loads_rules_before_retry_and_refreshes_deleted_selection() {
    let dir = TempDir::new().unwrap();
    let rules = dir.path().join(".ash/instructions");
    fs::create_dir_all(&rules).unwrap();
    fs::write(rules.join("rust.md"), "---\nname: rust\ndescription: Rust conventions\nload: contextual\npatterns: ['**/*.rs']\n---\nRust body").unwrap();
    write_instruction(dir.path(), "review", "on-demand", "Review body");
    let contributions = customizations(dir.path()).await;
    let session_id = SessionId::new("session").unwrap();
    let thread_id = ThreadId::new("thread").unwrap();
    let turn_id = TurnId::new("turn").unwrap();
    let mut request = HarnessContextRequest {
        scope: ash_core::HarnessContextScope::Turn {
            session_id: &session_id,
            thread_id: &thread_id,
            turn_id: &turn_id,
        },
        read_paths: &[],
    };
    let call = ash_protocol::ToolCall {
        id: ash_protocol::ToolCallId::new("write").unwrap(),
        name: ash_protocol::ToolName::new("write_file").unwrap(),
        arguments: serde_json::json!({"path": dir.path().join("new/deep.rs"), "content": "fn main() {}"}),
    };
    let error = contributions
        .validate_tool_context(&request, &call)
        .unwrap_err();
    assert!(error.to_string().contains("rust.md"));
    assert!(!dir.path().join("new").exists());
    let paths = [rules.join("rust.md"), rules.join("review.md")];
    request.read_paths = &paths;
    let snapshot = contributions.snapshot(&request).await.unwrap();
    let content = snapshot.instructions().directory_instructions().unwrap();
    assert!(content.contains("Rust body"));
    assert!(content.contains("Review body"));
    contributions
        .validate_tool_context(&request, &call)
        .unwrap();
    fs::remove_file(rules.join("review.md")).unwrap();
    assert!(
        !contributions
            .snapshot(&request)
            .await
            .unwrap()
            .instructions()
            .directory_instructions()
            .unwrap()
            .contains("Review body")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn patch_preflight_checks_every_target_without_leaking_outside_rules() {
    let dir = TempDir::new().unwrap();
    let outside = TempDir::new().unwrap();
    let rules = dir.path().join(".ash/instructions");
    fs::create_dir_all(&rules).unwrap();
    fs::write(
        rules.join("rust.md"),
        "---\nload: contextual\npatterns: ['**/*.rs']\n---\nRust body",
    )
    .unwrap();
    let contributions = customizations(dir.path()).await;
    let session_id = SessionId::new("session").unwrap();
    let thread_id = ThreadId::new("thread").unwrap();
    let turn_id = TurnId::new("turn").unwrap();
    let request = HarnessContextRequest {
        scope: ash_core::HarnessContextScope::Turn {
            session_id: &session_id,
            thread_id: &thread_id,
            turn_id: &turn_id,
        },
        read_paths: &[],
    };
    let call = ash_protocol::ToolCall {
        id: ash_protocol::ToolCallId::new("patch").unwrap(),
        name: ash_protocol::ToolName::new("apply_patch").unwrap(),
        arguments: serde_json::json!({"patch": "*** Begin Patch\n*** Add File: readme.txt\n+hello\n*** Add File: src/new.rs\n+fn main() {}\n*** End Patch"}),
    };
    assert!(
        contributions
            .validate_tool_context(&request, &call)
            .unwrap_err()
            .to_string()
            .contains("rust.md")
    );
    assert!(matching_paths(dir.path(), &[outside.path().join("new.rs")]).is_empty());
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(outside.path(), dir.path().join("escape")).unwrap();
        assert!(matching_paths(dir.path(), &[dir.path().join("escape/new.rs")]).is_empty());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn instruction_reader_exposes_only_catalog_files_and_rechecks_revocation() {
    let dir = TempDir::new().unwrap();
    let home = TempDir::new().unwrap();
    fs::create_dir(home.path().join("instructions")).unwrap();
    fs::write(
        home.path().join("instructions/review.md"),
        "---\nload: on-demand\n---\nPersonal review rule",
    )
    .unwrap();
    fs::write(home.path().join("secret.txt"), "Private").unwrap();
    write_instruction(dir.path(), "project", "global", "Project rule");
    let grant = Grant::for_environment(
        Dir::open_local(dir.path()).unwrap(),
        GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([ash_file_access::Permission::LoadInstructions]),
    );
    let contributions = DirContributions::discover(
        dir.path(),
        Arc::new(crate::dir_grants::DirGrants::default()),
        Some(
            grant
                .authorize(ash_file_access::Permission::LoadInstructions)
                .unwrap(),
        ),
        Some(Arc::new(AshHome::new(
            AbsolutePathBuf::from_absolute(home.path()).unwrap(),
        ))),
        RepositoryInspection::Allowed,
    )
    .await
    .unwrap();
    let session = SessionId::new("reader").unwrap();
    assert_eq!(
        contributions
            .read_instruction(&session, &home.path().join("instructions/review.md"))
            .await
            .as_deref(),
        Some("Personal review rule")
    );
    assert!(
        contributions
            .read_instruction(&session, &home.path().join("secret.txt"))
            .await
            .is_none()
    );
    let project = dir.path().join(".ash/instructions/project.md");
    assert!(
        contributions
            .read_instruction(&session, &project)
            .await
            .is_some()
    );
    grant.revoke();
    assert!(
        contributions
            .read_instruction(&session, &project)
            .await
            .is_none()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn invalid_directory_config_preserves_hooks_until_a_valid_refresh() {
    struct Policy;
    impl core_api::ActionPolicyService for Policy {
        fn revision(&self) -> String {
            "directory-hook-test".into()
        }
        fn decide_async<'a>(
            &'a self,
            _: Option<&'a core_api::ActionPolicyContext<'_>>,
            _: &'a ash_action_policy::ActionReviewRequest,
            _: &'a ash_async_utils::CancellationToken,
        ) -> core_api::PolicyFuture<'a, ash_action_policy::ExecutionDecision> {
            Box::pin(async move { unreachable!("registration test does not execute hooks") })
        }
    }
    let cwd = TempDir::new().unwrap();
    let directory = TempDir::new().unwrap();
    let root = Dir::open_local(directory.path()).unwrap();
    let session = SessionId::new("hook-refresh").unwrap();
    let grants = Arc::new(crate::dir_grants::DirGrants::default());
    grants
        .add_dir(
            session.clone(),
            Grant::for_session_tree(
                session.clone(),
                root.clone(),
                GrantSource::ExplicitUser,
                ash_file_access::Permissions::new([
                    ash_file_access::Permission::DiscoverHooks,
                    ash_file_access::Permission::ExecuteCommands,
                    ash_file_access::Permission::WatchFiles,
                ]),
            ),
        )
        .unwrap();
    let contributions = DirContributions::discover(
        cwd.path(),
        grants,
        None,
        None,
        RepositoryInspection::Allowed,
    )
    .await
    .unwrap();
    let hooks = Arc::new(ash_hooks::DeclarativeHookRuntime::new(
        ash_config::HooksConfig::default(),
        Arc::new(Policy),
    ));
    let background = crate::host_runtime::BackgroundTasks::new(&tokio::runtime::Handle::current());
    contributions.bind_hooks(background.handle(), Arc::clone(&hooks));
    let id = format!("dir:{}:hook:review", root.id());
    fs::create_dir(directory.path().join(".ash")).unwrap();
    let config = directory.path().join(".ash/hooks.toml");
    fs::write(
        &config,
        format!(
            r#"["{id}"]
id = "{id}"
event = "beforeTool"
enablement = "enabled"
["{id}".action]
type = "process"
program = "test-hook"
"#
        ),
    )
    .unwrap();
    contributions.refresh_session_hooks(&session);
    assert!(hooks.has_enabled_event(ash_protocol::HookEvent::BeforeTool));
    let hook_bindings = super::super::environment_runtime::session_hook_bindings;
    let [(_, original)] = hook_bindings(&contributions.dir_grants, &session)
        .unwrap()
        .try_into()
        .unwrap();
    assert!(
        !original
            .permissions()
            .allows(ash_file_access::Permission::WriteFiles)
    );
    contributions
        .dir_grants
        .set_permissions(
            &session,
            root.canonical_path(),
            1,
            ash_file_access::Permissions::new([
                ash_file_access::Permission::DiscoverHooks,
                ash_file_access::Permission::ExecuteCommands,
                ash_file_access::Permission::WatchFiles,
                ash_file_access::Permission::ReadFiles,
                ash_file_access::Permission::WriteFiles,
            ]),
        )
        .unwrap();
    assert!(!original.is_active());
    assert!(!hooks.has_enabled_event(ash_protocol::HookEvent::BeforeTool));
    let [(_, updated)] = hook_bindings(&contributions.dir_grants, &session)
        .unwrap()
        .try_into()
        .unwrap();
    assert!(
        updated
            .permissions()
            .allows(ash_file_access::Permission::ReadFiles)
    );
    assert!(
        updated
            .permissions()
            .allows(ash_file_access::Permission::WriteFiles)
    );
    contributions.refresh_session_hooks(&session);
    assert!(hooks.has_enabled_event(ash_protocol::HookEvent::BeforeTool));
    fs::write(&config, "[broken").unwrap();
    assert!(
        super::super::environment_runtime::session_hook_bindings(
            &contributions.dir_grants,
            &session
        )
        .is_err()
    );
    contributions.dir_files_changed(
        &session,
        root.canonical_path(),
        &FsChanged::PathsChanged {
            dir_id: None,
            paths: vec![PathBuf::from(".ash/hooks.toml")],
        },
    );
    assert!(
        hooks.has_enabled_event(ash_protocol::HookEvent::BeforeTool),
        "invalid TOML silently removed active session Hook"
    );
    fs::write(&config, "").unwrap();
    contributions.dir_files_changed(
        &session,
        root.canonical_path(),
        &FsChanged::PathsChanged {
            dir_id: None,
            paths: vec![PathBuf::from(".ash/hooks.toml")],
        },
    );
    assert!(!hooks.has_enabled_event(ash_protocol::HookEvent::BeforeTool));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn live_agent_watcher_discovers_creation_edits_and_recreation() {
    let cwd = TempDir::new().unwrap();
    let directory = TempDir::new().unwrap();
    let root = Dir::open_local(directory.path()).unwrap();
    let session = SessionId::new("agent-refresh").unwrap();
    let grants = Arc::new(crate::dir_grants::DirGrants::default());
    grants
        .add_dir(
            session.clone(),
            Grant::for_session_tree(
                session.clone(),
                root.clone(),
                GrantSource::ExplicitUser,
                ash_file_access::Permissions::new([
                    ash_file_access::Permission::LoadInstructions,
                    ash_file_access::Permission::WatchFiles,
                ]),
            ),
        )
        .unwrap();
    let contributions = DirContributions::discover(
        cwd.path(),
        Arc::clone(&grants),
        None,
        None,
        RepositoryInspection::Allowed,
    )
    .await
    .unwrap();
    contributions.reconcile_session(
        &session,
        grants
            .snapshot_for(&session, ash_file_access::Permission::LoadInstructions)
            .unwrap()
            .unwrap()
            .authorizations()
            .to_vec(),
    );
    let watcher = crate::server::fs_watcher::FileSystemWatcher::start_for_session_directory(
        &tokio::runtime::Handle::current(),
        root,
        Arc::new(crate::server::update_broker::UpdateBroker::default()),
        session.clone(),
        contributions.clone(),
    )
    .unwrap();
    let wait_for = |description: Option<&str>| {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            let snapshots = contributions.agent_snapshots_for(&session);
            let actual = snapshots
                .first()
                .and_then(|snapshot| snapshot.entries().first())
                .map(|entry| entry.description().to_owned());
            if actual.as_deref() == description {
                break;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "agent watcher did not reach {description:?}; got {actual:?}"
            );
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    };
    write_agent(directory.path(), "reviewer", "Created", "Review");
    wait_for(Some("Created"));
    write_agent(directory.path(), "reviewer", "Edited", "Review");
    wait_for(Some("Edited"));
    fs::remove_dir_all(directory.path().join(".ash/agents")).unwrap();
    wait_for(None);
    write_agent(directory.path(), "reviewer", "Recreated", "Review");
    wait_for(Some("Recreated"));
    drop(watcher);
}
