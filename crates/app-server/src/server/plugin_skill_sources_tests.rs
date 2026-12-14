use ash_core_plugins::LocalPluginPackage;
use ash_core_plugins::PluginActivationAuthority;
use ash_core_plugins::PluginAuthorityCommand;
use ash_core_plugins::PluginAuthorityCommandId;
use ash_core_plugins::PluginAuthorityCommandRequest;
use ash_skills_extension::DynamicSkillSourceProvider;
use std::fs;
use tempfile::tempdir;

use super::PluginSkillSourceProvider;

#[test]
fn effective_plugin_contributions_project_only_direct_skill_directories() {
    let root = tempdir().unwrap();
    let source = root.path().join("source");
    fs::create_dir_all(source.join("skills/review")).unwrap();
    fs::create_dir_all(source.join("skills/extra/undeclared")).unwrap();
    fs::write(
        source.join("skills/review/SKILL.md"),
        "---\nname: review\ndescription: Review code.\n---\n# Review",
    )
    .unwrap();
    fs::write(
        source.join("skills/extra/undeclared/SKILL.md"),
        "---\nname: undeclared\ndescription: Hidden.\n---\n# Hidden",
    )
    .unwrap();
    fs::write(
        source.join("plugin.json"),
        r#"{
            "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
            "name": "review", "version": "1.0.0",
            "extensions": {"io.github.chogng.ash": {
                "id": "acme/review",
                "displayName": "Review",
                "compatibility": {"ash": ">=0.1.0"}
            }}
        }"#,
    )
    .unwrap();
    let local = LocalPluginPackage::load(&source).unwrap();
    let authority = PluginActivationAuthority::open(root.path().join("profile")).unwrap();
    let installed = authority
        .install_local(PluginAuthorityCommandId::new("install").unwrap(), 0, &local)
        .unwrap()
        .package;
    for (id, command) in [
        (
            "grant",
            PluginAuthorityCommand::Grant {
                package: installed.clone(),
            },
        ),
        (
            "enable",
            PluginAuthorityCommand::Enable {
                package: installed.clone(),
            },
        ),
    ] {
        authority
            .apply(PluginAuthorityCommandRequest {
                command_id: PluginAuthorityCommandId::new(id).unwrap(),
                expected_revision: authority.snapshot().revision(),
                command,
            })
            .unwrap();
    }

    let provider = PluginSkillSourceProvider::new(authority.clone());
    let snapshot = provider.snapshot().unwrap();
    let catalog = ash_skills::SkillCatalog::discover(snapshot.roots).unwrap();

    assert_eq!(catalog.snapshot().list().len(), 1);
    assert_eq!(catalog.snapshot().list()[0].id().name.as_str(), "review");
    assert_eq!(
        catalog.snapshot().list()[0].id().source.as_str(),
        "plugin-acme/review:skill-source:review"
    );

    authority
        .apply(PluginAuthorityCommandRequest {
            command_id: PluginAuthorityCommandId::new("disable").unwrap(),
            expected_revision: authority.snapshot().revision(),
            command: PluginAuthorityCommand::Disable { package: installed },
        })
        .unwrap();
    assert!(provider.snapshot().unwrap().roots.is_empty());
}
