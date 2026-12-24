use super::GitPreviewStore;
use super::Lru;
use crate::GitClient;
use crate::test_support::TestRepository;
use std::sync::Arc;

#[test]
fn cache_reuses_exact_pairs_and_evicts_by_bytes_and_recency() {
    let store = GitPreviewStore::default();
    let first = store.delta("base\n", "first\n").unwrap();
    let second = store.delta("base\n", "other\n").unwrap();
    assert!(!Arc::ptr_eq(&first, &second));
    assert!(Arc::ptr_eq(
        &first,
        &store.delta("base\n", "first\n").unwrap()
    ));
    assert!(!Arc::ptr_eq(
        &first,
        &store.delta("base\n", "first\r\n").unwrap()
    ));
    let mut cache = Lru::<u32, (), 4>::default();
    for key in [1, 2] {
        cache.insert(key, Arc::new(()), 2);
    }
    assert!(cache.get(&1).is_some());
    cache.insert(3, Arc::new(()), 2);
    assert!(cache.get(&2).is_none());
    cache.insert(4, Arc::new(()), 5);
    assert!(cache.get(&4).is_none());
    assert_eq!(cache.bytes, 4);
}

#[tokio::test]
async fn packed_and_loose_objects_match_and_replace_refs_bypass_cached_blobs() {
    let repo = TestRepository::init();
    repo.write("sample", "alpha");
    repo.commit_all("initial");
    let id =
        gix_hash::ObjectId::from_hex(repo.git(&["rev-parse", "HEAD:sample"]).trim().as_bytes())
            .unwrap();
    let client = GitClient::system();
    let opened = client.open_repository(repo.root()).await.unwrap();
    for packed in [false, true] {
        if packed {
            repo.git(&["repack", "-ad"]);
        }
        let store = GitPreviewStore::default();
        let read = |limit| store.read_blobs(&opened, &[id], limit, 2048);
        let bytes = read(256).unwrap();
        assert_eq!(bytes[0].as_slice(), b"alpha");
        assert!(Arc::ptr_eq(&bytes[0], &read(256).unwrap()[0]));
        assert!(read(4).is_none());
        if packed {
            repo.write("sample", "other");
            repo.commit_all("next");
            repo.git(&["replace", "HEAD~:sample", "HEAD:sample"]);
            assert!(read(256).is_none());
            repo.git(&["pack-refs", "--all"]);
            assert!(read(256).is_none());
        }
    }
}

#[test]
fn preview_version_tracks_external_git_inputs_and_rejects_uncertain_states() {
    use super::GitPreviewVersion;
    let repo = TestRepository::init();
    repo.write("sample", "base");
    repo.commit_all("base");
    let version = || GitPreviewVersion::capture(repo.root());
    let first = version().unwrap();
    repo.write("sample", "edit");
    assert!(version().as_ref() == Some(&first));
    repo.git(&["add", "sample"]);
    let staged = version().unwrap();
    assert!(first != staged);
    repo.git(&["branch", "other"]);
    repo.git(&["symbolic-ref", "HEAD", "refs/heads/other"]);
    let switched = version().unwrap();
    assert!(staged != switched);
    repo.write(".git/info/exclude", "ignored\n");
    assert!(version().as_ref() != Some(&switched));
    repo.write(".git/index.lock", "");
    assert!(version().is_none());
}

#[tokio::test]
async fn preview_validates_reverts_and_staged_only_edits_before_status_reuse() {
    let repo = TestRepository::init();
    repo.write("staged", "base\n");
    repo.write("work", "base\n");
    repo.commit_all("base");
    repo.write("staged", "staged\n");
    repo.git(&["add", "staged"]);
    repo.write("work", "edit\n");
    let client = GitClient::system();
    let repository = client.open_repository(repo.root()).await.unwrap();
    let status = client.preview_snapshot(&repository).await.unwrap();
    let store = GitPreviewStore::default();
    let read = || {
        client.preview_files(
            &store,
            &repository,
            status.changes(),
            std::path::Path::new(""),
            4096,
            8192,
        )
    };
    let first = read().await.unwrap();
    assert_eq!(first.len(), 2);
    for change in status.changes() {
        assert!(change.can_refresh_preview());
        assert!(change.preview_still_matches(&repository, &first[change.path()]));
    }
    repo.write("work", "base\r\n");
    repo.write("staged", "edited\n");
    let second = read().await.unwrap();
    for change in status.changes() {
        assert!(!change.preview_still_matches(&repository, &second[change.path()]));
    }
}

#[test]
fn baselines_preserve_exact_line_endings_and_refresh_only_proven_replacements() {
    use crate::GitPreviewDelta;
    let store = GitPreviewStore::default();
    let before = "first\nold\nlast\n";
    let prior = store.delta(before, "first\none\nlast\n").unwrap();
    let current = "first\nlonger\nlast\n";
    let next = prior.refresh(before, current).unwrap();
    assert_eq!(next.edits[0].replacement.as_deref(), Some("longer"));
    assert_eq!(prior.edits[0].replacement.as_deref(), Some("one"));
    assert_eq!(next.baseline_id, prior.baseline_id);
    let crlf = store.delta("first\r\nold\r\nlast\r\n", current).unwrap();
    assert_ne!(crlf.baseline_id, next.baseline_id);
    for after in [
        "first\nold\nlast\n",
        "first\n last \nlast\n",
        "first\nnew\nlast",
        "first\nnew\nchanged\n",
        "first\nadded\nnew\nlast\n",
        "first\r\nnew\r\nlast\r\n",
    ] {
        assert!(prior.refresh(before, after).is_none(), "{after:?}");
        let actual = store.delta(before, after);
        let Some(expected) = GitPreviewDelta::between(before, after) else {
            assert!(
                actual.is_none(),
                "a larger delta must still use the full-text fallback"
            );
            continue;
        };
        let actual = actual.unwrap();
        assert_eq!(actual.trim_compatible, expected.trim_compatible);
        assert_eq!(actual.crlf, expected.crlf);
        assert_eq!(actual.edits.len(), expected.edits.len());
        for (left, right) in actual.edits.iter().zip(&expected.edits) {
            assert_eq!(
                (left.start, left.end, &left.replacement),
                (right.start, right.end, &right.replacement)
            );
        }
    }
}

#[test]
fn refreshing_a_multiline_replacement_preserves_utf8_offsets_and_trim_alignment() {
    let store = GitPreviewStore::default();
    let before = "head\nline\nfoot";
    let previous = store
        .delta(before, "head\nalpha\nbeta\ngamma\nfoot")
        .unwrap();
    let after = "head\n\u{1f680}\nbeta\n\u{53d8}\u{66f4}\nfoot";
    let refreshed = previous.refresh(before, after).unwrap();
    assert_eq!(
        refreshed.edits[0].replacement.as_deref(),
        Some("\u{1f680}\nbeta\n\u{53d8}\u{66f4}")
    );
    assert!(
        previous
            .refresh(before, "head\nalpha\nbeta\n\u{feff}line\nfoot")
            .is_none()
    );
}
