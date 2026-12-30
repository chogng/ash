use crate::SkillCatalog;
use crate::SkillSourceId;
use crate::SkillSourceKind;
use crate::SkillSourceRoot;
use std::path::Path;

#[test]
fn repository_built_in_skills_form_a_valid_catalog() {
    // Scan the actual assets tree so stale directories and omitted resources are detected.
    let source = SkillSourceRoot::built_in(
        SkillSourceId::new("builtin:skill-source:ash-release").unwrap(),
        Path::new(env!("CARGO_MANIFEST_DIR")).join("assets"),
    )
    .unwrap();
    let catalog = SkillCatalog::discover(vec![source]).unwrap();
    let snapshot = catalog.snapshot();
    assert!(
        snapshot.diagnostics().is_empty(),
        "{:?}",
        snapshot.diagnostics()
    );
    assert_eq!(
        snapshot
            .list()
            .iter()
            .map(|entry| (
                entry.id().name.as_str(),
                entry
                    .metadata()
                    .extensions()
                    .get("composer-visibility")
                    .map(String::as_str),
            ))
            .collect::<Vec<_>>(),
        [
            ("ash-data-dashboard", Some("hidden")),
            ("ash-design-systems", Some("hidden")),
            ("ash-extension-development", Some("ide")),
            ("ash-mod-creator", Some("hidden")),
            ("ash-theme-creator", Some("hidden")),
            ("code-review", None),
            ("create-instructions", Some("hidden")),
            ("github-workflow", None),
            ("skill-creator", Some("hidden")),
        ]
    );
    assert!(
        snapshot
            .list()
            .iter()
            .all(|entry| entry.source().kind() == SkillSourceKind::BuiltIn)
    );
}
