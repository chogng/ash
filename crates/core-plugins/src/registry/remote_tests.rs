use std::time::Duration;
use tempfile::TempDir;
use url::Url;

use super::RemoteExtensionsConfig;

#[test]
fn production_registry_requires_https_and_a_trusted_root() {
    let cache = TempDir::new().unwrap();
    let metadata = Url::parse("http://marketplace.example/metadata/").unwrap();
    let targets = Url::parse("https://marketplace.example/targets/").unwrap();

    assert!(
        RemoteExtensionsConfig::new(metadata, targets.clone(), b"root".to_vec(), cache.path())
            .is_err()
    );
    assert!(
        RemoteExtensionsConfig::new(
            Url::parse("https://marketplace.example/metadata/").unwrap(),
            targets,
            Vec::new(),
            cache.path(),
        )
        .is_err()
    );
}

#[test]
fn production_registry_exposes_only_pinned_remote_endpoints() {
    let cache = TempDir::new().unwrap();
    let metadata = Url::parse("https://marketplace.example/metadata/").unwrap();
    let targets = Url::parse("https://marketplace.example/targets/").unwrap();
    let config = RemoteExtensionsConfig::new(
        metadata.clone(),
        targets.clone(),
        b"root".to_vec(),
        cache.path(),
    )
    .unwrap()
    .with_allowed_publishers(["example".to_owned()])
    .unwrap();

    assert_eq!(config.metadata_base_url(), &metadata);
    assert_eq!(config.targets_base_url(), &targets);
    assert_eq!(config.catalog_refresh_interval(), Duration::from_secs(300));
    assert!(
        config
            .clone()
            .with_allowed_publishers(["example".to_owned(), "example".to_owned()])
            .is_err()
    );
    assert!(
        config
            .clone()
            .with_catalog_refresh_interval(Duration::from_secs(30))
            .is_err()
    );
    assert!(
        config
            .with_catalog_refresh_interval(Duration::from_secs(900))
            .is_ok()
    );
}

#[test]
fn product_runtime_trust_requires_explicit_publisher_and_pinned_root() {
    let root = TempDir::new().unwrap();
    let config = RemoteExtensionsConfig::new(
        Url::parse("https://example.com/metadata/").unwrap(),
        Url::parse("https://example.com/targets/").unwrap(),
        b"root-a".to_vec(),
        root.path(),
    )
    .unwrap();
    assert!(config.product_runtime_authority("ash.sample").is_none());
    let trusted = config
        .clone()
        .with_product_runtime_publishers(["ash".into()])
        .unwrap();
    assert!(trusted.product_runtime_authority("ash.sample").is_some());
    assert!(trusted.product_runtime_authority("other.sample").is_none());
    assert!(
        trusted
            .product_runtime_authority("ash-impostor.sample")
            .is_none()
    );
    assert!(
        config
            .clone()
            .with_product_runtime_publishers(["ash".into(), "ash".into()])
            .is_err()
    );
    assert!(
        config
            .with_product_runtime_publishers(["ash/other".into()])
            .is_err()
    );
    let other_root = RemoteExtensionsConfig::new(
        Url::parse("https://example.com/metadata/").unwrap(),
        Url::parse("https://example.com/targets/").unwrap(),
        b"root-b".to_vec(),
        root.path(),
    )
    .unwrap()
    .with_product_runtime_publishers(["ash".into()])
    .unwrap();
    assert_ne!(
        trusted.product_runtime_authority("ash.sample"),
        other_root.product_runtime_authority("ash.sample")
    );
}

#[test]
fn verified_developer_requires_a_pinned_publisher_and_exact_name() {
    let root = TempDir::new().unwrap();
    let config =
        RemoteExtensionsConfig::from_directory(root.path(), b"root".to_vec(), root.path()).unwrap();
    assert!(!config.verifies_developer("ash/docs", "Ash"));
    let config = config
        .with_verified_developers(std::collections::BTreeMap::from([(
            "ash".into(),
            "Ash".into(),
        )]))
        .unwrap();
    assert!(config.verifies_developer("ash/docs", "Ash"));
    assert!(!config.verifies_developer("other/docs", "Ash"));
    assert!(!config.verifies_developer("ash/docs", "Someone else"));
    assert!(config.product_runtime_authority("ash.docs").is_none());
}

#[test]
fn signed_listing_checks_developer_and_calendar_date() {
    let mut value = serde_json::json!({
        "description": {"en": "Read a file."}, "overview": {"en": "Ask about tables."},
        "developer": "Ash", "updatedAt": "2024-02-29", "recommendationRank": 2, "verified": true
    });
    let listing = super::package_listing(&value).unwrap();
    assert_eq!(listing.developer.as_deref(), Some("Ash"));
    assert_eq!(listing.updated_at.as_deref(), Some("2024-02-29"));
    assert_eq!(listing.recommendation_rank.unwrap().get(), 2);
    value["recommendationRank"] = serde_json::json!(0);
    assert!(super::package_listing(&value).is_none());
    value["recommendationRank"] = serde_json::Value::Null;
    value["updatedAt"] = serde_json::json!("2025-02-29");
    assert!(super::package_listing(&value).is_none());
    value["updatedAt"] = serde_json::json!("2026-12-12");
    value["developer"] = serde_json::json!("Ash\nVerified");
    assert!(super::package_listing(&value).is_none());
}

#[test]
fn signed_listing_requires_distinct_bounded_copy_for_each_language() {
    let mut value = serde_json::json!({
        "description": {"en": "Read a file.", "zh-CN": "读取文件。"},
        "overview": {"en": "Ask about tables.", "zh-CN": "询问表格内容。"}
    });
    let listing = super::package_listing(&value).unwrap();
    assert_eq!(listing.description["en"], "Read a file.");
    assert_eq!(listing.overview["zh-CN"], "询问表格内容。");
    for invalid in [
        serde_json::json!(" "),
        serde_json::json!("Read a file."),
        serde_json::json!(123),
        serde_json::json!("x".repeat(4097)),
    ] {
        value["overview"]["en"] = invalid;
        assert!(super::package_listing(&value).is_none());
    }
    value["overview"] = serde_json::json!({"en": "Ask about tables."});
    assert!(super::package_listing(&value).is_none());
}

fn sample_target() -> super::RemotePackageTarget {
    super::RemotePackageTarget {
        mcp_downloads: None,
        icon: None,
        download: Default::default(),
        name: tough::TargetName::new("packages/acme/demo/1.0.0.zip").unwrap(),
        package: crate::PackageRef {
            id: "acme/demo".into(),
            version: "1.0.0".into(),
            digest: format!("sha256:{}", "a".repeat(64)),
        },
        signed_length: 240,
        archive_sha256: [42; 32],
        stats: super::PackageFileStats::for_archive(1, 32).unwrap(),
    }
}

#[test]
fn download_counts_only_missing_verified_platform_archives_once() {
    let mut selected = sample_target();
    let root = tempfile::tempdir().unwrap();
    let cached = |digest: &str| crate::mcp_runtime::cached(root.path(), digest);
    assert_eq!(selected.download_size(&cached), None);
    let hash = format!("{:x}", <sha2::Sha256 as sha2::Digest>::digest(b"shared"));
    let options = serde_json::json!([
        {"target":"different-host","sha256":"a".repeat(64),"sizeBytes":99},
        {"target":crate::mcp_runtime::target(),"sha256":hash,"sizeBytes":6}
    ]);
    selected.mcp_downloads = Some(
        serde_json::from_value(serde_json::json!([
            options, options, [{"target":"any","sha256":"b".repeat(64),"sizeBytes":4}]
        ]))
        .unwrap(),
    );
    assert_eq!(selected.download_size(&cached), Some(250));
    std::fs::write(root.path().join(&hash), b"broken").unwrap();
    assert_eq!(selected.download_size(&cached), Some(250));
    std::fs::write(root.path().join(&hash), b"shared").unwrap();
    assert_eq!(selected.download_size(&cached), Some(244));
    selected.mcp_downloads.as_mut().unwrap()[2][0].size_bytes = None;
    assert_eq!(selected.download_size(&cached), None);
    selected.mcp_downloads = Some(vec![]);
    assert_eq!(selected.download_size(&cached), Some(240));
}

#[test]
fn refresh_must_preserve_the_exact_selected_bundle_even_at_the_same_version() {
    let selected = sample_target();
    let mut refreshed = selected.clone();
    assert!(refreshed.same_bundle(&selected));
    refreshed.archive_sha256[0] ^= 1;
    assert!(!refreshed.same_bundle(&selected));
    refreshed = selected.clone();
    refreshed.stats.file_count += 1;
    assert!(!refreshed.same_bundle(&selected));
    refreshed = selected.clone();
    refreshed.package.digest = format!("sha256:{}", "b".repeat(64));
    assert!(!refreshed.same_bundle(&selected));
    refreshed = selected.clone();
    refreshed.download = serde_json::from_value(serde_json::json!({
        "signing": {"key_id":"k", "algorithm":"RSA_PKCS1_SHA256", "sha256":"digest", "signature":"sig"}
    })).unwrap();
    assert!(!refreshed.same_bundle(&selected));
    assert!(!selected.same_bundle(&refreshed));
}

#[test]
fn signed_registry_verifies_archives_before_install_and_update() {
    use crate::ExtensionPackageManager;
    use crate::ExtensionPackageService;
    use crate::ExtensionSource;
    use crate::ExtensionSources;
    use crate::ExtensionsClientError;
    use crate::ExtensionsRemoteClient;
    use crate::InstallPackageRequest;
    use crate::UpdatePackageRequest;
    use ash_utils_plugins::ExtensionSourceId;
    use base64::Engine;
    use base64::engine::general_purpose::STANDARD;
    use http_test_support::Server;
    use serde_json::Value;
    use std::sync::Arc;
    use std::sync::atomic::AtomicUsize;
    use std::sync::atomic::Ordering;

    // All four versions have the same valid ZIP, signed TUF digest and expanded
    // contents. Only the detached signature policy distinguishes them.
    let fixture: Value =
        serde_json::from_str(include_str!("../../testdata/signed_archives.json")).unwrap();
    let archive = STANDARD
        .decode(fixture["archive_base64"].as_str().unwrap())
        .unwrap();
    let archive_size = archive.len() as u64;
    let files = fixture["files"].as_object().unwrap().clone();
    let root = serde_json::to_vec(&files["/metadata/1.root.json"]).unwrap();
    let fetches = Arc::new(AtomicUsize::new(0));
    let requests = Arc::clone(&fetches);
    let reads = Arc::new(AtomicUsize::new(0));
    let server_reads = Arc::clone(&reads);
    let server = Server::route(move |line, stream| {
        server_reads.fetch_add(1, Ordering::SeqCst);
        let path = line
            .strip_prefix("GET ")
            .unwrap()
            .strip_suffix(" HTTP/1.1")
            .unwrap();
        if path == "/metadata/ps/plugins/signing-keys"
            && requests.fetch_add(1, Ordering::SeqCst) == 0
        {
            stream
                .write_all(&http_test_support::response(503, ""))
                .unwrap();
            return;
        }
        let bytes = if path.starts_with("/targets/packages/ash/review/") && path.ends_with(".zip") {
            archive.clone()
        } else if let Some(value) = files.get(path) {
            serde_json::to_vec(value).unwrap()
        } else {
            stream
                .write_all(&http_test_support::response(404, ""))
                .unwrap();
            return;
        };
        write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            bytes.len()
        )
        .unwrap();
        stream.write_all(&bytes).unwrap();
    });
    let temp = TempDir::new().unwrap();
    let origin = Url::parse(&server.url()).unwrap();
    let cache = temp.path().join("cache");
    let config = RemoteExtensionsConfig::new(
        origin.join("metadata/").unwrap(),
        origin.join("targets/").unwrap(),
        root,
        &cache,
    )
    .unwrap()
    .with_tls_root_certificates(vec![http_test_support::CA_DER.to_vec()])
    .unwrap();
    let registry = Arc::new(ExtensionsRemoteClient::new(config));
    let sources = ExtensionSources::new([(
        ExtensionSourceId::new("test").unwrap(),
        registry as Arc<dyn ExtensionSource>,
    )])
    .unwrap();
    let manager = ExtensionPackageManager::open(temp.path().join("manager"), sources).unwrap();
    let details = manager
        .get(crate::GetPackageRequest {
            force_refresh: false,
            package_id: "ash.review@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    assert_eq!(details.archive_size_bytes, Some(archive_size));
    // A batch reuses the verified index, including matches past 200 missing IDs.
    let before = reads.load(Ordering::SeqCst);
    let mut ids: Vec<_> = (0..257).map(|i| format!("ash.item-{i}@test")).collect();
    ids.push("ash.review@test".into());
    let matches = manager.lookup(&ids).unwrap();
    assert_eq!(matches.packages.len(), 1);
    assert_eq!(matches.packages[0].id, "ash.review@test");
    assert_eq!(matches.packages[0].version, "4.0.0");
    assert_eq!(reads.load(Ordering::SeqCst), before);

    let install = |version: &str| {
        manager.install(InstallPackageRequest {
            package_id: "ash.review@test".into(),
            version: Some(version.into()),
        })
    };
    assert_eq!(
        install("4.0.0"),
        Err(ExtensionsClientError::package_untrusted())
    );
    assert!(
        manager
            .list_installed(Default::default())
            .unwrap()
            .is_empty()
    );
    let original = install("1.0.0").unwrap();
    assert_eq!(fetches.load(Ordering::SeqCst), 0);

    let update = |version: &str| {
        manager.update(UpdatePackageRequest {
            installation_id: original.installation_id.clone(),
            version: Some(version.into()),
        })
    };
    // A transient key service failure must not silently install a signed
    // version as unsigned, even when the same artifact is already on disk.
    assert_eq!(update("2.0.0"), Err(ExtensionsClientError::unavailable()));
    assert_eq!(fetches.load(Ordering::SeqCst), 1);
    assert_eq!(
        manager.list_installed(Default::default()).unwrap(),
        [original.clone()]
    );
    assert_eq!(
        update("3.0.0"),
        Err(ExtensionsClientError::package_untrusted())
    );
    assert_eq!(
        manager.list_installed(Default::default()).unwrap(),
        [original.clone()]
    );
    assert_eq!(fetches.load(Ordering::SeqCst), 2);
    assert!(
        !cache
            .join("repository/targets/packages/ash/review/3.0.0.zip")
            .exists()
    );
    let updated = update("2.0.0").unwrap();
    assert_eq!(updated.package.version, "2.0.0");
    assert_eq!(
        manager.list_installed(Default::default()).unwrap(),
        [updated]
    );
    assert_eq!(fetches.load(Ordering::SeqCst), 2);
    assert!(
        cache
            .join("repository/targets/packages/ash/review/2.0.0.zip")
            .is_file()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn registry_uses_the_host_runtime_without_blocking_its_only_worker() {
    let host = tokio::runtime::Handle::current().id();
    tokio::spawn(async move {
        super::run_remote(async {
            assert_eq!(tokio::runtime::Handle::current().id(), host);
            tokio::time::timeout(Duration::from_secs(2), tokio::spawn(async {}))
                .await
                .unwrap()
                .unwrap();
            Ok(())
        })
        .unwrap();
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn registry_does_not_nest_a_runtime_in_a_single_threaded_caller() {
    super::run_remote(async {
        tokio::time::sleep(Duration::from_millis(1)).await;
        Ok(())
    })
    .unwrap();
}
