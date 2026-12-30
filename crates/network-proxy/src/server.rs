use crate::NetworkDecision;
use crate::NetworkDecisionSource;
use crate::NetworkPolicyAuditEvent;
use crate::NetworkPolicyAuditObserver;
use crate::NetworkPolicyDecision;
use crate::NetworkPolicyHandle;
use crate::NetworkProxyConfig;
use crate::NetworkRequest;
use crate::config::Admission;
use crate::config::Policy;
use crate::decision::Block;
use crate::decision::BlockReason;
use crate::decision::ConnectError;
use crate::tcp_upstream;
use crate::tcp_upstream::Upstream;
use ash_async_utils::CancellationSource;
use ash_async_utils::CancellationToken;
use std::io;
use std::net::Ipv4Addr;
use std::process::Command;
use std::sync::Arc;
use std::thread;
use std::time::Duration;
use std::time::SystemTime;
use tokio::io::copy_bidirectional;
use tokio::net::TcpListener;
use tokio::net::TcpStream;
use tokio::sync::Mutex;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;
use tokio::time::timeout;

pub(crate) const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_CONNECTIONS: usize = 64;

/// Static settings and optional host hooks are frozen before binding the listener.
/// With no grants or decider, every request is blocked.
#[derive(Default)]
pub struct NetworkProxyBuilder {
    config: NetworkProxyConfig,
    #[cfg(feature = "host-https")]
    host_https: Option<crate::host_https::HostHttps>,
    decider: Option<NetworkPolicyHandle>,
    observer: Option<NetworkPolicyAuditObserver>,
}

impl NetworkProxyBuilder {
    pub fn config(mut self, config: NetworkProxyConfig) -> Self {
        self.config = config;
        self
    }

    pub fn policy_decider(mut self, policy: NetworkPolicyHandle) -> Self {
        self.decider = Some(policy);
        self
    }

    pub fn policy_audit_observer(mut self, observer: NetworkPolicyAuditObserver) -> Self {
        self.observer = Some(observer);
        self
    }

    /// Snapshot the execution host's HTTPS routes for individually approved plugin hosts.
    /// Explicit execution gateways take precedence. Children never receive upstream settings.
    #[cfg(feature = "host-https")]
    pub fn host_https(mut self) -> io::Result<Self> {
        self.host_https = Some(crate::host_https::HostHttps::new()?);
        Ok(self)
    }

    pub fn start(self, parent: &CancellationToken) -> io::Result<NetworkProxy> {
        let policy = Policy::compile(&self.config)?;
        if parent.is_cancelled() {
            return Err(interrupted());
        }
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let port = listener.local_addr()?.port();
        if policy
            .tcp_upstream_proxy
            .is_some_and(|proxy| proxy.conflicts_with_listener(port))
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "the upstream proxy cannot be the execution listener",
            ));
        }
        listener.set_nonblocking(true)?;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        let listener = {
            let _entered = runtime.enter();
            TcpListener::from_std(listener)?
        };
        let cancellation = parent.child_source();
        let context = Arc::new(Context {
            policy,
            #[cfg(feature = "host-https")]
            host_https: self.host_https,
            decider: self.decider,
            observer: self.observer,
            cancellation: cancellation.token(),
            policy_gate: Mutex::new(()),
            proxy_port: port,
        });
        let worker = thread::Builder::new()
            .name("network-proxy".into())
            .spawn(move || runtime.block_on(serve(listener, context)))?;
        Ok(NetworkProxy {
            port,
            cancellation,
            worker: Some(worker),
        })
    }
}

/// Owns the listeners and every connection for one process execution.
///
/// Dropping this value cancels pending policy requests, closes tunnels and listeners, and joins
/// its runtime thread. It must outlive the child process, including process-tree termination.
pub struct NetworkProxy {
    port: u16,
    cancellation: CancellationSource,
    worker: Option<thread::JoinHandle<()>>,
}

impl NetworkProxy {
    pub fn builder() -> NetworkProxyBuilder {
        NetworkProxyBuilder::default()
    }

    /// Serves HTTP, WebSocket, CONNECT and SOCKS5 on one execution-owned loopback endpoint.
    pub fn start(policy: NetworkPolicyHandle, parent: &CancellationToken) -> io::Result<Self> {
        Self::builder().policy_decider(policy).start(parent)
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn environment(&self) -> crate::ProxyEnvironment {
        crate::ProxyEnvironment::new(self.port.try_into().expect("bound proxy port"))
    }

    /// Replaces inherited proxy routes for this child without changing the host environment.
    pub fn apply_to_command(&self, command: &mut Command) {
        self.environment().apply_to_command(command);
    }
}

impl Drop for NetworkProxy {
    fn drop(&mut self) {
        self.cancellation.cancel();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

pub(crate) struct Context {
    pub(crate) policy: Policy,
    #[cfg(feature = "host-https")]
    host_https: Option<crate::host_https::HostHttps>,
    decider: Option<NetworkPolicyHandle>,
    observer: Option<NetworkPolicyAuditObserver>,
    pub(crate) cancellation: CancellationToken,
    policy_gate: Mutex<()>,
    proxy_port: u16,
}

impl Context {
    fn observe(
        &self,
        request: &NetworkRequest,
        source: NetworkDecisionSource,
        decision: NetworkDecision,
    ) {
        if let Some(observer) = &self.observer {
            let _ = observer.try_send(NetworkPolicyAuditEvent {
                timestamp: SystemTime::now(),
                request: request.clone(),
                source,
                decision,
            });
        }
    }

    pub(crate) fn reject(&self, request: &NetworkRequest, block: impl Into<Block>) -> Block {
        let block = block.into();
        if self.observer.is_some() {
            let reason = block.reason.as_str();
            let decision = match block.decision {
                NetworkPolicyDecision::Deny => NetworkDecision::deny(reason),
                NetworkPolicyDecision::Ask => NetworkDecision::ask(reason),
            };
            self.observe(request, block.source, decision);
        }
        block
    }

    async fn review(&self, request: &NetworkRequest) -> Result<(), Block> {
        let Some(decider) = &self.decider else {
            return Err(BlockReason::NotAllowed.into());
        };
        // A turn has one interactive request at a time. DNS and forwarding are independent.
        let _gate = self.policy_gate.lock().await;
        let cancellation = self.cancellation.child_source();
        let mut pending = decider.decide(request.clone(), cancellation.token());
        // Signal cancellation before dropping a pending decision on client disconnect.
        let _cancel = cancellation.cancel_on_drop();
        match pending.as_mut().await {
            NetworkDecision::Allow => Ok(()),
            NetworkDecision::Deny(_) => Err(BlockReason::PolicyDenied.into()),
            NetworkDecision::Ask(_) => Err(Block {
                reason: BlockReason::NotAllowed,
                decision: NetworkPolicyDecision::Ask,
                source: NetworkDecisionSource::Decider,
            }),
        }
    }

    pub(crate) async fn connect(&self, request: &NetworkRequest) -> Result<Upstream, ConnectError> {
        tokio::select! {
            biased;
            _ = self.cancellation.cancelled() => Err(interrupted().into()),
            result = self.connect_authorized(request) => result.map_err(|error| match error {
                ConnectError::Blocked(block) => ConnectError::Blocked(self.reject(request, block)),
                ConnectError::Upstream(_) => error,
            }),
        }
    }

    #[cfg(feature = "host-https")]
    pub(crate) fn https_for(
        &self,
        request: &NetworkRequest,
    ) -> Option<&crate::host_https::HostHttps> {
        self.host_https.as_ref().filter(|_| {
            self.policy.tcp_upstream_proxy.is_none()
                && request.protocol() == crate::NetworkProtocol::HttpsConnect
                && request.port() == 443
        })
    }

    async fn connect_authorized(&self, request: &NetworkRequest) -> Result<Upstream, ConnectError> {
        // DNS is also outbound traffic. Reject unapproved hosts before consulting the resolver.
        let admission = self
            .policy
            .check_target(request, self.proxy_port)
            .map_err(Block::from)?;
        let source = match admission {
            Admission::Allow => NetworkDecisionSource::BaselinePolicy,
            Admission::Review => {
                let decision = self.review(request).await;
                // A decider can finish and cancel its execution in the same poll.
                // Observe revocation before reporting a decision or performing DNS.
                self.cancellation.check().map_err(|_| interrupted())?;
                decision?;
                NetworkDecisionSource::Decider
            }
        };

        let addresses = timeout(
            HANDSHAKE_TIMEOUT,
            tokio::net::lookup_host((request.host(), request.port())),
        )
        .await
        .map_err(io::Error::from)??
        .collect::<Vec<_>>();
        if addresses.is_empty() {
            return Err(io::Error::other("network target has no addresses").into());
        }
        let check_direct = || {
            self.policy
                .check_addresses(request, self.proxy_port, &addresses)
                .map_err(Block::from)
        };
        #[cfg(feature = "host-https")]
        let route = if source == NetworkDecisionSource::Decider
            && let Some(host) = self.https_for(request)
        {
            Some(
                timeout(
                    HANDSHAKE_TIMEOUT,
                    host.route(request, self.proxy_port, &addresses, &self.policy),
                )
                .await
                .map_err(io::Error::from)?
                .map_err(Block::from)?,
            )
        } else {
            check_direct()?;
            None
        };
        #[cfg(not(feature = "host-https"))]
        check_direct()?;
        self.cancellation.check().map_err(|_| interrupted())?;
        self.observe(request, source, NetworkDecision::Allow);
        // Direct connections and mandatory execution gateways use only the checked sockets.
        Ok(timeout(HANDSHAKE_TIMEOUT, async {
            #[cfg(feature = "host-https")]
            if let Some(route) = route {
                return route.connect(&addresses).await;
            }
            tcp_upstream::connect(self.policy.tcp_upstream_proxy, &addresses).await
        })
        .await
        .map_err(io::Error::from)??)
    }
}

fn interrupted() -> io::Error {
    io::Error::new(io::ErrorKind::Interrupted, "network execution ended")
}

async fn serve(listener: TcpListener, context: Arc<Context>) {
    let permits = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    let mut connections = JoinSet::new();
    loop {
        tokio::select! {
            biased;
            _ = context.cancellation.cancelled() => break,
            Some(_) = connections.join_next(), if !connections.is_empty() => {},
            result = listener.accept() => match result {
                Ok((stream, _)) => {
                    if let Ok(permit) = Arc::clone(&permits).try_acquire_owned() {
                        connections.spawn(serve_shared(stream, Arc::clone(&context), Arc::new(permit)));
                    }
                }
                Err(_) => break,
            },
        }
    }
    connections.abort_all();
    while connections.join_next().await.is_some() {}
}

async fn serve_shared(
    stream: TcpStream,
    context: Arc<Context>,
    permit: Arc<tokio::sync::OwnedSemaphorePermit>,
) {
    let mut first = [0];
    if !matches!(
        timeout(HANDSHAKE_TIMEOUT, stream.peek(&mut first)).await,
        Ok(Ok(1))
    ) {
        return;
    }
    if first[0] == 5 {
        let _ = crate::socks::serve(stream, context).await;
    } else {
        crate::http::serve(stream, context, Arc::clone(&permit)).await;
    }
}

pub(crate) async fn tunnel<A>(mut client: A, mut upstream: Upstream, context: Arc<Context>)
where
    A: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    tokio::select! {
        biased;
        _ = context.cancellation.cancelled() => {},
        _ = copy_bidirectional(&mut client, &mut upstream) => {},
    }
}
