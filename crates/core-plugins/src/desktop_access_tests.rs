use super::*;

fn package(policy: &DesktopGrant) -> PackageRef {
    PackageRef {
        id: policy.package_id.clone(),
        version: "0.13.0".into(),
        digest: format!("sha256:{}", "a".repeat(64)),
    }
}

#[test]
fn native_policy_survives_release_updates_but_not_target_or_source_changes() {
    for policy in POLICIES.iter() {
        let mut pkg = package(policy);
        let request = DesktopAccess {
            application: policy.application.clone(),
            modules: vec![],
        };
        let grant = DesktopGrant::find(&pkg, &policy.server).unwrap();
        assert!(grant.authorize(None).is_none());
        assert!(grant.authorize(Some(&request)).is_some());
        assert!(
            grant
                .authorize(Some(&DesktopAccess {
                    application: "Other.App".into(),
                    ..request
                }))
                .is_none()
        );
        pkg.version = "100.2.3".into();
        pkg.digest = format!("sha256:{}", "b".repeat(64));
        let updated = DesktopGrant::find(&pkg, &policy.server).unwrap();
        assert_eq!(updated.target_json(), grant.target_json());
        assert!(DesktopGrant::find(&pkg, "other").is_none());
        let mut permissions = vec!["desktop:Forged.App".into()];
        add_review_permission(
            &pkg,
            CapabilityKind::Skill,
            &policy.server,
            &mut permissions,
        );
        assert!(permissions.is_empty());
        add_review_permission(&pkg, CapabilityKind::Mcp, &policy.server, &mut permissions);
        assert_eq!(permissions, [format!("desktop:{}", policy.application)]);
        pkg.id.push_str("-copy");
        assert!(DesktopGrant::find(&pkg, &policy.server).is_none());
    }
}
