use super::ConnectionState;
use super::RpcError;
use super::decode;
use super::result;
use crate::local_tools::CommandTerminalAction;
use crate::local_tools::CommandTerminalService;
use crate::local_tools::CommandTerminalTarget;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::terminal as wire;
use ash_app_server_protocol::protocol::terminal::TerminalAttachParams;
use ash_app_server_protocol::protocol::terminal::TerminalCloseParams;
use ash_app_server_protocol::protocol::terminal::TerminalCreateInSessionDirectoryParams;
use ash_app_server_protocol::protocol::terminal::TerminalCreateParams;
use ash_app_server_protocol::protocol::terminal::TerminalProfileListResult;
use ash_app_server_protocol::protocol::terminal::TerminalReadParams;
use ash_app_server_protocol::protocol::terminal::TerminalResizeParams;
use ash_app_server_protocol::protocol::terminal::TerminalWriteParams;
use base64::Engine;
use serde_json::Value;

/// Coordinates the existing owners needed by the terminals adapter.
/// This contract deliberately exposes no server object or unrestricted service registry.
pub(super) trait TerminalRequestProcessorContext: Send + Sync {
    fn configured_terminal_services(
        &self,
    ) -> Vec<std::sync::Arc<exec_server::terminal::TerminalService>>;
    fn command_terminals(&self) -> Option<std::sync::Arc<dyn CommandTerminalService>>;
    async fn session_dir_authorization(
        &self,
        session_id: &ash_protocol::SessionId,
        root: &std::path::Path,
        permission: ash_file_access::Permission,
    ) -> Result<ash_file_access::Authorization, super::RpcError>;
    async fn session_terminal_service(
        &self,
        session_id: &ash_protocol::SessionId,
        authorization: &ash_file_access::Authorization,
    ) -> Result<std::sync::Arc<exec_server::terminal::TerminalService>, super::RpcError>;
    async fn terminal_service_for(
        &self,
        dir_id: Option<&str>,
    ) -> Result<std::sync::Arc<exec_server::terminal::TerminalService>, super::RpcError>;
}

pub(super) struct TerminalRequestProcessor<'ctx, C: TerminalRequestProcessorContext + ?Sized> {
    context: &'ctx C,
}

impl<'ctx, C: TerminalRequestProcessorContext + ?Sized> TerminalRequestProcessor<'ctx, C> {
    pub(super) fn new(context: &'ctx C) -> Self {
        Self { context }
    }
}

impl<'ctx, C: TerminalRequestProcessorContext + ?Sized> TerminalRequestProcessor<'ctx, C> {
    pub(super) fn release_command_terminals(&self, connection_id: u64) {
        if let Some(terminals) = self.context.command_terminals() {
            terminals.release_connection(connection_id);
        }
    }

    pub(super) fn connection_closed(&self, connection_id: u64) {
        for terminals in self.context.configured_terminal_services() {
            terminals.close_owner(connection_id);
        }
    }

    pub(super) async fn terminal_profile_list(&self, params: &Value) -> Result<Value, RpcError> {
        let params: wire::TerminalProfileListParams = decode(params)?;
        result(&TerminalProfileListResult {
            profiles: self
                .context
                .terminal_service_for(params.dir_id.as_deref())
                .await?
                .profiles()
                .into_iter()
                .map(profile_to_dto)
                .collect(),
        })
    }

    pub(super) async fn terminal_profile_resolve(&self, params: &Value) -> Result<Value, RpcError> {
        let params: wire::TerminalProfileResolveParams = decode(params)?;
        let resolved = self
            .context
            .terminal_service_for(params.dir_id.as_deref())
            .await?
            .resolve_profile(&profile_selection(params.profile))
            .map_err(terminal_error)?;
        result(&wire::TerminalProfileResolveResult {
            profile: profile_to_dto(resolved.profile),
            executable: resolved.executable,
            args: match resolved.args {
                exec_server::terminal::TerminalArguments::Argv(args) => {
                    wire::TerminalArguments::Argv(args)
                }
                exec_server::terminal::TerminalArguments::CommandLine(args) => {
                    wire::TerminalArguments::CommandLine(args)
                }
            },
        })
    }

    pub(super) async fn terminal_environment_read(
        &self,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: wire::TerminalEnvironmentReadParams = decode(params)?;
        let service = self
            .context
            .terminal_service_for(params.dir_id.as_deref())
            .await?;
        let values = match params.names {
            Some(names) => service.environment(&names),
            None => service.environment_snapshot(),
        }
        .map_err(terminal_error)?;
        result(&wire::TerminalEnvironmentReadResult {
            values: values.into_iter().collect(),
        })
    }

    pub(super) async fn terminal_create(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: TerminalCreateParams = decode(params)?;
        let directory = super::environment_runtime::session_directory_from_workspace_id(
            params.dir_id.as_deref(),
        )
        .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
        let created = if let Some((session_id, path)) = directory {
            let authorization = self
                .context
                .session_dir_authorization(
                    &session_id,
                    &path,
                    ash_file_access::Permission::ExecuteCommands,
                )
                .await?;
            {
                let service = self
                    .context
                    .session_terminal_service(&session_id, &authorization)
                    .await?;
                let owner = connection.connection_id;
                terminal_io(move || {
                    service.create_in_dir(owner, create_request(params), authorization)
                })
                .await
            }
        } else {
            {
                let service = self
                    .context
                    .terminal_service_for(params.dir_id.as_deref())
                    .await?;
                let owner = connection.connection_id;
                terminal_io(move || service.create(owner, create_request(params))).await
            }
        }
        .map_err(terminal_error)?;
        result(&wire::TerminalCreateResult {
            ready: ready_to_dto(created.ready),
            terminal_id: created.terminal_id,
            profile: profile_to_dto(created.profile),
            reconnect: created.reconnect.map(lease_to_dto),
        })
    }

    pub(super) async fn terminal_create_in_session_directory(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: TerminalCreateInSessionDirectoryParams = decode(params)?;
        let authorization = self
            .context
            .session_dir_authorization(
                &params.session_id,
                &params.path,
                ash_file_access::Permission::ExecuteCommands,
            )
            .await?;
        let created = {
            let service = self
                .context
                .session_terminal_service(&params.session_id, &authorization)
                .await?;
            let owner = connection.connection_id;
            terminal_io(move || {
                service.create_in_dir(
                    owner,
                    exec_server::terminal::TerminalCreateRequest {
                        lifetime_token: params.lifetime_token,
                        auto_replies: Vec::new(),
                        rows: params.rows,
                        cols: params.cols,
                        profile: profile_selection(params.profile),
                        lifecycle: lifecycle(params.lifecycle),
                        env: None,
                        strict_env: None,
                        cwd: None,
                        execution: None,
                    },
                    authorization,
                )
            })
            .await
        }
        .map_err(terminal_error)?;
        result(&wire::TerminalCreateResult {
            ready: ready_to_dto(created.ready),
            terminal_id: created.terminal_id,
            profile: profile_to_dto(created.profile),
            reconnect: created.reconnect.map(lease_to_dto),
        })
    }

    pub(super) async fn terminal_write(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: TerminalWriteParams = decode(params)?;
        {
            let service = self
                .context
                .terminal_service_for(params.dir_id.as_deref())
                .await?;
            let owner = connection.connection_id;
            terminal_io(move || {
                service.write(
                    owner,
                    exec_server::terminal::TerminalWriteRequest {
                        terminal_id: params.terminal_id,
                        data: params.data,
                    },
                )
            })
            .await
        }
        .map_err(terminal_error)?;
        result(&())
    }

    pub(super) async fn terminal_write_binary(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: wire::TerminalWriteBinaryParams = decode(params)?;
        if params.data_base64.len() > 87_384 {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        let data = base64::engine::general_purpose::STANDARD
            .decode(params.data_base64)
            .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
        {
            let service = self
                .context
                .terminal_service_for(params.dir_id.as_deref())
                .await?;
            let owner = connection.connection_id;
            terminal_io(move || {
                service.write_binary(
                    owner,
                    exec_server::terminal::TerminalWriteBinaryRequest {
                        terminal_id: params.terminal_id,
                        data,
                    },
                )
            })
            .await
        }
        .map_err(terminal_error)?;
        result(&())
    }

    pub(super) async fn terminal_process_info(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: wire::TerminalProcessInfoParams = decode(params)?;
        let info = self
            .context
            .terminal_service_for(params.dir_id.as_deref())
            .await?
            .process_info(connection.connection_id, &params.terminal_id)
            .map_err(terminal_error)?;
        result(&wire::TerminalProcessInfo {
            ready: ready_to_dto(info.ready),
            cwd: info.cwd,
            rows: info.rows,
            cols: info.cols,
            has_child_processes: info.has_child_processes,
        })
    }

    pub(super) async fn terminal_send_signal(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: wire::TerminalSendSignalParams = decode(params)?;
        let signal = match params.signal {
            wire::TerminalSignal::Interrupt => exec_server::terminal::TerminalSignal::Interrupt,
            wire::TerminalSignal::Terminate => exec_server::terminal::TerminalSignal::Terminate,
            wire::TerminalSignal::Kill => exec_server::terminal::TerminalSignal::Kill,
            wire::TerminalSignal::Hangup => exec_server::terminal::TerminalSignal::Hangup,
        };
        self.context
            .terminal_service_for(params.dir_id.as_deref())
            .await?
            .send_signal(connection.connection_id, &params.terminal_id, signal)
            .map_err(terminal_error)?;
        result(&())
    }

    pub(super) async fn terminal_set_auto_replies(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: wire::TerminalSetAutoRepliesParams = decode(params)?;
        self.context
            .terminal_service_for(params.dir_id.as_deref())
            .await?
            .set_auto_replies(
                connection.connection_id,
                &params.terminal_id,
                params
                    .rules
                    .into_iter()
                    .map(|rule| exec_server::terminal::TerminalAutoReply {
                        match_text: rule.match_text,
                        reply: rule.reply,
                    })
                    .collect(),
            )
            .map_err(terminal_error)?;
        result(&())
    }

    pub(super) async fn terminal_detach(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: TerminalCloseParams = decode(params)?;
        let lease = self
            .context
            .terminal_service_for(params.dir_id.as_deref())
            .await?
            .detach(connection.connection_id, &params.terminal_id)
            .map_err(terminal_error)?;
        result(&lease_to_dto(lease))
    }

    pub(super) async fn terminal_attach(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: TerminalAttachParams = decode(params)?;
        let directory = super::environment_runtime::session_directory_from_workspace_id(
            params.dir_id.as_deref(),
        )
        .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
        let request = exec_server::terminal::TerminalAttachRequest {
            lifetime_token: params.lifetime_token,
            terminal_id: params.terminal_id,
            reconnect_token: params.reconnect_token,
            attach_nonce: params.attach_nonce,
            rows: params.rows,
            cols: params.cols,
        };
        let attached = match directory {
            Some((session_id, path)) => {
                let authorization = self
                    .context
                    .session_dir_authorization(
                        &session_id,
                        &path,
                        ash_file_access::Permission::ExecuteCommands,
                    )
                    .await?;
                self.context
                    .session_terminal_service(&session_id, &authorization)
                    .await?
                    .attach_in_dir(connection.connection_id, request, authorization)
            }
            None => self
                .context
                .terminal_service_for(params.dir_id.as_deref())
                .await?
                .attach(connection.connection_id, request),
        }
        .map_err(terminal_error)?;
        result(&wire::TerminalAttachResult {
            ready: ready_to_dto(attached.ready),
            terminal_id: attached.terminal_id,
            reconnect: lease_to_dto(attached.reconnect),
        })
    }

    pub(super) fn terminal_command_session(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        if connection.authority != super::ConnectionAuthority::ProductHost {
            return Err(terminal_error(
                exec_server::terminal::TerminalError::AttachRejected,
            ));
        }
        let params: wire::TerminalCommandSessionParams = decode(params)?;
        let invalid = || RpcError::new(-32602, AppServerErrorName::InvalidParams);
        let id = ash_shell_command::CommandSessionId::new(params.command_session_id)
            .map_err(|_| invalid())?;
        use wire::TerminalCommandSessionAction as Action;
        let action = match params.action {
            Action::Attach => CommandTerminalAction::Attach,
            Action::Detach => CommandTerminalAction::Detach,
            Action::Read { cursor } => CommandTerminalAction::Read(cursor),
            Action::TakeInput => CommandTerminalAction::TakeInput,
            Action::ReleaseInput => CommandTerminalAction::ReleaseInput,
            Action::Write { data_base64 } if data_base64.len() <= 87_384 => {
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(data_base64)
                    .map_err(|_| invalid())?;
                if bytes.len() > 65_536 {
                    return Err(invalid());
                }
                CommandTerminalAction::Write(bytes)
            }
            Action::Resize { rows, cols }
                if (1..=1000).contains(&rows) && (1..=1000).contains(&cols) =>
            {
                CommandTerminalAction::Resize(ash_shell_command::CommandTerminalSize { rows, cols })
            }
            Action::Write { .. } | Action::Resize { .. } => return Err(invalid()),
        };
        let output = self
            .context
            .command_terminals()
            .ok_or_else(|| terminal_error(exec_server::terminal::TerminalError::NotFound))?
            .command_terminal(
                CommandTerminalTarget {
                    session: params.session_id,
                    thread: params.thread_id,
                    call: params.tool_call_id,
                    id,
                },
                connection.connection_id,
                &|| connection.is_closed(),
                action,
            )
            .map_err(super::core_error)?;
        result(&match output {
            Some(output) => wire::TerminalCommandSessionResult::Output {
                data_base64: base64::engine::general_purpose::STANDARD.encode(output.bytes),
                next_cursor: output.next_cursor,
                gap: output.gap,
                exited: output.exited,
                exit_code: output.exit_code,
            },
            None => wire::TerminalCommandSessionResult::Acknowledged,
        })
    }

    pub(super) fn terminal_background_shells(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        if connection.authority != super::ConnectionAuthority::ProductHost || connection.is_closed()
        {
            return Err(terminal_error(
                exec_server::terminal::TerminalError::AttachRejected,
            ));
        }
        let params: wire::TerminalBackgroundShellsParams = decode(params)?;
        let selected = params
            .command_session_id
            .map(ash_shell_command::CommandSessionId::new)
            .transpose()
            .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
        let snapshot = self
            .context
            .command_terminals()
            .ok_or_else(|| terminal_error(exec_server::terminal::TerminalError::NotFound))?
            .background_shells(&params.session_id, &params.thread_id, selected.as_ref());
        result(&wire::TerminalBackgroundShellsResult {
            commands: snapshot
                .commands
                .into_iter()
                .map(|(id, command, elapsed)| wire::TerminalBackgroundShell {
                    command_session_id: id.as_str().into(),
                    command,
                    elapsed_millis: elapsed.as_millis().min(u64::MAX as u128) as u64,
                })
                .collect(),
            output: snapshot.output.map(|output| {
                use ash_shell_command::CommandSessionStatus as Status;
                use wire::TerminalBackgroundShellStatus as DisplayStatus;
                let (status, exit_code) = match output.status {
                    Status::Running => (DisplayStatus::Running, None),
                    Status::Exited(ash_protocol::ProcessExitStatus::Code(code)) => {
                        (DisplayStatus::Exited, Some(code))
                    }
                    Status::Exited(ash_protocol::ProcessExitStatus::Terminated)
                    | Status::Terminated => (DisplayStatus::Terminated, None),
                    Status::SandboxDenied => (DisplayStatus::SandboxDenied, None),
                    Status::Cancelled => (DisplayStatus::Cancelled, None),
                    Status::TimedOut => (DisplayStatus::TimedOut, None),
                    Status::Failed(_) => (DisplayStatus::Failed, None),
                };
                wire::TerminalBackgroundShellOutput {
                    command_session_id: output.session_id.as_str().into(),
                    status,
                    exit_code,
                    stdout: output.stdout.text,
                    stderr: output.stderr.text,
                    stdout_gap: output.stdout.gap,
                    stderr_gap: output.stderr.gap,
                }
            }),
        })
    }

    pub(super) fn terminal_background_shell_stop(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        if connection.authority != super::ConnectionAuthority::ProductHost || connection.is_closed()
        {
            return Err(terminal_error(
                exec_server::terminal::TerminalError::AttachRejected,
            ));
        }
        let params: wire::TerminalBackgroundShellStopParams = decode(params)?;
        let id = ash_shell_command::CommandSessionId::new(params.command_session_id)
            .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
        let stopped = self
            .context
            .command_terminals()
            .ok_or_else(|| terminal_error(exec_server::terminal::TerminalError::NotFound))?
            .stop_background_shell(&params.session_id, &params.thread_id, &id)
            .map_err(super::core_error)?;
        result(&wire::TerminalBackgroundShellStopResult { stopped })
    }

    pub(super) async fn terminal_resize(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: TerminalResizeParams = decode(params)?;
        self.context
            .terminal_service_for(params.dir_id.as_deref())
            .await?
            .resize(
                connection.connection_id,
                exec_server::terminal::TerminalResizeRequest {
                    terminal_id: params.terminal_id,
                    rows: params.rows,
                    cols: params.cols,
                },
            )
            .map_err(terminal_error)?;
        result(&())
    }

    pub(super) async fn terminal_read(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: TerminalReadParams = decode(params)?;
        let output = self
            .context
            .terminal_service_for(params.dir_id.as_deref())
            .await?
            .read(
                connection.connection_id,
                exec_server::terminal::TerminalReadRequest {
                    terminal_id: params.terminal_id,
                    after_sequence: params.after_sequence,
                    after_command_sequence: params.after_command_sequence,
                    max_chunks: params.max_chunks,
                },
            )
            .map_err(terminal_error)?;
        result(&read_to_dto(output))
    }

    pub(super) async fn terminal_close(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: TerminalCloseParams = decode(params)?;
        self.context
            .terminal_service_for(params.dir_id.as_deref())
            .await?
            .close(connection.connection_id, &params.terminal_id)
            .map_err(terminal_error)?;
        result(&())
    }
}

// Hosted terminals use synchronous IPC and local PTY startup can wait for
// the OS. Keep both off the executor driving the request and its cancellation.
async fn terminal_io<T: Send + 'static>(
    operation: impl FnOnce() -> Result<T, exec_server::terminal::TerminalError> + Send + 'static,
) -> Result<T, exec_server::terminal::TerminalError> {
    use exec_server::terminal::TerminalError;
    super::request_dispatch::runtime()
        .map_err(|_| TerminalError::OperationFailed)?
        .spawn_blocking(operation)
        .await
        .map_err(|_| TerminalError::OperationFailed)?
}

fn terminal_error(error: exec_server::terminal::TerminalError) -> RpcError {
    use exec_server::terminal::TerminalError;
    match error {
        TerminalError::InvalidInput => RpcError::new(-32602, AppServerErrorName::InvalidParams),
        TerminalError::NotFound => RpcError::new(-32061, AppServerErrorName::TerminalNotFound),
        TerminalError::NotOwner => RpcError::new(-32062, AppServerErrorName::TerminalNotOwner),
        TerminalError::AttachRejected => {
            RpcError::new(-32065, AppServerErrorName::TerminalAttachRejected)
        }
        TerminalError::Busy => RpcError::new(-32063, AppServerErrorName::TerminalBusy),
        TerminalError::Unsupported => {
            RpcError::new(-32066, AppServerErrorName::TerminalUnsupported)
        }
        TerminalError::OperationFailed => {
            RpcError::new(-32064, AppServerErrorName::TerminalOperationFailed)
        }
    }
}

fn create_request(params: TerminalCreateParams) -> exec_server::terminal::TerminalCreateRequest {
    exec_server::terminal::TerminalCreateRequest {
        lifetime_token: params.lifetime_token,
        auto_replies: params
            .auto_replies
            .unwrap_or_default()
            .into_iter()
            .map(|rule| exec_server::terminal::TerminalAutoReply {
                match_text: rule.match_text,
                reply: rule.reply,
            })
            .collect(),
        rows: params.rows,
        cols: params.cols,
        profile: profile_selection(params.profile),
        lifecycle: lifecycle(params.lifecycle),
        env: params.env.map(|values| values.into_iter().collect()),
        strict_env: params.strict_env,
        cwd: params.cwd,
        execution: params.execution.map(|execution| match execution {
            wire::TerminalExecution::Process { program, args } => {
                exec_server::terminal::TerminalExecution::Process {
                    program,
                    args: terminal_arguments(args),
                }
            }
            wire::TerminalExecution::Shell { command_line } => {
                exec_server::terminal::TerminalExecution::Shell { command_line }
            }
        }),
    }
}

fn profile_selection(
    value: wire::TerminalProfileSelection,
) -> exec_server::terminal::TerminalProfileSelection {
    match value {
        wire::TerminalProfileSelection::Default => {
            exec_server::terminal::TerminalProfileSelection::Default
        }
        wire::TerminalProfileSelection::Profile { profile_id } => {
            exec_server::terminal::TerminalProfileSelection::Profile { profile_id }
        }
        wire::TerminalProfileSelection::Custom { name, path, args } => {
            exec_server::terminal::TerminalProfileSelection::Custom {
                name,
                path,
                args: terminal_arguments(args),
            }
        }
    }
}

fn terminal_arguments(args: wire::TerminalArguments) -> exec_server::terminal::TerminalArguments {
    match args {
        wire::TerminalArguments::Argv(args) => exec_server::terminal::TerminalArguments::Argv(args),
        wire::TerminalArguments::CommandLine(args) => {
            exec_server::terminal::TerminalArguments::CommandLine(args)
        }
    }
}

fn lifecycle(value: wire::TerminalLifecycle) -> exec_server::terminal::TerminalLifecycle {
    match value {
        wire::TerminalLifecycle::ConnectionOwned => {
            exec_server::terminal::TerminalLifecycle::ConnectionOwned
        }
        wire::TerminalLifecycle::Reconnectable => {
            exec_server::terminal::TerminalLifecycle::Reconnectable
        }
    }
}

fn ready_to_dto(value: exec_server::terminal::TerminalProcessReady) -> wire::TerminalProcessReady {
    wire::TerminalProcessReady {
        pid: value.pid,
        cwd: value.cwd,
        shell_type: value.shell_type.map(terminal_shell_type),
        launch: value.launch.map(|launch| wire::TerminalProcessLaunch {
            executable: launch.executable,
            args: match launch.args {
                exec_server::terminal::TerminalArguments::Argv(args) => {
                    wire::TerminalArguments::Argv(args)
                }
                exec_server::terminal::TerminalArguments::CommandLine(args) => {
                    wire::TerminalArguments::CommandLine(args)
                }
            },
            used_shell_integration_injection: launch.used_shell_integration_injection,
        }),
    }
}

fn terminal_shell_type(value: exec_server::terminal::TerminalShellType) -> wire::TerminalShellType {
    match value {
        exec_server::terminal::TerminalShellType::Bash => wire::TerminalShellType::Bash,
        exec_server::terminal::TerminalShellType::Zsh => wire::TerminalShellType::Zsh,
        exec_server::terminal::TerminalShellType::PowerShell => wire::TerminalShellType::PowerShell,
    }
}

fn profile_to_dto(value: exec_server::terminal::TerminalProfile) -> wire::TerminalProfile {
    wire::TerminalProfile {
        profile_id: value.profile_id,
        title: value.title,
        is_default: value.is_default,
    }
}

fn lease_to_dto(
    value: exec_server::terminal::TerminalReconnectLease,
) -> wire::TerminalReconnectLease {
    wire::TerminalReconnectLease {
        reconnect_token: value.reconnect_token,
        reconnect_grace_period_millis: value.reconnect_grace_period_millis,
    }
}

fn read_to_dto(value: exec_server::terminal::TerminalReadResult) -> wire::TerminalReadResult {
    wire::TerminalReadResult {
        terminal_id: value.terminal_id,
        chunks: value
            .chunks
            .into_iter()
            .map(|chunk| wire::TerminalOutputChunk {
                sequence: chunk.sequence,
                data_base64: base64::engine::general_purpose::STANDARD.encode(chunk.data),
                shell_integration: chunk.shell_integration.map(shell_boundary),
            })
            .collect(),
        next_sequence: value.next_sequence,
        output_gap: value.output_gap,
        command_events: value
            .command_events
            .into_iter()
            .map(command_status_event)
            .collect(),
        next_command_sequence: value.next_command_sequence,
        command_event_gap: value.command_event_gap,
        exited: value.exited,
        exit_code: value.exit_code,
        shell_integration: value.shell_integration.map(|integration| {
            wire::TerminalShellIntegration {
                command_detection: integration.command_detection,
                cwd_detection: integration.cwd_detection,
                has_rich_command_detection: integration.has_rich_command_detection,
                command_storage_disabled: integration.command_storage_disabled,
                prompt_type: integration.prompt_type,
                commands: integration
                    .commands
                    .into_iter()
                    .map(command_status_event)
                    .collect(),
                after_output_sequence: integration.after_output_sequence,
            }
        }),
        cwd: value.cwd.map(|cwd| wire::TerminalCwd {
            value: cwd.value,
            is_trusted: cwd.is_trusted,
            after_output_sequence: cwd.after_output_sequence,
        }),
    }
}

fn command_status_event(
    event: exec_server::terminal::TerminalCommandStatusEvent,
) -> wire::TerminalCommandStatusEvent {
    wire::TerminalCommandStatusEvent {
        sequence: event.sequence,
        command_id: event.command_id,
        status: match event.status {
            exec_server::terminal::TerminalCommandStatus::Running => {
                wire::TerminalCommandStatus::Running
            }
            exec_server::terminal::TerminalCommandStatus::Completed => {
                wire::TerminalCommandStatus::Completed
            }
            exec_server::terminal::TerminalCommandStatus::Succeeded => {
                wire::TerminalCommandStatus::Succeeded
            }
            exec_server::terminal::TerminalCommandStatus::Failed => {
                wire::TerminalCommandStatus::Failed
            }
            exec_server::terminal::TerminalCommandStatus::Canceled => {
                wire::TerminalCommandStatus::Canceled
            }
        },
        exit_code: event.exit_code,
        after_output_sequence: event.after_output_sequence,
        cwd: event.cwd,
        command: event.command,
        is_trusted: event.is_trusted,
    }
}

fn shell_boundary(
    event: exec_server::terminal::TerminalShellIntegrationEvent,
) -> wire::TerminalShellIntegrationEvent {
    use exec_server::terminal::TerminalShellIntegrationEvent as Event;
    match event {
        Event::Environment { values, is_trusted } => {
            wire::TerminalShellIntegrationEvent::Environment { values, is_trusted }
        }
        Event::EnvironmentStart { clear, is_trusted } => {
            wire::TerminalShellIntegrationEvent::EnvironmentStart { clear, is_trusted }
        }
        Event::EnvironmentEntry {
            key,
            value,
            is_trusted,
        } => wire::TerminalShellIntegrationEvent::EnvironmentEntry {
            key,
            value,
            is_trusted,
        },
        Event::EnvironmentDelete {
            key,
            value,
            is_trusted,
        } => wire::TerminalShellIntegrationEvent::EnvironmentDelete {
            key,
            value,
            is_trusted,
        },
        Event::EnvironmentEnd { is_trusted } => {
            wire::TerminalShellIntegrationEvent::EnvironmentEnd { is_trusted }
        }
        Event::ProcessReady {
            is_windows_pty,
            shell_type,
        } => wire::TerminalShellIntegrationEvent::ProcessReady {
            is_windows_pty,
            shell_type: shell_type.map(terminal_shell_type),
        },
        Event::Cwd { value, is_trusted } => {
            wire::TerminalShellIntegrationEvent::Cwd { value, is_trusted }
        }
        Event::HasRichCommandDetection { value } => {
            wire::TerminalShellIntegrationEvent::HasRichCommandDetection { value }
        }
        Event::CommandStorageDisabled => {
            wire::TerminalShellIntegrationEvent::CommandStorageDisabled
        }
        Event::PromptType { value } => wire::TerminalShellIntegrationEvent::PromptType { value },
        Event::PromptStart => wire::TerminalShellIntegrationEvent::PromptStart,
        Event::CommandStart => wire::TerminalShellIntegrationEvent::CommandStart,
        Event::CommandExecuted {
            command_id,
            command,
            is_trusted,
            command_storage_disabled,
            cwd,
            timestamp_millis,
        } => wire::TerminalShellIntegrationEvent::CommandExecuted {
            command_id,
            command,
            is_trusted,
            command_storage_disabled,
            cwd,
            timestamp_millis,
        },
        Event::CommandFinished {
            exit_code,
            duration_millis,
        } => wire::TerminalShellIntegrationEvent::CommandFinished {
            exit_code,
            duration_millis,
        },
        Event::CommandLine { value, is_trusted } => {
            wire::TerminalShellIntegrationEvent::CommandLine { value, is_trusted }
        }
        Event::ContinuationStart => wire::TerminalShellIntegrationEvent::ContinuationStart,
        Event::ContinuationEnd => wire::TerminalShellIntegrationEvent::ContinuationEnd,
        Event::RightPromptStart => wire::TerminalShellIntegrationEvent::RightPromptStart,
        Event::RightPromptEnd => wire::TerminalShellIntegrationEvent::RightPromptEnd,
    }
}
