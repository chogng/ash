//! Bridge the generic connector lifecycle to the profile's GitHub authentication extension.
use crate::github_authentication::GitHubAuthenticationProvider;
use ash_login::LoginErrorKind;
use ash_secrets::SecretValue;
use connectors::ConnectorAccountId;
use connectors::ConnectorDefinition;
use connectors::ConnectorDeviceOAuthGrant;
use connectors::ConnectorDeviceOAuthPoll;
use connectors::ConnectorDeviceOAuthPollRequest;
use connectors::ConnectorDeviceOAuthProvider;
use connectors::ConnectorOAuthChallenge;
use connectors::ConnectorOAuthCredential;
use connectors::ConnectorOAuthCredentialReplacement;
use connectors::ConnectorOAuthError as Error;
use connectors::ConnectorOAuthErrorKind as Kind;
use connectors::ConnectorOAuthExchangeRequest;
use connectors::ConnectorOAuthProvider;
use connectors::ConnectorOAuthRefreshRequest;
use connectors::ConnectorOAuthRevokeRequest;
use github::connector::BrowserAction;
use github::connector::ConnectorGrant;
use github::connector::DeviceAction;
use github::connector::GitHubBrokeredOAuthConfig;
use github::connector::GitHubConnectorRequest as Request;
use github::connector::GitHubConnectorResponse as Response;
use github::connector::GitHubDeviceOAuthConfig;
use std::sync::Arc;
use std::time::Duration;

pub(crate) struct Connector<C> {
    pub(crate) config: C,
    pub(crate) provider: Option<Arc<GitHubAuthenticationProvider>>,
}

fn failed() -> Error {
    Error::new(Kind::ProviderFailure, "Connector authentication failed")
}
fn unavailable() -> Error {
    Error::new(
        Kind::ProviderUnavailable,
        "Connector authentication unavailable",
    )
}

fn credential(grant: ConnectorGrant) -> Result<ConnectorOAuthCredential, Error> {
    Ok(ConnectorOAuthCredential {
        account_id: ConnectorAccountId::new(grant.account_id).map_err(|_| failed())?,
        account_display_name: grant.account_display_name,
        runtime_secret: SecretValue::new(grant.runtime_secret),
        secret: SecretValue::new(grant.secret),
    })
}

impl<C> Connector<C> {
    async fn invoke(&self, request: Request) -> Result<Response, Error> {
        self.provider
            .as_ref()
            .ok_or_else(unavailable)?
            .connector(request)
            .await
            .map_err(|error| match error.kind() {
                LoginErrorKind::Unavailable => unavailable(),
                LoginErrorKind::InvalidInput => Error::new(
                    Kind::InvalidRequest,
                    "Invalid connector authorization request",
                ),
                _ => failed(),
            })
    }
}
impl Connector<GitHubBrokeredOAuthConfig> {
    async fn browser(&self, action: BrowserAction) -> Result<Response, Error> {
        self.invoke(Request::Browser {
            config: self.config.clone(),
            action,
        })
        .await
    }
}

#[async_trait::async_trait]
impl ConnectorOAuthProvider for Connector<GitHubBrokeredOAuthConfig> {
    async fn authorization_url(
        &self,
        _: &ConnectorDefinition,
        challenge: ConnectorOAuthChallenge<'_>,
    ) -> Result<String, Error> {
        match self
            .browser(BrowserAction::Authorize {
                redirect_uri: challenge.redirect_uri.into(),
                state: challenge.state.into(),
                challenge: challenge.code_challenge.into(),
            })
            .await?
        {
            Response::AuthorizationUrl(url) => Ok(url),
            _ => Err(failed()),
        }
    }
    async fn exchange(
        &self,
        _: &ConnectorDefinition,
        request: ConnectorOAuthExchangeRequest<'_>,
    ) -> Result<ConnectorOAuthCredential, Error> {
        match self
            .browser(BrowserAction::Exchange {
                redirect_uri: request.redirect_uri.into(),
                code: request.authorization_code.expose().to_vec(),
                verifier: request.pkce_verifier.into(),
            })
            .await?
        {
            Response::Connected(grant) => credential(grant),
            _ => Err(failed()),
        }
    }
    async fn refresh(
        &self,
        _: &ConnectorDefinition,
        request: ConnectorOAuthRefreshRequest,
    ) -> Result<ConnectorOAuthCredentialReplacement, Error> {
        match self
            .browser(BrowserAction::Refresh(request.credential.expose().to_vec()))
            .await?
        {
            Response::Refreshed {
                runtime_secret,
                secret,
            } => Ok(ConnectorOAuthCredentialReplacement {
                runtime_secret: SecretValue::new(runtime_secret),
                secret: SecretValue::new(secret),
            }),
            _ => Err(failed()),
        }
    }
    async fn revoke(
        &self,
        _: &ConnectorDefinition,
        request: ConnectorOAuthRevokeRequest,
    ) -> Result<(), Error> {
        match self
            .browser(BrowserAction::Revoke(request.credential.expose().to_vec()))
            .await?
        {
            Response::Revoked => Ok(()),
            _ => Err(failed()),
        }
    }
}
#[async_trait::async_trait]
impl ConnectorDeviceOAuthProvider for Connector<GitHubDeviceOAuthConfig> {
    async fn start(&self, _: &ConnectorDefinition) -> Result<ConnectorDeviceOAuthGrant, Error> {
        match self
            .invoke(Request::Device {
                config: self.config.clone(),
                action: DeviceAction::Start,
            })
            .await?
        {
            Response::Device {
                device_code,
                user_code,
                verification_uri,
                expires_in,
                interval,
            } => Ok(ConnectorDeviceOAuthGrant {
                device_code: SecretValue::new(device_code),
                user_code,
                verification_uri,
                expires_in: Duration::from_secs(expires_in),
                poll_interval: Duration::from_secs(interval),
            }),
            _ => Err(failed()),
        }
    }
    async fn poll(
        &self,
        _: &ConnectorDefinition,
        request: ConnectorDeviceOAuthPollRequest<'_>,
    ) -> Result<ConnectorDeviceOAuthPoll, Error> {
        match self
            .invoke(Request::Device {
                config: self.config.clone(),
                action: DeviceAction::Poll(request.device_code.expose().to_vec()),
            })
            .await?
        {
            Response::Pending => Ok(ConnectorDeviceOAuthPoll::Pending),
            Response::SlowDown => Ok(ConnectorDeviceOAuthPoll::SlowDown),
            Response::Denied => Ok(ConnectorDeviceOAuthPoll::Denied),
            Response::Expired => Ok(ConnectorDeviceOAuthPoll::Expired),
            Response::Connected(grant) => credential(grant).map(ConnectorDeviceOAuthPoll::Complete),
            _ => Err(failed()),
        }
    }
    async fn refresh(
        &self,
        _: &ConnectorDefinition,
        _: ConnectorOAuthRefreshRequest,
    ) -> Result<ConnectorOAuthCredentialReplacement, Error> {
        Err(unavailable())
    }
    async fn revoke(
        &self,
        _: &ConnectorDefinition,
        _: ConnectorOAuthRevokeRequest,
    ) -> Result<(), Error> {
        Err(unavailable())
    }
    fn supports_remote_revoke(&self) -> bool {
        false
    }
}
