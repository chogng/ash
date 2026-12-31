use crate::GitHub;
use crate::GitHubIssueReporter;
use crate::managed_settings::ManagedSettingsStore;
use ash_async_utils::CancellationToken;
use ash_http_client::HttpClient;
use github::*;
use std::sync::Arc;

/// API capability implementation. Production supplies invocation-scoped host services;
/// domain tests can supply the same credential and HTTP contracts directly.
#[derive(Clone)]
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

    async fn selected(
        &self,
        grant: GitHubAuthorization,
        cancellation: &CancellationToken,
    ) -> Result<github::GitHub> {
        github::GitHub::for_account(
            Arc::new(SelectedCredentials {
                credentials: self.credentials.clone(),
                authorization: grant,
            }),
            Arc::new(self.clone()),
            cancellation.clone(),
        )
        .await
        .map_err(Error::from)
    }

    async fn reader(
        &self,
        grant: Option<GitHubAuthorization>,
        cancellation: &CancellationToken,
    ) -> Result<IssueReader> {
        match grant {
            Some(grant) => Ok(self.selected(grant, cancellation).await?.issue_reader()),
            None => Ok(IssueReader::public(
                Arc::new(self.clone()),
                cancellation.clone(),
            )),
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
#[async_trait::async_trait]
impl GitHubProvider for ApiProvider {
    async fn supports_reviewed_actions(&self) -> Result<bool> {
        Ok(true)
    }

    async fn call(
        &self,
        authorization: Option<GitHubAuthorization>,
        request: GitHubRequest,
        cancellation: &CancellationToken,
    ) -> Result<GitHubResponse> {
        match request {
            GitHubRequest::ValidateIssueQuery { query, page } => {
                cancellation.check().map_err(|_| Error::Cancelled)?;
                crate::issues::issue_number(&query, page)?;
                Ok(GitHubResponse::IssueQueryValid)
            }
            GitHubRequest::ScanIssues { repository, scan } => {
                let reader = self.reader(authorization, cancellation).await?;
                crate::issue_sync::scan(&reader, &repository, scan)
                    .await
                    .map(GitHubResponse::ScannedIssues)
            }
            GitHubRequest::RefreshIssue { repository, number } => {
                let reader = self.reader(authorization, cancellation).await?;
                crate::issue_sync::refresh(&reader, &repository, number)
                    .await
                    .map(GitHubResponse::RefreshedIssue)
            }
            GitHubRequest::ObservePullRequest {
                repository,
                number,
                purpose,
            } => {
                let grant = authorization.ok_or(Error::AuthenticationRequired)?;
                let client = self.selected(grant, cancellation).await?;
                crate::observe(&client, &repository, number, purpose).await
            }
            GitHubRequest::ShareLink(link) => {
                cancellation.check().map_err(|_| Error::Cancelled)?;
                crate::links::share_link(link).map(GitHubResponse::ShareLink)
            }
            GitHubRequest::ReporterSearch { target, title } => {
                let http = self.http.clone();
                let token = cancellation.clone();
                Ok(GitHubResponse::ReporterSearch(
                    match GitHubIssueReporter::new(&target, http) {
                        Ok(reporter) => reporter.search(&title, &token).await,
                        Err(error) => Err(error),
                    },
                ))
            }
            GitHubRequest::Issues {
                repository,
                labels,
                state,
                page,
            } if authorization.is_none() => {
                let repository = public_repository(repository)?;
                crate::issues::issue_page(
                    &repository,
                    &labels,
                    state,
                    page,
                    |endpoint| async move {
                        crate::api::public_get(self.http.clone(), cancellation, &endpoint).await
                    },
                )
                .await
                .map(GitHubResponse::Issues)
            }
            GitHubRequest::SyncIssues {
                repository,
                query,
                page,
            } if authorization.is_none() => {
                let repository = public_repository(repository)?;
                crate::issue_sync::read(&repository, query, page, |endpoint, etag| async move {
                    crate::api::public_get_raw(
                        self.http.clone(),
                        cancellation,
                        &endpoint,
                        etag.as_deref(),
                    )
                    .await
                })
                .await
                .map(GitHubResponse::SyncIssues)
            }
            GitHubRequest::IssueMetadata { repository, number } if authorization.is_none() => {
                let repository = public_repository(repository)?;
                crate::issues::issue_metadata(&repository, number, |endpoint| async move {
                    crate::api::public_get(self.http.clone(), cancellation, &endpoint).await
                })
                .await
                .map(GitHubResponse::IssueMetadata)
            }
            GitHubRequest::IssueLabels { repository } if authorization.is_none() => {
                let repository = public_repository(repository)?;
                crate::issues::label_pages(&repository, |endpoint| async move {
                    crate::api::public_get(self.http.clone(), cancellation, &endpoint).await
                })
                .await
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
                let http = self.http.clone();
                Ok(GitHubResponse::ReporterSubmit(
                    match GitHubIssueReporter::new(&target, http) {
                        Ok(reporter) => reporter.submit(&credentials, &title, &body).await,
                        Err(error) => Err(error),
                    },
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
                        .await
                        .map(GitHubResponse::ManagedSettings);
                }
                crate::dispatch::dispatch(&client, request).await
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

struct SelectedCredentials {
    credentials: Arc<dyn GitHubCredentialProvider>,
    authorization: GitHubAuthorization,
}
#[async_trait::async_trait]
impl GitHubCredentialProvider for SelectedCredentials {
    async fn authorization(
        &self,
    ) -> std::result::Result<GitHubAuthorization, ash_login::LoginError> {
        Ok(self.authorization.clone())
    }
    async fn token(
        &self,
        authorization: &GitHubAuthorization,
    ) -> std::result::Result<ash_secrets::SecretValue, ash_login::LoginError> {
        self.credentials.token(authorization).await
    }
}
