use super::request_dispatch::OutgoingMessage;
use ash_app_server_transport::DEFAULT_MAX_MESSAGE_BYTES;
use std::io;
use std::io::Write;
use std::sync::Arc;
use std::sync::Condvar;
use std::sync::Mutex;
use std::sync::OnceLock;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;
use std::sync::mpsc;

const CONTROL_BYTES: usize = 16 * 1024 * 1024;

pub(super) fn serialized_value_bytes(value: &serde_json::Value) -> usize {
    struct Counter(usize);
    impl Write for Counter {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.0 += bytes.len();
            Ok(bytes.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    let mut counter = Counter(0);
    serde_json::to_writer(&mut counter, value).expect("JSON value serializes");
    counter.0
}

/// Nonblocking capacity for retained input, notifications, requests and connections.
/// A lease owns only a count. The queue or task receiving it publishes the data.
#[derive(Clone, Debug)]
pub(crate) struct MessageBudget(Arc<AtomicUsize>);

#[derive(Debug)]
pub(crate) struct MessageBytes {
    budget: MessageBudget,
    bytes: usize,
}

impl MessageBudget {
    pub(crate) fn new(limit: usize) -> Self {
        Self(Arc::new(AtomicUsize::new(limit)))
    }

    pub(crate) fn try_reserve(&self, bytes: usize) -> Option<MessageBytes> {
        self.0
            .try_update(Ordering::Relaxed, Ordering::Relaxed, |remaining| {
                remaining.checked_sub(bytes)
            })
            .ok()?;
        Some(MessageBytes {
            budget: self.clone(),
            bytes,
        })
    }
}

impl Drop for MessageBytes {
    fn drop(&mut self) {
        self.budget.0.fetch_add(self.bytes, Ordering::Relaxed);
    }
}

/// Process-wide input and request ceilings are shared by every connection and directory.
/// Separate control capacity remains available when ordinary requests are saturated.
pub(crate) struct HostInputBudgets {
    pub(crate) ordinary: MessageBudget,
    pub(crate) control: MessageBudget,
    pub(crate) requests: MessageBudget,
    pub(crate) control_requests: MessageBudget,
    pub(crate) network_requests: MessageBudget,
    pub(crate) connections: MessageBudget,
}

impl HostInputBudgets {
    pub(super) fn shared() -> Arc<Self> {
        static HOST: OnceLock<Arc<HostInputBudgets>> = OnceLock::new();
        Arc::clone(HOST.get_or_init(|| Arc::new(Self::default())))
    }
}

impl Default for HostInputBudgets {
    fn default() -> Self {
        Self {
            ordinary: MessageBudget::new(DEFAULT_MAX_MESSAGE_BYTES),
            control: MessageBudget::new(CONTROL_BYTES),
            requests: MessageBudget::new(256),
            control_requests: MessageBudget::new(64),
            network_requests: MessageBudget::new(32),
            connections: MessageBudget::new(64),
        }
    }
}

#[derive(Clone)]
pub(crate) struct InputBudgets {
    pub(crate) ordinary: MessageBudget,
    pub(crate) control: MessageBudget,
    pub(crate) host_replies: MessageBudget,
    pub(crate) host: Arc<HostInputBudgets>,
}

impl Default for InputBudgets {
    fn default() -> Self {
        Self {
            ordinary: MessageBudget::new(DEFAULT_MAX_MESSAGE_BYTES),
            control: MessageBudget::new(CONTROL_BYTES),
            host_replies: MessageBudget::new(DEFAULT_MAX_MESSAGE_BYTES),
            host: HostInputBudgets::shared(),
        }
    }
}

// Outbound producers can wait for capacity or writer shutdown. Keep their
// condition variable and async wakeups off the connection's admission path.
#[derive(Debug)]
struct BudgetState {
    used: usize,
    closed: bool,
}

#[derive(Debug)]
struct BudgetInner {
    limit: usize,
    state: Mutex<BudgetState>,
    changed: Condvar,
    available: tokio::sync::Notify,
}

#[derive(Clone, Debug)]
struct OutboundBudget(Arc<BudgetInner>);

#[derive(Debug)]
pub(super) struct OutboundBytes {
    budget: OutboundBudget,
    bytes: usize,
}

impl Drop for OutboundBytes {
    fn drop(&mut self) {
        let mut state = self.budget.0.state.lock().unwrap();
        state.used -= self.bytes;
        drop(state);
        self.budget.0.changed.notify_all();
        self.budget.0.available.notify_waiters();
    }
}

impl OutboundBudget {
    fn new(limit: usize) -> Self {
        Self(Arc::new(BudgetInner {
            limit,
            state: Mutex::new(BudgetState {
                used: 0,
                closed: false,
            }),
            changed: Condvar::new(),
            available: tokio::sync::Notify::new(),
        }))
    }

    fn try_reserve(&self, bytes: usize) -> Option<OutboundBytes> {
        let mut state = self.0.state.lock().unwrap();
        if state.closed || bytes > self.0.limit - state.used {
            return None;
        }
        state.used += bytes;
        Some(OutboundBytes {
            budget: self.clone(),
            bytes,
        })
    }

    fn reserve(&self, bytes: usize) -> io::Result<OutboundBytes> {
        if bytes > self.0.limit {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Message exceeds outbound byte capacity",
            ));
        }
        let mut state = self.0.state.lock().unwrap();
        while !state.closed && bytes > self.0.limit - state.used {
            state = self.0.changed.wait(state).unwrap();
        }
        if state.closed {
            return Err(io::Error::from(io::ErrorKind::BrokenPipe));
        }
        state.used += bytes;
        Ok(OutboundBytes {
            budget: self.clone(),
            bytes,
        })
    }

    fn close(&self) {
        self.0.state.lock().unwrap().closed = true;
        self.0.changed.notify_all();
        self.0.available.notify_waiters();
    }
}

#[derive(Clone)]
pub(crate) struct OutboundSender {
    sender: mpsc::SyncSender<OutgoingMessage>,
    budget: OutboundBudget,
}

pub(crate) struct OutboundReceiver {
    receiver: mpsc::Receiver<OutgoingMessage>,
    budget: OutboundBudget,
}

/// All outputs for one connection share a byte ceiling, including the frame being written.
/// Preserve the largest valid editor frame; several large frames must wait for the writer.
pub(crate) fn outbound_queue(capacity: usize) -> (OutboundSender, OutboundReceiver) {
    let budget = OutboundBudget::new(DEFAULT_MAX_MESSAGE_BYTES);
    let (sender, receiver) = mpsc::sync_channel(capacity);
    (
        OutboundSender {
            sender,
            budget: budget.clone(),
        },
        OutboundReceiver { receiver, budget },
    )
}

impl OutboundSender {
    pub(crate) async fn send_response(&self, mut message: OutgoingMessage) -> io::Result<()> {
        let bytes = message.raw.len();
        if bytes > self.budget.0.limit {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Message exceeds outbound byte capacity",
            ));
        }
        loop {
            // Register before checking either limit so a dequeue or close cannot be missed.
            let available = self.budget.0.available.notified();
            if message.bytes.is_none() {
                message.bytes = self.budget.try_reserve(bytes);
                if message.bytes.is_none() {
                    if self.budget.0.state.lock().unwrap().closed {
                        return Err(io::ErrorKind::BrokenPipe.into());
                    }
                    available.await;
                    continue;
                }
            }
            match self.sender.try_send(message) {
                Ok(()) => return Ok(()),
                Err(mpsc::TrySendError::Disconnected(_)) => {
                    return Err(io::ErrorKind::BrokenPipe.into());
                }
                Err(mpsc::TrySendError::Full(pending)) => message = pending,
            }
            available.await;
        }
    }

    // Native transport threads have no async context.

    pub(crate) fn send(&self, mut message: OutgoingMessage) -> io::Result<()> {
        message.bytes = Some(self.budget.reserve(message.raw.len())?);
        self.sender
            .send(message)
            .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))
    }
}

impl OutboundReceiver {
    pub(crate) fn recv(&self) -> Result<OutgoingMessage, mpsc::RecvError> {
        let message = self.receiver.recv()?;
        self.budget.0.available.notify_waiters();
        Ok(message)
    }
    pub(crate) fn recv_timeout(
        &self,
        timeout: std::time::Duration,
    ) -> Result<OutgoingMessage, mpsc::RecvTimeoutError> {
        let message = self.receiver.recv_timeout(timeout)?;
        self.budget.0.available.notify_waiters();
        Ok(message)
    }
}

impl Drop for OutboundReceiver {
    fn drop(&mut self) {
        // A failed socket writer must wake producers waiting for bytes before its owner joins.
        self.budget.close();
    }
}

#[cfg(test)]
#[path = "message_queue_tests.rs"]
mod tests;
