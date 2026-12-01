use super::*;
use crate::test_support::TestRepository;

#[tokio::test]
async fn staging_one_line_keeps_the_displayed_anchor_between_duplicate_lines() {
    let source = TestRepository::init();
    source.write("file.txt", "A\nA\n");
    source.git(&["add", "file.txt"]);
    source.write("file.txt", "B\nA\n");
    let client = GitClient::system();
    let repository = client.open_repository(source.root()).await.unwrap();
    let diff = client
        .index_diff(
            &repository,
            Path::new("file.txt"),
            GitChangeFileComparison::Unstaged,
        )
        .await
        .unwrap();
    // The first A stays aligned with the working copy's A. Selecting only
    // the insertion before it must leave the trailing deletion unstaged.
    let rows = diff.document.rows();
    assert_eq!(rows[0].kind(), DiffRowKind::Added);
    assert_eq!(rows[1].old_line(), Some(1));
    client
        .edit_index(
            &repository,
            &GitIndexEdit {
                path: "file.txt".into(),
                comparison: GitChangeFileComparison::Unstaged,
                expected_original: diff.original,
                expected_modified: diff.modified,
                selection: GitIndexSelection::Lines { start: 1, end: 1 },
            },
        )
        .await
        .unwrap();
    assert_eq!(source.git(&["show", ":file.txt"]), "B\nA\nA");
    assert_eq!(source.read("file.txt"), "B\nA\n");
}

#[tokio::test]
async fn staging_line_ranges_anchors_deletion_runs_to_the_next_or_last_line() {
    let source = TestRepository::init();
    let original = "head1\nhead2\na\nmid1\nmid2\nb\nc\ntail1\ntail2";
    let modified = "a\nb\nc\n";
    source.write("file.txt", original);
    source.commit_all("initial");
    source.write("file.txt", modified);
    let client = GitClient::system();
    let repository = client.open_repository(source.root()).await.unwrap();
    // Unstaging selects lines in the staged text, which can still contain
    // deletions left out of the first selection.
    for ((start, end), (staged_start, staged_end), expected) in [
        ((1, 1), (1, 1), "a\nmid1\nmid2\nb\nc\ntail1\ntail2"),
        ((2, 2), (4, 4), "head1\nhead2\na\nb\nc\ntail1\ntail2"),
        ((2, 3), (4, 5), "head1\nhead2\na\nb\nc\n"),
    ] {
        let request = GitIndexEdit {
            path: "file.txt".into(),
            comparison: GitChangeFileComparison::Unstaged,
            expected_original: Some(original.into()),
            expected_modified: Some(modified.into()),
            selection: GitIndexSelection::Lines { start, end },
        };
        client.edit_index(&repository, &request).await.unwrap();
        assert_eq!(source.git_raw(&["show", ":file.txt"]), expected);
        client
            .edit_index(
                &repository,
                &GitIndexEdit {
                    comparison: GitChangeFileComparison::Staged,
                    expected_modified: Some(expected.into()),
                    selection: GitIndexSelection::Lines {
                        start: staged_start,
                        end: staged_end,
                    },
                    ..request
                },
            )
            .await
            .unwrap();
        assert_eq!(source.git_raw(&["show", ":file.txt"]), original);
        assert_eq!(source.read("file.txt"), modified);
    }
}

#[tokio::test]
async fn worktree_change_during_index_edit_aborts_publication() {
    use std::sync::Arc;
    use std::sync::atomic::AtomicUsize;
    use std::sync::atomic::Ordering;

    #[derive(Debug)]
    struct ChangeOnRecheck {
        path: PathBuf,
        status_count: AtomicUsize,
    }
    impl crate::GitProcessObserver for ChangeOnRecheck {
        fn observe(&self, timing: crate::GitProcessTiming) {
            if matches!(timing.kind, crate::GitProcessKind::Status)
                && self.status_count.fetch_add(1, Ordering::Relaxed) == 1
            {
                std::fs::write(&self.path, "later edit\n").unwrap();
            }
        }
    }

    let source = TestRepository::init();
    source.write("file.txt", "base\n");
    source.commit_all("initial");
    source.write("file.txt", "reviewed\n");
    let client = GitClient::system();
    let repository = client.open_repository(source.root()).await.unwrap();
    let index_path = repository.git_dir().join("index");
    let original_index = std::fs::read(&index_path).unwrap();
    let client = client.with_process_observer(Arc::new(ChangeOnRecheck {
        path: source.path("file.txt"),
        status_count: AtomicUsize::new(0),
    }));
    let result = client
        .edit_index(
            &repository,
            &GitIndexEdit {
                path: "file.txt".into(),
                comparison: GitChangeFileComparison::Unstaged,
                expected_original: Some("base\n".into()),
                expected_modified: Some("reviewed\n".into()),
                selection: GitIndexSelection::Hunk { index: 0 },
            },
        )
        .await;
    assert!(matches!(result, Err(GitError::IndexChanged)));
    assert_eq!(source.read("file.txt"), "later edit\n");
    assert_eq!(std::fs::read(index_path).unwrap(), original_index);
    assert!(!repository.git_dir().join("index.lock").exists());
}

#[tokio::test]
async fn unborn_repository_can_stage_selected_lines_and_unstage_them() {
    let source = TestRepository::init();
    source.write("added.txt", "first\nsecond\n");
    let client = GitClient::system();
    let repository = client.open_repository(source.root()).await.unwrap();
    let diff = client
        .index_diff(
            &repository,
            Path::new("added.txt"),
            GitChangeFileComparison::Unstaged,
        )
        .await
        .unwrap();
    assert_eq!(diff.original, None);
    client
        .edit_index(
            &repository,
            &GitIndexEdit {
                path: "added.txt".into(),
                comparison: GitChangeFileComparison::Unstaged,
                expected_original: diff.original,
                expected_modified: diff.modified,
                selection: GitIndexSelection::Lines { start: 1, end: 1 },
            },
        )
        .await
        .unwrap();
    assert_eq!(source.git(&["show", ":added.txt"]), "first");
    let diff = client
        .index_diff(
            &repository,
            Path::new("added.txt"),
            GitChangeFileComparison::Staged,
        )
        .await
        .unwrap();
    client
        .edit_index(
            &repository,
            &GitIndexEdit {
                path: "added.txt".into(),
                comparison: GitChangeFileComparison::Staged,
                expected_original: diff.original,
                expected_modified: diff.modified,
                selection: GitIndexSelection::Hunk { index: 0 },
            },
        )
        .await
        .unwrap();
    assert_eq!(source.git(&["ls-files", "added.txt"]), "");
    assert_eq!(source.read("added.txt"), "first\nsecond\n");
    assert!(!repository.git_dir().join("index.lock").exists());
}

#[tokio::test]
async fn selected_lines_round_trip_and_stale_comparisons_leave_index_untouched() {
    let source = TestRepository::init();
    source.write("file.txt", "one\ntwo\nthree\n");
    source.commit_all("Initial");
    source.write("file.txt", "ONE\ntwo\nTHREE\n");
    let client = GitClient::system();
    let repository = client.open_repository(source.root()).await.unwrap();
    let diff = client
        .index_diff(
            &repository,
            Path::new("file.txt"),
            GitChangeFileComparison::Unstaged,
        )
        .await
        .unwrap();
    let request = GitIndexEdit {
        path: "file.txt".into(),
        comparison: GitChangeFileComparison::Unstaged,
        expected_original: diff.original,
        expected_modified: diff.modified,
        selection: GitIndexSelection::Lines { start: 1, end: 1 },
    };
    client.edit_index(&repository, &request).await.unwrap();
    assert_eq!(source.git(&["show", ":file.txt"]), "ONE\ntwo\nthree");
    assert_eq!(source.read("file.txt"), "ONE\ntwo\nTHREE\n");
    assert!(matches!(
        client.edit_index(&repository, &request).await,
        Err(GitError::IndexChanged)
    ));
    let diff = client
        .index_diff(
            &repository,
            Path::new("file.txt"),
            GitChangeFileComparison::Staged,
        )
        .await
        .unwrap();
    client
        .edit_index(
            &repository,
            &GitIndexEdit {
                path: "file.txt".into(),
                comparison: GitChangeFileComparison::Staged,
                expected_original: diff.original,
                expected_modified: diff.modified,
                selection: GitIndexSelection::Hunk { index: 0 },
            },
        )
        .await
        .unwrap();
    assert_eq!(source.git(&["show", ":file.txt"]), "one\ntwo\nthree");
    assert!(!repository.git_dir().join("index.lock").exists());
}

#[tokio::test]
async fn deletion_and_added_files_keep_missing_distinct_from_empty() {
    let source = TestRepository::init();
    source.write("file.txt", "one\n");
    source.commit_all("Initial");
    std::fs::remove_file(source.path("file.txt")).unwrap();
    let client = GitClient::system();
    let repository = client.open_repository(source.root()).await.unwrap();
    for comparison in [
        GitChangeFileComparison::Unstaged,
        GitChangeFileComparison::Staged,
    ] {
        let diff = client
            .index_diff(&repository, Path::new("file.txt"), comparison)
            .await
            .unwrap();
        client
            .edit_index(
                &repository,
                &GitIndexEdit {
                    path: "file.txt".into(),
                    comparison,
                    expected_original: diff.original,
                    expected_modified: diff.modified,
                    selection: GitIndexSelection::Hunk { index: 0 },
                },
            )
            .await
            .unwrap();
    }
    assert_eq!(source.git(&["show", ":file.txt"]), "one");
    assert!(!source.path("file.txt").exists());
    source.write("added.txt", "new\n");
    for comparison in [
        GitChangeFileComparison::Unstaged,
        GitChangeFileComparison::Staged,
    ] {
        let diff = client
            .index_diff(&repository, Path::new("added.txt"), comparison)
            .await
            .unwrap();
        client
            .edit_index(
                &repository,
                &GitIndexEdit {
                    path: "added.txt".into(),
                    comparison,
                    expected_original: diff.original,
                    expected_modified: diff.modified,
                    selection: GitIndexSelection::Hunk { index: 0 },
                },
            )
            .await
            .unwrap();
    }
    assert_eq!(source.git(&["ls-files", "added.txt"]), "");
    assert_eq!(source.read("added.txt"), "new\n");
}

#[tokio::test]
async fn partial_staging_preserves_another_process_index_lock() {
    let source = TestRepository::init();
    source.write("file.txt", "before\n");
    source.commit_all("initial");
    source.write("file.txt", "after\n");
    let client = GitClient::system();
    let repository = client.open_repository(source.root()).await.unwrap();
    let diff = client
        .index_diff(
            &repository,
            Path::new("file.txt"),
            GitChangeFileComparison::Unstaged,
        )
        .await
        .unwrap();
    let request = GitIndexEdit {
        path: "file.txt".into(),
        comparison: GitChangeFileComparison::Unstaged,
        expected_original: diff.original,
        expected_modified: diff.modified,
        selection: GitIndexSelection::Hunk { index: 0 },
    };
    let index = repository.git_dir().join("index");
    let before = std::fs::read(&index).unwrap();
    let lock = repository.git_dir().join("index.lock");
    std::fs::write(&lock, "other Git process").unwrap();
    assert!(client.edit_index(&repository, &request).await.is_err());
    assert_eq!(std::fs::read(&index).unwrap(), before);
    assert_eq!(std::fs::read_to_string(&lock).unwrap(), "other Git process");
    assert_eq!(source.read("file.txt"), "after\n");
    std::fs::remove_file(&lock).unwrap();
    client.edit_index(&repository, &request).await.unwrap();
    assert_eq!(source.git(&["show", ":file.txt"]), "after");
    assert!(!lock.exists());
}
