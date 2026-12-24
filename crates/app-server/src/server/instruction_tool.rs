use serde_json::Value;
use std::path::Path;
use std::sync::Arc;

/// Reads catalog-owned rules without granting access to other files in the user's home.
pub(super) struct InstructionToolService {
    catalogs: Arc<super::dir_contributions::DirContributions>,
    revision: ash_protocol::ActionPolicyRevision,
}

impl InstructionToolService {
    async fn read(
        &self,
        call: &ash_protocol::ToolCall,
        cancellation: &ash_async_utils::CancellationToken,
        facts: &ash_core::ToolExecutionFacts,
    ) -> Result<ash_protocol::ToolExecutionOutput, core_api::CoreError> {
        cancellation
            .check()
            .map_err(|signal| core_api::CoreError::Cancelled(signal.reason().to_string()))?;
        let identity = facts.execution_identity().ok_or_else(|| {
            core_api::CoreError::Execution("instruction reading requires a session identity".into())
        })?;
        let path = call
            .arguments
            .get("path")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                core_api::CoreError::InvalidInput("instruction path is required".into())
            })?;
        Ok(
            match self
                .catalogs
                .read_instruction(identity.session_id(), Path::new(path))
                .await
            {
                Some(body) => ash_protocol::ToolExecutionOutput::Success(body),
                None => ash_protocol::ToolExecutionOutput::Failure(
                    "Instruction is not present in the current authorized catalog".into(),
                ),
            },
        )
    }

    pub(super) fn new(
        catalogs: Arc<super::dir_contributions::DirContributions>,
        revision: ash_protocol::ActionPolicyRevision,
    ) -> Self {
        Self { catalogs, revision }
    }
}

impl ash_core::ToolService for InstructionToolService {
    fn tool_set(&self, _: &ash_protocol::ToolName) -> Option<&'static str> {
        Some("agent.instructions")
    }

    fn tool_category(&self, _: &ash_protocol::ToolName) -> Option<ash_protocol::ToolCategory> {
        Some(ash_protocol::ToolCategory::Read)
    }

    fn definitions(&self) -> Vec<ash_protocol::ToolDefinition> {
        vec![ash_protocol::ToolDefinition {
            name: ash_protocol::ToolName::new("read_instruction").expect("valid tool name"),
            description: crate::tool_descriptions::READ_INSTRUCTION.into(),
            parameters: serde_json::json!({"type":"object","properties":{"path":{"type":"string"}},"required":["path"],"additionalProperties":false}),
            strict: true,
        }]
    }
    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ash_protocol::ToolCall,
        _: &'a ash_core::ToolExecutionFacts,
    ) -> ash_core::ToolServiceFuture<'a, ash_action_policy::ActionReviewRequest> {
        Box::pin(async move {
            if call.name.as_str() != "read_instruction" {
                return Err(core_api::CoreError::InvalidInput(
                    "unknown instruction tool".into(),
                ));
            }
            Ok(ash_action_policy::ActionReviewRequest::new(
                ash_action_policy::ResolvedAction::new(
                    ash_protocol::ActionDigest::from_canonical_bytes(
                        serde_json::to_vec(call).map_err(|error| {
                            core_api::CoreError::InvalidInput(error.to_string())
                        })?,
                    ),
                    ash_protocol::ActionKind::SystemOperation,
                    "read a catalog instruction",
                    ash_protocol::CapabilitySet::new([]),
                ),
                ash_protocol::ActionProvenance::new(
                    ash_protocol::ActionSource::BuiltInTool,
                    "read_instruction",
                ),
                ash_action_policy::SandboxCompatibility::NotApplicable {
                    reason: "reads only the authorized instruction catalog".into(),
                },
                self.revision.clone(),
            ))
        })
    }

    fn execute_async<'a>(
        &'a self,
        call: &'a ash_protocol::ToolCall,
        _: &'a ash_core::ToolAuthorization,
        cancellation: &'a ash_async_utils::CancellationToken,
        facts: &'a ash_core::ToolExecutionFacts,
        _interactions: std::sync::Arc<dyn ash_core::ToolInteractionService>,
        _sink: &'a mut dyn ash_core::ToolOutputSink,
    ) -> ash_core::ToolServiceFuture<'a> {
        Box::pin(self.read(call, cancellation, facts))
    }
}
