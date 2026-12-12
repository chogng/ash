use std::fs;
use std::time::Duration;
use std::time::SystemTime;

use super::RemoteExtensionsConfig;
use super::refresh_marker;
use super::remaining_freshness;
use tempfile::TempDir;

#[test]
fn freshness_survives_reopen_without_renewing_or_crossing_sources() {
    let root = TempDir::new().unwrap();
    let cache = root.path().join("cache");
    let config = RemoteExtensionsConfig::from_directory(root.path(), vec![1], &cache).unwrap();
    let repository = cache.join("repository");
    fs::create_dir_all(&repository).unwrap();
    assert_eq!(remaining_freshness(&config), None);
    let marker = fs::File::create(repository.join(refresh_marker(&config))).unwrap();
    let now = SystemTime::now();
    marker.set_modified(now - Duration::from_secs(240)).unwrap();
    let reopened = RemoteExtensionsConfig::from_directory(root.path(), vec![1], &cache).unwrap();
    let remaining = remaining_freshness(&reopened).unwrap();
    assert!(remaining <= Duration::from_secs(60));
    assert!(remaining > Duration::from_secs(50));
    for changed in [
        RemoteExtensionsConfig::from_directory(root.path(), vec![2], &cache).unwrap(),
        RemoteExtensionsConfig::from_directory(&repository, vec![1], &cache).unwrap(),
        reopened
            .with_catalog_refresh_interval(Duration::from_secs(120))
            .unwrap(),
    ] {
        assert_eq!(remaining_freshness(&changed), None);
    }
    marker.set_modified(now - Duration::from_secs(300)).unwrap();
    assert_eq!(remaining_freshness(&config), None);
    marker
        .set_modified(now + Duration::from_secs(3600))
        .unwrap();
    assert_eq!(remaining_freshness(&config), None);
}
