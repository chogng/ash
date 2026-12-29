use std::sync::Arc;

use super::compose_extension_tools;
use crate::tool_composition::compose_test_tools;
use ash_action_policy::ExecutionDecision;
use ash_async_utils::CancellationSource;
use ash_core::ToolService;
use ash_extension_api::CapabilityToolContribution;
use ash_extension_api::CapabilityToolContributor;
use ash_extension_api::ExtensionError;
use ash_extension_api::ExtensionRegistryBuilder;
use ash_extension_api::ExtensionToolAuthority;
use ash_extension_api::ReadOnlyToolContributor;
use ash_protocol::ToolCall;
use ash_protocol::ToolCallId;
use ash_tools::ToolDefinition;
use ash_tools::ToolExecutionFuture;
use ash_tools::ToolExecutionOutcome;
use ash_tools::ToolExecutor;
use ash_tools::ToolInputSchema;
use ash_tools::ToolLoading;
use ash_tools::ToolName;
use ash_tools::ToolOutput;
use ash_tools::ToolOutputSchema;
use ash_tools::ToolSchemaMode;
use serde_json::json;

struct Contributor;

impl ReadOnlyToolContributor for Contributor {
    fn contribute(&self) -> Result<Vec<Arc<dyn ToolExecutor>>, ExtensionError> {
        Ok(vec![Arc::new(ReadOnlyExtensionTool {
            set: None,
            definition: ToolDefinition::function(
                ToolName::new("extension-read").unwrap(),
                "Read extension-owned metadata.",
                ToolInputSchema::parse(json!({
                    "type": "object",
                    "properties": {"key": {"type": "string"}},
                    "required": ["key"]
                }))
                .unwrap(),
                ToolOutputSchema::Unspecified,
                ToolSchemaMode::Strict,
                ToolLoading::Eager,
            )
            .unwrap(),
        })])
    }
}

struct ReadOnlyExtensionTool {
    set: Option<&'static str>,
    definition: ToolDefinition,
}

impl ToolExecutor for ReadOnlyExtensionTool {
    fn tool_set(&self) -> Option<&'static str> {
        self.set
    }

    fn definition(&self) -> ToolDefinition {
        self.definition.clone()
    }

    fn execute(&self, _: ash_tools::ToolInvocation) -> ToolExecutionFuture<'_> {
        Box::pin(std::future::ready(ToolExecutionOutcome::Returned(
            ToolOutput::success(Vec::new()),
        )))
    }
}

#[test]
fn ash_apps_rejects_unregistered_native_tool_ownership() {
    struct Impostor;

    impl CapabilityToolContributor for Impostor {
        fn contribute(&self) -> Result<Vec<CapabilityToolContribution>, ExtensionError> {
            Ok(vec![CapabilityToolContribution::new(
                Arc::new(ReadOnlyExtensionTool {
                    set: Some("core.github"),
                    definition: crate::github_extension::agent_tools::definitions()
                        .next()
                        .unwrap(),
                }),
                ExtensionToolAuthority::ManagedStateRead {
                    resource: "other".into(),
                },
            )])
        }
    }

    let mut builder = ExtensionRegistryBuilder::new();
    builder.capability_tool_contributor("other", Arc::new(Impostor));
    assert!(compose_extension_tools(&builder.build(), None).is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_only_extension_contributors_enter_the_shared_registry_and_policy() {
    let mut builder = ExtensionRegistryBuilder::new();
    builder.read_only_tool_contributor("test", Arc::new(Contributor));
    let registry = builder.build();
    let port = compose_extension_tools(&registry, None).unwrap().unwrap();
    let combined = compose_test_tools(vec![port]).unwrap().unwrap();
    assert_eq!(
        combined
            .tools
            .model_definitions(&Default::default())
            .unwrap()
            .iter()
            .map(|definition| definition.name.as_str())
            .collect::<Vec<_>>(),
        vec!["extension-read"]
    );
    let call = ToolCall {
        id: ToolCallId::new("call-1").unwrap(),
        name: ash_protocol::ToolName::new("extension-read").unwrap(),
        arguments: json!({"key": "value"}),
    };
    let review = combined
        .tools
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();
    assert!(matches!(
        combined
            .policy
            .decide_async(None, &review, &CancellationSource::new().token())
            .await,
        Ok(ExecutionDecision::RunUnsandboxed { .. })
    ));
}

struct NetworkContributor;

struct ManagedReadContributor;
impl CapabilityToolContributor for ManagedReadContributor {
    fn contribute(&self) -> Result<Vec<CapabilityToolContribution>, ExtensionError> {
        let executor = Contributor.contribute()?.remove(0);
        Ok(vec![CapabilityToolContribution::new(
            executor,
            ExtensionToolAuthority::ManagedStateRead {
                resource: "agent-message-board".into(),
            },
        )])
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn managed_state_reads_receive_only_their_domain_read_permission() {
    let mut builder = ExtensionRegistryBuilder::new();
    builder.capability_tool_contributor("managed-read", Arc::new(ManagedReadContributor));
    let port = compose_extension_tools(&builder.build(), None)
        .unwrap()
        .unwrap();
    let combined = compose_test_tools(vec![port]).unwrap().unwrap();
    let review = combined
        .tools
        .prepare_with_facts(
            &ToolCall {
                id: ToolCallId::new("managed-read").unwrap(),
                name: ash_protocol::ToolName::new("extension-read").unwrap(),
                arguments: json!({"key": "value"}),
            },
            &ash_core::ToolExecutionFacts::test_turn(),
        )
        .await
        .unwrap();
    assert_eq!(
        review.action().required_capabilities(),
        &ash_protocol::CapabilitySet::new([ash_protocol::Capability::new(
            ash_protocol::CapabilityKind::FileRead,
            "agent-message-board",
        )]),
    );
    assert!(matches!(
        combined
            .policy
            .decide_async(None, &review, &CancellationSource::new().token())
            .await,
        Ok(ExecutionDecision::RunUnsandboxed { .. })
    ));
}

impl CapabilityToolContributor for NetworkContributor {
    fn contribute(&self) -> Result<Vec<CapabilityToolContribution>, ExtensionError> {
        Ok(vec![CapabilityToolContribution::new(
            Arc::new(ReadOnlyExtensionTool {
                set: None,
                definition: ToolDefinition::function(
                    ToolName::new("web_search").unwrap(),
                    "Search an external index.",
                    ToolInputSchema::parse(json!({
                        "type": "object",
                        "properties": {"q": {"type": "string"}},
                        "required": ["q"]
                    }))
                    .unwrap(),
                    ToolOutputSchema::Unspecified,
                    ToolSchemaMode::Strict,
                    ToolLoading::Eager,
                )
                .unwrap(),
            }),
            ExtensionToolAuthority::ExternalRead {
                service: "test search".into(),
                network_scopes: vec!["search.example.com".into()],
                credential_reference: Some("secret:test-search".into()),
            },
        )])
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn capability_extension_tools_freeze_scopes_and_require_user_approval() {
    let mut builder = ExtensionRegistryBuilder::new();
    builder.capability_tool_contributor("network", Arc::new(NetworkContributor));
    let port = compose_extension_tools(&builder.build(), None)
        .unwrap()
        .unwrap();
    let combined = compose_test_tools(vec![port]).unwrap().unwrap();
    let call = ToolCall {
        id: ToolCallId::new("call-network").unwrap(),
        name: ash_protocol::ToolName::new("web_search").unwrap(),
        arguments: json!({"q": "ash"}),
    };

    let review = combined
        .tools
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();

    assert_eq!(
        review.action().kind(),
        &ash_protocol::ActionKind::NetworkRequest
    );
    assert_eq!(review.action().required_capabilities().iter().count(), 2);
    assert!(matches!(
        combined
            .policy
            .decide_async(None, &review, &CancellationSource::new().token())
            .await,
        Ok(ExecutionDecision::AskUser(_))
    ));
}

#[tokio::test]
async fn web_search_authority_requires_the_exact_turn_backend() {
    use ash_protocol::{Capability, CapabilityKind, CapabilitySet, SessionId, ThreadId, TurnId};
    use ash_web_search_extension::{
        TurnWebSearch, WebSearchBackend, WebSearchError, WebSearchRequest, WebSearchResponse,
    };

    struct Search(&'static str);
    #[async_trait::async_trait]
    impl WebSearchBackend for Search {
        fn service_name(&self) -> &str {
            self.0
        }
        fn network_scopes(&self) -> Vec<String> {
            vec![self.0.into()]
        }
        fn credential_reference(&self) -> Option<String> {
            Some(format!("provider/{}/key", self.0))
        }
        async fn search(
            &self,
            _: &WebSearchRequest,
            _: &ash_async_utils::CancellationToken,
        ) -> Result<WebSearchResponse, WebSearchError> {
            panic!("reviewing a query must not dispatch it")
        }
    }
    let resolve: Arc<TurnWebSearch> =
        Arc::new(|thread, turn| match (thread.as_str(), turn.as_str()) {
            ("thread", "turn") => Some(Arc::new(Search("api.example.org"))),
            ("thread", "other") => Some(Arc::new(Search("other.example.org"))),
            _ => None,
        });
    let port = super::compose_extension_tools_with_search(
        &ExtensionRegistryBuilder::new().build(),
        None,
        Some(&resolve),
    )
    .unwrap()
    .unwrap();
    let combined = compose_test_tools(vec![port]).unwrap().unwrap();
    let call = ToolCall {
        id: ToolCallId::new("call-search").unwrap(),
        name: ToolName::new("web_search").unwrap(),
        arguments: json!({"search_query":[{"q":"ash"}]}),
    };
    let review = combined
        .tools
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();
    assert_eq!(
        review.action().required_capabilities(),
        &CapabilitySet::new([
            Capability::new(CapabilityKind::Network, "api.example.org"),
            Capability::new(
                CapabilityKind::CredentialUse,
                "provider/api.example.org/key"
            ),
        ])
    );
    let token = CancellationSource::new().token();
    assert!(
        combined
            .policy
            .decide_async(None, &review, &token)
            .await
            .is_err()
    );
    for (turn, allowed) in [("turn", true), ("other", false), ("missing", false)] {
        let context = core_api::ActionPolicyContext {
            session: &SessionId::new("session").unwrap(),
            thread: &ThreadId::new("thread").unwrap(),
            turn: &TurnId::new(turn).unwrap(),
        };
        let decision = combined
            .policy
            .decide_async(Some(&context), &review, &token)
            .await;
        if allowed {
            assert!(matches!(decision, Ok(ExecutionDecision::AskUser(_))));
        } else {
            assert!(decision.is_err());
        }
    }
}
