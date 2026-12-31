//! Private Mission Control operations run under the selected GitHub grant.
use crate::GitHub;
use ash_http_client::HttpMethod;
use github::Error;
use github::Result;
use github::SandboxAction;
use github::SandboxPort;
use github::SandboxResult;
use serde::Deserialize;
use url::Url;

#[derive(Deserialize)]
struct Environment {
    id: String,
    capabilities: Option<Capabilities>,
}

#[derive(Deserialize)]
struct Capabilities {
    #[serde(default)]
    features: Vec<String>,
}

#[derive(Deserialize)]
struct Listing {
    ports: Vec<Forwarding>,
}

#[derive(Deserialize)]
struct Forwarding {
    port: u16,
    visibility: String,
    url: String,
}

impl Forwarding {
    fn validate(self) -> Result<SandboxPort> {
        let invalid = || Error::InvalidResponse("Invalid private port response".into());
        let url = Url::parse(&self.url).map_err(|_| invalid())?;
        if self.port == 0
            || self.visibility != "private"
            || url.scheme() != "https"
            || !url.username().is_empty()
            || url.password().is_some()
            || self.url.chars().any(|c| c.is_whitespace() || c == '\\')
        {
            return Err(invalid());
        }
        Ok(SandboxPort {
            port: self.port,
            url: self.url,
        })
    }
}

fn environment_path(id: &str) -> Result<String> {
    if id.is_empty()
        || id.len() > 256
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    {
        return Err(Error::InvalidInput("Invalid sandbox environment".into()));
    }
    Ok(format!("cmc_internal/api/agents/environments/{id}"))
}

pub(super) async fn execute(
    client: &GitHub,
    id: &str,
    action: SandboxAction,
) -> Result<SandboxResult> {
    if client.authorization.host != "github.com" {
        return Err(Error::PermissionDenied);
    }
    let path = environment_path(id)?;
    match action {
        SandboxAction::Environment | SandboxAction::Preview(_) => {
            let environment: Environment = client
                .account_api(HttpMethod::Get, &format!("agents/environments/{id}"), None)
                .await?;
            if environment.id != id {
                return Err(Error::InvalidResponse("Unexpected sandbox identity".into()));
            }
            let features = environment
                .capabilities
                .map(|value| value.features)
                .unwrap_or_default();
            if let SandboxAction::Preview(port) = action {
                return Ok(SandboxResult::PreviewSupported(
                    matches!(port, 6080 | 6081)
                        && features.iter().any(|s| s == "desktop-preview")
                        && (port == 6080 || features.iter().any(|s| s == "desktop-control")),
                ));
            }
            Ok(SandboxResult::Environment(features))
        }
        SandboxAction::List => {
            let response: Listing = client
                .account_api(HttpMethod::Get, &format!("{path}/ports"), None)
                .await?;
            let ports = response
                .ports
                .into_iter()
                .map(Forwarding::validate)
                .collect::<Result<Vec<_>>>()?;
            Ok(SandboxResult::Ports(ports))
        }
        SandboxAction::Forward(0) | SandboxAction::Stop(0) => {
            Err(Error::InvalidInput("Port zero cannot be forwarded".into()))
        }
        SandboxAction::Forward(port) => {
            let response: Forwarding = client
                .account_api(
                    HttpMethod::Put,
                    &format!("{path}/ports/{port}"),
                    Some(serde_json::json!({"visibility": "private"})),
                )
                .await?;
            if response.port != port {
                return Err(Error::SubmissionUncertain);
            }
            response
                .validate()
                .map(SandboxResult::Forwarded)
                .map_err(|_| Error::SubmissionUncertain)
        }
        SandboxAction::Stop(port) => {
            client
                .account_api::<()>(HttpMethod::Delete, &format!("{path}/ports/{port}"), None)
                .await?;
            Ok(SandboxResult::Stopped)
        }
    }
}

#[cfg(test)]
#[path = "mission_control_tests.rs"]
mod tests;
