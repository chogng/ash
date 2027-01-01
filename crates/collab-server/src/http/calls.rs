use super::CollaborationServerError;
use super::HttpRequest;
use super::HttpRuntime;
use call::CallError;
use call::CallRole;
use call::CallSnapshot;
use call::CallStore;
use call::MediaState;
use call::MemberCredential;
use livekit_api::MediaPermissions;
use livekit_api::MediaService;
use serde::Deserialize;
use serde_json::Value;
use serde_json::json;
use std::net::TcpStream;
use std::path::Path;
use std::sync::Arc;
use std::sync::Mutex;

pub(super) struct CallRuntime {
    store: CallStore,
    service: Arc<MediaService>,
    // A room operation and its durable completion cannot race another room operation.
    operations: Mutex<std::collections::HashMap<String, std::sync::Weak<tokio::sync::Mutex<()>>>>,
}

impl CallRuntime {
    pub(super) async fn open(
        path: &Path,
        service: Arc<MediaService>,
    ) -> Result<Self, CollaborationServerError> {
        let store = CallStore::open(path)
            .await
            .map_err(|e| CollaborationServerError::storage(e.to_string()))?;

        let runtime = Self {
            store,
            service,
            operations: Mutex::new(std::collections::HashMap::new()),
        };
        // Pending calls reject join until recovery completes their durable
        // operation; a media outage must not prevent the service from starting.
        Ok(runtime)
    }

    fn operation_lock(&self, key: &str) -> Result<Arc<tokio::sync::Mutex<()>>, Failure> {
        let mut locks = self.operations.lock().map_err(|_| CallError::Storage)?;
        locks.retain(|_, value| value.strong_count() > 0);
        if let Some(lock) = locks.get(key).and_then(std::sync::Weak::upgrade) {
            return Ok(lock);
        }
        let lock = Arc::new(tokio::sync::Mutex::new(()));
        locks.insert(key.to_owned(), Arc::downgrade(&lock));
        Ok(lock)
    }

    async fn recover(&self, updates: &super::UpdateSignal) -> Result<(), Failure> {
        self.store.refresh_channels().await?;
        for pending in self.store.pending_media().await? {
            let lock = self.operation_lock(&pending.id)?;
            // A foreground operation owns its own completion. Never hold up
            // recovery of other rooms while it is making an administrative request.
            let Ok(_operation) = lock.try_lock() else {
                continue;
            };
            // The scan precedes the lock. Reload to avoid replaying a rotation
            // that a foreground request has already completed.
            let Some(current) = self
                .store
                .pending_media()
                .await?
                .into_iter()
                .find(|call| call.id == pending.id)
            else {
                continue;
            };
            if self.reconcile(current).await.is_ok() {
                updates.notify();
            }
        }
        Ok(())
    }

    async fn reconcile(&self, snapshot: CallSnapshot) -> Result<CallSnapshot, Failure> {
        match &snapshot.media_state {
            MediaState::Preparing => self.service.create_room(&snapshot.media_room).await?,
            MediaState::Rotating { previous_room } => {
                self.service.delete_room(previous_room).await?;
                self.service.create_room(&snapshot.media_room).await?;
            }
            MediaState::Closing => self.service.delete_room(&snapshot.media_room).await?,
            MediaState::Ready | MediaState::Closed => return Ok(snapshot),
        }
        self.store
            .media_completed(&snapshot.id, snapshot.revision)
            .await
            .map_err(Failure::from)
    }

    pub(super) async fn open_channel(
        &self,
        credential: &str,
    ) -> Result<(), ash_collab::channels::ChannelError> {
        use ash_collab::channels::ChannelError;
        let map = |error| match error {
            CallError::Denied => ChannelError::Denied,
            _ => ChannelError::Transport,
        };
        let credential = MemberCredential::parse(credential.into()).map_err(map)?;
        let snapshot = self.store.open_channel(&credential).await.map_err(map)?;
        let lock = self
            .operation_lock(&snapshot.id)
            .map_err(|_| ChannelError::Storage)?;
        let _operation = lock.lock().await;
        self.reconcile(self.store.read(&credential).await.map_err(map)?)
            .await
            .map_err(|_| ChannelError::Transport)?;
        Ok(())
    }
}

pub(super) struct Recovery {
    stop: std::sync::mpsc::Sender<()>,
    worker: Option<std::thread::JoinHandle<()>>,
}

impl Recovery {
    pub(super) fn start(host: &Arc<HttpRuntime>) -> Result<Self, CollaborationServerError> {
        let (stop, stopped) = std::sync::mpsc::channel();
        let host = Arc::downgrade(host);
        let worker = std::thread::Builder::new()
            .name("call-recovery".into())
            .spawn(move || {
                while matches!(
                    stopped.recv_timeout(std::time::Duration::from_secs(1)),
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout)
                ) {
                    let Some(host) = host.upgrade() else { break };
                    if let Some(calls) = &host.calls {
                        // Failures remain durable and are retried on the next pass.
                        let _ = host.executor.block_on(calls.recover(&host.updates));
                    }
                }
            })
            .map_err(CollaborationServerError::http)?;
        Ok(Self {
            stop,
            worker: Some(worker),
        })
    }
}

impl Drop for Recovery {
    fn drop(&mut self) {
        let _ = self.stop.send(());
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Create {
    operation_id: String,
    owner_credential: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Invite {
    operation_id: String,
    revision: u64,
    member_credential: String,
    role: CallRole,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Remove {
    operation_id: String,
    revision: u64,
    member_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct End {
    operation_id: String,
    revision: u64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Join {
    device_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Device {
    operation_id: String,
    revision: u64,
    device_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Role {
    operation_id: String,
    revision: u64,
    member_id: String,
    role: CallRole,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Document {
    operation_id: String,
    revision: u64,
    change: call::CallDocumentChange,
}

enum Failure {
    Domain(CallError),
    Media,
}
impl From<CallError> for Failure {
    fn from(value: CallError) -> Self {
        Self::Domain(value)
    }
}
impl From<livekit_api::ServiceError> for Failure {
    fn from(_: livekit_api::ServiceError) -> Self {
        Self::Media
    }
}

pub(super) async fn handle(
    stream: &mut TcpStream,
    host: &HttpRuntime,
    request: &HttpRequest,
    path: &str,
) -> Result<(), CollaborationServerError> {
    let Some(runtime) = &host.calls else {
        return super::write_json(
            stream,
            host,
            request,
            503,
            "Service Unavailable",
            &json!({"error":{"code":"mediaUnavailable","message":"No media deployment is configured"}}),
        );
    };
    match dispatch(runtime, host, request, path).await {
        Ok(result) => super::write_json(stream, host, request, 200, "OK", &result),
        Err(error) => {
            let (status, reason, code) = match error {
                Failure::Domain(CallError::Invalid) => (400, "Bad Request", "invalidInput"),
                Failure::Domain(CallError::Denied) => (403, "Forbidden", "accessDenied"),
                Failure::Domain(CallError::Conflict) => (409, "Conflict", "revisionConflict"),
                Failure::Domain(CallError::NotReady) => (409, "Conflict", "mediaNotReady"),
                Failure::Domain(CallError::Storage) => {
                    (500, "Internal Server Error", "storageFailure")
                }
                Failure::Domain(CallError::Transport | CallError::Deployment) => {
                    (503, "Service Unavailable", "mediaUnavailable")
                }
                Failure::Media => (503, "Service Unavailable", "mediaUnavailable"),
            };
            super::write_json(
                stream,
                host,
                request,
                status,
                reason,
                &json!({"error":{"code":code,"message":"Call operation did not complete"}}),
            )
        }
    }
}

async fn dispatch(
    runtime: &CallRuntime,
    host: &HttpRuntime,
    request: &HttpRequest,
    path: &str,
) -> Result<Value, Failure> {
    let token = super::bearer_token(request).ok_or(CallError::Denied)?;
    let creating = path == "/v1/calls/create" && request.method == "POST";
    let credential = if creating {
        if !super::authorized(request, host.options.bearer_token()) {
            return Err(CallError::Denied.into());
        }
        let params: Create = decode(request)?;
        MemberCredential::parse(params.owner_credential)?
    } else {
        MemberCredential::parse(token.into()).map_err(|_| CallError::Denied)?
    };
    let key = if creating {
        runtime
            .store
            .create(&credential, &decode::<Create>(request)?.operation_id)
            .await?
            .id
    } else {
        runtime.store.read(&credential).await?.id
    };
    if request.method == "GET" && path == "/v1/calls/watch" {
        let (_, query) = super::split_target(&request.target);
        let revision = query
            .and_then(|query| super::query_safe_integer(query, "afterRevision"))
            .ok_or(CallError::Invalid)?;
        let started = std::time::Instant::now();
        loop {
            let generation = host.updates.current();
            let snapshot = runtime.store.read(&credential).await?;
            if snapshot.revision != revision || started.elapsed() >= super::POLL_TIMEOUT {
                return serde_json::to_value(snapshot).map_err(|_| CallError::Storage.into());
            }
            host.updates
                .wait_for_change(generation, super::EXTERNAL_HOST_RECHECK);
        }
    }
    let lock = runtime.operation_lock(&key)?;
    let _operation = lock.lock().await;
    let snapshot = match (request.method.as_str(), path) {
        ("POST", "/v1/calls/create") => {
            runtime
                .store
                .create(&credential, &decode::<Create>(request)?.operation_id)
                .await?
        }
        ("GET", "/v1/calls/read") => runtime.store.read(&credential).await?,
        ("POST", "/v1/calls/invite") => {
            let params: Invite = decode(request)?;
            runtime
                .store
                .invite(
                    &credential,
                    &params.operation_id,
                    params.revision,
                    &MemberCredential::parse(params.member_credential)?,
                    params.role,
                )
                .await?
        }
        ("POST", "/v1/calls/documents") => {
            let params: Document = decode(request)?;
            runtime
                .store
                .update_document(
                    &credential,
                    &params.operation_id,
                    params.revision,
                    &params.change,
                )
                .await?
        }
        ("POST", "/v1/calls/remove") => {
            let params: Remove = decode(request)?;
            runtime
                .store
                .remove_member(
                    &credential,
                    &params.operation_id,
                    params.revision,
                    &params.member_id,
                )
                .await?
        }
        ("POST", "/v1/calls/end") => {
            let params: End = decode(request)?;
            runtime
                .store
                .end(&credential, &params.operation_id, params.revision)
                .await?
        }
        ("POST", "/v1/calls/role") => {
            let params: Role = decode(request)?;
            runtime
                .store
                .set_role(
                    &credential,
                    &params.operation_id,
                    params.revision,
                    &params.member_id,
                    params.role,
                )
                .await?
        }
        ("POST", "/v1/calls/join") => {
            let grant = runtime
                .store
                .join(&credential, &decode::<Join>(request)?.device_id)
                .await?;
            let ticket = runtime.service.issue_join_named(
                &grant.call.media_room,
                &grant.participant_id,
                grant.member.name.as_deref(),
                MediaPermissions {
                    microphone: grant.microphone,
                    screen: grant.member.role.can_share_screen(),
                    subscribe: true,
                },
            )?;
            return Ok(
                json!({"call":grant.call,"member":grant.member,"microphone":grant.microphone,"participantId":ticket.participant_id,"serverUrl":ticket.server_url,"participantToken":ticket.token(),"expiresAt":ticket.expires_at}),
            );
        }
        ("POST", "/v1/calls/device") => {
            let params: Device = decode(request)?;
            runtime
                .store
                .select_device(
                    &credential,
                    &params.operation_id,
                    params.revision,
                    &params.device_id,
                )
                .await?
        }
        _ => return Err(CallError::Invalid.into()),
    };
    let snapshot = runtime.reconcile(snapshot).await?;
    host.updates.notify();
    serde_json::to_value(snapshot).map_err(|_| CallError::Storage.into())
}

fn decode<T: serde::de::DeserializeOwned>(request: &HttpRequest) -> Result<T, Failure> {
    if request.body.len() > 16 * 1024 {
        return Err(CallError::Invalid.into());
    }
    super::decode_json(request).ok_or(CallError::Invalid.into())
}

#[cfg(test)]
#[path = "calls_tests.rs"]
mod tests;
