use super::desktop_capabilities;
use super::desktop_capabilities::MediaExecutable;
use super::notification_queue::NotificationQueue;
use ash_app_server_protocol::protocol::call::CallConnection;
use ash_app_server_protocol::protocol::call::CallControl;
use ash_app_server_protocol::protocol::call::CallDeployment;
use ash_app_server_protocol::protocol::call::CallStartParams;
use ash_app_server_protocol::protocol::call::CallStatus;
use ash_http_client::HttpClientConfig;
use ash_http_client::OutboundNetworkPolicy;
use ash_http_client::OutboundNetworkSnapshot;
use ash_http_client::ProxyPolicy;
use ash_http_client::ReqwestHttpClient;
use call::CallClient;
use call::LocalDeployment;
use call::MemberCredential;
use call::ServicePaths;
use futures::FutureExt;
use futures::future::BoxFuture;
use futures::future::Shared;
use livekit_client::AudioPublication;
use livekit_client::MediaRoom;
use sha2::Digest;
use sha2::Sha256;
use std::collections::BTreeMap;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::Weak;
use std::time::Duration;
use tokio::sync::mpsc;
use tokio::sync::oneshot;
use tokio::task::AbortHandle;
use tokio::task::JoinHandle;
use tokio_util::task::AbortOnDropHandle;
use voice_host::AudioConfig;
use voice_host::AudioHost;
use voice_host::Direction;
use voice_host::Processing;
use voice_host::SampleRate;

pub(super) type Failure = String;
type Reply = oneshot::Sender<Result<CallStatus, Failure>>;

pub(super) struct Session {
    pub media: PathBuf,
    pub meeting: Option<super::meeting::MeetingTask>,
    pub client: CallClient,
    pub state: Arc<Mutex<CallStatus>>,
    pub screens: Arc<Mutex<livekit_client::ScreenTracks>>,
    fingerprint: [u8; 32],
    commands: mpsc::Sender<(Option<CallControl>, Reply)>,
    worker: CallWorker,
}

/// A stop receipt and a disconnect can both wait on the same device teardown.
#[derive(Clone)]
struct CallWorker {
    handle: AbortHandle,
    finished: Shared<BoxFuture<'static, ()>>,
}

impl From<JoinHandle<()>> for CallWorker {
    fn from(task: JoinHandle<()>) -> Self {
        let handle = task.abort_handle();
        let finished = async move {
            if let Err(error) = task.await
                && !error.is_cancelled()
            {
                log::error!("Call worker failed: {error}");
            }
        }
        .boxed()
        .shared();
        Self { handle, finished }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        // A dropped JoinHandle detaches its task. Session ownership must also retire capture.
        self.worker.handle.abort();
    }
}

pub(super) struct Calls {
    executor: tokio::runtime::Handle,
    pub sessions: Mutex<BTreeMap<(u64, String), Session>>,
    local: tokio::sync::Mutex<Weak<LocalDeployment>>,
    pub(super) network_policy: OutboundNetworkPolicy,
}

impl Calls {
    pub fn has_active_audio(&self) -> bool {
        self.sessions.lock().is_ok_and(|sessions| {
            sessions
                .values()
                .any(|session| !session.worker.handle.is_finished())
        })
    }

    pub(super) fn new(
        network_policy: OutboundNetworkPolicy,
        executor: tokio::runtime::Handle,
    ) -> Self {
        Self {
            executor,
            sessions: Mutex::default(),
            local: tokio::sync::Mutex::default(),
            network_policy,
        }
    }

    pub(super) fn executor(&self) -> &tokio::runtime::Handle {
        &self.executor
    }

    pub async fn start(
        &self,
        owner: u64,
        params: CallStartParams,
        home: &Path,
        notifications: NotificationQueue,
    ) -> Result<CallStatus, Failure> {
        for id in [&params.resource_id, &params.operation_id, &params.device_id] {
            if id.is_empty()
                || id.len() > 128
                || !id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
            {
                return Err("Invalid call identity".into());
            }
        }
        let fingerprint: [u8; 32] =
            Sha256::digest(serde_json::to_vec(&params).map_err(|_| "Invalid call request")?).into();
        {
            let mut sessions = self.sessions.lock().map_err(|_| "Call state unavailable")?;
            if let Some(session) = sessions.get(&(owner, params.resource_id.clone())) {
                if session.fingerprint != fingerprint {
                    return Err("Call request conflicts with an existing operation".into());
                }
                return session
                    .state
                    .lock()
                    .map(|state| state.clone())
                    .map_err(|_| "Call state unavailable".into());
            }
            sessions.retain(|(connection, _), session| {
                *connection != owner || !session.worker.handle.is_finished()
            });
            if sessions.keys().any(|(connection, _)| *connection == owner) {
                return Err("This window already owns a call".into());
            }
        }
        if let CallDeployment::Server { url, .. } | CallDeployment::Invitation { url, .. } =
            &params.deployment
        {
            self.network_policy
                .check_url(url)
                .map_err(|error| error.to_string())?;
        }
        let media = desktop_capabilities::media_executable(
            home,
            self.network_policy.clone(),
            MediaExecutable::LiveKit,
        )
        .await?;
        let audio_path = desktop_capabilities::media_executable(
            home,
            self.network_policy.clone(),
            MediaExecutable::AudioHost,
        )
        .await?;
        let local = if matches!(params.deployment, CallDeployment::Local) {
            let mut slot = self.local.lock().await;
            let deployment = if let Some(deployment) = slot.upgrade() {
                deployment
            } else {
                let deployment = Arc::new(
                    LocalDeployment::start(
                        &ServicePaths {
                            media: LocalDeployment::livekit_server(
                                home,
                                &ReqwestHttpClient::with_network(
                                    desktop_capabilities::media_download_network(
                                        self.network_policy.clone(),
                                    )?,
                                )
                                .map_err(|error| error.to_string())?,
                            )
                            .await
                            .map_err(|error| error.to_string())?,
                            collaboration: executable(
                                "ASH_COLLABORATION_SERVER_PATH",
                                "ash-collab-server",
                            )?,
                        },
                        &home.join("calls.sqlite3"),
                    )
                    .map_err(|e| e.to_string())?,
                );
                *slot = Arc::downgrade(&deployment);
                deployment
            };
            Some(deployment)
        } else {
            let url = match &params.deployment {
                CallDeployment::Server { url, .. } | CallDeployment::Invitation { url, .. } => {
                    url.trim_end_matches('/')
                }
                CallDeployment::Local => unreachable!(),
            };
            self.local
                .lock()
                .await
                .upgrade()
                .filter(|deployment| deployment.url() == url)
        };
        let url = match &params.deployment {
            CallDeployment::Local => local.as_ref().expect("local deployment").url().to_owned(),
            CallDeployment::Server { url, .. } | CallDeployment::Invitation { url, .. } => {
                url.clone()
            }
        };
        self.network_policy
            .check_url(&url)
            .map_err(|error| error.to_string())?;
        let credential = match &params.deployment {
            CallDeployment::Invitation { credential, .. } => {
                MemberCredential::parse(credential.clone()).map_err(|e| e.to_string())?
            }
            _ => MemberCredential::generate(),
        };
        let config = if local.is_some() {
            HttpClientConfig::default().with_proxy_policy(ProxyPolicy::Direct)
        } else {
            HttpClientConfig::default()
        };
        let network = OutboundNetworkSnapshot::with_policy(config, self.network_policy.clone())
            .map_err(|_| "Call transport unavailable")?;
        let http: Arc<dyn ash_http_client::HttpClient> = Arc::new(
            ReqwestHttpClient::with_network(network).map_err(|_| "Call transport unavailable")?,
        );
        let client = CallClient::new(&url, credential, http).map_err(|e| e.to_string())?;
        match &params.deployment {
            CallDeployment::Local => {
                client
                    .create(
                        local.as_ref().expect("local deployment").administrator(),
                        &params.operation_id,
                    )
                    .await
                    .map_err(|e| e.to_string())?;
            }
            CallDeployment::Server { administrator, .. } => {
                client
                    .create(administrator, &params.operation_id)
                    .await
                    .map_err(|e| e.to_string())?;
            }
            CallDeployment::Invitation { .. } => {}
        }
        let joined = client
            .join(&params.device_id)
            .await
            .map_err(|e| e.to_string())?;
        self.network_policy
            .check_url(&joined.server_url)
            .map_err(|error| error.to_string())?;
        let policy = self.network_policy.clone();
        let video = livekit_client::protocol::VideoOptions {
            h264: params.screen_h264.unwrap_or(false),
            binary: params.screen_binary.unwrap_or(false),
        };
        let opened = async {
            let connect = async {
                tokio::time::timeout(Duration::from_secs(20), async {
                    let room = MediaRoom::connect_with_video(
                        &media,
                        &joined.server_url,
                        &joined.participant_token,
                        if joined.microphone {
                            AudioPublication::Microphone
                        } else {
                            AudioPublication::SubscribeOnly
                        },
                        video,
                    )
                    .await
                    .map_err(|e| e.to_string())?;
                    if joined.microphone {
                        room.mute().await.map_err(|e| e.to_string())?;
                    }
                    let mut audio = AudioHost::spawn(&audio_path)
                        .await
                        .map_err(|e| e.to_string())?;
                    audio
                        .start(audio_config(Direction::Playback))
                        .await
                        .map_err(|e| e.to_string())?;
                    Ok::<_, Failure>((room, audio))
                })
                .await
                .map_err(|_| "Opening audio devices timed out".to_owned())
                .and_then(|result| result)
            };
            tokio::select! {
                result = connect => result,
                () = policy.wait_until_denied(&url) => Err("Call target blocked by network policy".into()),
                () = policy.wait_until_denied(&joined.server_url) => Err("Media target blocked by network policy".into()),
            }
        }.await;
        let opened = opened.and_then(|connected| {
            self.network_policy
                .check_url(&url)
                .map_err(|error| error.to_string())?;
            self.network_policy
                .check_url(&joined.server_url)
                .map_err(|error| error.to_string())?;
            Ok(connected)
        });
        let (room, audio) = match opened {
            Ok(opened) => opened,
            Err(error) => {
                if !matches!(params.deployment, CallDeployment::Invitation { .. }) {
                    let operation = MemberCredential::generate();
                    let cleanup = match client.read().await {
                        Ok(snapshot) => client.end(operation.expose(), snapshot.revision).await,
                        Err(error) => Err(error),
                    };
                    if let Err(cleanup) = cleanup {
                        return Err(format!(
                            "{error}; closing the created room also failed: {cleanup}"
                        ));
                    }
                }
                return Err(error);
            }
        };
        let status = CallStatus {
            resource_id: params.resource_id.clone(),
            sequence: 0,
            connection: CallConnection::Connecting,
            call: joined.call,
            member_id: joined.member.id,
            participants: Vec::new(),
            muted: true,
            deafened: false,
            microphone_allowed: joined.microphone,
            screen_sharing: false,
            error: None,
        };
        let state = Arc::new(Mutex::new(status.clone()));
        let screens = Arc::new(Mutex::new(livekit_client::ScreenTracks::default()));
        screens
            .lock()
            .map_err(|_| "Screen state unavailable")?
            .channel = room.screen_channel().cloned();
        let worker_screens = screens.clone();
        let (commands, receiver) = mpsc::channel(16);
        let worker_state = state.clone();
        let worker_client = client.clone();
        let worker_policy = self.network_policy.clone();
        let room_policy = worker_policy.clone();
        let worker_url = url.clone();
        let media_url = joined.server_url.clone();
        let policy_commands = commands.clone();
        let worker_media = media.clone();
        let worker_media_lease = ash_package_store::acquire_package_lease_for_executable(&media)
            .map_err(|error| error.to_string())?;
        let worker = self.executor.spawn(async move {
            let _local = local;
            let _policy_guard = AbortOnDropHandle::new(tokio::spawn(async move {
                tokio::select! {
                    () = worker_policy.wait_until_denied(&worker_url) => {},
                    () = worker_policy.wait_until_denied(&media_url) => {},
                }
                let (reply, _) = oneshot::channel();
                let _ = policy_commands.send((None, reply)).await;
            }));
            call::SessionRuntime {
                media: Box::new(super::call_adapters::Room::new(room, worker_screens, room_policy, worker_media, worker_media_lease, video)),
                devices: Box::new(super::call_adapters::Devices::new(audio)),
                status,
                changed: Arc::new(move |status| {
                    if let Ok(mut state) = worker_state.lock() { *state = status.clone(); }
                    notifications.push(super::update_broker::notification(ash_app_server_protocol::protocol::registry::ServerNotificationMethod::CallChanged, status));
                }),
                client: worker_client,
                device: params.device_id,
            }.run(receiver).await;
        });
        let opened = state.lock().map_err(|_| "Call state unavailable")?.clone();
        self.sessions
            .lock()
            .map_err(|_| "Call state unavailable")?
            .insert(
                (owner, params.resource_id),
                Session {
                    meeting: None,
                    media,
                    client,
                    fingerprint,
                    state,
                    screens,
                    commands,
                    worker: worker.into(),
                },
            );
        Ok(opened)
    }

    pub async fn control(
        &self,
        owner: u64,
        resource: &str,
        control: Option<CallControl>,
    ) -> Result<CallStatus, Failure> {
        self.send_control(owner, resource, control)
            .await
            .map(|(status, _)| status)
    }

    async fn send_control(
        &self,
        owner: u64,
        resource: &str,
        control: Option<CallControl>,
    ) -> Result<(CallStatus, CallWorker), Failure> {
        let (commands, state, worker) = {
            let sessions = self.sessions.lock().map_err(|_| "Call state unavailable")?;
            let session = sessions
                .get(&(owner, resource.into()))
                .ok_or("Call not found")?;
            (
                session.commands.clone(),
                session.state.clone(),
                session.worker.clone(),
            )
        };
        async {
            let (reply, received) = oneshot::channel();
            let stopping = control.is_none();
            if commands.send((control, reply)).await.is_err() {
                if !stopping {
                    return Err("Call has ended".into());
                }
                return state
                    .lock()
                    .map(|state| state.clone())
                    .map_err(|_| "Call state unavailable".into());
            }
            tokio::time::timeout(Duration::from_secs(30), received)
                .await
                .map_err(|_| "Call control timed out")?
                .map_err(|_| "Call stopped before control completed")?
        }
        .await
        .map(|status| (status, worker))
    }

    /// A control receipt precedes device/room disposal. Voice replacement must wait
    /// for this specific Call worker before acquiring the microphone for its next epoch.
    pub(super) async fn stop_and_wait(&self, owner: u64, resource: &str) -> Result<(), Failure> {
        let (_, worker) = self.send_control(owner, resource, None).await?;
        async {
            tokio::time::timeout(Duration::from_secs(30), worker.finished)
                .await
                .map_err(|_| "Call device cleanup is still pending".into())
        }
        .await
    }

    /// Retires local capture on disconnect without depending on remote room authority.
    pub async fn close(&self, owner: u64) {
        let workers: Vec<_> = match self.sessions.lock() {
            Ok(sessions) => sessions
                .iter()
                .filter(|((id, _), _)| *id == owner)
                .map(|(key, session)| {
                    (
                        key.clone(),
                        session.commands.clone(),
                        session.worker.clone(),
                    )
                })
                .collect(),
            Err(_) => return,
        };
        if workers.is_empty() {
            return;
        }
        // Keep records visible to microphone arbitration until their workers have disposed
        // the devices. Never hold the registry lock while waiting for media cleanup.
        futures::future::join_all(workers.iter().map(|(key, commands, worker)| async move {
            let stop = async {
                let (reply, _) = oneshot::channel();
                // Other senders (including the policy watcher) can outlive the UI.
                // Explicit leave preempts pending room/device operations in the pump.
                let _ = commands.send((None, reply)).await;
                worker.finished.clone().await;
            };
            if tokio::time::timeout(Duration::from_secs(30), stop)
                .await
                .is_err()
            {
                log::error!("Call {} cleanup timed out; cancelling its worker", key.1);
                worker.handle.abort();
                // Aborting is only a request. Wait for adapter drops to retire capture.
                worker.finished.clone().await;
            }
        }))
        .await;
        if let Ok(mut sessions) = self.sessions.lock() {
            for (key, _, worker) in workers {
                // An ended session may already have been replaced while this close was pending.
                if sessions
                    .get(&key)
                    .is_some_and(|session| session.worker.handle.id() == worker.handle.id())
                {
                    sessions.remove(&key);
                }
            }
        }
    }
}

fn executable(variable: &str, name: &str) -> Result<PathBuf, Failure> {
    let path = if let Some(path) = std::env::var_os(variable) {
        PathBuf::from(path)
    } else {
        std::env::current_exe()
            .map_err(|_| "Cannot locate product executables")?
            .parent()
            .ok_or("Cannot locate product directory")?
            .join(format!("{name}{}", std::env::consts::EXE_SUFFIX))
    };
    path.canonicalize()
        .map_err(|_| format!("Required executable is missing: {name}"))
}

fn audio_config(direction: Direction) -> AudioConfig {
    AudioConfig {
        rate: SampleRate::Hz48000,
        direction,
        processing: Processing::Speech,
    }
}

#[cfg(test)]
#[path = "call_runtime_tests.rs"]
mod tests;
