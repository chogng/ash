use std::fs;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use tempfile::tempdir;

use crate::LocalPluginPackage;
use crate::PluginActivationAuthority;
use crate::PluginArchive;
use crate::PluginAuthorityCommand;
use crate::PluginAuthorityCommandId;
use crate::PluginAuthorityCommandRequest;
use crate::PluginAuthorityDisposition;
use crate::PluginErrorKind;
use crate::PluginPackageId;
use crate::PluginPackageStore;

fn package(root: &std::path::Path, id: &str, version: &str) -> LocalPluginPackage {
    fs::create_dir_all(root.join("mcp")).unwrap();
    fs::write(
        root.join("plugin.json"),
        format!(
            r#"{{
                "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
                "name": "review", "version": "{version}",
                "displayName": "Test Plugin",
                "extensions": {{"io.github.chogng.ash": {{
                    "id": "{id}",
                    "compatibility": {{"ash": ">=0.1.0"}},
                    "contributions": {{
                        "mcpServers": [{{"id": "test", "definition": "mcp/test.json"}}]
                    }}
                }}}}
            }}"#
        ),
    )
    .unwrap();
    fs::write(root.join("mcp/test.json"), "{}").unwrap();
    LocalPluginPackage::load(root).unwrap()
}

fn request(
    authority: &PluginActivationAuthority,
    command_id: &str,
    command: PluginAuthorityCommand,
) -> PluginAuthorityCommandRequest {
    PluginAuthorityCommandRequest {
        command_id: PluginAuthorityCommandId::new(command_id).unwrap(),
        expected_revision: authority.snapshot().revision(),
        command,
    }
}

#[test]
fn archive_install_and_update_are_bound_to_the_selected_package_without_transferring_grants() {
    let profile = tempdir().unwrap();
    let source = tempdir().unwrap();
    let authority = PluginActivationAuthority::open(profile.path()).unwrap();
    let command = |name| PluginAuthorityCommandId::new(name).unwrap();
    let archive = |id, version| {
        let store = tempdir().unwrap();
        let publisher = PluginActivationAuthority::open(store.path()).unwrap();
        let installed = publisher
            .install_local(command("publish"), 0, &package(source.path(), id, version))
            .unwrap();
        publisher.export_archive(&installed.package).unwrap()
    };
    let first = archive("acme/review", "1.0.0");
    let upload = PluginArchive::unpack(&first).unwrap();
    let installed = authority
        .install_local(
            command("upload"),
            0,
            &upload.local_package().unwrap().unwrap(),
        )
        .unwrap()
        .package;
    assert_eq!(
        authority.snapshot().installed(),
        std::slice::from_ref(&installed)
    );
    assert!(authority.snapshot().enabled().is_empty());
    assert!(authority.snapshot().granted().is_empty());
    authority
        .apply(request(
            &authority,
            "enable",
            PluginAuthorityCommand::Enable {
                package: installed.clone(),
            },
        ))
        .unwrap();
    authority
        .apply(request(
            &authority,
            "grant",
            PluginAuthorityCommand::Grant {
                package: installed.clone(),
            },
        ))
        .unwrap();
    let update = |bytes: &[u8]| {
        let archive = PluginArchive::unpack(bytes)?;
        authority.update_local(
            command("update"),
            3,
            &archive.local_package()?.unwrap(),
            installed.digest.clone(),
        )
    };
    assert!(update(b"invalid").is_err());
    assert!(update(&archive("acme/other", "2.0.0")).is_err());
    assert!(update(&first).is_err());
    assert!(update(&archive("acme/review", "0.9.0")).is_err());
    assert_eq!(
        authority.snapshot().enabled(),
        std::slice::from_ref(&installed)
    );
    let first_installed_at = authority.snapshot().first_installed_at(&installed).unwrap();
    let second = archive("acme/review", "2.0.0");
    let upgraded = update(&second).unwrap();
    assert_eq!(
        update(&second).unwrap().command.disposition,
        PluginAuthorityDisposition::Replayed
    );
    let reopened = PluginActivationAuthority::open(profile.path())
        .unwrap()
        .snapshot();
    assert_eq!(
        reopened.first_installed_at(&upgraded.package),
        Some(first_installed_at)
    );
    assert_eq!(reopened.first_installed_at(&installed), None);
    assert_eq!(authority.snapshot().installed(), &[upgraded.package]);
    assert!(authority.snapshot().enabled().is_empty());
    assert!(authority.snapshot().granted().is_empty());
    assert!(authority.export_archive(&installed).is_err());
}

#[test]
fn authority_persists_install_enable_disable_and_exact_replay() {
    let profile = tempdir().unwrap();
    let source = tempdir().unwrap();
    let local = package(source.path(), "acme/review", "1.0.0");
    let authority = PluginActivationAuthority::open(profile.path()).unwrap();
    let install = authority
        .install_local(
            PluginAuthorityCommandId::new("install-review").unwrap(),
            0,
            &local,
        )
        .unwrap();
    let installed = install.package;
    let replayed = authority
        .install_local(
            PluginAuthorityCommandId::new("install-review").unwrap(),
            0,
            &local,
        )
        .unwrap();
    assert_eq!(install.command.revision, 1);
    assert_eq!(install.command.activation_generation, 1);
    assert_eq!(
        replayed.command.disposition,
        PluginAuthorityDisposition::Replayed
    );

    authority
        .apply(request(
            &authority,
            "grant-review",
            PluginAuthorityCommand::Grant {
                package: installed.clone(),
            },
        ))
        .unwrap();
    authority
        .apply(request(
            &authority,
            "enable-review",
            PluginAuthorityCommand::Enable {
                package: installed.clone(),
            },
        ))
        .unwrap();
    assert_eq!(authority.snapshot().activation().generation(), 2);
    assert_eq!(authority.snapshot().activation().packages().len(), 1);
    drop(authority);

    let reopened = PluginActivationAuthority::open(profile.path()).unwrap();
    assert_eq!(reopened.snapshot().revision(), 3);
    assert_eq!(
        reopened.snapshot().installed(),
        std::slice::from_ref(&installed)
    );
    assert_eq!(reopened.snapshot().activation().packages().len(), 1);
    reopened
        .apply(request(
            &reopened,
            "disable-review",
            PluginAuthorityCommand::Disable { package: installed },
        ))
        .unwrap();
    assert!(reopened.snapshot().activation().packages().is_empty());
}

#[test]
fn development_reload_swaps_only_the_expected_digest_and_never_inherits_its_grant() {
    let profile = tempdir().unwrap();
    let source = tempdir().unwrap();
    let original = package(source.path(), "acme/review", "1.0.0");
    let authority = PluginActivationAuthority::open(profile.path()).unwrap();
    let installed = authority
        .install_local(
            PluginAuthorityCommandId::new("install").unwrap(),
            0,
            &original,
        )
        .unwrap()
        .package;
    for (id, command) in [
        (
            "enable",
            PluginAuthorityCommand::Enable {
                package: installed.clone(),
            },
        ),
        (
            "grant",
            PluginAuthorityCommand::Grant {
                package: installed.clone(),
            },
        ),
    ] {
        authority.apply(request(&authority, id, command)).unwrap();
    }
    let replace = |id: &str, revision, source: &LocalPluginPackage| {
        authority.replace_development(
            PluginAuthorityCommandId::new(id).unwrap(),
            revision,
            source,
            installed.digest.clone(),
        )
    };
    let unchanged = replace("unchanged", 3, &original).unwrap();
    assert_eq!(unchanged.command.activation_generation, 2);
    assert_eq!(
        authority.snapshot().granted(),
        std::slice::from_ref(&installed)
    );

    fs::write(source.path().join("mcp/test.json"), "{ }").unwrap();
    let changed = LocalPluginPackage::load(source.path()).unwrap();
    assert!(replace("stale", 3, &changed).is_err());
    assert_eq!(authority.snapshot().activation().packages().len(), 1);
    let swapped = replace("replace", 4, &changed).unwrap();
    assert_ne!(swapped.package.digest, installed.digest);
    assert_eq!(swapped.command.revision, 5);
    assert_eq!(swapped.command.activation_generation, 3);
    assert_eq!(
        replace("replace", 4, &changed).unwrap().command.disposition,
        PluginAuthorityDisposition::Replayed
    );
    assert!(replace("wrong-digest", 5, &changed).is_err());
    let snapshot = authority.snapshot();
    assert_eq!(snapshot.installed(), &[swapped.package]);
    assert!(snapshot.granted().is_empty());
    assert!(snapshot.enabled().is_empty());
    assert!(snapshot.activation().packages().is_empty());
}

#[test]
fn development_reload_cannot_adopt_another_installed_version() {
    let profile = tempdir().unwrap();
    let source = tempdir().unwrap();
    let authority = PluginActivationAuthority::open(profile.path()).unwrap();
    let install = |id: &str, version: &str| {
        let local = package(source.path(), "acme/review", version);
        authority
            .install_local(
                PluginAuthorityCommandId::new(id).unwrap(),
                authority.snapshot().revision(),
                &local,
            )
            .unwrap()
            .package
    };
    let original = install("first", "1.0.0");
    let other = install("second", "2.0.0");
    let next = LocalPluginPackage::load(source.path()).unwrap();
    let error = authority
        .replace_development(
            PluginAuthorityCommandId::new("replace").unwrap(),
            2,
            &next,
            original.digest.clone(),
        )
        .unwrap_err();
    assert_eq!(error.kind(), PluginErrorKind::PackageConflict);
    assert_eq!(authority.snapshot().installed(), &[original, other]);
}

#[test]
fn formal_version_content_is_immutable_and_requires_a_version_bump() {
    let profile = tempdir().unwrap();
    let source = tempdir().unwrap();
    let authority = PluginActivationAuthority::open(profile.path()).unwrap();
    let first = package(source.path(), "acme/review", "1.0.0");
    let installed = authority
        .install_local(
            PluginAuthorityCommandId::new("install-first").unwrap(),
            0,
            &first,
        )
        .unwrap()
        .package;
    fs::write(source.path().join("mcp/test.json"), r#"{"changed":true}"#).unwrap();
    let changed = LocalPluginPackage::load(source.path()).unwrap();

    let error = authority
        .install_local(
            PluginAuthorityCommandId::new("install-changed").unwrap(),
            1,
            &changed,
        )
        .unwrap_err();

    assert_eq!(error.kind(), PluginErrorKind::PackageConflict);
    assert_eq!(
        authority.snapshot().installed(),
        std::slice::from_ref(&installed)
    );
    assert_eq!(
        fs::read_dir(profile.path().join("objects"))
            .unwrap()
            .count(),
        1
    );
}

#[test]
fn failed_enable_does_not_change_the_published_generation() {
    let root = tempdir().unwrap();
    let store = PluginPackageStore::open(root.path()).unwrap();
    let authority = PluginActivationAuthority::in_memory(store).unwrap();
    let missing = crate::InstalledPluginRef {
        id: PluginPackageId::new("acme/missing").unwrap(),
        version: crate::PluginVersion::new("1.0.0").unwrap(),
        digest: crate::PluginPackageDigest::new(format!("sha256:{}", "0".repeat(64))).unwrap(),
    };

    let error = authority
        .apply(request(
            &authority,
            "enable-missing",
            PluginAuthorityCommand::Enable { package: missing },
        ))
        .unwrap_err();
    assert_eq!(error.kind(), PluginErrorKind::SourceUnavailable);
    assert_eq!(authority.snapshot().revision(), 0);
    assert_eq!(authority.snapshot().activation().generation(), 1);
}

#[test]
fn disable_rejects_a_stale_exact_package_target() {
    let root = tempdir().unwrap();
    let source = tempdir().unwrap();
    let store = PluginPackageStore::open(root.path()).unwrap();
    let installed = store
        .install_local(&package(source.path(), "acme/review", "1.0.0"))
        .unwrap();
    let authority = PluginActivationAuthority::in_memory(store).unwrap();
    authority
        .apply(request(
            &authority,
            "install",
            PluginAuthorityCommand::Install {
                package: installed.clone(),
            },
        ))
        .unwrap();
    authority
        .apply(request(
            &authority,
            "enable",
            PluginAuthorityCommand::Enable {
                package: installed.clone(),
            },
        ))
        .unwrap();
    let mut stale = installed;
    stale.digest = crate::PluginPackageDigest::new(format!("sha256:{}", "0".repeat(64))).unwrap();

    let error = authority
        .apply(request(
            &authority,
            "disable-stale",
            PluginAuthorityCommand::Disable { package: stale },
        ))
        .unwrap_err();

    assert_eq!(error.kind(), PluginErrorKind::SourceUnavailable);
    assert_eq!(authority.snapshot().enabled().len(), 1);
}

#[test]
fn revoke_and_uninstall_reject_stale_exact_package_targets() {
    let root = tempdir().unwrap();
    let source = tempdir().unwrap();
    let store = PluginPackageStore::open(root.path()).unwrap();
    let installed = store
        .install_local(&package(source.path(), "acme/review", "1.0.0"))
        .unwrap();
    let authority = PluginActivationAuthority::in_memory(store).unwrap();
    authority
        .apply(request(
            &authority,
            "install",
            PluginAuthorityCommand::Install {
                package: installed.clone(),
            },
        ))
        .unwrap();
    authority
        .apply(request(
            &authority,
            "grant",
            PluginAuthorityCommand::Grant {
                package: installed.clone(),
            },
        ))
        .unwrap();
    let mut stale = installed;
    stale.digest = crate::PluginPackageDigest::new(format!("sha256:{}", "0".repeat(64))).unwrap();

    for command in [
        PluginAuthorityCommand::RevokeGrant {
            package: stale.clone(),
        },
        PluginAuthorityCommand::Uninstall { package: stale },
    ] {
        let error = authority
            .apply(request(&authority, "stale-exact-target", command))
            .unwrap_err();
        assert_eq!(error.kind(), PluginErrorKind::SourceUnavailable);
    }
    assert_eq!(authority.snapshot().installed().len(), 1);
    assert_eq!(authority.snapshot().granted().len(), 1);
}

#[test]
fn failed_install_authority_commit_removes_the_unreferenced_object() {
    let profile = tempdir().unwrap();
    let source = tempdir().unwrap();
    let local = package(source.path(), "acme/orphan", "1.0.0");
    let digest = local
        .package_digest()
        .as_str()
        .strip_prefix("sha256:")
        .unwrap()
        .to_owned();
    let authority = PluginActivationAuthority::open(profile.path()).unwrap();

    let error = authority
        .install_local(
            PluginAuthorityCommandId::new("install-conflict").unwrap(),
            99,
            &local,
        )
        .unwrap_err();

    assert_eq!(error.kind(), PluginErrorKind::GenerationConflict);
    assert!(!profile.path().join("objects").join(digest).exists());
}

fn wait_for_revision(authority: &PluginActivationAuthority, revision: u64) {
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while authority.snapshot().revision() != revision {
        assert!(
            std::time::Instant::now() < deadline,
            "authority did not reach revision {revision}"
        );
        thread::yield_now();
    }
}

#[test]
fn delayed_uninstall_preserves_the_same_digest_reinstalled_from_another_directory() {
    let profile = tempdir().unwrap();
    let first_source = tempdir().unwrap();
    let second_source = tempdir().unwrap();
    let first = package(first_source.path(), "acme/reinstalled", "1.0.0");
    let second = package(second_source.path(), "acme/reinstalled", "1.0.0");
    assert_eq!(first.package_digest(), second.package_digest());
    let authority = PluginActivationAuthority::open(profile.path()).unwrap();
    let installed = authority
        .install_local(
            PluginAuthorityCommandId::new("first-install").unwrap(),
            0,
            &first,
        )
        .unwrap()
        .package;

    thread::scope(|scope| {
        // Stop both commands at publication, after their authority commits. This makes
        // the new reference visible before the old uninstall can attempt object cleanup.
        let publication = authority.inner.publication.lock().unwrap();
        let uninstall_request = request(
            &authority,
            "uninstall",
            PluginAuthorityCommand::Uninstall {
                package: installed.clone(),
            },
        );
        let uninstall = scope.spawn(|| authority.apply(uninstall_request));
        wait_for_revision(&authority, 2);
        let reinstall = scope.spawn(|| {
            authority.install_local(
                PluginAuthorityCommandId::new("second-install").unwrap(),
                2,
                &second,
            )
        });
        wait_for_revision(&authority, 3);
        drop(publication);
        assert_eq!(reinstall.join().unwrap().unwrap().package, installed);
        uninstall.join().unwrap().unwrap();
    });

    assert_eq!(
        authority.snapshot().installed(),
        std::slice::from_ref(&installed)
    );
    assert_eq!(
        authority.installed_manifest(&installed).unwrap().id,
        installed.id
    );
    authority
        .apply(request(
            &authority,
            "grant-reinstalled",
            PluginAuthorityCommand::Grant {
                package: installed.clone(),
            },
        ))
        .unwrap();
    authority
        .apply(request(
            &authority,
            "enable-reinstalled",
            PluginAuthorityCommand::Enable {
                package: installed.clone(),
            },
        ))
        .unwrap();
    drop(authority);
    let reopened = PluginActivationAuthority::open(profile.path()).unwrap();
    assert_eq!(
        reopened.snapshot().installed(),
        std::slice::from_ref(&installed)
    );
    assert_eq!(reopened.snapshot().activation().packages().len(), 1);
}

#[test]
fn uninstall_waits_for_a_pending_installation_before_collecting_its_object() {
    let profile = tempdir().unwrap();
    let first_source = tempdir().unwrap();
    let second_source = tempdir().unwrap();
    let first = package(first_source.path(), "acme/reinstalled", "1.0.0");
    let second = package(second_source.path(), "acme/reinstalled", "1.0.0");
    let authority = PluginActivationAuthority::open(profile.path()).unwrap();
    let installed = authority
        .install_local(
            PluginAuthorityCommandId::new("first-install").unwrap(),
            0,
            &first,
        )
        .unwrap()
        .package;
    let subscription = authority.subscribe();

    thread::scope(|scope| {
        // Hold the same ownership used by install_local between object materialization
        // and the Install commit, while Uninstall removes the previous reference.
        let installation = authority.inner.package_lifecycle.lock().unwrap();
        let pending = authority.inner.store.install_local(&second).unwrap();
        assert_eq!(pending, installed);
        let uninstall_request = request(
            &authority,
            "uninstall",
            PluginAuthorityCommand::Uninstall {
                package: installed.clone(),
            },
        );
        let (completed_sender, completed_receiver) = mpsc::channel();
        let uninstall_authority = &authority;
        let uninstall = scope.spawn(move || {
            let result = uninstall_authority.apply(uninstall_request);
            completed_sender.send(()).unwrap();
            result
        });
        assert_eq!(
            subscription
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .revision,
            2
        );
        assert!(authority.snapshot().installed().is_empty());
        let completion = completed_receiver.recv_timeout(Duration::from_millis(50));
        let pending_object = authority.inner.store.read(&pending);
        let committed = authority.apply(request(
            &authority,
            "pending-install",
            PluginAuthorityCommand::Install { package: pending },
        ));
        drop(installation);
        uninstall.join().unwrap().unwrap();
        assert!(matches!(completion, Err(mpsc::RecvTimeoutError::Timeout)));
        pending_object.unwrap();
        committed.unwrap();
    });

    assert_eq!(
        authority.installed_manifest(&installed).unwrap().id,
        installed.id
    );
    drop(authority);
    assert_eq!(
        PluginActivationAuthority::open(profile.path())
            .unwrap()
            .snapshot()
            .installed(),
        std::slice::from_ref(&installed)
    );
}

#[test]
fn failed_concurrent_same_digest_install_preserves_the_committed_object() {
    let profile = tempdir().unwrap();
    let first_source = tempdir().unwrap();
    let second_source = tempdir().unwrap();
    let first = package(first_source.path(), "acme/reinstalled", "1.0.0");
    let second = package(second_source.path(), "acme/reinstalled", "1.0.0");
    assert_eq!(first.package_digest(), second.package_digest());
    let authority = PluginActivationAuthority::open(profile.path()).unwrap();

    let installed = thread::scope(|scope| {
        let publication = authority.inner.publication.lock().unwrap();
        let successful = scope.spawn(|| {
            authority.install_local(
                PluginAuthorityCommandId::new("successful").unwrap(),
                0,
                &first,
            )
        });
        wait_for_revision(&authority, 1);
        let rejected = scope.spawn(|| {
            authority.install_local(
                PluginAuthorityCommandId::new("rejected").unwrap(),
                0,
                &second,
            )
        });
        drop(publication);
        let installed = successful.join().unwrap().unwrap().package;
        assert_eq!(
            rejected.join().unwrap().unwrap_err().kind(),
            PluginErrorKind::GenerationConflict
        );
        installed
    });

    assert_eq!(
        authority.installed_manifest(&installed).unwrap().id,
        installed.id
    );
    drop(authority);
    let reopened = PluginActivationAuthority::open(profile.path()).unwrap();
    assert_eq!(
        reopened.snapshot().installed(),
        std::slice::from_ref(&installed)
    );
    reopened
        .apply(request(
            &reopened,
            "uninstall",
            PluginAuthorityCommand::Uninstall {
                package: installed.clone(),
            },
        ))
        .unwrap();
    assert!(reopened.snapshot().installed().is_empty());
    assert_eq!(
        fs::read_dir(profile.path().join("objects"))
            .unwrap()
            .count(),
        0
    );
    drop(reopened);
    assert!(
        PluginActivationAuthority::open(profile.path())
            .unwrap()
            .snapshot()
            .installed()
            .is_empty()
    );
}

#[test]
fn reopening_file_authority_clears_staging_without_removing_pending_objects() {
    let profile = tempdir().unwrap();
    let source = tempdir().unwrap();
    let local = package(source.path(), "acme/recovered", "1.0.0");
    let digest = local
        .package_digest()
        .as_str()
        .strip_prefix("sha256:")
        .unwrap()
        .to_owned();
    let store = PluginPackageStore::open(profile.path()).unwrap();
    store.install_local(&local).unwrap();
    std::fs::create_dir(profile.path().join("staging/orphaned")).unwrap();

    let _authority = PluginActivationAuthority::open(profile.path()).unwrap();

    assert!(profile.path().join("objects").join(digest).exists());
    assert!(
        std::fs::read_dir(profile.path().join("staging"))
            .unwrap()
            .next()
            .is_none()
    );
}

#[test]
fn enable_requires_an_exact_package_grant_before_activation() {
    let root = tempdir().unwrap();
    let source = tempdir().unwrap();
    let store = PluginPackageStore::open(root.path()).unwrap();
    let installed = store
        .install_local(&package(source.path(), "acme/review", "1.0.0"))
        .unwrap();
    let authority = PluginActivationAuthority::in_memory(store).unwrap();
    authority
        .apply(request(
            &authority,
            "install",
            PluginAuthorityCommand::Install {
                package: installed.clone(),
            },
        ))
        .unwrap();
    authority
        .apply(request(
            &authority,
            "enable",
            PluginAuthorityCommand::Enable {
                package: installed.clone(),
            },
        ))
        .unwrap();
    assert!(authority.snapshot().activation().packages().is_empty());

    authority
        .apply(request(
            &authority,
            "grant",
            PluginAuthorityCommand::Grant {
                package: installed.clone(),
            },
        ))
        .unwrap();
    assert_eq!(authority.snapshot().activation().packages().len(), 1);

    authority
        .apply(request(
            &authority,
            "revoke",
            PluginAuthorityCommand::RevokeGrant { package: installed },
        ))
        .unwrap();
    assert!(authority.snapshot().activation().packages().is_empty());
}

#[test]
fn distribution_revocation_is_a_durable_tombstone() {
    let profile = tempdir().unwrap();
    let source = tempdir().unwrap();
    let local = package(source.path(), "acme/review", "1.0.0");
    let authority = PluginActivationAuthority::open(profile.path()).unwrap();
    let installed = authority
        .install_local(
            PluginAuthorityCommandId::new("install-review").unwrap(),
            0,
            &local,
        )
        .unwrap()
        .package;
    for (command_id, command) in [
        (
            "grant-review",
            PluginAuthorityCommand::Grant {
                package: installed.clone(),
            },
        ),
        (
            "enable-review",
            PluginAuthorityCommand::Enable {
                package: installed.clone(),
            },
        ),
        (
            "revoke-package-review",
            PluginAuthorityCommand::RevokePackage {
                package: installed.clone(),
            },
        ),
    ] {
        authority
            .apply(request(&authority, command_id, command))
            .unwrap();
    }
    assert!(authority.snapshot().activation().packages().is_empty());
    assert_eq!(
        authority.snapshot().revoked(),
        std::slice::from_ref(&installed)
    );
    drop(authority);

    let reopened = PluginActivationAuthority::open(profile.path()).unwrap();
    assert_eq!(
        reopened.snapshot().revoked(),
        std::slice::from_ref(&installed)
    );
    let error = reopened
        .apply(request(
            &reopened,
            "reenable-revoked",
            PluginAuthorityCommand::Enable { package: installed },
        ))
        .unwrap_err();
    assert_eq!(error.kind(), PluginErrorKind::PackageRevoked);
}

#[test]
fn restoring_a_revoked_package_does_not_implicitly_reactivate_it() {
    let root = tempdir().unwrap();
    let source = tempdir().unwrap();
    let store = PluginPackageStore::open(root.path()).unwrap();
    let installed = store
        .install_local(&package(source.path(), "acme/review", "1.0.0"))
        .unwrap();
    let authority = PluginActivationAuthority::in_memory(store).unwrap();
    authority
        .apply(request(
            &authority,
            "revoke-package",
            PluginAuthorityCommand::RevokePackage {
                package: installed.clone(),
            },
        ))
        .unwrap();
    authority
        .apply(request(
            &authority,
            "restore-package",
            PluginAuthorityCommand::RestorePackage {
                package: installed.clone(),
            },
        ))
        .unwrap();

    assert!(authority.snapshot().revoked().is_empty());
    assert!(authority.snapshot().activation().packages().is_empty());
    assert!(authority.snapshot().installed().is_empty());
}

#[test]
fn disable_commits_then_waits_for_exact_invocation_drain() {
    let root = tempdir().unwrap();
    let source = tempdir().unwrap();
    let store = PluginPackageStore::open(root.path()).unwrap();
    let installed = store
        .install_local(&package(source.path(), "acme/review", "1.0.0"))
        .unwrap();
    let authority = PluginActivationAuthority::in_memory(store).unwrap();
    authority
        .apply(request(
            &authority,
            "install",
            PluginAuthorityCommand::Install {
                package: installed.clone(),
            },
        ))
        .unwrap();
    authority
        .apply(request(
            &authority,
            "grant",
            PluginAuthorityCommand::Grant {
                package: installed.clone(),
            },
        ))
        .unwrap();
    authority
        .apply(request(
            &authority,
            "enable",
            PluginAuthorityCommand::Enable {
                package: installed.clone(),
            },
        ))
        .unwrap();
    let snapshot = authority.snapshot();
    let activation = snapshot.activation();
    let fence = authority
        .invocation_fence(activation, &activation.packages()[0])
        .unwrap();
    let lease = fence.acquire().unwrap();
    let subscription = authority.subscribe();
    let expected_revision = authority.snapshot().revision();
    let disable_authority = authority.clone();
    let package = installed;
    let (completed_sender, completed_receiver) = mpsc::channel();
    let disable = thread::spawn(move || {
        let result = disable_authority.apply(PluginAuthorityCommandRequest {
            command_id: PluginAuthorityCommandId::new("disable").unwrap(),
            expected_revision,
            command: PluginAuthorityCommand::Disable { package },
        });
        completed_sender.send(()).unwrap();
        result
    });

    assert_eq!(
        subscription
            .recv_timeout(Duration::from_secs(1))
            .unwrap()
            .activation_generation,
        3
    );
    assert!(!fence.authorizes());
    assert!(matches!(
        completed_receiver.recv_timeout(Duration::from_millis(50)),
        Err(mpsc::RecvTimeoutError::Timeout)
    ));
    drop(lease);
    disable.join().unwrap().unwrap();
    completed_receiver
        .recv_timeout(Duration::from_secs(1))
        .unwrap();
}

#[test]
fn enabling_a_new_version_switches_generation_without_mutating_the_old_object() {
    let root = tempdir().unwrap();
    let first_source = tempdir().unwrap();
    let second_source = tempdir().unwrap();
    let store = PluginPackageStore::open(root.path()).unwrap();
    let first = store
        .install_local(&package(first_source.path(), "acme/review", "1.0.0"))
        .unwrap();
    let second = store
        .install_local(&package(second_source.path(), "acme/review", "2.0.0"))
        .unwrap();
    let authority = PluginActivationAuthority::in_memory(store.clone()).unwrap();
    for (command_id, command) in [
        (
            "install-first",
            PluginAuthorityCommand::Install {
                package: first.clone(),
            },
        ),
        (
            "install-second",
            PluginAuthorityCommand::Install {
                package: second.clone(),
            },
        ),
        (
            "grant-first",
            PluginAuthorityCommand::Grant {
                package: first.clone(),
            },
        ),
        (
            "grant-second",
            PluginAuthorityCommand::Grant {
                package: second.clone(),
            },
        ),
        (
            "enable-first",
            PluginAuthorityCommand::Enable {
                package: first.clone(),
            },
        ),
    ] {
        authority
            .apply(request(&authority, command_id, command))
            .unwrap();
    }
    let snapshot = authority.snapshot();
    let activation = snapshot.activation();
    let first_fence = authority
        .invocation_fence(activation, &activation.packages()[0])
        .unwrap();

    authority
        .apply(request(
            &authority,
            "enable-second",
            PluginAuthorityCommand::Enable {
                package: second.clone(),
            },
        ))
        .unwrap();

    let snapshot = authority.snapshot();
    assert_eq!(snapshot.activation().generation(), 3);
    assert_eq!(
        snapshot.activation().packages()[0]
            .manifest()
            .version
            .to_string(),
        "2.0.0"
    );
    assert!(!first_fence.authorizes());
    assert_eq!(
        store
            .activate(&first)
            .unwrap()
            .manifest()
            .version
            .to_string(),
        "1.0.0"
    );
}

#[test]
fn unrelated_activation_change_does_not_revoke_an_exact_package_fence() {
    let root = tempdir().unwrap();
    let first_source = tempdir().unwrap();
    let second_source = tempdir().unwrap();
    let store = PluginPackageStore::open(root.path()).unwrap();
    let first = store
        .install_local(&package(first_source.path(), "acme/first", "1.0.0"))
        .unwrap();
    let second = store
        .install_local(&package(second_source.path(), "acme/second", "1.0.0"))
        .unwrap();
    let authority = PluginActivationAuthority::in_memory(store).unwrap();
    for (id, package) in [("install-first", &first), ("install-second", &second)] {
        authority
            .apply(request(
                &authority,
                id,
                PluginAuthorityCommand::Install {
                    package: package.clone(),
                },
            ))
            .unwrap();
    }
    authority
        .apply(request(
            &authority,
            "grant-first",
            PluginAuthorityCommand::Grant {
                package: first.clone(),
            },
        ))
        .unwrap();
    authority
        .apply(request(
            &authority,
            "enable-first",
            PluginAuthorityCommand::Enable {
                package: first.clone(),
            },
        ))
        .unwrap();
    let snapshot = authority.snapshot();
    let activation = snapshot.activation();
    let fence = authority
        .invocation_fence(activation, &activation.packages()[0])
        .unwrap();

    authority
        .apply(request(
            &authority,
            "grant-second",
            PluginAuthorityCommand::Grant {
                package: second.clone(),
            },
        ))
        .unwrap();
    authority
        .apply(request(
            &authority,
            "enable-second",
            PluginAuthorityCommand::Enable { package: second },
        ))
        .unwrap();
    assert!(fence.authorizes());
    assert!(fence.acquire().is_some());
}

#[test]
fn only_new_stdio_requests_require_fresh_consent_on_upgrade() {
    let profile = tempdir().unwrap();
    let source = tempdir().unwrap();
    let store = PluginPackageStore::open(profile.path()).unwrap();
    let installed = ["inferred", "explicit"].map(|name| {
        let root = source.path().join(name);
        fs::create_dir_all(root.join("skills/sample")).unwrap();
        fs::write(root.join("skills/sample/SKILL.md"), "Sample").unwrap();
        fs::write(root.join("run"), "fixture").unwrap();
        let mut plugin = serde_json::json!({"$schema": ash_plugin::PLUGIN_SCHEMA, "name": name});
        if name == "explicit" {
            plugin["extensions"] = serde_json::json!({"io.github.chogng.ash":{
                "permissions":[{"type":"process","executable":"run"}]
            }});
        }
        fs::write(root.join("plugin.json"), plugin.to_string()).unwrap();
        fs::write(
            root.join("mcp.json"),
            serde_json::json!({
                "$schema":"https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
                "mcpServers":{"sample":{"type":"stdio","command":"./run"}}
            })
            .to_string(),
        )
        .unwrap();
        store
            .install_local(&LocalPluginPackage::load(&root).unwrap())
            .unwrap()
    });
    let durable = serde_json::json!({
        "schemaVersion": 3, "nodeExecutionContractVersion": 2, "revision": 6, "activationGeneration": 3,
        "installed": installed, "enabled": installed, "granted": installed, "revoked": [],
        "active": installed.iter().map(|package| serde_json::json!({"package": package, "activationRevision": 3})).collect::<Vec<_>>(),
        "receipts": {}
    });
    fs::write(profile.path().join("authority.json"), durable.to_string()).unwrap();
    let reopened = PluginActivationAuthority::open(profile.path()).unwrap();
    let after = reopened.snapshot();
    assert_eq!(after.enabled().len(), 2);
    assert_eq!(after.granted(), &[installed[1].clone()]);
    assert_eq!(after.activation().packages().len(), 1);
    assert_eq!(after.revision(), 7);
    assert_eq!(after.activation().generation(), 4);
    reopened
        .apply(request(
            &reopened,
            "new-stdio-grant",
            PluginAuthorityCommand::Grant {
                package: installed[0].clone(),
            },
        ))
        .unwrap();
    drop(reopened);
    let again = PluginActivationAuthority::open(profile.path()).unwrap();
    assert_eq!(again.snapshot().activation().packages().len(), 2);
}

#[test]
fn old_local_javascript_grants_retire_without_removing_other_plugin_grants() {
    for api in ["vscode", "ash"] {
        for contract_version in [0, 1] {
            let profile = tempdir().unwrap();
            let source = tempdir().unwrap();
            let javascript_root = source.path().join("javascript");
            let ordinary_root = source.path().join("ordinary");
            let ordinary = package(&ordinary_root, "acme/ordinary", "1.0.0");
            package(&javascript_root, "acme/javascript", "1.0.0");
            let manifest_path = javascript_root.join("plugin.json");
            let mut manifest: serde_json::Value =
                serde_json::from_slice(&fs::read(&manifest_path).unwrap()).unwrap();
            manifest["extensions"]["io.github.chogng.ash"]["contributions"]["editorExtensions"] = serde_json::json!([{
                "id": "commands", "runtime": "javascript", "api": api, "entrypoint": "extension.cjs",
                "runtimeApiVersion": 1, "activationEvents": [{ "type": "onCommand", "id": "test.command" }],
                "capabilities": ["command", "taskProvider"]
            }]);
            fs::write(&manifest_path, serde_json::to_vec(&manifest).unwrap()).unwrap();
            fs::write(
                javascript_root.join("extension.cjs"),
                "exports.activate = () => {}; ",
            )
            .unwrap();
            let javascript = LocalPluginPackage::load(&javascript_root).unwrap();
            // Populate immutable content and historical persistence directly; current admission
            // must reject retired author APIs, so it cannot be used to manufacture old records.
            let store = PluginPackageStore::open(profile.path()).unwrap();
            let installed = [
                store.install_local(&javascript).unwrap(),
                store.install_local(&ordinary).unwrap(),
            ];
            let mut durable = serde_json::json!({
                "schemaVersion": 3, "revision": 6, "activationGeneration": 3,
                "installed": installed, "enabled": installed, "granted": installed, "revoked": [],
                "active": installed.iter().map(|package| serde_json::json!({"package": package, "activationRevision": 3})).collect::<Vec<_>>(),
                "receipts": {}
            });
            if contract_version != 0 {
                durable["nodeExecutionContractVersion"] = serde_json::json!(contract_version);
            }
            fs::write(
                profile.path().join("authority.json"),
                serde_json::to_vec(&durable).unwrap(),
            )
            .unwrap();
            let reopened = PluginActivationAuthority::open(profile.path()).unwrap();
            let after = reopened.snapshot();
            assert_eq!(after.granted(), &[installed[1].clone()]);
            assert_eq!(after.enabled().len(), 2);
            assert_eq!(after.activation().packages().len(), 1);
            assert_eq!(after.revision(), 7);
            assert_eq!(after.activation().generation(), 4);
            let granted = reopened.apply(request(
                &reopened,
                "new-node-grant",
                PluginAuthorityCommand::Grant {
                    package: installed[0].clone(),
                },
            ));
            if api == "ash" {
                granted.unwrap();
                drop(reopened);
                let again = PluginActivationAuthority::open(profile.path()).unwrap();
                assert_eq!(again.snapshot().granted().len(), 2);
                assert_eq!(again.snapshot().activation().packages().len(), 2);
            } else {
                assert_eq!(
                    granted.unwrap_err().kind(),
                    PluginErrorKind::ManifestInvalid
                );
                reopened
                    .apply(request(
                        &reopened,
                        "disable-retired",
                        PluginAuthorityCommand::Disable {
                            package: installed[0].clone(),
                        },
                    ))
                    .unwrap();
                reopened
                    .apply(request(
                        &reopened,
                        "uninstall-retired",
                        PluginAuthorityCommand::Uninstall {
                            package: installed[0].clone(),
                        },
                    ))
                    .unwrap();
                assert_eq!(reopened.snapshot().installed(), &[installed[1].clone()]);
                assert_eq!(reopened.snapshot().granted(), &[installed[1].clone()]);
            }
        }
    }
}

#[test]
fn retired_author_packages_cannot_enter_authority_through_local_or_direct_install() {
    let profile = tempdir().unwrap();
    let source = tempdir().unwrap();
    package(source.path(), "acme/retired", "1.0.0");
    let path = source.path().join("plugin.json");
    let mut manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    manifest["extensions"]["io.github.chogng.ash"]["contributions"]["editorExtensions"] = serde_json::json!([{
        "id": "commands", "runtime": "javascript", "entrypoint": "extension.cjs", "runtimeApiVersion": 1,
        "activationEvents": [{"type": "onCommand", "id": "test.run"}], "capabilities": ["command"]
    }]);
    fs::write(path, serde_json::to_vec(&manifest).unwrap()).unwrap();
    fs::write(
        source.path().join("extension.cjs"),
        "exports.activate = () => {};",
    )
    .unwrap();
    let local = LocalPluginPackage::load(source.path()).unwrap();
    let authority = PluginActivationAuthority::open(profile.path()).unwrap();
    assert_eq!(
        authority
            .install_local(PluginAuthorityCommandId::new("local").unwrap(), 0, &local)
            .unwrap_err()
            .kind(),
        PluginErrorKind::ManifestInvalid
    );
    let store = PluginPackageStore::open(profile.path()).unwrap();
    let stored = store.install_local(&local).unwrap();
    assert_eq!(
        authority
            .apply(request(
                &authority,
                "direct",
                PluginAuthorityCommand::Install { package: stored }
            ))
            .unwrap_err()
            .kind(),
        PluginErrorKind::ManifestInvalid
    );
    assert!(authority.snapshot().installed().is_empty());
}
