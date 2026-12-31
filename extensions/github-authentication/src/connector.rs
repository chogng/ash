//! Connector grants belong to the invoking connector. They never enter the desktop account catalog.
use crate::GitHubOAuth;
use crate::auth::TokenResponse;
use ash_login::LoginError;
use ash_login::LoginErrorKind;
use github::connector::BrowserAction;
use github::connector::ConnectorGrant;
use github::connector::DeviceAction;
use github::connector::GitHubBrokeredOAuthConfig;
use github::connector::GitHubConnectorRequest;
use github::connector::GitHubConnectorResponse as Response;
use github::connector::GitHubDeviceOAuthConfig;
use github::connector::valid_broker;
use github::connector::valid_client;
use serde::Deserialize;
use serde::Serialize;
use zeroize::Zeroize;
use zeroize::Zeroizing;

// Preserve existing connector secrets. Device grants never contain a refresh token.
#[derive(Serialize, Deserialize)]
struct Bundle {
    schema_version: u32,
    access_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    refresh_token: Option<String>,
    token_type: Option<String>,
    scope: Option<String>,
}
impl Drop for Bundle {
    fn drop(&mut self) {
        self.access_token.zeroize();
        self.refresh_token.zeroize();
    }
}

impl Bundle {
    fn decode(bytes: Vec<u8>) -> Result<Self, LoginError> {
        let value: Self = serde_json::from_slice(&Zeroizing::new(bytes)).map_err(|_| failed())?;
        if value.schema_version != 1 || value.access_token.is_empty() {
            return Err(failed());
        }
        Ok(value)
    }
    fn encode(&self) -> Result<Vec<u8>, LoginError> {
        serde_json::to_vec(self).map_err(|_| failed())
    }
    fn grant(
        &self,
        account_id: String,
        account_display_name: String,
    ) -> Result<Response, LoginError> {
        Ok(Response::Connected(ConnectorGrant {
            account_id,
            account_display_name,
            runtime_secret: self.access_token.as_bytes().to_vec(),
            secret: self.encode()?,
        }))
    }
}

#[derive(Deserialize)]
struct BrokerToken {
    #[serde(flatten)]
    token: TokenResponse,
    account_id: String,
    account_display_name: String,
}

impl TokenResponse {
    fn bundle(mut self) -> Result<Bundle, LoginError> {
        if self.error.is_some() {
            return Err(failed());
        }
        Ok(Bundle {
            schema_version: 1,
            access_token: self
                .access_token
                .take()
                .filter(|t| !t.is_empty())
                .ok_or_else(failed)?,
            refresh_token: self.refresh_token.take(),
            scope: self.scope.take(),
            token_type: self.token_type.take(),
        })
    }
}

#[derive(Deserialize)]
struct DeviceCode {
    device_code: String,
    user_code: String,
    verification_uri: String,
    expires_in: u64,
    interval: u64,
}

impl GitHubOAuth {
    pub(super) async fn connector(
        &self,
        request: GitHubConnectorRequest,
    ) -> Result<Response, LoginError> {
        match request {
            GitHubConnectorRequest::Browser { config, action }
                if valid_client(&config.client_id, &config.scopes)
                    && valid_broker(&config.broker_base_url) =>
            {
                self.browser_connector(config, action).await
            }
            GitHubConnectorRequest::Device { config, action }
                if valid_client(&config.client_id, &config.scopes) =>
            {
                self.device_connector(config, action).await
            }
            _ => Err(LoginError::new(
                LoginErrorKind::InvalidInput,
                "Invalid connector configuration",
            )),
        }
    }

    async fn browser_connector(
        &self,
        config: GitHubBrokeredOAuthConfig,
        action: BrowserAction,
    ) -> Result<Response, LoginError> {
        let endpoint = |path: &str| config.broker_base_url.join(path).map_err(|_| failed());
        let client = ("client_id", config.client_id.as_str());
        let url = endpoint("v1/oauth/github/token")?;
        let (response, refresh) = match action {
            BrowserAction::Authorize {
                redirect_uri,
                state,
                challenge,
            } => {
                let mut url = Self::authorization_url(
                    endpoint("v1/oauth/github/authorize")?,
                    &config.client_id,
                    &redirect_uri,
                    &state,
                    &challenge,
                );
                url.query_pairs_mut()
                    .append_pair("scope", &config.scopes.join(" "));
                return Ok(Response::AuthorizationUrl(url.into()));
            }
            BrowserAction::Exchange {
                redirect_uri,
                code,
                verifier,
            } => {
                let code = Zeroizing::new(code);
                let verifier = Zeroizing::new(verifier);
                (
                    self.exchange_code(
                        &url,
                        &config.client_id,
                        std::str::from_utf8(&code).map_err(|_| failed())?,
                        &redirect_uri,
                        &verifier,
                    )
                    .await?,
                    false,
                )
            }
            BrowserAction::Refresh(bytes) => {
                let current = Bundle::decode(bytes)?;
                let refresh = current.refresh_token.as_deref().ok_or_else(|| {
                    LoginError::new(
                        LoginErrorKind::InvalidInput,
                        "Credential has no refresh token",
                    )
                })?;
                (
                    self.refresh_grant(&url, &config.client_id, refresh).await?,
                    true,
                )
            }
            BrowserAction::Revoke(bytes) => {
                let current = Bundle::decode(bytes)?;
                let url = endpoint("v1/oauth/github/revoke")?;
                let response = self
                    .submit_form(
                        url.as_str(),
                        &[client, ("access_token", &current.access_token)],
                    )
                    .await?;
                return if response.is_success() || response.status() == 404 {
                    Ok(Response::Revoked)
                } else {
                    Err(failed())
                };
            }
        };
        let BrokerToken {
            token,
            account_id: id,
            account_display_name: name,
        } = serde_json::from_slice(response.body()).map_err(|_| failed())?;
        if id.is_empty() || name.trim().is_empty() {
            return Err(failed());
        }
        let bundle = token.bundle()?;
        if refresh {
            Ok(Response::Refreshed {
                runtime_secret: bundle.access_token.as_bytes().to_vec(),
                secret: bundle.encode()?,
            })
        } else {
            bundle.grant(id, name)
        }
    }

    async fn device_connector(
        &self,
        config: GitHubDeviceOAuthConfig,
        action: DeviceAction,
    ) -> Result<Response, LoginError> {
        let client = ("client_id", config.client_id.as_str());
        let code = match action {
            DeviceAction::Start => {
                let response = self
                    .post_form(
                        "https://github.com/login/device/code",
                        &[client, ("scope", &config.scopes.join(" "))],
                    )
                    .await?;
                let grant: DeviceCode =
                    serde_json::from_slice(response.body()).map_err(|_| failed())?;
                return Ok(Response::Device {
                    device_code: grant.device_code.into_bytes(),
                    user_code: grant.user_code,
                    verification_uri: grant.verification_uri,
                    expires_in: grant.expires_in,
                    interval: grant.interval,
                });
            }
            DeviceAction::Poll(code) => Zeroizing::new(code),
        };
        let response = self
            .post_form(
                "https://github.com/login/oauth/access_token",
                &[
                    client,
                    (
                        "device_code",
                        std::str::from_utf8(&code).map_err(|_| failed())?,
                    ),
                    ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
                ],
            )
            .await?;
        let token: TokenResponse = serde_json::from_slice(response.body()).map_err(|_| failed())?;
        if let Some(error) = token.error.as_deref() {
            return match error {
                "authorization_pending" => Ok(Response::Pending),
                "slow_down" => Ok(Response::SlowDown),
                "expired_token" => Ok(Response::Expired),
                "access_denied" => Ok(Response::Denied),
                _ => Err(failed()),
            };
        }
        let mut bundle = token.bundle()?;
        bundle.refresh_token.zeroize();
        let user = self.user("github.com", &bundle.access_token).await?;
        bundle.grant(
            user.id.to_string(),
            user.name
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(user.login),
        )
    }
}

fn failed() -> LoginError {
    LoginError::new(
        LoginErrorKind::Driver,
        "GitHub connector authorization failed",
    )
}
