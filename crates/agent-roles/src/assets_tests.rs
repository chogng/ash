use super::*;

#[test]
fn built_in_roles_are_packaged_as_validated_definitions() {
    let snapshot = built_in_roles();

    assert!(snapshot.diagnostics().is_empty());
    assert_eq!(snapshot.entries().len(), 6);
    let role = snapshot
        .entries()
        .iter()
        .find(|role| role.name() == "issue")
        .unwrap();
    assert_eq!(role.name(), "issue");
    assert_eq!(role.source(), &AgentRoleSource::BuiltIn);
    assert_eq!(role.version(), Some(6));
    assert_eq!(
        role.tools().unwrap(),
        ["spawn_agent", "send_agent_message", "wait_agent"]
    );
    assert_eq!(
        role.required_tools(),
        ["spawn_agent", "send_agent_message", "wait_agent"]
    );
    assert_eq!(role.optional_tools(), ["tool_search"]);
    assert_eq!(role.tool_sets(), ["core.github.issues"]);
    assert_eq!(role.delegation_tools(), None);
    assert!(role.disallowed_delegation_tools().is_empty());
    assert!(role.required_delegation_tools().is_empty());
    assert_eq!(role.skills(), None);
    assert_eq!(
        role.required_skills(),
        ["builtin:skill-source:ash-release/github-workflow"]
    );
    assert!(role.role_instructions().contains("[issue #"));
    assert!(role.content_digest().starts_with("sha256:"));
    assert!(
        snapshot
            .entries()
            .iter()
            .all(|role| role.name() != "general")
    );
}

#[test]
fn addressable_roles_keep_consultation_and_code_review_instructions_in_the_catalog() {
    let roles = built_in_roles();
    let advisor = roles.get("advisor").unwrap();
    assert_eq!(advisor.launch(), crate::RoleLaunch::Any);
    assert_eq!(advisor.tools(), Some([].as_slice()));
    assert_eq!(advisor.delegation_tools(), Some([].as_slice()));
    assert!(advisor.role_instructions().contains("You have no tools"));
    let reviewer = roles.get("code-review").unwrap();
    assert_eq!(reviewer.launch(), crate::RoleLaunch::Any);
    assert_eq!(reviewer.delegation_tools(), Some([].as_slice()));
    assert_eq!(
        reviewer.required_skills(),
        ["builtin:skill-source:ash-release/code-review"]
    );
    assert!(reviewer.role_instructions().contains("overall_correctness"));
    assert!(reviewer.role_instructions().contains("Do not modify"));
}

#[test]
fn team_roles_are_scoped_to_the_coordinator() {
    let roles = built_in_roles();
    let team = roles.get("team/implementer").unwrap();
    let coordinator = roles.get("team/coordinator").unwrap();
    assert_eq!(team.relative_path(), Path::new("team/implementer.md"));
    assert_eq!(team.callers(), ["team/coordinator"]);
    assert!(team.delegates().unwrap().is_empty());
    assert!(coordinator.callers().is_empty());
    assert!(roles.get("implementer").is_none());
}
