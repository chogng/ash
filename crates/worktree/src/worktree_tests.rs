#![allow(clippy::expect_used)]

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;
use std::sync::Barrier;

use ash_file_access::Dir;
use ash_git::GitClient;
use pretty_assertions::assert_eq;
use serde_json::Value;
use serde_json::json;
use tempfile::TempDir;

use crate::ManagedDirCleanupEligibility;
use crate::ManagedDirKind;
use crate::ManagedDirOwner;
use crate::ManagedDirProvisionRequest;
use crate::ManagedDirSource;
use crate::ManagedDirTarget;
use crate::WorktreeAvailability;
use crate::WorktreeKind;
use crate::WorktreeManager;
use crate::WorktreeOwner;
use crate::WorktreeSelector;
use crate::WorktreeSettings;

struct RepositoryFixture {
    _temp_dir: TempDir,
    codex_home: PathBuf,
    repository: PathBuf,
}

#[tokio::test]
async fn shared_project_bindings_recover_and_cleanup_only_the_owners_metadata() {
    let temp = tempfile::tempdir().unwrap();
    let project = temp.path().join("project");
    initialize_repository(&project);
    let source = Dir::open_local(&project).unwrap();
    let manager = WorktreeManager::new(WorktreeSettings::defaults(temp.path()));
    let first = thread_owner("first");
    let second = thread_owner("second");
    let a = manager
        .bind_source_directory(&source, &first)
        .await
        .unwrap();
    let b = manager
        .bind_source_directory(&source, &second)
        .await
        .unwrap();
    assert_eq!(a.kind(), ManagedDirKind::Source);
    assert_eq!(a.dir(), source.canonical_path());
    assert_eq!(b.dir(), a.dir());
    assert_ne!(a.checkout_root(), b.checkout_root());
    assert_eq!(
        manager
            .bind_source_directory(&source, &first)
            .await
            .unwrap(),
        a
    );
    assert_eq!(
        manager
            .recover_threads(&project, source.id().as_str())
            .await
            .unwrap()
            .len(),
        2
    );
    assert!(manager.recover(a.checkout_root(), &second).await.is_err());
    assert!(run_git(&project, &["status", "--porcelain"]).is_empty());
    fs::write(a.dir().join("README.md"), "local edits").unwrap();
    manager
        .cleanup(&a, ManagedDirCleanupEligibility::SessionDeletedByUser)
        .await
        .unwrap();
    assert!(!a.checkout_root().exists());
    assert_eq!(manager.recover_owner(&second).await.unwrap(), b);
    assert_eq!(
        fs::read_to_string(b.dir().join("README.md")).unwrap(),
        "local edits"
    );
    assert_eq!(manager.list(&project).await.unwrap().len(), 1);
    manager.cleanup_unused_session(&b).await.unwrap();
    assert!(!b.checkout_root().exists());
    assert_eq!(
        fs::read_to_string(project.join("README.md")).unwrap(),
        "local edits"
    );
}

#[tokio::test]
async fn prepared_workflow_directory_is_empty_reused_bound_and_cleaned_by_its_owner() {
    let root = tempfile::tempdir().unwrap();
    let manager = WorktreeManager::new(WorktreeSettings::defaults(&root.path().join("profile")));
    let workspace_root = root.path().join("workflows");
    let (directory, created) = manager.prepare_directory(&workspace_root, "LIN-1").unwrap();
    assert!(created);
    assert_eq!(fs::read_dir(&directory).unwrap().count(), 0);
    fs::write(directory.join("workpad"), "kept across retries").unwrap();
    assert_eq!(
        manager.prepare_directory(&workspace_root, "LIN-1").unwrap(),
        (directory.clone(), false)
    );
    let owner = ManagedDirOwner::Thread {
        thread_id: "workflow-thread".into(),
    };
    let binding = manager
        .adopt_directory(&workspace_root, &directory, root.path(), "source", &owner)
        .await
        .unwrap();
    assert_eq!(binding.dir(), directory);
    assert_eq!(manager.recover(&directory, &owner).await.unwrap(), binding);
    let other = ManagedDirOwner::Thread {
        thread_id: "another-thread".into(),
    };
    assert!(
        manager
            .adopt_directory(&workspace_root, &directory, root.path(), "source", &other)
            .await
            .is_err()
    );
    let original_record = crate::binding::read(&directory).unwrap();
    let mut foreign_record = original_record.clone();
    foreign_record.prepared_root = None;
    crate::binding::replace(&directory, &foreign_record).unwrap();
    assert!(
        manager
            .remove_prepared_directory(&workspace_root, &directory)
            .is_err()
    );
    assert!(directory.exists());
    crate::binding::replace(&directory, &original_record).unwrap();
    manager
        .cleanup(&binding, ManagedDirCleanupEligibility::WorkflowTerminal)
        .await
        .unwrap();
    assert!(!directory.exists());
}

#[test]
fn prepared_workflow_directory_rejects_escape_and_symbolic_links() {
    let root = tempfile::tempdir().unwrap();
    let manager = WorktreeManager::new(WorktreeSettings::defaults(root.path()));
    assert!(
        manager
            .prepare_directory(root.path(), "../outside")
            .is_err()
    );
    assert!(manager.prepare_directory(root.path(), "..").is_err());
    #[cfg(unix)]
    {
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("keep"), "untouched").unwrap();
        let link = root.path().join("LIN-2");
        std::os::unix::fs::symlink(outside.path(), &link).unwrap();
        assert!(manager.prepare_directory(root.path(), "LIN-2").is_err());
        assert!(
            manager
                .remove_prepared_directory(root.path(), &link)
                .is_err()
        );
        assert!(outside.path().join("keep").exists());
    }
}

impl RepositoryFixture {
    fn new() -> Self {
        let temp_dir = tempfile::tempdir().expect("create temporary test directory");
        let temp_root = dunce::canonicalize(temp_dir.path()).expect("canonicalize temporary root");
        let codex_home = temp_root.join("codex-home");
        let repository = temp_root.join("project");
        fs::create_dir_all(&codex_home).expect("create Codex home");
        initialize_repository(&repository);
        Self {
            _temp_dir: temp_dir,
            codex_home,
            repository,
        }
    }

    fn manager(&self) -> WorktreeManager {
        WorktreeManager::new(WorktreeSettings::defaults(&self.codex_home))
    }

    fn add_managed_worktree(&self, bucket: &str, name: &str, branch: &str) -> PathBuf {
        let checkout = self.manager().settings().root.join(bucket).join(name);
        fs::create_dir_all(checkout.parent().expect("worktree parent"))
            .expect("create managed bucket");
        run_git(
            &self.repository,
            &[
                "worktree",
                "add",
                "-b",
                branch,
                checkout.to_str().expect("UTF-8 checkout path"),
                "HEAD",
            ],
        );
        checkout
    }
}

#[tokio::test(flavor = "current_thread")]
async fn unbound_worktree_checks_out_files_without_creating_a_thread_or_branch() {
    let fixture = RepositoryFixture::new();
    let manager = fixture.manager();
    let checkout = manager
        .create_unbound(&fixture.repository, "my-worktree")
        .await
        .expect("create independent worktree");

    assert_eq!(checkout, manager.settings().root.join("manual/my-worktree"));
    assert!(checkout.join("nested/component").exists());
    assert_eq!(
        run_git(&fixture.repository, &["branch", "--show-current"]),
        "main"
    );
    assert_eq!(run_git(&checkout, &["branch", "--show-current"]), "");
    let listed = manager
        .list(&fixture.repository)
        .await
        .expect("list worktrees");
    assert_eq!(listed[1].owner(), &WorktreeOwner::Unbound);
    assert!(
        manager
            .create_unbound(&fixture.repository, "my-worktree")
            .await
            .is_err()
    );
    assert!(
        manager
            .create_unbound(&fixture.repository, "../escape")
            .await
            .is_err()
    );
}

#[tokio::test(flavor = "current_thread")]
async fn removing_an_unbound_worktree_requires_a_clean_noncurrent_checkout() {
    let fixture = RepositoryFixture::new();
    let manager = fixture.manager();
    let checkout = manager
        .create_unbound(&fixture.repository, "removable")
        .await
        .expect("create unbound checkout");
    fs::write(checkout.join("untracked"), "draft").expect("create untracked file");
    assert!(
        manager
            .remove_unbound(&fixture.repository, &checkout)
            .await
            .is_err()
    );
    assert!(checkout.exists());
    fs::remove_file(checkout.join("untracked")).expect("remove draft");
    assert!(
        manager
            .remove_unbound(&fixture.repository, &fixture.repository)
            .await
            .is_err()
    );

    let owned = fixture.add_managed_worktree("a1b2", "owned", "owned");
    manager
        .bind_thread(&owned, "owned-thread")
        .await
        .expect("bind thread");
    assert!(
        manager
            .remove_unbound(&fixture.repository, &owned)
            .await
            .is_err()
    );
    assert!(owned.exists());

    manager
        .remove_unbound(&fixture.repository, &checkout)
        .await
        .expect("remove clean unbound checkout");
    assert!(!checkout.exists());
    assert_eq!(manager.list(&fixture.repository).await.unwrap().len(), 2);
}

#[tokio::test(flavor = "current_thread")]
async fn list_and_resolve_preserve_the_source_relative_directory() {
    let fixture = RepositoryFixture::new();
    let checkout = fixture.add_managed_worktree("a1b2", "topic", "topic");
    let source_directory = fixture.repository.join("nested/component");

    let worktrees = fixture
        .manager()
        .list(&source_directory)
        .await
        .expect("list worktrees");

    assert_eq!(worktrees.len(), 2);
    assert_eq!(worktrees[0].kind(), WorktreeKind::Primary);
    assert!(worktrees[0].is_current());
    assert_eq!(worktrees[0].dir(), source_directory.as_path());
    assert_eq!(worktrees[1].kind(), WorktreeKind::Linked);
    assert_eq!(worktrees[1].branch(), Some("topic"));
    assert_eq!(worktrees[1].dir(), checkout.join("nested/component"));

    let target = fixture
        .manager()
        .resolve(
            &source_directory,
            &WorktreeSelector::Branch("topic".to_string()),
        )
        .await
        .expect("resolve branch worktree");
    assert_eq!(target.checkout_root(), checkout);
    assert_eq!(target.dir(), checkout.join("nested/component"));
}

#[tokio::test(flavor = "current_thread")]
async fn thread_binding_matches_codex_metadata_and_rejects_other_checkouts() {
    let fixture = RepositoryFixture::new();
    let manager = fixture.manager();
    let checkout = fixture.add_managed_worktree("c3d4", "owned", "owned");
    let thread_id = "019f1234-5678-7000-8000-000000000001";

    assert_eq!(manager.owner(&checkout).await.expect("read owner"), None);
    manager
        .bind_thread(&checkout, thread_id)
        .await
        .expect("bind managed worktree");
    manager
        .bind_thread(&checkout, thread_id)
        .await
        .expect("repeat same binding");
    assert_eq!(
        manager.owner(&checkout).await.expect("read bound owner"),
        Some(thread_id.to_string())
    );

    let git_dir = PathBuf::from(run_git(&checkout, &["rev-parse", "--absolute-git-dir"]));
    let record: Value = serde_json::from_slice(
        &fs::read(git_dir.join("codex-thread.json")).expect("read owner metadata"),
    )
    .expect("parse owner metadata");
    assert_eq!(
        record,
        json!({
            "version": 1,
            "ownerThreadId": thread_id,
        })
    );

    assert!(
        manager
            .bind_thread(&checkout, "another-thread")
            .await
            .is_err()
    );
    assert!(
        manager
            .bind_thread(&fixture.repository, "primary")
            .await
            .is_err()
    );
}

#[tokio::test(flavor = "current_thread")]
async fn locked_worktrees_resolve_while_prunable_worktrees_are_rejected() {
    let fixture = RepositoryFixture::new();
    let manager = fixture.manager();
    let locked = fixture.add_managed_worktree("e5f6", "locked", "locked");
    run_git(
        &fixture.repository,
        &[
            "worktree",
            "lock",
            "--reason",
            "in use",
            locked.to_str().expect("UTF-8 checkout path"),
        ],
    );
    let prunable = fixture.add_managed_worktree("a7b8", "prunable", "prunable");
    fs::remove_dir_all(&prunable).expect("remove linked checkout contents");

    let worktrees = manager
        .list(&fixture.repository)
        .await
        .expect("list worktrees");
    let locked_entry = worktrees
        .iter()
        .find(|worktree| worktree.branch() == Some("locked"))
        .expect("locked worktree entry");
    assert_eq!(
        locked_entry.availability(),
        &WorktreeAvailability::Locked {
            reason: Some("in use".to_string())
        }
    );
    let prunable_entry = worktrees
        .iter()
        .find(|worktree| worktree.branch() == Some("prunable"))
        .expect("prunable worktree entry");
    assert!(matches!(
        prunable_entry.availability(),
        WorktreeAvailability::Prunable { .. }
    ));

    assert_eq!(
        manager
            .resolve(
                &fixture.repository,
                &WorktreeSelector::Branch("locked".to_string())
            )
            .await
            .expect("resolve locked worktree")
            .checkout_root(),
        locked
    );
    assert!(
        manager
            .resolve(
                &fixture.repository,
                &WorktreeSelector::Branch("prunable".to_string())
            )
            .await
            .is_err()
    );
}

#[tokio::test(flavor = "current_thread")]
async fn thread_binding_rejects_unmanaged_linked_worktree() {
    let fixture = RepositoryFixture::new();
    let manager = fixture.manager();
    fs::create_dir_all(&manager.settings().root).expect("create managed root");
    let checkout = fixture.codex_home.join("outside-layout");
    run_git(
        &fixture.repository,
        &[
            "worktree",
            "add",
            "--detach",
            checkout.to_str().expect("UTF-8 checkout path"),
            "HEAD",
        ],
    );

    assert!(manager.bind_thread(&checkout, "unmanaged").await.is_err());
    assert!(manager.owner(&checkout).await.is_err());
}

#[tokio::test(flavor = "current_thread")]
async fn listing_reports_invalid_owner_without_hiding_other_worktrees() {
    let fixture = RepositoryFixture::new();
    let manager = fixture.manager();
    let checkout = fixture.add_managed_worktree("b1c2", "invalid-owner", "invalid-owner");
    let git_dir = PathBuf::from(run_git(&checkout, &["rev-parse", "--absolute-git-dir"]));
    fs::write(git_dir.join("codex-thread.json"), b"not json").expect("write invalid owner");

    let worktrees = manager
        .list(&fixture.repository)
        .await
        .expect("list worktrees");

    assert_eq!(worktrees.len(), 2);
    let invalid = worktrees
        .iter()
        .find(|worktree| worktree.checkout_root() == checkout)
        .expect("invalid owner remains in inventory");
    assert_eq!(invalid.owner(), &WorktreeOwner::Invalid);
}

#[tokio::test(flavor = "current_thread")]
async fn thread_recovery_repairs_links_after_the_source_repository_moves() {
    let fixture = RepositoryFixture::new();
    let manager = fixture.manager();
    fs::write(fixture.repository.join(".gitignore"), "embedded/\n")
        .expect("ignore nested repository");
    run_git(&fixture.repository, &["add", ".gitignore"]);
    run_git(
        &fixture.repository,
        &["commit", "--quiet", "--no-gpg-sign", "-m", "ignore nested"],
    );
    initialize_repository(&fixture.repository.join("embedded"));
    let source_dir_id = Dir::open_local(&fixture.repository)
        .expect("open source directory")
        .id();
    let binding = manager
        .provision(&ManagedDirProvisionRequest {
            source: ManagedDirSource::CurrentDirectory {
                source_directory: fixture.repository.clone(),
            },
            target: ManagedDirTarget::SourceHead,
            repository_targets: BTreeMap::new(),
            source_dir_id: source_dir_id.to_string(),
            owner: thread_owner("moved-repository-thread"),
        })
        .await
        .expect("provision managed worktree");
    let repository_ids = binding
        .repositories()
        .iter()
        .map(|repository| repository.repository_id().to_string())
        .collect::<Vec<_>>();
    let moved_repository = fixture.repository.with_file_name("moved-project");
    fs::rename(&fixture.repository, &moved_repository).expect("move source repository");
    let moved_dir_id = Dir::open_local(&moved_repository)
        .expect("open moved source directory")
        .id();

    let recovered = manager
        .recover_threads(&moved_repository, moved_dir_id.as_str())
        .await
        .expect("recover Thread after moving its source repository");

    assert_eq!(recovered.len(), 1);
    assert_eq!(recovered[0].0, "moved-repository-thread");
    let recovered = &recovered[0].1;
    assert_eq!(recovered.checkout_root(), binding.checkout_root());
    assert_ne!(source_dir_id, moved_dir_id);
    assert_eq!(recovered.source_dir_id(), moved_dir_id.as_str());
    assert_eq!(recovered.source_repository_root(), moved_repository);
    assert_eq!(recovered.repositories().len(), 2);
    assert_eq!(
        recovered.repositories()[0].source_repository_root(),
        moved_repository
    );
    assert_eq!(
        recovered.repositories()[1].source_repository_root(),
        moved_repository.join("embedded")
    );
    assert_eq!(
        recovered
            .repositories()
            .iter()
            .map(|repository| repository.repository_id().to_string())
            .collect::<Vec<_>>(),
        repository_ids
    );
    for repository in recovered.repositories() {
        GitClient::system()
            .open_repository(repository.worktree_root())
            .await
            .expect("open repaired linked worktree");
    }
    let nested_repository = GitClient::system()
        .open_repository(recovered.repositories()[1].worktree_root())
        .await
        .expect("open repaired nested worktree");
    let nested_record =
        crate::binding::read(nested_repository.git_dir()).expect("read relocated nested binding");
    assert_eq!(nested_record.source_dir_id, moved_dir_id.as_str());
    assert_eq!(
        nested_record.source_repository_root,
        moved_repository.join("embedded")
    );
    assert_eq!(
        manager
            .recover_threads(&moved_repository, moved_dir_id.as_str())
            .await
            .expect("repeat recovery after repository move"),
        vec![("moved-repository-thread".into(), recovered.clone())]
    );
}

#[tokio::test(flavor = "current_thread")]
async fn one_thread_keeps_distinct_worktrees_for_folders_in_the_same_repository() {
    let fixture = RepositoryFixture::new();
    let nested = fixture.repository.join("switched-folder");
    fs::create_dir(&nested).unwrap();
    fs::write(nested.join("source.txt"), "new directory").unwrap();
    let manager = fixture.manager();
    let alternate = manager.for_session_directory("nested-source");
    let owner = thread_owner("folder-switch");
    let request = |source_directory, source_dir_id: &str| ManagedDirProvisionRequest {
        source: ManagedDirSource::CurrentDirectory { source_directory },
        target: ManagedDirTarget::SourceHead,
        repository_targets: BTreeMap::new(),
        source_dir_id: source_dir_id.into(),
        owner: owner.clone(),
    };
    let first = manager
        .provision(&request(fixture.repository.clone(), "original"))
        .await
        .unwrap();
    fs::write(first.dir().join("README.md"), "keep old changes").unwrap();
    let second = alternate
        .provision(&request(nested, "nested-source"))
        .await
        .unwrap();
    assert_ne!(first.managed_worktree_id(), second.managed_worktree_id());
    assert_eq!(first.owner(), second.owner());
    assert_eq!(
        fs::read_to_string(first.dir().join("README.md")).unwrap(),
        "keep old changes"
    );
    assert_eq!(
        fs::read_to_string(second.dir().join("source.txt")).unwrap(),
        "new directory"
    );
    assert_eq!(manager.recover_owner(&owner).await.unwrap(), first);
    assert_eq!(alternate.recover_owner(&owner).await.unwrap(), second);
}

#[tokio::test(flavor = "current_thread")]
async fn named_provision_creates_the_requested_branch_only_in_the_new_worktree() {
    let fixture = RepositoryFixture::new();
    fs::write(fixture.repository.join("README.md"), "dirty source\n").unwrap();
    let manager = fixture.manager();
    let request = ManagedDirProvisionRequest {
        source: ManagedDirSource::CurrentDirectory {
            source_directory: fixture.repository.clone(),
        },
        target: ManagedDirTarget::NewBranch {
            name: "ash/topic".into(),
            base_object_id: None,
        },
        repository_targets: BTreeMap::new(),
        source_dir_id: "dir-named".into(),
        owner: thread_owner("named-thread"),
    };
    let binding = manager.provision(&request).await.unwrap();

    assert_eq!(binding.target_branch(), Some("ash/topic"));
    assert_eq!(
        run_git(&fixture.repository, &["branch", "--show-current"]),
        "main"
    );
    assert_eq!(
        run_git(binding.checkout_root(), &["branch", "--show-current"]),
        "ash/topic"
    );
    assert_eq!(
        fs::read_to_string(binding.checkout_root().join("README.md")).unwrap(),
        "dirty source\n"
    );
    assert_eq!(manager.provision(&request).await.unwrap(), binding);
    let other_directory = ManagedDirProvisionRequest {
        source_dir_id: "other-dir".into(),
        ..request.clone()
    };
    assert!(
        manager
            .provision(&other_directory)
            .await
            .unwrap_err()
            .to_string()
            .contains("different source directory")
    );
    let renamed_retry = ManagedDirProvisionRequest {
        target: ManagedDirTarget::NewBranch {
            name: "ash/other".into(),
            base_object_id: None,
        },
        ..request.clone()
    };
    assert!(manager.provision(&renamed_retry).await.is_err());
    assert_eq!(
        run_git(&fixture.repository, &["branch", "--list", "ash/other"]),
        ""
    );
    let duplicate = ManagedDirProvisionRequest {
        owner: thread_owner("another-thread"),
        ..request
    };
    assert!(manager.provision(&duplicate).await.is_err());
    assert_eq!(
        run_git(&fixture.repository, &["branch", "--show-current"]),
        "main"
    );
}

#[tokio::test(flavor = "current_thread")]
async fn pending_codex_owner_is_unbound_and_can_be_claimed() {
    let fixture = RepositoryFixture::new();
    let manager = fixture.manager();
    let checkout = fixture.add_managed_worktree("c7d8", "pending", "pending");
    let git_dir = PathBuf::from(run_git(&checkout, &["rev-parse", "--absolute-git-dir"]));
    fs::write(
        git_dir.join("codex-thread.json"),
        serde_json::to_vec(&json!({
            "version": 1,
            "ownerThreadId": null,
        }))
        .expect("serialize pending owner"),
    )
    .expect("write pending owner");

    assert_eq!(
        manager.owner(&checkout).await.expect("read pending owner"),
        None
    );
    manager
        .bind_thread(&checkout, "claimed-thread")
        .await
        .expect("claim pending owner");
    assert_eq!(
        manager.owner(&checkout).await.expect("read claimed owner"),
        Some("claimed-thread".to_string())
    );
}

#[tokio::test(flavor = "current_thread")]
async fn checkout_selector_requires_an_existing_absolute_worktree_root() {
    let fixture = RepositoryFixture::new();
    let manager = fixture.manager();
    let checkout = fixture.add_managed_worktree("d3e4", "path-target", "path-target");

    let resolved = manager
        .resolve(
            &fixture.repository,
            &WorktreeSelector::CheckoutRoot(checkout.clone()),
        )
        .await
        .expect("resolve absolute checkout root");
    assert_eq!(resolved.checkout_root(), checkout);

    for root in [
        PathBuf::from("relative/path"),
        fixture.codex_home.join("missing"),
    ] {
        assert!(
            manager
                .resolve(&fixture.repository, &WorktreeSelector::CheckoutRoot(root))
                .await
                .is_err()
        );
    }
    assert!(
        manager
            .resolve(
                &fixture.repository,
                &WorktreeSelector::Branch("  ".to_string())
            )
            .await
            .is_err()
    );
}

#[tokio::test(flavor = "current_thread")]
async fn thread_provision_freezes_dirty_source_and_recovers_the_binding() {
    let fixture = RepositoryFixture::new();
    fs::write(fixture.repository.join(".gitignore"), "ignored/\n").expect("write ignore rules");
    run_git(&fixture.repository, &["add", ".gitignore"]);
    run_git(
        &fixture.repository,
        &["commit", "--quiet", "--no-gpg-sign", "-m", "ignore outputs"],
    );
    fs::write(fixture.repository.join("README.md"), "dirty source\n")
        .expect("modify tracked source");
    fs::write(
        fixture.repository.join("untracked.txt"),
        "untracked source\n",
    )
    .expect("write untracked source");
    fs::create_dir_all(fixture.repository.join("ignored")).expect("create ignored directory");
    fs::write(fixture.repository.join("ignored/output.bin"), b"ignored")
        .expect("write ignored output");

    let manager = fixture.manager();
    let binding = manager
        .provision(&ManagedDirProvisionRequest {
            source: ManagedDirSource::CurrentDirectory {
                source_directory: fixture.repository.clone(),
            },
            target: ManagedDirTarget::SourceHead,
            repository_targets: BTreeMap::new(),
            source_dir_id: "dir-1".into(),
            owner: thread_owner("thread-1"),
        })
        .await
        .expect("provision Thread worktree");

    assert_eq!(binding.target_branch(), Some("main"));
    assert_eq!(
        fs::read_to_string(binding.checkout_root().join("README.md")).unwrap(),
        "dirty source\n"
    );
    assert_eq!(
        fs::read_to_string(binding.checkout_root().join("untracked.txt")).unwrap(),
        "untracked source\n"
    );
    assert!(!binding.checkout_root().join("ignored/output.bin").exists());
    assert_eq!(
        manager
            .recover(binding.checkout_root(), &thread_owner("thread-1"))
            .await
            .expect("recover Thread worktree"),
        binding
    );

    manager
        .cleanup(&binding, ManagedDirCleanupEligibility::AllChangeSetsSettled)
        .await
        .expect("cleanup settled Thread worktree");
    assert!(!binding.checkout_root().exists());
    assert!(run_git(&fixture.repository, &["for-each-ref", "refs/ash/threads"]).is_empty());
}

#[tokio::test(flavor = "current_thread")]
async fn selected_cleanup_can_remove_a_child_after_its_source_checkout() {
    let fixture = RepositoryFixture::new();
    let manager = fixture.manager();
    let mut request = ManagedDirProvisionRequest {
        source: ManagedDirSource::CurrentDirectory {
            source_directory: fixture.repository.clone(),
        },
        target: ManagedDirTarget::SourceHead,
        repository_targets: BTreeMap::new(),
        source_dir_id: "dir-1".into(),
        owner: thread_owner("parent"),
    };
    let parent = manager.provision(&request).await.unwrap();
    request.source = ManagedDirSource::CurrentDirectory {
        source_directory: parent.dir().to_path_buf(),
    };
    request.owner = thread_owner("child");
    let child = manager.provision(&request).await.unwrap();
    assert_eq!(child.source_repository_root(), parent.checkout_root());

    let eligibility = ManagedDirCleanupEligibility::ArchivedGitCheckoutSelectedByUser;
    manager.cleanup(&parent, eligibility).await.unwrap();
    assert!(!parent.checkout_root().exists());

    let untracked = child.checkout_root().join("unsaved.txt");
    fs::write(&untracked, "keep me").unwrap();
    assert!(manager.cleanup(&child, eligibility).await.is_err());
    assert_eq!(fs::read_to_string(&untracked).unwrap(), "keep me");
    fs::remove_file(untracked).unwrap();
    manager.cleanup(&child, eligibility).await.unwrap();
    assert!(!child.checkout_root().exists());
    assert!(run_git(&fixture.repository, &["for-each-ref", "refs/ash/threads"]).is_empty());
}

#[tokio::test(flavor = "current_thread")]
async fn confirmed_session_cleanup_resumes_after_worktree_unlock() {
    let fixture = RepositoryFixture::new();
    let manager = fixture.manager();
    let binding = manager
        .provision(&ManagedDirProvisionRequest {
            source: ManagedDirSource::CurrentDirectory {
                source_directory: fixture.repository.clone(),
            },
            target: ManagedDirTarget::SourceHead,
            repository_targets: BTreeMap::new(),
            source_dir_id: "dir-1".into(),
            owner: thread_owner("thread-1"),
        })
        .await
        .unwrap();
    run_git(
        &fixture.repository,
        &[
            "worktree",
            "unlock",
            binding.checkout_root().to_str().unwrap(),
        ],
    );
    fs::write(
        binding.checkout_root().join("uncommitted.txt"),
        "discard me",
    )
    .unwrap();
    manager
        .cleanup(&binding, ManagedDirCleanupEligibility::SessionDeletedByUser)
        .await
        .unwrap();
    assert!(!binding.checkout_root().exists());
}

#[tokio::test(flavor = "current_thread")]
async fn thread_provision_supports_an_unborn_target_without_creating_its_branch() {
    let temporary = tempfile::tempdir().unwrap();
    let repository = temporary.path().join("unborn");
    let profile = temporary.path().join("profile");
    fs::create_dir_all(&repository).unwrap();
    fs::create_dir_all(&profile).unwrap();
    run_git(&repository, &["init", "--quiet", "--initial-branch=main"]);
    run_git(&repository, &["config", "core.autocrlf", "false"]);
    fs::write(repository.join("baseline.txt"), "initial baseline\n").unwrap();
    let manager = WorktreeManager::new(WorktreeSettings::defaults(&profile));

    let binding = manager
        .provision(&ManagedDirProvisionRequest {
            source: ManagedDirSource::CurrentDirectory {
                source_directory: repository.clone(),
            },
            target: ManagedDirTarget::SourceHead,
            repository_targets: BTreeMap::new(),
            source_dir_id: "unborn-dir".into(),
            owner: thread_owner("unborn-thread"),
        })
        .await
        .unwrap();

    assert_eq!(binding.target_branch(), Some("main"));
    assert!(binding.target_unborn());
    assert_eq!(
        fs::read_to_string(binding.dir().join("baseline.txt")).unwrap(),
        "initial baseline\n"
    );
    let branch = Command::new("git")
        .current_dir(&repository)
        .args(["show-ref", "--verify", "--quiet", "refs/heads/main"])
        .status()
        .unwrap();
    assert!(!branch.success());

    manager
        .cleanup(&binding, ManagedDirCleanupEligibility::AllChangeSetsSettled)
        .await
        .unwrap();
}

#[tokio::test]
async fn thread_recovery_ignores_checkouts_owned_by_another_profile() {
    let fixture = RepositoryFixture::new();
    let manager = fixture.manager();
    let binding = manager
        .provision(&ManagedDirProvisionRequest {
            source: ManagedDirSource::CurrentDirectory {
                source_directory: fixture.repository.clone(),
            },
            target: ManagedDirTarget::SourceHead,
            repository_targets: BTreeMap::new(),
            source_dir_id: "repository".into(),
            owner: thread_owner("other-profile-thread"),
        })
        .await
        .unwrap();
    let profile = TempDir::new().unwrap();
    let settings = WorktreeSettings::defaults(profile.path());
    let root = settings.root.clone();
    let other = WorktreeManager::new(settings);
    assert!(
        other
            .recover_threads(&fixture.repository, "repository")
            .await
            .unwrap()
            .is_empty()
    );
    fs::create_dir_all(root).unwrap();
    assert!(
        other
            .recover_threads(&fixture.repository, "repository")
            .await
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        manager
            .recover_threads(&fixture.repository, "repository")
            .await
            .unwrap()
            .len(),
        1
    );
    manager
        .cleanup(&binding, ManagedDirCleanupEligibility::AllChangeSetsSettled)
        .await
        .unwrap();
}

#[tokio::test(flavor = "current_thread")]
async fn nested_destination_failure_rolls_back_every_checkout_and_allows_retry() {
    let fixture = RepositoryFixture::new();
    let parent = &fixture.repository;
    let conflicting = parent.join("z-repository");
    fs::write(&conflicting, "tracked file\n").unwrap();
    run_git(parent, &["add", "z-repository"]);
    run_git(parent, &["commit", "-qm", "add conflicting path"]);
    fs::remove_file(&conflicting).unwrap();
    let first = parent.join("a-repository");
    initialize_repository(&first);
    initialize_repository(&conflicting);

    let git = GitClient::system();
    let manager = fixture.manager();
    let repo = git.open_repository(parent).await.unwrap();
    let commit = git.resolve_commit(&repo, "HEAD").await.unwrap();
    let tree = git.resolve_tree(&repo, &commit).await.unwrap();
    let (source, repository_targets) = manager.resolve_commit_source(parent, tree).await.unwrap();
    let mut request = ManagedDirProvisionRequest {
        source,
        target: ManagedDirTarget::NewBranch {
            name: "review/rollback".into(),
            base_object_id: Some(commit),
        },
        repository_targets,
        source_dir_id: "source".into(),
        owner: thread_owner("retry-multi-repository"),
    };
    let error = manager.provision(&request).await.unwrap_err();
    assert!(
        error
            .to_string()
            .contains("nested repository destination is not a directory"),
        "{error:#}"
    );
    for root in [parent, &first, &conflicting] {
        assert_eq!(run_git(root, &["worktree", "list"]).lines().count(), 1);
        assert!(run_git(root, &["for-each-ref", "refs/ash/managed-dirs"]).is_empty());
    }
    assert!(run_git(parent, &["branch", "--list", "review/rollback"]).is_empty());

    run_git(parent, &["rm", "--cached", "-f", "--", "z-repository"]);
    run_git(parent, &["commit", "-qm", "remove conflicting path"]);
    let commit = git.resolve_commit(&repo, "HEAD").await.unwrap();
    let tree = git.resolve_tree(&repo, &commit).await.unwrap();
    (request.source, request.repository_targets) =
        manager.resolve_commit_source(parent, tree).await.unwrap();
    request.target = ManagedDirTarget::NewBranch {
        name: "review/rollback".into(),
        base_object_id: Some(commit),
    };
    let binding = manager.provision(&request).await.unwrap();
    assert_eq!(binding.repositories().len(), 3);
    assert_eq!(
        manager.recover_owner(&request.owner).await.unwrap(),
        binding
    );
}

#[tokio::test(flavor = "current_thread")]
async fn committed_source_uses_gitlink_revisions_and_freezes_independent_repositories() {
    let fixture = RepositoryFixture::new();
    let manager = fixture.manager();
    let git = GitClient::system();
    let submodule = fixture.repository.join("module");
    let independent = fixture.repository.join("independent");
    initialize_repository(&submodule);
    initialize_repository(&independent);
    let module_repo = git.open_repository(&submodule).await.unwrap();
    let independent_repo = git.open_repository(&independent).await.unwrap();
    let module_commit = git.resolve_commit(&module_repo, "HEAD").await.unwrap();
    let independent_commit = git.resolve_commit(&independent_repo, "HEAD").await.unwrap();
    run_git(
        &fixture.repository,
        &[
            "update-index",
            "--add",
            "--cacheinfo",
            &format!("160000,{module_commit},module"),
        ],
    );
    run_git(
        &fixture.repository,
        &["commit", "--quiet", "-m", "pin module"],
    );
    run_git(
        &submodule,
        &[
            "commit",
            "--quiet",
            "--allow-empty",
            "-m",
            "new module version",
        ],
    );
    let parent = git.open_repository(&fixture.repository).await.unwrap();
    let parent_commit = git.resolve_commit(&parent, "HEAD").await.unwrap();
    let tree = git.resolve_tree(&parent, &parent_commit).await.unwrap();
    let (source, repository_targets) = manager
        .resolve_commit_source(&fixture.repository, tree)
        .await
        .unwrap();
    run_git(
        &independent,
        &[
            "commit",
            "--quiet",
            "--allow-empty",
            "-m",
            "advanced after selection",
        ],
    );
    let request = ManagedDirProvisionRequest {
        source,
        target: ManagedDirTarget::NewBranch {
            name: "review/pinned".into(),
            base_object_id: Some(parent_commit),
        },
        repository_targets,
        source_dir_id: "source".into(),
        owner: thread_owner("pinned"),
    };
    let binding = manager.provision(&request).await.unwrap();
    for (path, commit) in [
        ("module", module_commit),
        ("independent", independent_commit),
    ] {
        let repository = binding
            .repositories()
            .iter()
            .find(|repo| repo.relative_path() == Path::new(path))
            .unwrap();
        assert_eq!(repository.target_head(), commit);
        let checkout = git
            .open_repository(repository.worktree_root())
            .await
            .unwrap();
        assert_eq!(git.resolve_commit(&checkout, "HEAD").await.unwrap(), commit);
    }
    assert_eq!(manager.provision(&request).await.unwrap(), binding);
}

#[tokio::test(flavor = "current_thread")]
async fn thread_provision_maps_nested_repositories_to_independent_linked_worktrees() {
    let fixture = RepositoryFixture::new();
    fs::write(fixture.repository.join(".gitignore"), "nested/\n").unwrap();
    run_git(&fixture.repository, &["add", ".gitignore"]);
    run_git(
        &fixture.repository,
        &["commit", "--quiet", "--no-gpg-sign", "-m", "ignore nested"],
    );
    let nested = fixture.repository.join("nested");
    fs::create_dir_all(&nested).unwrap();
    run_git(&nested, &["init", "--quiet", "--initial-branch=main"]);
    run_git(&nested, &["config", "core.autocrlf", "false"]);
    fs::write(nested.join("nested.txt"), "nested baseline\n").unwrap();
    run_git(&nested, &["add", "nested.txt"]);
    run_git(
        &nested,
        &[
            "commit",
            "--quiet",
            "--no-gpg-sign",
            "-m",
            "nested baseline",
        ],
    );
    let manager = fixture.manager();

    let binding = manager
        .provision(&ManagedDirProvisionRequest {
            source: ManagedDirSource::CurrentDirectory {
                source_directory: fixture.repository.clone(),
            },
            target: ManagedDirTarget::SourceHead,
            repository_targets: BTreeMap::new(),
            source_dir_id: "nested-dir".into(),
            owner: thread_owner("nested-thread"),
        })
        .await
        .unwrap();

    assert_eq!(binding.repositories().len(), 2);
    let nested_binding = binding
        .repositories()
        .iter()
        .find(|repository| repository.relative_path() == Path::new("nested"))
        .unwrap();
    assert_eq!(
        fs::read_to_string(nested_binding.worktree_root().join("nested.txt")).unwrap(),
        "nested baseline\n"
    );
    fs::write(
        nested_binding.worktree_root().join("nested.txt"),
        "nested checkpoint\n",
    )
    .unwrap();
    let git = ash_git::GitClient::system();
    let nested_repository = git
        .open_repository(nested_binding.worktree_root())
        .await
        .unwrap();
    let nested_checkpoint = git.capture_worktree_tree(&nested_repository).await.unwrap();
    fs::write(
        nested_binding.worktree_root().join("nested.txt"),
        "parent moved on\n",
    )
    .unwrap();
    let child = manager
        .provision(&ManagedDirProvisionRequest {
            source: ManagedDirSource::ImmutableTree {
                source_directory: binding.dir().to_path_buf(),
                tree_id: binding.baseline_tree().to_string(),
                repository_trees: BTreeMap::from([
                    (PathBuf::from("."), binding.baseline_tree().to_string()),
                    (
                        PathBuf::from("nested"),
                        nested_checkpoint.as_str().to_string(),
                    ),
                ]),
            },
            target: ManagedDirTarget::Branch {
                name: binding.target_branch().unwrap().to_string(),
                object_id: binding.target_head().to_string(),
            },
            repository_targets: BTreeMap::new(),
            source_dir_id: "nested-dir".into(),
            owner: thread_owner("nested-child"),
        })
        .await
        .unwrap();
    let child_nested = child
        .repositories()
        .iter()
        .find(|repository| repository.relative_path() == Path::new("nested"))
        .unwrap();
    assert_eq!(
        fs::read_to_string(child_nested.worktree_root().join("nested.txt")).unwrap(),
        "nested checkpoint\n"
    );
    assert_eq!(child_nested.target_branch(), Some("main"));
    manager
        .cleanup(&child, ManagedDirCleanupEligibility::AllChangeSetsSettled)
        .await
        .unwrap();
    fs::write(nested.join("nested.txt"), "source moved on\n").unwrap();
    assert_eq!(
        fs::read_to_string(nested_binding.worktree_root().join("nested.txt")).unwrap(),
        "parent moved on\n"
    );
    assert_eq!(
        manager
            .recover(binding.checkout_root(), &thread_owner("nested-thread"),)
            .await
            .unwrap(),
        binding
    );

    manager
        .cleanup(&binding, ManagedDirCleanupEligibility::AllChangeSetsSettled)
        .await
        .unwrap();
    assert!(!binding.checkout_root().exists());
    assert_eq!(
        run_git(&nested, &["worktree", "list", "--porcelain"])
            .matches("worktree ")
            .count(),
        1
    );
}

#[test]
fn concurrent_thread_binding_publishes_exactly_one_owner() {
    let fixture = RepositoryFixture::new();
    let checkout = fixture.add_managed_worktree("f5a6", "concurrent", "concurrent");
    let git_dir = PathBuf::from(run_git(&checkout, &["rev-parse", "--absolute-git-dir"]));
    let barrier = Arc::new(Barrier::new(3));
    let attempts = ["thread-one", "thread-two"]
        .into_iter()
        .map(|thread_id| {
            let barrier = Arc::clone(&barrier);
            let git_dir = git_dir.clone();
            std::thread::spawn(move || {
                barrier.wait();
                crate::metadata::bind_thread(&git_dir, thread_id)
            })
        })
        .collect::<Vec<_>>();

    barrier.wait();
    let results = attempts
        .into_iter()
        .map(|attempt| attempt.join().expect("binding thread completed"))
        .collect::<Vec<_>>();

    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    let owner = crate::metadata::owner(&git_dir)
        .expect("read concurrent owner")
        .expect("owner was published");
    assert!(owner == "thread-one" || owner == "thread-two");
}

#[tokio::test]
async fn unused_directory_cleanup_checks_owner_layout_and_original_contents() {
    let temporary = tempfile::tempdir().unwrap();
    let source = temporary.path().join("source");
    fs::create_dir_all(source.join("sub")).unwrap();
    fs::write(source.join("sub/note"), "original").unwrap();
    let manager = WorktreeManager::new(WorktreeSettings::defaults(temporary.path()));
    let switched = manager.for_session_directory("dir-id");
    let owner = thread_owner("old-fork");
    let copy = switched
        .provision(&ManagedDirProvisionRequest {
            source: ManagedDirSource::CurrentDirectory {
                source_directory: source.clone(),
            },
            target: ManagedDirTarget::SourceHead,
            repository_targets: BTreeMap::new(),
            source_dir_id: "dir-id".into(),
            owner: owner.clone(),
        })
        .await
        .unwrap();
    let slots = manager.session_slots(None).unwrap();
    assert_eq!(slots.len(), 1);
    let (found, slot) = &slots[0];
    assert_eq!(slot, copy.checkout_root());
    assert_eq!(found.session_binding(slot).await.unwrap(), copy);
    assert!(
        manager
            .session_slots(Some(&[thread_owner("other")]))
            .unwrap()
            .is_empty()
    );
    assert_eq!(manager.session_slots(Some(&[owner])).unwrap().len(), 1);
    assert!(manager.cleanup_unused_session(&copy).await.is_err());
    let note = copy.dir().join("sub/note");
    fs::write(&note, "modified").unwrap();
    assert!(found.cleanup_unused_session(&copy).await.is_err());
    assert_eq!(fs::read_to_string(&note).unwrap(), "modified");
    fs::write(&note, "original").unwrap();
    let extra = slot.join("untouched");
    fs::write(&extra, "user data").unwrap();
    assert!(found.cleanup_unused_session(&copy).await.is_err());
    assert_eq!(fs::read_to_string(&extra).unwrap(), "user data");
    fs::remove_file(extra).unwrap();
    found.cleanup_unused_session(&copy).await.unwrap();
    assert!(!slot.exists());
    assert_eq!(
        fs::read_to_string(source.join("sub/note")).unwrap(),
        "original"
    );
}

#[tokio::test]
async fn unused_git_cleanup_preserves_untracked_ignored_and_unreferenced_work() {
    let fixture = RepositoryFixture::new();
    let manager = fixture.manager();
    let binding = manager
        .provision(&ManagedDirProvisionRequest {
            source: ManagedDirSource::CurrentDirectory {
                source_directory: fixture.repository.clone(),
            },
            target: ManagedDirTarget::SourceHead,
            repository_targets: BTreeMap::new(),
            source_dir_id: "dir-id".into(),
            owner: thread_owner("old-checkout"),
        })
        .await
        .unwrap();
    let dir = binding.dir();
    let note = dir.join("unsaved");
    fs::write(&note, "local").unwrap();
    assert!(manager.cleanup_unused_session(&binding).await.is_err());
    assert_eq!(fs::read_to_string(&note).unwrap(), "local");
    let exclude = fixture.repository.join(".git/info/exclude");
    fs::create_dir_all(exclude.parent().unwrap()).unwrap();
    fs::write(&exclude, "unsaved\n").unwrap();
    assert!(manager.cleanup_unused_session(&binding).await.is_err());
    assert!(note.exists());
    run_git(dir, &["add", "-f", "unsaved"]);
    assert!(manager.cleanup_unused_session(&binding).await.is_err());
    run_git(dir, &["commit", "-m", "detached"]);
    assert!(manager.cleanup_unused_session(&binding).await.is_err());
    assert_eq!(fs::read_to_string(&note).unwrap(), "local");
    run_git(dir, &["reset", "--hard", binding.target_head()]);
    manager.cleanup_unused_session(&binding).await.unwrap();
    assert!(!dir.exists());
    assert!(fixture.repository.exists());
}

#[tokio::test]
async fn non_git_threads_use_isolated_managed_directory_copies() {
    let temporary = tempfile::tempdir().expect("create temporary directory");
    let dir = temporary.path().join("plain-dir");
    let profile = temporary.path().join("profile");
    fs::create_dir_all(&dir).expect("create dir");
    fs::create_dir_all(&profile).expect("create profile");
    fs::write(dir.join("source.txt"), "baseline\n").expect("write source");
    let manager = WorktreeManager::new(WorktreeSettings::defaults(&profile));
    let binding = manager
        .provision(&ManagedDirProvisionRequest {
            source: ManagedDirSource::CurrentDirectory {
                source_directory: dir.clone(),
            },
            target: ManagedDirTarget::SourceHead,
            repository_targets: BTreeMap::new(),
            source_dir_id: "dir-id".into(),
            owner: thread_owner("plain-thread"),
        })
        .await
        .expect("provision plain Thread");

    assert_eq!(binding.kind(), ManagedDirKind::Directory);
    assert_eq!(
        fs::read_to_string(binding.dir().join("source.txt")).unwrap(),
        "baseline\n"
    );
    assert!(!binding.dir().join(".git").exists());
    assert!(binding.repositories().is_empty());
    let other = temporary.path().join("other-dir");
    fs::create_dir(&other).unwrap();
    fs::write(other.join("source.txt"), "different source\n").unwrap();
    let wrong_source = ManagedDirProvisionRequest {
        source: ManagedDirSource::CurrentDirectory {
            source_directory: other,
        },
        target: ManagedDirTarget::SourceHead,
        repository_targets: BTreeMap::new(),
        source_dir_id: "other-dir".into(),
        owner: thread_owner("plain-thread"),
    };
    assert!(
        manager
            .provision(&wrong_source)
            .await
            .unwrap_err()
            .to_string()
            .contains("different source directory")
    );
    fs::write(dir.join("source.txt"), "main dir changed\n").unwrap();
    assert_eq!(
        fs::read_to_string(binding.dir().join("source.txt")).unwrap(),
        "baseline\n"
    );

    let binding_path = binding.checkout_root().join("ash-thread-dir.json");
    let mut legacy: serde_json::Value =
        serde_json::from_slice(&fs::read(&binding_path).unwrap()).unwrap();
    legacy["version"] = serde_json::json!(5);
    legacy["snapshotStore"] = serde_json::json!(profile.join("retired-directory-objects"));
    legacy.as_object_mut().unwrap().remove("owner");
    fs::write(&binding_path, serde_json::to_vec(&legacy).unwrap()).unwrap();

    let recovered = manager
        .recover_threads(&dir, "dir-id")
        .await
        .expect("recover plain Thread");
    assert_eq!(recovered, vec![("plain-thread".into(), binding.clone())]);
    let upgraded: serde_json::Value =
        serde_json::from_slice(&fs::read(&binding_path).unwrap()).unwrap();
    assert_eq!(upgraded["version"], 7);
    assert!(upgraded.get("snapshotStore").is_none());
    assert_eq!(upgraded["owner"]["thread_id"], "plain-thread");
    manager
        .cleanup(&binding, ManagedDirCleanupEligibility::AllChangeSetsSettled)
        .await
        .expect("clean plain Thread");
    assert!(!binding.checkout_root().exists());
}

#[tokio::test]
async fn directory_checkpoints_restore_exact_files_after_the_original_copy_is_deleted() {
    let temporary = tempfile::tempdir().unwrap();
    let source = temporary.path().join("source");
    fs::create_dir_all(source.join("empty")).unwrap();
    fs::write(source.join("binary"), [0, 255, 0, 1]).unwrap();
    fs::write(source.join("text"), b"\xef\xbb\xbfline\r\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::os::unix::fs::symlink("text", source.join("link")).unwrap();
        fs::set_permissions(source.join("text"), fs::Permissions::from_mode(0o750)).unwrap();
    }
    let settings = WorktreeSettings::defaults(&temporary.path().join("profile"));
    let manager = WorktreeManager::new(settings.clone());
    let digest = manager.capture_directory_checkpoint(&source).unwrap();
    assert_eq!(
        manager.capture_directory_checkpoint(&source).unwrap(),
        digest
    );
    fs::remove_dir_all(&source).unwrap();
    let reopened = WorktreeManager::new(settings);
    let restored = reopened
        .provision(&ManagedDirProvisionRequest {
            source: ManagedDirSource::DirectoryCheckpoint {
                source_directory: source,
                digest,
            },
            target: ManagedDirTarget::SourceHead,
            repository_targets: BTreeMap::new(),
            source_dir_id: "source".into(),
            owner: thread_owner("restored"),
        })
        .await
        .unwrap();
    assert_eq!(
        fs::read(restored.dir().join("binary")).unwrap(),
        [0, 255, 0, 1]
    );
    assert_eq!(
        fs::read(restored.dir().join("text")).unwrap(),
        b"\xef\xbb\xbfline\r\n"
    );
    assert!(restored.dir().join("empty").is_dir());
    assert!(!restored.dir().join(".git").exists());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::symlink_metadata(restored.dir().join("link"))
                .unwrap()
                .file_type()
                .is_symlink(),
            true
        );
        assert_eq!(
            fs::read_link(restored.dir().join("link")).unwrap(),
            Path::new("text")
        );
        assert_eq!(
            fs::metadata(restored.dir().join("text"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o750
        );
    }
}

#[tokio::test]
async fn repository_identity_is_stable_across_different_selected_dirs() {
    let temp = TempDir::new().unwrap();
    let profile = temp.path().join("profile");
    let repository = temp.path().join("repository");
    fs::create_dir_all(&profile).unwrap();
    initialize_repository(&repository);
    let manager = WorktreeManager::new(WorktreeSettings::defaults(&profile));
    let first = manager
        .provision(&ManagedDirProvisionRequest {
            source: ManagedDirSource::CurrentDirectory {
                source_directory: repository.clone(),
            },
            target: ManagedDirTarget::SourceHead,
            repository_targets: BTreeMap::new(),
            source_dir_id: "repository-root".into(),
            owner: ManagedDirOwner::Thread {
                thread_id: "thread-a".into(),
            },
        })
        .await
        .unwrap();
    let second = manager
        .provision(&ManagedDirProvisionRequest {
            source: ManagedDirSource::CurrentDirectory {
                source_directory: repository.join("nested/component"),
            },
            target: ManagedDirTarget::SourceHead,
            repository_targets: BTreeMap::new(),
            source_dir_id: "component-root".into(),
            owner: ManagedDirOwner::Thread {
                thread_id: "thread-b".into(),
            },
        })
        .await
        .unwrap();

    assert_eq!(
        first.repositories()[0].repository_id(),
        second.repositories()[0].repository_id()
    );

    manager
        .cleanup(&second, ManagedDirCleanupEligibility::AllChangeSetsSettled)
        .await
        .unwrap();
    manager
        .cleanup(&first, ManagedDirCleanupEligibility::AllChangeSetsSettled)
        .await
        .unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn failed_directory_copy_is_removed_and_can_be_retried() {
    let temporary = TempDir::new().unwrap();
    let source = temporary.path().join("source");
    fs::create_dir(&source).unwrap();
    fs::write(source.join("file"), "original").unwrap();
    let socket = source.join("socket");
    let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
    let settings = WorktreeSettings::defaults(&temporary.path().join("profile"));
    let manager = WorktreeManager::new(settings.clone());
    let request = ManagedDirProvisionRequest {
        source: ManagedDirSource::CurrentDirectory {
            source_directory: source.clone(),
        },
        target: ManagedDirTarget::SourceHead,
        repository_targets: BTreeMap::new(),
        source_dir_id: "source".into(),
        owner: thread_owner("retry-copy"),
    };
    assert!(
        manager
            .provision(&request)
            .await
            .unwrap_err()
            .to_string()
            .contains("unsupported managed directory entry")
    );
    let mut parents = fs::read_dir(&settings.root).unwrap();
    let parent = parents.next().unwrap().unwrap().path();
    assert!(parents.next().is_none());
    assert_eq!(fs::read_dir(parent).unwrap().count(), 0);
    drop(listener);
    fs::remove_file(socket).unwrap();
    let binding = manager.provision(&request).await.unwrap();
    assert_eq!(
        fs::read_to_string(binding.dir().join("file")).unwrap(),
        "original"
    );
    assert_eq!(manager.provision(&request).await.unwrap(), binding);
}

#[tokio::test]
async fn directory_copy_rejects_a_destination_inside_its_source_before_creating_it() {
    let temporary = TempDir::new().unwrap();
    let source = temporary.path().join("source");
    fs::create_dir(&source).unwrap();
    fs::write(source.join("file"), "original").unwrap();
    let roots = vec![source.join("worktrees")];
    #[cfg(unix)]
    let roots = {
        let mut roots = roots;
        let alias = temporary.path().join("alias");
        std::os::unix::fs::symlink(&source, &alias).unwrap();
        roots.push(alias.join("missing/worktrees"));
        let cwd = std::env::current_dir().unwrap();
        let mut relative = PathBuf::new();
        for _ in cwd
            .components()
            .filter(|component| matches!(component, std::path::Component::Normal(_)))
        {
            relative.push("..");
        }
        roots.push(
            relative
                .join(source.strip_prefix("/").unwrap())
                .join("worktrees"),
        );
        roots
    };
    for root in roots {
        let manager = WorktreeManager::new(WorktreeSettings { root });
        let error = manager
            .provision(&ManagedDirProvisionRequest {
                source: ManagedDirSource::CurrentDirectory {
                    source_directory: source.clone(),
                },
                target: ManagedDirTarget::SourceHead,
                repository_targets: BTreeMap::new(),
                source_dir_id: "source".into(),
                owner: thread_owner("nested-copy"),
            })
            .await
            .unwrap_err();
        assert!(
            error
                .to_string()
                .contains("cannot be inside the source directory"),
            "{error}"
        );
        assert_eq!(fs::read_dir(&source).unwrap().count(), 1);
    }
}

#[tokio::test]
async fn streamed_directory_copy_preserves_contents_permissions_and_baseline_digest() {
    use sha2::Digest;
    let temporary = TempDir::new().unwrap();
    let source = temporary.path().join("source");
    fs::create_dir(&source).unwrap();
    let bytes = (0..1024 * 1024 + 3)
        .map(|index| (index % 251) as u8)
        .collect::<Vec<_>>();
    fs::write(source.join("large.bin"), &bytes).unwrap();
    let mut permissions = fs::metadata(source.join("large.bin"))
        .unwrap()
        .permissions();
    permissions.set_readonly(true);
    fs::set_permissions(source.join("large.bin"), permissions).unwrap();
    let mut digest = sha2::Sha256::new();
    digest.update(("large.bin".len() as u64).to_le_bytes());
    digest.update(b"large.bin\0");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        digest.update(
            fs::metadata(source.join("large.bin"))
                .unwrap()
                .permissions()
                .mode()
                .to_le_bytes(),
        );
    }
    #[cfg(not(unix))]
    digest.update([1]);
    digest.update(b"file");
    digest.update((bytes.len() as u64).to_le_bytes());
    digest.update(&bytes);
    digest.update([0]);
    let manager = WorktreeManager::new(WorktreeSettings::defaults(
        &temporary.path().join("profile"),
    ));
    let binding = manager
        .provision(&ManagedDirProvisionRequest {
            source: ManagedDirSource::CurrentDirectory {
                source_directory: source,
            },
            target: ManagedDirTarget::SourceHead,
            repository_targets: BTreeMap::new(),
            source_dir_id: "source".into(),
            owner: thread_owner("stream-copy"),
        })
        .await
        .unwrap();
    assert_eq!(fs::read(binding.dir().join("large.bin")).unwrap(), bytes);
    assert_eq!(binding.baseline_tree(), format!("{:x}", digest.finalize()));
    assert!(
        fs::metadata(binding.dir().join("large.bin"))
            .unwrap()
            .permissions()
            .readonly()
    );
}

fn initialize_repository(repository: &Path) {
    fs::create_dir_all(repository.join("nested/component")).expect("create repository directories");
    run_git(repository, &["init", "--quiet", "--initial-branch=main"]);
    run_git(repository, &["config", "core.autocrlf", "false"]);
    fs::write(repository.join("README.md"), "initial contents\n").expect("write README");
    fs::write(
        repository.join("nested/component/tracked.txt"),
        "nested contents\n",
    )
    .expect("write nested file");
    run_git(repository, &["add", "."]);
    run_git(
        repository,
        &["commit", "--quiet", "--no-gpg-sign", "-m", "initial"],
    );
}

fn run_git(repository: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .current_dir(repository)
        .args([
            "-c",
            "user.name=Ash Worktree Test",
            "-c",
            "user.email=ash-worktree-test@example.invalid",
            "-c",
            "commit.gpgSign=false",
            "-c",
            if cfg!(windows) {
                "core.hooksPath=NUL"
            } else {
                "core.hooksPath=/dev/null"
            },
        ])
        .args(args)
        .output();
    let output = match output {
        Ok(output) => output,
        Err(error) => panic!("run git {args:?} in {repository:?}: {error}"),
    };
    assert!(
        output.status.success(),
        "git {args:?} failed in {repository:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout)
        .expect("Git output is UTF-8")
        .trim()
        .to_string()
}

fn thread_owner(thread_id: &str) -> ManagedDirOwner {
    ManagedDirOwner::Thread {
        thread_id: thread_id.into(),
    }
}

#[tokio::test(flavor = "current_thread")]
async fn unbound_worktree_includes_only_selected_ignored_files_without_overwriting_head() {
    let fixture = RepositoryFixture::new();
    fs::write(fixture.repository.join(".gitignore"), ".env\nconfig/\n").unwrap();
    run_git(&fixture.repository, &["add", ".gitignore"]);
    run_git(&fixture.repository, &["commit", "-m", "ignore local setup"]);
    fs::write(fixture.repository.join(".env"), "LOCAL=1\n").unwrap();
    fs::create_dir(fixture.repository.join("config")).unwrap();
    fs::write(fixture.repository.join("config/keep.json"), "selected").unwrap();
    fs::write(fixture.repository.join("config/skip.json"), "not selected").unwrap();
    let manager = fixture.manager();
    let checkout = manager
        .create_unbound_with_options(
            &fixture.repository,
            "setup",
            &crate::WorktreePopulationOptions {
                include_files: vec![
                    ".env".into(),
                    "config/*.json".into(),
                    "!config/skip.json".into(),
                ],
                symlink_folders: Vec::new(),
            },
        )
        .await
        .unwrap();
    assert_eq!(
        fs::read_to_string(checkout.join(".env")).unwrap(),
        "LOCAL=1\n"
    );
    assert_eq!(
        fs::read_to_string(checkout.join("config/keep.json")).unwrap(),
        "selected"
    );
    assert!(!checkout.join("config/skip.json").exists());
    assert!(run_git(&checkout, &["status", "--porcelain"]).is_empty());
    fs::write(fixture.repository.join("tracked-copy.txt"), "HEAD content").unwrap();
    run_git(&fixture.repository, &["add", "tracked-copy.txt"]);
    run_git(
        &fixture.repository,
        &["commit", "-m", "tracked destination"],
    );
    run_git(&fixture.repository, &["rm", "--cached", "tracked-copy.txt"]);
    fs::write(
        fixture.repository.join(".git/info/exclude"),
        "tracked-copy.txt\n",
    )
    .unwrap();
    assert!(
        manager
            .create_unbound_with_options(
                &fixture.repository,
                "collision",
                &crate::WorktreePopulationOptions {
                    include_files: vec!["tracked-copy.txt".into()],
                    symlink_folders: Vec::new(),
                }
            )
            .await
            .is_err()
    );
    assert!(!manager.settings().root.join("manual/collision").exists());
    assert_eq!(
        fs::read_to_string(fixture.repository.join("tracked-copy.txt")).unwrap(),
        "HEAD content"
    );
}

#[cfg(unix)]
#[tokio::test(flavor = "current_thread")]
async fn unbound_worktree_folder_links_share_only_selected_ignored_source_directories() {
    let fixture = RepositoryFixture::new();
    fs::write(
        fixture.repository.join(".gitignore"),
        "cache/\noutside-link\n",
    )
    .unwrap();
    run_git(&fixture.repository, &["add", ".gitignore"]);
    run_git(&fixture.repository, &["commit", "-m", "ignore cache"]);
    fs::create_dir(fixture.repository.join("cache")).unwrap();
    fs::write(fixture.repository.join("cache/data"), "source").unwrap();
    let outside = tempfile::tempdir().unwrap();
    std::os::unix::fs::symlink(outside.path(), fixture.repository.join("outside-link")).unwrap();
    let manager = fixture.manager();
    let checkout = manager
        .create_unbound_with_options(
            &fixture.repository,
            "linked-setup",
            &crate::WorktreePopulationOptions {
                include_files: Vec::new(),
                symlink_folders: vec!["cache/".into()],
            },
        )
        .await
        .unwrap();
    assert!(
        fs::symlink_metadata(checkout.join("cache"))
            .unwrap()
            .file_type()
            .is_symlink()
    );
    fs::write(checkout.join("cache/data"), "shared edit").unwrap();
    assert_eq!(
        fs::read_to_string(fixture.repository.join("cache/data")).unwrap(),
        "shared edit"
    );
    assert!(!checkout.join("outside-link").exists());
    assert!(
        manager
            .create_unbound_with_options(
                &fixture.repository,
                "escape-setup",
                &crate::WorktreePopulationOptions {
                    include_files: vec!["outside-link".into()],
                    symlink_folders: Vec::new(),
                }
            )
            .await
            .is_err()
    );
    assert!(!manager.settings().root.join("manual/escape-setup").exists());
}
