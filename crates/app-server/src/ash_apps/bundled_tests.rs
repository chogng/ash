use super::*;
use crate::ash_apps::SCIENCE;
use ash_config::SkillEnablement;
use ash_config::SkillId;
use ash_config::SkillName;
use ash_config::SkillSourceId;
use ash_core_plugins::EditorExtensionPolicyAction;

#[test]
fn packaged_workbench_reserves_its_exact_release_and_retires_old_servers() {
    let dir = tempfile::tempdir().unwrap();
    let policy = Arc::new(EditorExtensionPolicy::open(dir.path().join("policy.json")).unwrap());
    let root = dir.path().join("package");
    std::fs::create_dir_all(root.join("server")).unwrap();
    let manifest = serde_json::json!({
        "publisher":"ash","name":"science",
        "ashAgentPlugin":{"skills":["science"],"mcpServers":["science","literature"]}
    });
    std::fs::write(root.join("package.json"), manifest.to_string()).unwrap();
    let plugin = BundledPlugin::load(&SCIENCE, root, dir.path(), policy.clone()).unwrap();
    let apps = crate::ash_apps::register(None, std::slice::from_ref(&plugin)).unwrap();
    assert!(!apps.accepts_package("ash.science@ash"));
    assert!(apps.accepts_package("ash.science@other"));
    let skill = |source| {
        SkillId::new(
            SkillSourceId::new(source).unwrap(),
            SkillName::new("science").unwrap(),
        )
    };
    let enabled = |id: &SkillId| {
        let mut config = ash_config::SkillsConfig::default();
        plugin.project_skills(&mut config).unwrap();
        config.skill_enablement(id) == SkillEnablement::Enabled
    };
    let built_in = skill("builtin:skill-source:ash-release");
    assert!(enabled(&built_in));
    assert!(!enabled(&skill(
        "extension_packages-ash.science@ash:skill-source:science"
    )));
    assert!(enabled(&skill(
        "extension_packages-ash.science@other:skill-source:science"
    )));
    let fence = Fence {
        plugin: plugin.clone(),
        generation: 0,
        _lease: None,
    };
    assert!(fence.acquire().is_some());
    let toggle = |action| {
        policy
            .set_built_in_enablement(plugin.id(), action, policy.generation())
            .unwrap();
        plugin.reconcile_enablement().unwrap();
    };
    toggle(EditorExtensionPolicyAction::Disable);
    assert!(!enabled(&built_in));
    assert!(plugin.servers().is_empty());
    assert!(fence.acquire().is_none());
    toggle(EditorExtensionPolicyAction::Enable);
    assert!(enabled(&built_in));
    assert!(fence.acquire().is_none());
}
