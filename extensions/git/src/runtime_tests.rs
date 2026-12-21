use super::accept_repository_status;
use crate::model::Configuration;
use crate::model::Head;
use crate::model::Repository;
use crate::model::RepositoryDescriptor;
use crate::model::Status;
use std::collections::BTreeSet;

#[test]
fn parent_discovery_never_interrupts_or_switches_sessions() {
    use super::ParentRepositoryAction;
    use super::parent_repository_action;

    let session = serde_json::json!({"isSessionsWindow": true});
    for policy in ["prompt", "always", "never"] {
        assert_eq!(
            parent_repository_action(&session, policy),
            ParentRepositoryAction::Ignore
        );
    }
    let ide = serde_json::json!({"isSessionsWindow": false});
    assert_eq!(
        parent_repository_action(&ide, "prompt"),
        ParentRepositoryAction::Notify
    );
    assert_eq!(
        parent_repository_action(&ide, "always"),
        ParentRepositoryAction::Open
    );
    assert_eq!(
        parent_repository_action(&ide, "never"),
        ParentRepositoryAction::Ignore
    );
}

fn status(stream: &str, revision: u64) -> Status {
    Status {
        repository_id: "repo".into(),
        stream_instance_id: stream.into(),
        revision,
        history_revision: 1,
        history_change_silent: false,
        path: String::new(),
        head: Head::Unborn {
            name: "main".into(),
        },
        changes: Vec::new(),
        integration: None,
    }
}

fn repository(initial_status: Option<Status>) -> Repository {
    Repository {
        descriptor: RepositoryDescriptor {
            id: "repo".into(),
            label: "Test".into(),
            path: String::new(),
            dir_id: None,
            parent_path: None,
        },
        root_uri: crate::paths::ResourceUri::parse("file:///workspace").unwrap(),
        configuration: Configuration::default(),
        status: initial_status,
        incoming_changes: None,
        catalog: None,
        draft: "Retained draft".into(),
        input_revision: 7,
        operation: None,
        history_operation_revision: 0,
        error: String::new(),
        notice: String::new(),
        commit_editor_head: None,
        blame: None,
        pending_paths: None,
        retired_streams: BTreeSet::new(),
    }
}

#[test]
fn resource_paths_decode_without_host_filesystem_path_rules() {
    let mut repository = repository(None);
    for root in [
        "file:///workspace",
        "file:///C:/workspace",
        "file://server/share/workspace",
    ] {
        repository.root_uri = crate::paths::ResourceUri::parse(root).unwrap();
        for (encoded, expected) in [
            ("image.bin", "image.bin"),
            ("src/nested/file.txt", "src/nested/file.txt"),
            ("space%20and+plus%2520.txt", "space and+plus%20.txt"),
            ("%E4%B8%AD%E6%96%87.txt", "中文.txt"),
        ] {
            assert_eq!(
                crate::changes::relative_resource(&repository, &format!("{root}/{encoded}")),
                Some(crate::paths::RepoPath::parse(expected).unwrap()),
                "{root}/{encoded}"
            );
        }
        for resource in [
            format!("{root}-other/file.txt"),
            format!("{root}/%FF.txt"),
            root.into(),
        ] {
            assert_eq!(
                crate::changes::relative_resource(&repository, &resource),
                None
            );
        }
        assert_eq!(
            crate::changes::relative_resource(&repository, "file://other/share/workspace/file.txt"),
            None
        );
    }
}

#[test]
fn restarted_repository_stream_rejects_late_retired_and_older_snapshots() {
    let mut repository = repository(Some(status("first", 20)));
    accept_repository_status(&mut repository, status("second", 1));
    accept_repository_status(&mut repository, status("first", 21));
    assert_eq!(
        repository.status.as_ref().unwrap().stream_instance_id,
        "second"
    );
    assert_eq!(repository.status.as_ref().unwrap().revision, 1);
    accept_repository_status(&mut repository, status("second", 0));
    assert_eq!(repository.status.as_ref().unwrap().revision, 1);
    accept_repository_status(&mut repository, status("second", 2));
    assert_eq!(repository.status.as_ref().unwrap().revision, 2);
    assert_eq!(repository.draft, "Retained draft");
    assert_eq!(repository.input_revision, 7);
}

#[test]
fn incoming_decorations_follow_commits_without_invalidating_for_worktree_edits() {
    let mut initial = status("first", 1);
    initial.head = Head::Branch {
        name: "main".into(),
        object_id: "a".repeat(40),
        upstream: Some(crate::model::Upstream {
            name: "origin/main".into(),
            object_id: Some("b".repeat(40)),
            ahead: 1,
            behind: 1,
        }),
    };
    let path = crate::paths::RepoPath::parse("file.txt").unwrap();
    let mut repository = repository(Some(initial.clone()));
    repository.incoming_changes = Some(std::sync::Arc::new(crate::model::IncomingChanges {
        head: initial.head.clone(),
        stream_instance_id: initial.stream_instance_id.clone(),
        history_revision: initial.history_revision,
        changes: [(path.clone(), "modified".into())].into(),
    }));
    let mut worktree_edit = initial.clone();
    worktree_edit.revision = 2;
    accept_repository_status(&mut repository, worktree_edit);
    assert_eq!(repository.incoming_change(&path), Some("modified"));
    repository.configuration = Configuration(serde_json::json!({"decorations.enabled":false}));
    assert_eq!(repository.incoming_change(&path), None);
    repository.configuration = Configuration::default();
    let mut rewritten = repository.clone();
    let mut same_counts = rewritten.status.clone().unwrap();
    same_counts.revision = 3;
    same_counts.history_revision += 1;
    accept_repository_status(&mut rewritten, same_counts);
    assert!(rewritten.incoming_changes.is_none());
    let mut fetched = initial.clone();
    fetched.revision = 3;
    if let Head::Branch {
        upstream: Some(upstream),
        ..
    } = &mut fetched.head
    {
        upstream.object_id = Some("c".repeat(40));
    }
    accept_repository_status(&mut repository, fetched);
    assert!(repository.incoming_changes.is_none());
    accept_repository_status(&mut repository, initial);
    assert_eq!(repository.incoming_change(&path), None);
    assert_eq!(repository.status.as_ref().unwrap().revision, 3);
}

#[test]
fn initial_watched_status_respects_client_policy_and_never_overwrites_a_live_view() {
    let mut initial = repository(None);
    assert!(super::accept_initial_repository_status(
        &mut initial,
        Some(status("new", 1))
    ));
    assert!(!super::accept_initial_repository_status(
        &mut initial,
        Some(status("new", 9))
    ));
    assert_eq!(initial.status.as_ref().unwrap().revision, 1);
    for configuration in [
        serde_json::json!({"path": "/custom/git"}),
        serde_json::json!({"path": ["/custom/git"]}),
        serde_json::json!({"similarityThreshold": 75}),
    ] {
        let mut customized = repository(None);
        customized.configuration = Configuration(configuration);
        assert!(!super::accept_initial_repository_status(
            &mut customized,
            Some(status("new", 1))
        ));
        assert!(customized.status.is_none());
    }
    let mut missing = repository(None);
    assert!(!super::accept_initial_repository_status(&mut missing, None));
    let mut foreign = status("foreign", 1);
    foreign.repository_id = "another-repository".into();
    assert!(!super::accept_initial_repository_status(
        &mut missing,
        Some(foreign)
    ));
}

#[test]
fn editor_discovery_skips_known_repositories_but_detects_unknown_workspace_paths() {
    for workspace in ["file:///workspace", "ash-remote://ssh+host/workspace"] {
        let mut state = super::State::default();
        state.folders.push(crate::model::WorkspaceFolder {
            id: "workspace".into(),
            name: "Workspace".into(),
            uri: crate::paths::ResourceUri::parse(workspace).unwrap(),
        });
        let mut known = repository(None);
        known.root_uri = crate::paths::ResourceUri::parse(&format!("{workspace}/repo")).unwrap();
        state.repositories.insert("repo".into(), known);
        for resources in [
            serde_json::json!([]),
            serde_json::json!([
                format!("{workspace}/repo/src/first.ts"),
                format!("{workspace}/repo/tests/second.ts")
            ]),
            serde_json::json!([
                "git-index:/file.ts?revision=1",
                "untitled:/new",
                "file:///outside/file.ts"
            ]),
            serde_json::json!(["ash-remote://ssh+other/workspace/new/file.ts"]),
        ] {
            assert!(
                !super::editor_resources_need_discovery(&state, resources.as_array().unwrap()),
                "{resources}"
            );
        }
        for path in ["new-repo/file.ts", "repo-other/file.ts"] {
            let resources = serde_json::json!([format!("{workspace}/{path}")]);
            assert!(
                super::editor_resources_need_discovery(&state, resources.as_array().unwrap()),
                "{resources}"
            );
        }
    }
}

#[test]
fn primary_action_only_synchronizes_outstanding_commits() {
    let mut repository = repository(Some(status("first", 1)));
    repository.draft.clear();
    for (ahead, behind, expected) in [
        (0, 0, "commit"),
        (1, 0, "sync"),
        (0, 1, "sync"),
        (2, 3, "sync"),
    ] {
        repository.status.as_mut().unwrap().head = Head::Branch {
            name: "main".into(),
            object_id: "commit".into(),
            upstream: Some(crate::model::Upstream {
                name: "origin/main".into(),
                object_id: None,
                ahead,
                behind,
            }),
        };
        assert_eq!(crate::scm::primary_action(&repository), expected);
        repository.draft = "Keep committing a draft".into();
        assert_eq!(crate::scm::primary_action(&repository), "commit");
        repository.draft.clear();
    }
    repository.status.as_mut().unwrap().head = Head::Branch {
        name: "feature".into(),
        object_id: "commit".into(),
        upstream: None,
    };
    assert_eq!(crate::scm::primary_action(&repository), "publish");
    repository.status.as_mut().unwrap().head = Head::Detached {
        object_id: "commit".into(),
    };
    assert_eq!(crate::scm::primary_action(&repository), "commit");
}

#[test]
fn upstream_snapshots_preserve_optional_captured_commits() {
    for value in [
        serde_json::json!({"name":"origin/main","ahead":0,"behind":0}),
        serde_json::json!({"name":"origin/main","objectId":"captured-tip","ahead":1,"behind":0}),
    ] {
        let upstream: crate::model::Upstream = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(upstream.object_id.as_deref(), value["objectId"].as_str());
        assert_eq!(serde_json::to_value(upstream).unwrap(), value);
    }
}
