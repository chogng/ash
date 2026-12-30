//! A conversation becomes a coordinator only when its model delegates durable work.
use super::AppServer;
use super::RpcError;
use super::core_error;
use super::operations::ThreadMutation;
use super::operations::TurnInstructionSelection;
use super::operations::TurnModelSelection;
use super::operations::TurnToolModeSelection;
use super::workflow_dispatch::step;
use super::workflow_operations::error;
use super::workflow_operations::invalid;
use app_tools::AppToolContext;
use ash_async_utils::CancellationToken;
use ash_protocol::CommandId;
use ash_protocol::SessionExecutionTarget;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_protocol::UserInput;
use ash_protocol::WorkflowDefinition;
use ash_protocol::WorkflowDestination;
use ash_protocol::WorkflowDispatch;
use ash_protocol::WorkflowId;
use ash_protocol::WorkflowRecord;
use core_api::TurnView;
use serde_json::Value;
use serde_json::json;
use sha2::Digest;

fn automatic_id(session: &SessionId) -> WorkflowId {
    let digest = sha2::Sha256::digest(session.as_str().as_bytes());
    WorkflowId::new(format!("auto:{digest:x}")).expect("fixed length workflow ID")
}

impl AppServer {
    pub(super) async fn workflow_tool(
        &self,
        session: &SessionId,
        thread: &ThreadId,
    ) -> Option<&'static str> {
        let catalog = self.projects.as_ref()?.workflows()?;
        match catalog.for_session(session).await.ok()? {
            Some(main) if main.thread_id != *thread || main.definition.paused == Some(true) => None,
            Some(main) if main.workflow_id != automatic_id(session) => {
                Some("propose_workflow_task")
            }
            _ if session.as_str() == thread.as_str() => Some("start_background_task"),
            _ => None,
        }
    }

    pub(super) async fn dispatch_background_task(
        &self,
        context: &AppToolContext,
        parent: &TurnView,
        objective: String,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let profile = parent.tool_profile.as_ref().ok_or_else(invalid)?;
        if objective.trim().is_empty()
            || objective.len() > 4000
            || cancellation.is_cancelled()
            || profile.artifact().is_some()
            || !profile.allowed_tools.as_ref().is_some_and(|tools| {
                tools.iter().any(|tool| {
                    tool.as_str() == "start_background_task" && profile.allows_tool(tool)
                })
            })
            || context.session_id.as_str() != context.thread_id.as_str()
        {
            return Err(invalid());
        }
        // A Turn can run in a private managed checkout. A new Session gets its
        // own checkout from the registered source and never inherits a scratch path.
        let owner = self
            .threads
            .thread_catalog_record(&context.thread_id)
            .await
            .map_err(core_error)?;
        if owner.session_id != context.session_id || owner.catalog_hidden {
            return Err(invalid());
        }
        let root = match &owner.execution_target {
            None => None,
            Some(SessionExecutionTarget::Local { root }) => {
                Some(root.to_str().ok_or_else(invalid)?.to_owned())
            }
            _ => return Err(invalid()),
        };
        super::session_execution_router::SessionExecutionRoute::admit_creation(
            owner.execution_target,
            self.dir_services.as_deref(),
        )
        .map_err(core_error)?;
        let projects = self.projects.as_ref().ok_or_else(invalid)?;
        let catalog = projects.workflows().ok_or_else(invalid)?;
        let project_id = projects
            .active_for_session(&context.session_id)
            .await
            .map_err(|_| invalid())?
            .map(|project| project.project_id);
        let workflow_id = automatic_id(&context.session_id);
        let project_ids = project_id.iter().cloned().collect::<Vec<_>>();
        let main = match catalog
            .for_session(&context.session_id)
            .await
            .map_err(error)?
        {
            Some(main) => main,
            None => {
                let main = WorkflowRecord {
                    workflow_id: workflow_id.clone(),
                    revision: 1,
                    session_id: context.session_id.clone(),
                    thread_id: context.thread_id.clone(),
                    definition: WorkflowDefinition {
                        name: "Conversation tasks".into(),
                        goal: String::new(),
                        project_ids: project_ids.clone(),
                        targets: Vec::new(),
                        paused: None,
                    },
                };
                let create = CommandId::new(workflow_id.as_str()).map_err(|_| invalid())?;
                catalog.commit(&create, &main).await.map_err(error)?;
                main
            }
        };
        if main.workflow_id != workflow_id
            || main.thread_id != context.thread_id
            || main.definition.project_ids != project_ids
            || main.definition.paused == Some(true)
        {
            return Err(invalid());
        }
        let digest = sha2::Sha256::digest(
            serde_json::to_vec(&(
                &context.session_id,
                &context.thread_id,
                &context.turn_id,
                &context.call_id,
            ))
            .map_err(|_| invalid())?,
        );
        let request = WorkflowDispatch {
            command_id: CommandId::new(format!("background:{digest:x}")).map_err(|_| invalid())?,
            workflow_id,
            expected_revision: main.revision,
            objective,
            destination: WorkflowDestination::Session {
                project_id,
                root,
                team: None,
            },
        };
        let connection = self.product_host_connection();
        let result = self
            .dispatch_workflow_request(&connection, request, Some(parent), cancellation)
            .await;
        self.close_connection(connection).await;
        Ok(json!({"status":"started", "target":result?}))
    }

    pub(super) async fn start_background_turn(
        &self,
        request: &WorkflowDispatch,
        session: &SessionId,
        thread: &ThreadId,
        parent: &TurnView,
        cancellation: &CancellationToken,
    ) -> Result<(), RpcError> {
        let snapshot = self.threads.read_thread(thread).await.map_err(core_error)?;
        let command_id = step(request, "turn");
        if self
            .workflow_input_received(&command_id, &snapshot.items)
            .await?
        {
            return Ok(());
        }
        if snapshot.session_id != *session
            || !snapshot.turns.is_empty()
            || cancellation.is_cancelled()
        {
            return Err(invalid());
        }
        // Use the caller's frozen ceiling. The worker has no initiating window, so
        // turn admission can narrow it further and cannot delegate recursively.
        let profile = parent.tool_profile.as_ref().ok_or_else(invalid)?;
        self.agent_processor()
            .start_agent_turn_request(
                ThreadMutation {
                    window: None,
                    connection_id: None,
                    ide_window_id: None,
                    command_id,
                    session_id: session.clone(),
                    expected_sequence: snapshot.sequence,
                },
                thread.clone(),
                parent.approval_mode,
                ash_protocol::TaskExecution::Agent,
                TurnToolModeSelection::Explicit(parent.tool_mode),
                vec![
                    UserInput::Text {
                        text: request.objective.clone(),
                    },
                    UserInput::ToolSelection {
                        deep_search: false,
                        artifact: None,
                        disabled: profile.disabled_tools.clone(),
                        allowed: profile.allowed_tools.clone(),
                    },
                ],
                ash_protocol::TurnKind::Coding,
                TurnInstructionSelection::Agent,
                parent
                    .model
                    .clone()
                    .map_or(TurnModelSelection::Current, TurnModelSelection::Explicit),
                parent.reasoning_effort,
            )
            .await?;
        Ok(())
    }
}
