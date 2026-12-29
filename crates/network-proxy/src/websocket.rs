//! Validate both HTTP/1.1 handshakes before handing either stream to the relay.

use crate::server::Context;
use crate::server::HANDSHAKE_TIMEOUT;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use hyper::Method;
use hyper::Request;
use hyper::Response;
use hyper::Version;
use hyper::header;
use hyper::header::HeaderMap;
use hyper::header::HeaderName;
use hyper::header::HeaderValue;
use hyper::upgrade::OnUpgrade;
use hyper_util::rt::TokioIo;
use std::collections::BTreeSet;
use std::io;
use std::sync::Arc;
use tokio::io::copy;
use tokio::io::split;
use tokio::sync::OwnedSemaphorePermit;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;

pub(crate) struct Handshake {
    accept: String,
    protocols: BTreeSet<Vec<u8>>,
}

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "invalid WebSocket handshake")
}

fn single(headers: &HeaderMap, name: HeaderName) -> io::Result<&HeaderValue> {
    let mut values = headers.get_all(name).iter();
    let value = values.next().ok_or_else(invalid)?;
    if values.next().is_some() {
        return Err(invalid());
    }
    Ok(value)
}

fn tokens(headers: &HeaderMap, name: HeaderName) -> impl Iterator<Item = &[u8]> {
    headers
        .get_all(name)
        .iter()
        .flat_map(|field| field.as_bytes().split(|byte| *byte == b','))
        .map(<[u8]>::trim_ascii)
}

fn upgrades(headers: &HeaderMap) -> bool {
    tokens(headers, header::CONNECTION).any(|token| token.eq_ignore_ascii_case(b"upgrade"))
}

fn validate_upgrade(headers: &HeaderMap) -> io::Result<()> {
    if !upgrades(headers)
        || !single(headers, header::UPGRADE)?
            .as_bytes()
            .eq_ignore_ascii_case(b"websocket")
        || headers.contains_key(header::TRANSFER_ENCODING)
        || headers.contains_key(header::TRAILER)
        || headers.contains_key("http2-settings")
    {
        return Err(invalid());
    }
    // A hop field must not erase a checked handshake field during forwarding.
    for token in tokens(headers, header::CONNECTION)
        .chain(tokens(headers, HeaderName::from_static("proxy-connection")))
    {
        let name = HeaderName::from_bytes(token).map_err(|_| invalid())?;
        if name == "close" || name == header::HOST || name.as_str().starts_with("sec-websocket-") {
            return Err(invalid());
        }
    }
    Ok(())
}

impl Handshake {
    pub(crate) fn parse<B>(request: &Request<B>) -> io::Result<Option<Self>> {
        let headers = request.headers();
        if !headers.contains_key(header::UPGRADE)
            && !upgrades(headers)
            && !headers
                .keys()
                .any(|key| key.as_str().starts_with("sec-websocket-"))
            && !request
                .uri()
                .scheme_str()
                .is_some_and(|scheme| scheme.eq_ignore_ascii_case("ws"))
        {
            return Ok(None);
        }
        validate_upgrade(headers)?;
        if request.method() != Method::GET
            || request.version() != Version::HTTP_11
            || !headers.contains_key(header::HOST)
            || headers.contains_key(header::EXPECT)
            || headers.contains_key(header::SEC_WEBSOCKET_ACCEPT)
            || headers
                .get(header::CONTENT_LENGTH)
                .is_some_and(|length| length != "0")
            || single(headers, header::SEC_WEBSOCKET_VERSION)? != "13"
        {
            return Err(invalid());
        }
        let key = single(headers, header::SEC_WEBSOCKET_KEY)?.as_bytes();
        if key.len() != 24 || STANDARD.decode_slice(key, &mut [0; 16]) != Ok(16) {
            return Err(invalid());
        }
        let mut protocols = BTreeSet::new();
        for protocol in tokens(headers, header::SEC_WEBSOCKET_PROTOCOL) {
            // Subprotocols are case-sensitive HTTP tokens.
            if HeaderName::from_bytes(protocol).is_err() || !protocols.insert(protocol.to_vec()) {
                return Err(invalid());
            }
        }
        Ok(Some(Self {
            accept: derive_accept_key(key),
            protocols,
        }))
    }

    pub(crate) fn validate_response<B>(&self, response: &Response<B>) -> io::Result<()> {
        let headers = response.headers();
        validate_upgrade(headers)?;
        if response.version() != Version::HTTP_11
            || headers.contains_key(header::CONTENT_LENGTH)
            || headers.contains_key(header::SEC_WEBSOCKET_EXTENSIONS)
            || headers.contains_key(header::SEC_WEBSOCKET_KEY)
            || single(headers, header::SEC_WEBSOCKET_ACCEPT)?.as_bytes() != self.accept.as_bytes()
        {
            return Err(invalid());
        }
        if headers.contains_key(header::SEC_WEBSOCKET_PROTOCOL)
            && !self
                .protocols
                .contains(single(headers, header::SEC_WEBSOCKET_PROTOCOL)?.as_bytes())
        {
            return Err(invalid());
        }
        Ok(())
    }
}

pub(crate) fn set_upgrade(headers: &mut HeaderMap) {
    // Never negotiate compression or extensions on behalf of either peer.
    headers.remove(header::SEC_WEBSOCKET_EXTENSIONS);
    headers.insert(header::CONNECTION, HeaderValue::from_static("Upgrade"));
    headers.insert(header::UPGRADE, HeaderValue::from_static("websocket"));
}

pub(crate) async fn relay(
    downstream: OnUpgrade,
    upstream: OnUpgrade,
    context: Arc<Context>,
    _permit: Arc<OwnedSemaphorePermit>,
) {
    let both = async { tokio::try_join!(downstream, upstream) };
    let (client, server) = tokio::select! {
        biased;
        _ = context.cancellation.cancelled() => return,
        result = timeout(HANDSHAKE_TIMEOUT, both) => match result {
            Ok(Ok(peers)) => peers,
            _ => return,
        }
    };
    // Hyper's upgraded streams retain any bytes coalesced with the handshake.
    // An EOF from either peer ends the WebSocket and releases the connection slot.
    let (mut client_in, mut client_out) = split(TokioIo::new(client));
    let (mut server_in, mut server_out) = split(TokioIo::new(server));
    tokio::select! {
        biased;
        _ = context.cancellation.cancelled() => {},
        _ = copy(&mut client_in, &mut server_out) => {},
        _ = copy(&mut server_in, &mut client_out) => {},
    }
}
