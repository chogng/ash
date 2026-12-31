//! Product adapter for the optional GitHub API capability. No GitHub API implementation
//! is linked here: the host grants each invocation only its captured account and network.

use ash_async_utils::CancellationSource;
use ash_async_utils::CancellationToken;
use ash_external_ext::ActivationAuthority;
use ash_external_ext::ActivationLease;
use ash_external_ext::BuiltInExtensionRuntime;
use ash_external_ext::ExtensionActivationSpec;
use ash_external_ext::ExtensionHostError;
use ash_external_ext::ExtensionHostLimits;
use ash_external_ext::ExtensionHostSupervisor;
use ash_external_ext::ExtensionInvocation;
use ash_external_ext::ExtensionLaunchCommand;
use ash_external_ext::ProcessIsolationPolicy;
use ash_external_ext::ProductExecutableLauncher;
use ash_external_ext::RestartPolicy;
use ash_http_client::HttpClient;
use ash_http_client::HttpHeader;
use ash_http_client::HttpMethod;
use ash_http_client::HttpRequest;
use external_ext_protocol::ActivateParams;
use external_ext_protocol::ExtensionCapability;
use external_ext_protocol::ExtensionClientOperation;
use external_ext_protocol::ExtensionClientResult;
use external_ext_protocol::HostErrorCode;
use external_ext_protocol::HostFailure;
use external_ext_protocol::PackageBinding;
use external_ext_protocol::services::CoreHttpMethod;
use external_ext_protocol::services::CoreServiceRequest;
use external_ext_protocol::services::CoreServiceResponse;
use github::Error;
use github::GitHubAuthenticationRequest;
use github::GitHubAuthenticationResponse;
use github::GitHubAuthorization;
use github::GitHubCredentialProvider;
use github::GitHubInvocation;
use github::GitHubProvider;
use github::GitHubRequest;
use github::GitHubResponse;
use std::collections::BTreeMap;
use std::num::NonZeroU64;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::time::Duration;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

pub(crate) const ID: &str = "ash.github";
struct Authority(Arc<ash_core_plugins::EditorExtensionPolicy>);
impl ActivationLease for Authority {}
impl ActivationAuthority for Authority {
    fn authorizes(&self) -> bool {
        self.0.is_extension_enabled(ID)
    }
    fn acquire(&self) -> Option<Box<dyn ActivationLease>> {
        self.authorizes()
            .then(|| Box::new(Self(self.0.clone())) as Box<dyn ActivationLease>)
    }
}

/// Profile-scoped supervisor. Calls carry their own credential authority; no sessions
/// or API caches are mirrored in this adapter, and startup remains capability-driven.
pub(crate) struct GitHubExtensionRuntime {
    executable: PathBuf,
    executor: tokio::runtime::Handle,
    running: std::sync::Mutex<Option<Arc<Running>>>,
    development: std::sync::OnceLock<Selection>,
    policy: Arc<ash_core_plugins::EditorExtensionPolicy>,
    lifecycle: tokio::sync::Mutex<CancellationSource>,
}
type Selection = fn() -> Option<(PathBuf, Arc<std::fs::File>)>;

struct Running {
    executable: PathBuf,
    supervisor: ExtensionHostSupervisor,
    executor: tokio::runtime::Handle,
    lease: Option<Arc<std::fs::File>>,
}

impl GitHubExtensionRuntime {
    pub(crate) fn follow_development(&self, selection: Selection) {
        let _ = self.development.set(selection);
    }

    pub(crate) fn open(
        executable: PathBuf,
        policy: Arc<ash_core_plugins::EditorExtensionPolicy>,
    ) -> github::Result<Arc<Self>> {
        let executable = std::fs::canonicalize(executable).map_err(|_| unavailable())?;
        Ok(Arc::new(Self {
            executable,
            executor: tokio::runtime::Handle::current(),
            running: std::sync::Mutex::new(None),
            development: std::sync::OnceLock::new(),
            policy,
            lifecycle: tokio::sync::Mutex::new(CancellationSource::new()),
        }))
    }
    fn create_supervisor(&self, executable: &Path) -> github::Result<ExtensionHostSupervisor> {
        use sha2::Digest;
        let launcher = Arc::new(
            ProductExecutableLauncher::new(executable.to_owned()).map_err(|_| unavailable())?,
        );
        let command = ExtensionLaunchCommand::new(
            executable.to_owned(),
            std::iter::empty::<String>(),
            executable.parent().ok_or_else(unavailable)?,
            BTreeMap::new(),
        )
        .map_err(|_| unavailable())?;
        let digest = format!(
            "sha256:{:x}",
            sha2::Sha256::digest(std::fs::read(executable).map_err(|_| unavailable())?)
        );
        let activation = ExtensionActivationSpec::new(
            ActivateParams {
                initialization: None,
                extension_id: ID.into(),
                package: PackageBinding {
                    package_id: ID.into(),
                    package_digest: digest,
                    entrypoint: "ash-github-extension".into(),
                },
                runtime_api_version: 1,
                activation_events: vec!["onCapability:github.api.v2".into()],
                capabilities: vec![ExtensionCapability::DataChannel],
            },
            NonZeroU64::new(1).expect("activation generation"),
            Arc::new(Authority(self.policy.clone())),
        );
        let mut limits = ExtensionHostLimits {
            isolation: ProcessIsolationPolicy::AuthorizedProduct,
            ..Default::default()
        };
        limits.request_timeout = Duration::from_secs(600);
        limits.maximum_frame_bytes = 32 * 1024 * 1024;
        limits.maximum_payload_bytes = 24 * 1024 * 1024;
        ExtensionHostSupervisor::new(
            launcher,
            command,
            activation,
            limits,
            RestartPolicy::default(),
        )
        .map_err(|_| unavailable())
    }
    pub(crate) fn matches(&self, executable: &Path) -> bool {
        std::fs::canonicalize(executable).is_ok_and(|path| path == self.executable)
    }
    pub(crate) fn provider(
        self: &Arc<Self>,
        credentials: Option<Arc<dyn GitHubCredentialProvider>>,
        http: Arc<dyn HttpClient>,
    ) -> Arc<dyn GitHubProvider> {
        Arc::new(Provider {
            runtime: self.clone(),
            credentials,
            http,
        })
    }
    async fn start(&self) -> github::Result<(Arc<Running>, CancellationToken)> {
        let mut lifecycle = self.lifecycle.lock().await;
        if !self.policy.is_extension_enabled(ID) {
            return Err(unavailable());
        }
        if lifecycle.token().is_cancelled() {
            *lifecycle = CancellationSource::new();
        }
        // Hold the previous supervisor and publication lease through every in-flight
        // call. A generation change never replays a write or starts an idle provider.
        let selected = self.development.get().and_then(|select| select());
        let (executable, lease) = match selected {
            Some((path, lease)) => (path, Some(lease)),
            None => (self.executable.clone(), None),
        };
        let previous = self.running.lock().map_err(|_| unavailable())?.clone();
        let next = match previous {
            Some(active) if active.executable == executable => active,
            _ => Arc::new(Running {
                supervisor: self.create_supervisor(&executable)?,
                executable,
                executor: self.executor.clone(),
                lease,
            }),
        };
        next.supervisor.start().await.map_err(|_| unavailable())?;
        *self.running.lock().map_err(|_| unavailable())? = Some(next.clone());
        Ok((next, lifecycle.token()))
    }
}
#[async_trait::async_trait]
impl BuiltInExtensionRuntime for GitHubExtensionRuntime {
    fn id(&self) -> &str {
        ID
    }
    fn is_running(&self) -> bool {
        self.running
            .lock()
            .is_ok_and(|active| active.as_ref().is_some_and(|r| r.supervisor.is_running()))
    }
    async fn reconcile_enablement(&self) -> Result<(), ExtensionHostError> {
        let _lifecycle = self.lifecycle.lock().await;
        if !self.policy.is_extension_enabled(ID) {
            _lifecycle.cancel();
            let active = self
                .running
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            if let Some(active) = active {
                active.supervisor.shutdown().await?;
            }
        }
        Ok(())
    }
}
impl Drop for Running {
    fn drop(&mut self) {
        let supervisor = self.supervisor.clone();
        let lease = self.lease.take();
        self.executor.spawn(async move {
            let _ = supervisor.shutdown().await;
            drop(lease);
        });
    }
}
struct Provider {
    runtime: Arc<GitHubExtensionRuntime>,
    credentials: Option<Arc<dyn GitHubCredentialProvider>>,
    http: Arc<dyn HttpClient>,
}

fn public_get(repository: &github::Repository, suffix: &str) -> github::Result<Access<'static>> {
    if !repository.host.eq_ignore_ascii_case("github.com") {
        return Err(Error::AuthenticationRequired);
    }
    let repo = github::Repository::new(
        repository.host.clone(),
        repository.owner.clone(),
        repository.name.clone(),
    )?;
    Ok(Access::PublicGet(format!(
        "/repos/{}/{}/{suffix}",
        repo.owner, repo.name
    )))
}

// Bind agent HTTP to the reviewed repository. The extension owns request bodies
// and response semantics. Only the host can grant a mutation.
struct ToolAccess {
    path: String,
    operation: github::GitHubToolOperation,
    number: Option<u64>,
    submitted: AtomicBool,
}

impl ToolAccess {
    fn permits(&self, method: CoreHttpMethod, url: &url::Url, body: &[u8]) -> bool {
        use github::GitHubToolOperation as Tool;
        let path = url.path();
        if method == CoreHttpMethod::Get && body.is_empty() {
            if self.operation == Tool::Issues && path == "/search/issues" {
                let Some(repo) = self.path.strip_prefix("/repos/") else {
                    return false;
                };
                let mut queries = url.query_pairs().filter(|(key, _)| key == "q");
                return queries
                    .next()
                    .is_some_and(|(_, query)| query.starts_with(&format!("repo:{repo} ")))
                    && queries.next().is_none();
            }
            return path
                .strip_prefix(&self.path)
                .is_some_and(|suffix| suffix.is_empty() || suffix.starts_with('/'));
        }
        let Some(suffix) = path.strip_prefix(&self.path) else {
            return false;
        };
        if url.query().is_some() {
            return false;
        }
        match (self.operation, method, self.number) {
            (Tool::CreateIssue, CoreHttpMethod::Post, _) => suffix == "/issues",
            (Tool::CreatePullRequest, CoreHttpMethod::Post, _) => suffix == "/pulls",
            (Tool::CreateComment, CoreHttpMethod::Post, Some(number)) => {
                suffix == format!("/issues/{number}/comments")
            }
            (Tool::UpdateIssue, CoreHttpMethod::Patch, Some(number)) => {
                suffix == format!("/issues/{number}")
            }
            _ => false,
        }
    }
}

enum Access<'a> {
    Account(&'a GitHubAuthorization),
    Tool(&'a GitHubAuthorization, ToolAccess),
    Retest(
        &'a GitHubAuthorization,
        String,
        std::sync::Mutex<Option<String>>,
    ),
    Reviewed(&'a GitHubAuthorization, &'a AtomicBool),
    Environment(&'a GitHubAuthorization, String),
    PublicGet(String),
    Offline,
}

#[async_trait::async_trait]
impl GitHubProvider for Provider {
    fn check_available(&self) -> github::Result<()> {
        if self.runtime.policy.is_extension_enabled(ID) {
            Ok(())
        } else {
            Err(unavailable())
        }
    }

    async fn supports_reviewed_actions(&self) -> github::Result<bool> {
        let (running, _) = self.runtime.start().await?;
        Ok(running
            .supervisor
            .snapshot()
            .registrations
            .iter()
            .any(|registration| registration.registration_id == "github.api.v3"))
    }

    async fn call(
        &self,
        authorization: Option<GitHubAuthorization>,
        request: GitHubRequest,
        cancellation: &CancellationToken,
    ) -> github::Result<GitHubResponse> {
        let reviewed = matches!(
            request,
            GitHubRequest::ApplyPullRequest { .. }
                | GitHubRequest::ApplyIssueUpdate { .. }
                | GitHubRequest::RequestReview { .. }
        );
        let submitted = AtomicBool::new(false);
        let result = self
            .invoke(
                authorization,
                request,
                cancellation,
                reviewed.then_some(&submitted),
            )
            .await;
        if !reviewed {
            return result;
        }
        // The HTTP boundary is authoritative even if the child exits between
        // reading the target and sending the mutation.
        match (submitted.load(Ordering::Acquire), result) {
            (false, _) if cancellation.is_cancelled() => {
                Ok(GitHubResponse::PreflightFailed(Error::Cancelled))
            }
            (
                false,
                Err(Error::SubmissionUncertain)
                | Ok(GitHubResponse::PreflightFailed(Error::SubmissionUncertain)),
            ) => Ok(GitHubResponse::PreflightFailed(unavailable())),
            (false, Err(error) | Ok(GitHubResponse::PreflightFailed(error))) => {
                Ok(GitHubResponse::PreflightFailed(error))
            }
            (false, Ok(_)) => Ok(GitHubResponse::PreflightFailed(Error::InvalidResponse(
                "Missing GitHub mutation".into(),
            ))),
            (true, Ok(GitHubResponse::PreflightFailed(_))) => Err(Error::SubmissionUncertain),
            (true, response) => response,
        }
    }
}
impl Provider {
    async fn invoke(
        &self,
        authorization: Option<GitHubAuthorization>,
        request: GitHubRequest,
        cancellation: &CancellationToken,
        submitted: Option<&AtomicBool>,
    ) -> github::Result<GitHubResponse> {
        cancellation.check().map_err(|_| Error::Cancelled)?;
        // Bind an anonymous invocation to its exact resource, including during pagination.
        let access = if let Some(grant) = &authorization {
            self.validate_grant(grant).await?;
            if let Some(submitted) = submitted {
                Access::Reviewed(grant, submitted)
            } else if let GitHubRequest::AgentTool {
                operation,
                arguments,
            } = &request
            {
                if grant.host != "github.com"
                    || arguments
                        .account_id
                        .as_ref()
                        .is_some_and(|id| id != &grant.account_id)
                    || (operation.requires_account() && arguments.account_id.is_none())
                {
                    return Err(Error::AuthenticationRequired);
                }
                let repo = github::Repository::new(
                    grant.host.clone(),
                    arguments.owner.clone(),
                    arguments.repository.clone(),
                )?;
                Access::Tool(
                    grant,
                    ToolAccess {
                        path: format!("/repos/{}/{}", repo.owner, repo.name),
                        operation: *operation,
                        number: arguments.number,
                        submitted: AtomicBool::new(false),
                    },
                )
            } else if let GitHubRequest::ActionsRetest { repository, .. } = &request {
                if grant.host != "github.com" || !repository.host.eq_ignore_ascii_case(&grant.host)
                {
                    return Err(unavailable());
                }
                Access::Retest(
                    grant,
                    format!("/repos/{}/{}/actions/", repository.owner, repository.name),
                    std::sync::Mutex::new(None),
                )
            } else if let GitHubRequest::Sandbox {
                environment,
                action: github::SandboxAction::Environment | github::SandboxAction::Preview(_),
            } = &request
            {
                Access::Environment(
                    grant,
                    format!("https://api.githubcopilot.com/agents/environments/{environment}"),
                )
            } else {
                Access::Account(grant)
            }
        } else {
            match &request {
                GitHubRequest::ReporterSearch { .. } => Access::PublicGet("/search/issues".into()),
                GitHubRequest::ShareLink(_) | GitHubRequest::ValidateIssueQuery { .. } => {
                    Access::Offline
                }
                GitHubRequest::IssueLabels { repository } => public_get(repository, "labels")?,
                GitHubRequest::ScanIssues {
                    repository,
                    scan: github::IssueScan::Start { .. } | github::IssueScan::Continue { .. },
                }
                | GitHubRequest::Issues { repository, .. }
                | GitHubRequest::SyncIssues {
                    repository,
                    query:
                        github::IssueSyncQuery::Open { .. } | github::IssueSyncQuery::Changes { .. },
                    ..
                } => public_get(repository, "issues")?,
                GitHubRequest::ScanIssues {
                    repository,
                    scan: github::IssueScan::Confirm { number, .. },
                }
                | GitHubRequest::RefreshIssue { repository, number }
                | GitHubRequest::IssueMetadata { repository, number }
                | GitHubRequest::SyncIssues {
                    repository,
                    query: github::IssueSyncQuery::Tracked { number },
                    ..
                } if *number > 0 => public_get(repository, &format!("issues/{number}"))?,
                _ => return Err(Error::AuthenticationRequired),
            }
        };
        let channel = request.channel();
        let write = request.is_write();
        let uncertain = || write && submitted.is_none_or(|flag| flag.load(Ordering::Acquire));
        let runtime = self.runtime.clone();
        let token = cancellation.clone();
        let payload = serde_json::to_value(GitHubInvocation {
            authorization: authorization.clone(),
            request,
        })
        .map_err(|_| Error::InvalidInput("Invalid GitHub invocation".into()))?;
        let deadline = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| unavailable())?
            .as_millis() as u64
            + 600_000;

        let (running, runtime_cancellation) = runtime.start().await?;
        token.check().map_err(|_| Error::Cancelled)?;
        if !running
            .supervisor
            .snapshot()
            .registrations
            .iter()
            .any(|registration| registration.registration_id == channel)
        {
            return Err(unavailable());
        }
        let handle = running
            .supervisor
            .begin_invoke(ExtensionInvocation {
                registration_id: channel.into(),
                operation: "receiveData".into(),
                payload,
                deadline_unix_millis: NonZeroU64::new(deadline).ok_or_else(unavailable)?,
            })
            .await
            .map_err(|_| {
                if uncertain() {
                    Error::SubmissionUncertain
                } else {
                    unavailable()
                }
            })?;

        let wait = handle.wait_with_client_async(
            || true,
            |operation, token, _| self.service(operation, &access, token),
        );
        let cancel = futures::future::select(
            Box::pin(cancellation.cancelled()),
            Box::pin(runtime_cancellation.cancelled()),
        );
        let output = match futures::future::select(Box::pin(wait), cancel).await {
            futures::future::Either::Left((result, _)) => result,
            futures::future::Either::Right((_, mut waiting)) => {
                // A cancelled write may still have a confirmed response. Stop further HTTP
                // requests, but let the extension decode that response before cancelling it.
                if write && !runtime_cancellation.is_cancelled() {
                    let grace = handle.cancel_client_operations();
                    match ash_async_utils::wait_until(
                        waiting.as_mut(),
                        std::time::Instant::now() + grace,
                        &runtime_cancellation,
                    )
                    .await
                    {
                        Ok(ash_async_utils::WaitOutcome::Ready(result)) => result,
                        _ => {
                            let _ = handle.cancel(external_ext_protocol::CancelReason::Caller);
                            waiting.await
                        }
                    }
                } else {
                    let _ = handle.cancel(external_ext_protocol::CancelReason::Caller);
                    waiting.await
                }
            }
        }
        .map_err(|_| {
            if uncertain() {
                Error::SubmissionUncertain
            } else if cancellation.is_cancelled() {
                Error::Cancelled
            } else {
                unavailable()
            }
        })?;
        let response: github::Result<GitHubResponse> = serde_json::from_value(output.payload)
            .map_err(|_| {
                if uncertain() {
                    Error::SubmissionUncertain
                } else {
                    Error::InvalidResponse("Invalid GitHub provider response".into())
                }
            })?;
        if !write {
            if !self.runtime.policy.is_extension_enabled(ID) {
                return Err(unavailable());
            }
            cancellation.check().map_err(|_| Error::Cancelled)?;
            if let Some(grant) = &authorization {
                self.validate_grant(grant).await?;
            }
        }
        response
    }
}
impl Provider {
    async fn validate_grant(&self, grant: &GitHubAuthorization) -> github::Result<()> {
        let credentials = self
            .credentials
            .clone()
            .ok_or(Error::AuthenticationRequired)?;
        let grant = grant.clone();
        credentials
            .token(&grant)
            .await
            .map(|_| ())
            .map_err(Error::from)
    }
    async fn service(
        &self,
        operation: ExtensionClientOperation,
        access: &Access<'_>,
        cancellation: CancellationToken,
    ) -> Result<ExtensionClientResult, HostFailure> {
        cancellation.check().map_err(|_| denied())?;
        if !self.runtime.policy.is_extension_enabled(ID) {
            return Err(denied());
        }
        let grant = match access {
            Access::Account(grant)
            | Access::Tool(grant, _)
            | Access::Retest(grant, _, _)
            | Access::Reviewed(grant, _)
            | Access::Environment(grant, _) => Some(*grant),
            Access::PublicGet(_) => None,
            Access::Offline => return Err(denied()),
        };
        match operation {
            ExtensionClientOperation::BackendRequest {
                capability,
                method,
                params,
                progress: None,
            } if capability == "authentication.github" && method == "receiveData" => {
                let request: GitHubAuthenticationRequest =
                    serde_json::from_value(params).map_err(|_| denied())?;
                let GitHubAuthenticationRequest::Token(requested) = request else {
                    return Err(denied());
                };
                if Some(&requested) != grant {
                    return Err(denied());
                }
                let credentials = self.credentials.clone().ok_or_else(denied)?;
                let response = credentials
                    .token(&requested)
                    .await
                    .map(|token| GitHubAuthenticationResponse::Token(token.expose().to_vec()));
                Ok(ExtensionClientResult::Value {
                    value: serde_json::to_value(response).map_err(|_| denied())?,
                })
            }
            ExtensionClientOperation::CoreService {
                request:
                    CoreServiceRequest::HttpExecute {
                        method,
                        url,
                        headers,
                        body,
                    },
            } => {
                let parsed = url::Url::parse(&url).map_err(|_| denied())?;
                let host = grant.map_or("github.com", |grant| grant.host.as_str());
                // Only a redirect issued by the artifact API in this invocation
                // grants a one-use, unauthenticated download. Never send the
                // account token or extension-supplied headers to object storage.
                let mut artifact_link = None;
                let mut download = false;
                if let Access::Retest(_, prefix, link) = access {
                    if method != CoreHttpMethod::Get || !body.is_empty() {
                        return Err(denied());
                    }
                    if parsed.host_str() == Some("api.github.com") {
                        let suffix = parsed.path().strip_prefix(prefix).ok_or_else(denied)?;
                        if suffix
                            .strip_prefix("artifacts/")
                            .and_then(|s| s.strip_suffix("/zip"))
                            .is_some_and(|id| id.parse::<u64>().is_ok())
                        {
                            artifact_link = Some(link);
                        }
                    } else {
                        if link.lock().map_err(|_| denied())?.take().as_deref() != Some(&url) {
                            return Err(denied());
                        }
                        download = true;
                    }
                }
                let api_host = if download {
                    parsed
                        .host_str()
                        .filter(|h| {
                            h.ends_with(".blob.core.windows.net")
                                || h.ends_with(".actions.githubusercontent.com")
                        })
                        .ok_or_else(denied)?
                } else if let Access::Environment(_, expected) = access {
                    if host != "github.com"
                        || method != CoreHttpMethod::Get
                        || !body.is_empty()
                        || &url != expected
                        || parsed.as_str() != expected
                    {
                        return Err(denied());
                    }
                    "api.githubcopilot.com"
                } else if host == "github.com" {
                    "api.github.com"
                } else {
                    host
                };
                if parsed.scheme() != "https"
                    || parsed.host_str() != Some(api_host)
                    || parsed.port().is_some()
                    || !parsed.username().is_empty()
                    || parsed.password().is_some()
                    || parsed.fragment().is_some()
                    || (host != "github.com"
                        && !(parsed.path().starts_with("/api/v3/")
                            || parsed.path() == "/api/graphql"))
                    || matches!(access,Access::Tool(_,tool) if !tool.permits(method,&parsed,&body))
                    || matches!(access, Access::PublicGet(path)
                        if method != CoreHttpMethod::Get || parsed.path() != path || !body.is_empty())
                {
                    return Err(denied());
                }
                let mut headers = headers
                    .into_iter()
                    .map(|(name, value)| HttpHeader::new(name, value))
                    .collect::<Vec<_>>();
                if download {
                    headers = vec![HttpHeader::new("User-Agent", "Ash")];
                } else if let Some(grant) = grant {
                    let credentials = self.credentials.clone().ok_or_else(denied)?;
                    let grant = grant.clone();
                    let token = credentials.token(&grant).await.map_err(|_| denied())?;
                    let token = std::str::from_utf8(token.expose()).map_err(|_| denied())?;
                    // Credentials and authority headers are owned by this host binding.
                    headers.retain(|header| {
                        !header.name().eq_ignore_ascii_case("authorization")
                            && !header.name().eq_ignore_ascii_case("host")
                            && !header.name().eq_ignore_ascii_case("proxy-authorization")
                    });
                    headers.push(HttpHeader::new("Authorization", format!("Bearer {token}")));
                } else if headers.iter().any(|header| {
                    ["authorization", "host", "proxy-authorization", "cookie"]
                        .iter()
                        .any(|name| header.name().eq_ignore_ascii_case(name))
                }) {
                    return Err(denied());
                }
                let method = match method {
                    CoreHttpMethod::Get => HttpMethod::Get,
                    CoreHttpMethod::Post => HttpMethod::Post,
                    CoreHttpMethod::Patch => HttpMethod::Patch,
                    CoreHttpMethod::Put => HttpMethod::Put,
                    CoreHttpMethod::Delete => HttpMethod::Delete,
                };
                let request = HttpRequest::new(method, url, headers, body)
                    .map_err(|_| denied())?
                    .without_redirects();
                let submission = match access {
                    Access::Reviewed(_, submitted) => Some(*submitted),
                    Access::Tool(_, tool) => Some(&tool.submitted),
                    _ => None,
                };
                if let Some(submitted) = submission
                    && request.method() != HttpMethod::Get
                {
                    cancellation.check().map_err(|_| denied())?;
                    if !self.runtime.policy.is_extension_enabled(ID)
                        || submitted.swap(true, Ordering::AcqRel)
                    {
                        return Err(denied());
                    }
                }
                // Keep the existing per-attempt bound even though the API operation
                // may make several calls (pagination, review identity checks).
                let source = cancellation.child_source();
                let _cancel = source.cancel_on_drop();
                let token = source.token();
                let send = async { self.http.send_async(&request, &token, None).await };
                let mut send = std::pin::pin!(send);
                let response = match ash_async_utils::wait_until(
                    send.as_mut(),
                    std::time::Instant::now() + Duration::from_secs(30),
                    &cancellation,
                )
                .await
                {
                    Ok(ash_async_utils::WaitOutcome::Ready(response)) => response,
                    Ok(ash_async_utils::WaitOutcome::TimedOut) => {
                        source.cancel_with(ash_async_utils::CancellationReason::DeadlineExceeded);
                        let _ = send.await;
                        Err(ash_http_client::HttpClientError::Connection(
                            ash_http_client::HttpConnectionFailure::Timeout,
                        ))
                    }
                    Err(_) => {
                        // The server may already have accepted a write. Preserve a confirmed
                        // response even when the caller cancelled while it was in flight.
                        source.cancel();
                        send.await
                    }
                }
                .map_err(|error| HostFailure {
                    code: if source.token().cancellation().is_some_and(|signal| {
                        *signal.reason() == ash_async_utils::CancellationReason::DeadlineExceeded
                    }) || matches!(
                        error,
                        ash_http_client::HttpClientError::Connection(
                            ash_http_client::HttpConnectionFailure::Timeout
                        )
                    ) {
                        HostErrorCode::DeadlineExceeded
                    } else {
                        HostErrorCode::Internal
                    },
                    message: "GitHub extension HTTP service unavailable".into(),
                })?;
                if let Some(link) = artifact_link
                    && response.status() == 302
                {
                    let url = response
                        .headers()
                        .iter()
                        .find(|h| h.name().eq_ignore_ascii_case("location"))
                        .and_then(|h| url::Url::parse(h.value()).ok())
                        .ok_or_else(denied)?;
                    *link.lock().map_err(|_| denied())? = Some(url.to_string());
                }
                if response.body().len()
                    > if download {
                        1024 * 1024
                    } else {
                        8 * 1024 * 1024
                    }
                {
                    return Err(denied());
                }
                Ok(ExtensionClientResult::CoreService {
                    response: CoreServiceResponse::HttpExecuted {
                        status: response.status(),
                        headers: response
                            .headers()
                            .iter()
                            .map(|header| (header.name().into(), header.value().into()))
                            .collect(),
                        body: response.body().to_vec(),
                    },
                })
            }
            _ => Err(denied()),
        }
    }
}
fn denied() -> HostFailure {
    HostFailure {
        code: HostErrorCode::PermissionDenied,
        message: "GitHub extension service access denied".into(),
    }
}
fn unavailable() -> Error {
    Error::Unavailable("GitHub API extension unavailable".into())
}
#[cfg(test)]
#[path = "runtime_tests.rs"]
mod tests;
