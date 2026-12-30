use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::mpsc;
use std::time::Duration;

use crate::AcquireCapabilityRequest;
use crate::AvailableCapability;
use crate::CapabilityKind;
use crate::DownloadPackageRequest;
use crate::ExtensionPackageCapability;
use crate::ExtensionPackagePayload;
use crate::ExtensionPackageService;
use crate::ExtensionSource;
use crate::ExtensionsClientError;
use crate::GetPackageRequest;
use crate::InstallPackageRequest;
use crate::ListInstalledRequest;
use crate::OpenResourceRequest;
use crate::PackageDetails;
use crate::PackageRef;
use crate::PackageSummary;
use crate::ReleaseCapabilityRequest;
use crate::SearchPackagesRequest;
use crate::SearchPackagesResult;
use crate::UninstallMode;
use crate::UninstallPackageRequest;
use crate::UpdatePackageRequest;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use sha2::Digest;
use sha2::Sha256;

use super::ExtensionPackageManager;

const SKILL_CONTENT: &[u8] = b"# Demo skill\n";
const MCP_DEFINITION: &[u8] = br#"{
  "schemaVersion": 1,
  "transport": "stdio",
  "command": "server/demo",
  "args": ["--stdio"]
}"#;
const MCP_EXECUTABLE: &[u8] = b"#!/bin/sh\n";

#[test]
fn extension_updates_skip_downgrades_and_prereleases_and_report_unavailable_sources() {
    let root = tempfile::tempdir().unwrap();
    let manager =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    let installed = manager
        .install(InstallPackageRequest {
            package_id: "demo@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    manager
        .set_update_policy(
            crate::ExtensionUpdatePolicy {
                auto_check_updates: true,
                auto_update: true,
            },
            0,
        )
        .unwrap();
    drop(manager);
    for latest in ["0.9.0", "1.0.0", "2.0.0-beta.1"] {
        let manager = ExtensionPackageManager::open(
            root.path(),
            providers(Arc::new(VersionProvider(latest))),
        )
        .unwrap();
        let checked = manager.check_for_updates().unwrap();
        assert!(checked.available.is_empty());
        assert!(checked.updated.is_empty());
        assert!(checked.failures.is_empty());
        assert_eq!(
            manager.list_installed(ListInstalledRequest {}).unwrap(),
            vec![installed.clone()]
        );
    }
    let manager =
        ExtensionPackageManager::open(root.path(), crate::ExtensionSources::new([]).unwrap())
            .unwrap();
    let checked = manager.check_for_updates().unwrap();
    assert!(!checked.checking);
    assert_eq!(checked.failures, vec!["demo@test"]);
    assert_eq!(
        manager.list_installed(ListInstalledRequest {}).unwrap(),
        vec![installed]
    );
}

#[test]
fn scheduled_extension_updates_install_from_the_persisted_profile_policy() {
    let root = tempfile::tempdir().unwrap();
    let manager =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    manager
        .install(InstallPackageRequest {
            package_id: "demo@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    manager
        .set_update_policy(
            crate::ExtensionUpdatePolicy {
                auto_check_updates: true,
                auto_update: true,
            },
            0,
        )
        .unwrap();
    drop(manager);
    let manager =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    manager
        .check_for_updates_if_due(&std::sync::atomic::AtomicBool::new(false))
        .unwrap();
    assert_eq!(manager.updates().unwrap().updated[0].version, "2.0.0");
    assert_eq!(
        manager.list_installed(ListInstalledRequest {}).unwrap()[0]
            .package
            .version,
        "2.0.0"
    );
}

#[test]
fn in_flight_automatic_update_does_not_restore_an_uninstalled_package() {
    let root = tempfile::tempdir().unwrap();
    let (registry, started, resume) = PausingRegistry::new();
    let manager = ExtensionPackageManager::open(root.path(), providers(registry)).unwrap();
    let installed = manager
        .install(InstallPackageRequest {
            package_id: "demo@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    manager
        .set_update_policy(
            crate::ExtensionUpdatePolicy {
                auto_check_updates: true,
                auto_update: true,
            },
            0,
        )
        .unwrap();

    std::thread::scope(|scope| {
        let update = scope
            .spawn(|| manager.check_for_updates_if_due(&std::sync::atomic::AtomicBool::new(false)));
        started.recv_timeout(Duration::from_secs(10)).unwrap();
        manager
            .uninstall(UninstallPackageRequest {
                installation_id: installed.installation_id,
                mode: UninstallMode::IfUnused,
            })
            .unwrap();
        assert_eq!(
            manager.list_installed(ListInstalledRequest {}).unwrap(),
            Vec::new()
        );
        resume.send(()).unwrap();
        update.join().unwrap().unwrap();
        assert!(manager.updates().unwrap().updated.is_empty());
    });
    assert_eq!(
        manager.list_installed(ListInstalledRequest {}).unwrap(),
        Vec::new()
    );
    drop(manager);
    let reopened =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    assert_eq!(
        reopened.list_installed(ListInstalledRequest {}).unwrap(),
        Vec::new()
    );
}

fn assert_same_release_after_reinstall(
    original: &crate::InstalledPackage,
    reinstalled: &crate::InstalledPackage,
) {
    // Reinstalling identical bytes starts a new installation, even when the ID is reused.
    let mut expected = original.clone();
    assert!(reinstalled.first_installed_at.is_some());
    expected.first_installed_at = reinstalled.first_installed_at;
    assert_eq!(reinstalled, &expected);
}

#[test]
fn in_flight_update_cannot_replace_a_reinstalled_copy_of_the_same_package() {
    let root = tempfile::tempdir().unwrap();
    let (registry, started, resume) = PausingRegistry::new();
    let manager = ExtensionPackageManager::open(root.path(), providers(registry)).unwrap();
    let request = InstallPackageRequest {
        package_id: "demo@test".into(),
        version: Some("1.0.0".into()),
    };
    let installed = manager.install(request.clone()).unwrap();
    let reinstalled = std::thread::scope(|scope| {
        let update = scope.spawn(|| {
            manager.update(UpdatePackageRequest {
                installation_id: installed.installation_id.clone(),
                version: Some("2.0.0".into()),
            })
        });
        started.recv_timeout(Duration::from_secs(10)).unwrap();
        manager
            .uninstall(UninstallPackageRequest {
                installation_id: installed.installation_id.clone(),
                mode: UninstallMode::IfUnused,
            })
            .unwrap();
        let reinstalled = manager.install(request).unwrap();
        assert_same_release_after_reinstall(&installed, &reinstalled);
        resume.send(()).unwrap();
        assert_eq!(
            update.join().unwrap().unwrap_err().kind(),
            crate::ExtensionsClientErrorKind::Remote(
                crate::ExtensionsErrorCode::InstallationNotFound
            )
        );
        reinstalled
    });
    assert_eq!(
        manager.list_installed(ListInstalledRequest {}).unwrap(),
        vec![reinstalled.clone()]
    );
    drop(manager);
    let reopened =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    assert_eq!(
        reopened.list_installed(ListInstalledRequest {}).unwrap(),
        vec![reinstalled]
    );
}

#[test]
fn in_flight_update_respects_deferred_uninstallation() {
    let root = tempfile::tempdir().unwrap();
    let (registry, started, resume) = PausingRegistry::new();
    let manager = ExtensionPackageManager::open(root.path(), providers(registry)).unwrap();
    let mut installed = manager
        .install(InstallPackageRequest {
            package_id: "demo@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    let acquired = manager
        .acquire_capability(AcquireCapabilityRequest {
            capability: installed.capabilities[0].reference.clone(),
        })
        .unwrap();
    std::thread::scope(|scope| {
        let update = scope.spawn(|| {
            manager.update(UpdatePackageRequest {
                installation_id: installed.installation_id.clone(),
                version: Some("2.0.0".into()),
            })
        });
        started.recv_timeout(Duration::from_secs(10)).unwrap();
        manager
            .uninstall(UninstallPackageRequest {
                installation_id: installed.installation_id.clone(),
                mode: UninstallMode::WhenUnused,
            })
            .unwrap();
        resume.send(()).unwrap();
        assert_eq!(
            update.join().unwrap().unwrap_err().kind(),
            crate::ExtensionsClientErrorKind::Remote(crate::ExtensionsErrorCode::InstallationInUse)
        );
    });
    installed.state = crate::InstallationState::PendingRemoval;
    assert_eq!(
        manager.list_installed(ListInstalledRequest {}).unwrap(),
        vec![installed]
    );
    assert!(
        manager
            .release_capability(ReleaseCapabilityRequest {
                lease_id: acquired.lease.id,
            })
            .unwrap()
            .installation_changed
    );
    assert_eq!(
        manager.list_installed(ListInstalledRequest {}).unwrap(),
        Vec::new()
    );
    drop(manager);
    let reopened =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    assert_eq!(
        reopened.list_installed(ListInstalledRequest {}).unwrap(),
        Vec::new()
    );
}

#[test]
fn in_flight_update_cannot_overwrite_a_completed_update() {
    let root = tempfile::tempdir().unwrap();
    let (registry, started, resume) = PausingRegistry::new();
    let manager = ExtensionPackageManager::open(root.path(), providers(registry)).unwrap();
    let installed = manager
        .install(InstallPackageRequest {
            package_id: "demo@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    let latest = std::thread::scope(|scope| {
        let update = scope.spawn(|| {
            manager.update(UpdatePackageRequest {
                installation_id: installed.installation_id.clone(),
                version: Some("2.0.0".into()),
            })
        });
        started.recv_timeout(Duration::from_secs(10)).unwrap();
        let latest = manager
            .update(UpdatePackageRequest {
                installation_id: installed.installation_id.clone(),
                version: Some("3.0.0".into()),
            })
            .unwrap();
        resume.send(()).unwrap();
        assert_eq!(
            update.join().unwrap().unwrap_err().kind(),
            crate::ExtensionsClientErrorKind::Remote(
                crate::ExtensionsErrorCode::InstallationNotFound
            )
        );
        latest
    });
    assert_eq!(
        manager.list_installed(ListInstalledRequest {}).unwrap(),
        vec![latest.clone()]
    );
    drop(manager);
    let reopened =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    assert_eq!(
        reopened.list_installed(ListInstalledRequest {}).unwrap(),
        vec![latest]
    );
}

#[test]
fn extension_update_checks_preserve_installs_until_automatic_updates_are_enabled() {
    let root = tempfile::tempdir().unwrap();
    let manager =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    let installed = manager
        .install(InstallPackageRequest {
            package_id: "demo@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    let checked = manager.check_for_updates().unwrap();
    assert_eq!(checked.available.len(), 1);
    assert_eq!(checked.available[0].current, installed.package);
    assert_eq!(checked.available[0].available.version, "2.0.0");
    assert!(checked.updated.is_empty());
    assert_eq!(
        manager.list_installed(ListInstalledRequest {}).unwrap(),
        vec![installed.clone()]
    );
    manager
        .set_update_policy(
            crate::ExtensionUpdatePolicy {
                auto_check_updates: true,
                auto_update: true,
            },
            checked.revision,
        )
        .unwrap();
    let updated = manager.check_for_updates().unwrap();
    assert!(updated.available.is_empty());
    assert!(updated.failures.is_empty());
    assert_eq!(updated.updated[0].version, "2.0.0");
    assert_eq!(
        manager
            .list_installed(ListInstalledRequest {})
            .unwrap()
            .len(),
        1
    );
    assert_ne!(
        manager.list_installed(ListInstalledRequest {}).unwrap()[0].installation_id,
        installed.installation_id
    );
    let reopened =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    assert!(reopened.updates().unwrap().policy.auto_update);
    assert_eq!(reopened.updates().unwrap().revision, 1);
}

#[test]
fn extension_update_policy_validates_revisions_and_scheduled_checks_obey_the_policy() {
    let root = tempfile::tempdir().unwrap();
    let manager =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    let disabled = crate::ExtensionUpdatePolicy {
        auto_check_updates: false,
        auto_update: false,
    };
    manager.set_update_policy(disabled.clone(), 0).unwrap();
    manager
        .check_for_updates_if_due(&std::sync::atomic::AtomicBool::new(false))
        .unwrap();
    assert_eq!(manager.updates().unwrap().last_checked_at, None);
    assert!(
        manager
            .set_update_policy(crate::ExtensionUpdatePolicy::default(), 0)
            .is_err()
    );
    assert!(
        manager
            .set_update_policy(
                crate::ExtensionUpdatePolicy {
                    auto_check_updates: false,
                    auto_update: true
                },
                1
            )
            .is_err()
    );
    assert_eq!(manager.updates().unwrap().policy, disabled);
    manager
        .set_update_policy(crate::ExtensionUpdatePolicy::default(), 1)
        .unwrap();
    manager
        .check_for_updates_if_due(&std::sync::atomic::AtomicBool::new(false))
        .unwrap();
    let checked = manager.updates().unwrap();
    assert!(checked.last_checked_at.is_some());
    let generation = manager.generation().unwrap();
    manager
        .check_for_updates_if_due(&std::sync::atomic::AtomicBool::new(false))
        .unwrap();
    assert_eq!(
        manager.generation().unwrap(),
        generation,
        "scheduled checks are hourly, including empty catalogs"
    );
}

#[test]
fn local_manager_persists_the_full_installed_state() {
    let root = tempfile::tempdir().unwrap();
    let registry = Arc::new(FakeRegistry);
    let manager = ExtensionPackageManager::open(root.path(), providers(registry.clone())).unwrap();
    let installed = manager
        .install(InstallPackageRequest {
            package_id: "demo@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    assert_eq!(installed.capabilities.len(), 1);
    assert_eq!(
        manager.list_installed(ListInstalledRequest {}).unwrap(),
        vec![installed.clone()]
    );

    let reopened = ExtensionPackageManager::open(root.path(), providers(registry)).unwrap();
    assert_eq!(
        reopened.list_installed(ListInstalledRequest {}).unwrap(),
        vec![installed]
    );
}

#[test]
fn updating_preserves_the_original_time_even_when_unknown_and_reinstall_starts_over() {
    for time in [Some(1234_u64), None] {
        let root = tempfile::tempdir().unwrap();
        let open = || {
            ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap()
        };
        let install = |manager: &ExtensionPackageManager| {
            manager
                .install(InstallPackageRequest {
                    package_id: "demo@test".into(),
                    version: Some("1.0.0".into()),
                })
                .unwrap()
        };
        let first = install(&open());
        assert!(first.first_installed_at.is_some());
        let path = root.path().join("manager-state.json");
        let mut state: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        let record = &mut state["installations"][&first.installation_id];
        if let Some(time) = time {
            record["firstInstalledAt"] = time.into();
        } else {
            record.as_object_mut().unwrap().remove("firstInstalledAt");
        }
        fs::write(&path, serde_json::to_vec(&state).unwrap()).unwrap();
        let manager = open();
        assert_eq!(install(&manager).first_installed_at, time);
        let upgraded = manager
            .update(UpdatePackageRequest {
                installation_id: first.installation_id,
                version: Some("2.0.0".into()),
            })
            .unwrap();
        assert_eq!(upgraded.first_installed_at, time);
        drop(manager);
        let manager = open();
        assert_eq!(
            manager.list_installed(ListInstalledRequest {}).unwrap()[0].first_installed_at,
            time
        );
        manager
            .uninstall(UninstallPackageRequest {
                installation_id: upgraded.installation_id,
                mode: UninstallMode::IfUnused,
            })
            .unwrap();
        assert!(install(&manager).first_installed_at.unwrap() > 1234);
    }
}

#[test]
fn historical_registry_payloads_remain_removable_without_becoming_ash_packages() {
    let root = tempfile::tempdir().unwrap();
    let manager =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    let current = manager
        .install(InstallPackageRequest {
            package_id: "demo@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    let original = manager
        .local_capability_sources(CapabilityKind::Skill)
        .unwrap()
        .remove(0);
    let artifact_root = original.package_root();
    let retired_root = root.path().join("retired-payload");
    fs::create_dir(&retired_root).unwrap();
    fs::create_dir(retired_root.join("skill")).unwrap();
    fs::copy(
        artifact_root.join("skill/SKILL.md"),
        retired_root.join("skill/SKILL.md"),
    )
    .unwrap();
    fs::write(
        retired_root.join("ash-open-vsx.json"),
        br#"{"registryRecord":"https://retired.invalid/package","archiveSha256":"historical"}"#,
    )
    .unwrap();
    let digest = package_digest_files(&[
        (
            "ash-open-vsx.json",
            &fs::read(retired_root.join("ash-open-vsx.json")).unwrap(),
        ),
        ("skill/SKILL.md", SKILL_CONTENT),
    ]);
    let destination = root
        .path()
        .join("artifacts")
        .join(digest.strip_prefix("sha256:").unwrap());
    fs::rename(retired_root, destination).unwrap();
    // Preserve the exact historical source-qualified identity in persistence. The current
    // source deliberately reuses that name, so source-name inference cannot revive the package.
    let state_path = root.path().join("manager-state.json");
    let mut state: serde_json::Value =
        serde_json::from_slice(&fs::read(&state_path).unwrap()).unwrap();
    let mut expected = current.clone();
    expected.package.digest = digest;
    expected.installation_id = crate::extension_packages_store::opaque_id(
        "ins",
        &[
            &expected.package.id,
            &expected.package.version,
            &expected.package.digest,
        ],
    );
    expected.capabilities[0].reference.id = crate::extension_packages_store::opaque_id(
        "cap",
        &[&expected.installation_id, "skill", "demo"],
    );
    let installations = state["installations"].as_object_mut().unwrap();
    let mut historical = installations.remove(&current.installation_id).unwrap();
    historical["package"]["digest"] = serde_json::json!(expected.package.digest);
    historical["installationId"] = serde_json::json!(expected.installation_id);
    historical["capabilities"][0]["descriptor"]["reference"]["id"] =
        serde_json::json!(expected.capabilities[0].reference.id);
    installations.insert(expected.installation_id.clone(), historical);
    fs::write(&state_path, serde_json::to_vec(&state).unwrap()).unwrap();
    drop(manager);
    let mut retired_package = expected.package.clone();
    retired_package.id = "demo".into();
    let retired_bytes = fs::metadata(
        root.path()
            .join("artifacts")
            .join(expected.package.digest.strip_prefix("sha256:").unwrap())
            .join("ash-open-vsx.json"),
    )
    .unwrap()
    .len()
        + SKILL_CONTENT.len() as u64;
    let provider = PayloadProvider(Arc::new(move || {
        let mut payload = FakePayload::new("1.0.0");
        payload.package = retired_package.clone();
        payload.file_count = 2;
        payload.size_bytes = retired_bytes;
        payload
    }));
    let reopened =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(provider))).unwrap();
    assert_eq!(
        reopened.list_installed(ListInstalledRequest {}).unwrap(),
        vec![expected.clone()]
    );
    assert_eq!(expected.package.id, "demo@test");
    assert!(
        reopened
            .local_capability_sources(CapabilityKind::Skill)
            .unwrap()
            .is_empty()
    );
    assert!(
        reopened
            .acquire_capability(AcquireCapabilityRequest {
                capability: expected.capabilities[0].reference.clone(),
            })
            .is_err()
    );
    // Existing verified retired bytes must still be rejected if a new source presents them.
    assert!(
        reopened
            .install(InstallPackageRequest {
                package_id: "demo@test".into(),
                version: Some("1.0.0".into()),
            })
            .is_err()
    );
    assert!(
        reopened
            .download(DownloadPackageRequest {
                package_id: "demo@test".into(),
                version: Some("1.0.0".into()),
            })
            .is_err()
    );
    reopened
        .uninstall(UninstallPackageRequest {
            installation_id: expected.installation_id,
            mode: UninstallMode::IfUnused,
        })
        .unwrap();
    assert!(
        reopened
            .list_installed(ListInstalledRequest {})
            .unwrap()
            .is_empty()
    );
}

#[test]
fn local_manager_updates_uninstalls_and_owns_resource_leases() {
    let root = tempfile::tempdir().unwrap();
    let manager =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    let mut installed = manager
        .install(InstallPackageRequest {
            package_id: "demo@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    let acquired = manager
        .acquire_capability(AcquireCapabilityRequest {
            capability: installed.capabilities[0].reference.clone(),
        })
        .unwrap();
    let resource = match &acquired.spec {
        crate::ActivationSpec::Skill(skill) => skill.resource.clone(),
        _ => panic!("expected Skill activation"),
    };
    let changes = manager.subscribe().unwrap();
    let updated = manager
        .update(UpdatePackageRequest {
            installation_id: installed.installation_id.clone(),
            version: Some("2.0.0".into()),
        })
        .unwrap();
    assert_eq!(updated.package.version, "2.0.0");
    assert!(installed.first_installed_at.is_some());
    assert_eq!(updated.first_installed_at, installed.first_installed_at);
    assert_eq!(changes.try_iter().count(), 1);
    installed.state = crate::InstallationState::PendingRemoval;
    let mut expected = vec![installed.clone(), updated.clone()];
    expected.sort_by(|left, right| left.installation_id.cmp(&right.installation_id));
    assert_eq!(
        manager.list_installed(ListInstalledRequest {}).unwrap(),
        expected
    );
    assert_eq!(
        manager
            .update(UpdatePackageRequest {
                installation_id: installed.installation_id,
                version: Some("3.0.0".into()),
            })
            .unwrap_err()
            .kind(),
        crate::ExtensionsClientErrorKind::Remote(crate::ExtensionsErrorCode::InstallationInUse)
    );
    let content = manager
        .open_resource(OpenResourceRequest {
            lease_id: acquired.lease.id.clone(),
            resource,
        })
        .unwrap();
    assert_eq!(STANDARD.decode(content.data_base64).unwrap(), SKILL_CONTENT);
    let release = manager
        .release_capability(ReleaseCapabilityRequest {
            lease_id: acquired.lease.id,
        })
        .unwrap();
    assert!(release.installation_changed);
    assert_eq!(
        manager.list_installed(ListInstalledRequest {}).unwrap(),
        vec![updated.clone()]
    );
    manager
        .uninstall(UninstallPackageRequest {
            installation_id: updated.installation_id,
            mode: UninstallMode::IfUnused,
        })
        .unwrap();
    assert!(
        manager
            .list_installed(ListInstalledRequest {})
            .unwrap()
            .is_empty()
    );
}

#[test]
fn releasing_the_last_lease_reports_and_publishes_deferred_removal() {
    let root = tempfile::tempdir().unwrap();
    let manager =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    let changes = manager.subscribe().unwrap();
    let installed = manager
        .install(InstallPackageRequest {
            package_id: "demo@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    assert_eq!(changes.recv().unwrap(), 2);
    let acquired = manager
        .acquire_capability(AcquireCapabilityRequest {
            capability: installed.capabilities[0].reference.clone(),
        })
        .unwrap();

    manager
        .uninstall(UninstallPackageRequest {
            installation_id: installed.installation_id,
            mode: UninstallMode::WhenUnused,
        })
        .unwrap();
    assert_eq!(changes.recv().unwrap(), 3);
    let artifacts = root.path().join("artifacts");
    assert_eq!(fs::read_dir(&artifacts).unwrap().count(), 1);
    assert_eq!(
        manager
            .list_installed(ListInstalledRequest {})
            .unwrap()
            .len(),
        1
    );

    let release = manager
        .release_capability(ReleaseCapabilityRequest {
            lease_id: acquired.lease.id,
        })
        .unwrap();
    assert!(release.installation_changed);
    assert_eq!(changes.recv().unwrap(), 4);
    assert_eq!(fs::read_dir(artifacts).unwrap().count(), 0);
    assert!(
        manager
            .list_installed(ListInstalledRequest {})
            .unwrap()
            .is_empty()
    );
}

#[test]
fn restart_finishes_pending_removal_without_sweeping_other_files() {
    let root = tempfile::tempdir().unwrap();
    let open =
        || ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    let manager = open();
    let installed = manager
        .install(InstallPackageRequest {
            package_id: "demo@test".into(),
            version: None,
        })
        .unwrap();
    let source = manager
        .local_capability_sources(CapabilityKind::Skill)
        .unwrap()
        .remove(0);
    let _lease = manager.acquire_local_source(&source).unwrap();
    manager
        .uninstall(UninstallPackageRequest {
            installation_id: installed.installation_id,
            mode: UninstallMode::WhenUnused,
        })
        .unwrap();
    drop(manager);
    assert!(source.package_root().exists());
    let unrelated = root.path().join("artifacts").join("a".repeat(64));
    fs::create_dir(&unrelated).unwrap();
    let reopened = open();
    assert!(
        reopened
            .list_installed(ListInstalledRequest {})
            .unwrap()
            .is_empty()
    );
    assert!(!source.package_root().exists());
    assert!(unrelated.exists());
}

#[test]
fn reinstalling_the_same_package_retires_its_previous_source_handles() {
    let root = tempfile::tempdir().unwrap();
    let manager =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    let install = || {
        manager
            .install(InstallPackageRequest {
                package_id: "demo@test".into(),
                version: Some("1.0.0".into()),
            })
            .unwrap()
    };
    let source = || {
        manager
            .local_capability_sources(CapabilityKind::Skill)
            .unwrap()
            .remove(0)
    };
    let first = install();
    let old = source();
    manager
        .uninstall(UninstallPackageRequest {
            installation_id: first.installation_id.clone(),
            mode: UninstallMode::WhenUnused,
        })
        .unwrap();
    assert_eq!(install().installation_id, first.installation_id);
    assert!(!manager.local_source_is_current(&old));
    assert!(manager.acquire_local_source(&old).is_err());
    assert!(manager.local_source_is_current(&source()));
}

#[test]
fn local_capability_sources_revalidate_the_immutable_artifact() {
    let root = tempfile::tempdir().unwrap();
    let manager =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    manager
        .install(InstallPackageRequest {
            package_id: "demo@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();

    let sources = manager
        .local_capability_sources(CapabilityKind::Skill)
        .unwrap();
    assert_eq!(sources.len(), 1);
    assert_eq!(sources[0].id(), "demo");
    let skill_root = sources[0].skill_root().unwrap();
    assert!(skill_root.first_installed_at.is_some());
    assert_eq!(
        skill_root.source_id(),
        "extension_packages-demo@test:skill-source:demo"
    );
    assert_eq!(skill_root.path, sources[0].host_path());
    assert_eq!(sources[0].runtime(), None);
    assert!(sources[0].language_ids().is_empty());
    assert_eq!(
        fs::read(sources[0].host_path().join("SKILL.md")).unwrap(),
        SKILL_CONTENT
    );

    assert!(manager.local_source_is_current(&sources[0]));
    fs::write(sources[0].host_path().join("SKILL.md"), b"tampered").unwrap();
    assert!(!manager.local_source_is_current(&sources[0]));
    assert!(manager.acquire_local_source(&sources[0]).is_err());
    assert!(
        manager
            .local_capability_sources(CapabilityKind::Skill)
            .is_err()
    );
}

#[test]
fn automatic_updates_require_review_for_new_or_unadvertised_mcp_processes() {
    struct ChangedProcess(bool);
    impl ExtensionSource for ChangedProcess {
        fn search(
            &self,
            request: SearchPackagesRequest,
        ) -> Result<SearchPackagesResult, ExtensionsClientError> {
            FakeRegistry.search(request)
        }
        fn get(&self, request: GetPackageRequest) -> Result<PackageDetails, ExtensionsClientError> {
            let mut details = FakeRegistry.get(request)?;
            details.package = StdioPayload::new(true).package;
            details.capabilities[0].kind = CapabilityKind::Mcp;
            details.capabilities[0].permissions = vec![if self.0 {
                "process:server/demo.mjs".into()
            } else {
                "process:server/demo".into()
            }];
            Ok(details)
        }
        fn download(
            &self,
            request: DownloadPackageRequest,
        ) -> Result<Box<dyn ExtensionPackagePayload>, ExtensionsClientError> {
            StdioRegistry.download(request)
        }
    }
    for advertised in [true, false] {
        let root = tempfile::tempdir().unwrap();
        let manager = ExtensionPackageManager::open(
            root.path(),
            providers(Arc::new(ChangedProcess(advertised))),
        )
        .unwrap();
        let installed = manager
            .install(InstallPackageRequest {
                package_id: "demo-mcp@test".into(),
                version: Some("1.0.0".into()),
            })
            .unwrap();
        assert_eq!(
            installed.capabilities[0].permissions,
            ["process:server/demo"]
        );
        manager
            .set_update_policy(
                crate::ExtensionUpdatePolicy {
                    auto_check_updates: true,
                    auto_update: true,
                },
                manager.updates().unwrap().revision,
            )
            .unwrap();
        let checked = manager.check_for_updates().unwrap();
        assert!(checked.updated.is_empty());
        assert_eq!(checked.available.len(), 1);
        assert_eq!(checked.failures.is_empty(), advertised);
        assert_eq!(
            manager.list_installed(ListInstalledRequest {}).unwrap(),
            vec![installed]
        );
    }
}

#[test]
fn packaged_stdio_mcp_uses_a_path_free_executable_resource() {
    let root = tempfile::tempdir().unwrap();
    let manager =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(StdioRegistry))).unwrap();
    let installed = manager
        .install(InstallPackageRequest {
            package_id: "demo-mcp@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    let acquired = manager
        .acquire_capability(AcquireCapabilityRequest {
            capability: installed.capabilities[0].reference.clone(),
        })
        .unwrap();
    let executable = match &acquired.spec {
        crate::ActivationSpec::Mcp(spec) => match &spec.transport {
            crate::McpTransportSpec::Stdio { executable, args } => {
                assert_eq!(args, &["--stdio"]);
                executable.clone()
            }
            _ => panic!("expected stdio MCP activation"),
        },
        _ => panic!("expected MCP activation"),
    };
    let content = manager
        .open_resource(OpenResourceRequest {
            lease_id: acquired.lease.id.clone(),
            resource: executable,
        })
        .unwrap();
    assert_eq!(
        STANDARD.decode(content.data_base64).unwrap(),
        MCP_EXECUTABLE
    );
    manager
        .release_capability(ReleaseCapabilityRequest {
            lease_id: acquired.lease.id,
        })
        .unwrap();
}

struct FakeRegistry;

/// Stops the new-version download so tests can finish a competing operation first.
struct PausingRegistry {
    started: mpsc::Sender<()>,
    resume: Mutex<mpsc::Receiver<()>>,
}

impl PausingRegistry {
    fn new() -> (Arc<Self>, mpsc::Receiver<()>, mpsc::Sender<()>) {
        let (started_tx, started_rx) = mpsc::channel();
        let (resume_tx, resume_rx) = mpsc::channel();
        (
            Arc::new(Self {
                started: started_tx,
                resume: Mutex::new(resume_rx),
            }),
            started_rx,
            resume_tx,
        )
    }
}

impl ExtensionSource for PausingRegistry {
    fn search(
        &self,
        request: SearchPackagesRequest,
    ) -> Result<SearchPackagesResult, ExtensionsClientError> {
        FakeRegistry.search(request)
    }

    fn get(&self, request: GetPackageRequest) -> Result<PackageDetails, ExtensionsClientError> {
        FakeRegistry.get(request)
    }

    fn download(
        &self,
        request: DownloadPackageRequest,
    ) -> Result<Box<dyn ExtensionPackagePayload>, ExtensionsClientError> {
        if request.version.as_deref() == Some("2.0.0") {
            self.started.send(()).unwrap();
            self.resume
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(10))
                .unwrap();
        }
        FakeRegistry.download(request)
    }
}

impl ExtensionSource for FakeRegistry {
    fn search(
        &self,
        _: SearchPackagesRequest,
    ) -> Result<SearchPackagesResult, ExtensionsClientError> {
        Ok(SearchPackagesResult {
            unavailable_sources: Vec::new(),
            packages: vec![PackageSummary {
                localized_descriptions: None,
                has_icon: false,
                updated_at: None,
                recommendation_rank: None,
                ui_targets: None,
                id: "demo".into(),
                version: "2.0.0".into(),
                package_type: "skill".into(),
                display_name: "Demo".into(),
                description: "Demo skill".into(),
            }],
        })
    }

    fn get(&self, request: GetPackageRequest) -> Result<PackageDetails, ExtensionsClientError> {
        let payload = FakePayload::new(request.version.as_deref().unwrap_or("2.0.0"));
        Ok(PackageDetails {
            localized_descriptions: None,
            localized_overviews: None,
            developer: None,
            updated_at: None,
            archive_size_bytes: None,
            download_size_bytes: None,
            ui_targets: None,
            package: payload.package.clone(),
            package_type: "skill".into(),
            display_name: "Demo".into(),
            description: "Demo skill".into(),
            license: "MIT".into(),
            source: crate::PackageSource::ThirdParty,
            upstream: None,
            capabilities: vec![AvailableCapability {
                mcp_preview: None,
                kind: CapabilityKind::Skill,
                id: "demo".into(),
                contract_version: "1".into(),
                permissions: Vec::new(),
                authentication_provider: None,
            }],
        })
    }

    fn download(
        &self,
        request: DownloadPackageRequest,
    ) -> Result<Box<dyn ExtensionPackagePayload>, ExtensionsClientError> {
        Ok(Box::new(FakePayload::new(
            request.version.as_deref().unwrap_or("2.0.0"),
        )))
    }
}

#[test]
fn managed_mcp_update_is_atomic_and_runtime_lives_until_the_last_user() {
    let root = tempfile::tempdir().unwrap();
    let open =
        || ExtensionPackageManager::open(root.path(), providers(Arc::new(StdioRegistry))).unwrap();
    let manager = open();
    let original = manager
        .install(InstallPackageRequest {
            package_id: "demo-mcp@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    let old_root = manager
        .local_capability_sources(CapabilityKind::Mcp)
        .unwrap()
        .remove(0)
        .package_root()
        .to_owned();
    let update = || UpdatePackageRequest {
        installation_id: original.installation_id.clone(),
        version: Some("2.0.0".into()),
    };
    assert!(manager.update(update()).is_err());
    assert!(old_root.exists());
    assert_eq!(
        manager.list_installed(ListInstalledRequest {}).unwrap(),
        vec![original.clone()]
    );
    let resolve = |kind| {
        assert_eq!(kind, crate::RuntimeKind::Node);
        Some(crate::McpInterpreter {
            package_root: std::env::current_exe()
                .unwrap()
                .parent()
                .unwrap()
                .to_owned(),
            path: std::env::current_exe().unwrap(),
            version: "24.0.0".into(),
            lease: Box::new(()),
        })
    };
    let manager = manager.with_mcp_interpreters(resolve);
    let updated = manager.update(update()).unwrap();
    assert!(!old_root.exists());
    let source = manager
        .local_capability_sources(CapabilityKind::Mcp)
        .unwrap()
        .remove(0);
    let launch = manager.mcp_launch(&source).unwrap();
    let private = launch.package_root().to_owned();
    assert_ne!(private, source.package_root());
    assert_eq!(
        fs::read(private.join("server/demo.mjs")).unwrap(),
        MCP_EXECUTABLE
    );
    assert_eq!(manager.mcp_launch(&source).unwrap().package_root(), private);
    drop(launch);
    drop(manager);
    assert!(!private.exists());
    let manager = open().with_mcp_interpreters(resolve);
    let source = manager
        .local_capability_sources(CapabilityKind::Mcp)
        .unwrap()
        .remove(0);
    let launch = manager.mcp_launch(&source).unwrap();
    let private = launch.package_root().to_owned();
    manager
        .uninstall(UninstallPackageRequest {
            installation_id: updated.installation_id,
            mode: UninstallMode::IfUnused,
        })
        .unwrap();
    assert!(manager.mcp_launch(&source).is_err());
    assert!(private.exists());
    drop(launch);
    assert!(!private.exists());
}

fn shared_dependency() -> (String, Vec<u8>) {
    let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(
        Vec::new(),
        flate2::Compression::default(),
    ));
    let body = br#"{"name":"shared","version":"1.0.0"}"#;
    let mut header = tar::Header::new_gnu();
    header.set_size(body.len() as u64);
    header.set_mode(0o644);
    header.set_cksum();
    tar.append_data(&mut header, "package/package.json", &body[..])
        .unwrap();
    let bytes = tar.into_inner().unwrap().finish().unwrap();
    (format!("{:x}", Sha256::digest(&bytes)), bytes)
}

#[test]
fn shared_mcp_cache_survives_restart_and_last_lease_then_is_collected() {
    let root = tempfile::tempdir().unwrap();
    let open = || {
        ExtensionPackageManager::open(root.path(), providers(Arc::new(StdioRegistry)))
            .unwrap()
            .with_mcp_interpreters(|_| {
                Some(crate::McpInterpreter {
                    package_root: std::env::current_exe()
                        .unwrap()
                        .parent()
                        .unwrap()
                        .to_owned(),
                    path: std::env::current_exe().unwrap(),
                    version: "24.0.0".into(),
                    lease: Box::new(()),
                })
            })
    };
    let manager = open();
    let (hash, bytes) = shared_dependency();
    let cache = root.path().join("mcp-runtimes");
    fs::create_dir_all(&cache).unwrap();
    let archive = cache.join(hash);
    fs::write(&archive, bytes).unwrap();
    fs::write(cache.join("unrelated"), b"leave me").unwrap();
    let install = |name: &str| {
        manager
            .install(InstallPackageRequest {
                package_id: format!("{name}@test"),
                version: Some("3.0.0".into()),
            })
            .unwrap()
    };
    let first = install("word");
    let second = install("slides");
    assert!(
        first.installed_size_bytes.unwrap()
            > 2 * StdioPayload::shared("word").expected_size_bytes()
    );
    drop(manager);
    let manager = open();
    manager
        .uninstall(UninstallPackageRequest {
            installation_id: first.installation_id,
            mode: UninstallMode::IfUnused,
        })
        .unwrap();
    assert!(archive.is_file());
    let source = manager
        .local_capability_sources(CapabilityKind::Mcp)
        .unwrap()
        .remove(0);
    let launch = manager.mcp_launch(&source).unwrap();
    let lease = manager
        .acquire_capability(AcquireCapabilityRequest {
            capability: second.capabilities[0].reference.clone(),
        })
        .unwrap()
        .lease;
    manager
        .uninstall(UninstallPackageRequest {
            installation_id: second.installation_id,
            mode: UninstallMode::WhenUnused,
        })
        .unwrap();
    assert!(archive.is_file());
    manager
        .release_capability(ReleaseCapabilityRequest { lease_id: lease.id })
        .unwrap();
    assert!(!archive.exists());
    assert!(cache.join("unrelated").exists());
    assert!(launch.package_root().exists());
}

struct StdioRegistry;

impl ExtensionSource for StdioRegistry {
    fn search(
        &self,
        _: SearchPackagesRequest,
    ) -> Result<SearchPackagesResult, ExtensionsClientError> {
        Ok(SearchPackagesResult {
            unavailable_sources: Vec::new(),
            packages: Vec::new(),
        })
    }

    fn get(&self, _: GetPackageRequest) -> Result<PackageDetails, ExtensionsClientError> {
        Err(ExtensionsClientError::storage())
    }

    fn download(
        &self,
        request: DownloadPackageRequest,
    ) -> Result<Box<dyn ExtensionPackagePayload>, ExtensionsClientError> {
        if request.version.as_deref() == Some("3.0.0") {
            return Ok(Box::new(StdioPayload::shared(&request.package_id)));
        }
        Ok(Box::new(StdioPayload::new(
            request.version.as_deref() == Some("2.0.0"),
        )))
    }
}

struct StdioPayload {
    definition: Vec<u8>,
    script: &'static str,
    package: PackageRef,
    capabilities: Vec<ExtensionPackageCapability>,
}

impl StdioPayload {
    fn shared(name: &str) -> Self {
        let mut payload = Self::new(true);
        let mut definition: serde_json::Value =
            serde_json::from_slice(&payload.definition).unwrap();
        definition["runtime"]["dependencies"] = serde_json::json!([{
            "name":"shared","version":"1.0.0","artifacts":[{"target":"any","sha256":shared_dependency().0}]
        }]);
        payload.definition = serde_json::to_vec(&definition).unwrap();
        payload.package.id = name.to_owned();
        payload.package.version = "3.0.0".to_owned();
        payload.package.digest = package_digest_files(&[
            ("mcp/package.json", &payload.definition),
            (payload.script, MCP_EXECUTABLE),
        ]);
        payload
    }

    fn new(managed: bool) -> Self {
        let (definition, script, version): (&[u8], _, _) = if managed {
            (br#"{"schemaVersion":1,"transport":"stdio","command":"server/demo.mjs","runtime":{"type":"node","version":">=20","dependencies":[]}}"#, "server/demo.mjs", "2.0.0")
        } else {
            (MCP_DEFINITION, "server/demo", "1.0.0")
        };
        Self {
            definition: definition.to_vec(),
            script,
            package: PackageRef {
                id: "demo-mcp".into(),
                version: version.into(),
                digest: package_digest_files(&[
                    ("mcp/package.json", definition),
                    (script, MCP_EXECUTABLE),
                ]),
            },
            capabilities: vec![ExtensionPackageCapability {
                kind: CapabilityKind::Mcp,
                id: "demo".into(),
                path: "mcp/package.json".into(),
                runtime: None,
                language_ids: Vec::new(),
            }],
        }
    }
}

impl ExtensionPackagePayload for StdioPayload {
    fn package(&self) -> &PackageRef {
        &self.package
    }

    fn capabilities(&self) -> &[ExtensionPackageCapability] {
        &self.capabilities
    }

    fn expected_file_count(&self) -> u64 {
        2
    }

    fn expected_size_bytes(&self) -> u64 {
        (self.definition.len() + MCP_EXECUTABLE.len()) as u64
    }

    fn copy_to(&self, destination: &Path) -> Result<(), ExtensionsClientError> {
        fs::create_dir(destination.join("mcp")).map_err(|_| ExtensionsClientError::storage())?;
        fs::create_dir(destination.join("server")).map_err(|_| ExtensionsClientError::storage())?;
        fs::write(destination.join("mcp/package.json"), &self.definition)
            .map_err(|_| ExtensionsClientError::storage())?;
        fs::write(destination.join(self.script), MCP_EXECUTABLE)
            .map_err(|_| ExtensionsClientError::storage())
    }
}

struct FakePayload {
    package: PackageRef,
    capabilities: Vec<ExtensionPackageCapability>,
    file_count: u64,
    size_bytes: u64,
    copy_barrier: Option<Arc<std::sync::Barrier>>,
}

impl FakePayload {
    fn new(version: &str) -> Self {
        Self {
            file_count: 1,
            size_bytes: SKILL_CONTENT.len() as u64,
            copy_barrier: None,
            package: PackageRef {
                id: "demo".into(),
                version: version.into(),
                digest: package_digest("skill/SKILL.md", SKILL_CONTENT),
            },
            capabilities: vec![ExtensionPackageCapability {
                kind: CapabilityKind::Skill,
                id: "demo".into(),
                path: "skill".into(),
                runtime: None,
                language_ids: Vec::new(),
            }],
        }
    }
}

impl ExtensionPackagePayload for FakePayload {
    fn package(&self) -> &PackageRef {
        &self.package
    }

    fn capabilities(&self) -> &[ExtensionPackageCapability] {
        &self.capabilities
    }

    fn expected_file_count(&self) -> u64 {
        self.file_count
    }

    fn expected_size_bytes(&self) -> u64 {
        self.size_bytes
    }

    fn copy_to(&self, destination: &Path) -> Result<(), ExtensionsClientError> {
        let skill = destination.join("skill");
        fs::create_dir(&skill).map_err(|_| ExtensionsClientError::storage())?;
        fs::write(skill.join("SKILL.md"), SKILL_CONTENT)
            .map_err(|_| ExtensionsClientError::storage())?;
        if let Some(barrier) = &self.copy_barrier {
            barrier.wait();
        }
        Ok(())
    }
}

fn package_digest(path: &str, contents: &[u8]) -> String {
    package_digest_files(&[(path, contents)])
}

fn package_digest_files(files: &[(&str, &[u8])]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"marketplace-package-v1\0");
    for (path, contents) in files {
        hasher.update((path.len() as u64).to_be_bytes());
        hasher.update(path.as_bytes());
        hasher.update((contents.len() as u64).to_be_bytes());
        hasher.update(contents);
    }
    format!("sha256:{}", hex(&hasher.finalize()))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn providers(provider: Arc<dyn ExtensionSource>) -> crate::ExtensionSources {
    crate::ExtensionSources::new([(
        ash_utils_plugins::ExtensionSourceId::new("test").unwrap(),
        provider,
    )])
    .unwrap()
}

#[test]
fn official_plugin_rename_replaces_the_installed_release_without_matching_other_sources() {
    struct Renamed;
    impl ExtensionSource for Renamed {
        fn search(
            &self,
            request: SearchPackagesRequest,
        ) -> Result<SearchPackagesResult, ExtensionsClientError> {
            FakeRegistry.search(request)
        }

        fn get(&self, request: GetPackageRequest) -> Result<PackageDetails, ExtensionsClientError> {
            let id = request.package_id.clone();
            let mut details = FakeRegistry.get(request)?;
            details.package.id = id;
            Ok(details)
        }

        fn download(
            &self,
            request: DownloadPackageRequest,
        ) -> Result<Box<dyn ExtensionPackagePayload>, ExtensionsClientError> {
            let mut payload = FakePayload::new(request.version.as_deref().unwrap());
            payload.package.id = request.package_id;
            Ok(Box::new(payload))
        }
    }

    assert_eq!(crate::plugin_successor("marketplace.docs@other"), None);
    let root = tempfile::tempdir().unwrap();
    let sources = crate::ExtensionSources::new([(
        ash_utils_plugins::ExtensionSourceId::new("ash").unwrap(),
        Arc::new(Renamed) as Arc<dyn ExtensionSource>,
    )])
    .unwrap();
    let manager = ExtensionPackageManager::open(root.path(), sources).unwrap();
    let old = manager
        .install(InstallPackageRequest {
            package_id: "marketplace.docs@ash".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    let check = manager.check_for_updates().unwrap();
    assert_eq!(check.available[0].current, old.package);
    assert_eq!(check.available[0].available.id, "ash.docs@ash");
    let new = manager
        .update(UpdatePackageRequest {
            installation_id: old.installation_id,
            version: Some("2.0.0".into()),
        })
        .unwrap();
    assert_eq!(new.package, check.available[0].available);
    assert_eq!(new.first_installed_at, old.first_installed_at);
    assert_eq!(
        manager.list_installed(ListInstalledRequest {}).unwrap(),
        vec![new]
    );
}

struct VersionProvider(&'static str);

impl ExtensionSource for VersionProvider {
    fn lookup(
        &self,
        names: &std::collections::BTreeSet<String>,
    ) -> Result<Vec<crate::PackageSummary>, ExtensionsClientError> {
        let template = self
            .search(SearchPackagesRequest::default())?
            .packages
            .remove(0);
        Ok(names
            .iter()
            .filter(|name| name.as_str() != "missing")
            .map(|name| crate::PackageSummary {
                id: name.clone(),
                ..template.clone()
            })
            .collect())
    }

    fn search_page(
        &self,
        request: crate::SearchPackagesPageRequest,
    ) -> Result<crate::SearchPackagesPageResult, ExtensionsClientError> {
        let found = self.search(request.search)?;
        Ok(crate::SearchPackagesPageResult {
            total: found.packages.len(),
            packages: found.packages,
            next_cursor: None,
        })
    }
    fn search(
        &self,
        request: SearchPackagesRequest,
    ) -> Result<SearchPackagesResult, ExtensionsClientError> {
        let mut result = FakeRegistry.search(request)?;
        for package in &mut result.packages {
            package.version = self.0.into();
        }
        Ok(result)
    }

    fn get(&self, mut request: GetPackageRequest) -> Result<PackageDetails, ExtensionsClientError> {
        request.version = Some(self.0.into());
        FakeRegistry.get(request)
    }

    fn download(
        &self,
        _: DownloadPackageRequest,
    ) -> Result<Box<dyn ExtensionPackagePayload>, ExtensionsClientError> {
        Ok(Box::new(FakePayload::new(self.0)))
    }
}

fn named_providers() -> crate::ExtensionSources {
    crate::ExtensionSources::new([
        (
            ash_utils_plugins::ExtensionSourceId::new("team").unwrap(),
            Arc::new(VersionProvider("1.0.0")) as Arc<dyn ExtensionSource>,
        ),
        (
            ash_utils_plugins::ExtensionSourceId::new("third-party").unwrap(),
            Arc::new(VersionProvider("2.0.0")) as Arc<dyn ExtensionSource>,
        ),
    ])
    .unwrap()
}

#[test]
fn lookup_batches_exact_installed_ids_without_a_search_limit() {
    let mut sources = named_providers();
    sources.providers.insert(
        ash_utils_plugins::ExtensionSourceId::new("offline").unwrap(),
        Arc::new(FakeRegistry),
    );
    let mut ids: Vec<_> = (0..257).map(|i| format!("ash.item-{i}@team")).collect();
    ids.extend([
        "ash.item-256@team".to_owned(),
        "ash.item-256@third-party".to_owned(),
        "missing@team".to_owned(),
        "ash.item-1@removed".to_owned(),
        "ash.item-1@offline".to_owned(),
    ]);
    let result = sources.lookup(&ids).unwrap();
    assert_eq!(result.packages.len(), 258);
    assert_eq!(result.unavailable_sources, ["offline"]);
    assert!(
        result
            .packages
            .iter()
            .any(|p| p.id == "ash.item-256@team" && p.version == "1.0.0")
    );
    assert!(
        result
            .packages
            .iter()
            .any(|p| p.id == "ash.item-256@third-party" && p.version == "2.0.0")
    );
    sources
        .disabled
        .insert(ash_utils_plugins::ExtensionSourceId::new("team").unwrap());
    let result = sources.lookup(&ids).unwrap();
    assert_eq!(result.packages.len(), 1);
    assert_eq!(result.packages[0].id, "ash.item-256@third-party");
    assert!(sources.lookup(&[]).unwrap().packages.is_empty());
}

#[test]
fn catalog_pages_route_one_source_and_reject_disabled_or_invalid_requests() {
    let mut sources = named_providers();
    let mut request = crate::SearchPackagesPageRequest {
        source_id: "team".into(),
        cursor: None,
        search: SearchPackagesRequest {
            query: "中".repeat(2000),
            limit: Some(30),
            ..Default::default()
        },
    };
    let page = sources.search_page(request.clone()).unwrap();
    assert_eq!(page.packages[0].id, "demo@team");
    assert_eq!(page.packages[0].version, "1.0.0");
    request.search.limit = Some(0);
    assert!(sources.search_page(request.clone()).is_err());
    request.search.limit = Some(30);
    request.source_id = "unknown".into();
    assert!(sources.search_page(request.clone()).is_err());
    request.source_id = "team".into();
    sources
        .disabled
        .insert(ash_utils_plugins::ExtensionSourceId::new("team").unwrap());
    assert!(sources.search_page(request).is_err());
}

#[test]
fn same_name_from_two_providers_retains_its_source_through_install_restart_and_update() {
    let root = tempfile::tempdir().unwrap();
    let manager = ExtensionPackageManager::open(root.path(), named_providers()).unwrap();
    let found = manager.search(SearchPackagesRequest::default()).unwrap();
    assert_eq!(
        found
            .packages
            .iter()
            .map(|package| (package.id.as_str(), package.version.as_str()))
            .collect::<Vec<_>>(),
        vec![("demo@team", "1.0.0"), ("demo@third-party", "2.0.0")]
    );
    let team = manager
        .install(InstallPackageRequest {
            package_id: "demo@team".into(),
            version: None,
        })
        .unwrap();
    let third_party = manager
        .install(InstallPackageRequest {
            package_id: "demo@third-party".into(),
            version: None,
        })
        .unwrap();
    assert_ne!(team.installation_id, third_party.installation_id);
    assert_ne!(
        team.capabilities[0].reference,
        third_party.capabilities[0].reference
    );
    let details = manager
        .get(GetPackageRequest {
            force_refresh: false,
            package_id: "demo@third-party".into(),
            version: None,
        })
        .unwrap();
    assert_eq!(details.package, third_party.package);
    drop(manager);
    let reopened = ExtensionPackageManager::open(root.path(), named_providers()).unwrap();
    let updated = reopened
        .update(UpdatePackageRequest {
            installation_id: team.installation_id.clone(),
            version: None,
        })
        .unwrap();
    assert_eq!(updated, team);
    assert_eq!(
        reopened
            .list_installed(ListInstalledRequest {})
            .unwrap()
            .len(),
        2
    );
    reopened
        .uninstall(UninstallPackageRequest {
            installation_id: team.installation_id,
            mode: UninstallMode::IfUnused,
        })
        .unwrap();
    assert_eq!(
        reopened.list_installed(ListInstalledRequest {}).unwrap(),
        vec![third_party]
    );
}

#[test]
fn provider_routing_rejects_unknown_sources_and_mismatched_identity_or_version_before_installing() {
    let root = tempfile::tempdir().unwrap();
    let manager = ExtensionPackageManager::open(root.path(), named_providers()).unwrap();
    for (id, version) in [
        ("demo", None),
        ("demo@unknown", None),
        ("wrong@team", None),
        ("demo@team", Some("2.0.0")),
    ] {
        assert!(
            manager
                .install(InstallPackageRequest {
                    package_id: id.into(),
                    version: version.map(str::to_owned)
                })
                .is_err()
        );
        assert!(
            manager
                .get(GetPackageRequest {
                    force_refresh: false,
                    package_id: id.into(),
                    version: version.map(str::to_owned)
                })
                .is_err()
        );
    }
    assert!(
        manager
            .list_installed(ListInstalledRequest {})
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        fs::read_dir(root.path().join("artifacts")).unwrap().count(),
        0
    );
}

#[test]
fn duplicate_provider_names_are_rejected_and_search_limit_applies_across_sources() {
    let name = ash_utils_plugins::ExtensionSourceId::new("team").unwrap();
    assert!(
        crate::ExtensionSources::new([
            (
                name.clone(),
                Arc::new(FakeRegistry) as Arc<dyn ExtensionSource>
            ),
            (name, Arc::new(FakeRegistry) as Arc<dyn ExtensionSource>),
        ])
        .is_err()
    );
    let root = tempfile::tempdir().unwrap();
    let manager = ExtensionPackageManager::open(root.path(), named_providers()).unwrap();
    let found = manager
        .search(SearchPackagesRequest {
            limit: Some(1),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(found.packages.len(), 1);
    assert_eq!(found.packages[0].id, "demo@team");
}

#[test]
fn legacy_installations_are_bound_once_without_guessing_between_multiple_sources() {
    let root = tempfile::tempdir().unwrap();
    let manager =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    let installed = manager
        .install(InstallPackageRequest {
            package_id: "demo@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    drop(manager);
    let state_path = root.path().join("manager-state.json");
    let mut state: serde_json::Value =
        serde_json::from_slice(&fs::read(&state_path).unwrap()).unwrap();
    let mut record = state["installations"]
        .as_object_mut()
        .unwrap()
        .remove(&installed.installation_id)
        .unwrap();
    record["package"]["id"] = "example/demo".into();
    let legacy_id = crate::extension_packages_store::opaque_id(
        "ins",
        &[
            "example/demo",
            &installed.package.version,
            &installed.package.digest,
        ],
    );
    record["installationId"] = legacy_id.clone().into();
    state["installations"]
        .as_object_mut()
        .unwrap()
        .insert(legacy_id, record);
    fs::write(&state_path, serde_json::to_vec(&state).unwrap()).unwrap();
    let before = fs::read(&state_path).unwrap();
    assert!(ExtensionPackageManager::open(root.path(), named_providers()).is_err());
    assert_eq!(fs::read(&state_path).unwrap(), before);
    let migrated =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    let packages = migrated.list_installed(ListInstalledRequest {}).unwrap();
    assert_eq!(packages[0].package.id, "example.demo@test");
    assert_eq!(
        migrated
            .local_capability_sources(CapabilityKind::Skill)
            .unwrap()
            .len(),
        1
    );
    drop(migrated);
    let reopened = ExtensionPackageManager::open(root.path(), named_providers()).unwrap();
    assert_eq!(
        reopened.list_installed(ListInstalledRequest {}).unwrap(),
        packages
    );
}

#[test]
fn offline_archives_require_the_exact_catalog_contents_and_survive_repacking() {
    use std::io::Cursor;
    use std::io::Write;
    use std::sync::LazyLock;

    const FILE: &str = "skill/SKILL.md";
    static CATALOG: LazyLock<Vec<u8>> = LazyLock::new(|| {
        serde_json::to_vec(&serde_json::json!([{
            "sourceId": "test",
            "digest": package_digest(FILE, SKILL_CONTENT),
            "manifest": {
                "schemaVersion": 2, "packageType": "plugin", "source": "official",
                "id": "demo/review", "version": "1.2.0", "displayName": "Review",
                "description": "Review a change.",
                "capabilities": [{"kind":"skill", "id":"review", "path": FILE}]
            },
            "listing": {"description": {}, "overview": {}}
        }]))
        .unwrap()
    });
    let unpack = |contents: &[u8]| {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file(FILE, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(contents).unwrap();
        crate::PluginArchive::unpack(&zip.finish().unwrap().into_inner()).unwrap()
    };
    let root = tempfile::tempdir().unwrap();
    let open = || {
        ExtensionPackageManager::open(root.path(), crate::ExtensionSources::new([]).unwrap())
            .unwrap()
    };
    let manager = open();
    assert!(manager.install_offline(unpack(SKILL_CONTENT)).is_err());
    let catalog = Arc::new(Mutex::new(Arc::new(
        crate::OfflinePluginCatalog::parse(&CATALOG).unwrap(),
    )));
    let current = Arc::clone(&catalog);
    let manager = manager.with_offline_catalog(move || Arc::clone(&current.lock().unwrap()));
    assert!(manager.install_offline(unpack(b"changed")).is_err());
    assert!(
        manager
            .list_installed(ListInstalledRequest {})
            .unwrap()
            .is_empty()
    );
    let installed = manager.install_offline(unpack(SKILL_CONTENT)).unwrap();
    assert_eq!(installed.package.id, "demo.review@test");
    assert_eq!(installed.capabilities[0].kind, CapabilityKind::Skill);
    let mut updated: serde_json::Value = serde_json::from_slice(&CATALOG).unwrap();
    updated[0]["manifest"]["displayName"] = "Updated".into();
    *catalog.lock().unwrap() = Arc::new(
        crate::OfflinePluginCatalog::parse(&serde_json::to_vec(&updated).unwrap()).unwrap(),
    );
    let details = manager
        .get(GetPackageRequest {
            package_id: installed.package.id.clone(),
            version: Some(installed.package.version.clone()),
            force_refresh: false,
        })
        .unwrap();
    assert_eq!(details.display_name, "Updated");
    assert_eq!(details.package, installed.package);
    *catalog.lock().unwrap() = Arc::default();
    assert!(manager.install_offline(unpack(SKILL_CONTENT)).is_err());
    let bytes = manager.export_archive(&installed.installation_id).unwrap();
    drop(manager);
    let manager = open().with_offline_plugins(&CATALOG).unwrap();
    let details = manager
        .get(GetPackageRequest {
            package_id: installed.package.id.clone(),
            version: Some(installed.package.version.clone()),
            force_refresh: false,
        })
        .unwrap();
    assert_eq!(details.package, installed.package);
    assert_eq!(details.source, crate::PackageSource::Offline);
    manager
        .uninstall(UninstallPackageRequest {
            installation_id: installed.installation_id.clone(),
            mode: UninstallMode::IfUnused,
        })
        .unwrap();
    let reinstalled = manager
        .install_offline(crate::PluginArchive::unpack(&bytes).unwrap())
        .unwrap();
    assert_same_release_after_reinstall(&installed, &reinstalled);
}

#[test]
fn installed_packages_remain_manageable_after_their_provider_is_removed() {
    let root = tempfile::tempdir().unwrap();
    let manager =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    let installed = manager
        .install(InstallPackageRequest {
            package_id: "demo@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    drop(manager);
    let manager =
        ExtensionPackageManager::open(root.path(), crate::ExtensionSources::new([]).unwrap())
            .unwrap();
    assert_eq!(
        manager.list_installed(ListInstalledRequest {}).unwrap(),
        vec![installed.clone()]
    );
    assert!(
        manager
            .update(UpdatePackageRequest {
                installation_id: installed.installation_id.clone(),
                version: None
            })
            .is_err()
    );
    manager
        .uninstall(UninstallPackageRequest {
            installation_id: installed.installation_id,
            mode: UninstallMode::IfUnused,
        })
        .unwrap();
    assert!(
        manager
            .list_installed(ListInstalledRequest {})
            .unwrap()
            .is_empty()
    );
}

struct PayloadProvider(Arc<dyn Fn() -> FakePayload + Send + Sync>);

impl ExtensionSource for PayloadProvider {
    fn search(
        &self,
        request: SearchPackagesRequest,
    ) -> Result<SearchPackagesResult, ExtensionsClientError> {
        FakeRegistry.search(request)
    }
    fn get(&self, request: GetPackageRequest) -> Result<PackageDetails, ExtensionsClientError> {
        FakeRegistry.get(request)
    }
    fn download(
        &self,
        _: DownloadPackageRequest,
    ) -> Result<Box<dyn ExtensionPackagePayload>, ExtensionsClientError> {
        Ok(Box::new((self.0)()))
    }
}

#[test]
fn cached_artifacts_still_require_each_providers_signed_file_statistics() {
    let root = tempfile::tempdir().unwrap();
    let mut sources = vec![(
        ash_utils_plugins::ExtensionSourceId::new("original").unwrap(),
        Arc::new(FakeRegistry) as Arc<dyn ExtensionSource>,
    )];
    for (name, files, bytes) in [
        ("wrong-count", 2, SKILL_CONTENT.len() as u64),
        ("wrong-size", 1, 0),
    ] {
        sources.push((
            ash_utils_plugins::ExtensionSourceId::new(name).unwrap(),
            Arc::new(PayloadProvider(Arc::new(move || {
                let mut payload = FakePayload::new("1.0.0");
                payload.file_count = files;
                payload.size_bytes = bytes;
                payload
            }))),
        ));
    }
    let manager =
        ExtensionPackageManager::open(root.path(), crate::ExtensionSources::new(sources).unwrap())
            .unwrap();
    let original = manager
        .install(InstallPackageRequest {
            package_id: "demo@original".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    for id in ["demo@wrong-count", "demo@wrong-size"] {
        let error = manager
            .install(InstallPackageRequest {
                package_id: id.into(),
                version: Some("1.0.0".into()),
            })
            .unwrap_err();
        assert_eq!(
            error.kind(),
            crate::ExtensionsClientErrorKind::Remote(crate::ExtensionsErrorCode::PackageUntrusted),
        );
    }
    assert_eq!(
        manager.list_installed(ListInstalledRequest {}).unwrap(),
        vec![original]
    );
}

#[test]
fn concurrent_sources_share_one_artifact_and_keep_independent_installations() {
    let root = tempfile::tempdir().unwrap();
    let barrier = Arc::new(std::sync::Barrier::new(2));
    let provider: Arc<dyn ExtensionSource> = Arc::new(PayloadProvider(Arc::new(move || {
        let mut payload = FakePayload::new("1.0.0");
        payload.copy_barrier = Some(Arc::clone(&barrier));
        payload
    })));
    let sources = crate::ExtensionSources::new(["first", "second"].map(|name| {
        (
            ash_utils_plugins::ExtensionSourceId::new(name).unwrap(),
            Arc::clone(&provider),
        )
    }))
    .unwrap();
    let manager = Arc::new(ExtensionPackageManager::open(root.path(), sources).unwrap());
    let threads = ["demo@first", "demo@second"].map(|id| {
        let manager = Arc::clone(&manager);
        std::thread::spawn(move || {
            manager
                .install(InstallPackageRequest {
                    package_id: id.into(),
                    version: Some("1.0.0".into()),
                })
                .unwrap()
        })
    });
    let [first, second] = threads.map(|thread| thread.join().unwrap());
    assert_ne!(first.installation_id, second.installation_id);
    assert_eq!(
        manager
            .list_installed(ListInstalledRequest {})
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        fs::read_dir(root.path().join("artifacts")).unwrap().count(),
        1,
        "failed staging directories must also be removed"
    );
    let artifact = root
        .path()
        .join("artifacts")
        .join(first.package.digest.strip_prefix("sha256:").unwrap());
    for (installation, retained) in [(first, true), (second, false)] {
        manager
            .uninstall(UninstallPackageRequest {
                installation_id: installation.installation_id,
                mode: UninstallMode::IfUnused,
            })
            .unwrap();
        assert_eq!(artifact.join("skill/SKILL.md").exists(), retained);
    }
}

#[test]
fn invalid_versions_are_rejected_before_provider_io_and_invalid_search_results_are_rejected() {
    struct NoIo;
    impl ExtensionSource for NoIo {
        fn search(
            &self,
            request: SearchPackagesRequest,
        ) -> Result<SearchPackagesResult, ExtensionsClientError> {
            let mut result = FakeRegistry.search(request)?;
            result.packages[0].version = "latest".into();
            Ok(result)
        }
        fn get(&self, _: GetPackageRequest) -> Result<PackageDetails, ExtensionsClientError> {
            panic!("invalid request reached provider")
        }
        fn download(
            &self,
            _: DownloadPackageRequest,
        ) -> Result<Box<dyn ExtensionPackagePayload>, ExtensionsClientError> {
            panic!("invalid request reached provider")
        }
    }
    let root = tempfile::tempdir().unwrap();
    let sources = crate::ExtensionSources::new([
        (
            ash_utils_plugins::ExtensionSourceId::new("test").unwrap(),
            Arc::new(NoIo) as Arc<dyn ExtensionSource>,
        ),
        (
            ash_utils_plugins::ExtensionSourceId::new("healthy").unwrap(),
            Arc::new(FakeRegistry) as Arc<dyn ExtensionSource>,
        ),
    ])
    .unwrap();
    let manager = ExtensionPackageManager::open(root.path(), sources).unwrap();
    let result = manager.search(SearchPackagesRequest::default()).unwrap();
    assert_eq!(result.unavailable_sources, vec!["test"]);
    assert!(!result.packages.is_empty());
    assert!(
        result
            .packages
            .iter()
            .all(|package| package.id.ends_with("@healthy"))
    );
    assert!(
        manager
            .get(GetPackageRequest {
                force_refresh: false,
                package_id: "demo@test".into(),
                version: Some("latest".into())
            })
            .is_err()
    );
    assert!(
        manager
            .install(InstallPackageRequest {
                package_id: "demo@test".into(),
                version: Some("latest".into())
            })
            .is_err()
    );
}

#[test]
fn reopening_rejects_corrupted_installation_references_without_rewriting_them() {
    let root = tempfile::tempdir().unwrap();
    let manager =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    let installed = manager
        .install(InstallPackageRequest {
            package_id: "demo@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    drop(manager);
    let path = root.path().join("manager-state.json");
    let original: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    for (field, value) in [
        ("id", "other@test"),
        ("version", "latest"),
        ("digest", "invalid"),
    ] {
        let mut state = original.clone();
        state["installations"][&installed.installation_id]["package"][field] = value.into();
        let bytes = serde_json::to_vec(&state).unwrap();
        fs::write(&path, &bytes).unwrap();
        assert!(
            ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).is_err()
        );
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
    let mut state = original;
    let record = state["installations"]
        .as_object_mut()
        .unwrap()
        .remove(&installed.installation_id)
        .unwrap();
    state["installations"]
        .as_object_mut()
        .unwrap()
        .insert("wrong-key".into(), record);
    let bytes = serde_json::to_vec(&state).unwrap();
    fs::write(&path, &bytes).unwrap();
    assert!(ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).is_err());
    assert_eq!(fs::read(&path).unwrap(), bytes);
}

#[test]
fn added_sources_persist_identity_revision_and_paused_state() {
    let root = tempfile::tempdir().unwrap();
    let manager =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    let config = crate::AshExtensionSourceConfig {
        id: ash_utils_plugins::ExtensionSourceId::new("community").unwrap(),
        metadata_base_url: "https://extensions.example/metadata/".into(),
        targets_base_url: "https://extensions.example/targets/".into(),
        trusted_root_json: include_str!("../../../resources/product-services/extensions-root.json")
            .into(),
        enabled: true,
    };
    let added = manager.add_source(config.clone(), 0).unwrap();
    assert_eq!(added.revision, 1);
    assert!(
        added
            .sources
            .iter()
            .any(|source| source.id == config.id && source.enabled && !source.product_owned)
    );
    let mut replacement = config.clone();
    replacement.metadata_base_url = "https://other.example/metadata/".into();
    assert!(manager.add_source(replacement, 1).is_err());
    assert!(manager.set_source_enabled(&config.id, false, 0).is_err());
    let paused = manager.set_source_enabled(&config.id, false, 1).unwrap();
    assert_eq!(paused.revision, 2);
    assert!(
        paused
            .sources
            .iter()
            .any(|source| source.id == config.id && !source.enabled)
    );
    drop(manager);
    let reopened =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    assert_eq!(reopened.sources().unwrap(), paused);
    // A paused source is not contacted while healthy product sources still contribute results.
    let result = reopened.search(SearchPackagesRequest::default()).unwrap();
    assert!(result.unavailable_sources.is_empty());
    assert!(!result.packages.is_empty());
    assert!(
        reopened
            .get(GetPackageRequest {
                force_refresh: false,
                package_id: "demo@community".into(),
                version: None
            })
            .is_err()
    );
}

#[test]
fn source_validation_does_not_change_persisted_revision() {
    let root = tempfile::tempdir().unwrap();
    let manager =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    let mut config = crate::AshExtensionSourceConfig {
        id: ash_utils_plugins::ExtensionSourceId::new("community").unwrap(),
        metadata_base_url: "http://extensions.example/metadata/".into(),
        targets_base_url: "https://extensions.example/targets/".into(),
        trusted_root_json: include_str!("../../../resources/product-services/extensions-root.json")
            .into(),
        enabled: true,
    };
    assert!(manager.add_source(config.clone(), 0).is_err());
    config.metadata_base_url = "https://extensions.example/metadata/".into();
    config.trusted_root_json = "{}".into();
    assert!(manager.add_source(config, 0).is_err());
    assert_eq!(manager.sources().unwrap().revision, 0);
}

#[test]
fn extensions_store_migrates_old_installs_without_changing_bytes_or_ids() {
    let profile = tempfile::tempdir().unwrap();
    let legacy = profile.path().join("marketplace-manager");
    let manager =
        ExtensionPackageManager::open(&legacy, providers(Arc::new(FakeRegistry))).unwrap();
    let installed = manager
        .install(InstallPackageRequest {
            package_id: "demo@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    drop(manager);
    let current = profile.path().join("extensions-manager");
    let migrated =
        ExtensionPackageManager::open(&current, providers(Arc::new(FakeRegistry))).unwrap();
    assert!(!legacy.exists());
    assert_eq!(
        migrated.list_installed(ListInstalledRequest {}).unwrap(),
        vec![installed.clone()]
    );
    let acquired = migrated
        .acquire_capability(AcquireCapabilityRequest {
            capability: installed.capabilities[0].reference.clone(),
        })
        .unwrap();
    let crate::ActivationSpec::Skill(skill) = acquired.spec else {
        panic!("expected Skill")
    };
    let content = migrated
        .open_resource(OpenResourceRequest {
            lease_id: acquired.lease.id,
            resource: skill.resource,
        })
        .unwrap();
    assert_eq!(STANDARD.decode(content.data_base64).unwrap(), SKILL_CONTENT);
}

struct UnavailableRegistry;
impl ExtensionSource for UnavailableRegistry {
    fn search(
        &self,
        _request: SearchPackagesRequest,
    ) -> Result<SearchPackagesResult, ExtensionsClientError> {
        Err(ExtensionsClientError::unavailable())
    }
    fn get(&self, _request: GetPackageRequest) -> Result<PackageDetails, ExtensionsClientError> {
        Err(ExtensionsClientError::unavailable())
    }
    fn download(
        &self,
        _request: DownloadPackageRequest,
    ) -> Result<Box<dyn ExtensionPackagePayload>, ExtensionsClientError> {
        Err(ExtensionsClientError::unavailable())
    }
}

#[test]
fn a_failed_source_does_not_hide_healthy_source_results() {
    let root = tempfile::tempdir().unwrap();
    let sources = crate::ExtensionSources::new([
        (
            ash_utils_plugins::ExtensionSourceId::new("test").unwrap(),
            Arc::new(FakeRegistry) as Arc<dyn ExtensionSource>,
        ),
        (
            ash_utils_plugins::ExtensionSourceId::new("offline").unwrap(),
            Arc::new(UnavailableRegistry) as Arc<dyn ExtensionSource>,
        ),
    ])
    .unwrap();
    let manager = ExtensionPackageManager::open(root.path(), sources).unwrap();
    let result = manager.search(SearchPackagesRequest::default()).unwrap();
    assert_eq!(result.unavailable_sources, vec!["offline"]);
    assert!(
        result
            .packages
            .iter()
            .all(|package| package.id.ends_with("@test"))
    );
    assert!(!result.packages.is_empty());
}

#[test]
fn reviewed_file_runtime_matches_only_the_reviewed_pdf_servers_and_permissions() {
    use crate::extension_packages_activation::reviewed_file_runtime;
    let mut server = crate::CapabilityDescriptor {
        reference: crate::CapabilityRef {
            id: "test".to_owned(),
        },
        kind: CapabilityKind::Mcp,
        id: "pdf".to_owned(),
        contract_version: "1".to_owned(),
        permissions: vec![
            "directory:read".into(),
            "directory:write".into(),
            "process:server/pdf.mjs".into(),
        ],
        authentication_provider: None,
    };
    let official = "ash.pdf@ash";
    assert_eq!(reviewed_file_runtime(official, &server), Some("pdfium"));
    for other in ["ash.pdf@local", "other.pdf@ash", "ash.pdf-tools@ash"] {
        assert_eq!(reviewed_file_runtime(other, &server), None);
    }
    server.id = "pdf-files".into();
    assert_eq!(reviewed_file_runtime(official, &server), None);
    server.permissions[2] = "process:server/files.py".into();
    assert_eq!(reviewed_file_runtime(official, &server), Some("pdfium"));
    server.permissions.push("network.example".into());
    assert_eq!(reviewed_file_runtime(official, &server), None);
    server.permissions.pop();
    server.kind = CapabilityKind::Skill;
    assert_eq!(reviewed_file_runtime(official, &server), None);
    server.kind = CapabilityKind::Mcp;
    server.id = "extra".into();
    assert_eq!(reviewed_file_runtime(official, &server), None);
}

struct ProductRegistry(&'static str);
impl ExtensionSource for ProductRegistry {
    fn product_runtime_authority(&self, _: &str) -> Option<String> {
        Some(self.0.into())
    }
    fn search(
        &self,
        request: SearchPackagesRequest,
    ) -> Result<SearchPackagesResult, ExtensionsClientError> {
        FakeRegistry.search(request)
    }
    fn get(&self, request: GetPackageRequest) -> Result<PackageDetails, ExtensionsClientError> {
        FakeRegistry.get(request)
    }
    fn download(
        &self,
        request: DownloadPackageRequest,
    ) -> Result<Box<dyn ExtensionPackagePayload>, ExtensionsClientError> {
        FakeRegistry.download(request)
    }
}

#[test]
fn product_runtime_authority_is_persisted_with_exact_artifact_and_source_trust() {
    let root = tempfile::tempdir().unwrap();
    let manager = ExtensionPackageManager::open(
        root.path(),
        providers(Arc::new(ProductRegistry("root-a:publisher"))),
    )
    .unwrap();
    manager
        .install(InstallPackageRequest {
            package_id: "demo@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    assert!(
        manager
            .local_capability_sources(CapabilityKind::Skill)
            .unwrap()[0]
            .is_product_runtime()
    );
    drop(manager);
    let manager = ExtensionPackageManager::open(
        root.path(),
        providers(Arc::new(ProductRegistry("root-a:publisher"))),
    )
    .unwrap();
    assert!(
        manager
            .local_capability_sources(CapabilityKind::Skill)
            .unwrap()[0]
            .is_product_runtime()
    );
    drop(manager);
    let manager = ExtensionPackageManager::open(
        root.path(),
        providers(Arc::new(ProductRegistry("root-b:publisher"))),
    )
    .unwrap();
    assert!(
        !manager
            .local_capability_sources(CapabilityKind::Skill)
            .unwrap()[0]
            .is_product_runtime()
    );
    drop(manager);
    let manager =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    assert!(
        !manager
            .local_capability_sources(CapabilityKind::Skill)
            .unwrap()[0]
            .is_product_runtime()
    );
}

#[test]
fn product_runtime_authority_cannot_upgrade_an_existing_untrusted_installation() {
    let root = tempfile::tempdir().unwrap();
    let manager =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    manager
        .install(InstallPackageRequest {
            package_id: "demo@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    assert!(
        !manager
            .local_capability_sources(CapabilityKind::Skill)
            .unwrap()[0]
            .is_product_runtime()
    );
    drop(manager);
    let manager = ExtensionPackageManager::open(
        root.path(),
        providers(Arc::new(ProductRegistry("root-a:publisher"))),
    )
    .unwrap();
    assert!(
        !manager
            .local_capability_sources(CapabilityKind::Skill)
            .unwrap()[0]
            .is_product_runtime()
    );
}

fn with_blocked_state_write(root: &Path, operation: impl FnOnce()) {
    // A directory prevents atomic file replacement even for a privileged test runner.
    let state = root.join("manager-state.json");
    let previous = root.join("previous.json");
    fs::rename(&state, &previous).unwrap();
    fs::create_dir(&state).unwrap();
    operation();
    fs::remove_dir(&state).unwrap();
    fs::rename(previous, state).unwrap();
}

#[test]
fn failed_state_writes_do_not_publish_install_update_or_removal() {
    let root = tempfile::tempdir().unwrap();
    let manager =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    let changes = manager.subscribe().unwrap();
    let request = InstallPackageRequest {
        package_id: "demo@test".into(),
        version: Some("1.0.0".into()),
    };
    with_blocked_state_write(root.path(), || {
        assert_eq!(
            manager.install(request.clone()).unwrap_err(),
            ExtensionsClientError::storage()
        );
        assert!(
            manager
                .list_installed(ListInstalledRequest {})
                .unwrap()
                .is_empty()
        );
        assert!(changes.try_recv().is_err());
    });
    let installed = manager.install(request).unwrap();
    assert_eq!(changes.try_recv().unwrap(), 2);
    with_blocked_state_write(root.path(), || {
        assert_eq!(
            manager
                .update(UpdatePackageRequest {
                    installation_id: installed.installation_id.clone(),
                    version: Some("2.0.0".into()),
                })
                .unwrap_err(),
            ExtensionsClientError::storage()
        );
        assert_eq!(
            manager
                .uninstall(UninstallPackageRequest {
                    installation_id: installed.installation_id.clone(),
                    mode: UninstallMode::IfUnused,
                })
                .unwrap_err(),
            ExtensionsClientError::storage()
        );
        assert_eq!(
            manager.list_installed(ListInstalledRequest {}).unwrap(),
            vec![installed.clone()]
        );
        assert!(changes.try_recv().is_err());
    });
    let reopened =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    assert_eq!(
        reopened.list_installed(ListInstalledRequest {}).unwrap(),
        vec![installed]
    );
}

#[test]
fn failed_deferred_removal_preserves_the_last_lease_for_retry() {
    let root = tempfile::tempdir().unwrap();
    let manager =
        ExtensionPackageManager::open(root.path(), providers(Arc::new(FakeRegistry))).unwrap();
    let mut installed = manager
        .install(InstallPackageRequest {
            package_id: "demo@test".into(),
            version: Some("1.0.0".into()),
        })
        .unwrap();
    let acquired = manager
        .acquire_capability(AcquireCapabilityRequest {
            capability: installed.capabilities[0].reference.clone(),
        })
        .unwrap();
    manager
        .uninstall(UninstallPackageRequest {
            installation_id: installed.installation_id.clone(),
            mode: UninstallMode::WhenUnused,
        })
        .unwrap();
    installed.state = crate::InstallationState::PendingRemoval;
    let changes = manager.subscribe().unwrap();
    let release = ReleaseCapabilityRequest {
        lease_id: acquired.lease.id,
    };
    with_blocked_state_write(root.path(), || {
        assert_eq!(
            manager.release_capability(release.clone()).unwrap_err(),
            ExtensionsClientError::storage()
        );
        assert_eq!(
            manager.list_installed(ListInstalledRequest {}).unwrap(),
            vec![installed]
        );
        assert!(changes.try_recv().is_err());
    });
    assert!(
        manager
            .release_capability(release)
            .unwrap()
            .installation_changed
    );
    assert_eq!(changes.try_iter().count(), 1);
    assert!(
        manager
            .list_installed(ListInstalledRequest {})
            .unwrap()
            .is_empty()
    );
}

#[test]
fn signed_agent_servers_are_selected_by_capability_id() {
    use crate::McpDefinition;
    let plugin=br#"{"$schema":"https://agent-plugins.org/schemas/1.1.0/plugin.schema.json","name":"example"}"#;
    let config =
        br#"{"$schema":"https://agent-plugins.org/schemas/1.1.0/mcp.schema.json","mcpServers":{
        "local":{"type":"stdio","command":"./server/start","args":["${PLUGIN_ROOT}/--reader"],
            "env":{"CACHE":"${PLUGIN_DATA}/cache"},"cwd":"${PLUGIN_DATA}"},
        "remote":{"type":"streamable-http","url":"https://example.org/mcp"},
        "invalid":{"type":"stdio","command":"./../start"}
    }}"#;
    let parse = |id| McpDefinition::from_agent_plugin(config, plugin, id);
    assert!(
        matches!(parse("local"), Ok(McpDefinition::Stdio{command,args,options,runtime:None,..})
            if command=="server/start" && args==["${PLUGIN_ROOT}/--reader"] && options.env["CACHE"] == "${PLUGIN_DATA}/cache"
                && options.cwd.as_deref()==Some("${PLUGIN_DATA}"))
    );
    assert!(
        matches!(parse("remote"), Ok(McpDefinition::Http{url,..}) if url=="https://example.org/mcp")
    );
    assert!(parse("missing").is_err());
    assert!(parse("invalid").is_err());
    for invalid in [
        serde_json::json!({"$schema":ash_plugin::PLUGIN_SCHEMA}),
        serde_json::json!({"$schema":ash_plugin::PLUGIN_SCHEMA,"name":"invalid--name"}),
    ] {
        assert!(
            McpDefinition::from_agent_plugin(config, invalid.to_string().as_bytes(), "remote")
                .is_err()
        );
    }
}

#[test]
fn flat_runtime_requires_one_stdio_server_and_no_named_lock() {
    use crate::McpDefinition;
    let lock = serde_json::json!({"type":"python","version":"~3.13.0","dependencies":[]});
    let local = serde_json::json!({"type":"stdio","command":"./server/example.py"});
    let http = serde_json::json!({"type":"streamable-http","url":"https://example.org/mcp"});
    let parse = |listing: serde_json::Value, servers: serde_json::Value| {
        let plugin = serde_json::json!({
            "$schema":"https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
            "name":"example","extensions":{"io.github.chogng.extensions":listing}
        });
        let config = serde_json::json!({
            "$schema":"https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
            "mcpServers":servers
        });
        McpDefinition::from_agent_plugin(
            config.to_string().as_bytes(),
            plugin.to_string().as_bytes(),
            "service",
        )
    };
    let flat = serde_json::json!({"mcp_runtimes":lock});
    let single = serde_json::json!({"service":local});
    let mixed = serde_json::json!({"service":local, "other":http});
    assert!(matches!(
        parse(flat.clone(), single.clone()),
        Ok(McpDefinition::Stdio {
            runtime: Some(_),
            ..
        })
    ));
    assert!(parse(flat.clone(), mixed.clone()).is_err());
    assert!(parse(flat, serde_json::json!({"service":http})).is_err());
    assert!(
        parse(
            serde_json::json!({"mcp_runtimes":lock, "mcpRuntimes":{"service":lock}}),
            single
        )
        .is_err()
    );
    assert!(matches!(
        parse(serde_json::json!({"mcpRuntimes":{"service":lock}}), mixed),
        Ok(McpDefinition::Stdio {
            runtime: Some(_),
            ..
        })
    ));
}

#[test]
fn compact_package_resolves_runtime_and_oauth_by_server_id() {
    use crate::McpDefinition;
    let plugin = br#"{
        "$schema":"https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
        "name":"openalex","extensions":{"io.github.chogng.ash":{"servers":{
           "openalex":{"name":"OpenAlex MCP","auth":"oauth"},
           "openalex-public":{"name":"Public search","url":"https://api.openalex.org","urlType":"api",
               "runtime":{"type":"python","version":"~3.13.0","dependencies":[]}}
        }}}
    }"#;
    let config = br#"{
        "$schema":"https://agent-plugins.org/schemas/1.1.0/mcp.schema.json","mcpServers":{
           "openalex":{"type":"streamable-http","url":"https://mcp.openalex.org/mcp"},
           "openalex-public":{"type":"stdio","command":"./server/openalex.py","args":["--public"]}
        }
    }"#;
    assert!(matches!(
        McpDefinition::from_agent_plugin(config,plugin,"openalex-public"),
        Ok(McpDefinition::Stdio{command,args,runtime:Some(lock),..})
        if command=="server/openalex.py" && args==["--public"] && lock.validate(&command).is_ok()
    ));
    let connector =
        ash_plugin::InlineMcp::connector_declaration(plugin, config, "openalex").unwrap();
    assert_eq!(connector["authentication"], "oauth");
    assert_eq!(connector["mcpServer"], "openalex");
    assert!(
        ash_plugin::InlineMcp::connector_declaration(plugin, config, "openalex-public").is_err()
    );
}
