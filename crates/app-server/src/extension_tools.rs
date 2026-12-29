use std::collections::BTreeMap;
use std::sync::Arc;

use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ApprovalRequest;
use ash_action_policy::ExecutionDecision;
use ash_action_policy::GrantId;
use ash_action_policy::ResolvedAction;
use ash_action_policy::SandboxCompatibility;
use ash_async_utils::CancellationToken;
use ash_connectors::ToolPermissionBinding;
use ash_core::ToolAuthorization;
use ash_core_plugins::BuiltInToolPermission;
use ash_core_plugins::EditorExtensionPolicy;
use ash_extension_api::ExtensionRegistry;
use ash_extension_api::ExtensionToolAuthority;
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::ActionPolicyRevision;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionReviewPhase;
use ash_protocol::ActionSource;
use ash_protocol::Capability;
use ash_protocol::CapabilityKind;
use ash_protocol::CapabilitySet;
use ash_protocol::ToolCall;
use ash_protocol::ToolName;
use ash_tools::EnvironmentId;
use ash_tools::ToolDefinition;
use ash_tools::ToolInvocationKind;
use ash_tools::ToolPayload;
use ash_web_search_extension::TurnWebSearch;
use core_api::ActionPolicyService;
use core_api::CoreError;
use serde_json::json;

use crate::tool_composition::ToolSource;
use crate::tool_composition::executor::PreparedToolExecution;
use crate::tool_composition::executor::ToolExecutorReviewer;

const EXTENSION_TOOL_POLICY_REVISION: &str = "host-extension-authority-v2";

#[cfg(test)]
pub(crate) fn compose_extension_tools(
    registry: &ExtensionRegistry,
    profile: Option<&Arc<EditorExtensionPolicy>>,
) -> Result<Option<ToolSource>, ExtensionToolCompositionError> {
    compose_extension_tools_with_search(registry, profile, None)
}

/// Both startup and catalog refresh resolve provider search against the same turn owner.
pub(crate) fn compose_extension_tools_with_search(
    registry: &ExtensionRegistry,
    profile: Option<&Arc<EditorExtensionPolicy>>,
    search: Option<&Arc<TurnWebSearch>>,
) -> Result<Option<ToolSource>, ExtensionToolCompositionError> {
    let read_only_executors = registry
        .contribute_read_only_tools()
        .map_err(|error| ExtensionToolCompositionError(error.to_string()))?;
    let capability_tools = registry
        .contribute_capability_tools()
        .map_err(|error| ExtensionToolCompositionError(error.to_string()))?;
    if read_only_executors.iter().any(|executor| {
        executor
            .tool_set()
            .is_some_and(|id| crate::ash_apps::CATALOG.reserved_tool_set(id))
    }) {
        return Err(ExtensionToolCompositionError(
            "app tools require a registered capability authority".into(),
        ));
    }
    let mut registrations = read_only_executors
        .iter()
        .map(|executor| {
            (
                executor.definition().name().clone(),
                ExtensionToolRegistration {
                    definition: executor.definition(),
                    permission: None,
                    authority: AuthoritySource::Fixed(RegisteredExtensionAuthority::ReadOnlyLocal),
                },
            )
        })
        .collect::<BTreeMap<_, _>>();
    if registrations.len() != read_only_executors.len() {
        return Err(ExtensionToolCompositionError(
            "extension tool names must be unique".into(),
        ));
    }
    let mut executors = read_only_executors;
    for contribution in capability_tools {
        let definition = contribution.executor().definition();
        let owner = crate::ash_apps::CATALOG.native_owner(&contribution, &definition);
        if owner.is_none()
            && contribution
                .executor()
                .tool_set()
                .is_some_and(|id| crate::ash_apps::CATALOG.reserved_tool_set(id))
        {
            return Err(ExtensionToolCompositionError(format!(
                "unregistered app tool contribution: {}",
                definition.name()
            )));
        }
        let permission = profile.zip(owner).map(|(policy, id)| {
            ToolPermissionBinding::new(id, definition.digest().to_string(), policy.clone())
        });
        if permission.as_ref().is_some_and(|binding| {
            binding.current(definition.name().as_str()) == BuiltInToolPermission::Deny
        }) {
            continue;
        }
        if registrations
            .insert(
                definition.name().clone(),
                ExtensionToolRegistration {
                    definition,
                    permission,
                    authority: AuthoritySource::Fixed(RegisteredExtensionAuthority::Capability(
                        contribution.authority().clone(),
                    )),
                },
            )
            .is_some()
        {
            return Err(ExtensionToolCompositionError(
                "extension tool names must be unique across authority classes".into(),
            ));
        }
        executors.push(contribution.into_parts().0);
    }
    if let Some(search) = search {
        let executor = ash_web_search_extension::turn_web_search_tool(
            Arc::clone(search),
            Arc::clone(registry.state()),
        );
        let definition = executor.definition();
        if registrations
            .insert(
                definition.name().clone(),
                ExtensionToolRegistration {
                    definition,
                    permission: None,
                    authority: AuthoritySource::WebSearch(Arc::clone(search)),
                },
            )
            .is_some()
        {
            return Err(ExtensionToolCompositionError(
                "web_search is already registered".into(),
            ));
        }
        executors.push(executor);
    }
    if executors.is_empty() {
        return Ok(None);
    }
    let registrations = Arc::new(registrations);
    let environment_id = EnvironmentId::new("host-extensions")
        .map_err(|error| ExtensionToolCompositionError(error.to_string()))?;
    Ok(Some(ToolSource::extension(
        executors,
        environment_id,
        Arc::new(ExtensionToolReviewer {
            registrations: Arc::clone(&registrations),
        }),
        Arc::new(ExtensionToolPolicy { registrations }),
    )))
}

struct ExtensionToolReviewer {
    registrations: Arc<BTreeMap<ToolName, ExtensionToolRegistration>>,
}

impl ToolExecutorReviewer for ExtensionToolReviewer {
    fn validate_authorization(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
    ) -> Result<(), CoreError> {
        if let Some(binding) = self
            .registrations
            .get(&call.name)
            .and_then(|entry| entry.permission.as_ref())
        {
            let allowed = match authorization {
                ToolAuthorization::ApprovedOnce(_) => {
                    binding.current(call.name.as_str()) != BuiltInToolPermission::Deny
                }
                ToolAuthorization::UnsandboxedGrant { grant_id } => {
                    binding.allows_saved_grant(call.name.as_str(), grant_id)
                }
                ToolAuthorization::Sandboxed(_)
                | ToolAuthorization::AutoReviewed(_)
                | ToolAuthorization::ExecPolicyGranted(_)
                | ToolAuthorization::PermissionBypassed(_) => false,
            };
            if !allowed {
                return Err(CoreError::Policy(
                    "plugin tool permission was revoked".into(),
                ));
            }
        }
        Ok(())
    }

    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ToolCall,
        facts: &'a ash_core::ToolExecutionFacts,
    ) -> ash_core::ToolServiceFuture<'a, PreparedToolExecution> {
        Box::pin(async move {
            let registration = self.registrations.get(&call.name).ok_or_else(|| {
                CoreError::Policy(format!("extension tool is not available: {}", call.name))
            })?;
            let authority = registration.authority.resolve(
                facts
                    .execution_identity()
                    .map(|id| (id.thread_id(), id.turn_id())),
            )?;
            let definition = &registration.definition;
            let payload = match definition.invocation() {
                ToolInvocationKind::Function { .. } => {
                    if !call.arguments.is_object() {
                        return Err(CoreError::Policy(
                            "extension function tool arguments must be a JSON object".into(),
                        ));
                    }
                    ToolPayload::FunctionArguments(call.arguments.clone())
                }
                ToolInvocationKind::Freeform { .. } => ToolPayload::FreeformInput(
                    call.arguments
                        .as_str()
                        .ok_or_else(|| {
                            CoreError::Policy(
                                "extension freeform tool input must be a JSON string".into(),
                            )
                        })?
                        .to_owned(),
                ),
            };
            let canonical = serde_json::to_vec(&json!({
                "tool": call.name.as_str(),
                "definition_digest": definition.digest().as_str(),
                "authority": authority_digest_value(&authority),
                "arguments": call.arguments,
            }))
            .map_err(|error| CoreError::Policy(error.to_string()))?;
            let review = ActionReviewRequest::new(
                ResolvedAction::new(
                    ActionDigest::from_canonical_bytes(canonical),
                    extension_action_kind(&authority),
                    extension_summary(&call.name, &authority),
                    extension_capabilities(&call.name, &authority),
                ),
                ActionProvenance::new(ActionSource::Plugin, call.name.as_str()),
                SandboxCompatibility::NotApplicable {
                    reason: extension_sandbox_reason(&authority),
                },
                ActionPolicyRevision::new(EXTENSION_TOOL_POLICY_REVISION),
            );
            Ok(PreparedToolExecution::new(review, payload))
        })
    }
}

struct ExtensionToolPolicy {
    registrations: Arc<BTreeMap<ToolName, ExtensionToolRegistration>>,
}

impl ActionPolicyService for ExtensionToolPolicy {
    fn revision(&self) -> String {
        EXTENSION_TOOL_POLICY_REVISION.into()
    }

    fn decide_async<'a>(
        &'a self,
        context: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            cancellation
                .check()
                .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
            let tool_name = ToolName::new(request.provenance().source_id()).ok();
            let registration = tool_name
                .as_ref()
                .and_then(|name| self.registrations.get(name));
            let (name, registration) = tool_name.as_ref().zip(registration).ok_or_else(|| {
                CoreError::Policy("extension tool has no registered authority".into())
            })?;
            let authority = registration
                .authority
                .resolve(context.map(|context| (context.thread, context.turn)))?;
            if request.action_policy_revision().as_str() != EXTENSION_TOOL_POLICY_REVISION
                || request.provenance().source() != &ActionSource::Plugin
                || &extension_capabilities(name, &authority)
                    != request.action().required_capabilities()
                || request.action().kind() != &extension_action_kind(&authority)
                || !matches!(request.phase(), ActionReviewPhase::Initial)
                || !matches!(
                    request.sandbox(),
                    SandboxCompatibility::NotApplicable { .. }
                )
            {
                return Err(CoreError::Policy(
                    "extension tool policy rejected an action outside its declared authority"
                        .into(),
                ));
            }
            if let Some(binding) = &registration.permission {
                return Ok(binding.decide(registration.definition.name().as_str(), request));
            }
            match &authority {
                RegisteredExtensionAuthority::Capability(
                    ExtensionToolAuthority::ManagedStateRead { .. }
                    | ExtensionToolAuthority::ManagedStateWrite { .. },
                ) => Ok(ExecutionDecision::RunUnsandboxed {
                    grant_id: GrantId::new(format!(
                        "host-managed-state:{}",
                        request.provenance().source_id()
                    )),
                }),
                RegisteredExtensionAuthority::ReadOnlyLocal => {
                    Ok(ExecutionDecision::RunUnsandboxed {
                        grant_id: GrantId::new(format!(
                            "host-read-only-extension:{}",
                            request.provenance().source_id()
                        )),
                    })
                }
                RegisteredExtensionAuthority::Capability(
                    ExtensionToolAuthority::ExternalRead { .. }
                    | ExtensionToolAuthority::ExternalWrite { .. },
                ) => Ok(ExecutionDecision::AskUser(ApprovalRequest::new(
                    request.action().digest().clone(),
                    request.action().required_capabilities().clone(),
                    "extension tool requires exact one-time external access approval",
                ))),
            }
        })
    }
}

#[derive(Clone)]
struct ExtensionToolRegistration {
    permission: Option<ToolPermissionBinding>,
    definition: ToolDefinition,
    authority: AuthoritySource,
}

#[derive(Clone)]
enum AuthoritySource {
    Fixed(RegisteredExtensionAuthority),
    WebSearch(Arc<TurnWebSearch>),
}

impl AuthoritySource {
    fn resolve(
        &self,
        turn: Option<(&ash_protocol::ThreadId, &ash_protocol::TurnId)>,
    ) -> Result<RegisteredExtensionAuthority, CoreError> {
        match self {
            Self::Fixed(authority) => Ok(authority.clone()),
            Self::WebSearch(resolve) => {
                let backend = turn
                    .and_then(|(thread, turn)| resolve(thread, turn))
                    .ok_or_else(|| {
                        CoreError::Policy("no web search backend for this turn".into())
                    })?;
                ash_web_search_extension::backend_authority(backend.as_ref())
                    .map(RegisteredExtensionAuthority::Capability)
                    .map_err(|error| CoreError::Policy(error.to_string()))
            }
        }
    }
}

#[derive(Clone)]
enum RegisteredExtensionAuthority {
    ReadOnlyLocal,
    Capability(ExtensionToolAuthority),
}

fn extension_capabilities(
    name: &ToolName,
    authority: &RegisteredExtensionAuthority,
) -> CapabilitySet {
    match authority {
        RegisteredExtensionAuthority::ReadOnlyLocal => CapabilitySet::new([Capability::new(
            CapabilityKind::FileRead,
            format!("extension-tool:{}", name.as_str()),
        )]),
        RegisteredExtensionAuthority::Capability(ExtensionToolAuthority::ManagedStateWrite {
            resource,
        }) => CapabilitySet::new([Capability::new(CapabilityKind::FileWrite, resource)]),
        RegisteredExtensionAuthority::Capability(ExtensionToolAuthority::ManagedStateRead {
            resource,
        }) => CapabilitySet::new([Capability::new(CapabilityKind::FileRead, resource)]),
        RegisteredExtensionAuthority::Capability(ExtensionToolAuthority::ExternalWrite {
            service,
            network_scopes,
            credential_reference,
            artifact_root,
        }) => CapabilitySet::new(
            network_scopes
                .iter()
                .map(|scope| Capability::new(CapabilityKind::Network, scope))
                .chain(
                    credential_reference
                        .iter()
                        .map(|key| Capability::new(CapabilityKind::CredentialUse, key)),
                )
                .chain([Capability::new(CapabilityKind::ExternalMutation, service)])
                .chain(artifact_root.iter().flat_map(|root| {
                    [
                        Capability::new(CapabilityKind::FileWrite, root),
                        Capability::new(CapabilityKind::FileRead, root),
                    ]
                })),
        ),
        RegisteredExtensionAuthority::Capability(ExtensionToolAuthority::ExternalRead {
            network_scopes,
            credential_reference,
            ..
        }) => {
            CapabilitySet::new(
                network_scopes
                    .iter()
                    .map(|scope| Capability::new(CapabilityKind::Network, scope))
                    .chain(credential_reference.iter().map(|credential| {
                        Capability::new(CapabilityKind::CredentialUse, credential)
                    })),
            )
        }
    }
}

fn extension_action_kind(authority: &RegisteredExtensionAuthority) -> ActionKind {
    match authority {
        RegisteredExtensionAuthority::ReadOnlyLocal
        | RegisteredExtensionAuthority::Capability(ExtensionToolAuthority::ManagedStateRead {
            ..
        })
        | RegisteredExtensionAuthority::Capability(ExtensionToolAuthority::ManagedStateWrite {
            ..
        }) => ActionKind::SystemOperation,
        RegisteredExtensionAuthority::Capability(ExtensionToolAuthority::ExternalRead {
            ..
        }) => ActionKind::NetworkRequest,
        RegisteredExtensionAuthority::Capability(ExtensionToolAuthority::ExternalWrite {
            ..
        }) => ActionKind::ExternalServiceMutation,
    }
}

fn extension_summary(name: &ToolName, authority: &RegisteredExtensionAuthority) -> String {
    match authority {
        RegisteredExtensionAuthority::ReadOnlyLocal => {
            format!("run host-installed read-only extension tool '{name}'")
        }
        RegisteredExtensionAuthority::Capability(ExtensionToolAuthority::ManagedStateWrite {
            resource,
        }) => format!("write {resource} through extension tool '{name}' with domain consent"),
        RegisteredExtensionAuthority::Capability(ExtensionToolAuthority::ManagedStateRead {
            resource,
        }) => format!("read {resource} through extension tool '{name}' with domain ownership"),
        RegisteredExtensionAuthority::Capability(ExtensionToolAuthority::ExternalRead {
            service,
            ..
        }) => format!("query {service} through extension tool '{name}'"),
        RegisteredExtensionAuthority::Capability(ExtensionToolAuthority::ExternalWrite {
            service,
            ..
        }) => format!("invoke {service} through extension tool '{name}'"),
    }
}

fn extension_sandbox_reason(authority: &RegisteredExtensionAuthority) -> String {
    match authority {
        RegisteredExtensionAuthority::ReadOnlyLocal => "the host extension executes in process and is constrained to the read-only extension contract".into(),
        RegisteredExtensionAuthority::Capability(ExtensionToolAuthority::ManagedStateRead { .. }) => "the selected domain storage owner enforces scoped record access and owns its transport".into(),
        RegisteredExtensionAuthority::Capability(ExtensionToolAuthority::ManagedStateWrite { .. }) => "the domain storage transaction enforces current user consent and record ownership".into(),
        RegisteredExtensionAuthority::Capability(ExtensionToolAuthority::ExternalRead { .. } | ExtensionToolAuthority::ExternalWrite { .. }) => "external network access cannot be enforced by the local process sandbox".into(),
    }
}

fn authority_digest_value(authority: &RegisteredExtensionAuthority) -> serde_json::Value {
    match authority {
        RegisteredExtensionAuthority::ReadOnlyLocal => json!({"type": "read_only_local"}),
        RegisteredExtensionAuthority::Capability(ExtensionToolAuthority::ExternalWrite {
            service,
            network_scopes,
            credential_reference,
            artifact_root,
        }) => {
            json!({"type":"external_write","service":service,"network_scopes":network_scopes,"credential_reference":credential_reference,"artifact_root":artifact_root})
        }
        RegisteredExtensionAuthority::Capability(ExtensionToolAuthority::ManagedStateWrite {
            resource,
        }) => json!({"type": "managed_state_write", "resource": resource}),
        RegisteredExtensionAuthority::Capability(ExtensionToolAuthority::ManagedStateRead {
            resource,
        }) => json!({"type": "managed_state_read", "resource": resource}),
        RegisteredExtensionAuthority::Capability(ExtensionToolAuthority::ExternalRead {
            service,
            network_scopes,
            credential_reference,
        }) => json!({
            "type": "external_read",
            "service": service,
            "network_scopes": network_scopes,
            "credential_reference": credential_reference,
        }),
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct ExtensionToolCompositionError(String);

impl std::fmt::Display for ExtensionToolCompositionError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for ExtensionToolCompositionError {}

#[cfg(test)]
#[path = "extension_tools_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "wait_tests.rs"]
mod wait_tests;
