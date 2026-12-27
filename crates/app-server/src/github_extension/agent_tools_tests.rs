use std::sync::Mutex;

use ash_action_policy::ExecutionDecision;
use ash_async_utils::CancellationSource;
use ash_core::ToolActivationResult;
use ash_core::ToolAuthorization;
use ash_core::ToolService;
use ash_login::LoginError;

use ash_protocol::ToolCall;
use ash_protocol::ToolCallId;
use ash_protocol::ToolExecutionOutput;
use github::GitHubAuthorization;

use super::*;

const HEAD_SHA: &str = "0123456789012345678901234567890123456789";

struct Credentials;

#[async_trait::async_trait]
impl GitHubCredentialProvider for Credentials {
    async fn authorization(&self) -> Result<GitHubAuthorization, LoginError> {
        Ok(GitHubAuthorization {
            host: HOST.into(),
            account_id: "active-account".into(),
            grant_id: "current-grant".into(),
        })
    }

    async fn token(&self, _: &GitHubAuthorization) -> Result<ash_secrets::SecretValue, LoginError> {
        panic!("agent tools must not read credentials")
    }
}

#[derive(Default)]
struct Provider(Mutex<Vec<GitHubRequest>>);

#[async_trait::async_trait]
impl GitHubProvider for Provider {
    async fn call(
        &self,
        authorization: Option<GitHubAuthorization>,
        request: GitHubRequest,
        _: &CancellationToken,
    ) -> github::Result<GitHubResponse> {
        assert_eq!(authorization.unwrap().grant_id, "current-grant");
        assert!(!request.is_write());
        self.0.lock().unwrap().push(request);
        Ok(GitHubResponse::CheckDetails(github::CheckDetails {
            title: "Build failure".into(),
            summary: "failed".into(),
            text: "日志".repeat(CHECK_TEXT_BYTES),
            annotations: vec![],
            next_page: Some(2),
            app_slug: None,
            actions_job: true,
        }))
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_tools_are_deferred_and_reviewed_by_the_extension_policy() {
    let mut builder = ExtensionRegistryBuilder::new();
    install(
        &mut builder,
        Arc::new(Credentials),
        Arc::new(Provider::default()),
    );
    let port = crate::extension_tools::compose_extension_tools(&builder.build(), None)
        .unwrap()
        .unwrap();
    let combined = crate::tool_composition::compose_test_tools(vec![port])
        .unwrap()
        .unwrap();
    let model = combined
        .tools
        .model_definitions(&Default::default())
        .unwrap();
    assert_eq!(
        model
            .iter()
            .map(|tool| tool.name.as_str())
            .collect::<Vec<_>>(),
        ["tool_search"]
    );
    let name = ToolName::new("github_pr_read").unwrap();
    let cancellation = CancellationSource::new();
    let search = ToolCall {
        id: ToolCallId::new("find-github-read").unwrap(),
        name: ToolName::new("tool_search").unwrap(),
        arguments: json!({"query":"github_pr_read","strategy":"bm25","limit":1}),
    };
    let review = combined
        .tools
        .prepare_with_facts(&search, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();
    let ExecutionDecision::RunUnsandboxed { grant_id } = combined
        .policy
        .decide_async(None, &review, &cancellation.token())
        .await
        .unwrap()
    else {
        panic!("discovery requires its host grant");
    };
    let ToolExecutionOutput::Success(output) = combined
        .tools
        .execute_async(
            &search,
            &ToolAuthorization::UnsandboxedGrant { grant_id },
            &cancellation.token(),
            &ash_core::ToolExecutionFacts::test_turn(),
            std::sync::Arc::new(ash_core::test_support::TestToolPort),
            &mut ash_core::test_support::TestToolPort,
        )
        .await
        .unwrap()
    else {
        panic!("GitHub PR read was not found");
    };
    let result = ToolActivationResult {
        call: search,
        binding: None,
        text: output.into(),
    };
    let loaded = combined
        .tools
        .model_catalog_snapshot(&mut std::iter::once(&result))
        .unwrap();
    assert_eq!(
        loaded
            .definitions()
            .iter()
            .map(|tool| tool.name.as_str())
            .collect::<Vec<_>>(),
        ["github_pr_read", "tool_search"]
    );
    let call = ToolCall {
        id: ToolCallId::new("github-read").unwrap(),
        name,
        arguments: json!({"owner":"ash","repository":"app","account_id":null,"number":12}),
    };
    let review = combined
        .tools
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();
    assert!(matches!(
        combined
            .policy
            .decide_async(None, &review, &cancellation.token())
            .await
            .unwrap(),
        ExecutionDecision::AskUser(_)
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_tool_permissions_apply_to_frozen_calls_and_catalogs() {
    use ash_core_plugins::BuiltInToolPermission;
    use ash_core_plugins::EditorExtensionPolicy;
    use ash_protocol::ApprovalMode;

    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("profile.json");
    let policy = Arc::new(EditorExtensionPolicy::open(path.clone()).unwrap());
    let mut builder = ExtensionRegistryBuilder::new();
    let provider = Arc::new(Provider::default());
    install(&mut builder, Arc::new(Credentials), provider.clone());
    let registry = builder.build();
    let compose = || {
        let port = crate::extension_tools::compose_extension_tools(&registry, Some(&policy))
            .unwrap()
            .unwrap();
        crate::tool_composition::compose_test_tools(vec![port])
            .unwrap()
            .unwrap()
    };
    let combined = compose();
    let definition = Operation::PullRequest.definition();
    let name = definition.name().to_string();
    let digest = definition.digest().to_string();
    let tools = std::collections::BTreeMap::from([(name.clone(), digest.clone())]);
    let id = crate::github_extension::ID;
    let call = ToolCall {
        id: ToolCallId::new("github-policy").unwrap(),
        name: definition.name().clone(),
        arguments: json!({"owner":"ash","repository":"app","account_id":null,"number":12}),
    };
    let token = CancellationSource::new();
    let review = combined
        .tools
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();
    let decide = async |mode| {
        ash_core::decide_turn_action(
            combined.policy.as_ref(),
            &combined.policy.revision(),
            mode,
            &review,
            &token.token(),
        )
        .await
        .unwrap()
    };
    for mode in [
        ApprovalMode::Manual,
        ApprovalMode::Auto,
        ApprovalMode::BypassPermissions,
    ] {
        assert!(matches!(decide(mode).await, ExecutionDecision::AskUser(_)));
    }
    policy
        .set_tool_permission(id, &tools, BuiltInToolPermission::Allow, 1)
        .unwrap();
    let ExecutionDecision::RunUnsandboxed { grant_id } = decide(ApprovalMode::Manual).await else {
        panic!("missing tool grant")
    };
    let other_grant = ash_action_policy::GrantId::new(format!(
        "plugin-tool:{id}:{}",
        Operation::Issue.definition().digest()
    ));
    assert!(
        combined
            .tools
            .execute_async(
                &call,
                &ToolAuthorization::UnsandboxedGrant {
                    grant_id: other_grant
                },
                &token.token(),
                &ash_core::ToolExecutionFacts::test_turn(),
                std::sync::Arc::new(ash_core::test_support::TestToolPort),
                &mut ash_core::test_support::TestToolPort
            )
            .await
            .is_err()
    );
    let reopened = EditorExtensionPolicy::open(path).unwrap();
    assert_eq!(
        reopened.tool_permission(id, &name, &digest),
        BuiltInToolPermission::Allow
    );
    assert_eq!(
        reopened.tool_permission(id, &name, "changed"),
        BuiltInToolPermission::Ask
    );
    assert_eq!(
        policy.set_tool_permission(id, &tools, BuiltInToolPermission::Deny, 1),
        Err(ash_core_plugins::EditorExtensionPolicyError::RevisionConflict)
    );
    policy
        .set_tool_permission(id, &tools, BuiltInToolPermission::Deny, 2)
        .unwrap();
    assert!(matches!(
        decide(ApprovalMode::BypassPermissions).await,
        ExecutionDecision::Block(_)
    ));
    assert!(
        combined
            .tools
            .execute_async(
                &call,
                &ToolAuthorization::UnsandboxedGrant { grant_id },
                &token.token(),
                &ash_core::ToolExecutionFacts::test_turn(),
                std::sync::Arc::new(ash_core::test_support::TestToolPort),
                &mut ash_core::test_support::TestToolPort
            )
            .await
            .is_err()
    );
    assert!(provider.0.lock().unwrap().is_empty());
    assert!(
        !compose()
            .tools
            .agent_tool_catalog()
            .sets
            .iter()
            .any(|set| set.tools.contains(&call.name))
    );
    policy
        .set_tool_permission(id, &tools, BuiltInToolPermission::Ask, 3)
        .unwrap();
    assert!(
        compose()
            .tools
            .agent_tool_catalog()
            .sets
            .iter()
            .any(|set| set.tools.contains(&call.name))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn check_details_uses_the_exact_account_and_pr_head_and_bounds_output() {
    let provider = Arc::new(Provider::default());
    let tool = GitHubTool {
        operation: Operation::CheckDetails,
        definition: Operation::CheckDetails.definition(),
        credentials: Arc::new(Credentials),
        provider: provider.clone(),
    };
    let cancellation = CancellationSource::new();
    let args = |account: &str| {
        serde_json::from_value(json!({
            "owner":"ash","repository":"app","account_id":account,
            "number":12,"head_sha":HEAD_SHA,"check_id":34,"page":1,
        }))
        .unwrap()
    };
    assert!(matches!(
        tool.invoke(args("old-account"), &cancellation.token())
            .await,
        Err(github::Error::AuthenticationRequired)
    ));
    assert!(provider.0.lock().unwrap().is_empty());
    let output = tool
        .invoke(args("active-account"), &cancellation.token())
        .await
        .unwrap();
    assert_eq!(output["account_id"], "active-account");
    assert_eq!(output["head_sha"], HEAD_SHA);
    assert_eq!(output["next_page"], 2);
    assert!(output["text"].as_str().unwrap().len() <= CHECK_TEXT_BYTES);
    let requests = provider.0.lock().unwrap();
    assert!(matches!(
        requests.as_slice(),
        [GitHubRequest::CheckDetails {repository, number: 12, commit, check_id: 34, page: 1}]
            if repository.host == HOST && commit == HEAD_SHA
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_issue_role_only_receives_its_own_operations_and_writes_need_no_local_access() {
    use ash_protocol::Capability;
    use ash_protocol::CapabilityKind;
    use ash_protocol::CapabilitySet;

    let mut builder = ExtensionRegistryBuilder::new();
    let provider = Arc::new(Provider::default());
    install(&mut builder, Arc::new(Credentials), provider.clone());
    let port = crate::extension_tools::compose_extension_tools(&builder.build(), None)
        .unwrap()
        .unwrap();
    let combined = crate::tool_composition::compose_test_tools(vec![port])
        .unwrap()
        .unwrap();
    let catalog = combined.tools.agent_tool_catalog();
    let github = catalog.sets.iter().find(|set| set.id == TOOL_SET).unwrap();
    assert_eq!(github.tools.len(), Operation::ALL.len());
    let issues = catalog
        .sets
        .iter()
        .find(|set| set.id == ISSUE_TOOL_SET)
        .unwrap();
    let mut actual: Vec<_> = issues.tools.iter().map(ToolName::as_str).collect();
    actual.sort_unstable();
    assert_eq!(
        actual,
        [
            "github_issue_assignees",
            "github_issue_comment",
            "github_issue_comments",
            "github_issue_labels",
            "github_issue_list",
            "github_issue_read",
            "github_issue_update",
        ]
    );
    let mut call = ToolCall {
        id: ToolCallId::new("update-issue").unwrap(),
        name: ToolName::new("github_issue_update").unwrap(),
        arguments: json!({"owner":"ash","repository":"app","account_id":"active-account","number":12,"title":null,"body":null,"state":"closed","labels":null,"assignees":null}),
    };
    let review = combined
        .tools
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();
    assert_eq!(
        review.action().kind(),
        &ash_protocol::ActionKind::ExternalServiceMutation
    );
    assert_eq!(
        review.action().required_capabilities(),
        &CapabilitySet::new([
            Capability::new(CapabilityKind::Network, "https://api.github.com"),
            Capability::new(CapabilityKind::CredentialUse, "github"),
            Capability::new(CapabilityKind::ExternalMutation, "github.com"),
        ])
    );
    let token = CancellationSource::new();
    assert!(matches!(
        combined
            .policy
            .decide_async(None, &review, &token.token())
            .await,
        Ok(ExecutionDecision::AskUser(_))
    ));
    call.arguments["number"] = 13.into();
    assert_ne!(
        review.action().digest(),
        combined
            .tools
            .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
            .await
            .unwrap()
            .action()
            .digest()
    );
    assert!(provider.0.lock().unwrap().is_empty());
}

#[derive(Default)]
struct IssueProvider {
    calls: Mutex<Vec<GitHubRequest>>,
    disabled: std::sync::atomic::AtomicBool,
}

#[async_trait::async_trait]
impl GitHubProvider for IssueProvider {
    fn check_available(&self) -> github::Result<()> {
        if self.disabled.load(std::sync::atomic::Ordering::Acquire) {
            return Err(github::Error::Unavailable("disabled".into()));
        }
        Ok(())
    }

    async fn call(
        &self,
        grant: Option<GitHubAuthorization>,
        request: GitHubRequest,
        _: &CancellationToken,
    ) -> github::Result<GitHubResponse> {
        assert_eq!(grant.unwrap().account_id, "active-account");
        let response = match &request {
            GitHubRequest::IssueMetadata { repository, number } => {
                assert_eq!(repository.name, "app");
                assert_eq!(*number, 12);
                Ok(GitHubResponse::IssueMetadata(serde_json::from_value(json!({
                    "number": 12, "title": "A task", "body": "details", "node_id":"node",
                    "html_url":"https://github.com/ash/app/issues/12", "state":"open", "updated_at":"now",
                    "assignees":[{"login":"contributor"}]
                })).unwrap()))
            }
            GitHubRequest::UpdateIssue { update, .. } => {
                assert_eq!(update.labels.as_deref(), Some([].as_slice()));
                assert!(
                    update.assignees.is_none() && update.state.is_none() && update.title.is_none()
                );
                Err(github::Error::SubmissionUncertain)
            }
            _ => panic!("unexpected request"),
        };
        self.calls.lock().unwrap().push(request);
        response
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_issue_reads_bind_mutations_to_the_account_and_never_replay_uncertain_writes() {
    let provider = Arc::new(IssueProvider::default());
    let source = CancellationSource::new();
    let invoke = async |operation: Operation, input: &Value| {
        let tool = GitHubTool {
            operation,
            definition: operation.definition(),
            credentials: Arc::new(Credentials),
            provider: provider.clone(),
        };
        tool.invoke(operation.parse(input)?, &source.token()).await
    };
    let read = json!({"owner":"ash","repository":"app","number":12,"account_id":null});
    let result = invoke(Operation::Issue, &read).await.unwrap();
    assert_eq!(result["account_id"], "active-account");
    assert_eq!(result["assignees"], json!(["contributor"]));
    assert!(!result.to_string().contains("current-grant"));
    let mut update = read.clone();
    update["labels"] = json!([]);
    assert!(invoke(Operation::Issue, &update).await.is_err());
    assert!(invoke(Operation::UpdateIssue, &update).await.is_err());
    update["account_id"] = json!("other-account");
    assert!(matches!(
        invoke(Operation::UpdateIssue, &update).await,
        Err(github::Error::AuthenticationRequired)
    ));
    assert_eq!(provider.calls.lock().unwrap().len(), 1);
    update["account_id"] = result["account_id"].clone();
    assert!(matches!(
        invoke(Operation::UpdateIssue, &update).await,
        Err(github::Error::SubmissionUncertain)
    ));
    provider
        .disabled
        .store(true, std::sync::atomic::Ordering::Release);
    assert!(matches!(
        invoke(Operation::Issue, &read).await,
        Err(github::Error::Unavailable(_))
    ));
    assert!(matches!(
        invoke(Operation::UpdateIssue, &update).await,
        Err(github::Error::Unavailable(_))
    ));
    provider
        .disabled
        .store(false, std::sync::atomic::Ordering::Release);
    source.cancel();
    assert!(matches!(
        invoke(Operation::UpdateIssue, &update).await,
        Err(github::Error::Cancelled)
    ));
    assert_eq!(provider.calls.lock().unwrap().len(), 2);
}

#[test]
fn github_tool_signatures_dispatch_only_the_declared_provider_operations() {
    let fields = json!({
        "number": 12, "page": 1, "head_sha": HEAD_SHA, "check_id": 34,
        "state": "open", "query": null, "title": "Title", "body": "Body",
        "labels": ["bug"], "assignees": ["tester"], "head": "team:fix",
        "base": "main", "draft": true,
    });
    for operation in Operation::ALL {
        let (name, parameters) = operation.binding();
        let mut input =
            json!({"owner": "ash", "repository": "app", "account_id": "active-account"});
        for &parameter in parameters {
            input[parameter] = fields.get(parameter).unwrap().clone();
        }
        let dispatch = |input: &Value| {
            let arguments = operation.parse(input).unwrap();
            let request = operation.request(&arguments).unwrap();
            assert_eq!(
                request.is_write(),
                matches!(
                    operation.authority(),
                    ExtensionToolAuthority::ExternalWrite { .. }
                )
            );
            let value = serde_json::to_value(request).unwrap();
            assert_eq!(
                value["params"]["repository"],
                json!({"host":"github.com","owner":"ash","name":"app"})
            );
            value["operation"].clone()
        };
        let expected = match name {
            "github_repository_read" => "repository",
            "github_issue_list" => "issues",
            "github_issue_read" => "issueMetadata",
            "github_issue_comments" => "comments",
            "github_issue_labels" => "issueLabels",
            "github_issue_assignees" => "issueAssignees",
            "github_issue_create" => "createIssue",
            "github_issue_update" => "updateIssue",
            "github_issue_comment" => "createComment",
            "github_pr_list" => "pullRequests",
            "github_pr_read" => "pullRequest",
            "github_pr_files" => "pullRequestFiles",
            "github_pr_reviews" => "pullRequestReviews",
            "github_pr_create" => "createPullRequest",
            "github_pr_checks" => "checks",
            "github_pr_check_details" => "checkDetails",
            _ => panic!("unexpected GitHub tool {name}"),
        };
        assert_eq!(dispatch(&input), expected, "{name}");
        if operation == Operation::Issues {
            input["query"] = json!("login");
            assert_eq!(dispatch(&input), "searchIssues");
        }
    }
}
