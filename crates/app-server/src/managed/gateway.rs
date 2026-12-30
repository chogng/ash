use super::registry::ProfileAppServerRegistry;
use crate::AppServer;
use crate::ConnectionState;
use crate::server::message_queue::OutboundSender;
use crate::server::request_dispatch::IncomingRequest;
use crate::server::request_dispatch::RequestDispatcher;
use crate::server::request_dispatch::RequestLane;
use ash_app_server_protocol::protocol::browser::BrowserNetworkAuthorizeResult;
use ash_app_server_protocol::protocol::error::AppServerError;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::pdf::PdfOpenResourceParams;
use ash_app_server_protocol::protocol::pdf::PdfOpenResourceResult;
use ash_app_server_protocol::protocol::registry::ClientMethod;
use ash_app_server_protocol::protocol::registry::client_method;
use ash_app_server_protocol::rpc::JsonRpcFailure;
use ash_app_server_protocol::rpc::JsonRpcId;
use ash_app_server_protocol::rpc::JsonRpcRequest;
use ash_app_server_protocol::rpc::JsonRpcSuccess;
use ash_app_server_protocol::rpc::JsonRpcVersion;
use ash_app_server_transport::DEFAULT_MAX_MESSAGE_BYTES;
use ash_app_server_transport::JsonlReader;
use ash_app_server_transport::JsonlWriter;
use ash_protocol::SessionExecutionTarget;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_remote::RemoteProfile;
use serde_json::Value;
use std::collections::BTreeMap;
use std::io;
use std::io::BufRead;
use std::io::Write;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::thread;

struct Target {
    server: Arc<AppServer>,
    connection: ConnectionState,
}

#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(super) enum RemoteKey {
    Ssh(String, String),
    Provider {
        provider_id: String,
        workspace: PathBuf,
        root: String,
    },
}

impl RemoteKey {
    fn root(&self) -> &str {
        match self {
            Self::Ssh(_, root) | Self::Provider { root, .. } => root,
        }
    }
    fn target(&self) -> SessionExecutionTarget {
        match self {
            Self::Ssh(host, root) => SessionExecutionTarget::Ssh {
                host: host.clone(),
                root: root.clone(),
            },
            Self::Provider {
                provider_id,
                workspace,
                root,
            } => SessionExecutionTarget::Provider {
                provider_id: provider_id.clone(),
                workspace: workspace.clone(),
                root: root.clone(),
            },
        }
    }
    fn with_root(&self, root: String) -> Self {
        match self {
            Self::Ssh(host, _) => Self::Ssh(host.clone(), root),
            Self::Provider {
                provider_id,
                workspace,
                ..
            } => Self::Provider {
                provider_id: provider_id.clone(),
                workspace: workspace.clone(),
                root,
            },
        }
    }
}
type RemoteSessionIndex = Arc<Mutex<BTreeMap<String, RemoteKey>>>;

mod local;
use local::LocalTarget;

mod remote;
pub(super) use remote::ProviderConnectionAdmission;
pub(super) use remote::RemoteEndpoint;
pub(super) use remote::RemoteLaunch;
use remote::RemoteTarget;

const MAX_REMOTE_TARGETS: usize = 32;
const MAX_LOCAL_TARGETS: usize = 32;
const TASK_CONTRACTS: &[ash_app_server_protocol::protocol::initialize::CapabilityRequirement] = &[
    ash_app_server_protocol::protocol::initialize::CapabilityRequirement::Enabled("sessions"),
    ash_app_server_protocol::protocol::initialize::CapabilityRequirement::Enabled("threads"),
    ash_app_server_protocol::protocol::initialize::CapabilityRequirement::Enabled("turns"),
    ash_app_server_protocol::protocol::initialize::CapabilityRequirement::exact("taskDelivery", 1),
];

/// Backend task tools use the same SSH lifecycle as renderer routes. A bounded one-request
/// connection owns its process until completion or cancellation; no renderer needs to stay open.
pub(crate) fn task_request(
    profile: RemoteProfile,
    method: ash_app_server_protocol::protocol::registry::ClientMethod,
    params: Value,
    cancellation: &ash_async_utils::CancellationToken,
) -> Result<Value, String> {
    task_request_with_launch(
        profile,
        method,
        params,
        cancellation,
        RemoteLaunch::from_environment(),
    )
}

fn task_request_with_launch(
    profile: RemoteProfile,
    method: ash_app_server_protocol::protocol::registry::ClientMethod,
    params: Value,
    cancellation: &ash_async_utils::CancellationToken,
    launch: RemoteLaunch,
) -> Result<Value, String> {
    remote_request(
        profile.into(),
        method,
        params,
        cancellation,
        launch,
        TASK_CONTRACTS,
    )
}

/// Preparation must complete the real runtime handshake before the target is persisted or
/// published to a client. This temporary route uses the same bounded transport and cleanup.
pub(crate) fn probe_runtime(
    authority: Arc<crate::session_runtime_provider::SessionRuntimeProvider>,
    target: &SessionExecutionTarget,
    executable: PathBuf,
    cancellation: &ash_async_utils::CancellationToken,
) -> Result<(), String> {
    let SessionExecutionTarget::Provider {
        provider_id,
        workspace,
        root,
    } = target
    else {
        return Err("invalid runtime probe target".into());
    };
    let endpoint = RemoteEndpoint::Provider {
        key: RemoteKey::Provider {
            provider_id: provider_id.clone(),
            workspace: workspace.clone(),
            root: root.clone(),
        },
        executable,
        generation: authority.generation(),
        authority,
        admission: ProviderConnectionAdmission::Preparing(cancellation.clone()),
    };
    remote_request(
        endpoint,
        ClientMethod::SessionList,
        serde_json::json!({}),
        cancellation,
        RemoteLaunch::from_environment(),
        ash_app_server_protocol::protocol::initialize::REQUIRED_SESSION_CAPABILITIES,
    )
    .and_then(|value| {
        serde_json::from_value::<ash_app_server_protocol::protocol::session::SessionListResult>(
            value,
        )
        .map(|_| ())
        .map_err(|error| format!("invalid runtime Session catalog: {error}"))
    })
}

fn remote_request(
    profile: RemoteEndpoint,
    method: ClientMethod,
    params: Value,
    cancellation: &ash_async_utils::CancellationToken,
    launch: RemoteLaunch,
    requirements: &'static [ash_app_server_protocol::protocol::initialize::CapabilityRequirement],
) -> Result<Value, String> {
    use std::time::Duration;
    use std::time::Instant;
    thread::scope(|scope| {
        let (outbound, incoming) = crate::server::message_queue::outbound_queue(16);
        let initialize = serde_json::json!({"jsonrpc":"2.0","id":1,"method":"initialize",
            "params":{"clientInfo":{"name":"task-delivery","version":env!("CARGO_PKG_VERSION")},
                "capabilities":{"notifications":false}}});
        let (target, worker) = RemoteTarget::prepare(
            profile,
            initialize.to_string().into(),
            0,
            launch,
            Default::default(),
            outbound,
            Arc::new(Mutex::new(BTreeMap::new())),
            Arc::new(Mutex::new(BTreeMap::new())),
            Arc::new(Mutex::new(BTreeMap::new())),
            requirements,
        );
        scope.spawn(worker);
        let deadline = Instant::now() + Duration::from_secs(120);
        let receive = |id: u64| -> Result<Value, String> {
            loop {
                cancellation.check().map_err(|e| e.to_string())?;
                if Instant::now() >= deadline {
                    return Err("remote task request timed out; retry its saved delivery ID".into());
                }
                match incoming.recv_timeout(Duration::from_millis(25)) {
                    Ok(message) => {
                        let value: Value =
                            serde_json::from_str(&message.raw).map_err(|e| e.to_string())?;
                        if value.get("id").and_then(Value::as_u64) == Some(id) {
                            if let Some(error) = value.get("error") {
                                return Err(error.to_string());
                            }
                            return value
                                .get("result")
                                .cloned()
                                .ok_or_else(|| "invalid remote task response".into());
                        }
                        if value.get("method").is_some() && value.get("id").is_some() {
                            return Err(
                                "remote task transport cannot own interactive host requests".into(),
                            );
                        }
                    }
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                        if !target.is_alive() {
                            return Err(
                                "remote task connection closed; retry its saved delivery ID".into(),
                            );
                        }
                    }
                    Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                        return Err("remote task connection closed".into());
                    }
                }
            }
        };
        let result = (|| {
            target.send(serde_json::json!({"jsonrpc":"2.0","id":2,"method":method.as_str(),"params":params}))
                .map_err(|e| e.to_string())?;
            receive(2)
        })();
        target.close();
        // Drop the receiver before joining SSH: producers waiting on a full byte budget wake.
        drop(incoming);
        result
    })
}

struct PendingCatalog {
    response: Value,
    page_limit: Option<usize>,
    has_more: bool,
    remaining: usize,
}

type Catalogs = Arc<Mutex<BTreeMap<usize, PendingCatalog>>>;
#[derive(Default)]
struct PendingRemoteRequests {
    closed: bool,
    ids: Vec<(Value, RequestLane)>,
}
type RemotePending = Arc<Mutex<BTreeMap<usize, PendingRemoteRequests>>>;

/// One renderer connection can select local directory runtimes by the Session's durable root.
pub(super) async fn serve<R: BufRead + Send + 'static, W: Write + Send + 'static>(
    registry: Arc<ProfileAppServerRegistry>,
    profile_server: Arc<AppServer>,
    reader: R,
    writer: W,
    remote_launch: RemoteLaunch,
) -> io::Result<()> {
    let source_registry = Arc::downgrade(&registry);
    profile_server.bind_voice_source(move |session_id, cancellation| {
        let source_registry = source_registry.clone();
        async move {
            let registry = source_registry
                .upgrade()
                .ok_or_else(|| "Voice Core route is unavailable".to_owned())?;
            let Some(session) = registry.local_session(&session_id).await? else {
                return Ok(None);
            };
            match session.execution_target {
                Some(SessionExecutionTarget::Local { root }) => registry
                    .open_local_session(Path::new(&root), &cancellation)
                    .await
                    .map(Some)
                    .map_err(|error| error.to_string()),
                Some(
                    SessionExecutionTarget::Ssh { .. } | SessionExecutionTarget::Provider { .. },
                ) => Err("Remote Voice Core routing is unavailable".to_owned()),
                None => Ok(None),
            }
        }
    });
    let mut reader = JsonlReader::new(reader, DEFAULT_MAX_MESSAGE_BYTES);
    let (outbound, incoming) = crate::server::message_queue::outbound_queue(256);

    let mut remote_workers = tokio::task::JoinSet::new();
    let requests = RequestDispatcher::start(profile_server.executor())?;
    let profile_connection = profile_server.agents_gateway_connection();
    let wire_connection = profile_connection.clone();
    let writer_telemetry = profile_server.telemetry.clone();
    let writer_handle = tokio::task::spawn_blocking(move || {
        let mut writer = JsonlWriter::new(writer, DEFAULT_MAX_MESSAGE_BYTES);
        while let Ok(message) = incoming.recv() {
            message.write_to(&mut writer, &writer_telemetry, |raw| {
                wire_connection.wire_sent(raw)
            })?;
        }
        Ok::<(), io::Error>(())
    });

    let ide_attachment = Arc::clone(&profile_connection.ide_attachment);
    let profile_notifications = profile_server.connection_notifications(&profile_connection);
    let profile_outbound = outbound.clone();
    let notification_task = profile_server.executor().spawn(async move {
        while profile_notifications.wait().await {
            for notification in profile_notifications.drain_payloads() {
                if profile_outbound
                    .send_response(tag_local_notification(notification, 0).into())
                    .await
                    .is_err()
                {
                    return;
                }
            }
        }
    });
    let mut profile = Target {
        server: profile_server,
        connection: profile_connection,
    };
    let mut local = BTreeMap::<Option<PathBuf>, LocalTarget>::new();
    let mut remote = BTreeMap::<RemoteKey, RemoteTarget>::new();
    let remote_sessions: RemoteSessionIndex = Arc::new(Mutex::new(BTreeMap::new()));
    let catalogs: Catalogs = Arc::new(Mutex::new(BTreeMap::new()));
    let remote_pending: RemotePending = Arc::new(Mutex::new(BTreeMap::new()));
    let mut next_route_id = 1;
    let mut next_catalog_id = 1;
    let mut next_ignored_id = 1;
    let mut catalog_subscribed = false;
    let mut initialize_request: Option<IncomingRequest> = None;
    let result = async {
            loop {
            let (next_reader,Some(raw))=crate::server::read_connection_frame(reader).await? else {break};
            reader=next_reader;
            while let Some(result)=remote_workers.try_join_next(){result.map_err(io::Error::other)?;}
                let mut raw = IncomingRequest::from(raw);
                let mut request: Value = match serde_json::from_str(&raw) {
                    Ok(request) => request,
                    Err(_) => {
                        outbound
                            .send_response(
                                (profile
                                    .server
                                    .handle_json(&mut profile.connection,
                                        &raw)
                                    .await)
                                    .into(),
                            ).await
                            .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
                        continue;
                    }
                };
                profile.connection.wire_received(&raw, &request);
                let method_name = request
                    .get("method")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                let method = method_name.as_deref();
                let id = request.get("id").cloned().unwrap_or(Value::Null);
                if method.is_some()
                    && !serde_json::from_value::<JsonRpcRequest<Value>>(request.clone()).is_ok_and(
                        |request| {
                            request.jsonrpc == JsonRpcVersion::V2
                                && request.id.as_u64().is_some_and(|id| id > 0)
                        },
                    )
                {
                    outbound
                        .send_response(
                            profile
                                .server
                                .handle_json(&mut profile.connection,
                                    &raw)
                                .await
                                .into(),
                        ).await
                        .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
                    continue;
                }
                if method.is_none() {
                    let (route_id, response) = untag_host_response(&request)?;
                    if let Some(target) = remote
                        .values_mut()
                        .find(|target| target.route_id == route_id)
                    {
                        if let Err(error) = target.send(response) {
                            // Host replies cannot be dropped. End their owning route and its
                            // pending requests, keeping this renderer's other routes available.
                            target.fail(&error, &catalogs, &outbound).await?;
                        }
                    } else {
                        if route_id == 0 {
                            profile
                                .server
                                .handle_product_host_response(&profile.connection, response)?;
                        } else {
                            local
                                .values()
                                .find(|target| target.route_id == route_id)
                                .ok_or_else(|| {
                                    io::Error::new(
                                        io::ErrorKind::InvalidData,
                                        "Unknown host response target",
                                    )
                                })?
                                .host_response(response)?;
                        }
                    }
                    continue;
                }
                if method == Some("initialize") {
                    let initialized = profile
                        .server
                        .handle_json_with_delivery(&mut profile.connection, &raw, async |response| {
                            let initialized = serde_json::from_str::<Value>(&response)
                                .ok()
                                .is_some_and(|message| message.get("result").is_some());
                            outbound
                                .send_response(response.into()).await
                                .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
                            Ok::<_, io::Error>(initialized)
                        })
                        .await?;
                    if initialized {
                        initialize_request = Some(raw);
                    }
                    continue;
                }
                // Wire evidence belongs to the renderer-facing connection, before directory/remote routing.
                if matches!(
                    method.and_then(client_method),
                    Some(
                        ClientMethod::WireLogStart
                            | ClientMethod::WireLogRead
                            | ClientMethod::WireLogStop
                    )
                ) {
                    let output = outbound.clone();
                    requests.dispatch(
                        Arc::clone(&profile.server),
                        &profile.connection,
                        raw,
                        move |response| async move {
                            output
                                .send_response(response.into()).await
                                .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))
                        },
                    ).await?;
                    continue;
                }
                if matches!(method, Some("session/list" | "session/catalog/subscribe")) {
                    catalog_subscribed |= method == Some("session/catalog/subscribe");
                    let profiles = match registry.remote_profiles().await {
                        Ok(profiles) => profiles,
                        Err(error) => {
                            outbound
                                .send_response(routing_error(id, &error).into()).await
                                .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
                            continue;
                        }
                    };
                    let mut by_host = BTreeMap::new();
                    for remote_profile in profiles {
                        by_host
                            .entry(remote_profile.catalog_key())
                            .or_insert(remote_profile);
                    }
                    let profiles = by_host.into_values().collect::<Vec<_>>();
                    if profiles.is_empty() {
                        let output = outbound.clone();
                        requests.dispatch(
                            Arc::clone(&profile.server),
                            &profile.connection,
                            raw,
                            move |response| async move {
                                output
                                    .send_response(response.into()).await
                                    .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))
                            },
                        ).await?;
                        continue;
                    }
                    // Every host seeks below the same (status timestamp, Session ID) pair.
                    // Its first N records contain every candidate for the merged first N.
                    let catalog_request = request.clone();
                    let page_limit = request
                        .pointer("/params/page/limit")
                        .and_then(Value::as_u64)
                        .filter(|limit| (1..=100).contains(limit))
                        .map(|limit| limit as usize);
                    let batch_id = next_catalog_id;
                    next_catalog_id += 1;
                    catalogs
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .insert(
                            batch_id,
                            PendingCatalog {
                                response: serde_json::json!({"jsonrpc":"2.0", "id": id, "result":{"sessions":[]}}),
                                remaining: profiles.len() + 1,
                                page_limit,
                                has_more: false,
                            },
                        );
                    let local_catalogs = Arc::clone(&catalogs);
                    let local_output = outbound.clone();
                    requests.dispatch(
                        Arc::clone(&profile.server),
                        &profile.connection,
                        raw,
                        move |response| async move {
                            let response = serde_json::from_str(&response).map_err(|error| {
                                io::Error::new(io::ErrorKind::InvalidData, error)
                            })?;
                            if let Some(merged) = complete_catalog(&local_catalogs, batch_id, response) {
 local_output.send_response(merged.into()).await?;
}
                            Ok(())
                        },
                    ).await?;
                    for remote_profile in profiles {
                        let key = remote_profile.key();
                        if remote.get(&key).is_some_and(|target| !target.is_alive()) {
                            remote.remove(&key);
                        }
                        let mut forwarded = catalog_request.clone();
                        forwarded["id"] = serde_json::json!(catalog_request_id(batch_id));
                        if !remote.contains_key(&key) {
                            if remote.len() == MAX_REMOTE_TARGETS {
                                reject_remote_request(
                                    &forwarded,
                                    &io::Error::new(
                                        io::ErrorKind::WouldBlock,
                                        "SSH target capacity exhausted",
                                    ),
                                    &catalogs,
                                    &outbound,
                                ).await?;
                                continue;
                            }
                            let initialize = initialize_request.as_ref().ok_or_else(|| {
                                io::Error::new(
                                    io::ErrorKind::InvalidData,
                                    "Catalog request before initialize",
                                )
                            })?;
                            let (target,worker) = RemoteTarget::prepare(
                                remote_profile,
                                initialize.clone(),
                                next_route_id,
                                remote_launch.clone(),
                                requests.budgets(),
                                outbound.clone(),
                                Arc::clone(&remote_sessions),
                                Arc::clone(&catalogs),
                                Arc::clone(&remote_pending),
                                ash_app_server_protocol::protocol::initialize::REQUIRED_SESSION_CAPABILITIES,
                            );
                            remote_workers.spawn_blocking(worker);
                            next_route_id += 1;
                            remote.insert(key.clone(), target);
                        }
                        if let Err(error) = remote
                            .get(&key)
                            .expect("inserted SSH target")
                            .send(forwarded.clone())
                        {
                            reject_remote_request(&forwarded, &error, &catalogs, &outbound).await?;
                        }
                    }
                    continue;
                }
                if method == Some("session/catalog/unsubscribe") {
                    catalog_subscribed = false;
                    for target in remote.values_mut() {
                        let mut forwarded = request.clone();
                        forwarded["id"] = serde_json::json!(ignored_request_id(next_ignored_id));
                        next_ignored_id += 1;
                        if let Err(error) = target.send(forwarded) {
                            target.fail(&error, &catalogs, &outbound).await?;
                        }
                    }
                    let output = outbound.clone();
                    requests.dispatch(
                        Arc::clone(&profile.server),
                        &profile.connection,
                        raw,
                        move |response| async move {
                            output
                                .send_response(response.into()).await
                                .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))
                        },
                    ).await?;
                    continue;
                }
                // Handles retain the creating connection, including Profile route zero.
                // Never infer their owner from a Session: another runtime can issue the
                // same internal ID for a different resource.
                if let Some(kind) = GatewayHandleKind::for_request(&request) {
                    let Some((route_id, handle)) = request
                        .pointer(kind.field())
                        .and_then(Value::as_str)
                        .and_then(|value| kind.decode(value))
                    else {
                        outbound
                            .send_response(kind.owner_error(id).into()).await
                            .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
                        continue;
                    };
                    if method == Some("pdf/openResource") && route_id != 0 {
                        // PDF documents belong to the profile route. Leave resources from
                        // other targets available for the client's ordinary chunked read.
                        let id = serde_json::from_value(id).expect("gateway validated request ID");
                        let params = serde_json::from_value::<PdfOpenResourceParams>(
                            request["params"].take(),
                        );
                        let response = match params {
                            Ok(params) if (1..=128).contains(&params.document_id.len()) => {
                                serde_json::to_string(&JsonRpcSuccess::new(
                                    id,
                                    PdfOpenResourceResult { opened: false },
                                ))
                            }
                            _ => serde_json::to_string(&JsonRpcFailure::new(
                                id,
                                AppServerError::new(-32602, AppServerErrorName::InvalidParams),
                            )),
                        }
                        .expect("valid PDF resource routing response");
                        outbound
                            .send_response(response.into()).await
                            .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
                        continue;
                    }
                    *request.pointer_mut(kind.field()).expect("decoded handle") =
                        Value::String(handle.to_owned());
                    raw = request.to_string().into();
                    if route_id == 0 {
                        let output = outbound.clone();
                        requests.dispatch(
                            Arc::clone(&profile.server),
                            &profile.connection,
                            raw,
                            move |response| async move {
                                output
                                    .send_response(tag_route_response(response, 0).into()).await
                                    .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))
                            },
                        ).await?;
                        continue;
                    }
                    let sent = if let Some(target) =
                        local.values().find(|target| target.route_id == route_id)
                    {
                        target.send(raw, &request)
                    } else if let Some(target) =
                        remote.values().find(|target| target.route_id == route_id)
                    {
                        target.send(request.clone())
                    } else {
                        outbound
                            .send_response(kind.owner_error(id).into()).await
                            .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
                        continue;
                    };
                    if let Err(error) = sent {
                        outbound
                            .send_response(local_request_error(id, &error).into()).await
                            .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
                    }
                    continue;
                }
                let execution_target =
                    match selected_execution_target(&registry, &remote_sessions, &request).await {
                        Ok(target) => target,
                        Err(error) => {
                            outbound
                                .send_response(routing_error(id, &error).into()).await
                                .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
                            continue;
                        }
                    };
                if request
                    .get("method")
                    .and_then(Value::as_str)
                    .is_some_and(|method| method.starts_with("browser/tcp/"))
                {
                    if let Some(params) = request.get_mut("params").and_then(Value::as_object_mut) {
                        params.remove("executionTarget");
                    }
                    raw = request.to_string().into();
                }
                // A directory-bound client can also confirm a folderless assignment.
                // Never run that Turn with the current checkout's Git observer or grants.
                let profile_dispatch = method == Some("workflow/dispatch") && profile.server.has_directory_host();
                let target = match execution_target {
                    None if !profile_dispatch => &mut profile,
                    local_target @ (Some(SessionExecutionTarget::Local { .. }) | None) => {
                        // The durable root is only a routing tag here. The registry resolves
                        // filesystem aliases and opens the shared runtime on the route task.
                        let root = local_target.and_then(|target| match target {
                            SessionExecutionTarget::Local { root } => Some(root),
                            _ => None,
                        });
                        if local.get(&root).is_some_and(|target| !target.touch()) {
                            let mut target = local.remove(&root).expect("existing local target");
                            target.close();
                            target.join().await?;
                            target.dispose().await;
                        }
                        if !local.contains_key(&root) {
                            for (_, mut retired) in
                                local.extract_if(.., |_, route| route.is_closed())
                            {
                                retired.close();
                                retired.join().await?;
                                retired.dispose().await;
                            }
                            if local.len() == MAX_LOCAL_TARGETS {
                                outbound
                                    .send_response(
                                        local_request_error(
                                            id,
                                            &io::Error::new(
                                                io::ErrorKind::WouldBlock,
                                                "Local directory target capacity exhausted",
                                            ),
                                        )
                                        .into(),
                                    ).await
                                    .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
                                continue;
                            }
                            let initialize = initialize_request.as_ref().ok_or_else(|| {
                                io::Error::new(
                                    io::ErrorKind::InvalidData,
                                    "Session request before initialize",
                                )
                            })?;
                            let target = LocalTarget::start(
                                Arc::clone(&registry),
                                Target {
                                    server: Arc::clone(&profile.server),
                                    connection: profile.connection.clone(),
                                },
                                root.clone(),
                                initialize.clone(),
                                Arc::clone(&ide_attachment),
                                next_route_id,
                                requests.handle(),
                                outbound.clone(),
                            );
                            next_route_id += 1;
                            local.insert(root.clone(), target);
                        }
                        if let Err(error) = local
                            .get(&root)
                            .expect("inserted local target")
                            .send(raw, &request)
                        {
                            outbound
                                .send_response(local_request_error(id, &error).into()).await
                                .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
                        }
                        continue;
                    }
                    Some(
                        execution @ (SessionExecutionTarget::Ssh { .. }
                        | SessionExecutionTarget::Provider { .. }),
                    ) => {
                        if method == Some("session/create") {
                            if let Err(error) = registry.admit_session_creation(&execution) {
                                outbound
                                    .send_response(routing_error(id, &error).into()).await
                                    .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
                                continue;
                            }
                        }
                        let key = match &execution {
                            SessionExecutionTarget::Ssh { host, root } => {
                                RemoteKey::Ssh(host.clone(), root.clone())
                            }
                            SessionExecutionTarget::Provider {
                                provider_id,
                                workspace,
                                root,
                            } => RemoteKey::Provider {
                                provider_id: provider_id.clone(),
                                workspace: workspace.clone(),
                                root: root.clone(),
                            },
                            SessionExecutionTarget::Local { .. } => unreachable!(),
                        };
                        if remote.get(&key).is_some_and(|target| !target.is_alive()) {
                            remote.remove(&key);
                        }
                        if !remote.contains_key(&key) {
                            if remote.len() == MAX_REMOTE_TARGETS {
                                reject_remote_request(
                                    &request,
                                    &io::Error::new(
                                        io::ErrorKind::WouldBlock,
                                        "SSH target capacity exhausted",
                                    ),
                                    &catalogs,
                                    &outbound,
                                ).await?;
                                continue;
                            }
                            let remote_profile = match registry.remote_endpoint(&execution) {
                                Ok(profile) => profile,
                                Err(error) => {
                                    outbound
                                        .send_response(routing_error(id, &error).into()).await
                                        .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
                                    continue;
                                }
                            };
                            let initialize = initialize_request.as_ref().ok_or_else(|| {
                                io::Error::new(
                                    io::ErrorKind::InvalidData,
                                    "Session request before initialize",
                                )
                            })?;
                            let (target,worker) = RemoteTarget::prepare(
                                remote_profile,
                                initialize.clone(),
                                next_route_id,
                                remote_launch.clone(),
                                requests.budgets(),
                                outbound.clone(),
                                Arc::clone(&remote_sessions),
                                Arc::clone(&catalogs),
                                Arc::clone(&remote_pending),
                                ash_app_server_protocol::protocol::initialize::REQUIRED_SESSION_CAPABILITIES,
                            );
                            remote_workers.spawn_blocking(worker);
                            next_route_id += 1;
                            if catalog_subscribed {
                                let subscription = serde_json::json!({ "jsonrpc": "2.0", "id": ignored_request_id(next_ignored_id), "method": "session/catalog/subscribe", "params": {} });
                                next_ignored_id += 1;
                                if let Err(error) = target.send(subscription) {
                                    target.fail(&error, &catalogs, &outbound).await?;
                                }
                            }
                            remote.insert(key.clone(), target);
                        }
                        let target = remote.get(&key).expect("inserted SSH target");
                        let mut forwarded = request.clone();
                        if method == Some("session/create") {
                            forwarded["params"]["executionTarget"] =
                                serde_json::json!({"type":"local","root":key.root()});
                        }
                        if let Err(error) = target.send(forwarded.clone()) {
                            reject_remote_request(&forwarded, &error, &catalogs, &outbound).await?;
                        }
                        continue;
                    }
                };
                let output = outbound.clone();
                requests.dispatch(
                    Arc::clone(&target.server),
                    &target.connection,
                    raw,
                    move |response| async move {
                        output
                            .send_response(tag_route_response(response, 0).into()).await
                            .map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))
                    },
                ).await?;
            }
            Ok::<(), io::Error>(())
        }.await;
    profile
        .server
        .cancel_connection_requests(&profile.connection);
    for target in local.values_mut() {
        target.close();
    }
    // Close remote children before joining work: an incomplete SSH handshake or a blocked
    // pipe must not outlive the renderer that owns it.
    for target in remote.values() {
        target.close();
    }
    let mut local_result = Ok(());
    for target in local.values_mut() {
        if let Err(error) = target.join().await {
            local_result = Err(error);
        }
    }
    let request_result = requests.finish().await;
    profile.server.close_connection(profile.connection).await;
    let notification_result = notification_task.await.map_err(io::Error::other);
    for target in local.into_values() {
        target.dispose().await;
    }
    drop(remote);
    while let Some(result) = remote_workers.join_next().await {
        if let Err(error) = result {
            local_result = Err(io::Error::other(error));
        }
    }
    drop(outbound);
    let writer_result = writer_handle
        .await
        .map_err(|_| io::Error::other("Profile writer panicked"))?;
    result?;
    request_result?;
    local_result?;
    notification_result?;
    writer_result
}

/// Qualify only binary resource contracts, not unrelated call/dictation resource IDs.
fn tag_resource_handles(message: &mut Value, route_id: usize) {
    for path in ["/result/resourceId", "/result/resource/resourceId"] {
        let binary_contract = if path == "/result/resourceId" {
            message.pointer("/result/sha256").is_some()
                || message.pointer("/result/dataBase64").is_some()
        } else {
            message.pointer("/result/resource/sha256").is_some()
        };
        if !binary_contract {
            continue;
        }
        if let Some(value) = message.pointer_mut(path) {
            if let Some(id) = value.as_str() {
                *value = Value::String(GatewayHandleKind::Resource.encode(route_id, id));
            }
        }
    }
    if let Some(files) = message
        .pointer_mut("/result/files")
        .and_then(Value::as_array_mut)
    {
        for file in files {
            if file.pointer("/resource/sha256").is_none() {
                continue;
            }
            if let Some(id) = file.pointer_mut("/resource/resourceId") {
                if let Some(value) = id.as_str() {
                    *id = Value::String(GatewayHandleKind::Resource.encode(route_id, value));
                }
            }
        }
    }
}

fn tag_route_response(response: String, route_id: usize) -> String {
    let may_tag_git = route_id != 0
        && (response.contains(crate::server::SESSION_GIT_REPOSITORY_PREFIX)
            || response.contains(GatewayHandleKind::GitRepository.prefix()));
    if !may_tag_git && !response.contains("\"resourceId\"") {
        return response;
    }
    let Ok(mut message) = serde_json::from_str::<Value>(&response) else {
        return response;
    };
    let tagged_git = may_tag_git && tag_session_git_handles(&mut message, route_id);
    // Call/dictation results also use resourceId, but do not expose byte metadata.
    if message.pointer("/result/sha256").is_some()
        || message.pointer("/result/dataBase64").is_some()
        || message.pointer("/result/resource/sha256").is_some()
        || message
            .pointer("/result/files")
            .and_then(Value::as_array)
            .is_some_and(|files| {
                files
                    .iter()
                    .any(|file| file.pointer("/resource/sha256").is_some())
            })
    {
        tag_resource_handles(&mut message, route_id);
        message.to_string()
    } else if tagged_git {
        message.to_string()
    } else {
        response
    }
}

/// Routing only: the backend still checks connection ownership, path, policy and lifetime.
/// Each gateway wraps one layer so nested local/remote gateways keep their own authority.
#[derive(Clone, Copy)]
enum GatewayHandleKind {
    BrowserNetwork,
    Resource,
    DocumentRead,
    DocumentRename,
    GitRepository,
}

impl GatewayHandleKind {
    fn prefix(self) -> &'static str {
        match self {
            Self::BrowserNetwork => "gateway-browser-network:",
            Self::Resource => "gateway-resource:",
            Self::DocumentRead => "gateway-document:",
            Self::DocumentRename => "gateway-rename:",
            Self::GitRepository => "gateway-git:",
        }
    }

    fn field(self) -> &'static str {
        match self {
            Self::BrowserNetwork => "/params/networkToken",
            Self::Resource => "/params/resourceId",
            Self::DocumentRead => "/params/readAccess",
            Self::DocumentRename => "/params/access",
            Self::GitRepository => "/params/repositoryId",
        }
    }

    fn encode(self, route_id: usize, value: &str) -> String {
        format!("{}{route_id}:{value}", self.prefix())
    }

    fn decode(self, value: &str) -> Option<(usize, &str)> {
        let (route, inner) = value.strip_prefix(self.prefix())?.split_once(':')?;
        if inner.is_empty()
            || matches!(self, Self::GitRepository) && !self.is_session_git_handle(inner)
        {
            return None;
        }
        Some((route.parse().ok()?, inner))
    }

    fn is_session_git_handle(self, value: &str) -> bool {
        value.starts_with(crate::server::SESSION_GIT_REPOSITORY_PREFIX)
            || value.starts_with(Self::GitRepository.prefix())
    }

    fn for_request(request: &Value) -> Option<Self> {
        match request.get("method")?.as_str()? {
            "fs/readFile" if request.pointer(Self::DocumentRead.field())?.is_string() => {
                Some(Self::DocumentRead)
            }
            "browser/network/authorize" => Some(Self::BrowserNetwork),
            "textDocument/confirmRename" => Some(Self::DocumentRename),
            "resource/metadata" | "resource/read" | "resource/release" | "pdf/openResource" => {
                Some(Self::Resource)
            }
            method
                if method.starts_with("git/")
                    && request
                        .pointer(Self::GitRepository.field())?
                        .as_str()?
                        .starts_with(Self::GitRepository.prefix()) =>
            {
                Some(Self::GitRepository)
            }
            _ => None,
        }
    }

    fn owner_error(self, id: Value) -> String {
        let id = serde_json::from_value(id).expect("gateway validated request ID");
        let (code, name) = match self {
            Self::BrowserNetwork => {
                return serde_json::to_string(&JsonRpcSuccess::new(
                    id,
                    BrowserNetworkAuthorizeResult { allowed: false },
                ))
                .expect("valid browser network denial");
            }
            Self::Resource => (-32000, AppServerErrorName::ResourceNotOwner),
            Self::DocumentRead => (-32041, AppServerErrorName::FileSystemOperationFailed),
            Self::DocumentRename => (-32044, AppServerErrorName::FileSystemPermissionDenied),
            Self::GitRepository => (-32602, AppServerErrorName::GitRepositoryNotFound),
        };
        serde_json::to_string(&JsonRpcFailure::new(id, AppServerError::new(code, name)))
            .expect("valid handle owner error")
    }
}

// Git repositories discovered in a Session's directory runtime are connection-owned.
fn tag_session_git_handles(message: &mut Value, route_id: usize) -> bool {
    let kind = GatewayHandleKind::GitRepository;
    let mut changed = false;
    let mut tag = |id: &mut Value| {
        if let Some(value) = id.as_str()
            && kind.is_session_git_handle(value)
        {
            *id = Value::String(kind.encode(route_id, value));
            changed = true;
        }
    };
    for pointer in [
        "/result/repositoryId",
        "/result/status/repositoryId",
        "/params/status/repositoryId",
        "/params/repositoryId",
    ] {
        if let Some(id) = message.pointer_mut(pointer) {
            tag(id);
        }
    }
    for (pointer, field) in [
        ("/result/repositories", "id"),
        ("/result/statuses", "repositoryId"),
    ] {
        if let Some(entries) = message.pointer_mut(pointer).and_then(Value::as_array_mut) {
            for entry in entries {
                if let Some(id) = entry.get_mut(field) {
                    tag(id);
                }
            }
        }
    }
    changed
}

fn remote_key(profile: &RemoteProfile) -> RemoteKey {
    RemoteKey::Ssh(
        profile.target().host().as_str().to_owned(),
        profile.target().dir().as_str().to_owned(),
    )
}

fn read_remote_messages(
    mut reader: JsonlReader<impl BufRead>,
    key: RemoteKey,
    route_id: usize,
    alive: Arc<std::sync::atomic::AtomicBool>,
    outbound: OutboundSender,
    sessions: RemoteSessionIndex,
    catalogs: Catalogs,
    pending: RemotePending,
) {
    while let Ok(Some(raw)) = reader.read_message() {
        let Ok(mut message) = serde_json::from_str::<Value>(&raw) else {
            break;
        };
        if message.get("method").is_none() {
            let mut routes = pending.lock().unwrap();
            let accepted = message.get("id").and_then(|id| {
                let route = routes.get_mut(&route_id)?;
                let position = route
                    .ids
                    .iter()
                    .position(|(candidate, _)| candidate == id)?;
                Some(route.ids.remove(position))
            });
            // Failure and response delivery compete for the same pending ID. Once failure has
            // completed it, a buffered remote response must not produce a second terminal reply.
            if accepted.is_none() {
                continue;
            }
        }
        annotate_remote_sessions(&mut message, &key, &sessions);
        if message.get("method").and_then(Value::as_str) == Some("session/changed") {
            if let Some(session_id) = message.pointer("/params/sessionId").and_then(Value::as_str) {
                sessions
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .insert(session_id.to_owned(), key.clone());
            }
        }
        if let Some(id) = message.get("id").and_then(Value::as_u64) {
            if let Some(batch_id) = catalog_batch_id(id) {
                if let Some(merged) = complete_catalog(&catalogs, batch_id, message)
                    && outbound.send(merged.into()).is_err()
                {
                    break;
                }
                continue;
            }
            if id >= u64::MAX / 2 {
                continue;
            }
        }
        let output = if message.get("method").is_some() {
            tag_host_value(&mut message, route_id);
            message.to_string()
        } else {
            tag_route_response(message.to_string(), route_id)
        };
        if outbound.send(output.into()).is_err() {
            break;
        }
    }
    fail_remote_requests(
        route_id,
        &io::Error::new(io::ErrorKind::BrokenPipe, "SSH App Server disconnected"),
        &pending,
        &catalogs,
        &outbound,
    );
    alive.store(false, std::sync::atomic::Ordering::Release);
}

fn rejection(request: &Value, failure: &io::Error, catalogs: &Catalogs) -> Option<String> {
    let id = request.get("id")?.clone();
    let mut error = if failure.kind() == io::ErrorKind::WouldBlock {
        AppServerError::new(-32000, AppServerErrorName::ServerOverloaded)
    } else {
        AppServerError::new(-32603, AppServerErrorName::InternalError)
    };
    error.message.push_str(": ");
    error.message.push_str(&failure.to_string());
    let response = serde_json::to_string(&JsonRpcFailure::new(
        serde_json::from_value(id.clone()).expect("numeric remote request ID"),
        error,
    ))
    .expect("valid routing error");
    let number = id.as_u64()?;
    if let Some(batch_id) = catalog_batch_id(number) {
        let failure: Value = serde_json::from_str(&response).expect("valid routing error");
        return complete_catalog(catalogs, batch_id, failure);
    }
    (number < u64::MAX / 2).then_some(response)
}

async fn reject_remote_request(
    request: &Value,
    failure: &io::Error,
    catalogs: &Catalogs,
    outbound: &OutboundSender,
) -> io::Result<()> {
    if let Some(response) = rejection(request, failure, catalogs) {
        outbound.send_response(response.into()).await?;
    }
    Ok(())
}

fn catalog_request_id(batch_id: usize) -> u64 {
    u64::MAX - (batch_id as u64) * 2
}

fn ignored_request_id(sequence: usize) -> u64 {
    u64::MAX - ((sequence as u64) * 2 + 1)
}

fn catalog_batch_id(id: u64) -> Option<usize> {
    (id >= u64::MAX / 2 && (u64::MAX - id) % 2 == 0).then(|| ((u64::MAX - id) / 2) as usize)
}

fn fail_remote_requests(
    route_id: usize,
    failure: &io::Error,
    pending: &RemotePending,
    catalogs: &Catalogs,
    outbound: &OutboundSender,
) {
    for (id, _) in close_route(route_id, pending) {
        if let Some(response) = rejection(&serde_json::json!({"id":id}), failure, catalogs)
            && outbound.send(response.into()).is_err()
        {
            break;
        }
    }
}

// Closing a route and claiming its pending IDs must be atomic with response delivery.
fn close_route(route_id: usize, pending: &RemotePending) -> Vec<(Value, RequestLane)> {
    let mut pending = pending.lock().unwrap();
    let Some(route) = pending.get_mut(&route_id) else {
        return Vec::new();
    };
    route.closed = true;
    std::mem::take(&mut route.ids)
}

fn annotate_remote_sessions(value: &mut Value, key: &RemoteKey, sessions: &RemoteSessionIndex) {
    match value {
        Value::Object(object) => {
            if object
                .get("thread")
                .is_some_and(|thread| thread.get("threadId").is_some())
            {
                if let Some(root) = object
                    .get("directory")
                    .filter(|directory| {
                        directory.get("type").and_then(Value::as_str) == Some("local")
                    })
                    .and_then(|directory| directory.get("root"))
                    .and_then(Value::as_str)
                {
                    let directory = key.with_root(root.to_owned()).target();
                    object.insert(
                        "directory".into(),
                        serde_json::to_value(directory).expect("typed directory target"),
                    );
                }
            }
            if object.contains_key("threads") {
                if let Some(id) = object.get("sessionId").and_then(Value::as_str) {
                    let selected = key.with_root(
                        object
                            .get("executionTarget")
                            .and_then(|target| target.get("root"))
                            .and_then(Value::as_str)
                            .unwrap_or(key.root())
                            .to_owned(),
                    );
                    sessions
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .insert(id.to_owned(), selected.clone());
                    if let Some(threads) = object.get("threads").and_then(Value::as_array) {
                        let mut index = sessions
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        for thread in threads {
                            if let Some(thread_id) = thread.get("threadId").and_then(Value::as_str)
                            {
                                index.insert(thread_id.to_owned(), selected.clone());
                            }
                        }
                    }
                    object.insert(
                        "executionTarget".into(),
                        serde_json::to_value(selected.target()).expect("typed execution target"),
                    );
                }
            }
            for child in object.values_mut() {
                annotate_remote_sessions(child, key, sessions);
            }
        }
        Value::Array(array) => {
            for child in array {
                annotate_remote_sessions(child, key, sessions);
            }
        }
        _ => {}
    }
}

fn catalog_key(session: &Value) -> (u64, &str) {
    (
        session["manager"]["statusChangedAtUnixMs"]
            .as_u64()
            .unwrap_or_default(),
        session["sessionId"].as_str().unwrap_or_default(),
    )
}

fn complete_catalog(catalogs: &Catalogs, batch_id: usize, remote: Value) -> Option<String> {
    let mut catalogs = catalogs
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let pending = catalogs.get_mut(&batch_id)?;
    if let Some(error) = remote.get("error") {
        pending
            .response
            .as_object_mut()
            .expect("JSON-RPC response is an object")
            .remove("result");
        pending.response["error"] = error.clone();
    } else if pending.response.get("error").is_none() {
        pending.has_more |= remote
            .pointer("/result/nextCursor")
            .is_some_and(Value::is_object);
        if let (Some(sessions), Some(remote_sessions)) = (
            pending
                .response
                .pointer_mut("/result/sessions")
                .and_then(Value::as_array_mut),
            remote.pointer("/result/sessions").and_then(Value::as_array),
        ) {
            for session in remote_sessions {
                if !sessions
                    .iter()
                    .any(|existing| existing.get("sessionId") == session.get("sessionId"))
                {
                    sessions.push(session.clone());
                }
            }
        }
    }
    pending.remaining -= 1;
    if pending.remaining != 0 {
        return None;
    }
    let completed = catalogs
        .remove(&batch_id)
        .expect("completed catalog exists");
    drop(catalogs);
    let mut response = completed.response;
    if let Some(limit) = completed.page_limit
        && let Some(rows) = response
            .pointer_mut("/result/sessions")
            .and_then(Value::as_array_mut)
    {
        rows.sort_unstable_by(|a, b| catalog_key(b).cmp(&catalog_key(a)));
        let has_more = completed.has_more || rows.len() > limit;
        rows.truncate(limit);
        if has_more && let Some(last) = rows.last() {
            let (time, id) = catalog_key(last);
            let cursor = serde_json::json!({"statusChangedAtUnixMs":time,"sessionId":id});
            response["result"]["nextCursor"] = cursor;
        }
    }
    Some(response.to_string())
}

// Local notifications are still structured here. Only host calls and Git
// handles need connection-specific rewriting. Thread broadcasts keep their
// shared encoding through to the writer.
fn tag_local_notification(
    mut notification: crate::server::notification_queue::NotificationPayload,
    route_id: usize,
) -> String {
    if let crate::server::notification_queue::NotificationPayload::Direct(message) =
        &mut notification
    {
        tag_host_value(message, route_id);
    }
    notification.into_json()
}

// Browser host request IDs are scoped to an App Server connection. The renderer sees one
// connection, so the gateway includes the target identity and restores the original ID on reply.
fn tag_host_request(raw: String, route_id: usize) -> String {
    let Ok(mut message) = serde_json::from_str::<Value>(&raw) else {
        return raw;
    };
    if tag_host_value(&mut message, route_id) {
        message.to_string()
    } else {
        raw
    }
}

fn tag_host_value(message: &mut Value, route_id: usize) -> bool {
    if route_id != 0
        && matches!(
            message["method"].as_str(),
            Some("git/statusChanged" | "git/ignoreChanged")
        )
        && tag_session_git_handles(message, route_id)
    {
        return true;
    }
    if message.get("method").is_some() {
        if let Some(id) = message.get("id").and_then(Value::as_str) {
            let tagged = format!("browser-host:gateway:{route_id}:{id}");
            message["id"] = Value::String(tagged);
            let proof = match message["method"].as_str() {
                Some("browser/create" | "browser/observe" | "browser/perform") => {
                    let kind = GatewayHandleKind::BrowserNetwork;
                    Some((kind, kind.field()))
                }
                Some("textDocument/read" | "textDocument/references") => {
                    Some((GatewayHandleKind::DocumentRead, "/params/readAccess"))
                }
                Some("textDocument/prepareRename") => {
                    Some((GatewayHandleKind::DocumentRead, "/params/target/readAccess"))
                }
                Some("textDocument/applyRename") => {
                    Some((GatewayHandleKind::DocumentRename, "/params/access"))
                }
                _ => None,
            };
            if let Some((kind, field)) = proof
                && let Some(access) = message.pointer_mut(field)
                && let Some(value) = access.as_str()
            {
                *access = Value::String(kind.encode(route_id, value));
            }
            return true;
        }
    }
    false
}

fn untag_host_response(message: &Value) -> io::Result<(usize, Value)> {
    let id = message.get("id").and_then(Value::as_str).ok_or_else(|| {
        io::Error::new(io::ErrorKind::InvalidData, "Host response requires an ID")
    })?;
    let rest = id
        .strip_prefix("browser-host:gateway:")
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "Unknown host response ID"))?;
    let (route_id, original_id) = rest
        .split_once(':')
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "Invalid host response ID"))?;
    let route_id = route_id
        .parse::<usize>()
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "Invalid host response target"))?;
    let mut response = message.clone();
    response["id"] = Value::String(original_id.to_owned());
    Ok((route_id, response))
}

async fn selected_execution_target(
    registry: &ProfileAppServerRegistry,
    remote_sessions: &RemoteSessionIndex,
    request: &Value,
) -> Result<Option<SessionExecutionTarget>, String> {
    let method = request.get("method").and_then(Value::as_str);
    // Input origins are informational: Profile history must never follow Thread execution routes.
    if matches!(
        method.and_then(client_method),
        Some(
            ClientMethod::VoiceOptions
                | ClientMethod::VoiceStart
                | ClientMethod::VoiceStartCancel
                | ClientMethod::VoiceRead
                | ClientMethod::VoiceStop
                | ClientMethod::VoiceInterrupt
                | ClientMethod::VoiceRejectDelegation
                | ClientMethod::MessageHistoryAppend
                | ClientMethod::MessageHistoryRead
                | ClientMethod::MessageHistoryClear
        )
    ) {
        return Ok(None);
    }
    if method == Some("fs/resolvePath") {
        if let Some(path) = request
            .get("params")
            .and_then(|params| params.get("path"))
            .and_then(Value::as_str)
        {
            return registry.file_execution_target(Path::new(path)).await;
        }
        // Malformed requests still reach the typed filesystem boundary for InvalidParams.
        return Ok(None);
    }
    let folder_id = match method {
        Some("git/repositories") => request.pointer("/params/folders/0/dirId"),
        Some(method) if method.starts_with("language/") => request
            .pointer("/params/request/document/dirId")
            .or_else(|| request.pointer("/params/request/dirId"))
            .or_else(|| request.pointer("/params/document/dirId"))
            .or_else(|| request.pointer("/params/dirId")),
        Some("env/dir/read") => request.pointer("/params/dirId"),
        Some(method) if method.starts_with("terminal/") || method.starts_with("fs/") => {
            request.pointer("/params/dirId")
        }
        _ => None,
    };
    let folder_session =
        AppServer::session_directory_from_workspace_id(folder_id.and_then(Value::as_str))?
            .map(|(session, _)| Value::String(session.to_string()));
    let params = request.get("params");
    if method.is_some_and(|method| method.starts_with("browser/tcp/")) {
        return serde_json::from_value(
            params
                .and_then(|params| params.get("executionTarget"))
                .cloned()
                .unwrap_or(Value::Null),
        )
        .map_err(|error| error.to_string());
    }
    if method == Some("workflow/dispatch")
        && request
            .pointer("/params/destination/type")
            .and_then(Value::as_str)
            == Some("session")
    {
        return Ok(request
            .pointer("/params/destination/root")
            .and_then(Value::as_str)
            .map(|root| SessionExecutionTarget::Local { root: root.into() }));
    }
    if method == Some("session/create") {
        let selected: Option<SessionExecutionTarget> = serde_json::from_value(
            params
                .and_then(|params| params.get("executionTarget"))
                .cloned()
                .ok_or("Session creation requires an execution target")?,
        )
        .map_err(|error| error.to_string())?;
        return Ok(selected);
    }
    if method == Some("session/request")
        && let Some(params) = params
        && matches!(
            params["request"]["type"].as_str(),
            Some("bindDirectory" | "changeDirectory" | "clearDirectory")
        )
    {
        let session_id = SessionId::new(
            params["sessionId"]
                .as_str()
                .ok_or("Session ID is required")?,
        )
        .map_err(|error| error.to_string())?;
        let session = registry
            .local_session(&session_id)
            .await?
            .ok_or("Local Session is unavailable")?;
        if matches!(
            session.execution_target,
            Some(SessionExecutionTarget::Ssh { .. } | SessionExecutionTarget::Provider { .. })
        ) {
            return Err("Changing directories requires a local Session".into());
        }
        if params["request"]["type"] == "clearDirectory" {
            // Let the current owner settle directory history before it releases the binding.
            return Ok(session.execution_target);
        }
        let root = PathBuf::from(
            params["request"]["root"]
                .as_str()
                .ok_or("Directory is required")?,
        );
        if !root.is_absolute() {
            return Err("Directory must be absolute".into());
        }
        return Ok(Some(SessionExecutionTarget::Local { root }));
    }
    // Import authority is bound to its source directory's Session, including the grant
    // issued while reviewing on that Session's execution runtime. Ignore unrelated
    // top-level identity fields that are not part of these methods' contracts.
    let session_selector = match method {
        Some("workflow/dispatch") => request.pointer("/params/destination/sessionId"),
        Some("automation/write") => params
            .and_then(|p| p.get("definition"))
            .filter(|d| {
                d["condition"]["agentMerge"].is_object() && d["session"]["type"] == "continue"
            })
            .and_then(|d| d["session"].get("sessionId")),
        Some(
            "file/search/glob"
            | "file/search/glob/cancel"
            | "file/search/fuzzy"
            | "file/search/fuzzy/cancel",
        ) => params
            .and_then(|params| params.get("target"))
            .filter(|target| target["type"] == "session")
            .and_then(|target| target.get("sessionId")),
        Some("instructions/importPreview" | "instructions/import") => params
            .and_then(|params| params.get("directory"))
            .and_then(|directory| directory.get("sessionId")),
        _ => params
            .and_then(|params| {
                params.get("sessionId").or_else(|| {
                    params
                        .get("sessionDirectory")
                        .and_then(|directory| directory.get("sessionId"))
                })
            })
            .or(folder_session.as_ref()),
    };
    if let Some(session_id) = session_selector.and_then(Value::as_str) {
        let local_id = SessionId::new(session_id.to_owned()).map_err(|error| error.to_string())?;
        if let Some(session) = registry.local_session(&local_id).await? {
            // History lives in this profile even when its execution authority is SSH. Sending
            // its requests back to that host would reopen the retired Agent owner after import.
            return Ok(local_history_target(session.execution_target));
        }
        if let Some(key) = remote_sessions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(session_id)
            .cloned()
        {
            return Ok(Some(key.target()));
        }
        return Ok(None);
    }
    if let Some(thread_id) = params
        .and_then(|params| params.get("threadId"))
        .and_then(Value::as_str)
    {
        let local_id = ThreadId::new(thread_id.to_owned()).map_err(|error| error.to_string())?;
        if let Some(session) = registry.local_thread_session(&local_id).await? {
            return Ok(local_history_target(session.execution_target));
        }
        if let Some(key) = remote_sessions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(thread_id)
            .cloned()
        {
            return Ok(Some(key.target()));
        }
        return Ok(None);
    }
    Ok(None)
}

fn local_history_target(target: Option<SessionExecutionTarget>) -> Option<SessionExecutionTarget> {
    match target {
        Some(target @ SessionExecutionTarget::Local { .. }) => Some(target),
        Some(SessionExecutionTarget::Ssh { .. } | SessionExecutionTarget::Provider { .. })
        | None => None,
    }
}

fn local_request_error(id: Value, detail: &io::Error) -> String {
    let id = serde_json::from_value::<JsonRpcId>(id).expect("gateway validated request ID");
    let (code, name) = if detail.kind() == io::ErrorKind::WouldBlock {
        (-32000, AppServerErrorName::ServerOverloaded)
    } else {
        (-32603, AppServerErrorName::InternalError)
    };
    let mut error = AppServerError::new(code, name);
    error.message.push_str(": ");
    error.message.push_str(&detail.to_string());
    serde_json::to_string(&JsonRpcFailure::new(id, error)).expect("local routing error serializes")
}

fn routing_error(id: Value, detail: &str) -> String {
    let id = serde_json::from_value::<JsonRpcId>(id).unwrap_or(JsonRpcId::Null(()));
    let mut error = AppServerError::new(-32602, AppServerErrorName::InvalidParams);
    error.message.push_str(": ");
    error.message.push_str(detail);
    serde_json::to_string(&JsonRpcFailure::new(id, error))
        .expect("Profile routing error is valid JSON-RPC")
}

#[cfg(test)]
#[path = "gateway_tests.rs"]
mod tests;
