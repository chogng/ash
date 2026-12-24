use super::ProfileAppServerRegistry;
use super::Target;
use super::tag_local_notification;
use crate::server::message_queue::OutboundSender;
use crate::server::request_dispatch::IncomingRequest;
use crate::server::request_dispatch::RequestDispatchHandle;
use crate::server::request_dispatch::RequestLane;
use ash_app_server_protocol::protocol::registry::ClientMethod;
use ash_app_server_protocol::protocol::registry::ServerNotificationMethod;
use ash_app_server_protocol::protocol::registry::client_method;
use ash_async_utils::CancellationSource;
use serde_json::Value;
use std::io;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;
use std::time::Instant;

const ROUTE_GRACE: Duration = Duration::from_secs(5 * 60);

const REQUEST_CAPACITY: usize = 64;
const CONTROL_CAPACITY: usize = 16;

#[derive(Default)]
struct State {
    closed: bool,
    missing_directory: bool,
    target: Option<Arc<Target>>,
    ordinary: usize,
    control: usize,
    last_use: Option<Instant>,
    owns_handles: bool,
}

impl State {
    fn next_check(&self, now: Instant) -> Duration {
        self.last_use
            .and_then(|last| ROUTE_GRACE.checked_sub(now.saturating_duration_since(last)))
            .filter(|remaining| !remaining.is_zero())
            .unwrap_or(ROUTE_GRACE)
    }

    fn idle(&self, now: Instant) -> bool {
        !self.closed
            && !self.owns_handles
            && self.ordinary == 0
            && self.control == 0
            && self
                .last_use
                .is_some_and(|last| now.saturating_duration_since(last) >= ROUTE_GRACE)
    }
}

// New methods conservatively retain the route. In particular, resource handles,
// terminals, document leases and debug sessions are tied to a connection ID.
fn replayable(method: Option<ClientMethod>) -> bool {
    matches!(
        method,
        Some(
            ClientMethod::SessionCreate
                | ClientMethod::SessionRead
                | ClientMethod::SessionRequest
                | ClientMethod::SessionActivityTitle
                | ClientMethod::SessionThreadRead
                | ClientMethod::SessionSubscribe
                | ClientMethod::SessionUnsubscribe
                | ClientMethod::SessionThreadSubscribe
                | ClientMethod::SessionThreadUnsubscribe
                | ClientMethod::SessionUsage
                | ClientMethod::SessionUsageBySession
                | ClientMethod::MessageCheckpoints
                | ClientMethod::ThreadHistoryState
                | ClientMethod::SessionDirList
                | ClientMethod::SessionEnvironmentProfileRead
                | ClientMethod::ThreadGoalGet
                | ClientMethod::ThreadGoalSet
                | ClientMethod::ThreadGoalClear
                | ClientMethod::GitWorktreeChanges
                | ClientMethod::GitChangesSummary
        )
    )
}

struct Admission {
    state: Arc<Mutex<State>>,
    lane: RequestLane,
}

impl Drop for Admission {
    fn drop(&mut self) {
        let mut state = self.state.lock().unwrap();
        state.last_use = Some(Instant::now());
        match self.lane {
            RequestLane::Control => state.control -= 1,
            _ => state.ordinary -= 1,
        }
    }
}

struct RoutedRequest {
    raw: IncomingRequest,
    admission: Admission,
    switched_session: Option<ash_protocol::SessionId>,
    deletes_session: bool,
}

/// Directory IO and initialization belong to this route task. The reader only offers bounded
/// messages; ready routes share the gateway's existing request workers and resource scheduler.
pub(super) struct LocalTarget<'scope> {
    pub(super) route_id: usize,
    input: Option<mpsc::SyncSender<RoutedRequest>>,
    state: Arc<Mutex<State>>,
    budgets: crate::server::message_queue::InputBudgets,
    cancellation: CancellationSource,
    opening: Option<thread::ScopedJoinHandle<'scope, io::Result<()>>>,
}

impl<'scope> LocalTarget<'scope> {
    pub(super) fn start<'env: 'scope>(
        scope: &'scope thread::Scope<'scope, 'env>,
        registry: Arc<ProfileAppServerRegistry>,
        profile: Target,
        root: PathBuf,
        initialize: IncomingRequest,
        ide_attachment: Arc<crate::client_host::IdeAttachment>,
        route_id: usize,
        requests: RequestDispatchHandle<'env>,
        outbound: OutboundSender,
    ) -> Self {
        let (input, incoming) =
            mpsc::sync_channel::<RoutedRequest>(REQUEST_CAPACITY + CONTROL_CAPACITY);
        let state = Arc::new(Mutex::new(State::default()));
        let opening_state = Arc::clone(&state);
        let budgets = requests.budgets();
        let cancellation = CancellationSource::new();
        let opening_cancellation = cancellation.token();
        let opening = scope.spawn(move || {
            ash_async_utils::block_on(async {
                let opened = async {
                    let server = registry
                        .open_local_session(&root, &opening_cancellation)
                        .await?;
                    let mut connection = server.product_host_connection();
                    connection.ide_attachment = ide_attachment;
                    let response = server
                        .handle_json_with_delivery(
                            &mut connection,
                            &initialize,
                            std::convert::identity,
                        )
                        .await;
                    if !serde_json::from_str::<Value>(&response)
                        .is_ok_and(|response| response.get("result").is_some())
                    {
                        server.close_connection_async(connection).await;
                        return Err(io::Error::other(response));
                    }
                    Ok(Arc::new(Target { server, connection }))
                }
                .await;
                let target = match opened {
                    Ok(target) => target,
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {
                        // Retire this route on the next lookup, but serve accepted requests until
                        // the sender closes. This also covers a send racing the failed startup.
                        opening_state.lock().unwrap().missing_directory = true;
                        for request in incoming {
                            if request.deletes_session {
                                // Local history belongs to the profile even when its workspace is gone.
                                let output = outbound.clone();
                                let admission = request.admission;
                                requests.dispatch(
                                    Arc::clone(&profile.server),
                                    &profile.connection,
                                    request.raw,
                                    move |response| {
                                        let result = output.send(response.into()).map_err(|_| {
                                            io::Error::from(io::ErrorKind::BrokenPipe)
                                        });
                                        drop(admission);
                                        result
                                    },
                                )?;
                            } else {
                                let id = serde_json::from_str::<Value>(&request.raw)
                                    .expect("gateway validated request")["id"]
                                    .clone();
                                outbound
                                    .send(super::local_request_error(id, &error).into())
                                    .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
                            }
                        }
                        return Ok(());
                    }
                    Err(error) => {
                        // Seal before draining: acceptance and startup failure cannot race past
                        // each other and leave a request without a terminal response.
                        opening_state.lock().unwrap().closed = true;
                        for request in incoming.try_iter() {
                            let id = serde_json::from_str::<Value>(&request.raw)
                                .expect("gateway validated request")["id"]
                                .clone();
                            outbound
                                .send(super::local_request_error(id, &error).into())
                                .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
                        }
                        return Ok(());
                    }
                };
                {
                    let mut state = opening_state.lock().unwrap();
                    if state.closed {
                        drop(state);
                        target
                            .server
                            .close_connection_async(target.connection.clone())
                            .await;
                        return Ok(());
                    }
                    state.target = Some(Arc::clone(&target));
                }
                let notifications = target.server.connection_notifications(&target.connection);
                let notification_output = outbound.clone();
                scope.spawn(move || {
                    while notifications.wait() {
                        for notification in notifications.drain_payloads() {
                            // The profile route already forwards this profile-wide event.
                            if notification["method"]
                                == ServerNotificationMethod::ConfigChanged.as_str()
                            {
                                continue;
                            }
                            if notification_output
                                .send(tag_local_notification(notification, route_id).into())
                                .is_err()
                            {
                                return;
                            }
                        }
                    }
                });
                loop {
                    let timeout = opening_state.lock().unwrap().next_check(Instant::now());
                    let request = match incoming.recv_timeout(timeout) {
                        Ok(request) => request,
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                        Err(mpsc::RecvTimeoutError::Timeout) => {
                            if !opening_state.lock().unwrap().idle(Instant::now())
                                || target.server.active_terminal_count() != 0
                                || !matches!(target.server.queue_needs_host().await, Ok(false))
                                || !target
                                    .server
                                    .updates
                                    .can_release_route(target.connection.connection_id)
                            {
                                continue;
                            }
                            // Admission and retirement linearize on this lock. A lookup that
                            // raced the idle checks refreshes last_use before dispatch.
                            let mut state = opening_state.lock().unwrap();
                            if !state.idle(Instant::now()) {
                                continue;
                            }
                            state.closed = true;
                            state.target.take();
                            drop(state);
                            target
                                .server
                                .close_connection_async(target.connection.clone())
                                .await;
                            break;
                        }
                    };
                    if opening_state.lock().unwrap().closed {
                        break;
                    }
                    let output = outbound.clone();
                    let RoutedRequest {
                        raw,
                        admission,
                        switched_session,
                        ..
                    } = request;
                    let retirement = switched_session.map(|session| {
                        (
                            Arc::clone(&registry),
                            Arc::clone(&target.server),
                            Arc::clone(&profile.server),
                            session,
                        )
                    });
                    requests.dispatch_with_completion(
                        Arc::clone(&target.server),
                        &target.connection,
                        raw,
                        async move |response: &str| {
                            if let Some((registry, server, profile, session)) = retirement
                                && serde_json::from_str::<Value>(response)
                                    .is_ok_and(|value| value.get("result").is_some())
                            {
                                if let Ok(thread) = ash_protocol::ThreadId::new(session.as_str()) {
                                    let _ =
                                    profile.threads().with_execution_target(&thread, |target| {
                                        if target.is_none()
                                            && let Err(error) =
                                                profile.bind_session_runtime(&session)
                                        {
                                            log::warn!(
                                                "Cannot bind the workspace-free Session: {error}"
                                            );
                                        }
                                    }).await;
                                }
                                registry
                                    .release_previous_session_directories(&session, &server)
                                    .await;
                                // Clearing is sent to the outgoing directory. The runtime checks
                                // the committed route before releasing anything.
                                server.release_switched_session_directory(&session).await;
                            }
                        },
                        move |response| {
                            let result = output
                                .send(super::tag_route_response(response, route_id).into())
                                .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe));
                            drop(admission);
                            result
                        },
                    )?;
                }
                Ok(())
            })
        });
        Self {
            route_id,
            input: Some(input),
            state,
            budgets,
            opening: Some(opening),
            cancellation,
        }
    }

    pub(super) fn is_closed(&self) -> bool {
        self.state.lock().unwrap().closed
    }

    pub(super) fn touch(&self) -> bool {
        let mut state = self.state.lock().unwrap();
        state.last_use = Some(Instant::now());
        !state.closed && !state.missing_directory
    }

    pub(super) fn send(&self, mut raw: IncomingRequest, request: &Value) -> io::Result<()> {
        let lane = RequestLane::for_message(
            request["method"]
                .as_str()
                .expect("gateway validated method"),
            &request["params"],
        );
        let mut state = self.state.lock().unwrap();
        if state.closed {
            return Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "Local directory route closed",
            ));
        }
        let (count, capacity) = match lane {
            RequestLane::Control => (&mut state.control, CONTROL_CAPACITY),
            _ => (&mut state.ordinary, REQUEST_CAPACITY),
        };
        if *count == capacity {
            return Err(io::Error::new(
                io::ErrorKind::WouldBlock,
                "Local directory request capacity exhausted",
            ));
        }
        raw.retain(&self.budgets, lane).map_err(|()| {
            io::Error::new(
                io::ErrorKind::WouldBlock,
                "Local directory request byte capacity exhausted",
            )
        })?;
        *count += 1;
        state.owns_handles |= !replayable(request["method"].as_str().and_then(client_method));
        let session_operation = if request["method"] == "session/request" {
            request["params"]["request"]["type"].as_str()
        } else {
            None
        };
        let switched_session = if matches!(
            session_operation,
            Some("bindDirectory" | "changeDirectory" | "clearDirectory")
        ) {
            request["params"]["sessionId"]
                .as_str()
                .and_then(|id| ash_protocol::SessionId::new(id).ok())
        } else {
            None
        };
        let routed = RoutedRequest {
            raw,
            switched_session,
            deletes_session: session_operation == Some("delete"),
            admission: Admission {
                state: Arc::clone(&self.state),
                lane,
            },
        };
        // Capacity counts requests through response delivery, including startup and resource
        // waits. The channel therefore has room whenever admission succeeds.
        let sent = self
            .input
            .as_ref()
            .expect("open route owns sender")
            .try_send(routed);
        drop(state);
        sent.map_err(|error| io::Error::new(io::ErrorKind::BrokenPipe, error))
    }

    pub(super) fn host_response(&self, response: Value) -> io::Result<()> {
        let target = self.state.lock().unwrap().target.clone().ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidData,
                "Host response before directory initialization",
            )
        })?;
        target
            .server
            .handle_product_host_response(&target.connection, response)
    }

    pub(super) fn close(&mut self) {
        self.cancellation.cancel();
        let target = {
            let mut state = self.state.lock().unwrap();
            state.closed = true;
            state.target.clone()
        };
        if let Some(target) = target {
            target.server.cancel_connection_requests(&target.connection);
        }
        self.input.take();
    }

    pub(super) fn join(&mut self) -> io::Result<()> {
        self.opening
            .take()
            .expect("route joined once")
            .join()
            .map_err(|_| io::Error::other("Local directory route panicked"))?
    }

    pub(super) fn dispose(self) {
        if let Some(target) = self.state.lock().unwrap().target.take() {
            target.server.close_connection(target.connection.clone());
        }
    }
}

#[cfg(test)]
#[path = "local_tests.rs"]
mod tests;
