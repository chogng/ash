//! Browser OAuth for connector-backed MCP services. The connector authority owns
//! the account, pending flow and secrets. HTTP discovery and PKCE match standalone MCP.
use std::sync::Arc;

use ash_http_client::HttpClient;
use connectors::ConnectorAccountId;
use connectors::ConnectorDefinition;
use connectors::ConnectorOAuthChallenge;
use connectors::ConnectorOAuthCredential;
use connectors::ConnectorOAuthCredentialReplacement;
use connectors::ConnectorOAuthError;
use connectors::ConnectorOAuthErrorKind;
use connectors::ConnectorOAuthExchangeRequest;
use connectors::ConnectorOAuthProvider;
use connectors::ConnectorOAuthRefreshRequest;
use connectors::ConnectorOAuthRevokeRequest;
use url::Url;

use super::HttpOAuthProvider;
use super::McpOAuthChallenge;
use super::McpOAuthExchangeRequest;
use super::McpOAuthOptions;
use super::McpOAuthProvider;
use super::McpOAuthRefreshRequest;
use super::McpOAuthRevokeRequest;

pub struct McpConnectorOAuth(HttpOAuthProvider);

impl McpConnectorOAuth {
    pub fn new(http: Arc<dyn HttpClient>) -> Self {
        Self(HttpOAuthProvider::new(http))
    }
}

fn failed() -> ConnectorOAuthError {
    ConnectorOAuthError::new(
        ConnectorOAuthErrorKind::ProviderFailure,
        "MCP connector authorization failed",
    )
}

fn resource(connector: &ConnectorDefinition) -> Result<&Url, ConnectorOAuthError> {
    connector.mcp_oauth_resource().ok_or_else(failed)
}

#[async_trait::async_trait]
impl ConnectorOAuthProvider for McpConnectorOAuth {
    fn cancel(&self, challenge: &str) {
        self.0.cancel(challenge);
    }

    async fn authorization_url(
        &self,
        connector: &ConnectorDefinition,
        challenge: ConnectorOAuthChallenge<'_>,
    ) -> Result<String, ConnectorOAuthError> {
        self.0
            .authorization_url_for_resource(McpOAuthChallenge {
                resource: resource(connector)?,
                options: &McpOAuthOptions::default(),
                state: challenge.state,
                code_challenge: challenge.code_challenge,
                redirect_uri: challenge.redirect_uri,
            })
            .await
            .map_err(|_| failed())
    }

    async fn exchange(
        &self,
        connector: &ConnectorDefinition,
        request: ConnectorOAuthExchangeRequest<'_>,
    ) -> Result<ConnectorOAuthCredential, ConnectorOAuthError> {
        let tokens = self
            .0
            .exchange_for_resource(McpOAuthExchangeRequest {
                issuer: request.issuer,
                resource: resource(connector)?,
                authorization_code: request.authorization_code,
                pkce_verifier: request.pkce_verifier,
                redirect_uri: request.redirect_uri,
            })
            .await
            .map_err(|_| failed())?;
        // MCP does not require OpenID identity claims. Each connector has one account slot.
        Ok(ConnectorOAuthCredential {
            account_id: ConnectorAccountId::new("mcp").map_err(|_| failed())?,
            account_display_name: connector.display_name().to_owned(),
            runtime_secret: tokens.runtime_secret,
            secret: tokens.lifecycle_secret,
        })
    }

    async fn refresh(
        &self,
        connector: &ConnectorDefinition,
        request: ConnectorOAuthRefreshRequest,
    ) -> Result<ConnectorOAuthCredentialReplacement, ConnectorOAuthError> {
        let tokens = self
            .0
            .refresh_for_resource(McpOAuthRefreshRequest {
                resource: resource(connector)?,
                credential: request.credential,
            })
            .await
            .map_err(|_| failed())?;
        Ok(ConnectorOAuthCredentialReplacement {
            runtime_secret: tokens.runtime_secret,
            secret: tokens.lifecycle_secret,
        })
    }

    async fn revoke(
        &self,
        connector: &ConnectorDefinition,
        request: ConnectorOAuthRevokeRequest,
    ) -> Result<(), ConnectorOAuthError> {
        self.0
            .revoke_for_resource(McpOAuthRevokeRequest {
                resource: resource(connector)?,
                credential: request.credential,
            })
            .await
            .map_err(|_| failed())
    }
}
