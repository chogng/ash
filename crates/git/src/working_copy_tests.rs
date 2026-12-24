use std::path::PathBuf;

use pretty_assertions::assert_eq;

use super::GitChangeStatus;
use super::GitHead;
use super::GitRepositoryChange;
use super::GitRepositorySnapshot;
use super::GitSubmoduleState;
use super::parse_status;
use crate::GitClient;
use crate::GitPathspecSet;
use crate::test_support::TestRepository;

#[tokio::test]
async fn head_metadata_matches_status_for_unborn_tracking_gone_and_detached_heads() {
    let repository = TestRepository::init();
    let client = GitClient::system();
    let opened = client.open_repository(repository.root()).await.unwrap();
    assert_eq!(
        client.head(&opened).await.unwrap(),
        *client.snapshot(&opened).await.unwrap().head()
    );
    repository.write("tracked.txt", "initial\n");
    repository.commit_all("initial");
    repository.git(&["branch", "upstream"]);
    repository.git(&["branch", "--set-upstream-to=upstream", "main"]);
    repository.write("tracked.txt", "committed\n");
    repository.commit_all("ahead");
    for operation in [
        None,
        Some(vec!["branch", "-D", "upstream"]),
        Some(vec!["checkout", "--detach"]),
    ] {
        if let Some(arguments) = operation {
            repository.git(&arguments);
        }
        repository.write("tracked.txt", "dirty\n");
        repository.write("untracked.txt", "untracked\n");
        assert_eq!(
            client.head(&opened).await.unwrap(),
            *client.snapshot(&opened).await.unwrap().head()
        );
    }
}

#[tokio::test]
async fn scoped_snapshot_keeps_head_and_queries_literal_prefixes_only() {
    let repository = TestRepository::init();
    for path in [
        "src/changed.txt",
        "src/deleted.txt",
        "src-other/outside.txt",
        "literal[1].txt",
        "literal1.txt",
    ] {
        repository.write(path, "initial\n");
    }
    repository.git(&["add", "."]);
    repository.git(&["commit", "-m", "initial"]);
    for path in [
        "src/changed.txt",
        "src-other/outside.txt",
        "literal[1].txt",
        "literal1.txt",
    ] {
        repository.write(path, "updated\n");
    }
    std::fs::remove_file(repository.root().join("src/deleted.txt")).unwrap();
    repository.write("src/new.txt", "new\n");
    let client = GitClient::system();
    let opened = client.open_repository(repository.root()).await.unwrap();
    let full = client.snapshot(&opened).await.unwrap();
    let paths =
        GitPathspecSet::new(vec![PathBuf::from("src"), PathBuf::from("literal[1].txt")]).unwrap();
    let scoped = client.snapshot_paths(&opened, &paths).await.unwrap();
    assert_eq!(scoped.head(), full.head());
    let expected: Vec<_> = full
        .changes()
        .iter()
        .filter(|change| {
            change.path().starts_with("src")
                || change.path() == std::path::Path::new("literal[1].txt")
        })
        .cloned()
        .collect();
    assert_eq!(scoped.changes(), expected);
    assert_eq!(scoped.changes().len(), 4);

    repository.write("src/changed.txt", "initial\n");
    let clean = client
        .snapshot_paths(
            &opened,
            &GitPathspecSet::new(vec![PathBuf::from("src/changed.txt")]).unwrap(),
        )
        .await
        .unwrap();
    assert!(
        clean.is_clean(),
        "An empty scoped result does not describe the dirty paths outside it"
    );
    assert!(!client.snapshot(&opened).await.unwrap().is_clean());
}

#[tokio::test(flavor = "current_thread")]
async fn ignore_watch_paths_include_git_resolved_external_rules_and_config_includes() {
    let repository = TestRepository::init();
    let external = TestRepository::init();
    external.write("rules", "*.cache\n");
    external.write("included.config", "[core]\n\texcludesFile = rules\n");
    let include = external.root().join("included.config");
    repository.git(&["config", "include.path", include.to_str().unwrap()]);
    // Relative excludesFile paths are relative to the worktree, rather than the include file.
    repository.write("rules", "*.cache\n");
    let client = GitClient::system();
    let opened = client.open_repository(repository.root()).await.unwrap();
    let paths = client.ignore_watch_paths(&opened).await.unwrap();
    for path in [
        include,
        repository.root().join("rules"),
        opened.git_dir().join("index"),
        opened.common_dir().join("info/exclude"),
    ] {
        assert!(paths.contains(&path), "missing watch source: {path:?}");
    }
    let rules = external.root().join("rules");
    external.write(
        "included.config",
        &format!(
            "[core]\n\texcludesFile = {}\n",
            rules.to_str().unwrap().replace('\\', "/")
        ),
    );
    assert!(
        client
            .ignore_watch_paths(&opened)
            .await
            .unwrap()
            .contains(&rules)
    );
    external.write("included.config", "[core]\n\texcludesFile =\n");
    assert!(
        !client
            .ignore_watch_paths(&opened)
            .await
            .unwrap()
            .contains(&rules)
    );
}

#[tokio::test(flavor = "current_thread")]
async fn check_ignore_honors_nested_negated_excluded_and_tracked_paths() {
    let repository = TestRepository::init();
    repository.write("tracked.log", "tracked\n");
    repository.commit_all("initial");
    repository.write(".gitignore", "*.log\n!keep.log\ncache/\n\\!literal\n");
    repository.write("nested/.gitignore", "*.tmp\n!keep.tmp\n");
    repository.write(".git/info/exclude", "excluded.txt\n");
    for path in [
        "ignored.log",
        "keep.log",
        "cache/file.txt",
        "nested/ignored.tmp",
        "nested/keep.tmp",
        "excluded.txt",
        "!literal",
        "space name.log",
    ] {
        repository.write(path, "file\n");
    }
    let paths = [
        "tracked.log",
        "ignored.log",
        "keep.log",
        "cache",
        "cache/file.txt",
        "nested/ignored.tmp",
        "nested/keep.tmp",
        "excluded.txt",
        "!literal",
        "space name.log",
    ]
    .map(PathBuf::from);
    let client = GitClient::system();
    let opened = client.open_repository(repository.root()).await.unwrap();
    assert_eq!(
        client.check_ignore(&opened, &paths).await.unwrap(),
        [
            "ignored.log",
            "cache",
            "cache/file.txt",
            "nested/ignored.tmp",
            "excluded.txt",
            "!literal",
            "space name.log"
        ]
        .map(PathBuf::from)
    );
    assert_eq!(
        client
            .check_ignore(
                &opened,
                &[PathBuf::from("keep.log"), PathBuf::from("tracked.log")]
            )
            .await
            .unwrap(),
        Vec::<PathBuf>::new()
    );
    assert!(
        client
            .snapshot(&opened)
            .await
            .unwrap()
            .changes()
            .iter()
            .all(|change| change.worktree_status() != GitChangeStatus::Ignored)
    );
    repository.write(".gitignore", "");
    assert_eq!(
        client
            .check_ignore(&opened, &[PathBuf::from("ignored.log")])
            .await
            .unwrap(),
        Vec::<PathBuf>::new()
    );
    assert!(
        client
            .check_ignore(&opened, &[PathBuf::from("../outside")])
            .await
            .is_err()
    );
}

#[tokio::test(flavor = "current_thread")]
async fn snapshot_groups_index_worktree_and_untracked_changes() {
    let repository = TestRepository::init();
    repository.write("tracked.txt", "old\n");
    repository.commit_all("initial");
    repository.write("tracked.txt", "new\n");
    repository.write("staged.txt", "staged\n");
    repository.git(&["add", "staged.txt"]);
    repository.write("untracked.txt", "untracked\n");
    let object_id = repository.git(&["rev-parse", "HEAD"]);

    let client = GitClient::system();
    let opened = client
        .open_repository(repository.root())
        .await
        .expect("open repository");
    let snapshot = client.snapshot(&opened).await.expect("capture snapshot");

    assert_eq!(
        snapshot,
        GitRepositorySnapshot {
            head: GitHead::Branch {
                name: "main".to_string(),
                object_id,
                upstream: None,
            },
            changes: vec![
                change(
                    "staged.txt",
                    GitChangeStatus::Added,
                    GitChangeStatus::Unmodified,
                ),
                change(
                    "tracked.txt",
                    GitChangeStatus::Unmodified,
                    GitChangeStatus::Modified,
                ),
                change(
                    "untracked.txt",
                    GitChangeStatus::Unmodified,
                    GitChangeStatus::Untracked,
                ),
            ],
        }
    );
}

#[tokio::test(flavor = "current_thread")]
async fn snapshot_preserves_rename_source_path() {
    let repository = TestRepository::init();
    repository.write("before.txt", "contents\n");
    repository.commit_all("initial");
    repository.git(&["mv", "before.txt", "after.txt"]);

    let client = GitClient::system();
    let opened = client
        .open_repository(repository.root())
        .await
        .expect("open repository");
    let snapshot = client.snapshot(&opened).await.expect("capture snapshot");

    assert_eq!(snapshot.changes.len(), 1);
    assert_eq!(snapshot.changes[0].path, PathBuf::from("after.txt"));
    assert_eq!(
        snapshot.changes[0].original_path,
        Some(PathBuf::from("before.txt"))
    );
    assert_eq!(snapshot.changes[0].index_status, GitChangeStatus::Renamed);
}

#[test]
fn parses_unborn_and_unmerged_porcelain_records() {
    let raw = b"# branch.oid (initial)\0# branch.head topic\0u UU N... 100644 100644 100644 100644 a b c conflict.txt\0";

    let snapshot = parse_status(raw, "git status", false).expect("parse status");

    assert_eq!(
        snapshot,
        GitRepositorySnapshot {
            head: GitHead::Unborn {
                name: "topic".to_string(),
            },
            changes: vec![GitRepositoryChange {
                preview_blobs: None,
                path: PathBuf::from("conflict.txt"),
                original_path: None,
                index_status: GitChangeStatus::Unmerged,
                worktree_status: GitChangeStatus::Unmerged,
                submodule: GitSubmoduleState::default(),
            }],
        }
    );
}

fn change(
    path: &str,
    index_status: GitChangeStatus,
    worktree_status: GitChangeStatus,
) -> GitRepositoryChange {
    GitRepositoryChange {
        preview_blobs: None,
        path: PathBuf::from(path),
        original_path: None,
        index_status,
        worktree_status,
        submodule: GitSubmoduleState::default(),
    }
}
