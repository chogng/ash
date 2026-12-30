//! Bind declared MCP file tools to the session's local file policy. The server sees
//! a temporary snapshot and, for writes, one output slot. Only the host commits it.
use std::path::Path;
use std::sync::Arc;

use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ApprovalRequest;
use ash_action_policy::ExecutionDecision;
use ash_async_utils::CancellationToken;
use ash_core::ToolAuthorization;
use ash_core::ToolExecutionFacts;
use ash_core::ToolOutputSink;
use ash_core::ToolService;
use ash_execpolicy::ExecPolicyActionKind;
use ash_execpolicy::ExecPolicyEffect;
use ash_execpolicy::ExecPolicyRule;
use ash_execpolicy::ExecPolicyRuleId;
use ash_execpolicy::ExecPolicySelector;
use ash_execpolicy::ScopeMatcher;
use ash_file_access::Permission;
use ash_file_system::FileSystem;
use ash_file_system::FileWriteCondition;
use ash_file_system::FileWriteMode;
use ash_file_system::LocalFileSystem;
use ash_mcp_extension::McpToolComposition;
use ash_protocol::ToolCall;
use ash_protocol::ToolCategory;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolExecutionOutput;
use ash_protocol::ToolName;
use ash_protocol::ToolSourceProvenance;
use core_api::ActionPolicyService;
use core_api::CoreError;

use crate::local_tools::PluginFileAccess;
use crate::local_tools::PluginFileOperation;

const MAX_FILE_BYTES: usize = 64 * 1024 * 1024;

/// Admit only the hosted service's two action kinds to local file policy review.
/// A normal MCP call has a different action kind and cannot match either rule.
pub(crate) fn file_policy_rules() -> [ExecPolicyRule; 2] {
    [
        ("plugin-file-read", ExecPolicyActionKind::SystemOperation),
        (
            "plugin-file-write",
            ExecPolicyActionKind::FileSystemMutation,
        ),
    ]
    .map(|(id, action_kind)| {
        ExecPolicyRule::new(
            ExecPolicyRuleId::new(id),
            ExecPolicySelector::all([
                ExecPolicySelector::source(Some("mcp_server".into()), None),
                ExecPolicySelector::ActionKind { action_kind },
                ExecPolicySelector::Capability {
                    capability_kind: "external_mutation".into(),
                    scope: ScopeMatcher::prefix("marketplace:"),
                },
            ]),
            ExecPolicyEffect::Continue,
        )
    })
}

pub(super) fn permission(runtime: &McpToolComposition, name: &ToolName) -> Option<Permission> {
    match runtime.plugin_tools.get(name.as_str())?.file_access()? {
        ash_plugin::DirectoryAccess::Read => Some(Permission::ReadFiles),
        ash_plugin::DirectoryAccess::Write => Some(Permission::WriteFiles),
    }
}

pub(super) struct Service {
    runtime: Arc<McpToolComposition>,
    files: Arc<dyn PluginFileAccess>,
    local_policy: Arc<dyn ActionPolicyService>,
    definitions: Vec<ToolDefinition>,
}

impl Service {
    pub(super) fn bind(
        runtime: &Arc<McpToolComposition>,
        files: Arc<dyn PluginFileAccess>,
        local_policy: Arc<dyn ActionPolicyService>,
    ) -> Option<Arc<Self>> {
        let definitions = runtime
            .tools
            .definitions()
            .into_iter()
            .filter(|tool| permission(runtime, &tool.name).is_some())
            .collect::<Vec<_>>();
        if definitions.is_empty() {
            return None;
        }
        Some(Arc::new(Self {
            runtime: runtime.clone(),
            files,
            local_policy,
            definitions,
        }))
    }

    async fn operation(
        &self,
        call: &ToolCall,
        facts: &ToolExecutionFacts,
    ) -> Result<PluginFileOperation, CoreError> {
        let permission = permission(&self.runtime, &call.name)
            .ok_or_else(|| CoreError::Policy("unbound file operation".into()))?;
        let provider = self.runtime.tools.prepare_with_facts(call, facts).await?;
        self.files
            .prepare_file(call, facts, permission, &provider)
            .await
    }
}

impl ActionPolicyService for Service {
    fn revision(&self) -> String {
        self.runtime.policy.revision()
    }

    fn decide_async<'a>(
        &'a self,
        context: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            let name = request.provenance().source_id();
            if !self
                .definitions
                .iter()
                .any(|definition| definition.name.as_str() == name)
            {
                return self
                    .runtime
                    .policy
                    .decide_async(context, request, cancellation)
                    .await;
            }
            let tool = &self.runtime.plugin_tools[name];
            if !tool.is_current() {
                return Err(CoreError::Policy("File plugin is no longer active".into()));
            }
            let local = self
                .local_policy
                .decide_async(context, request, cancellation)
                .await?;
            if matches!(
                local,
                ExecutionDecision::Block(_) | ExecutionDecision::ReviseAction(_)
            ) {
                return Ok(local);
            }
            let plugin = tool.binding.decide(name, request);
            if let ExecutionDecision::RunUnsandboxed { .. } = plugin {
                // A stored plugin grant cannot authorize rewriting a document.
                if let ExecutionDecision::AskUser(approval) = local {
                    return Ok(ExecutionDecision::AskUser(
                        approval.require_explicit_confirmation(),
                    ));
                }
                if request.file_write().is_some() {
                    return Ok(ExecutionDecision::AskUser(
                        ApprovalRequest::new(
                            request.action().digest().clone(),
                            request.action().required_capabilities().clone(),
                            "Confirm the change to the saved file",
                        )
                        .require_explicit_confirmation(),
                    ));
                }
            }
            Ok(plugin)
        })
    }
}

impl ToolService for Service {
    fn definitions(&self) -> Vec<ToolDefinition> {
        self.definitions.clone()
    }

    fn source_provenance(&self, name: &ToolName) -> Vec<ToolSourceProvenance> {
        self.runtime.tools.source_provenance(name)
    }

    fn tool_category(&self, name: &ToolName) -> Option<ToolCategory> {
        match permission(&self.runtime, name)? {
            Permission::ReadFiles => Some(ToolCategory::Read),
            Permission::WriteFiles => Some(ToolCategory::Edit),
            _ => None,
        }
    }

    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ToolCall,
        facts: &'a ToolExecutionFacts,
    ) -> ash_core::ToolServiceFuture<'a, ActionReviewRequest> {
        Box::pin(async move { Ok(self.operation(call, facts).await?.review) })
    }

    fn execute_async<'a>(
        &'a self,
        call: &'a ToolCall,
        authorization: &'a ToolAuthorization,
        cancellation: &'a CancellationToken,
        facts: &'a ToolExecutionFacts,
        _: Arc<dyn ash_core::ToolInteractionService>,
        _: &'a mut dyn ToolOutputSink,
    ) -> ash_core::ToolServiceFuture<'a> {
        Box::pin(self.execute_reviewed(call, authorization, cancellation, facts))
    }
}

impl Service {
    async fn execute_reviewed(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        facts: &ToolExecutionFacts,
    ) -> Result<ToolExecutionOutput, CoreError> {
        let reviewed_target = async || {
            let target = self.operation(call, facts).await?;
            if facts.reviewed_action()
                != Some((target.review.action().digest(), target.review.file_write()))
                || target.write.is_some()
                    && !matches!(authorization, ToolAuthorization::ApprovedOnce(_))
            {
                return Err(CoreError::Policy(
                    "File target or authorization changed after review".into(),
                ));
            }
            Ok(target)
        };
        let target = reviewed_target().await?;
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        let read = target.read;
        let creating = target.source_files.is_some() && target.write.is_some();
        let sources = (!creating)
            .then_some(&read)
            .into_iter()
            .chain(target.source_files.iter().flatten())
            .collect::<Vec<_>>();
        let (stage, input, snapshots) = crate::host_runtime::blocking(|| {
            let stage = staging_directory().map_err(execution_error)?;
            let input = stage.path().join("input");
            let mut snapshots = Vec::new();
            let mut remaining = MAX_FILE_BYTES;
            for (index, source) in sources.iter().enumerate() {
                cancellation
                    .check()
                    .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
                let files = LocalFileSystem::from_authorization(source.authorization.clone());
                let snapshot = files
                    .read_file_snapshot(&source.relative, remaining)
                    .map_err(execution_error)?;
                let (args, slot) = if creating || index > 0 {
                    let index = if creating { index } else { index - 1 };
                    (
                        &call.arguments["source_files"][index],
                        stage.path().join(format!("input-{index}")),
                    )
                } else {
                    (&call.arguments, input.clone())
                };
                check_revision(
                    &args["expected_sha256"],
                    &snapshot.content().revision,
                    target.write.is_some() || target.source_files.is_some(),
                )?;
                let bytes = &snapshot.content().bytes;
                remaining = remaining
                    .checked_sub(bytes.len())
                    .ok_or_else(|| CoreError::InvalidInput("File inputs exceed 64 MiB".into()))?;
                std::fs::write(slot, bytes).map_err(execution_error)?;
                snapshots.push((files, snapshot));
            }
            Ok::<_, CoreError>((stage, input, snapshots))
        })?;
        let output = target.write.as_ref().map(|_| stage.path().join("output"));
        let result = self.runtime.plugin_tools[call.name.as_str()]
            .execute_file(call, authorization, cancellation, &input, output.as_deref())
            .await?;
        if !matches!(
            result,
            ToolExecutionOutput::SuccessContent(_) | ToolExecutionOutput::Success(_)
        ) {
            return Ok(result);
        }
        let modified = crate::host_runtime::blocking(|| {
            let modified = output
                .as_ref()
                .map(|_| staged_output(stage.path()))
                .transpose()?;
            for (source, (files, snapshot)) in sources.iter().zip(&snapshots) {
                files
                    .validate_file_snapshot(&source.relative, snapshot)
                    .map_err(execution_error)?;
            }
            Ok::<_, CoreError>(modified)
        })?;
        reviewed_target().await?;
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        if let (Some(write), Some(output)) = (target.write, modified) {
            let condition = if creating {
                FileWriteCondition::Options {
                    mode: FileWriteMode::Create,
                    expected_revision: None,
                }
            } else {
                FileWriteCondition::ExpectedRevision(snapshots[0].1.content().revision.clone())
            };
            crate::host_runtime::blocking(|| {
                LocalFileSystem::from_authorizations(read.authorization, [write.authorization])
                    .map_err(|error| CoreError::Policy(error.to_string()))?
                    .write_file_with_condition(
                        &write.relative,
                        &output.content().bytes,
                        MAX_FILE_BYTES,
                        &condition,
                    )
                    .map_err(execution_error)
            })?;
        }
        Ok(result)
    }
}

fn execution_error(error: impl std::fmt::Display) -> CoreError {
    CoreError::Execution(error.to_string())
}

fn check_revision(
    expected: &serde_json::Value,
    revision: &str,
    write: bool,
) -> Result<(), CoreError> {
    if expected == revision || !write && expected.is_null() {
        return Ok(());
    }
    Err(CoreError::InvalidInput(
        "File version changed. Read the file again.".into(),
    ))
}

pub(crate) fn staging_directory() -> std::io::Result<tempfile::TempDir> {
    let mut builder = tempfile::Builder::new();
    builder.prefix("ash-file-tool-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o700));
    }
    builder.tempdir()
}

pub(crate) fn staged_output(root: &Path) -> Result<ash_file_system::FileReadSnapshot, CoreError> {
    let output = Path::new("output");
    if !std::fs::symlink_metadata(root.join(output))
        .map_err(execution_error)?
        .is_file()
    {
        return Err(execution_error("Expected a regular file from the plugin"));
    }
    let dir = ash_file_access::Dir::open_local(root).map_err(execution_error)?;
    let files = LocalFileSystem::new(ash_file_access::Grant::for_environment(
        dir,
        ash_file_access::GrantSource::HostConfiguration,
        ash_file_access::Permissions::new([Permission::ReadFiles]),
    ));
    let snapshot = files
        .read_file_snapshot(output, MAX_FILE_BYTES)
        .map_err(execution_error)?;
    if snapshot.has_multiple_links() || snapshot.content().bytes.is_empty() {
        return Err(execution_error(
            "Expected a non-empty plugin output with a single link",
        ));
    }
    Ok(snapshot)
}

#[cfg(test)]
#[path = "file_tools_tests.rs"]
mod tests;
