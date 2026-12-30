use crate::CoreError;
use ash_action_policy::ActionReviewRequest;
use ash_protocol::ThreadItem;
use core_api::AgentToolCatalog;
use std::collections::BTreeSet;
use std::path::PathBuf;

/// Durable execution identity and transcript-derived facts supplied to Tool services.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ToolExecutionFacts {
    execution: Option<ToolExecutionIdentity>,
    reviewed_action: Option<(
        ash_protocol::ActionDigest,
        Option<ash_action_policy::FileWriteReview>,
    )>,
    read_paths: BTreeSet<PathBuf>,
    available_tools: BTreeSet<ash_protocol::ToolName>,
    delegation_tools: BTreeSet<ash_protocol::ToolName>,
    delegation_tool_sets: Vec<ash_protocol::ToolSetDefinition>,
    scope_ceiling: Option<BTreeSet<ash_protocol::ToolName>>,
    activated_skills: Vec<ash_protocol::FrozenSkillActivation>,
}

/// Returns paths confirmed by successful `read_file` or `read_instruction` calls in this Turn.
pub(crate) fn read_paths_for_turn(
    snapshot: &crate::ThreadSnapshot,
    turn_id: &ash_protocol::TurnId,
) -> Vec<PathBuf> {
    successful_read_paths(
        snapshot
            .items
            .iter()
            .filter(|item| item.turn_id() == turn_id),
    )
    .into_iter()
    .collect()
}

/// Restricts prerequisites to reads visible before the model submitted this call.
/// For Code Mode callers the boundary is the parent cell, not a nested call inside it.
pub(crate) fn read_paths_before_call(
    snapshot: &crate::ThreadSnapshot,
    turn_id: &ash_protocol::TurnId,
    call_id: &ash_protocol::ToolCallId,
) -> Vec<PathBuf> {
    successful_read_paths(snapshot.items.iter()
        .take_while(|item| !matches!(item, ash_protocol::ThreadItem::ToolCall { tool_call_id, .. } if tool_call_id == call_id))
        .filter(|item| item.turn_id() == turn_id))
        .into_iter().collect()
}

pub(crate) fn successful_read_paths<'a>(
    items: impl IntoIterator<Item = &'a ThreadItem>,
) -> BTreeSet<PathBuf> {
    let mut calls = std::collections::BTreeMap::new();
    let mut paths = BTreeSet::new();
    for item in items {
        match item {
            ash_protocol::ThreadItem::ToolCall {
                tool_call_id,
                name,
                arguments_json,
                ..
            } => {
                if matches!(name.as_str(), "read_file" | "read_instruction")
                    && let Ok(arguments) = serde_json::from_str::<serde_json::Value>(arguments_json)
                    && let Some(path) = arguments.get("path").and_then(serde_json::Value::as_str)
                {
                    calls.insert(tool_call_id.clone(), PathBuf::from(path));
                }
            }
            ash_protocol::ThreadItem::ToolResult {
                tool_call_id,
                is_error: false,
                ..
            } => {
                if let Some(path) = calls.get(tool_call_id) {
                    paths.insert(path.clone());
                }
            }
            _ => {}
        }
    }
    paths
}

impl ToolExecutionFacts {
    #[cfg(feature = "test-support")]
    pub fn test_turn() -> Self {
        Self {
            execution: Some(ToolExecutionIdentity {
                session_id: ash_protocol::SessionId::new("session").unwrap(),
                thread_id: ash_protocol::ThreadId::new("thread").unwrap(),
                turn_id: ash_protocol::TurnId::new("turn").unwrap(),
                model: None,
                image_input: ash_protocol::CapabilitySupport::Unknown,
                reasoning_effort: None,
                policy_revision: "test".into(),
                tool_profile: None,
            }),
            ..Self::default()
        }
    }

    pub(crate) fn for_turn(
        snapshot: &crate::ThreadSnapshot,
        turn_id: &ash_protocol::TurnId,
        available_tools: impl IntoIterator<Item = ash_protocol::ToolName>,
    ) -> Result<Self, CoreError> {
        let mut facts = Self::turn_capabilities(snapshot, turn_id, available_tools)?;
        // Instruction readers return the rule body, not the entire editable source file.
        facts.read_paths = successful_read_paths(snapshot.items.iter().filter(|item| !matches!(
                item, ash_protocol::ThreadItem::ToolCall { name, .. } if name.as_str() == "read_instruction"
            )));
        Ok(facts)
    }

    /// A pre-dispatch scope check does not require reconstructing prior file reads.
    pub(crate) fn allows_in_turn(
        snapshot: &crate::ThreadSnapshot,
        turn_id: &ash_protocol::TurnId,
        available_tools: impl IntoIterator<Item = ash_protocol::ToolName>,
        name: &ash_protocol::ToolName,
    ) -> Result<bool, CoreError> {
        Ok(Self::turn_capabilities(snapshot, turn_id, available_tools)?.allows_tool(name))
    }

    fn turn_capabilities(
        snapshot: &crate::ThreadSnapshot,
        turn_id: &ash_protocol::TurnId,
        available_tools: impl IntoIterator<Item = ash_protocol::ToolName>,
    ) -> Result<Self, CoreError> {
        let turn = snapshot
            .turns
            .iter()
            .find(|turn| &turn.turn_id == turn_id)
            .ok_or_else(|| CoreError::NotFound(turn_id.to_string()))?;
        let mut host_tools = available_tools.into_iter().collect::<BTreeSet<_>>();
        if turn.tool_mode.requires_code_mode() {
            host_tools
                .insert(ash_protocol::ToolName::new("exec").expect("Code Mode Tool name is valid"));
            host_tools
                .insert(ash_protocol::ToolName::new("wait").expect("Code Mode Tool name is valid"));
        }
        if let Some(profile) = &turn.tool_profile {
            host_tools.retain(|name| profile.allows_tool(name));
        }
        let (available_tools, delegation_tools) = match snapshot.agent_configuration() {
            Some(seed) => {
                let own_ceiling = seed.capability_scope.tools.iter().collect::<BTreeSet<_>>();
                let delegation_ceiling = seed
                    .capability_scope
                    .delegation_tools
                    .iter()
                    .collect::<BTreeSet<_>>();
                (
                    host_tools
                        .iter()
                        .filter(|name| {
                            own_ceiling.contains(name)
                                || (!own_ceiling.is_empty()
                                    && turn.tool_mode.requires_code_mode()
                                    && matches!(name.as_str(), "exec" | "wait"))
                        })
                        .cloned()
                        .collect(),
                    host_tools
                        .iter()
                        .filter(|name| delegation_ceiling.contains(name))
                        .cloned()
                        .collect(),
                )
            }
            None => (host_tools.clone(), host_tools),
        };
        let facts = Self {
            reviewed_action: None,
            execution: Some(ToolExecutionIdentity {
                session_id: snapshot.session_id.clone(),
                thread_id: snapshot.thread_id.clone(),
                turn_id: turn_id.clone(),
                model: turn.model.clone(),
                image_input: ash_protocol::CapabilitySupport::Unknown,
                reasoning_effort: turn.reasoning_effort,
                policy_revision: turn.policy_revision.clone(),
                tool_profile: turn.tool_profile.clone(),
            }),
            read_paths: BTreeSet::new(),
            available_tools,
            delegation_tools,
            delegation_tool_sets: Vec::new(),
            scope_ceiling: snapshot
                .agent_configuration()
                .map(|seed| seed.capability_scope.tools.iter().cloned().collect()),
            activated_skills: turn.activated_skills.clone(),
        };
        Ok(facts)
    }

    pub fn read_paths(&self) -> impl Iterator<Item = &PathBuf> {
        self.read_paths.iter()
    }

    /// Returns the exact durable Thread/Turn identity executing the current Tool Call.
    pub fn execution_identity(&self) -> Option<&ToolExecutionIdentity> {
        self.execution.as_ref()
    }

    pub(crate) fn with_image_input(mut self, support: ash_protocol::CapabilitySupport) -> Self {
        if let Some(identity) = &mut self.execution {
            identity.image_input = support;
        }
        self
    }

    pub(crate) fn with_reviewed_action(mut self, reviewed: &ActionReviewRequest) -> Self {
        self.reviewed_action = Some((
            reviewed.action().digest().clone(),
            reviewed.file_write().cloned(),
        ));
        self
    }

    /// The admitted action and any canonical write targets supplied to its executor.
    pub fn reviewed_action(
        &self,
    ) -> Option<(
        &ash_protocol::ActionDigest,
        Option<&ash_action_policy::FileWriteReview>,
    )> {
        self.reviewed_action
            .as_ref()
            .map(|(digest, write)| (digest, write.as_ref()))
    }

    /// Checks discovery and nested targets against the same Turn and Agent ceilings.
    /// Targets need not be loaded yet, so this deliberately does not test model exposure.
    pub fn allows_tool(&self, name: &ash_protocol::ToolName) -> bool {
        self.execution
            .as_ref()
            .and_then(|identity| identity.tool_profile.as_ref())
            .is_none_or(|profile| profile.allows_tool(name))
            && self.scope_ceiling.as_ref().is_none_or(|scope| {
                scope.contains(name)
                    || (matches!(name.as_str(), "exec" | "wait")
                        && self.available_tools.contains(name))
            })
    }

    /// Frozen user exclusions, independent of authorization for any remaining tool.
    pub fn disabled_tools(&self) -> &[ash_protocol::ToolName] {
        self.execution
            .as_ref()
            .and_then(|identity| identity.tool_profile.as_ref())
            .map(|profile| profile.disabled_tools.as_slice())
            .unwrap_or_default()
    }

    /// Returns the exact tools this Agent may invoke.
    pub fn available_tools(&self) -> impl Iterator<Item = &ash_protocol::ToolName> {
        self.available_tools.iter()
    }

    /// Returns the host-backed ceiling from which a child Agent's two tool scopes are derived.
    pub fn delegation_tools(&self) -> impl Iterator<Item = &ash_protocol::ToolName> {
        self.delegation_tools.iter()
    }

    pub(crate) fn with_delegation_tool_sets(
        mut self,
        sets: Vec<ash_protocol::ToolSetDefinition>,
    ) -> Self {
        self.delegation_tool_sets = sets;
        self
    }

    /// Returns the catalog used to resolve a delegated role within the caller's frozen ceiling.
    pub fn delegation_tool_catalog(&self) -> AgentToolCatalog {
        AgentToolCatalog {
            tools: self.delegation_tools().cloned().collect(),
            sets: self.delegation_tool_sets.clone(),
        }
    }

    /// Returns the exact Skill versions already frozen for the current Turn.
    pub fn activated_skills(&self) -> &[ash_protocol::FrozenSkillActivation] {
        &self.activated_skills
    }
}

/// Durable caller identity supplied to a Tool Service without granting Thread mutation access.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ToolExecutionIdentity {
    session_id: ash_protocol::SessionId,
    thread_id: ash_protocol::ThreadId,
    turn_id: ash_protocol::TurnId,
    model: Option<ash_protocol::ModelRef>,
    image_input: ash_protocol::CapabilitySupport,
    reasoning_effort: Option<ash_protocol::ReasoningEffort>,
    policy_revision: String,
    tool_profile: Option<ash_protocol::ToolProfileSnapshot>,
}

impl ToolExecutionIdentity {
    /// Tool image support comes from the bound model and protocol, never from tool arguments.
    pub fn image_input(&self) -> ash_protocol::CapabilitySupport {
        self.image_input
    }

    pub fn session_id(&self) -> &ash_protocol::SessionId {
        &self.session_id
    }

    pub fn thread_id(&self) -> &ash_protocol::ThreadId {
        &self.thread_id
    }

    pub fn turn_id(&self) -> &ash_protocol::TurnId {
        &self.turn_id
    }

    pub fn model(&self) -> Option<&ash_protocol::ModelRef> {
        self.model.as_ref()
    }

    pub(crate) fn reasoning_effort(&self) -> Option<ash_protocol::ReasoningEffort> {
        self.reasoning_effort
    }

    pub fn policy_revision(&self) -> &str {
        &self.policy_revision
    }

    pub fn tool_profile(&self) -> Option<&ash_protocol::ToolProfileSnapshot> {
        self.tool_profile.as_ref()
    }
}

#[cfg(test)]
#[path = "tool_execution_facts_tests.rs"]
mod tests;
