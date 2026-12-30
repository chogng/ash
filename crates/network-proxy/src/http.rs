use crate::NetworkMode;
use crate::NetworkProtocol;
use crate::NetworkRequest;
use crate::decision::Block;
use crate::decision::BlockReason;
use crate::decision::ConnectError;
use crate::server::Context;
use crate::server::HANDSHAKE_TIMEOUT;
use crate::websocket;
use crate::websocket::Handshake;
use bytes::Bytes;
use http_body_util::BodyExt;
use http_body_util::Full;
use http_body_util::combinators::UnsyncBoxBody;
use hyper::Method;
use hyper::Request;
use hyper::Response;
use hyper::StatusCode;
use hyper::body::Incoming;
use hyper::header::HeaderMap;
use hyper::header::HeaderName;
use hyper::header::HeaderValue;
use hyper::http::uri::Authority;
use hyper::service::service_fn;
use hyper_util::rt::TokioIo;
use hyper_util::rt::TokioTimer;
use std::io;
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpStream;
use tokio::sync::OwnedSemaphorePermit;
use tokio::time::timeout;

const RESPONSE_HEADER_TIMEOUT: Duration = Duration::from_secs(120);

type Error = Box<dyn std::error::Error + Send + Sync>;
type Body = UnsyncBoxBody<Bytes, Error>;

pub(crate) async fn serve(
    stream: TcpStream,
    context: Arc<Context>,
    permit: Arc<OwnedSemaphorePermit>,
) {
    let cancellation = context.cancellation.clone();
    let service = service_fn(move |request| {
        let context = Arc::clone(&context);
        let permit = Arc::clone(&permit);
        async move {
            let response = forward(request, Arc::clone(&context), permit).await;
            // Cancellation can complete inside a policy callback during this very poll.
            // A service error closes the transport without writing a denial or a 502.
            context.cancellation.check().map(|()| response)
        }
    });
    let mut builder = hyper::server::conn::http1::Builder::new();
    builder
        .timer(TokioTimer::new())
        .header_read_timeout(HANDSHAKE_TIMEOUT)
        .max_buf_size(32 * 1024);
    let connection = builder
        .serve_connection(TokioIo::new(stream), service)
        .with_upgrades();
    tokio::select! {
        biased;
        _ = cancellation.cancelled() => {},
        _ = connection => {},
    }
}

async fn forward(
    mut request: Request<Incoming>,
    context: Arc<Context>,
    permit: Arc<OwnedSemaphorePermit>,
) -> Response<Body> {
    let (target, handshake) = match target(&request) {
        Ok(target) => target,
        Err(_) => return error_response(StatusCode::BAD_REQUEST, "invalid proxy request"),
    };
    if request.headers().contains_key("x-unix-socket") {
        let block = context.reject(&target, BlockReason::UnixSocketUnsupported);
        return blocked(&target, block);
    }
    if context.policy.mode == NetworkMode::Limited
        && [
            "x-http-method-override",
            "x-http-method",
            "x-method-override",
        ]
        .iter()
        .any(|name| request.headers().contains_key(*name))
    {
        let block = context.reject(&target, BlockReason::MethodNotAllowed);
        return blocked(&target, block);
    }
    let upstream = match context.connect(&target).await {
        Ok(upstream) => upstream,
        Err(ConnectError::Blocked(block)) => return blocked(&target, block),
        Err(ConnectError::Upstream(error)) => {
            if error.kind() == io::ErrorKind::TimedOut {
                return error_response(StatusCode::GATEWAY_TIMEOUT, "upstream timed out");
            }
            return error_response(StatusCode::BAD_GATEWAY, "upstream connection failed");
        }
    };
    if request.method() == Method::CONNECT {
        tokio::spawn(async move {
            let _permit = permit;
            if let Ok(upgraded) = hyper::upgrade::on(request).await {
                let client = TokioIo::new(upgraded);
                #[cfg(feature = "host-https")]
                let (client, upstream) = {
                    let mut client = client;
                    let mut upstream = upstream;
                    if context.https_for(&target).is_some() {
                        let check = crate::host_https::check_client_hello(
                            &mut client,
                            &mut upstream,
                            target.host(),
                        );
                        tokio::select! {
                            _ = context.cancellation.cancelled() => return,
                            result = timeout(HANDSHAKE_TIMEOUT, check) => {
                                if !matches!(result, Ok(Ok(()))) {
                                    return;
                                }
                            }
                        }
                    }
                    (client, upstream)
                };
                crate::server::tunnel(client, upstream, context).await;
            }
        });
        return Response::new(full(""));
    }
    let (mut sender, connection) =
        match hyper::client::conn::http1::handshake(TokioIo::new(upstream)).await {
            Ok(connection) => connection,
            Err(_) => return error_response(StatusCode::BAD_GATEWAY, "upstream handshake failed"),
        };
    let cancellation = context.cancellation.clone();
    let driver_permit = Arc::clone(&permit);
    tokio::spawn(async move {
        let _permit = driver_permit;
        tokio::select! {
            biased;
            _ = cancellation.cancelled() => {},
            _ = connection.with_upgrades() => {},
        }
    });
    // A query can follow an authority with no explicit slash. Reuse the parsed components
    // so it is emitted with the root path instead of parsing the query as an authority.
    *request.uri_mut() = request
        .uri()
        .path_and_query()
        .cloned()
        .map(hyper::Uri::from)
        .unwrap_or_default();
    strip_hop_headers(request.headers_mut());
    request.headers_mut().insert(
        hyper::header::HOST,
        HeaderValue::from_str(&target.authority()).expect("validated authority"),
    );
    let upgrade = if let Some(handshake) = handshake {
        websocket::set_upgrade(request.headers_mut());
        Some((handshake, hyper::upgrade::on(&mut request)))
    } else {
        // Every new request must come back through the proxy for authorization.
        request
            .headers_mut()
            .insert(hyper::header::CONNECTION, HeaderValue::from_static("close"));
        None
    };
    let request = request.map(stream_body);
    match timeout(RESPONSE_HEADER_TIMEOUT, sender.send_request(request)).await {
        Ok(Ok(mut response)) if response.status() == StatusCode::SWITCHING_PROTOCOLS => {
            let Some((handshake, downstream)) = upgrade else {
                return error_response(StatusCode::BAD_GATEWAY, "unexpected upstream upgrade");
            };
            if handshake.validate_response(&response).is_err() {
                return error_response(StatusCode::BAD_GATEWAY, "invalid WebSocket response");
            }
            let upstream = hyper::upgrade::on(&mut response);
            strip_hop_headers(response.headers_mut());
            websocket::set_upgrade(response.headers_mut());
            tokio::spawn(websocket::relay(downstream, upstream, context, permit));
            response.map(|_| full(""))
        }
        Ok(Ok(mut response)) => {
            strip_hop_headers(response.headers_mut());
            response.map(stream_body)
        }
        Ok(_) => error_response(StatusCode::BAD_GATEWAY, "upstream request failed"),
        Err(_) => error_response(StatusCode::GATEWAY_TIMEOUT, "upstream timed out"),
    }
}

fn stream_body(body: Incoming) -> Body {
    // Trailer declarations are hop-specific. Do not forward undeclared fields, including
    // credentials or headers named by Connection, after stripping the original declaration.
    body.map_frame(|mut frame| {
        if let Some(trailers) = frame.trailers_mut() {
            trailers.clear();
        }
        frame
    })
    .map_err(|error| -> Error { Box::new(error) })
    .boxed_unsync()
}

fn destination(
    protocol: NetworkProtocol,
    authority: &Authority,
    default: Option<u16>,
) -> io::Result<NetworkRequest> {
    // Parsing just port_u16 would also return None on an invalid or overflowing port.
    let host = authority.host();
    let suffix = authority.as_str().strip_prefix(host).ok_or_else(invalid)?;
    let port = if suffix.is_empty() {
        default.ok_or_else(invalid)?
    } else {
        let digits = suffix.strip_prefix(':').ok_or_else(invalid)?;
        if !digits.bytes().all(|c| c.is_ascii_digit()) {
            return Err(invalid());
        }
        digits.parse().map_err(|_| invalid())?
    };
    NetworkRequest::new(protocol, host, port)
}

fn target<B>(request: &Request<B>) -> io::Result<(NetworkRequest, Option<Handshake>)> {
    let uri = request.uri();
    let headers = request.headers();
    let handshake = Handshake::parse(request)?;
    let mut hosts = headers.get_all(hyper::header::HOST).iter();
    let host = hosts
        .next()
        .map(|value| Authority::try_from(value.as_bytes()).map_err(|_| invalid()))
        .transpose()?;
    if hosts.next().is_some() {
        return Err(invalid());
    }
    let connect = request.method() == Method::CONNECT;
    let (protocol, default_port, target) = if connect {
        if uri.scheme().is_some()
            || uri.path_and_query().is_some()
            || headers.contains_key(hyper::header::TRANSFER_ENCODING)
            || headers
                .get(hyper::header::CONTENT_LENGTH)
                .is_some_and(|value| value != "0")
        {
            return Err(invalid());
        }
        (
            NetworkProtocol::HttpsConnect,
            443,
            uri.authority().ok_or_else(invalid)?,
        )
    } else {
        let authority = match (uri.scheme_str(), uri.authority()) {
            (Some("http"), Some(authority)) => authority,
            (Some(scheme), Some(authority))
                if handshake.is_some() && scheme.eq_ignore_ascii_case("ws") =>
            {
                authority
            }
            (None, None)
                if uri.path().starts_with('/')
                    || (request.method() == Method::OPTIONS && uri.path() == "*") =>
            {
                host.as_ref().ok_or_else(invalid)?
            }
            _ => return Err(invalid()),
        };
        let protocol = if handshake.is_some() {
            NetworkProtocol::WebSocket
        } else {
            NetworkProtocol::Http
        };
        (protocol, 80, authority)
    };
    let target = destination(protocol, target, (!connect).then_some(default_port))?;
    if let Some(header) = host
        && destination(protocol, &header, Some(default_port))? != target
    {
        return Err(invalid());
    }
    if connect {
        Ok((target, None))
    } else {
        Ok((target.with_method(request.method().as_str()), handshake))
    }
}

fn strip_hop_headers(headers: &mut HeaderMap) {
    let named = headers
        .get_all(hyper::header::CONNECTION)
        .iter()
        .chain(headers.get_all("proxy-connection").iter())
        .flat_map(|value| value.as_bytes().split(|byte| *byte == b','))
        .filter_map(|name| HeaderName::from_bytes(name.trim_ascii()).ok())
        .collect::<Vec<_>>();
    for name in named {
        headers.remove(name);
    }
    for name in [
        "connection",
        "proxy-connection",
        "proxy-authorization",
        "proxy-authenticate",
        "proxy-authentication-info",
        "x-openai-internal-tool-call-id",
        "x-proxy-error",
        "keep-alive",
        "te",
        "trailer",
        "transfer-encoding",
        "upgrade",
    ] {
        headers.remove(name);
    }
}

fn full(value: &str) -> Body {
    Full::new(Bytes::copy_from_slice(value.as_bytes()))
        .map_err(|never| match never {})
        .boxed_unsync()
}

fn error_response(status: StatusCode, message: &str) -> Response<Body> {
    Response::builder()
        .status(status)
        .header(hyper::header::CONTENT_TYPE, "text/plain")
        .header("x-proxy-error", "proxy-request-failed")
        .body(full(message))
        .expect("static error headers")
}

fn blocked(target: &NetworkRequest, block: Block) -> Response<Body> {
    let (header, message) = match block.reason {
        BlockReason::Denied => ("blocked-by-denylist", "Destination explicitly denied."),
        BlockReason::NotAllowed => ("blocked-by-allowlist", "Destination has no matching grant."),
        BlockReason::NotAllowedLocal => (
            "blocked-by-allowlist",
            "Local network access is restricted.",
        ),
        BlockReason::MethodNotAllowed => (
            "blocked-by-method-policy",
            "Limited mode requires a read-only HTTP request.",
        ),
        BlockReason::MitmRequired => (
            "blocked-by-mitm-required",
            "This mode requires TLS inspection, which is unavailable.",
        ),
        BlockReason::PolicyDenied => (
            "blocked-by-policy",
            "The host did not authorize this request.",
        ),
        BlockReason::UnixSocketUnsupported => (
            "blocked-by-policy",
            "Unix socket forwarding is unavailable.",
        ),
        BlockReason::UpstreamRestricted => (
            "blocked-by-policy",
            "This destination cannot use the configured upstream proxy.",
        ),
    };
    let response = Response::builder()
        .status(StatusCode::FORBIDDEN)
        .header("x-proxy-error", header);
    if matches!(
        target.protocol(),
        NetworkProtocol::Http | NetworkProtocol::WebSocket
    ) {
        let json = serde_json::json!({
            "status": "blocked",
            "host": target.host(),
            "port": target.port(),
            "protocol": target.protocol().as_str(),
            "decision": block.decision.as_str(),
            "source": block.source.as_str(),
            "reason": block.reason.as_str(),
            "message": message,
        });
        response
            .header(hyper::header::CONTENT_TYPE, "application/json")
            .body(full(&json.to_string()))
    } else {
        response
            .header(hyper::header::CONTENT_TYPE, "text/plain")
            .body(full(message))
    }
    .expect("static policy headers")
}

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, "invalid proxy authority")
}
