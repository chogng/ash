//! Backend-only connector OAuth messages. Connector credentials are opaque to the product account catalog.
use serde::Deserialize;
use serde::Serialize;
use url::Url;

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct GitHubBrokeredOAuthConfig {
    pub broker_base_url: Url,
    pub client_id: String,
    pub scopes: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct GitHubDeviceOAuthConfig {
    pub client_id: String,
    pub scopes: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub enum GitHubConnectorRequest {
    Browser {
        config: GitHubBrokeredOAuthConfig,
        action: BrowserAction,
    },
    Device {
        config: GitHubDeviceOAuthConfig,
        action: DeviceAction,
    },
}

#[derive(Serialize, Deserialize)]
pub enum BrowserAction {
    Authorize {
        redirect_uri: String,
        state: String,
        challenge: String,
    },
    Exchange {
        redirect_uri: String,
        code: Vec<u8>,
        verifier: String,
    },
    Refresh(Vec<u8>),
    Revoke(Vec<u8>),
}

#[derive(Serialize, Deserialize)]
pub enum DeviceAction {
    Start,
    Poll(Vec<u8>),
}

#[derive(Serialize, Deserialize)]
pub struct ConnectorGrant {
    pub account_id: String,
    pub account_display_name: String,
    pub runtime_secret: Vec<u8>,
    pub secret: Vec<u8>,
}

#[derive(Serialize, Deserialize)]
pub enum GitHubConnectorResponse {
    AuthorizationUrl(String),
    Device {
        device_code: Vec<u8>,
        user_code: String,
        verification_uri: String,
        expires_in: u64,
        interval: u64,
    },
    Pending,
    SlowDown,
    Denied,
    Expired,
    Connected(ConnectorGrant),
    Refreshed {
        runtime_secret: Vec<u8>,
        secret: Vec<u8>,
    },
    Revoked,
}

pub fn valid_broker(base: &Url) -> bool {
    base.scheme() == "https"
        && !base.cannot_be_a_base()
        && base.host_str().is_some()
        && base.username().is_empty()
        && base.password().is_none()
        && base.query().is_none()
        && base.fragment().is_none()
        && base.path().ends_with('/')
}

pub fn valid_client(id: &str, scopes: &[String]) -> bool {
    !id.trim().is_empty()
        && !id.contains(char::is_control)
        && scopes
            .iter()
            .all(|scope| !scope.is_empty() && !scope.contains(char::is_whitespace))
}
