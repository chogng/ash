use super::super::AppServer;
use super::super::ConnectionState;
use super::super::RpcError;
use super::super::core_error;
use super::super::decode;
use super::super::request_dispatch;
use super::super::request_dispatch::Reply;
use super::DispatchFuture;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::rpc::JsonRpcRequest;
use ash_async_utils::CancellationToken;
use serde_json::Value;

pub(super) enum ProjectsWorkflowsMethod {
    Sync(ProjectsWorkflowsSyncMethod),
    Async(ProjectsWorkflowsAsyncMethod),
}

pub(super) enum ProjectsWorkflowsSyncMethod {
    AutomationPreview,
}

pub(super) enum ProjectsWorkflowsAsyncMethod {
    ProjectList,
    AutomationList,
    AutomationWrite,
    AutomationDelete,
    AutomationRun,
    AutomationRunRead,
    AutomationRuns,
    AutomationStop,
    ProjectRead,
    ProjectCreate,
    ProjectDetailsUpdate,
    ProjectTeamEnsure,
    ProjectBotRemove,
    ProjectAppearanceUpdate,
    ProjectRootAdd,
    ProjectRootUpdate,
    ProjectRootRemove,
    ProjectSessionLink,
    ProjectSessionUnlink,
    ProjectArchive,
    ProjectRestore,
    ProjectDelete,
    WorkflowStep,
    WorkflowDispatch,
    WorkflowActivity,
    WorkflowDismiss,
    WorkflowList,
    WorkflowWrite,
    TeamList,
    TeamRead,
    TeamCommand,
    TeamRunStart,
    TeamRunAttach,
    TeamRunRead,
    TeamRunList,
    TeamMessagePost,
    TeamMessageList,
    ProjectHookSetEnablement,
    ProjectHookEventSetEnablement,
}

#[inline(never)]
pub(super) fn dispatch<'f, 'r>(
    server: &'f AppServer,
    method: ProjectsWorkflowsMethod,
    connection: &'f mut ConnectionState,
    request: &'f JsonRpcRequest<Value>,
    cancellation: &'f CancellationToken,
    read_batch: Option<&'r request_dispatch::ReadBatch>,
) -> DispatchFuture<'f, 'r>
where
    'r: 'f,
{
    match method {
        ProjectsWorkflowsMethod::Sync(method) => {
            DispatchFuture::ready(dispatch_sync(server, method, request))
        }
        ProjectsWorkflowsMethod::Async(method) => {
            DispatchFuture::Pending(Box::pin(dispatch_async(
                server,
                method,
                connection,
                request,
                cancellation,
                read_batch,
            )))
        }
    }
}

#[inline(never)]
fn dispatch_sync(
    server: &AppServer,
    method: ProjectsWorkflowsSyncMethod,
    request: &JsonRpcRequest<Value>,
) -> Result<Value, RpcError> {
    match method {
        ProjectsWorkflowsSyncMethod::AutomationPreview => server
            .automation_processor
            .automation_preview(&request.params),
    }
}

#[inline(never)]
async fn dispatch_async<'f, 'r>(
    server: &'f AppServer,
    method: ProjectsWorkflowsAsyncMethod,
    connection: &'f mut ConnectionState,
    request: &'f JsonRpcRequest<Value>,
    cancellation: &'f CancellationToken,
    read_batch: Option<&'r request_dispatch::ReadBatch>,
) -> Result<Reply<'r>, RpcError>
where
    'r: 'f,
{
    match method {
        ProjectsWorkflowsAsyncMethod::ProjectList => {
            connection
                .project_reads
                .read(read_batch, &request.params, async || {
                    server
                        .project_processor()
                        .project_list(connection, &request.params)
                        .await
                })
                .await
        }
        ProjectsWorkflowsAsyncMethod::AutomationList => {
            let scope = if request.params.is_null() {
                ash_automation::AutomationScope::CodeOnly
            } else {
                let params: ash_app_server_protocol::protocol::automation::AutomationListParams =
                    decode(&request.params)?;
                if params.include_chat == Some(true) {
                    connection.schedule_scope(params.include_workflows == Some(true))
                } else {
                    ash_automation::AutomationScope::CodeOnly
                }
            };
            server.automation_processor.automation_list(scope).await
        }
        ProjectsWorkflowsAsyncMethod::AutomationWrite => {
            let params: ash_app_server_protocol::protocol::automation::AutomationWriteParams =
                decode(&request.params)?;
            let workflow = matches!(
                params.definition.session,
                ash_protocol::AutomationSession::Workflow { .. }
            );
            let scope = connection.schedule_scope(workflow);
            if workflow && params.status == ash_protocol::AutomationStatus::Enabled {
                Box::pin(server.validate_workflow_schedule(connection, &params.definition)).await?;
            }
            if params.definition.project_id.is_some()
                && !connection.allows_product_host_capabilities()
            {
                return Err(RpcError::new(
                    -32073,
                    AppServerErrorName::PermissionRequired,
                ));
            }
            if params.status == ash_protocol::AutomationStatus::Enabled
                && !server
                    .artifact_binding_is_current(&params.definition)
                    .await
                    .map_err(|message| core_error(core_api::CoreError::Execution(message)))?
            {
                return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
            }
            let response = server
                .automation_processor
                .automation_write(params, scope)
                .await?;
            Box::pin(server.advance_stopping_automations()).await?;
            Ok(response)
        }
        ProjectsWorkflowsAsyncMethod::AutomationDelete => {
            let params: ash_app_server_protocol::protocol::automation::AutomationDeleteParams =
                decode(&request.params)?;
            let scope = connection.schedule_scope(params.include_workflows == Some(true));
            server
                .automation_processor
                .automation_delete(params, scope)
                .await
        }
        ProjectsWorkflowsAsyncMethod::AutomationRun => {
            let params: ash_app_server_protocol::protocol::automation::AutomationRunParams =
                decode(&request.params)?;
            let scope = connection.schedule_scope(params.include_workflows == Some(true));
            server
                .automation_processor
                .automation_run(params, scope)
                .await
        }
        ProjectsWorkflowsAsyncMethod::AutomationRunRead => {
            let params: ash_app_server_protocol::protocol::automation::AutomationRunReadParams =
                decode(&request.params)?;
            let scope = connection.schedule_scope(params.include_workflows == Some(true));
            server
                .automation_processor
                .automation_run_read(params, scope)
                .await
        }
        ProjectsWorkflowsAsyncMethod::AutomationRuns => {
            let params: ash_app_server_protocol::protocol::automation::AutomationRunsParams =
                decode(&request.params)?;
            let scope = connection.schedule_scope(params.include_workflows == Some(true));
            server
                .automation_processor
                .automation_runs(params, scope)
                .await
        }
        ProjectsWorkflowsAsyncMethod::AutomationStop => {
            let params: ash_app_server_protocol::protocol::automation::AutomationStopParams =
                decode(&request.params)?;
            let scope = connection.schedule_scope(params.include_workflows == Some(true));
            let response = server
                .automation_processor
                .automation_stop(params, scope)
                .await?;
            Box::pin(server.advance_stopping_automations()).await?;
            Ok(response)
        }
        ProjectsWorkflowsAsyncMethod::ProjectRead => {
            server
                .project_processor()
                .project_read(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::ProjectCreate => {
            server
                .project_processor()
                .project_create(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::ProjectDetailsUpdate => {
            server
                .project_processor()
                .project_details_update(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::ProjectTeamEnsure => {
            server
                .project_processor()
                .project_team_ensure(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::ProjectBotRemove => {
            server
                .project_processor()
                .project_bot_remove(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::ProjectAppearanceUpdate => {
            server
                .project_processor()
                .project_appearance_update(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::ProjectRootAdd => {
            server
                .project_processor()
                .project_root_add(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::ProjectRootUpdate => {
            server
                .project_processor()
                .project_root_update(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::ProjectRootRemove => {
            server
                .project_processor()
                .project_root_remove(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::ProjectSessionLink => {
            server
                .project_processor()
                .project_session_link(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::ProjectSessionUnlink => {
            server
                .project_processor()
                .project_session_unlink(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::ProjectArchive => {
            server
                .project_processor()
                .project_archive(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::ProjectRestore => {
            server
                .project_processor()
                .project_restore(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::ProjectDelete => {
            server
                .project_processor()
                .project_delete(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::WorkflowStep => {
            Box::pin(server.workflow_step(connection, &request.params)).await
        }
        ProjectsWorkflowsAsyncMethod::WorkflowDispatch => {
            Box::pin(server.dispatch_workflow(connection, &request.params, cancellation)).await
        }
        ProjectsWorkflowsAsyncMethod::WorkflowActivity => {
            server.workflow_activity(connection, &request.params).await
        }
        ProjectsWorkflowsAsyncMethod::WorkflowDismiss => {
            server.dismiss_workflow(connection, &request.params).await
        }
        ProjectsWorkflowsAsyncMethod::WorkflowList => {
            server
                .workflow_processor()
                .list(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::WorkflowWrite => {
            server
                .workflow_processor()
                .write(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::TeamList => {
            server
                .team_processor()
                .team_list(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::TeamRead => {
            server
                .team_processor()
                .team_read(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::TeamCommand => {
            server
                .team_processor()
                .team_command(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::TeamRunStart => {
            Box::pin(
                server
                    .team_processor()
                    .team_run_start(connection, &request.params),
            )
            .await
        }
        ProjectsWorkflowsAsyncMethod::TeamRunAttach => {
            server
                .team_processor()
                .team_run_attach(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::TeamRunRead => {
            server
                .team_processor()
                .team_run_read(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::TeamRunList => {
            server
                .team_processor()
                .team_run_list(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::TeamMessagePost => {
            server
                .team_processor()
                .team_message_post(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::TeamMessageList => {
            server
                .team_processor()
                .team_message_list(connection, &request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::ProjectHookSetEnablement => {
            server
                .extension_config_processor()
                .project_hook_set_enablement(&request.params)
                .await
        }
        ProjectsWorkflowsAsyncMethod::ProjectHookEventSetEnablement => {
            server
                .extension_config_processor()
                .project_hook_event_set_enablement(&request.params)
                .await
        }
    }
    .map(Reply::Value)
}
