use crate::GitHub;
use crate::GitHubIssueReporter;
use crate::managed_settings::ManagedSettingsStore;
use ash_async_utils::CancellationToken;
use ash_http_client::HttpClient;
use github::*;
use std::sync::Arc;

/// API capability implementation. Production supplies invocation-scoped host services;
/// domain tests can supply the same credential and HTTP contracts directly.
pub struct ApiProvider {
    credentials: Arc<dyn GitHubCredentialProvider>,
    http: Arc<dyn HttpClient>,
    managed_settings: Arc<ManagedSettingsStore>,
}
impl ApiProvider {
    pub fn new(credentials: Arc<dyn GitHubCredentialProvider>, http: Arc<dyn HttpClient>) -> Self {
        Self {
            credentials,
            http,
            managed_settings: Arc::default(),
        }
    }

    pub(crate) fn with_managed_settings(
        credentials: Arc<dyn GitHubCredentialProvider>,
        http: Arc<dyn HttpClient>,
        managed_settings: Arc<ManagedSettingsStore>,
    ) -> Self {
        Self {
            credentials,
            http,
            managed_settings,
        }
    }
}
impl GitHubProvider for ApiProvider {
    fn call(
        &self,
        authorization: Option<GitHubAuthorization>,
        request: GitHubRequest,
        cancellation: &CancellationToken,
    ) -> Result<GitHubResponse> {
        match request {
            GitHubRequest::ShareLink(link) => {
                cancellation.check().map_err(|_| Error::Cancelled)?;
                crate::links::share_link(link).map(GitHubResponse::ShareLink)
            }
            GitHubRequest::ReporterSearch { target, title } => Ok(GitHubResponse::ReporterSearch(
                GitHubIssueReporter::new(&target, self.http.clone())
                    .and_then(|reporter| reporter.search(&title, cancellation)),
            )),
            GitHubRequest::Issues {
                repository,
                labels,
                state,
                page,
            } if authorization.is_none() => {
                let repository = public_repository(repository)?;
                run(crate::issues::issue_page(
                    &repository,
                    &labels,
                    state,
                    page,
                    async |endpoint| {
                        crate::api::public_get(self.http.clone(), cancellation, endpoint).await
                    },
                ))
                .map(GitHubResponse::Issues)
            }
            GitHubRequest::SyncIssues {
                repository,
                query,
                page,
            } if authorization.is_none() => {
                let repository = public_repository(repository)?;
                run(crate::issue_sync::read(
                    &repository,
                    query,
                    page,
                    async |endpoint, etag| {
                        crate::api::public_get_raw(self.http.clone(), cancellation, endpoint, etag)
                            .await
                    },
                ))
                .map(GitHubResponse::SyncIssues)
            }
            GitHubRequest::IssueMetadata { repository, number } if authorization.is_none() => {
                let repository = public_repository(repository)?;
                run(crate::issues::issue_metadata(
                    &repository,
                    number,
                    async |endpoint| {
                        crate::api::public_get(self.http.clone(), cancellation, endpoint).await
                    },
                ))
                .map(GitHubResponse::IssueMetadata)
            }
            GitHubRequest::IssueLabels { repository } if authorization.is_none() => {
                let repository = public_repository(repository)?;
                run(crate::issues::label_pages(&repository, async |endpoint| {
                    crate::api::public_get(self.http.clone(), cancellation, endpoint).await
                }))
                .map(GitHubResponse::IssueLabels)
            }
            GitHubRequest::ReporterSubmit {
                target,
                title,
                body,
            } => {
                let authorization = authorization.ok_or(Error::AuthenticationRequired)?;
                let credentials = SelectedCredentials {
                    credentials: self.credentials.clone(),
                    authorization,
                };
                Ok(GitHubResponse::ReporterSubmit(
                    GitHubIssueReporter::new(&target, self.http.clone())
                        .and_then(|reporter| reporter.submit(&credentials, &title, &body)),
                ))
            }
            request => {
                let authorization = authorization.ok_or(Error::AuthenticationRequired)?;
                let client = GitHub {
                    authorization,
                    credentials: self.credentials.clone(),
                    http: self.http.clone(),
                    cancellation: cancellation.clone(),
                };
                if let GitHubRequest::ManagedSettings { mode } = request {
                    return self
                        .managed_settings
                        .read(&client, mode)
                        .map(GitHubResponse::ManagedSettings);
                }
                run(crate::dispatch::dispatch(&client, request))
            }
        }
    }
}

fn public_repository(repository: Repository) -> Result<Repository> {
    if !repository.host.eq_ignore_ascii_case("github.com") {
        return Err(Error::AuthenticationRequired);
    }
    Repository::new(repository.host, repository.owner, repository.name)
}

fn run<T>(operation: impl Future<Output = Result<T>>) -> Result<T> {
    tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .map_err(|_| Error::Unavailable("GitHub API executor unavailable".into()))?
        .block_on(operation)
}

struct SelectedCredentials {
    credentials: Arc<dyn GitHubCredentialProvider>,
    authorization: GitHubAuthorization,
}
impl GitHubCredentialProvider for SelectedCredentials {
    fn authorization(&self) -> std::result::Result<GitHubAuthorization, ash_login::LoginError> {
        Ok(self.authorization.clone())
    }
    fn token(
        &self,
        authorization: &GitHubAuthorization,
    ) -> std::result::Result<ash_secrets::SecretValue, ash_login::LoginError> {
        self.credentials.token(authorization)
    }
}
