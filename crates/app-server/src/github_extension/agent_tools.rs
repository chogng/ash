#[path = "catalog.rs"]
pub(crate) mod catalog;

use std::sync::Arc;

use ash_async_utils::CancellationToken;
use ash_extension_api::CapabilityToolContribution;
use ash_extension_api::CapabilityToolContributor;
use ash_extension_api::ExtensionError;
use ash_extension_api::ExtensionRegistryBuilder;
use ash_extension_api::ExtensionToolAuthority;
use ash_tools::ToolContent;
use ash_tools::ToolDefinition;
use ash_tools::ToolExecutionFuture;
use ash_tools::ToolExecutionOutcome;
use ash_tools::ToolExecutor;
use ash_tools::ToolExposure;
use ash_tools::ToolInputSchema;
use ash_tools::ToolInvocation;
use ash_tools::ToolLoading;
use ash_tools::ToolName;
use ash_tools::ToolOutput;
use ash_tools::ToolOutputSchema;
use ash_tools::ToolPayload;
use ash_tools::ToolSchemaMode;
use ash_tools::ToolStartFailure;
use github::GitHubCredentialProvider;
use github::GitHubProvider;
use github::GitHubRequest;
use github::GitHubResponse;
use github::GitHubToolArguments as Arguments;
use github::GitHubToolOperation as Operation;
use github::MAX_TOOL_ID as MAX_ID;
use serde::Deserialize;
use serde_json::Value;
use serde_json::json;

const HOST: &str = "github.com";

pub(crate) fn install(
    builder: &mut ExtensionRegistryBuilder,
    credentials: Arc<dyn GitHubCredentialProvider>,
    provider: Arc<dyn GitHubProvider>,
) {
    builder.capability_tool_contributor(
        "github-agent-tools",
        Arc::new(GitHubTools {
            credentials,
            provider,
        }),
    );
}

struct GitHubTools {
    credentials: Arc<dyn GitHubCredentialProvider>,
    provider: Arc<dyn GitHubProvider>,
}

impl CapabilityToolContributor for GitHubTools {
    fn contribute(&self) -> Result<Vec<CapabilityToolContribution>, ExtensionError> {
        if self.provider.check_available().is_err() {
            return Ok(Vec::new());
        }
        let catalog = catalog::current();
        Ok(catalog
            .tools
            .iter()
            .map(|entry| {
                let operation = entry.operation;
                CapabilityToolContribution::new(
                    Arc::new(GitHubTool {
                        operation,
                        definition: entry.definition.clone(),
                        credentials: self.credentials.clone(),
                        provider: self.provider.clone(),
                    }),
                    operation.authority(),
                )
            })
            .collect())
    }
}

pub(crate) const TOOL_SET: &str = "core.github";
pub(crate) const ISSUE_TOOL_SET: &str = "core.github.issues";

/// Bind a trusted catalog entry to the host's grant and exact argument shape.
trait ToolBinding: Sized {
    fn authority(self) -> ExtensionToolAuthority;
    fn parse(self, value: &Value) -> github::Result<Arguments>;
    #[cfg(test)]
    fn definition(self) -> ToolDefinition;
}

impl ToolBinding for Operation {
    fn parse(self, value: &Value) -> github::Result<Arguments> {
        let fields = self.binding().1;
        let Some(object) = value.as_object() else {
            return Err(invalid("Expected a GitHub tool argument object"));
        };
        if object.keys().any(|key| {
            !matches!(key.as_str(), "owner" | "repository" | "account_id")
                && !fields.contains(&key.as_str())
        }) {
            return Err(invalid("Unexpected argument for this GitHub tool"));
        }
        serde_json::from_value(value.clone()).map_err(|_| invalid("Invalid GitHub tool arguments"))
    }

    #[cfg(test)]
    fn definition(self) -> ToolDefinition {
        catalog::current()
            .tools
            .iter()
            .find(|entry| entry.operation == self)
            .unwrap()
            .definition
            .clone()
    }
    fn authority(self) -> ExtensionToolAuthority {
        let service = HOST.to_owned();
        let network_scopes = vec!["https://api.github.com".to_owned()];
        let credential_reference = Some("github".to_owned());
        if self.writes() {
            ExtensionToolAuthority::ExternalWrite {
                service,
                network_scopes,
                credential_reference,
                artifact_root: None,
            }
        } else {
            ExtensionToolAuthority::ExternalRead {
                service,
                network_scopes,
                credential_reference,
            }
        }
    }
}

pub(crate) fn is_issue_tool(name: &ToolName) -> bool {
    catalog::current()
        .tools
        .iter()
        .any(|entry| entry.issue && entry.definition.name() == name)
}

/// Never transfer a saved grant to a different contribution with the same tool name.
pub(crate) fn owns_native(
    contribution: &CapabilityToolContribution,
    definition: &ToolDefinition,
) -> bool {
    catalog::current().tools.iter().any(|entry| {
        entry.definition == *definition && entry.operation.authority() == *contribution.authority()
    })
}

/// The permission editor also needs disabled tools, which are absent from the live catalog.
pub(crate) fn permission_tools() -> Option<Vec<(ToolDefinition, bool)>> {
    let catalog = catalog::current();
    // A validated GitHub catalog contains every operation. An empty snapshot
    // means the host has never loaded a valid catalog for this installation.
    if catalog.tools.is_empty() {
        return None;
    }
    Some(
        catalog
            .tools
            .iter()
            .map(|entry| (entry.definition.clone(), !entry.operation.writes()))
            .collect(),
    )
}

pub(crate) fn definitions() -> impl Iterator<Item = ToolDefinition> {
    permission_tools()
        .into_iter()
        .flatten()
        .map(|(definition, _)| definition)
}

#[derive(Clone)]
struct GitHubTool {
    operation: Operation,
    definition: ToolDefinition,
    credentials: Arc<dyn GitHubCredentialProvider>,
    provider: Arc<dyn GitHubProvider>,
}

impl ToolExecutor for GitHubTool {
    fn definition(&self) -> ToolDefinition {
        self.definition.clone()
    }

    fn tool_set(&self) -> Option<&'static str> {
        Some(TOOL_SET)
    }

    fn category(&self) -> Option<ash_tools::ToolCategory> {
        Some(if self.operation.writes() {
            ash_tools::ToolCategory::Edit
        } else {
            ash_tools::ToolCategory::Read
        })
    }

    fn exposure(&self) -> ToolExposure {
        ToolExposure::Deferred
    }

    fn execute(&self, invocation: ToolInvocation) -> ToolExecutionFuture<'_> {
        let service = self.clone();
        Box::pin(async move {
            if let Err(signal) = invocation.context().cancellation().check() {
                return ToolExecutionOutcome::NotStarted(ToolStartFailure::new(
                    signal.reason().to_string(),
                ));
            }
            let ToolPayload::FunctionArguments(arguments) = invocation.payload() else {
                return ToolExecutionOutcome::NotStarted(ToolStartFailure::new(
                    "GitHub tools require function arguments",
                ));
            };
            if !catalog::current()
                .tools
                .iter()
                .any(|entry| entry.definition == service.definition)
            {
                return ToolExecutionOutcome::NotStarted(ToolStartFailure::new(
                    "The GitHub tool definition changed. Refresh tools before calling it.",
                ));
            }
            let arguments = match service.operation.parse(arguments) {
                Ok(arguments) => arguments,
                Err(error) => {
                    return ToolExecutionOutcome::NotStarted(ToolStartFailure::new(
                        error.to_string(),
                    ));
                }
            };
            match service
                .invoke(arguments, invocation.context().cancellation())
                .await
            {
                Ok(output) => {
                    ToolExecutionOutcome::Returned(ToolOutput::success(vec![ToolContent::Text(
                        output.to_string(),
                    )]))
                }
                Err(error) => {
                    ToolExecutionOutcome::Returned(ToolOutput::error(vec![ToolContent::Text(
                        error.to_string(),
                    )]))
                }
            }
        })
    }
}

impl GitHubTool {
    async fn invoke(
        &self,
        arguments: Arguments,
        cancellation: &CancellationToken,
    ) -> github::Result<Value> {
        cancellation.check().map_err(|_| github::Error::Cancelled)?;
        self.provider.check_available()?;
        let credentials = self.credentials.clone();
        let required = self.operation.requires_account();
        let grant = match &arguments.account_id {
            Some(id) if !id.is_empty() && id.len() <= 512 => {
                credentials.authorization_for(id).await?
            }
            Some(_) => {
                return Err(github::Error::InvalidInput(
                    "Invalid GitHub account ID".into(),
                ));
            }
            None if !required => credentials.authorization().await?,
            None => {
                return Err(github::Error::InvalidInput(
                    "Use the account_id returned by the preceding GitHub read".into(),
                ));
            }
        };
        if grant.host != HOST {
            return Err(github::Error::InvalidInput(
                "Select a github.com account".into(),
            ));
        }
        let request = GitHubRequest::AgentTool {
            operation: self.operation,
            arguments: Box::new(arguments),
        };
        let response = self
            .provider
            .call(Some(grant), request, cancellation)
            .await?;
        // An acknowledged write remains definitive even if cancellation raced the response.
        if !self.operation.writes() {
            cancellation.check().map_err(|_| github::Error::Cancelled)?;
        }
        match response {
            GitHubResponse::AgentTool { operation, output } if operation == self.operation => {
                Ok(output)
            }
            _ if self.operation.writes() => Err(github::Error::SubmissionUncertain),
            _ => Err(github::Error::InvalidResponse(
                "Unexpected GitHub tool response".into(),
            )),
        }
    }
}

fn invalid(message: &str) -> github::Error {
    github::Error::InvalidInput(message.into())
}

#[cfg(test)]
#[path = "agent_tools_tests.rs"]
mod tests;
