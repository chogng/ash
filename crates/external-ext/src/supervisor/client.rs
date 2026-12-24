use std::sync::Arc;
use std::time::Duration;
use tokio::task::JoinHandle;
use tokio::task::JoinSet;

use ash_async_utils::CancellationSource;
use ash_async_utils::CancellationToken;
use external_ext_protocol::ExtensionBackgroundClientResponse;
use external_ext_protocol::ExtensionClientOperation;
use external_ext_protocol::ExtensionClientResult;

use crate::ExtensionActivationSpec;
use crate::ExtensionHostError;
use crate::ExtensionHostProcess;
use crate::HostErrorCode;
use crate::HostEventContext;
use crate::HostFailure;

/// The trusted product caller binds its window and extension identity before activation.
/// Implementations must observe cancellation and the supplied timeout, including during startup.
/// Each call holds a fresh live authority lease; this handler never selects a window from child data.
pub type ExtensionBackgroundClientHandler = dyn Fn(
        HostEventContext,
        ExtensionClientOperation,
        CancellationToken,
        Duration,
    )
        -> std::pin::Pin<Box<dyn Future<Output = Result<ExtensionClientResult, HostFailure>> + Send>>
    + Send
    + Sync;

pub(super) struct BackgroundClientWorker {
    cancellation: CancellationSource,
    task: Option<JoinHandle<()>>,
}

impl BackgroundClientWorker {
    pub(super) fn start(
        process: Arc<dyn ExtensionHostProcess>,
        activation: ExtensionActivationSpec,
        handler: Arc<ExtensionBackgroundClientHandler>,
        timeout: Duration,
    ) -> Self {
        let cancellation = CancellationSource::new();
        let source = cancellation.clone();
        let token = source.token();
        let task = tokio::spawn(async move {
            let ready = process.background_ready();
            let mut calls = JoinSet::new();
            let mut failed = false;
            while !token.is_cancelled() && !process.has_exited() {
                // The process already limits queued plus outstanding requests. Run calls
                // independently so a provider may answer its own nested editor requests.
                for request in process.drain_background_client_requests() {
                    let process = process.clone();
                    let activation = activation.clone();
                    let handler = handler.clone();
                    let token = token.clone();
                    calls.spawn(async move {
                        let outcome = match activation.acquire() {
                            Some(_lease) if !token.is_cancelled() => {
                                handler(request.context, request.operation, token.clone(), timeout)
                                    .await
                            }
                            _ => Err(HostFailure {
                                code: HostErrorCode::Cancelled,
                                message: "extension activation is no longer authorized".into(),
                            }),
                        };
                        if !token.is_cancelled() {
                            let _ = process.respond_background_client(
                                ExtensionBackgroundClientResponse {
                                    context: request.context,
                                    call_id: request.call_id,
                                    outcome,
                                },
                            );
                        }
                    });
                }
                tokio::select! {
                    _=token.cancelled()=>break,
                    _=ready.notified()=>{},
                    Some(result)=calls.join_next(),if !calls.is_empty()=>{
                        if result.is_err(){failed=true;break;}
                    }
                }
            }
            source.cancel();
            while let Some(result) = calls.join_next().await {
                failed |= result.is_err();
            }
            if failed {
                let _ = ash_async_utils::runtime::blocking(|| process.terminate());
            }
        });
        Self {
            cancellation,
            task: Some(task),
        }
    }
    pub(super) async fn shutdown(mut self) {
        self.cancellation.cancel();
        if let Some(task) = self.task.take() {
            let _ = task.await;
        }
    }
}
impl Drop for BackgroundClientWorker {
    fn drop(&mut self) {
        self.cancellation.cancel();
    }
}

enum StatusBarUpdate {
    SourceControl {
        registration_id: String,
        revision: u64,
        providers: Vec<serde_json::Value>,
    },
    Unchanged,
    Rejected,
    Replace {
        registration_id: String,
        revision: u64,
        entries: Vec<external_ext_protocol::ExtensionStatusBarEntry>,
    },
}

impl super::SupervisorInner {
    pub(super) async fn service_client_operation<
        F: Future<Output = Result<ExtensionClientResult, HostFailure>>,
    >(
        &self,
        incarnation: u64,
        operation: ExtensionClientOperation,
        handler: impl FnOnce(ExtensionClientOperation) -> F,
    ) -> Result<Result<ExtensionClientResult, HostFailure>, ExtensionHostError> {
        let status_update = match self.prepare_client_operation(incarnation, &operation)? {
            Ok(update) => update,
            Err(failure) => return Ok(Err(failure)),
        };
        let outcome = handler(operation).await;
        self.acknowledge_client_operation(incarnation, status_update, &outcome)?;
        Ok(outcome)
    }

    fn prepare_client_operation(
        &self,
        incarnation: u64,
        operation: &ExtensionClientOperation,
    ) -> Result<Result<StatusBarUpdate, HostFailure>, ExtensionHostError> {
        {
            let state = self
                .state
                .lock()
                .map_err(|_| ExtensionHostError::HostExited)?;
            if state.incarnation != incarnation
                || !matches!(
                    state.status,
                    super::ExtensionHostStatus::Starting | super::ExtensionHostStatus::Ready
                )
            {
                return Ok(Err(HostFailure {
                    code: HostErrorCode::Cancelled,
                    message: "extension incarnation is no longer active".into(),
                }));
            }
            // Both invocation and background requests require the same live resolver registration.
            if matches!(
                operation,
                ExtensionClientOperation::OpenRemoteConnection { .. }
            ) && !state.registrations.iter().any(|registration| {
                matches!(
                    registration.kind,
                    external_ext_protocol::RegistrationKind::RemoteAuthorityResolver { .. }
                        | external_ext_protocol::RegistrationKind::RemoteConnectionResolver { .. }
                )
            }) {
                return Ok(Err(HostFailure {
                    code: HostErrorCode::PermissionDenied,
                    message:
                        "Remote connection requests require an active Remote resolver registration"
                            .into(),
                }));
            }
        }
        let status_update = match operation {
            ExtensionClientOperation::ScmUpdate {
                registration_id,
                revision,
                providers,
            } => {
                let state = self
                    .state
                    .lock()
                    .map_err(|_| ExtensionHostError::HostExited)?;
                if state.registrations.iter().any(|registration| {
                    registration.registration_id == *registration_id
                        && matches!(
                            registration.kind,
                            external_ext_protocol::RegistrationKind::SourceControl { .. }
                        )
                }) {
                    StatusBarUpdate::SourceControl {
                        registration_id: registration_id.clone(),
                        revision: *revision,
                        providers: providers.clone(),
                    }
                } else {
                    StatusBarUpdate::Rejected
                }
            }
            external_ext_protocol::ExtensionClientOperation::SetStatusBarEntries {
                registration_id,
                revision,
                entries,
            } => {
                let state = self
                    .state
                    .lock()
                    .map_err(|_| ExtensionHostError::HostExited)?;
                let valid = state.incarnation == incarnation
                    && state.registrations.iter().any(|registration| {
                        registration.registration_id == *registration_id
                            && matches!(
                                registration.kind,
                                external_ext_protocol::RegistrationKind::StatusBar { .. }
                            )
                    });
                if valid {
                    StatusBarUpdate::Replace {
                        registration_id: registration_id.clone(),
                        revision: *revision,
                        entries: entries.clone(),
                    }
                } else {
                    StatusBarUpdate::Rejected
                }
            }
            _ => StatusBarUpdate::Unchanged,
        };
        if matches!(status_update, StatusBarUpdate::Rejected) {
            return Ok(Err(HostFailure {
                code: HostErrorCode::RegistrationNotFound,
                message: "status bar registration is not owned by this incarnation".into(),
            }));
        }
        Ok(Ok(status_update))
    }

    fn acknowledge_client_operation(
        &self,
        incarnation: u64,
        status_update: StatusBarUpdate,
        outcome: &Result<ExtensionClientResult, HostFailure>,
    ) -> Result<(), ExtensionHostError> {
        if let StatusBarUpdate::SourceControl {
            registration_id,
            revision,
            providers,
        } = &status_update
        {
            if matches!(outcome, Ok(ExtensionClientResult::Done)) {
                let mut state = self
                    .state
                    .lock()
                    .map_err(|_| ExtensionHostError::HostExited)?;
                if state.incarnation == incarnation
                    && let Some(registration) = state
                        .registrations
                        .iter_mut()
                        .find(|registration| registration.registration_id == *registration_id)
                    && let external_ext_protocol::RegistrationKind::SourceControl {
                        revision: previous,
                        providers: current,
                    } = &mut registration.kind
                    && revision > previous
                {
                    *previous = *revision;
                    *current = providers.clone();
                }
            }
            return Ok(());
        }
        // Retain only the latest acknowledged UI value for reconnects. Concurrent older
        // callbacks cannot restore a hidden entry or keep a history of command arguments.
        if matches!(
            outcome,
            Ok(external_ext_protocol::ExtensionClientResult::Done)
        ) && let StatusBarUpdate::Replace {
            registration_id,
            revision,
            entries,
        } = status_update
        {
            let mut state = self
                .state
                .lock()
                .map_err(|_| ExtensionHostError::HostExited)?;
            if state.incarnation == incarnation
                && let Some(registration) = state
                    .registrations
                    .iter_mut()
                    .find(|registration| registration.registration_id == registration_id)
                && let external_ext_protocol::RegistrationKind::StatusBar {
                    revision: previous,
                    entries: current,
                } = &mut registration.kind
                && revision > *previous
            {
                *previous = revision;
                *current = entries;
            }
        }
        Ok(())
    }
}

pub(super) async fn service_background_operation<
    F: Future<Output = Result<ExtensionClientResult, HostFailure>>,
>(
    supervisor: &std::sync::Weak<super::SupervisorInner>,
    incarnation: u64,
    operation: ExtensionClientOperation,
    handler: impl FnOnce(ExtensionClientOperation) -> F,
) -> Result<ExtensionClientResult, HostFailure> {
    let retired = || HostFailure {
        code: HostErrorCode::Cancelled,
        message: "extension supervisor retired".into(),
    };
    let inner = supervisor.upgrade().ok_or_else(retired)?;
    let update = inner
        .prepare_client_operation(incarnation, &operation)
        .map_err(|_| retired())??;
    // A call waiting on editor IO cannot retain the owner that must cancel and join that call.
    drop(inner);
    let outcome = handler(operation).await;
    if let Some(inner) = supervisor.upgrade() {
        inner
            .acknowledge_client_operation(incarnation, update, &outcome)
            .map_err(|_| retired())?;
    }
    outcome
}
