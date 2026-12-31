use ash_async_utils::CancellationToken;
use ash_http_client::HttpClient;
use ash_http_client::HttpHeader;
use ash_http_client::HttpMethod;
use ash_http_client::HttpRequest;
use ash_login::AccountMultiplicity;
use ash_login::AccountRef;
use ash_login::AccountSnapshot;
use ash_login::AccountStatus;
use ash_login::BeginLogin;
use ash_login::BeginLoginRequest;
use ash_login::CancelLoginOutcome;
use ash_login::CompleteLogin;
use ash_login::InteractiveLoginDriver;
use ash_login::LoginCompletionOutcome;
use ash_login::LoginError;
use ash_login::LoginErrorKind;
use ash_login::LoginFailure;
use ash_login::LoginId;
use ash_login::LoginMethod;
use ash_login::extension::AuthenticationEvents;
use ash_secrets::SecretKey;
use ash_secrets::SecretStore;
use ash_secrets::SecretValue;
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::Deserialize;
use serde::Serialize;
use sha2::Digest;
use sha2::Sha256;
use std::collections::BTreeMap;
use std::io::Read;
use std::io::Write;
use std::net::TcpListener;
use std::net::TcpStream;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::Weak;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::time::Duration;
use std::time::Instant;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;
use url::Url;
use url::form_urlencoded;
use zeroize::Zeroize;

use github::GITHUB_PROVIDER_ID;
use github::GitHubAccount;
use github::GitHubAccountManager;
use github::GitHubAuthorization;
use github::GitHubBrowserConfig;
use github::GitHubCredentialProvider;

const USER_URL: &str = "https://api.github.com/user";
const CREDENTIAL_KEY: &str = "provider/github/current/oauth";
const ACCOUNTS_KEY: &str = "provider/github/accounts";
const REFRESH_MARGIN: u64 = 300;
const CANCELLATION_POLL_INTERVAL: Duration = Duration::from_millis(100);
const LOGIN_TIMEOUT: Duration = Duration::from_secs(600);

struct BrowserAuthorization {
    client_id: String,
    authorize_url: Url,
    token_url: Url,
}

/// Owns GitHub accounts; browser authorization additionally requires the product token broker.
pub struct GitHubOAuth {
    browsers: BTreeMap<String, BrowserAuthorization>,
    http: Arc<dyn HttpClient>,
    secrets: Arc<dyn SecretStore>,
    self_weak: Weak<Self>,
    events: Mutex<Option<Weak<dyn AuthenticationEvents>>>,
    active: Mutex<BTreeMap<LoginId, Arc<AtomicBool>>>,
    credential_lock: tokio::sync::Mutex<()>,
}

impl GitHubOAuth {
    pub fn new(
        client_id: String,
        broker_base_url: Url,
        http: Arc<dyn HttpClient>,
        secrets: Arc<dyn SecretStore>,
    ) -> Result<Arc<Self>, LoginError> {
        Self::configured(
            vec![GitHubBrowserConfig {
                host: "github.com".into(),
                client_id,
                broker_base_url,
            }],
            http,
            secrets,
        )
    }

    pub fn configured(
        configurations: Vec<GitHubBrowserConfig>,
        http: Arc<dyn HttpClient>,
        secrets: Arc<dyn SecretStore>,
    ) -> Result<Arc<Self>, LoginError> {
        let mut browsers = BTreeMap::new();
        for config in configurations {
            let host = normalized_host(&config.host)?;
            let base = config.broker_base_url;
            if config.client_id.is_empty()
                || !config
                    .client_id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric())
                || !github::connector::valid_broker(&base)
            {
                return Err(error(
                    LoginErrorKind::InvalidInput,
                    "Invalid GitHub browser authorization configuration",
                ));
            }
            let browser = BrowserAuthorization {
                client_id: config.client_id,
                authorize_url: base.join("v1/oauth/github/authorize").map_err(|_| {
                    error(LoginErrorKind::InvalidInput, "Invalid GitHub broker URL")
                })?,
                token_url: base.join("v1/oauth/github/token").map_err(|_| {
                    error(LoginErrorKind::InvalidInput, "Invalid GitHub broker URL")
                })?,
            };
            if browsers.insert(host, browser).is_some() {
                return Err(error(
                    LoginErrorKind::InvalidInput,
                    "Duplicate GitHub browser authorization host",
                ));
            }
        }
        Ok(Self::with_browser(browsers, http, secrets))
    }

    /// Token connections work independently of the product's browser authorization configuration.
    pub fn tokens(http: Arc<dyn HttpClient>, secrets: Arc<dyn SecretStore>) -> Arc<Self> {
        Self::with_browser(BTreeMap::new(), http, secrets)
    }

    fn with_browser(
        browsers: BTreeMap<String, BrowserAuthorization>,
        http: Arc<dyn HttpClient>,
        secrets: Arc<dyn SecretStore>,
    ) -> Arc<Self> {
        Arc::new_cyclic(|self_weak| Self {
            browsers,
            http,
            secrets,
            self_weak: self_weak.clone(),
            events: Mutex::new(None),
            active: Mutex::new(BTreeMap::new()),
            credential_lock: tokio::sync::Mutex::new(()),
        })
    }

    pub(crate) fn stop(&self) {
        let mut active = self.active.lock().expect("GitHub login state lock");
        for cancelled in active.values() {
            cancelled.store(true, Ordering::Release);
        }
        active.clear();
    }

    pub fn install_events(&self, events: &Arc<dyn AuthenticationEvents>) {
        *self.events.lock().expect("GitHub events lock") = Some(Arc::downgrade(events));
    }

    fn credential_key() -> SecretKey {
        SecretKey::new(CREDENTIAL_KEY).expect("static GitHub credential key")
    }

    fn accounts_key() -> SecretKey {
        SecretKey::new(ACCOUNTS_KEY).expect("static GitHub accounts key")
    }

    fn load_credentials(&self) -> Result<Credentials, LoginError> {
        let stored = self.secrets.load(&Self::accounts_key()).map_err(|_| {
            error(
                LoginErrorKind::Unavailable,
                "GitHub credential store is unavailable",
            )
        })?;
        if let Some(stored) = stored {
            return serde_json::from_slice(stored.expose())
                .map_err(|_| error(LoginErrorKind::Driver, "Stored GitHub accounts are invalid"));
        }
        // One-way migration keeps existing cloud logins while retiring the single-account key.
        let legacy = self.secrets.load(&Self::credential_key()).map_err(|_| {
            error(
                LoginErrorKind::Unavailable,
                "GitHub credential store is unavailable",
            )
        })?;
        let mut catalog = Credentials::default();
        if let Some(legacy) = legacy {
            let credential: Credential = serde_json::from_slice(legacy.expose()).map_err(|_| {
                error(
                    LoginErrorKind::Driver,
                    "Stored GitHub credential is invalid",
                )
            })?;
            let id = credential.identity();
            catalog.default_account = Some(id.clone());
            catalog.accounts.insert(id, credential);
            self.save_credentials(&catalog)?;
            self.secrets.delete(&Self::credential_key()).map_err(|_| {
                error(
                    LoginErrorKind::Unavailable,
                    "GitHub credential migration failed",
                )
            })?;
        }
        Ok(catalog)
    }

    fn save_credentials(&self, catalog: &Credentials) -> Result<(), LoginError> {
        let bytes = serde_json::to_vec(catalog).map_err(|_| {
            error(
                LoginErrorKind::Driver,
                "GitHub credentials could not be encoded",
            )
        })?;
        self.secrets
            .store(&Self::accounts_key(), &SecretValue::new(bytes))
            .map_err(|_| {
                error(
                    LoginErrorKind::Unavailable,
                    "GitHub credential store is unavailable",
                )
            })
    }

    fn store_credential(&self, credential: &Credential) -> Result<(), LoginError> {
        self.save_grant(&mut self.load_credentials()?, credential.clone(), true)
            .map(|_| ())
    }

    fn save_grant(
        &self,
        catalog: &mut Credentials,
        mut credential: Credential,
        make_default: bool,
    ) -> Result<AccountSnapshot, LoginError> {
        let id = credential.identity();
        // Logout removes the revision counter. A fresh grant identity prevents
        // reconnecting with the same token from reviving an earlier operation.
        credential.grant_nonce = random_base64url()?;
        if let Some(previous) = catalog.accounts.get(&id) {
            credential.credential_revision = previous.credential_revision.saturating_add(1);
        }
        // Cloud-only consumers use the cloud grant; connecting Enterprise does not replace it.
        if (make_default && credential.host == "github.com") || catalog.default_account.is_none() {
            catalog.default_account = Some(id.clone());
        }
        let snapshot = credential.snapshot();
        catalog.accounts.insert(id, credential);
        self.save_credentials(catalog)?;
        Ok(snapshot)
    }

    async fn current_credential(&self) -> Result<Option<Credential>, LoginError> {
        self.credential_for(None).await
    }

    async fn credential_for(
        &self,
        selection: Option<&str>,
    ) -> Result<Option<Credential>, LoginError> {
        let _lock = self.credential_lock.lock().await;
        let mut catalog = self.load_credentials()?;
        let Some(id) = selection
            .map(str::to_owned)
            .or_else(|| catalog.default_account.clone())
        else {
            return Ok(None);
        };
        let Some(mut credential) = catalog.accounts.remove(&id) else {
            return Ok(None);
        };
        if !credential.client_id.is_empty()
            && self
                .browsers
                .get(&credential.host)
                .is_some_and(|browser| credential.client_id != browser.client_id)
        {
            return Ok(None);
        }
        if credential.needs_refresh()
            && credential.can_refresh()
            && self.browsers.contains_key(&credential.host)
        {
            match self.refresh_token(&credential).await {
                Ok(token) => {
                    let user = self.user(&credential.host, &token.access_token).await?;
                    if user.id.to_string() != credential.account_id {
                        return Err(error(
                            LoginErrorKind::Driver,
                            "GitHub account changed during token refresh",
                        ));
                    }
                    credential.replace_token(token);
                    catalog.accounts.insert(id, credential.clone());
                    self.save_credentials(&catalog)?;
                    if let Some(service) = self
                        .events
                        .lock()
                        .map_err(lock_error)?
                        .as_ref()
                        .and_then(Weak::upgrade)
                    {
                        service.update_account(credential.snapshot())?;
                    }
                }
                Err(failure) if failure.kind() == LoginErrorKind::ExternalLoginRequired => {}
                Err(failure) => return Err(failure),
            }
        }
        Ok(Some(credential))
    }

    pub(super) fn authorization_url(
        mut url: Url,
        client_id: &str,
        redirect_uri: &str,
        state: &str,
        challenge: &str,
    ) -> Url {
        url.query_pairs_mut()
            .append_pair("client_id", client_id)
            .append_pair("redirect_uri", redirect_uri)
            .append_pair("state", state)
            .append_pair("code_challenge", challenge)
            .append_pair("code_challenge_method", "S256");
        url
    }

    pub(super) async fn exchange_code(
        &self,
        url: &Url,
        client_id: &str,
        code: &str,
        redirect_uri: &str,
        verifier: &str,
    ) -> Result<ash_http_client::HttpResponse, LoginError> {
        self.post_form(
            url.as_str(),
            &[
                ("client_id", client_id),
                ("grant_type", "authorization_code"),
                ("code", code),
                ("redirect_uri", redirect_uri),
                ("code_verifier", verifier),
            ],
        )
        .await
    }

    pub(super) async fn refresh_grant(
        &self,
        url: &Url,
        client_id: &str,
        token: &str,
    ) -> Result<ash_http_client::HttpResponse, LoginError> {
        self.post_form(
            url.as_str(),
            &[
                ("client_id", client_id),
                ("grant_type", "refresh_token"),
                ("refresh_token", token),
            ],
        )
        .await
    }

    fn authorize(&self, host: &str) -> Result<BrowserGrant, LoginError> {
        let browser = self.browsers.get(host).ok_or_else(|| {
            error(
                LoginErrorKind::Unavailable,
                "GitHub browser authorization is not configured",
            )
        })?;
        let state = random_base64url()?;
        let verifier = random_base64url()?;
        let path = format!("/github-oauth/{}", random_base64url()?);
        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|_| error(LoginErrorKind::Unavailable, "GitHub callback cannot listen"))?;
        listener
            .set_nonblocking(true)
            .map_err(|_| error(LoginErrorKind::Unavailable, "GitHub callback cannot listen"))?;
        let port = listener
            .local_addr()
            .map_err(|_| {
                error(
                    LoginErrorKind::Unavailable,
                    "GitHub callback address is unavailable",
                )
            })?
            .port();
        let redirect_uri = format!("http://127.0.0.1:{port}{path}");
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        let authorization_url = Self::authorization_url(
            browser.authorize_url.clone(),
            &browser.client_id,
            &redirect_uri,
            &state,
            &challenge,
        );
        Ok(BrowserGrant {
            host: host.to_owned(),
            listener,
            redirect_uri,
            path,
            state,
            verifier,
            authorization_url,
        })
    }

    async fn access_request(
        &self,
        account_id: &str,
        access: ash_login::GitHubAccess,
    ) -> Result<AccessRequest, LoginError> {
        let current = self
            .credential_for(Some(account_id))
            .await?
            .ok_or_else(|| error(LoginErrorKind::NotFound, "GitHub account is unavailable"))?;
        let Some(scopes) = &current.oauth_scopes else {
            return Err(error(
                LoginErrorKind::InvalidInput,
                "GitHub account does not support incremental authorization",
            ));
        };
        let scope = match access {
            ash_login::GitHubAccess::Repository => "repo",
            ash_login::GitHubAccess::Notifications => "notifications",
        };
        let mut requested = scopes.clone();
        if !current.has_scope(scope) {
            requested.push(scope.into());
        }
        Ok(AccessRequest {
            previous: current.authorization(),
            requested,
        })
    }

    async fn await_authorization(
        &self,
        grant: BrowserGrant,
        cancelled: &AtomicBool,
    ) -> Result<Credential, AuthorizationFailure> {
        let browser = self.browsers.get(&grant.host).ok_or_else(|| {
            error(
                LoginErrorKind::Unavailable,
                "GitHub browser authorization is not configured",
            )
        })?;
        let deadline = Instant::now() + LOGIN_TIMEOUT;
        loop {
            if cancelled.load(Ordering::Acquire) {
                return Err(AuthorizationFailure::Cancelled);
            }
            if Instant::now() >= deadline {
                return Err(error(LoginErrorKind::Driver, "GitHub authorization expired").into());
            }
            match grant.listener.accept() {
                Ok((mut stream, _)) => {
                    let Some(code) = read_callback(&mut stream, &grant.path, &grant.state)? else {
                        continue;
                    };
                    if cancelled.load(Ordering::Acquire) {
                        return Err(AuthorizationFailure::Cancelled);
                    }
                    let response = self
                        .exchange_code(
                            &browser.token_url,
                            &browser.client_id,
                            &code,
                            &grant.redirect_uri,
                            &grant.verifier,
                        )
                        .await?;
                    let token: TokenResponse =
                        serde_json::from_slice(response.body()).map_err(|_| {
                            error(
                                LoginErrorKind::Driver,
                                "GitHub returned an invalid token response",
                            )
                        })?;
                    let token = token.into_token()?;
                    let user = self.user(&grant.host, &token.access_token).await?;
                    let mut credential = Credential::new(token, user, browser.client_id.clone());
                    credential.host = grant.host.clone();
                    return Ok(credential);
                }
                Err(failure) if failure.kind() == std::io::ErrorKind::WouldBlock => {
                    tokio::time::sleep(CANCELLATION_POLL_INTERVAL).await;
                }
                Err(_) => {
                    return Err(error(LoginErrorKind::Unavailable, "GitHub callback failed").into());
                }
            }
        }
    }

    async fn refresh_token(&self, credential: &Credential) -> Result<Token, LoginError> {
        let browser = self.browsers.get(&credential.host).ok_or_else(|| {
            error(
                LoginErrorKind::Unavailable,
                "GitHub browser authorization is not configured",
            )
        })?;
        let response = self
            .refresh_grant(
                &browser.token_url,
                &browser.client_id,
                &credential.refresh_token,
            )
            .await?;
        let token: TokenResponse = serde_json::from_slice(response.body()).map_err(|_| {
            error(
                LoginErrorKind::Driver,
                "GitHub returned an invalid token refresh",
            )
        })?;
        if token.error.is_some() {
            return Err(error(
                LoginErrorKind::ExternalLoginRequired,
                "GitHub sign-in has expired",
            ));
        }
        token.into_token()
    }

    pub(super) async fn user(
        &self,
        host: &str,
        access_token: &str,
    ) -> Result<GitHubUser, LoginError> {
        let request = HttpRequest::new(
            HttpMethod::Get,
            if host == "github.com" {
                USER_URL.to_owned()
            } else {
                format!("https://{host}/api/v3/user")
            },
            vec![
                HttpHeader::new("Accept", "application/vnd.github+json"),
                HttpHeader::new("Authorization", format!("Bearer {access_token}")),
                HttpHeader::new("X-GitHub-Api-Version", "2022-11-28"),
                HttpHeader::new("User-Agent", "Ash Desktop"),
            ],
            Vec::new(),
        )
        .map_err(|_| {
            error(
                LoginErrorKind::Driver,
                "GitHub user request could not be constructed",
            )
        })?
        .without_redirects();
        let response = self
            .http
            .execute(&request)
            .await
            .map_err(|_| error(LoginErrorKind::Unavailable, "GitHub is unavailable"))?;
        if !response.is_success() {
            return Err(error(
                LoginErrorKind::Driver,
                "GitHub rejected the account token",
            ));
        }
        let user: GitHubUser = serde_json::from_slice(response.body())
            .map_err(|_| error(LoginErrorKind::Driver, "GitHub returned an invalid account"))?;
        if user.id == 0 || user.login.is_empty() {
            return Err(error(
                LoginErrorKind::Driver,
                "GitHub returned an incomplete account",
            ));
        }
        Ok(user)
    }

    pub(super) async fn post_form(
        &self,
        url: &str,
        fields: &[(&str, &str)],
    ) -> Result<ash_http_client::HttpResponse, LoginError> {
        let response = self.submit_form(url, fields).await?;
        if !response.is_success() {
            return Err(error(LoginErrorKind::Driver, "GitHub OAuth request failed"));
        }
        Ok(response)
    }

    pub(super) async fn submit_form(
        &self,
        url: &str,
        fields: &[(&str, &str)],
    ) -> Result<ash_http_client::HttpResponse, LoginError> {
        let body = form_urlencoded::Serializer::new(String::new())
            .extend_pairs(fields.iter().copied())
            .finish()
            .into_bytes();
        let request = HttpRequest::post(
            url,
            vec![
                HttpHeader::new("Accept", "application/json"),
                HttpHeader::new("Content-Type", "application/x-www-form-urlencoded"),
                HttpHeader::new("User-Agent", "Ash Desktop"),
            ],
            body,
        )
        .map_err(|_| {
            error(
                LoginErrorKind::Driver,
                "GitHub OAuth request could not be constructed",
            )
        })?;
        self.http
            .execute(&request)
            .await
            .map_err(|_| error(LoginErrorKind::Unavailable, "GitHub is unavailable"))
    }

    fn commit_login(
        &self,
        credential: Credential,
        access: Option<AccessRequest>,
    ) -> Result<AccountSnapshot, LoginError> {
        let id = credential.identity();
        let mut catalog = self.load_credentials()?;
        let previous = catalog.accounts.get(&id);
        if let Some(access) = &access {
            if previous.map(Credential::authorization).as_ref() != Some(&access.previous)
                || !access
                    .requested
                    .iter()
                    .all(|scope| credential.has_scope(scope))
            {
                return Err(error(
                    LoginErrorKind::Conflict,
                    "GitHub account or granted permissions changed",
                ));
            }
        } else if let Some(previous) = previous
            && previous.client_id == credential.client_id
            && previous.is_ready()
            && credential.oauth_scopes.is_some()
            && previous
                .oauth_scopes
                .as_ref()
                .is_none_or(|scopes| scopes.iter().any(|scope| !credential.has_scope(scope)))
        {
            // Signing in for identity alone must not replace an existing, broader grant.
            return Ok(previous.snapshot());
        }
        self.save_grant(&mut catalog, credential, access.is_none())
    }

    async fn finish_login(
        &self,
        login_id: LoginId,
        result: Result<Credential, AuthorizationFailure>,
        access: Option<AccessRequest>,
    ) {
        let _lock = self.credential_lock.lock().await;
        let mut active = self.active.lock().expect("GitHub login state lock");
        let Some(cancelled) = active.get(&login_id) else {
            return;
        };
        if cancelled.load(Ordering::Acquire) {
            active.remove(&login_id);
            return;
        }
        let outcome = match result
            .and_then(|credential| self.commit_login(credential, access).map_err(Into::into))
        {
            Ok(account) => LoginCompletionOutcome::Succeeded { account },
            Err(AuthorizationFailure::Cancelled) => LoginCompletionOutcome::Failed {
                failure: LoginFailure {
                    code: "cancelled".into(),
                    message: "GitHub authorization cancelled".into(),
                },
            },
            Err(AuthorizationFailure::Failed(failure)) => LoginCompletionOutcome::Failed {
                failure: LoginFailure {
                    code: "github_login_failed".into(),
                    message: failure.to_string(),
                },
            },
        };
        active.remove(&login_id);
        drop(active);
        if let Some(service) = self
            .events
            .lock()
            .expect("GitHub login service lock")
            .as_ref()
            .and_then(Weak::upgrade)
        {
            let _ = service.complete(CompleteLogin { login_id, outcome });
        }
    }
}

#[async_trait::async_trait]
impl InteractiveLoginDriver for GitHubOAuth {
    fn provider_id(&self) -> &'static str {
        GITHUB_PROVIDER_ID
    }

    async fn read_account(&self) -> Result<Option<AccountSnapshot>, LoginError> {
        Ok(self
            .current_credential()
            .await?
            .map(|credential| credential.snapshot()))
    }

    fn account_multiplicity(&self) -> AccountMultiplicity {
        AccountMultiplicity::Multiple
    }

    async fn read_accounts(&self) -> Result<Vec<AccountSnapshot>, LoginError> {
        let ids: Vec<_> = {
            let _lock = self.credential_lock.lock().await;
            self.load_credentials()?.accounts.into_keys().collect()
        };
        let mut accounts = Vec::new();
        for id in ids {
            if let Some(credential) = self.credential_for(Some(&id)).await? {
                accounts.push(credential.snapshot());
            }
        }
        Ok(accounts)
    }

    async fn begin(&self, request: BeginLoginRequest) -> Result<BeginLogin, LoginError> {
        let mut upgrade = None;
        let host = match &request.method {
            LoginMethod::GitHubAccess { account_id, access } => {
                let request = self.access_request(account_id, *access).await?;
                let host = request.previous.host.clone();
                upgrade = Some(request);
                host
            }
            LoginMethod::GitHubBrowser => "github.com".to_owned(),
            LoginMethod::GitHubEnterpriseBrowser { host } => {
                let host = normalized_host(host)?;
                if host == "github.com" {
                    return Err(error(
                        LoginErrorKind::InvalidInput,
                        "Select an Enterprise GitHub host",
                    ));
                }
                host
            }
            _ => {
                return Err(error(
                    LoginErrorKind::InvalidInput,
                    "GitHub supports browser authorization",
                ));
            }
        };
        let mut active = self.active.lock().map_err(lock_error)?;
        if !active.is_empty() {
            return Err(error(
                LoginErrorKind::Conflict,
                "a GitHub login is already active",
            ));
        }
        let grant = self.authorize(&host)?;
        let mut authorization_url = grant.authorization_url.clone();
        if let Some(access) = &upgrade {
            for scope in &access.requested {
                authorization_url
                    .query_pairs_mut()
                    .append_pair("access", scope);
            }
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        active.insert(request.login_id.clone(), Arc::clone(&cancelled));
        let weak = self.self_weak.clone();
        let login_id = request.login_id.clone();
        tokio::spawn(async move {
            if let Some(runtime) = weak.upgrade() {
                let result = runtime.await_authorization(grant, &cancelled).await;
                runtime.finish_login(login_id, result, upgrade).await;
            }
        });
        Ok(BeginLogin::Browser {
            login_id: request.login_id,
            authorization_url: authorization_url.into(),
        })
    }

    async fn cancel(&self, login_id: &LoginId) -> Result<CancelLoginOutcome, LoginError> {
        let Some(cancelled) = self.active.lock().map_err(lock_error)?.remove(login_id) else {
            return Ok(CancelLoginOutcome::NotFound);
        };
        cancelled.store(true, Ordering::Release);
        Ok(CancelLoginOutcome::Cancelled)
    }

    async fn logout(&self, account: &AccountRef) -> Result<(), LoginError> {
        if account.provider != GITHUB_PROVIDER_ID {
            return Err(error(
                LoginErrorKind::InvalidInput,
                "account is not owned by GitHub",
            ));
        }
        let _lock = self.credential_lock.lock().await;
        let mut active = self.active.lock().map_err(lock_error)?;
        for cancelled in active.values() {
            cancelled.store(true, Ordering::Release);
        }
        active.clear();
        let mut catalog = self.load_credentials()?;
        catalog.accounts.remove(&account.account_id);
        if catalog.default_account.as_deref() == Some(&account.account_id) {
            catalog.default_account = catalog
                .accounts
                .iter()
                .find(|(_, credential)| credential.host == "github.com")
                .or_else(|| catalog.accounts.iter().next())
                .map(|(id, _)| id.clone());
        }
        self.save_credentials(&catalog)
    }
}

#[async_trait::async_trait]
impl GitHubCredentialProvider for GitHubOAuth {
    async fn authorization(&self) -> Result<GitHubAuthorization, LoginError> {
        self.current_credential()
            .await?
            .filter(Credential::is_ready)
            .map(|credential| credential.authorization())
            .ok_or_else(|| {
                error(
                    LoginErrorKind::ExternalLoginRequired,
                    "GitHub authentication is required",
                )
            })
    }

    async fn authorization_for(&self, account_id: &str) -> Result<GitHubAuthorization, LoginError> {
        self.credential_for(Some(account_id))
            .await?
            .filter(Credential::is_ready)
            .map(|credential| credential.authorization())
            .ok_or_else(|| {
                error(
                    LoginErrorKind::ExternalLoginRequired,
                    "GitHub authentication is required",
                )
            })
    }

    async fn token(&self, authorization: &GitHubAuthorization) -> Result<SecretValue, LoginError> {
        let credential = self
            .credential_for(Some(&authorization.account_id))
            .await?
            .filter(Credential::is_ready)
            .filter(|credential| credential.authorization() == *authorization)
            .ok_or_else(|| {
                error(
                    LoginErrorKind::ExternalLoginRequired,
                    "GitHub authorization changed or expired",
                )
            })?;
        Ok(SecretValue::new(
            credential.access_token.as_bytes().to_vec(),
        ))
    }
}

#[async_trait::async_trait]
impl GitHubAccountManager for GitHubOAuth {
    async fn accounts(&self) -> Result<Vec<GitHubAccount>, LoginError> {
        let ids: Vec<_> = {
            let _lock = self.credential_lock.lock().await;
            let catalog = self.load_credentials()?;
            // Consumers without an account picker use the primary grant. Keep the
            // public catalog in that same order so its displayed sender is accurate.
            let mut ids: Vec<_> = catalog.accounts.into_keys().collect();
            if let Some(index) = ids
                .iter()
                .position(|id| Some(id) == catalog.default_account.as_ref())
            {
                let primary = ids.remove(index);
                ids.insert(0, primary);
            }
            ids
        };
        let mut accounts = Vec::new();
        for id in ids {
            if let Some(credential) = self.credential_for(Some(&id)).await? {
                accounts.push(credential.account());
            }
        }
        Ok(accounts)
    }

    async fn connect_token(
        &self,
        host: &str,
        token: SecretValue,
        cancellation: &CancellationToken,
    ) -> Result<GitHubAccount, LoginError> {
        cancellation
            .check()
            .map_err(|_| error(LoginErrorKind::Driver, "GitHub connection was cancelled"))?;
        let host = host.trim().to_ascii_lowercase();
        github::Repository::new(host.clone(), "account".into(), "identity".into())
            .map_err(|_| error(LoginErrorKind::InvalidInput, "GitHub host is invalid"))?;
        let access_token = std::str::from_utf8(token.expose())
            .map_err(|_| error(LoginErrorKind::InvalidInput, "GitHub token is invalid"))?;
        if access_token.is_empty()
            || access_token.len() > 4096
            || access_token
                .bytes()
                .any(|byte| byte.is_ascii_whitespace() || byte.is_ascii_control())
        {
            return Err(error(
                LoginErrorKind::InvalidInput,
                "GitHub token is invalid",
            ));
        }
        let url = if host == "github.com" {
            USER_URL.to_owned()
        } else {
            format!("https://{host}/api/v3/user")
        };
        let request = HttpRequest::new(
            HttpMethod::Get,
            url,
            vec![
                HttpHeader::new("Accept", "application/vnd.github+json"),
                HttpHeader::new("User-Agent", "Ash Desktop"),
                HttpHeader::new("Authorization", format!("Bearer {access_token}")),
            ],
            Vec::new(),
        )
        .map_err(|_| error(LoginErrorKind::InvalidInput, "GitHub token is invalid"))?
        .without_redirects();
        let response = self
            .http
            .send_async(&request, cancellation, None)
            .await
            .map_err(|_| error(LoginErrorKind::Unavailable, "GitHub is unavailable"))?;
        if !response.is_success() {
            return Err(error(
                LoginErrorKind::ExternalLoginRequired,
                "GitHub rejected the account token",
            ));
        }
        let user: GitHubUser = serde_json::from_slice(response.body())
            .map_err(|_| error(LoginErrorKind::Driver, "GitHub returned an invalid account"))?;
        if user.id == 0 || user.login.is_empty() {
            return Err(error(
                LoginErrorKind::Driver,
                "GitHub returned an incomplete account",
            ));
        }
        let mut credential = Credential::new(
            Token {
                scopes: None,
                access_token: access_token.to_owned(),
                refresh_token: String::new(),
                expires_at: None,
                refresh_expires_at: None,
            },
            user,
            String::new(),
        );
        credential.host = host;
        {
            let _lock = self.credential_lock.lock().await;
            cancellation
                .check()
                .map_err(|_| error(LoginErrorKind::Driver, "GitHub connection was cancelled"))?;
            self.store_credential(&credential)?;
        }
        let credential = self
            .credential_for(Some(&credential.identity()))
            .await?
            .ok_or_else(|| error(LoginErrorKind::Driver, "GitHub account was removed"))?;
        if let Some(service) = self
            .events
            .lock()
            .map_err(lock_error)?
            .as_ref()
            .and_then(Weak::upgrade)
        {
            service.update_account(credential.snapshot())?;
        }
        Ok(credential.account())
    }
}

struct AccessRequest {
    previous: GitHubAuthorization,
    requested: Vec<String>,
}

#[derive(Debug)]
enum AuthorizationFailure {
    Cancelled,
    Failed(LoginError),
}

impl From<LoginError> for AuthorizationFailure {
    fn from(error: LoginError) -> Self {
        Self::Failed(error)
    }
}

struct BrowserGrant {
    host: String,
    listener: TcpListener,
    redirect_uri: String,
    path: String,
    state: String,
    verifier: String,
    authorization_url: Url,
}

impl Drop for BrowserGrant {
    fn drop(&mut self) {
        self.verifier.zeroize();
    }
}

#[derive(Deserialize)]
pub(super) struct TokenResponse {
    pub(super) scope: Option<String>,
    pub(super) error: Option<String>,
    pub(super) access_token: Option<String>,
    pub(super) refresh_token: Option<String>,
    expires_in: Option<u64>,
    refresh_token_expires_in: Option<u64>,
    pub(super) token_type: Option<String>,
}

impl TokenResponse {
    fn into_token(mut self) -> Result<Token, LoginError> {
        if !self
            .token_type
            .as_deref()
            .is_some_and(|value| value.eq_ignore_ascii_case("bearer"))
        {
            return Err(error(
                LoginErrorKind::Driver,
                "GitHub returned an invalid token type",
            ));
        }
        let access_token = self
            .access_token
            .take()
            .filter(|token| !token.is_empty())
            .ok_or_else(|| {
                error(
                    LoginErrorKind::Driver,
                    "GitHub returned an empty access token",
                )
            })?;
        let refresh_token = self.refresh_token.take().unwrap_or_default();
        if self.expires_in.is_some() && refresh_token.is_empty() {
            return Err(error(
                LoginErrorKind::Driver,
                "GitHub omitted the refresh token",
            ));
        }
        Ok(Token {
            scopes: self.scope.as_deref().map(|scope| {
                scope
                    .split([',', ' '])
                    .filter(|value| matches!(*value, "repo" | "notifications"))
                    .map(str::to_owned)
                    .collect()
            }),
            access_token,
            refresh_token,
            expires_at: self.expires_in.map(|seconds| now().saturating_add(seconds)),
            refresh_expires_at: self
                .refresh_token_expires_in
                .map(|seconds| now().saturating_add(seconds)),
        })
    }
}

impl Drop for TokenResponse {
    fn drop(&mut self) {
        self.access_token.zeroize();
        self.refresh_token.zeroize();
    }
}

struct Token {
    scopes: Option<Vec<String>>,
    access_token: String,
    refresh_token: String,
    expires_at: Option<u64>,
    refresh_expires_at: Option<u64>,
}

#[derive(Default, Deserialize, Serialize)]
struct Credentials {
    default_account: Option<String>,
    accounts: BTreeMap<String, Credential>,
}

fn cloud_host() -> String {
    "github.com".into()
}

#[derive(Clone, Deserialize, Serialize)]
struct Credential {
    #[serde(default)]
    oauth_scopes: Option<Vec<String>>,
    #[serde(default = "cloud_host")]
    host: String,
    #[serde(default)]
    client_id: String,
    access_token: String,
    refresh_token: String,
    expires_at: Option<u64>,
    refresh_expires_at: Option<u64>,
    account_id: String,
    login: String,
    credential_revision: u64,
    #[serde(default)]
    grant_nonce: String,
}

impl Credential {
    fn identity(&self) -> String {
        if self.host == "github.com" {
            self.account_id.clone()
        } else {
            format!("{}/{}", self.host, self.account_id)
        }
    }
    fn account(&self) -> GitHubAccount {
        let snapshot = self.snapshot();
        GitHubAccount {
            id: self.identity(),
            host: self.host.clone(),
            login: self.login.clone(),
            status: snapshot.status,
            oauth_scopes: self.oauth_scopes.clone(),
            credential_revision: self.credential_revision,
        }
    }

    fn authorization(&self) -> GitHubAuthorization {
        // A re-login or token replacement must never inherit private cache entries from an older grant.
        let mut digest = Sha256::new();
        digest.update(self.access_token.as_bytes());
        digest.update(self.credential_revision.to_le_bytes());
        digest.update(self.grant_nonce.as_bytes());
        let grant_id = URL_SAFE_NO_PAD.encode(digest.finalize());
        GitHubAuthorization {
            host: self.host.clone(),
            account_id: self.identity(),
            grant_id,
        }
    }

    fn new(token: Token, user: GitHubUser, client_id: String) -> Self {
        Self {
            host: cloud_host(),
            oauth_scopes: (!client_id.is_empty() && !client_id.starts_with("Iv"))
                .then(|| token.scopes.unwrap_or_default()),
            client_id,
            access_token: token.access_token,
            refresh_token: token.refresh_token,
            expires_at: token.expires_at,
            refresh_expires_at: token.refresh_expires_at,
            account_id: user.id.to_string(),
            login: user.login,
            credential_revision: 1,
            grant_nonce: String::new(),
        }
    }

    fn has_scope(&self, scope: &str) -> bool {
        self.oauth_scopes.as_ref().is_some_and(|scopes| {
            scopes
                .iter()
                .any(|value| value == scope || (scope == "notifications" && value == "repo"))
        })
    }

    fn needs_refresh(&self) -> bool {
        self.expires_at
            .is_some_and(|expires_at| expires_at <= now().saturating_add(REFRESH_MARGIN))
    }

    fn can_refresh(&self) -> bool {
        !self.refresh_token.is_empty()
            && self
                .refresh_expires_at
                .is_none_or(|expires_at| expires_at > now())
    }

    fn is_ready(&self) -> bool {
        !self.access_token.is_empty() && !self.needs_refresh()
    }

    fn replace_token(&mut self, token: Token) {
        self.access_token.zeroize();
        self.refresh_token.zeroize();
        if self.oauth_scopes.is_some() && token.scopes.is_some() {
            self.oauth_scopes = token.scopes;
        }
        self.access_token = token.access_token;
        self.refresh_token = token.refresh_token;
        self.expires_at = token.expires_at;
        self.refresh_expires_at = token.refresh_expires_at;
        self.credential_revision += 1;
    }

    fn snapshot(&self) -> AccountSnapshot {
        AccountSnapshot {
            account: AccountRef {
                provider: GITHUB_PROVIDER_ID.into(),
                account_id: self.identity(),
            },
            email: None,
            display_name: Some(self.login.clone()),
            organization: None,
            plan: None,
            status: if self.is_ready() {
                AccountStatus::Ready
            } else {
                AccountStatus::ReauthenticationRequired
            },
            credential_revision: self.credential_revision,
        }
    }
}

impl Drop for Credential {
    fn drop(&mut self) {
        self.access_token.zeroize();
        self.refresh_token.zeroize();
    }
}

#[derive(Deserialize)]
pub(super) struct GitHubUser {
    pub(super) id: u64,
    pub(super) login: String,
    pub(super) name: Option<String>,
}

fn random_base64url() -> Result<String, LoginError> {
    let mut bytes = [0_u8; 32];
    getrandom::getrandom(&mut bytes).map_err(|_| {
        error(
            LoginErrorKind::Unavailable,
            "GitHub authorization randomness is unavailable",
        )
    })?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn read_callback(
    stream: &mut TcpStream,
    path: &str,
    state: &str,
) -> Result<Option<String>, AuthorizationFailure> {
    // Accepted sockets can inherit the listener's nonblocking mode on macOS.
    // The callback reader owns a bounded blocking read, unlike the accept loop.
    stream
        .set_nonblocking(false)
        .map_err(|_| error(LoginErrorKind::Unavailable, "GitHub callback failed"))?;
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .map_err(|_| error(LoginErrorKind::Unavailable, "GitHub callback failed"))?;
    let mut buffer = [0_u8; 8192];
    let mut length = 0;
    while length < buffer.len() {
        let received = stream
            .read(&mut buffer[length..])
            .map_err(|_| error(LoginErrorKind::Driver, "GitHub callback failed"))?;
        if received == 0 {
            break;
        }
        length += received;
        if buffer[..length]
            .windows(4)
            .any(|window| window == b"\r\n\r\n")
        {
            break;
        }
    }
    let request = std::str::from_utf8(&buffer[..length])
        .map_err(|_| error(LoginErrorKind::Driver, "GitHub callback failed"))?;
    let Some(target) = request
        .lines()
        .next()
        .and_then(|line| line.strip_prefix("GET "))
        .and_then(|line| line.split_once(' ').map(|(target, _)| target))
    else {
        let _ = stream.write_all(
            b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        );
        return Ok(None);
    };
    if !target.starts_with('/') || target.starts_with("//") {
        return Ok(None);
    }
    let Ok(url) = Url::parse(&format!("http://127.0.0.1{target}")) else {
        return Ok(None);
    };
    if url.path() != path {
        return Ok(None);
    }
    let values = url.query_pairs().collect::<Vec<_>>();
    let matching_state = values
        .iter()
        .filter(|(key, _)| key == "state")
        .collect::<Vec<_>>();
    let codes = values
        .iter()
        .filter(|(key, _)| key == "code")
        .collect::<Vec<_>>();
    let errors = values
        .iter()
        .filter(|(key, _)| key == "error")
        .collect::<Vec<_>>();
    if matching_state.len() != 1 || matching_state[0].1 != state || codes.len() + errors.len() != 1
    {
        let _ = stream.write_all(
            b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        );
        return Ok(None);
    }
    if let Some((_, reason)) = errors.first() {
        let body = b"Authorization ended. You may close this window.";
        let headers = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
            body.len()
        );
        let _ = stream.write_all(headers.as_bytes());
        let _ = stream.write_all(body);
        if reason == "access_denied" {
            return Err(AuthorizationFailure::Cancelled);
        }
        return Err(error(LoginErrorKind::Driver, "GitHub authorization failed").into());
    }
    let Some(code) = codes
        .first()
        .map(|(_, value)| value.to_string())
        .filter(|value| !value.is_empty())
    else {
        return Ok(None);
    };
    let body = b"Authorization received. You may return to Ash.";
    let headers = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(headers.as_bytes());
    let _ = stream.write_all(body);
    Ok(Some(code))
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system clock precedes Unix epoch")
        .as_secs()
}

fn error(kind: LoginErrorKind, message: &'static str) -> LoginError {
    LoginError::new(kind, message)
}

fn lock_error<T>(_: std::sync::PoisonError<T>) -> LoginError {
    error(
        LoginErrorKind::Unavailable,
        "GitHub login state is unavailable",
    )
}

#[cfg(test)]
#[path = "auth_tests.rs"]
mod tests;

fn normalized_host(host: &str) -> Result<String, LoginError> {
    let host = host.trim().to_ascii_lowercase();
    github::Repository::new(host.clone(), "account".into(), "identity".into())
        .map_err(|_| error(LoginErrorKind::InvalidInput, "Invalid GitHub host"))?;
    Ok(host)
}
