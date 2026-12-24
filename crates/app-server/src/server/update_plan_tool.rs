use crate::local_tools::local_policy_revision;
use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ResolvedAction;
use ash_action_policy::SandboxCompatibility;
use ash_async_utils::CancellationToken;
use ash_core::ThreadController;
use ash_core::ToolAuthorization;
use ash_core::ToolExecutionFacts;
use ash_core::ToolOutputSink;
use ash_core::ToolService;
use ash_core::UpdatePlanDisposition;
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::ActionPolicyRevision;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionSource;
use ash_protocol::CapabilitySet;
use ash_protocol::HookEvent;
use ash_protocol::PlanStep;
use ash_protocol::PlanStepStatus;
use ash_protocol::PlanUpdate;
use ash_protocol::ToolCall;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolExecutionOutput;
use ash_protocol::ToolName;
use core_api::CoreError;
use core_api::HookEventRequest;
use core_api::HookEventScope;
use core_api::HookService;
use serde::Deserialize;
use serde_json::Value;
use serde_json::json;
use std::sync::Arc;

pub(crate) const UPDATE_PLAN_TOOL_NAME: &str = "update_plan";

pub(super) struct UpdatePlanToolService {
    threads: Arc<ThreadController>,
    hooks: Arc<dyn HookService>,
    definition: ToolDefinition,
    action_policy_revision: ActionPolicyRevision,
}

impl UpdatePlanToolService {
    pub(super) fn new(threads: Arc<ThreadController>, hooks: Arc<dyn HookService>) -> Self {
        Self {
            threads,
            hooks,
            definition: definition(),
            action_policy_revision: local_policy_revision(),
        }
    }

    pub(super) fn with_action_policy_revision(mut self, revision: ActionPolicyRevision) -> Self {
        self.action_policy_revision = revision;
        self
    }

    async fn execute_with_context(
        &self,
        call: &ToolCall,
        cancellation: &CancellationToken,
        facts: &ToolExecutionFacts,
    ) -> Result<ToolExecutionOutput, CoreError> {
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        let identity = facts.execution_identity().ok_or_else(|| {
            CoreError::Execution("update_plan requires durable caller identity".into())
        })?;
        let arguments: UpdatePlanArguments = serde_json::from_value(call.arguments.clone())
            .map_err(|error| CoreError::InvalidInput(format!("invalid tool arguments: {error}")))?;
        let plan = PlanUpdate {
            explanation: arguments.explanation,
            steps: arguments
                .plan
                .into_iter()
                .map(|step| PlanStep {
                    step: step.step,
                    status: step.status.into(),
                })
                .collect(),
        };
        let previous = self
            .threads
            .read_thread(identity.thread_id())
            .await?
            .turns
            .into_iter()
            .find(|turn| &turn.turn_id == identity.turn_id())
            .and_then(|turn| turn.plan)
            .map(|plan| plan.steps)
            .unwrap_or_default();
        let thread = identity.thread_id().clone();
        let turn = identity.turn_id().clone();
        let update = plan.clone();
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        let result = self.threads.update_plan(&thread, &turn, update).await?;
        if result.disposition == UpdatePlanDisposition::Changed {
            for step in &plan.steps {
                let old = previous.iter().find(|old| old.step == step.step);
                let mut events = Vec::new();
                if old.is_none() {
                    events.push(HookEvent::TaskCreated);
                }
                if step.status == PlanStepStatus::Completed
                    && old.is_none_or(|old| old.status != PlanStepStatus::Completed)
                {
                    events.push(HookEvent::TaskCompleted);
                }
                for event in events {
                    let request = HookEventRequest {
                        event,
                        scope: HookEventScope::Turn {
                            session_id: identity.session_id().clone(),
                            thread_id: identity.thread_id().clone(),
                            turn_id: identity.turn_id().clone(),
                        },
                        subject: Some(step.step.clone()),
                        tool_name: None,
                    };
                    let hooks = self.hooks.clone();
                    let token = cancellation.clone();
                    if let Err(error) =
                        core_api::run_blocking_task(move || hooks.event(&request, &token)).await
                    {
                        log::warn!("Task Hook failed after the plan update: {error}");
                    }
                }
            }
        }
        success(json!({
            "updated": result.disposition == UpdatePlanDisposition::Changed,
            "sequence": result.sequence,
            "plan": plan,
        }))
    }
}

impl ToolService for UpdatePlanToolService {
    fn tool_set(&self, _: &ash_protocol::ToolName) -> Option<&'static str> {
        Some("agent.planning")
    }

    fn tool_category(&self, _: &ash_protocol::ToolName) -> Option<ash_protocol::ToolCategory> {
        Some(ash_protocol::ToolCategory::Plan)
    }

    fn definitions(&self) -> Vec<ToolDefinition> {
        vec![self.definition.clone()]
    }

    fn prepare(&self, call: &ToolCall) -> Result<ActionReviewRequest, CoreError> {
        if call.name != self.definition.name {
            return Err(CoreError::Policy(format!(
                "tool is not available: {}",
                call.name
            )));
        }
        let canonical = serde_json::to_vec(&json!({
            "tool": call.name,
            "arguments": call.arguments,
        }))
        .map_err(|error| CoreError::Policy(error.to_string()))?;
        Ok(ActionReviewRequest::new(
            ResolvedAction::new(
                ActionDigest::from_canonical_bytes(canonical),
                ActionKind::SystemOperation,
                "update the current Turn plan",
                CapabilitySet::new([]),
            ),
            ActionProvenance::new(ActionSource::BuiltInTool, UPDATE_PLAN_TOOL_NAME),
            SandboxCompatibility::NotApplicable {
                reason: "update_plan only mutates durable Ash Turn state".into(),
            },
            self.action_policy_revision.clone(),
        ))
    }

    fn execute(
        &self,
        _: &ToolCall,
        _: &ToolAuthorization,
        _: &CancellationToken,
    ) -> Result<ToolExecutionOutput, CoreError> {
        Err(CoreError::Execution(
            "update_plan requires durable execution facts".into(),
        ))
    }

    fn execute_with_facts(
        &self,
        call: &ToolCall,
        _: &ToolAuthorization,
        cancellation: &CancellationToken,
        facts: &ToolExecutionFacts,
    ) -> Result<ToolExecutionOutput, CoreError> {
        ash_async_utils::block_on(self.execute_with_context(call, cancellation, facts))
    }

    fn execute_async<'a>(
        &'a self,
        call: &'a ash_protocol::ToolCall,
        _authorization: &'a ash_core::ToolAuthorization,
        cancellation: &'a ash_async_utils::CancellationToken,
        facts: &'a ash_core::ToolExecutionFacts,
        _interactions: std::sync::Arc<dyn ash_core::ToolInteractionService>,
        _sink: &'a mut dyn ash_core::ToolOutputSink,
    ) -> ash_core::ToolServiceFuture<'a> {
        Box::pin(self.execute_with_context(call, cancellation, facts))
    }
    fn execute_streaming_with_facts(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        facts: &ToolExecutionFacts,
        _: &mut dyn ToolOutputSink,
    ) -> Result<ToolExecutionOutput, CoreError> {
        self.execute_with_facts(call, authorization, cancellation, facts)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdatePlanArguments {
    explanation: Option<String>,
    plan: Vec<UpdatePlanStepArguments>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdatePlanStepArguments {
    step: String,
    status: UpdatePlanStatusArguments,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum UpdatePlanStatusArguments {
    Pending,
    InProgress,
    Completed,
}

impl From<UpdatePlanStatusArguments> for PlanStepStatus {
    fn from(value: UpdatePlanStatusArguments) -> Self {
        match value {
            UpdatePlanStatusArguments::Pending => Self::Pending,
            UpdatePlanStatusArguments::InProgress => Self::InProgress,
            UpdatePlanStatusArguments::Completed => Self::Completed,
        }
    }
}

fn definition() -> ToolDefinition {
    ToolDefinition {
        name: ToolName::new(UPDATE_PLAN_TOOL_NAME).expect("static tool name is valid"),
        description: crate::tool_descriptions::UPDATE_PLAN.into(),
        parameters: json!({
            "type": "object",
            "properties": {
                "explanation": {
                    "type": ["string", "null"],
                    "description": "Optional short explanation for this plan update."
                },
                "plan": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 100,
                    "items": {
                        "type": "object",
                        "properties": {
                            "step": { "type": "string" },
                            "status": {
                                "type": "string",
                                "enum": ["pending", "in_progress", "completed"]
                            }
                        },
                        "required": ["step", "status"],
                        "additionalProperties": false
                    }
                }
            },
            "required": ["explanation", "plan"],
            "additionalProperties": false
        }),
        strict: true,
    }
}

fn success(value: Value) -> Result<ToolExecutionOutput, CoreError> {
    serde_json::to_string(&value)
        .map(ToolExecutionOutput::Success)
        .map_err(|error| CoreError::Execution(error.to_string()))
}

#[cfg(test)]
#[path = "update_plan_tool_tests.rs"]
mod tests;
