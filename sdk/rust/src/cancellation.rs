use event_listener::Event;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

use crate::CancelReason;
use crate::ExtensionError;
use crate::HostErrorCode;

/// Cooperative cancellation and the host's absolute deadline for one invocation.
///
/// Waiting callbacks remain cancellable while the SDK's input loop handles host control requests.
/// This token never claims that a side effect has been undone; a callback decides its terminal outcome.
#[derive(Clone)]
pub struct CancellationToken {
    pub(crate) context: external_ext_protocol::RequestContext,
    state: Arc<State>,
    deadline: SystemTime,
}

struct State {
    reason: Mutex<Option<CancelReason>>,
    changed: Event,
}

impl CancellationToken {
    pub(crate) fn new(
        deadline_unix_millis: u64,
        context: external_ext_protocol::RequestContext,
    ) -> Result<Self, ExtensionError> {
        // Wire timestamps span u64, but the platform's SystemTime range can be smaller.
        let deadline = UNIX_EPOCH
            .checked_add(Duration::from_millis(deadline_unix_millis))
            .ok_or_else(|| {
                ExtensionError::invalid_request("invocation deadline is outside the platform range")
            })?;
        Ok(Self {
            context,
            state: Arc::new(State {
                reason: Mutex::new(None),
                changed: Event::new(),
            }),
            deadline,
        })
    }

    pub fn is_cancellation_requested(&self) -> bool {
        self.reason().is_some()
    }

    pub fn check_cancelled(&self) -> Result<(), ExtensionError> {
        match self.reason() {
            Some(CancelReason::Deadline) => Err(ExtensionError::new(
                HostErrorCode::DeadlineExceeded,
                "invocation deadline exceeded",
            )),
            Some(
                CancelReason::Caller | CancelReason::AuthorityRevoked | CancelReason::Shutdown,
            ) => Err(ExtensionError::new(
                HostErrorCode::Cancelled,
                "invocation cancelled",
            )),
            None => Ok(()),
        }
    }

    /// Waits for caller cancellation or the host deadline, then returns its typed error.
    pub fn wait_for_cancellation(&self) -> ExtensionError {
        async_io::block_on(self.cancelled())
    }

    /// Resolves when the host cancels the invocation or its deadline expires.
    pub async fn cancelled(&self) -> ExtensionError {
        loop {
            // Register before checking state so cancellation cannot be lost.
            let mut changed = std::pin::pin!(self.state.changed.listen());
            if let Err(error) = self.check_cancelled() {
                return error;
            }
            let remaining = self
                .deadline
                .duration_since(SystemTime::now())
                .unwrap_or_default();
            let mut timer = std::pin::pin!(async_io::Timer::after(remaining));
            std::future::poll_fn(|cx| {
                if changed.as_mut().poll(cx).is_ready() {
                    return std::task::Poll::Ready(());
                }
                timer.as_mut().poll(cx).map(|_| ())
            })
            .await;
        }
    }

    pub(crate) fn cancel(&self, reason: CancelReason) {
        let mut current = self
            .state
            .reason
            .lock()
            .expect("cancellation state is not poisoned");
        if current.is_none() {
            *current = Some(reason);
        }
        drop(current);
        self.state.changed.notify(usize::MAX);
    }

    fn reason(&self) -> Option<CancelReason> {
        let reason = *self
            .state
            .reason
            .lock()
            .expect("cancellation state is not poisoned");
        reason.or_else(|| (SystemTime::now() >= self.deadline).then_some(CancelReason::Deadline))
    }
}
