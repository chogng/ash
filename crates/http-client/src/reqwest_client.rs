use crate::HttpBodySink;
use crate::HttpClient;
use crate::HttpClientError;
use crate::HttpCompatibilityMode;
use crate::HttpConnectionFailure;
use crate::HttpHeader;
use crate::HttpMethod;
use crate::HttpRequest;
use crate::HttpResponse;
use crate::NetworkTargetPolicy;
use crate::OutboundNetworkSnapshot;
use crate::OutboundProxyRoute;
use crate::RedirectPolicy;
use crate::Timeout;
use crate::outbound_network::is_public_internet_ip;
use crate::request::ResponseReceivedAt;
use ash_async_utils::CancellationToken;
use reqwest::dns::Addrs;
use reqwest::dns::Name;
use reqwest::dns::Resolve;
use reqwest::dns::Resolving;
use rustls_platform_verifier::BuilderVerifierExt;
use std::io;
use std::net::IpAddr;
use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::OnceLock;
use url::Url;

/// Executes application HTTP requests on cancellable asynchronous I/O.
///
/// Dropping a request drops its network future. The caller owns the deadline and executor.
#[derive(Clone)]
pub struct ReqwestHttpClient {
    inner: Arc<ClientState>,
}

struct ClientState {
    network: OutboundNetworkSnapshot,
    resolution: Option<(String, Vec<SocketAddr>)>,
    pools: [ClientPool; 2],
}

#[derive(Default)]
struct ClientPool {
    http_direct: OnceLock<Result<reqwest::Client, HttpClientError>>,
    http_proxy: OnceLock<Result<reqwest::Client, HttpClientError>>,
    https_direct: OnceLock<Result<reqwest::Client, HttpClientError>>,
    https_proxy: OnceLock<Result<reqwest::Client, HttpClientError>>,
}

impl ReqwestHttpClient {
    pub fn with_config(config: crate::HttpClientConfig) -> Result<Self, HttpClientError> {
        Self::with_network(OutboundNetworkSnapshot::new(config)?)
    }

    /// Keeps reqwest's OS certificate verification for SDKs that own their HTTP framing.
    /// The provider is explicit so feature unification cannot pick another crypto backend.
    pub fn sdk_client_builder() -> Result<reqwest::ClientBuilder, HttpClientError> {
        let tls = rustls::ClientConfig::builder_with_provider(Arc::new(
            rustls::crypto::aws_lc_rs::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .and_then(|builder| builder.with_platform_verifier())
        .map_err(|_| {
            HttpClientError::InvalidConfiguration("failed to build HTTP transport".into())
        })?
        .with_no_client_auth();
        Ok(reqwest::Client::builder().tls_backend_preconfigured(tls))
    }

    pub fn with_network(network: OutboundNetworkSnapshot) -> Result<Self, HttpClientError> {
        if !matches!(network.timeouts().write(), Timeout::Disabled) {
            return Err(HttpClientError::InvalidConfiguration(
                "async HTTP transport does not support a separate write timeout".into(),
            ));
        }
        Ok(Self {
            inner: Arc::new(ClientState {
                network,
                resolution: None,
                pools: std::array::from_fn(|_| ClientPool::default()),
            }),
        })
    }

    /// Pin a separately resolved public host in a fresh pool. Keep the URL, TLS
    /// identity, port and live host policy of the original request.
    pub fn with_public_resolution(
        &self,
        host: &str,
        addresses: &[IpAddr],
    ) -> Result<Self, HttpClientError> {
        if self.inner.network.config().network_targets() != NetworkTargetPolicy::PublicInternetOnly
            || !matches!(url::Host::parse(host), Ok(url::Host::Domain(_)))
            || addresses.is_empty()
            || !addresses.iter().copied().all(is_public_internet_ip)
        {
            return Err(HttpClientError::InvalidRequest(
                "Expected a public DNS resolution".into(),
            ));
        }
        let addresses = addresses.iter().map(|ip| SocketAddr::new(*ip, 0)).collect();
        Ok(Self {
            inner: Arc::new(ClientState {
                network: self.inner.network.clone(),
                resolution: Some((host.to_owned(), addresses)),
                pools: std::array::from_fn(|_| ClientPool::default()),
            }),
        })
    }

    fn client_for(&self, url: &str) -> Result<reqwest::Client, HttpClientError> {
        let mode = self.inner.network.http_compatibility_mode();
        let pool = &self.inner.pools[match mode {
            HttpCompatibilityMode::Http2 => 0,
            HttpCompatibilityMode::Http1 => 1,
        }];
        match self.inner.network.proxy_route(url)? {
            OutboundProxyRoute::Direct if url.starts_with("https://") => pool
                .https_direct
                .get_or_init(|| self.build_client(None, TlsRoots::System, mode))
                .clone(),
            OutboundProxyRoute::Direct => pool
                .http_direct
                .get_or_init(|| self.build_client(None, TlsRoots::ConfiguredOnly, mode))
                .clone(),
            OutboundProxyRoute::Proxy(proxy)
                if url.starts_with("https://") || proxy.url().starts_with("https://") =>
            {
                pool.https_proxy
                    .get_or_init(|| self.build_client(Some(proxy.url()), TlsRoots::System, mode))
                    .clone()
            }
            OutboundProxyRoute::Proxy(proxy) => pool
                .http_proxy
                .get_or_init(|| {
                    self.build_client(Some(proxy.url()), TlsRoots::ConfiguredOnly, mode)
                })
                .clone(),
        }
    }

    fn build_client(
        &self,
        proxy: Option<&str>,
        roots: TlsRoots,
        mode: HttpCompatibilityMode,
    ) -> Result<reqwest::Client, HttpClientError> {
        let config = self.inner.network.config();
        let tls = match roots {
            TlsRoots::System => self.inner.network.rustls_client_config()?,
            TlsRoots::ConfiguredOnly => self.inner.network.tls_config_without_system_roots()?,
        };
        // Reqwest preserves preconfigured TLS, so the selected HTTP mode must own ALPN too.
        let mut tls = tls.as_ref().clone();
        tls.alpn_protocols = match mode {
            HttpCompatibilityMode::Http2 => vec![b"h2".to_vec(), b"http/1.1".to_vec()],
            HttpCompatibilityMode::Http1 => vec![b"http/1.1".to_vec()],
        };
        let mut builder = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .use_preconfigured_tls(tls)
            .pool_max_idle_per_host(
                config
                    .connection_pool()
                    .max_idle_connections_per_host()
                    .min(config.connection_pool().max_idle_connections()),
            );
        if mode == HttpCompatibilityMode::Http1 {
            builder = builder.http1_only();
        }
        if let Some(proxy) = proxy {
            builder = builder.proxy(reqwest::Proxy::all(proxy).map_err(|_| {
                HttpClientError::InvalidConfiguration("proxy URL is invalid".into())
            })?);
        }
        builder = builder.dns_resolver(Arc::new(ProductResolver(config.network_targets())));
        if let Some((host, addresses)) = &self.inner.resolution {
            builder = builder.resolve_to_addrs(host, addresses);
        }
        let timeouts = config.timeouts();
        if let Timeout::After(timeout) = timeouts.connect() {
            builder = builder.connect_timeout(timeout);
        }
        if let Timeout::After(timeout) = timeouts.read() {
            builder = builder.read_timeout(timeout);
        }
        builder.build().map_err(|_| {
            HttpClientError::InvalidConfiguration("failed to build HTTP transport".into())
        })
    }

    async fn run(
        &self,
        request: &HttpRequest,
        cancellation: &CancellationToken,
        mut sink: Option<&mut (dyn HttpBodySink + Send)>,
    ) -> Result<HttpResponse, HttpClientError> {
        cancellation.check().map_err(|_| cancelled())?;
        let initial = self.inner.network.policy().acquire(request.url())?;
        let work = self.run_with_deadline(request, &initial, cancellation, &mut sink);
        let timed = async {
            match self.inner.network.timeouts().overall() {
                Timeout::Disabled => work.await,
                Timeout::After(limit) => tokio::time::timeout(limit, work)
                    .await
                    .map_err(|_| HttpClientError::Connection(HttpConnectionFailure::Timeout))?,
            }
        };
        let result = tokio::select! {
            biased;
            _=cancellation.cancelled()=>return Err(cancelled()),
            result=timed=>result,
        };
        cancellation.check().map_err(|_| cancelled())?;
        initial.check()?;
        result
    }

    async fn run_with_deadline(
        &self,
        request: &HttpRequest,
        initial: &crate::NetworkPermit,
        cancellation: &CancellationToken,
        sink: &mut Option<&mut (dyn HttpBodySink + Send)>,
    ) -> Result<HttpResponse, HttpClientError> {
        let mut url = Url::parse(request.url())
            .map_err(|_| HttpClientError::InvalidRequest("request URL is invalid".into()))?;
        let mut method = request.method();
        let mut body = request.body().to_vec();
        let mut hops = 0;
        loop {
            initial.check()?;
            if self.inner.network.config().network_targets()
                == NetworkTargetPolicy::PublicInternetOnly
            {
                let address = match url.host() {
                    Some(url::Host::Ipv4(address)) => Some(std::net::IpAddr::V4(address)),
                    Some(url::Host::Ipv6(address)) => Some(std::net::IpAddr::V6(address)),
                    _ => None,
                };
                if address.is_some_and(|address| !is_public_internet_ip(address)) {
                    return Err(HttpClientError::Transport(
                        "target resolved to a non-public address".into(),
                    ));
                }
            }
            let permit = self.inner.network.policy().acquire(url.as_str())?;
            let client = self.client_for(url.as_str())?;
            let mut builder = client.request(method_name(method), url.as_str());
            for header in request.headers() {
                if hops == 0 || !is_sensitive_redirect_header(header) {
                    builder = builder.header(header.name(), header.value());
                }
            }
            builder = builder.body(std::mem::take(&mut body));
            let route = self.inner.network.proxy_route(url.as_str())?;
            let response = tokio::select! {
                biased;
                () = initial.revoked() => return Err(revoked()),
                () = permit.revoked() => return Err(revoked()),

                response = builder.send() => response.map_err(|error| connection_error(&error, &route))?,
            };
            initial.check()?;
            permit.check()?;
            if !request.rejects_redirects()
                && let RedirectPolicy::Follow { max_hops } = self.inner.network.config().redirects()
            {
                let next_method = match response.status().as_u16() {
                    301 | 302 => match method {
                        HttpMethod::Get => Some(method),
                        HttpMethod::Post | HttpMethod::Delete => Some(HttpMethod::Get),
                        HttpMethod::Patch | HttpMethod::Put => None,
                    },
                    303 => Some(HttpMethod::Get),
                    307 | 308 if method == HttpMethod::Get => Some(method),
                    _ => None,
                };
                if let (Some(next_method), Some(location)) = (
                    next_method,
                    response.headers().get(reqwest::header::LOCATION),
                ) {
                    if hops >= max_hops.get() {
                        return Err(HttpClientError::RedirectLimitExceeded);
                    }
                    let location = location.to_str().map_err(|_| {
                        HttpClientError::InvalidRequest("redirect URL is invalid".into())
                    })?;
                    let next = url.join(location).map_err(|_| {
                        HttpClientError::InvalidRequest("redirect URL is invalid".into())
                    })?;
                    if !matches!(next.scheme(), "http" | "https") {
                        return Err(HttpClientError::InvalidRequest(
                            "redirect URL must use HTTP or HTTPS".into(),
                        ));
                    }
                    url = next;
                    method = next_method;
                    hops += 1;
                    continue;
                }
            }
            let received_at = ResponseReceivedAt::now();
            let status = response.status().as_u16();
            let headers = response
                .headers()
                .iter()
                .filter_map(|(name, value)| {
                    value
                        .to_str()
                        .ok()
                        .map(|value| HttpHeader::new(name.as_str(), value))
                })
                .collect();
            let streaming = sink.is_some() && (200..300).contains(&status);
            let limit = if streaming {
                self.inner
                    .network
                    .config()
                    .streaming_response_body_limit()
                    .bytes()
                    .get()
            } else {
                self.inner
                    .network
                    .config()
                    .response_body_limit()
                    .bytes()
                    .get()
            };
            let mut response = response;
            let mut buffered = Vec::new();
            let mut total = 0usize;
            loop {
                let chunk = tokio::select! {
                    biased;
                    () = initial.revoked() => return Err(revoked()),
                    () = permit.revoked() => return Err(revoked()),

                    chunk = response.chunk() => chunk.map_err(|error| connection_error(&error, &route))?,
                };
                let Some(chunk) = chunk else { break };
                total = total.saturating_add(chunk.len());
                if total > limit {
                    return Err(HttpClientError::ResponseTooLarge);
                }
                initial.check()?;
                permit.check()?;
                if streaming && let Some(sink) = sink.as_deref_mut() {
                    cancellation.check().map_err(|_| cancelled())?;
                    sink.emit(&chunk)?;
                } else {
                    buffered.extend_from_slice(&chunk);
                }
            }
            initial.check()?;
            permit.check()?;
            return Ok(HttpResponse::with_received_at(
                status,
                headers,
                buffered,
                received_at,
            ));
        }
    }
}

#[derive(Clone, Copy)]
enum TlsRoots {
    System,
    ConfiguredOnly,
}

impl HttpClient for ReqwestHttpClient {
    fn send_async<'a>(
        &'a self,
        request: &'a HttpRequest,
        cancellation: &'a CancellationToken,
        sink: Option<&'a mut (dyn HttpBodySink + Send)>,
    ) -> crate::HttpFuture<'a> {
        Box::pin(self.run(request, cancellation, sink))
    }
}

struct ProductResolver(NetworkTargetPolicy);

impl Resolve for ProductResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_owned();
        let policy = self.0;
        Box::pin(async move {
            let addresses = tokio::net::lookup_host((host.as_str(), 0))
                .await
                .map_err(|_| Box::new(DnsFailure) as Box<dyn std::error::Error + Send + Sync>)?
                .collect::<Vec<_>>();
            if addresses.is_empty() {
                return Err(Box::new(DnsFailure) as Box<dyn std::error::Error + Send + Sync>);
            }
            if policy == NetworkTargetPolicy::PublicInternetOnly {
                validate_public_resolution(&addresses)?;
            }
            Ok(Box::new(addresses.into_iter()) as Addrs)
        })
    }
}

fn validate_public_resolution(addresses: &[SocketAddr]) -> Result<(), HttpClientError> {
    if !addresses.is_empty() && addresses.iter().all(|address| {
        matches!(address.ip(), IpAddr::V4(ip) if matches!(ip.octets(), [198, 18..=19, _, _]))
    }) {
        return Err(HttpClientError::Connection(HttpConnectionFailure::SyntheticDns));
    }
    if addresses.is_empty()
        || addresses
            .iter()
            .any(|addr| !is_public_internet_ip(addr.ip()))
    {
        return Err(HttpClientError::Transport(
            "target resolved to a non-public address".into(),
        ));
    }
    Ok(())
}

// Keep the DNS stage in the error chain; matching backend error text would depend
// on the OS and could expose hostnames or proxy credentials in a diagnostic.
#[derive(Debug)]
struct DnsFailure;

impl std::fmt::Display for DnsFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("DNS lookup failed")
    }
}

impl std::error::Error for DnsFailure {}

fn connection_error(error: &reqwest::Error, route: &OutboundProxyRoute) -> HttpClientError {
    let mut cause: Option<&(dyn std::error::Error + 'static)> = Some(error);
    while let Some(source) = cause {
        if let Some(failure) = source.downcast_ref::<HttpClientError>() {
            return failure.clone();
        }
        if source.is::<DnsFailure>() {
            return HttpClientError::Connection(HttpConnectionFailure::Dns);
        }
        if source.is::<rustls::Error>() {
            return HttpClientError::Connection(HttpConnectionFailure::Tls);
        }
        // std::io::Error::source skips the wrapped error itself. Inspect that
        // boundary explicitly so rustls and resolver stages retain their type.
        cause = if let Some(error) = source.downcast_ref::<io::Error>() {
            error.get_ref().map(|inner| inner as &dyn std::error::Error)
        } else {
            source.source()
        };
    }
    if error.is_timeout() {
        return HttpClientError::Connection(HttpConnectionFailure::Timeout);
    }
    if error.is_connect() {
        return HttpClientError::Connection(match route {
            OutboundProxyRoute::Direct => HttpConnectionFailure::Connect,
            OutboundProxyRoute::Proxy(_) => HttpConnectionFailure::Proxy,
        });
    }
    HttpClientError::Transport("request failed".into())
}

fn method_name(method: HttpMethod) -> reqwest::Method {
    match method {
        HttpMethod::Get => reqwest::Method::GET,
        HttpMethod::Post => reqwest::Method::POST,
        HttpMethod::Patch => reqwest::Method::PATCH,
        HttpMethod::Put => reqwest::Method::PUT,
        HttpMethod::Delete => reqwest::Method::DELETE,
    }
}

fn is_sensitive_redirect_header(header: &HttpHeader) -> bool {
    // Followed redirects discard the body and may select a different proxy route.
    [
        "authorization",
        "cookie",
        "proxy-authorization",
        "content-length",
        "content-type",
        "content-encoding",
        "transfer-encoding",
    ]
    .iter()
    .any(|name| header.name().eq_ignore_ascii_case(name))
}

fn revoked() -> HttpClientError {
    HttpClientError::InvalidRequest(
        "outbound HTTP request was revoked by application network policy".into(),
    )
}

fn cancelled() -> HttpClientError {
    HttpClientError::Transport("HTTP request cancelled".into())
}

#[cfg(test)]
#[path = "reqwest_client_tests.rs"]
mod tests;
