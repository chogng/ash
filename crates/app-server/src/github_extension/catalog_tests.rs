use super::*;

fn source() -> String {
    std::fs::read_to_string(root().unwrap().join("agent/tools.yaml")).unwrap()
}

#[test]
fn github_catalog_preserves_bindings_and_projects_the_same_offline_definitions() {
    let catalog = parse(source().as_bytes()).unwrap();
    let manifest = manifest().unwrap();
    let labels = manifest["ashAgentPlugin"]["tools"].as_object().unwrap();
    assert_eq!(labels.len(), catalog.tools.len());
    assert!(
        catalog
            .tools
            .iter()
            .all(|entry| labels.contains_key(entry.definition.name().as_str()))
    );
    assert_eq!(
        catalog
            .tools
            .iter()
            .filter(|e| e.operation.writes())
            .count(),
        4
    );
    assert_eq!(catalog.tools.iter().filter(|e| e.issue).count(), 7);
    assert_eq!(catalog.mcp_issue_tools.len(), 6);
    assert!(
        !catalog
            .tools
            .iter()
            .find(|e| e.operation == Operation::CreateIssue)
            .unwrap()
            .issue
    );
    assert_eq!(
        for_export(&root().unwrap().join("agent/tools.yaml")).unwrap(),
        definitions().collect::<Vec<_>>()
    );
}

#[test]
fn github_catalog_refuses_inconsistent_schema_authority_or_partial_updates() {
    let yaml = source();
    for (before, after) in [
        ("version: 1", "version: 2"),
        ("version: 1", "version: 1\nversion: 1"),
        ("tool_set: core.github", "tool_set: core.other"),
        ("github_issue_comment:", "other:"),
        ("issue: true", "writes: false"),
        ("account_id: selected_account", "account_id: account"),
        ("number: id", "wrong_field: id"),
        ("number: id", "number: unknown"),
        ("number: id", "number: text"),
        ("page: file_page", "page: page"),
        ("list_issues", "issue_read"),
    ] {
        let changed = yaml.replacen(before, after, 1);
        assert_ne!(yaml, changed);
        assert!(parse(changed.as_bytes()).is_err(), "{before} -> {after}");
    }
}

#[test]
fn github_description_edit_changes_only_its_definition_and_grant_digest() {
    let yaml = source();
    let before = parse(yaml.as_bytes()).unwrap();
    let after = parse(
        yaml.replacen(
            "Read a github.com pull request",
            "Inspect a github.com pull request",
            1,
        )
        .as_bytes(),
    )
    .unwrap();
    for (previous, updated) in before.tools.iter().zip(after.tools) {
        assert!(previous.operation == updated.operation);
        assert_eq!(
            previous.operation.authority(),
            updated.operation.authority()
        );
        assert_eq!(
            previous.definition.digest() != updated.definition.digest(),
            previous.operation == Operation::PullRequest
        );
    }
}
