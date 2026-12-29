mod restart;

use ash_async_utils::CancellationToken;
use ash_async_utils::FutureCancellationExt;
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::OnceLock;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;
use std::time::Duration;
use std::time::Instant;

use crate::AppServer;
use crate::AppServerOptions;
use crate::LocalProductServicesConfig;
use crate::LocalProfileRuntime;
use crate::open_app_server;

use ash_app_server_daemon::ConnectionOptions;
use ash_app_server_daemon::GrantSource;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_remote::RemoteDirPath;
use ash_remote::RemoteProfile;
use ash_remote::SshHost;
use ash_remote::SshTarget;
use ash_remote_profile_store::RemoteConnectionProfileStore;

const MAX_PRODUCT_SERVICES_IDENTITY_BYTES: u64 = 1024 * 1024;
const DIRECTORY_SWEEP: Duration = Duration::from_secs(60);
const DIRECTORY_IDLE_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const IDLE_DIRECTORY_CACHE_CAPACITY: usize = 4;
static DIRECTORY_ACCESS_SEQUENCE: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
struct DirRuntimeKey {
    dir_root: Option<PathBuf>,
    dir_grant_source: GrantSource,
    product_services_identity: Option<[u8; 32]>,
}

#[derive(Default)]
struct DirRuntime {
    server: OnceLock<Arc<AppServer>>,
    opening: Mutex<DirectoryOpening>,
    last_used: AtomicU64,
    idle_since: Mutex<Option<Instant>>,
}

#[derive(Default)]
enum DirectoryOpening {
    #[default]
    Idle,
    Running {
        waiters: BTreeMap<u64, tokio::sync::oneshot::Sender<io::Result<Arc<AppServer>>>>,
    },
}

enum DirectoryWaiter {
    Queued(tokio::sync::oneshot::Sender<io::Result<Arc<AppServer>>>),
    Registered { directory: Arc<DirRuntime>, id: u64 },
    Released,
}

struct DirectoryAdmission {
    count: Arc<AtomicUsize>,
    waiter: Arc<Mutex<DirectoryWaiter>>,
}

impl Drop for DirectoryAdmission {
    fn drop(&mut self) {
        let waiter =
            std::mem::replace(&mut *self.waiter.lock().unwrap(), DirectoryWaiter::Released);
        // Release the registration lock before acquiring the directory lock. Admission
        // takes them in the opposite order, so dropping a wait cannot deadlock startup.
        if let DirectoryWaiter::Registered { directory, id } = waiter
            && let DirectoryOpening::Running { waiters } = &mut *directory.opening.lock().unwrap()
        {
            waiters.remove(&id);
        }
        self.count.fetch_sub(1, Ordering::AcqRel);
    }
}

pub(crate) struct ProfileAppServerRegistry {
    // Finish admitted opens before releasing directory services and the profile runtime.
    startup: DirectoryStartup,
    adapters: crate::HostAdapters,
    host: ConnectionOptions,
    profile_runtime: Arc<LocalProfileRuntime>,
    servers: Arc<Mutex<BTreeMap<DirRuntimeKey, Arc<DirRuntime>>>>,
}

impl ProfileAppServerRegistry {
    #[cfg(test)]
    pub(crate) async fn open(
        host: ConnectionOptions,
        adapters: crate::HostAdapters,
    ) -> Result<Self, String> {
        Self::open_with_terminal_host(
            crate::host_runtime::HostRuntime::current().map_err(|error| error.to_string())?,
            host,
            adapters,
            None,
            build_info::BuildInfo::new(None, None),
        )
        .await
    }

    pub(super) async fn shutdown(&self) {
        let worker = self.startup.worker.lock().unwrap().take();
        if let Some(worker) = worker {
            worker.shutdown().await;
        }
        let servers = std::mem::take(&mut *self.servers.lock().unwrap());
        for directory in servers.into_values() {
            if let Some(server) = directory.server.get() {
                server.shutdown().await;
            }
        }
    }

    /// Release directory capabilities after the connection's routes have closed.
    #[cfg(windows)]
    pub(super) async fn retire_disconnected(&self) {
        if let Err(error) = prune_idle_directories(&self.servers, 0).await {
            log::warn!("managed directory retirement failed: {error}");
        }
    }

    #[cfg(test)]
    pub(super) async fn open_with_terminal_host(
        runtime: crate::host_runtime::HostRuntime,
        host: ConnectionOptions,
        adapters: crate::HostAdapters,
        terminal_host: Option<PathBuf>,
        build_info: build_info::BuildInfo,
    ) -> Result<Self, String> {
        Self::open_with_terminal_host_and_history(
            runtime,
            host,
            adapters,
            terminal_host,
            build_info,
            None,
        )
        .await
    }

    pub(super) async fn open_with_terminal_host_and_history(
        runtime: crate::host_runtime::HostRuntime,
        host: ConnectionOptions,
        adapters: crate::HostAdapters,
        terminal_host: Option<PathBuf>,
        build_info: build_info::BuildInfo,
        verified_history: Option<Arc<ash_state::SqliteThreadStore>>,
    ) -> Result<Self, String> {
        if let Some(path) = host.product_services() {
            LocalProductServicesConfig::load(path, host.profile_root())
                .map_err(|error| error.to_string())?;
        }
        let mut profile_runtime = LocalProfileRuntime::open_on_with_history(
            host.profile_root().to_owned(),
            runtime,
            verified_history,
        )
        .await
        .map_err(|error| error.to_string())?;
        if let Some(exporter) = crate::trace::from_environment()? {
            profile_runtime = profile_runtime.with_trace_exporter(exporter);
        }
        profile_runtime.terminal_host = terminal_host;
        profile_runtime.build_info = build_info;
        let profile_runtime = Arc::new(profile_runtime);
        let servers = Arc::new(Mutex::new(BTreeMap::new()));
        let startup = DirectoryStartup::start(
            host.clone(),
            Arc::clone(&profile_runtime),
            Arc::clone(&servers),
            adapters,
        );
        Ok(Self {
            adapters,
            host,
            profile_runtime,
            servers,
            startup,
        })
    }

    pub(crate) async fn server_for(
        &self,
        prelude: ConnectionOptions,
    ) -> Result<Arc<AppServer>, String> {
        self.open_directory(prelude).await.map_err(io_error)
    }

    /// A Web listener owns its directory set; it must never mutate the cached Desktop runtime.
    pub(crate) async fn open_web_workspace(
        &self,
        options: &ConnectionOptions,
    ) -> Result<Arc<AppServer>, String> {
        open_server_with_profile_runtime(
            options,
            Arc::clone(&self.profile_runtime),
            self.adapters,
            DirectoryRuntimeScope::WebSession,
        )
        .await
        .map(AppServer::into_shared)
    }

    pub(crate) async fn open_native_web_workspace(
        &self,
        options: &ConnectionOptions,
        grant: ash_file_access::Grant,
        authority_revision: ash_config::ConfigRevision,
    ) -> Result<Arc<AppServer>, String> {
        open_server_with_profile_runtime(
            options,
            Arc::clone(&self.profile_runtime),
            self.adapters,
            DirectoryRuntimeScope::ApprovedWeb {
                grant,
                authority_revision,
            },
        )
        .await
        .map(AppServer::into_shared)
    }

    fn local_options(&self, root: &Path) -> ConnectionOptions {
        ConnectionOptions::new(
            self.host.profile_root(),
            Some(root.to_path_buf()),
            GrantSource::UserConfig,
            self.host.product_services().map(Path::to_path_buf),
        )
    }

    pub(crate) async fn open_local_session(
        &self,
        root: &Path,
        cancellation: &CancellationToken,
    ) -> io::Result<Arc<AppServer>> {
        self.open_session_host(Some(root), cancellation).await
    }

    pub(super) async fn open_session_host(
        &self,
        root: Option<&Path>,
        cancellation: &CancellationToken,
    ) -> io::Result<Arc<AppServer>> {
        cancellation
            .check()
            .map_err(|_| io::Error::other("Directory connection closed"))?;
        let options = match root {
            Some(root) => self.local_options(root),
            None => ConnectionOptions::new(
                self.host.profile_root(),
                None,
                GrantSource::UserConfig,
                self.host.product_services().map(Path::to_path_buf),
            ),
        };
        self.open_directory(options)
            .with_cancellation(cancellation.clone())
            .await
            .map_err(|_| io::Error::other("Directory connection closed"))?
    }

    async fn open_directory(&self, options: ConnectionOptions) -> io::Result<Arc<AppServer>> {
        self.startup
            .waiters
            .try_update(Ordering::AcqRel, Ordering::Acquire, |count| {
                (count < 64).then_some(count + 1)
            })
            .map_err(|_| io::Error::other("Directory startup waiter capacity exhausted"))?;
        let (response, received) = tokio::sync::oneshot::channel();
        let waiter = Arc::new(Mutex::new(DirectoryWaiter::Queued(response)));
        let _admission = DirectoryAdmission {
            count: Arc::clone(&self.startup.waiters),
            waiter: Arc::clone(&waiter),
        };
        self.startup
            .input
            .try_send(DirectoryRequest {
                options,
                waiter,
                id: self.startup.next_waiter_id.fetch_add(1, Ordering::Relaxed),
            })
            .map_err(|_| io::Error::other("Directory startup capacity exhausted"))?;
        received
            .await
            .map_err(|_| io::Error::other("Directory startup worker closed"))?
    }

    /// Find an already-authorized local runtime without interpreting the visible Workspace.
    /// Discovery does not open arbitrary paths or grant access; the routed endpoint authorizes
    /// again, including after a grant is revoked between discovery and the file operation.
    pub(crate) async fn file_execution_target(
        &self,
        path: &Path,
    ) -> Result<Option<ash_protocol::SessionExecutionTarget>, String> {
        let servers = self
            .servers
            .lock()
            .map_err(|_| "local App Server dir registry lock poisoned".to_string())?
            .iter()
            .filter_map(|(key, runtime)| {
                runtime
                    .server
                    .get()
                    .map(|server| (key.dir_root.clone(), Arc::clone(server)))
            })
            .collect::<Vec<_>>();
        // Prefer the narrowest authorized directory, just as fs/resolvePath does within one
        // runtime. Keep registry order for equal roots so selection cannot change the route.
        let mut selected = None;
        for (root, server) in servers {
            if let Ok(directory) = server.resolve_file_path(path).await {
                let depth = directory.root.components().count();
                if selected.as_ref().is_none_or(|(best, _)| depth > *best) {
                    selected = Some((depth, root));
                }
            }
        }
        Ok(selected
            .and_then(|(_, root)| root)
            .map(|root| ash_protocol::SessionExecutionTarget::Local { root }))
    }

    pub(crate) async fn local_session(
        &self,
        session_id: &SessionId,
    ) -> Result<Option<ash_protocol::Session>, String> {
        self.profile_runtime.local_session(session_id).await
    }

    pub(super) async fn release_previous_session_directories(
        &self,
        session_id: &SessionId,
        target: &Arc<AppServer>,
    ) {
        let servers = self
            .servers
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .values()
            .filter_map(|runtime| runtime.server.get().cloned())
            .filter(|server| !Arc::ptr_eq(server, target))
            .collect::<Vec<_>>();
        for server in servers {
            server.release_switched_session_directory(session_id).await;
        }
    }

    pub(crate) async fn local_thread_session(
        &self,
        thread_id: &ThreadId,
    ) -> Result<Option<ash_protocol::Session>, String> {
        self.profile_runtime.local_thread_session(thread_id).await
    }

    pub(crate) async fn remote_profiles(
        &self,
    ) -> Result<Vec<super::gateway::RemoteEndpoint>, String> {
        let imported = self.profile_runtime.imported_history_hosts().await?;
        let mut profiles: Vec<super::gateway::RemoteEndpoint> =
            RemoteConnectionProfileStore::from_profile_root(self.host.profile_root())
                .connections()
                .map(|records| {
                    records
                        .into_iter()
                        .map(|record| record.active_profile())
                        .filter(|profile| {
                            !imported
                                .iter()
                                .any(|host| host == profile.target().host().as_str())
                        })
                        .map(super::gateway::RemoteEndpoint::Ssh)
                        .collect()
                })
                .map_err(|error| error.to_string())?;
        for target in self.profile_runtime.session_runtimes.targets() {
            profiles.push(self.remote_endpoint(&target)?);
        }
        Ok(profiles)
    }

    pub(crate) fn remote_endpoint(
        &self,
        target: &ash_protocol::SessionExecutionTarget,
    ) -> Result<super::gateway::RemoteEndpoint, String> {
        match target {
            ash_protocol::SessionExecutionTarget::Ssh { host, root } => self
                .remote_profile(host, root)
                .map(super::gateway::RemoteEndpoint::Ssh),
            ash_protocol::SessionExecutionTarget::Provider {
                provider_id,
                workspace,
                root,
            } => {
                let executable = self.profile_runtime.session_runtimes.executable(target)?;
                Ok(super::gateway::RemoteEndpoint::Provider {
                    key: super::gateway::RemoteKey::Provider {
                        provider_id: provider_id.clone(),
                        workspace: workspace.clone(),
                        root: root.clone(),
                    },
                    executable,
                    authority: self.profile_runtime.session_runtimes.clone(),
                    generation: self.profile_runtime.session_runtimes.generation(),
                    admission: super::gateway::ProviderConnectionAdmission::Admitted,
                })
            }
            ash_protocol::SessionExecutionTarget::Local { .. } => {
                Err("local target is not a remote endpoint".into())
            }
        }
    }

    pub(crate) fn admit_session_creation(
        &self,
        target: &ash_protocol::SessionExecutionTarget,
    ) -> Result<(), String> {
        if matches!(
            target,
            ash_protocol::SessionExecutionTarget::Provider { .. }
        ) && !self
            .profile_runtime
            .session_runtimes
            .targets()
            .contains(target)
        {
            return Err("Session creation requires a prepared Provider workspace".into());
        }
        Ok(())
    }

    pub(crate) fn remote_profile(&self, host: &str, root: &str) -> Result<RemoteProfile, String> {
        let target = SshTarget::new(
            SshHost::parse(host).map_err(|error| error.to_string())?,
            RemoteDirPath::parse(root).map_err(|error| error.to_string())?,
        );
        RemoteConnectionProfileStore::from_profile_root(self.host.profile_root())
            .connection(&target)
            .map_err(|error| error.to_string())?
            .map(|record| record.active_profile())
            .ok_or_else(|| format!("SSH runtime is not configured for {host}:{root}"))
    }

    pub(crate) fn active_terminal_count(&self) -> usize {
        self.ready_servers()
            .map(|servers| {
                servers
                    .iter()
                    .map(|server| server.active_terminal_count())
                    .sum()
            })
            .unwrap_or(1)
    }

    pub(crate) fn start_queue(self: &Arc<Self>) -> Result<queue::QueueRuntime, String> {
        queue::QueueRuntime::start(
            self.profile_runtime.executor(),
            self.profile_runtime
                .queue_store()
                .map_err(|error| error.to_string())?,
            self.clone(),
        )
        .map_err(|error| error.to_string())
    }

    pub(crate) async fn queue_needs_host(&self) -> Result<bool, String> {
        if self
            .profile_runtime
            .queue_store()
            .map_err(|error| error.to_string())?
            .needs_host()
            .await
            .map_err(|error| error.to_string())?
        {
            return Ok(true);
        }
        for server in self.ready_servers()? {
            if server.queue_needs_host().await? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn ready_servers(&self) -> Result<Vec<Arc<AppServer>>, String> {
        Ok(self
            .servers
            .lock()
            .map_err(|_| "local App Server dir registry lock poisoned".to_string())?
            .values()
            .filter_map(|runtime| runtime.server.get().map(Arc::clone))
            .collect())
    }

    /// Start one scheduler per durable profile. A directory session can enqueue work
    /// before the first Agent Window connects. Open the profile route only when due.
    pub(super) fn start_learning(
        self: &Arc<Self>,
    ) -> Result<ash_async_utils::runtime::Worker, String> {
        let registry = self.clone();
        ash_async_utils::runtime::Worker::spawn(
            self.profile_runtime.executor(),
            move |stop| async move {
                let Some((store, updates)) = registry.profile_runtime.learning_queue() else {
                    return;
                };
                AppServer::run_learning_queue(store, updates, &stop, |job, stop| {
                    let registry = registry.clone();
                    Box::pin(async move {
                        let server =
                            registry
                                .open_session_host(None, stop)
                                .await
                                .map_err(|error| {
                                    log::warn!("Could not open the profile for Learning: {error}");
                                    ash_learning::Interruption::Failed
                                })?;
                        server.run_learning_job(job, stop).await
                    })
                })
                .await;
            },
        )
        .map_err(|error| error.to_string())
    }

    pub(crate) fn start_symphony(self: &Arc<Self>) -> Result<ash_symphony::Runtime, String> {
        ash_symphony::Runtime::start(
            self.profile_runtime.executor(),
            self.profile_runtime.symphony_store(),
            self.clone(),
        )
        .map_err(|error| error.to_string())
    }

    pub(crate) fn symphony_needs_host(&self) -> Result<bool, String> {
        self.profile_runtime
            .symphony_store()
            .needs_host()
            .map_err(|error| error.to_string())
    }

    /// One event-driven consumer per profile. Nothing is polled while waiting
    /// for a user decision. Startup reconciles missed notifications after a crash.
    pub(crate) fn start_workflow_steps(
        self: &Arc<Self>,
    ) -> Result<ash_async_utils::runtime::Worker, String> {
        let registry = self.clone();
        ash_async_utils::runtime::Worker::spawn(
            self.profile_runtime.executor(),
            |stop| async move {
                let runtime = &registry.profile_runtime;
                let Some(catalog) = runtime.workflow_catalog() else {
                    return;
                };
                runtime.workflow_ready().notify_one();
                let mut poll = false;
                loop {
                    let only_checks = tokio::select! {
                        _ = stop.cancelled() => break,
                        _ = runtime.workflow_ready().notified() => false,
                        _ = tokio::time::sleep(std::time::Duration::from_secs(30)), if poll => true,
                    };
                    let steps = match catalog.pending_steps().await {
                        Ok(steps) => steps,
                        Err(error) => {
                            log::warn!("Cannot read workflow steps: {error}");
                            continue;
                        }
                    };
                    runtime.watch_workflow_sources(&steps);
                    poll = steps.iter().any(|step| !step.detached && !step.blocked && step.rule.has_checks() && step.repair.intervention.is_none());
                    for step in steps {
                        if only_checks && !step.rule.has_checks() {continue;}
                        if stop.is_cancelled() {
                            break;
                        }
                        tokio::select! {
                            _ = stop.cancelled() => return,
                            result = registry.advance_workflow_step(catalog, step) => {
                                if let Err(error) = result {log::warn!("Cannot advance workflow step: {error}");}
                            }
                        }
                    }
                }
            },
        )
        .map_err(|e| e.to_string())
    }

    async fn advance_workflow_step(
        &self,
        catalog: &ash_projects::WorkflowCatalog,
        step: ash_projects::WorkflowStep,
    ) -> Result<(), String> {
        let options = |directory| {
            ConnectionOptions::new(
                self.host.profile_root(),
                directory,
                GrantSource::UserConfig,
                self.host.product_services().map(Path::to_path_buf),
            )
        };
        let profile = self.server_for(options(None)).await?;
        let checkout = if step.rule.actions.as_ref().is_some_and(|a| a.push)
            && step.publication.authorized_origin.is_some()
            && step.repair.intervention.is_none()
            && !step.detached
            && !step.blocked
            && step.evidence.is_none()
        {
            match profile.repair_directory(&step).await {
                Ok(Some(root)) => self.server_for(options(Some(root))).await.ok(),
                _ => None,
            }
        } else {
            None
        };
        let Some(step) =
            Box::pin(profile.claim_workflow_step(catalog, step, checkout.as_deref())).await?
        else {
            return Ok(());
        };
        let host = if step.repair.pending.is_some() {
            match profile.repair_directory(&step).await {
                Ok(Some(root)) => self.server_for(options(Some(root))).await.ok(),
                Ok(None) => Some(profile.clone()),
                Err(()) => None,
            }
        } else {
            match &step.rule.destination {
                ash_protocol::WorkflowDestination::Session {
                    root: Some(root), ..
                } => self
                    .server_for(options(Some(PathBuf::from(root))))
                    .await
                    .ok(),
                _ => Some(profile.clone()),
            }
        };
        let available = host.is_some();
        Box::pin(
            host.unwrap_or(profile)
                .execute_workflow_step(catalog, step, available),
        )
        .await
    }

    pub(crate) fn start_automation(
        self: &Arc<Self>,
    ) -> Result<ash_automation::AutomationRuntime, String> {
        ash_automation::AutomationRuntime::start(
            self.profile_runtime.executor(),
            self.profile_runtime.automation_store(),
            self.clone(),
        )
        .map_err(|error| error.to_string())
    }

    pub(crate) async fn automation_needs_host(&self) -> Result<bool, String> {
        self.profile_runtime
            .automation_store()
            .needs_host()
            .await
            .map_err(|error| error.to_string())
    }
}

struct DirectoryRequest {
    options: ConnectionOptions,
    waiter: Arc<Mutex<DirectoryWaiter>>,
    id: u64,
}

/// The profile owns cold starts. Each renderer owns only its cancellable wait.
struct DirectoryStartup {
    input: tokio::sync::mpsc::Sender<DirectoryRequest>,
    worker: Mutex<Option<crate::host_runtime::Worker>>,
    waiters: Arc<AtomicUsize>,
    next_waiter_id: AtomicU64,
}

impl DirectoryStartup {
    fn start(
        host: ConnectionOptions,
        profile: Arc<LocalProfileRuntime>,
        servers: Arc<Mutex<BTreeMap<DirRuntimeKey, Arc<DirRuntime>>>>,
        adapters: crate::HostAdapters,
    ) -> Self {
        const MAX_OPENING: usize = 4;
        let (input, mut incoming) = tokio::sync::mpsc::channel::<DirectoryRequest>(32);
        let executor = profile.executor().clone();
        let worker = crate::host_runtime::spawn_worker(&executor, |stop| async move {
            let mut jobs = tokio::task::JoinSet::new();
            let mut sweep = tokio::time::interval_at(
                tokio::time::Instant::now() + DIRECTORY_SWEEP,
                DIRECTORY_SWEEP,
            );
            sweep.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                tokio::select! {
                    biased;
                    _ = stop.cancelled() => break,
                    Some(result) = jobs.join_next(), if !jobs.is_empty() => {
                        if let Err(error) = result {
                            log::warn!("Directory startup worker failed: {error}");
                        }
                    }
                    _ = sweep.tick(), if jobs.len() < MAX_OPENING => {
                        let servers = Arc::clone(&servers);
                        jobs.spawn(async move {
                            let grace = if ash_memory_diagnostics::system_memory_is_low() {
                                Duration::ZERO
                            } else {
                                DIRECTORY_IDLE_TIMEOUT
                            };
                            if let Err(error) = retire_directories(&servers, 0, Instant::now(), grace).await {
                                log::warn!("Idle directory cleanup failed: {error}");
                            }
                        });
                    }
                    request = incoming.recv(), if jobs.len() < MAX_OPENING => {
                        let Some(request) = request else { break; };
                        if matches!(*request.waiter.lock().unwrap(), DirectoryWaiter::Released) {
                            continue;
                        }
                        let host = host.clone();
                        let profile = Arc::clone(&profile);
                        let servers = Arc::clone(&servers);
                        // Directory resolution can block on canonicalization and native services.
                        jobs.spawn(async move {
                            open_queued_directory(host, profile, servers, request, adapters).await;
                        });
                    }
                }
            }
            drop(incoming);
            while let Some(result) = jobs.join_next().await {
                if let Err(error) = result {
                    log::warn!("Directory startup worker failed during shutdown: {error}");
                }
            }
        });
        Self {
            input,
            worker: Mutex::new(Some(worker)),
            waiters: Arc::new(AtomicUsize::new(0)),
            next_waiter_id: AtomicU64::new(0),
        }
    }
}

fn resolve_directory(
    host: &ConnectionOptions,
    servers: &Mutex<BTreeMap<DirRuntimeKey, Arc<DirRuntime>>>,
    prelude: ConnectionOptions,
) -> io::Result<(Arc<DirRuntime>, ConnectionOptions)> {
    let dir_root = prelude
        .dir_root()
        .map(ash_utils_absolute_path::canonicalize_native)
        .transpose()?;
    // A health probe or CLI client may omit distribution configuration. It shares
    // the running profile's provider authority rather than opening an empty one.
    let product_services = prelude
        .product_services()
        .or_else(|| host.product_services());
    let product_services_identity =
        product_services_identity(product_services, host.profile_root())
            .map_err(io::Error::other)?;
    let key = DirRuntimeKey {
        dir_root: dir_root.clone(),
        dir_grant_source: prelude.dir_grant_source(),
        product_services_identity,
    };
    // Directory startup can perform disk and provider work. Only the same directory waits
    // for it; the profile registry and already-open directories remain available.
    let runtime = Arc::clone(
        servers
            .lock()
            .map_err(|_| io::Error::other("local App Server dir registry lock poisoned"))?
            .entry(key)
            .or_default(),
    );
    *runtime.idle_since.lock().unwrap() = None;
    runtime.last_used.store(
        DIRECTORY_ACCESS_SEQUENCE.fetch_add(1, Ordering::Relaxed),
        Ordering::Relaxed,
    );
    let options = ConnectionOptions::new(
        host.profile_root(),
        dir_root,
        prelude.dir_grant_source(),
        product_services.map(Path::to_path_buf),
    );
    Ok((runtime, options))
}

/// Keep a small warm set without making every visited project live for the profile's lifetime.
/// Connections and directory admissions hold strong references; detached terminals and Agent
/// work also protect their services. Expensive idle checks and service destruction stay outside
/// the registry lock so another window can continue opening its directory.
async fn prune_idle_directories(
    servers: &Mutex<BTreeMap<DirRuntimeKey, Arc<DirRuntime>>>,
    capacity: usize,
) -> Result<(), String> {
    retire_directories(servers, capacity, Instant::now(), Duration::ZERO).await
}

async fn retire_directories(
    servers: &Mutex<BTreeMap<DirRuntimeKey, Arc<DirRuntime>>>,
    capacity: usize,
    now: Instant,
    grace: Duration,
) -> Result<(), String> {
    let candidates = servers
        .lock()
        .map_err(|_| "local App Server dir registry lock poisoned".to_string())?
        .iter()
        .filter(|(key, runtime)| {
            let unused = (capacity != 0 || key.dir_root.is_some())
                && Arc::strong_count(runtime) == 1
                && runtime
                    .server
                    .get()
                    .is_some_and(|server| Arc::strong_count(server) == 1);
            if !unused {
                *runtime.idle_since.lock().unwrap() = None;
            }
            unused
        })
        .map(|(key, runtime)| (key.clone(), Arc::clone(runtime)))
        .collect::<Vec<_>>();
    if candidates.len() <= capacity {
        return Ok(());
    }
    let mut idle = Vec::new();
    for (key, runtime) in candidates {
        let server = runtime.server.get().expect("ready directory candidate");
        let available = server.active_terminal_count() == 0
            && matches!(server.queue_needs_host().await, Ok(false));
        {
            let mut since = runtime.idle_since.lock().unwrap();
            if !available {
                *since = None;
                continue;
            }
            if now.saturating_duration_since(*since.get_or_insert(now)) < grace {
                continue;
            }
        }
        idle.push((key, runtime));
    }
    idle.sort_by_key(|(_, runtime)| runtime.last_used.load(Ordering::Relaxed));
    let excess = idle.len().saturating_sub(capacity);
    let mut retired = Vec::new();
    {
        let mut entries = servers
            .lock()
            .map_err(|_| "local App Server dir registry lock poisoned".to_string())?;
        for (key, runtime) in idle.iter().take(excess) {
            // Recheck admission after the idle query: a new connection may have acquired
            // either reference while the registry lock was released.
            if Arc::strong_count(runtime) == 2
                && runtime
                    .idle_since
                    .lock()
                    .unwrap()
                    .is_some_and(|since| now.saturating_duration_since(since) >= grace)
                && runtime
                    .server
                    .get()
                    .is_some_and(|server| Arc::strong_count(server) == 1)
                && entries
                    .get(key)
                    .is_some_and(|entry| Arc::ptr_eq(entry, runtime))
            {
                retired.extend(entries.remove(key));
            }
        }
    }
    drop(idle);
    for directory in retired {
        if let Some(server) = directory.server.get() {
            server.shutdown().await;
        }
    }
    Ok(())
}

fn finish_directory(
    runtime: &DirRuntime,
    result: Result<Arc<AppServer>, String>,
) -> Result<Arc<AppServer>, String> {
    let mut opening = runtime.opening.lock().unwrap();
    let DirectoryOpening::Running { waiters } =
        std::mem::replace(&mut *opening, DirectoryOpening::Idle)
    else {
        unreachable!("only an active directory initialization can complete");
    };
    // The attempt state owns pending subscribers. A successful service is published
    // once separately, so profile queries never wait for a cold directory's startup.
    let result = result.map(|server| Arc::clone(runtime.server.get_or_init(|| server)));
    drop(opening);
    for waiter in waiters.into_values() {
        let _ = waiter.send(result.clone().map_err(io::Error::other));
    }
    result
}

async fn initialize_directory(
    runtime: &DirRuntime,
    options: &ConnectionOptions,
    profile_runtime: Arc<LocalProfileRuntime>,
    adapters: crate::HostAdapters,
) -> Result<Arc<AppServer>, String> {
    // A panicking native adapter must not strand concurrent opens or poison future attempts.
    use futures::FutureExt as _;
    let result = std::panic::AssertUnwindSafe(open_server_with_profile_runtime(
        options,
        profile_runtime,
        adapters,
        DirectoryRuntimeScope::ProductHost,
    ))
    .catch_unwind()
    .await;
    match result {
        Ok(result) => finish_directory(runtime, result.map(AppServer::into_shared)),
        Err(payload) => {
            let _ = finish_directory(runtime, Err("Directory startup worker panicked".into()));
            std::panic::resume_unwind(payload)
        }
    }
}

async fn open_queued_directory(
    host: ConnectionOptions,
    profile_runtime: Arc<LocalProfileRuntime>,
    servers: Arc<Mutex<BTreeMap<DirRuntimeKey, Arc<DirRuntime>>>>,
    request: DirectoryRequest,
    adapters: crate::HostAdapters,
) {
    let registry = Arc::clone(&servers);
    let resolved =
        tokio::task::spawn_blocking(move || resolve_directory(&host, &registry, request.options))
            .await
            .map_err(io::Error::other)
            .and_then(std::convert::identity);
    let (runtime, options) = match resolved {
        Ok(resolved) => resolved,
        Err(error) => {
            let waiter = std::mem::replace(
                &mut *request.waiter.lock().unwrap(),
                DirectoryWaiter::Released,
            );
            if let DirectoryWaiter::Queued(response) = waiter {
                let _ = response.send(Err(error));
            }
            return;
        }
    };
    if let Err(error) = prune_idle_directories(&servers, IDLE_DIRECTORY_CACHE_CAPACITY).await {
        log::warn!("Directory cache cleanup failed: {error}");
    }
    let start = {
        let mut opening = runtime.opening.lock().unwrap();
        let mut waiter = request.waiter.lock().unwrap();
        let response = match std::mem::replace(&mut *waiter, DirectoryWaiter::Released) {
            DirectoryWaiter::Queued(response) => response,
            DirectoryWaiter::Released => return,
            DirectoryWaiter::Registered { .. } => unreachable!("directory request registers once"),
        };
        if let Some(server) = runtime.server.get() {
            let _ = response.send(Ok(Arc::clone(server)));
            return;
        }
        let start = match &mut *opening {
            DirectoryOpening::Running { waiters } => {
                waiters.insert(request.id, response);
                false
            }
            DirectoryOpening::Idle => {
                *opening = DirectoryOpening::Running {
                    waiters: BTreeMap::from([(request.id, response)]),
                };
                true
            }
        };
        *waiter = DirectoryWaiter::Registered {
            directory: Arc::clone(&runtime),
            id: request.id,
        };
        start
    };
    // Initialization belongs to the profile even after its first subscriber leaves;
    // subsequent subscribers attach without occupying additional startup workers.
    if start {
        let _ = initialize_directory(&runtime, &options, profile_runtime, adapters).await;
    }
}

#[async_trait::async_trait]
impl ash_symphony::Executor for ProfileAppServerRegistry {
    async fn poll(
        &self,
        workflow: &ash_symphony::Workflow,
        input: &ash_symphony::SyncInput,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<ash_symphony::IssueBatch, ash_symphony::SyncError> {
        let server = self
            .open_local_session(Path::new(&workflow.directory), cancellation)
            .await
            .map_err(io_error)?;
        let issues = server.poll_symphony(workflow, input, cancellation).await?;
        server
            .cleanup_terminal_symphony(workflow, &issues.issues, cancellation)
            .await?;
        Ok(issues)
    }

    async fn review(
        &self,
        job: &ash_symphony::Job,
        workflow: &ash_symphony::Workflow,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<ash_symphony::Review, String> {
        self.open_local_session(Path::new(&workflow.directory), cancellation)
            .await
            .map_err(io_error)?
            .review_symphony(job, workflow, cancellation)
            .await
    }

    async fn advance(
        &self,
        job: &ash_symphony::Job,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<ash_symphony::Observation, String> {
        let workflow = &job
            .invocation
            .as_ref()
            .ok_or("Symphony invocation is missing")?
            .workflow;
        self.open_local_session(Path::new(&workflow.directory), cancellation)
            .await
            .map_err(io_error)?
            .advance_symphony(job, cancellation)
            .await
    }

    fn changed(&self) {
        self.profile_runtime.symphony_changed();
    }

    async fn cleanup(
        &self,
        job: &ash_symphony::Job,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<(), String> {
        let workflow = self
            .profile_runtime
            .symphony_store()
            .workflow(&job.workflow_id)
            .map_err(|error| error.to_string())?;
        self.open_local_session(Path::new(&workflow.directory), cancellation)
            .await
            .map_err(io_error)?
            .cleanup_symphony(job, cancellation)
            .await
    }
    fn report_error(&self, message: &str) {
        eprintln!("symphony: {message}");
    }
}

#[async_trait::async_trait]
impl ash_automation::AutomationExecutor for ProfileAppServerRegistry {
    async fn advance(
        &self,
        run: &ash_protocol::AutomationRun,
        now: ash_protocol::UnixMillis,
    ) -> Result<ash_protocol::AutomationRun, String> {
        // Agent Merge captures the visible checkout for consent, while the Session's
        // source directory owns the runtime that restores that checkout after restart.
        let directory = match (&run.definition.session, &run.definition.condition) {
            (ash_protocol::AutomationSession::Workflow { destination, .. }, _) => match destination
            {
                Some(ash_protocol::WorkflowDestination::Session { root, .. }) => {
                    root.as_ref().map(PathBuf::from)
                }
                _ => None,
            },
            (ash_protocol::AutomationSession::NewChat, _) => None,
            (ash_protocol::AutomationSession::New, _) if run.definition.directory.is_empty() => {
                None
            }
            (
                ash_protocol::AutomationSession::Continue { session_id, .. },
                Some(
                    ash_protocol::AutomationCondition::GitHubChecks {
                        agent_merge: Some(_),
                        ..
                    }
                    | ash_protocol::AutomationCondition::GitHubPullRequestCreation { .. },
                ),
            ) => {
                match self
                    .local_session(session_id)
                    .await?
                    .and_then(|session| session.execution_target)
                {
                    Some(ash_protocol::SessionExecutionTarget::Local { root }) => Some(root),
                    _ => None,
                }
            }
            _ => Some(PathBuf::from(&run.definition.directory)),
        };
        let options = ConnectionOptions::new(
            self.host.profile_root(),
            directory,
            GrantSource::UserConfig,
            self.host.product_services().map(Path::to_path_buf),
        );
        self.open_directory(options)
            .await
            .map_err(io_error)?
            .advance_automation_run(run, now)
            .await
    }

    fn changed(&self) {
        self.profile_runtime.automation_changed();
    }

    fn report_error(&self, message: &str) {
        eprintln!("automation: {message}");
    }
}

enum DirectoryRuntimeScope {
    ProductHost,
    WebSession,
    ApprovedWeb {
        grant: ash_file_access::Grant,
        authority_revision: ash_config::ConfigRevision,
    },
}

async fn open_server_with_profile_runtime(
    host: &ConnectionOptions,
    profile_runtime: Arc<LocalProfileRuntime>,
    adapters: crate::HostAdapters,
    scope: DirectoryRuntimeScope,
) -> Result<AppServer, String> {
    let mut options = AppServerOptions::new(host.profile_root())
        .with_host_grok_auth()
        .with_host_kimi_credentials()
        .with_host_zcode_credentials()
        .with_profile_runtime(profile_runtime);
    if let Some(dir_root) = host.dir_root() {
        options = match host.dir_grant_source() {
            GrantSource::UserConfig => options.with_user_config_dir_root(dir_root),
            GrantSource::HostConfiguration => options.with_dir_root(dir_root),
        };
    }
    match scope {
        DirectoryRuntimeScope::ProductHost => {}
        DirectoryRuntimeScope::WebSession => options = options.with_web_directory_authority(),
        DirectoryRuntimeScope::ApprovedWeb {
            grant,
            authority_revision,
        } => options = options.with_native_web_directory(grant, authority_revision),
    }
    if let Some(executable) = crate::github_authentication::product_executable() {
        options = options.with_github_authentication_extension(executable);
    }
    if let Some(executable) = crate::github_extension::product_executable() {
        options = options.with_github_extension(executable);
    }
    if let Some(path) = host.product_services() {
        options = options.with_product_services(
            LocalProductServicesConfig::load(path, host.profile_root())
                .map_err(|error| error.to_string())?,
        );
    }
    open_app_server(options, adapters)
        .await
        .map_err(|error| error.to_string())
}

fn product_services_identity(
    path: Option<&Path>,
    profile_root: &Path,
) -> Result<Option<[u8; 32]>, String> {
    let Some(path) = path else {
        return Ok(None);
    };
    let metadata = fs::symlink_metadata(path).map_err(io_error)?;
    if metadata.file_type().is_symlink()
        || !metadata.is_file()
        || metadata.len() > MAX_PRODUCT_SERVICES_IDENTITY_BYTES
    {
        return Err("Product services manifest is not a bounded regular file".into());
    }
    let services =
        LocalProductServicesConfig::load(path, profile_root).map_err(|error| error.to_string())?;
    Ok(Some(*services.authority_identity()))
}

fn io_error(error: io::Error) -> String {
    error.to_string()
}

#[cfg(test)]
#[path = "registry_tests.rs"]
mod tests;

#[async_trait::async_trait]
impl queue::QueueExecutor for ProfileAppServerRegistry {
    async fn ready(&self, message: &queue::QueuedMessage) -> Result<bool, String> {
        let options = ConnectionOptions::new(
            self.host.profile_root(),
            message.request.directory.as_ref().map(PathBuf::from),
            GrantSource::UserConfig,
            self.host.product_services().map(Path::to_path_buf),
        );
        self.open_directory(options)
            .await
            .map_err(io_error)?
            .queued_message_ready(message)
            .await
    }

    fn accepts(&self, _: &queue::QueuedMessage) -> bool {
        true
    }
    async fn deliver(&self, message: &queue::QueuedMessage) -> Result<queue::Delivery, String> {
        let options = ConnectionOptions::new(
            self.host.profile_root(),
            message.request.directory.as_ref().map(PathBuf::from),
            GrantSource::UserConfig,
            self.host.product_services().map(Path::to_path_buf),
        );
        self.open_directory(options)
            .await
            .map_err(io_error)?
            .deliver_queued_message(message)
            .await
    }
    fn changed(&self, changes: Option<&[queue::QueueChange]>) {
        self.profile_runtime.queue_changed(changes);
    }
    fn report_error(&self, error: &str) {
        eprintln!("message queue: {error}");
    }
}
