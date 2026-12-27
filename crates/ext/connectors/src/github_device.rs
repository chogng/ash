use std::sync::Arc;
use std::time::Duration;

use crate::ConnectorDefinition;
use crate::github;
use ash_http_client::HttpClient;
use ash_secrets::SecretValue;
use serde::Deserialize;
use serde::Serialize;
use zeroize::Zeroize;

use crate::ConnectorDeviceOAuthGrant;
use crate::ConnectorDeviceOAuthPoll;
use crate::ConnectorDeviceOAuthPollRequest;
use crate::ConnectorDeviceOAuthProvider;
use crate::ConnectorOAuthCredential;
use crate::ConnectorOAuthCredentialReplacement;
use crate::ConnectorOAuthError;
use crate::ConnectorOAuthErrorKind;
use crate::ConnectorOAuthRefreshRequest;
use crate::ConnectorOAuthRevokeRequest;

const DEVICE_CODE_URL: &str = "https://github.com/login/device/code";

/// Public GitHub client configuration for an OAuth device flow.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GitHubDeviceOAuthConfig {
    pub client_id: String,
    pub scopes: Vec<String>,
}

/// GitHub's public-client device flow adapter. It never owns a client secret.
pub struct GitHubDeviceOAuthProvider {
    config: GitHubDeviceOAuthConfig,
    http: Arc<dyn HttpClient>,
}

impl GitHubDeviceOAuthProvider {
    pub fn new(
        config: GitHubDeviceOAuthConfig,
        http: Arc<dyn HttpClient>,
    ) -> Result<Self, ConnectorOAuthError> {
        if !github::valid_client(&config.client_id, &config.scopes) {
            return Err(ConnectorOAuthError::new(
                ConnectorOAuthErrorKind::InvalidRequest,
                "GitHub device OAuth configuration is invalid",
            ));
        }
        Ok(Self { config, http })
    }
}

#[async_trait::async_trait]
impl ConnectorDeviceOAuthProvider for GitHubDeviceOAuthProvider {
    async fn start(
        &self,
        _: &ConnectorDefinition,
    ) -> Result<ConnectorDeviceOAuthGrant, ConnectorOAuthError> {
        let scopes = self.config.scopes.join(" ");
        let response = github::post_form(
            self.http.as_ref(),
            DEVICE_CODE_URL,
            &[("client_id", &self.config.client_id), ("scope", &scopes)],
        )
        .await
        .map_err(|_| provider_failure())?;
        if !response.is_success() {
            return Err(provider_failure());
        }
        let response: GitHubDeviceCodeResponse =
            serde_json::from_slice(response.body()).map_err(|_| provider_failure())?;
        Ok(ConnectorDeviceOAuthGrant {
            device_code: SecretValue::new(response.device_code.into_bytes()),
            user_code: response.user_code,
            verification_uri: response.verification_uri,
            expires_in: Duration::from_secs(response.expires_in),
            poll_interval: Duration::from_secs(response.interval),
        })
    }

    async fn poll(
        &self,
        _: &ConnectorDefinition,
        request: ConnectorDeviceOAuthPollRequest<'_>,
    ) -> Result<ConnectorDeviceOAuthPoll, ConnectorOAuthError> {
        let mut device_code = std::str::from_utf8(request.device_code.expose())
            .map_err(|_| provider_failure())?
            .to_owned();
        let response = github::post_form(
            self.http.as_ref(),
            github::TOKEN_URL,
            &[
                ("client_id", &self.config.client_id),
                ("device_code", &device_code),
                ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
            ],
        )
        .await;
        device_code.zeroize();
        let response = response.map_err(|_| provider_failure())?;
        if !response.is_success() {
            return Err(provider_failure());
        }
        let response: GitHubDeviceTokenResponse =
            serde_json::from_slice(response.body()).map_err(|_| provider_failure())?;
        if let Some(error) = response.error.as_deref() {
            return match error {
                "authorization_pending" => Ok(ConnectorDeviceOAuthPoll::Pending),
                "slow_down" => Ok(ConnectorDeviceOAuthPoll::SlowDown),
                "expired_token" => Ok(ConnectorDeviceOAuthPoll::Expired),
                "access_denied" => Ok(ConnectorDeviceOAuthPoll::Denied),
                _ => Err(provider_failure()),
            };
        }
        let access_token = response.access_token.ok_or_else(provider_failure)?;
        if access_token.is_empty() {
            return Err(provider_failure());
        }
        let (account_id, account_display_name) =
            github::account(self.http.as_ref(), &access_token, provider_failure).await?;
        let runtime_secret = SecretValue::new(access_token.as_bytes().to_vec());
        let bundle = GitHubDeviceTokenBundle {
            schema_version: 1,
            access_token,
            token_type: response.token_type,
            scope: response.scope,
        };
        let secret = serde_json::to_vec(&bundle)
            .map(SecretValue::new)
            .map_err(|_| provider_failure())?;
        Ok(ConnectorDeviceOAuthPoll::Complete(
            ConnectorOAuthCredential {
                account_id,
                account_display_name,
                runtime_secret,
                secret,
            },
        ))
    }

    async fn refresh(
        &self,
        _: &ConnectorDefinition,
        _: ConnectorOAuthRefreshRequest,
    ) -> Result<ConnectorOAuthCredentialReplacement, ConnectorOAuthError> {
        Err(ConnectorOAuthError::new(
            ConnectorOAuthErrorKind::ProviderUnavailable,
            "GitHub device credential refresh is unavailable",
        ))
    }

    async fn revoke(
        &self,
        _: &ConnectorDefinition,
        _: ConnectorOAuthRevokeRequest,
    ) -> Result<(), ConnectorOAuthError> {
        Err(ConnectorOAuthError::new(
            ConnectorOAuthErrorKind::ProviderUnavailable,
            "GitHub device credential remote revocation is unavailable",
        ))
    }

    fn supports_remote_revoke(&self) -> bool {
        false
    }
}

#[derive(Deserialize)]
struct GitHubDeviceCodeResponse {
    device_code: String,
    user_code: String,
    verification_uri: String,
    expires_in: u64,
    interval: u64,
}

#[derive(Deserialize)]
struct GitHubDeviceTokenResponse {
    #[serde(default)]
    access_token: Option<String>,
    #[serde(default)]
    token_type: Option<String>,
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    error: Option<String>,
}

#[derive(Serialize)]
struct GitHubDeviceTokenBundle {
    schema_version: u32,
    access_token: String,
    token_type: Option<String>,
    scope: Option<String>,
}

impl Zeroize for GitHubDeviceTokenBundle {
    fn zeroize(&mut self) {
        self.access_token.zeroize();
        self.token_type.zeroize();
        self.scope.zeroize();
    }
}

impl Drop for GitHubDeviceTokenBundle {
    fn drop(&mut self) {
        self.zeroize();
    }
}

fn provider_failure() -> ConnectorOAuthError {
    ConnectorOAuthError::new(
        ConnectorOAuthErrorKind::ProviderFailure,
        "GitHub device OAuth operation failed",
    )
}

#[cfg(test)]
#[path = "github_device_tests.rs"]
mod tests;
