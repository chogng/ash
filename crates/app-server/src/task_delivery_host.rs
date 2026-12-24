//! SSH transport and model tool adapters for the task-delivery domain.
use ash_app_server_protocol::protocol::registry::ClientMethod;
use ash_async_utils::CancellationToken;
use ash_extension_api::CapabilityToolContribution;
use ash_extension_api::CapabilityToolContributor;
use ash_extension_api::ExtensionError;
use ash_extension_api::ExtensionRegistryBuilder;
use ash_extension_api::ExtensionToolAuthority;
use ash_remote::SshTarget;
use ash_remote_profile_store::RemoteConnectionProfileStore;
use ash_tools::ToolContent;
use ash_tools::ToolDefinition;
use ash_tools::ToolExecutionFuture;
use ash_tools::ToolExecutionOutcome;
use ash_tools::ToolExecutor;
use ash_tools::ToolInputSchema;
use ash_tools::ToolInvocation;
use ash_tools::ToolLoading;
use ash_tools::ToolName;
use ash_tools::ToolOutput;
use ash_tools::ToolOutputSchema;
use ash_tools::ToolPayload;
use ash_tools::ToolSchemaMode;
use ash_tools::ToolStartFailure;
use ash_tools::ToolUncertainOutcome;
use serde::de::DeserializeOwned;
use serde_json::Value;
use serde_json::json;
use std::path::PathBuf;
use std::sync::Arc;
use task_delivery::PeerFuture;
use task_delivery::Runtime;
use task_delivery::SnapshotInfo;
use task_delivery::TaskPackage;
use task_delivery::TaskReadParams;
use task_delivery::TaskReceipt;
use task_delivery::TaskReport;

pub(crate) struct SshPeer(pub(crate) PathBuf);
impl SshPeer {
    fn call<'a, T: DeserializeOwned + Send + 'a>(
        &'a self,
        target: &'a SshTarget,
        method: ClientMethod,
        params: Value,
        cancellation: &'a CancellationToken,
    ) -> PeerFuture<'a, T> {
        Box::pin(async move {
            let profile = RemoteConnectionProfileStore::from_profile_root(&self.0)
                .connection(target)
                .map_err(error)?
                .ok_or_else(|| error("SSH runtime is not configured for this saved target"))?
                .active_profile();
            let cancellation = cancellation.clone();
            // The worker owns and joins SSH. Cancellation reaches that worker rather than merely
            // dropping an awaiting future while the process still sends the task.
            let value = tokio::task::spawn_blocking(move || {
                crate::managed::task_request(profile, method, params, &cancellation)
            })
            .await
            .map_err(error)?
            .map_err(error)?;
            serde_json::from_value(value).map_err(error)
        })
    }
}
impl task_delivery::Peer for SshPeer {
    fn snapshot_info<'a>(
        &'a self,
        target: &'a SshTarget,
        cancellation: &'a CancellationToken,
    ) -> PeerFuture<'a, SnapshotInfo> {
        self.call(
            target,
            ClientMethod::TaskSnapshotInfo,
            json!({}),
            cancellation,
        )
    }
    fn receive<'a>(
        &'a self,
        target: &'a SshTarget,
        package: &'a TaskPackage,
        cancellation: &'a CancellationToken,
    ) -> PeerFuture<'a, TaskReceipt> {
        self.call(
            target,
            ClientMethod::TaskReceive,
            serde_json::to_value(package).expect("task package serializes"),
            cancellation,
        )
    }
    fn read<'a>(
        &'a self,
        target: &'a SshTarget,
        params: &'a TaskReadParams,
        cancellation: &'a CancellationToken,
    ) -> PeerFuture<'a, TaskReport> {
        self.call(
            target,
            ClientMethod::TaskRead,
            serde_json::to_value(params).expect("task read serializes"),
            cancellation,
        )
    }
}

pub(crate) fn install(
    registry: &mut ExtensionRegistryBuilder,
    runtime: Arc<Runtime>,
    dirs: Arc<crate::dir_grants::DirGrants>,
) {
    registry.capability_tool_contributor("task-delivery", Arc::new(Contribution { runtime, dirs }));
}
struct Contribution {
    runtime: Arc<Runtime>,
    dirs: Arc<crate::dir_grants::DirGrants>,
}
impl CapabilityToolContributor for Contribution {
    fn contribute(&self) -> Result<Vec<CapabilityToolContribution>, ExtensionError> {
        Ok([Access::Targets, Access::List, Access::Send, Access::Read]
            .into_iter()
            .map(|access| {
                CapabilityToolContribution::new(
                    Arc::new(TaskTool {
                        runtime: self.runtime.clone(),
                        dirs: self.dirs.clone(),
                        access,
                    }),
                    match access {
                        Access::Targets | Access::List => {
                            ExtensionToolAuthority::ManagedStateRead {
                                resource: "task-delivery-links".into(),
                            }
                        }
                        Access::Read => ExtensionToolAuthority::ExternalRead {
                            service: "ssh-task-delivery".into(),
                            network_scopes: vec!["ssh:saved-connections".into()],
                            credential_reference: None,
                        },
                        Access::Send => ExtensionToolAuthority::ExternalWrite {
                            service: "ssh-task-delivery".into(),
                            network_scopes: vec!["ssh:saved-connections".into()],
                            credential_reference: None,
                            artifact_root: Some("task-delivery-code-snapshot".into()),
                        },
                    },
                )
            })
            .collect())
    }
}
#[derive(Clone, Copy)]
enum Access {
    Targets,
    List,
    Send,
    Read,
}
impl Access {
    fn name(self) -> &'static str {
        match self {
            Self::Targets => "remote_task_targets",
            Self::List => "remote_task_list",
            Self::Send => "remote_task_send",
            Self::Read => "remote_task_read",
        }
    }
}
struct TaskTool {
    runtime: Arc<Runtime>,
    dirs: Arc<crate::dir_grants::DirGrants>,
    access: Access,
}
impl ToolExecutor for TaskTool {
    fn definition(&self) -> ToolDefinition {
        let (description, schema) = match self.access {
            Access::Targets => (
                crate::tool_descriptions::REMOTE_TASK_TARGETS,
                json!({"type":"object","additionalProperties":false,"properties":{}}),
            ),
            Access::List => (
                crate::tool_descriptions::REMOTE_TASK_LIST,
                json!({"type":"object","additionalProperties":false,"properties":{}}),
            ),
            Access::Send => (
                crate::tool_descriptions::REMOTE_TASK_SEND,
                json!({"type":"object","additionalProperties":false,"required":["target","title","instructions","context"],
                    "properties":{"target":{"type":"string"},"title":{"type":"string","maxLength":256},
                        "instructions":{"type":"string"},"context":{"type":"string"},"delivery_id":{"type":"string"}}}),
            ),
            Access::Read => (
                crate::tool_descriptions::REMOTE_TASK_READ,
                json!({"type":"object","additionalProperties":false,"required":["delivery_id"],
                    "properties":{"delivery_id":{"type":"string"}}}),
            ),
        };
        ToolDefinition::function(
            ToolName::new(self.access.name()).expect("task tool name"),
            description,
            ToolInputSchema::parse(schema).expect("task tool schema"),
            ToolOutputSchema::Unspecified,
            ToolSchemaMode::ProviderDefault,
            ToolLoading::Eager,
        )
        .expect("task tool definition")
    }
    fn execute(&self, call: ToolInvocation) -> ToolExecutionFuture<'_> {
        Box::pin(async move {
            match self.execute_call(&call).await {
                Ok(value) => {
                    ToolExecutionOutcome::Returned(ToolOutput::success(vec![ToolContent::Text(
                        value.to_string(),
                    )]))
                }
                Err(error @ task_delivery::Error::ReceiptUnconfirmed { .. }) => {
                    ToolExecutionOutcome::OutcomeUncertain(ToolUncertainOutcome::new(format!(
                        "{error} Check remote_task_read first. Retry only with the same delivery_id and identical arguments."
                    )))
                }
                Err(error) if matches!(self.access, Access::Send) => {
                    ToolExecutionOutcome::NotStarted(ToolStartFailure::new(error.to_string()))
                }
                Err(error) => {
                    ToolExecutionOutcome::Returned(ToolOutput::error(vec![ToolContent::Text(
                        error.to_string(),
                    )]))
                }
            }
        })
    }
}
impl TaskTool {
    async fn execute_call(&self, call: &ToolInvocation) -> task_delivery::Result<Value> {
        if call.binding().exposed_name().as_str() != self.access.name() {
            return Err(error("task tool binding mismatch"));
        }
        let cancellation = call.context().cancellation();
        cancellation.check().map_err(error)?;
        let owner = call
            .context()
            .thread_id()
            .ok_or_else(|| error("source Thread is missing"))?;
        let ToolPayload::FunctionArguments(args) = call.payload() else {
            return Err(error("task tool requires JSON arguments"));
        };
        if serde_json::to_vec(args)?.len() > 2 * task_delivery::MAX_TEXT_BYTES + 1024 {
            return Err(error("task arguments exceed their byte limit"));
        }
        match self.access {
            Access::Targets => self.runtime.targets(),
            Access::List => self.runtime.outgoing_links(owner).await,
            Access::Send => {
                let request = serde_json::from_value(args.clone())?;
                // Host extensions do not carry shell execution directories. Resolve the caller's
                // bound worktree through the same directory owner used by file and Git tools.
                let scope = self
                    .dirs
                    .thread_scope(owner, ash_file_access::Permission::ReadFiles)
                    .map_err(error)?
                    .ok_or_else(|| error("source execution directory is missing"))?;
                self.dirs
                    .thread_scope(owner, ash_file_access::Permission::MutateRepository)
                    .map_err(error)?
                    .ok_or_else(|| error("source Git snapshot permission is missing"))?;
                let directory = scope.primary().dir().canonical_path();
                let receipt = self
                    .runtime
                    .send(
                        owner,
                        &format!("{}:{}", call.turn_id(), call.operation_id().as_str()),
                        directory,
                        &request,
                        cancellation,
                    )
                    .await?;
                Ok(serde_json::to_value(receipt)?)
            }
            Access::Read => {
                #[derive(serde::Deserialize)]
                #[serde(deny_unknown_fields)]
                struct Read {
                    delivery_id: ash_protocol::ContentDigest,
                }
                let args: Read = serde_json::from_value(args.clone())?;
                Ok(serde_json::to_value(
                    self.runtime
                        .read_outgoing(owner, &args.delivery_id, cancellation)
                        .await?,
                )?)
            }
        }
    }
}
fn error(error: impl std::fmt::Display) -> task_delivery::Error {
    task_delivery::Error::Runtime(error.to_string())
}
