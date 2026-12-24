use std::num::NonZeroU64;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::time::Duration;
use std::time::Instant;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

use ash_async_utils::FutureCancellationExt as _;
use serde_json::Value;

use super::ExtensionHostSupervisor;
use super::require_success;
use crate::CancelParams;
use crate::CancelReason;
use crate::ExtensionHostError;
use crate::ExtensionHostProcess;
use crate::ExtensionHostRequest;
use crate::HostRequestKind;
use crate::HostSuccess;
use crate::InvokeParams;
use crate::InvokeResult;
use crate::PendingHostRequest;

const WAIT_POLL_INTERVAL: Duration = Duration::from_millis(25);

/// One brokered provider invocation. `deadline_unix_millis` is an absolute UTC deadline.
#[derive(Clone, Debug, PartialEq)]
pub struct ExtensionInvocation {
    pub registration_id: String,
    pub operation: String,
    pub payload: Value,
    pub deadline_unix_millis: NonZeroU64,
}

impl ExtensionHostSupervisor {
    /// Binds a data-channel call to the currently activated incarnation; resource calls
    /// are never replayed into a restarted process. Cancellation remains on the returned handle.
    pub async fn begin_data_channel(
        &self,
        registration_id: &str,
        payload: Value,
        timeout: Duration,
    ) -> Result<ExtensionInvocationHandle, ExtensionHostError> {
        let deadline = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| ExtensionHostError::RequestTimedOut)?
            .as_millis()
            .checked_add(timeout.as_millis())
            .and_then(|value| u64::try_from(value).ok())
            .and_then(NonZeroU64::new)
            .ok_or(ExtensionHostError::RequestTimedOut)?;
        let snapshot = self.snapshot();
        self.begin_fenced_invoke(
            ExtensionInvocationTarget {
                registration_generation: None,
                incarnation: NonZeroU64::new(snapshot.incarnation)
                    .ok_or(ExtensionHostError::HostExited)?,
                activation_generation: NonZeroU64::new(snapshot.activation_generation)
                    .ok_or(ExtensionHostError::AuthorityDenied)?,
            },
            ExtensionInvocation {
                registration_id: registration_id.into(),
                operation: "receiveData".into(),
                payload,
                deadline_unix_millis: deadline,
            },
        )
        .await
    }

    pub async fn begin_invoke(
        &self,
        invocation: ExtensionInvocation,
    ) -> Result<ExtensionInvocationHandle, ExtensionHostError> {
        self.begin_invoke_inner(None, invocation).await
    }

    /// Starts an invocation only if the ready process still matches one advertised target.
    ///
    /// App Server uses this method to prevent a request fenced to an older snapshot from being
    /// silently replayed against a process recovered between snapshot validation and dispatch.
    pub async fn begin_fenced_invoke(
        &self,
        target: ExtensionInvocationTarget,
        invocation: ExtensionInvocation,
    ) -> Result<ExtensionInvocationHandle, ExtensionHostError> {
        self.begin_invoke_inner(Some(target), invocation).await
    }

    async fn begin_invoke_inner(
        &self,
        target: Option<ExtensionInvocationTarget>,
        invocation: ExtensionInvocation,
    ) -> Result<ExtensionInvocationHandle, ExtensionHostError> {
        self.ensure_ready().await?;

        let lease = self
            .inner
            .activation
            .acquire()
            .ok_or(ExtensionHostError::AuthorityDenied)?;
        let wait_timeout = invocation_wait_timeout(
            invocation.deadline_unix_millis,
            self.inner.limits.request_timeout,
        )?;
        let deadline = Instant::now()
            .checked_add(wait_timeout)
            .ok_or(ExtensionHostError::RequestTimedOut)?;
        let (process, incarnation, request_id, request, registration) = {
            let mut state = self
                .inner
                .state
                .lock()
                .map_err(|_| ExtensionHostError::HostExited)?;
            if state.status != super::ExtensionHostStatus::Ready
                || target.is_some_and(|target| {
                    target.incarnation.get() != state.incarnation
                        || target.activation_generation
                            != self.inner.activation.activation_generation()
                })
                || !state
                    .registrations
                    .iter()
                    .any(|item| item.registration_id == invocation.registration_id)
            {
                return Err(ExtensionHostError::RegistrationNotFound);
            }
            let registration = state
                .registrations
                .iter()
                .find(|registration| registration.registration_id == invocation.registration_id)
                .cloned()
                .ok_or(ExtensionHostError::RegistrationNotFound)?;
            if target.is_some_and(|target| match registration.kind {
                crate::RegistrationKind::SpeechProvider {
                    registration_generation,
                    ..
                } => target.registration_generation != Some(registration_generation),
                _ => target.registration_generation.is_some(),
            }) {
                return Err(ExtensionHostError::RegistrationNotFound);
            }
            let process = state
                .process
                .clone()
                .ok_or(ExtensionHostError::HostExited)?;
            let incarnation = state.incarnation;
            let context = self.context(incarnation)?;
            let request_id = context.request_id;
            let request = ExtensionHostRequest {
                context,
                request: HostRequestKind::Invoke(InvokeParams {
                    extension_id: self.inner.activation.params().extension_id.clone(),
                    registration_id: invocation.registration_id,
                    registration_generation: match registration.kind {
                        crate::RegistrationKind::SpeechProvider {
                            registration_generation,
                            ..
                        } => Some(registration_generation),
                        _ => None,
                    },
                    operation: invocation.operation,
                    payload: invocation.payload,
                    deadline_unix_millis: invocation.deadline_unix_millis.get(),
                }),
            };
            state.invocation_leases.insert(request_id, lease);
            (process, incarnation, request_id, request, registration)
        };
        let pause = super::DebugPause::start(&process);
        let pending = match process.dispatch(request) {
            Ok(pending) => pending,
            Err(error) => {
                self.release_invocation(request_id);
                return Err(error);
            }
        };
        Ok(ExtensionInvocationHandle {
            registration,
            client_cancellation: ash_async_utils::CancellationSource::new(),
            supervisor: self.clone(),
            process,
            incarnation,
            request_id: pending.request_id(),
            deadline,
            pause,
            pending: Mutex::new(Some(pending)),
            cancelled: AtomicBool::new(false),
            completed: AtomicBool::new(false),
        })
    }

    pub async fn invoke(
        &self,
        invocation: ExtensionInvocation,
    ) -> Result<InvokeResult, ExtensionHostError> {
        self.begin_invoke(invocation).await?.wait().await
    }
}

/// Exact advertised process incarnation and activation generation required for one dispatch.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ExtensionInvocationTarget {
    pub registration_generation: Option<u64>,
    pub incarnation: NonZeroU64,
    pub activation_generation: NonZeroU64,
}

/// In-flight invocation that can be cancelled from another thread while `wait` is blocked.
pub struct ExtensionInvocationHandle {
    registration: crate::RegistrationDescriptor,
    client_cancellation: ash_async_utils::CancellationSource,
    supervisor: ExtensionHostSupervisor,
    process: Arc<dyn ExtensionHostProcess>,
    incarnation: u64,
    request_id: u64,
    deadline: Instant,
    pause: super::DebugPause,
    pending: Mutex<Option<PendingHostRequest>>,
    cancelled: AtomicBool,
    completed: AtomicBool,
}

impl ExtensionInvocationHandle {
    /// The client may wait this much longer for completion. Only the supervisor
    /// charges actual stopped time, and cancellation never consumes this budget.
    pub fn debug_pause_budget(&self) -> Option<Duration> {
        self.pause.0.map(|_| super::DebugPause::LIMIT)
    }

    fn remaining(&self) -> Duration {
        (self.deadline + self.pause.elapsed(&self.process))
            .saturating_duration_since(Instant::now())
    }

    fn registration_is_current(&self) -> bool {
        self.supervisor.inner.state.lock().is_ok_and(|state| {
            state.incarnation == self.incarnation
                && state
                    .registrations
                    .iter()
                    .any(|registration| {
                        registration == &self.registration
                            // SCM callbacks publish new revisions/provider data while running.
                            // Those acknowledged snapshots do not replace the registration;
                            // its ID, capability kind and process incarnation still fence it.
                            || (registration.registration_id == self.registration.registration_id
                                && matches!(registration.kind, crate::RegistrationKind::SourceControl { .. })
                                && matches!(self.registration.kind, crate::RegistrationKind::SourceControl { .. }))
                    })
        })
    }

    pub fn request_id(&self) -> u64 {
        self.request_id
    }

    /// Stop client operations while allowing the extension to report a completed write.
    /// The caller must cancel the invocation if no result arrives within this grace period.
    pub fn cancel_client_operations(&self) -> Duration {
        self.client_cancellation.cancel();
        self.supervisor.inner.limits.cancellation_grace
    }

    pub fn cancel(&self, reason: CancelReason) -> Result<(), ExtensionHostError> {
        if self.completed.load(Ordering::Acquire) {
            return Ok(());
        }
        self.client_cancellation.cancel();
        if self.cancelled.swap(true, Ordering::AcqRel) {
            return Ok(());
        }
        let cancel = ExtensionHostRequest {
            context: self.supervisor.context(self.incarnation)?,
            request: HostRequestKind::Cancel(CancelParams {
                target_request_id: self.request_id,
                reason,
            }),
        };
        self.process.dispatch(cancel).map(|_| ())
    }

    pub async fn wait(&self) -> Result<InvokeResult, ExtensionHostError> {
        self.wait_while(|| true).await
    }

    /// Observe caller authority at the same checkpoints as registration and host authority.
    pub async fn wait_while(
        &self,
        active: impl Fn() -> bool,
    ) -> Result<InvokeResult, ExtensionHostError> {
        self.wait_with_client_async(active, |_, _, _| async {
            Err(crate::HostFailure {
                code: crate::HostErrorCode::OperationNotSupported,
                message: "this caller does not provide editor services".into(),
            })
        })
        .await
    }

    /// Forward cancellation even when the host is waiting on a nested client operation.
    /// Keep polling the same receiver so the host can finish its cancellation protocol.
    pub async fn wait_with_client_cancellable<
        F: Future<Output = Result<external_ext_protocol::ExtensionClientResult, crate::HostFailure>>,
    >(
        &self,
        cancellation: &ash_async_utils::CancellationToken,
        reason: CancelReason,
        handler: impl FnMut(
            external_ext_protocol::ExtensionClientOperation,
            ash_async_utils::CancellationToken,
            Duration,
        ) -> F,
    ) -> Result<InvokeResult, ExtensionHostError> {
        let mut pending = std::pin::pin!(self.wait_with_client_async(|| true, handler));
        match pending
            .as_mut()
            .with_cancellation(cancellation.clone())
            .await
        {
            Ok(result) => result,
            Err(_) => {
                let _ = self.cancel(reason);
                pending.await
            }
        }
    }

    /// Waits for a brokered response and awaits child services within the invocation deadline.
    pub async fn wait_with_client_async<
        F: Future<Output = Result<external_ext_protocol::ExtensionClientResult, crate::HostFailure>>,
    >(
        &self,
        active: impl Fn() -> bool,
        mut handler: impl FnMut(
            external_ext_protocol::ExtensionClientOperation,
            ash_async_utils::CancellationToken,
            Duration,
        ) -> F,
    ) -> Result<InvokeResult, ExtensionHostError> {
        let pending = self
            .pending
            .lock()
            .map_err(|_| ExtensionHostError::HostExited)?
            .take()
            .ok_or(ExtensionHostError::HostExited)?;
        let response = loop {
            if self.pause.0.is_some() && !self.supervisor.inner.activation.authority().authorizes()
            {
                let _ = self.cancel(CancelReason::AuthorityRevoked);
            } else if !active() || !self.registration_is_current() {
                let _ = self.cancel(CancelReason::Caller);
            }
            let remaining = self.remaining();
            if remaining.is_zero() || self.cancelled.load(Ordering::Acquire) {
                let reason = if self.cancelled.load(Ordering::Acquire) {
                    CancelReason::Caller
                } else {
                    CancelReason::Deadline
                };
                let _ = self.cancel(reason);
                let grace = Instant::now();
                // Drain already-sent child calls with cancellation, without executing them. Their
                // replies let the host release promises while a cooperative callback winds down.
                break loop {
                    let remaining = self
                        .supervisor
                        .inner
                        .limits
                        .cancellation_grace
                        .saturating_sub(grace.elapsed());
                    match pending.recv_next_async(remaining).await {
                        Ok(Some(crate::process::PendingMessage::Response(response))) => {
                            break Ok(Some(response));
                        }
                        Ok(Some(crate::process::PendingMessage::ClientRequest(request))) => {
                            if let Err(error) = self.process.respond_client(
                                external_ext_protocol::ExtensionClientResponse {
                                    context: request.context,
                                    call_id: request.call_id,
                                    outcome: Err(crate::HostFailure {
                                        code: crate::HostErrorCode::Cancelled,
                                        message: "parent invocation cancelled".into(),
                                    }),
                                },
                            ) {
                                break Err(error);
                            }
                        }
                        Ok(None) => break Ok(None),
                        Err(error) => break Err(error),
                    }
                    if grace.elapsed() >= self.supervisor.inner.limits.cancellation_grace {
                        break Ok(None);
                    }
                };
            }
            let poll = WAIT_POLL_INTERVAL.min(remaining);
            match pending.recv_next_async(poll).await {
                Ok(Some(crate::process::PendingMessage::Response(response))) => {
                    break Ok(Some(response));
                }
                Ok(Some(crate::process::PendingMessage::ClientRequest(request))) => {
                    let outcome = match self
                        .supervisor
                        .inner
                        .service_client_operation(
                            self.incarnation,
                            request.operation,
                            |operation| {
                                handler(
                                    operation,
                                    self.client_cancellation.token(),
                                    self.remaining(),
                                )
                            },
                        )
                        .await
                    {
                        Ok(outcome) => outcome,
                        Err(error) => break Err(error),
                    };
                    if let Err(error) = self.process.respond_client(
                        external_ext_protocol::ExtensionClientResponse {
                            context: request.context,
                            call_id: request.call_id,
                            outcome,
                        },
                    ) {
                        break Err(error);
                    }
                }
                Ok(None) => {}
                Err(error) => break Err(error),
            }
        };
        let result = match response {
            Ok(Some(response)) => require_success(Some(response), |success| {
                matches!(success, HostSuccess::Invoked(_))
            })
            .and_then(|success| match success {
                HostSuccess::Invoked(result) => Ok(result),
                _ => unreachable!(),
            }),
            Ok(None) => Err(ExtensionHostError::OutcomeIndeterminate),
            Err(error) => Err(error),
        };
        let requires_recovery = matches!(
            result,
            Err(ExtensionHostError::OutcomeIndeterminate)
                | Err(ExtensionHostError::HostExited)
                | Err(ExtensionHostError::InvalidProtocol(_))
        );
        let result = if !self.registration_is_current() {
            Err(ExtensionHostError::RegistrationNotFound)
        } else {
            result
        };
        if requires_recovery {
            let _ = self.process.terminate();
        }
        self.client_cancellation.cancel();
        self.release_lease();
        self.completed.store(true, Ordering::Release);
        if requires_recovery {
            let _ = self
                .supervisor
                .recover_failed_incarnation(self.incarnation)
                .await;
        }
        result
    }

    fn release_lease(&self) {
        self.supervisor.release_invocation(self.request_id);
    }
}

impl Drop for ExtensionInvocationHandle {
    fn drop(&mut self) {
        if !self.completed.load(Ordering::Acquire) {
            let _ = self.cancel(CancelReason::Caller);
            let _ = self.process.terminate();
            self.release_lease();
        }
    }
}

fn invocation_wait_timeout(
    deadline: NonZeroU64,
    maximum: Duration,
) -> Result<Duration, ExtensionHostError> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| ExtensionHostError::RequestTimedOut)?;
    let deadline = Duration::from_millis(deadline.get());
    if deadline <= now {
        return Err(ExtensionHostError::RequestTimedOut);
    }
    Ok(deadline.saturating_sub(now).min(maximum))
}
