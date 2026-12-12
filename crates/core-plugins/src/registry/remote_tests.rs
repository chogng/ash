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
    assert!(config.product_runtime_authority("ash.academy").is_none());
    let trusted = config
        .clone()
        .with_product_runtime_publishers(["ash".into()])
        .unwrap();
    assert!(trusted.product_runtime_authority("ash.academy").is_some());
    assert!(trusted.product_runtime_authority("other.academy").is_none());
    assert!(
        trusted
            .product_runtime_authority("ash-impostor.academy")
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
        trusted.product_runtime_authority("ash.academy"),
        other_root.product_runtime_authority("ash.academy")
    );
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

#[test]
fn refresh_must_preserve_the_exact_selected_bundle_even_at_the_same_version() {
    let selected = super::RemotePackageTarget {
        icon: None,
        name: tough::TargetName::new("packages/acme/demo/1.0.0.zip").unwrap(),
        package: crate::PackageRef {
            id: "acme/demo".into(),
            version: "1.0.0".into(),
            digest: format!("sha256:{}", "a".repeat(64)),
        },
        signed_length: 240,
        archive_sha256: [42; 32],
        stats: super::PackageFileStats::for_archive(1, 32).unwrap(),
    };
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
}
