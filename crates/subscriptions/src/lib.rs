//! Background observation of subscription accounts and their model catalogs.
//!
//! The login service owns account state. A catalog port owns model discovery;
//! this crate owns the observation cadence and account-bound model notifications.

use ash_async_utils::CancellationToken;
use ash_async_utils::runtime::Worker;
use ash_async_utils::runtime::blocking;
use ash_login::AccountStatus;
use ash_login::LoginService;
use ash_protocol::ModelConnectionId;
use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;
use std::time::Instant;
use tokio::runtime::Handle;

// Local sign-in publishes account changes immediately. This scan reconciles credentials
// changed by another process, so it does not need an interactive polling cadence.
const ACCOUNT_CHECK_INTERVAL: Duration = Duration::from_secs(60);
const REMOTE_CHECK_INTERVAL: Duration = Duration::from_secs(5 * 60);

/// Discovers models for one subscription connection using its current account.
///
/// Implementations perform provider-specific discovery and return only model
/// metadata. The observer binds the result to the account it observed.
#[async_trait::async_trait]
pub trait SubscriptionCatalog<M, E>: Send + Sync {
    async fn refresh(
        &self,
        connection: &ModelConnectionId,
        cancellation: &CancellationToken,
    ) -> Result<Vec<M>, E>;
    /// Identifies transport failures for which initial discovery may recover promptly.
    fn retry_initial_discovery(&self, _error: &E) -> bool {
        false
    }

    /// Reads a file-owned external credential scope without contacting its endpoint.
    async fn external_scope(&self, connection: &ModelConnectionId) -> Result<Option<String>, E>;
}

/// Receives account-bound model changes from the subscription observer.
///
/// Product hosts convert these values to their own notification protocol.
pub trait SubscriptionEvents<M, E>: Send + Sync {
    fn models_updated(&self, update: ModelsUpdate<M, E>);
    fn external_models_updated(&self, update: ExternalModelsUpdate<M, E>);
}

/// Model discovery outcome for one unchanged subscription account.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ModelsUpdate<M, E> {
    pub connection: String,
    pub account_id: String,
    pub organization: Option<String>,
    pub plan: Option<String>,
    pub result: Result<Vec<M>, E>,
}

/// Observation for an external credential owner, which does not create a login account.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ExternalModelsUpdate<M, E> {
    pub connection: String,
    pub scope: Option<String>,
    pub result: Result<Vec<M>, E>,
}

/// Owns the lifetime of the subscription observation worker.
pub struct SubscriptionObserver {
    _worker: Worker,
}

struct Sources<M, E> {
    login: Arc<LoginService>,
    connections: Vec<&'static str>,
    external_connections: Vec<&'static str>,
    catalog: Arc<dyn SubscriptionCatalog<M, E>>,
    events: Arc<dyn SubscriptionEvents<M, E>>,
}

struct Observed<M, E> {
    models: BTreeMap<String, ModelsUpdate<M, E>>,
    external_models: BTreeMap<String, ExternalModelsUpdate<M, E>>,
    external_attempts: BTreeMap<String, Option<String>>,
    model_attempts: BTreeMap<String, CatalogAttempt>,
    remote_attempts: BTreeMap<String, String>,
}

impl<M, E> Default for Observed<M, E> {
    fn default() -> Self {
        Self {
            models: BTreeMap::new(),
            external_models: BTreeMap::new(),
            external_attempts: BTreeMap::new(),
            model_attempts: BTreeMap::new(),
            remote_attempts: BTreeMap::new(),
        }
    }
}

#[derive(Clone, Eq, PartialEq)]
struct CatalogIdentity {
    account_id: String,
    organization: Option<String>,
    plan: Option<String>,
}

struct CatalogAttempt {
    identity: CatalogIdentity,
    discovered: bool,
    retry: Option<(Instant, Duration)>,
}

impl CatalogAttempt {
    fn retry_after_failure(&mut self) {
        let delay = self.retry.map_or(Duration::from_secs(1), |(_, delay)| {
            (delay * 2).min(Duration::from_secs(30))
        });
        self.retry = Some((Instant::now() + delay, delay));
    }
}

impl SubscriptionObserver {
    /// The host keeps its multithreaded executor running until the observer is dropped.
    pub fn start<M, E>(
        executor: &Handle,
        login: Arc<LoginService>,
        connections: Vec<&'static str>,
        external_connections: Vec<&'static str>,
        catalog: Arc<dyn SubscriptionCatalog<M, E>>,
        events: Arc<dyn SubscriptionEvents<M, E>>,
    ) -> std::io::Result<Self>
    where
        M: Clone + Eq + Send + 'static,
        E: Clone + Eq + Send + std::fmt::Debug + 'static,
    {
        let sources = Sources {
            login,
            connections,
            external_connections,
            catalog,
            events,
        };
        let worker = Worker::spawn(executor, move |token| async move {
            let mut observed = Observed::default();
            let mut next_account = Instant::now();
            let mut next_remote = next_account;
            loop {
                let now = Instant::now();
                if now >= next_account {
                    let remote_due = now >= next_remote;
                    observed.check(&sources, remote_due, &token).await;
                    next_account = Instant::now() + ACCOUNT_CHECK_INTERVAL;
                    if remote_due {
                        next_remote = Instant::now() + REMOTE_CHECK_INTERVAL;
                    }
                } else {
                    // A retry checks the current login identity without polling external credentials.
                    observed.check_models(&sources, false, &token).await;
                }
                let wake = observed
                    .model_attempts
                    .values()
                    .filter_map(|attempt| attempt.retry.map(|(due, _)| due))
                    .min()
                    .unwrap_or(next_account)
                    .min(next_account);
                tokio::select! {
                    _ = token.cancelled() => break,
                    _ = tokio::time::sleep_until(wake.into()) => {}
                }
            }
        })?;
        Ok(Self { _worker: worker })
    }
}

impl<M: Clone + Eq, E: Clone + Eq + std::fmt::Debug> Observed<M, E> {
    async fn check_external(
        &mut self,
        sources: &Sources<M, E>,
        remote_due: bool,
        cancellation: &CancellationToken,
    ) {
        for &connection in &sources.external_connections {
            if cancellation.is_cancelled() {
                return;
            }
            let id = ModelConnectionId::new(connection).expect("registered external connection ID");
            let scope = match sources.catalog.external_scope(&id).await {
                Ok(scope) => scope,
                Err(error) => {
                    log::warn!("External catalog scope observation failed: {error:?}");
                    continue;
                }
            };
            let previous = self.external_attempts.get(connection).cloned().flatten();
            let changed = self.external_attempts.get(connection) != Some(&scope);
            if changed {
                self.external_models.remove(connection);
                self.external_attempts
                    .insert(connection.into(), scope.clone());
                // Retire the old authority before a potentially slow or failed discovery.
                // An unavailable, never-used connection has no prior rows to retire.
                if scope.is_some() || previous.is_some() {
                    sources
                        .events
                        .external_models_updated(ExternalModelsUpdate {
                            connection: connection.into(),
                            scope: scope.clone(),
                            result: Ok(Vec::new()),
                        });
                }
            }
            if scope.is_none() || (!changed && !remote_due) {
                continue;
            }
            let result = sources.catalog.refresh(&id, cancellation).await;
            if cancellation.is_cancelled() {
                return;
            }
            // An external application can rotate or delete its credentials during a request.
            // The manager isolates old results; the observer must also suppress their events.
            if sources.catalog.external_scope(&id).await != Ok(scope.clone()) {
                continue;
            }
            let update = ExternalModelsUpdate {
                connection: connection.into(),
                scope,
                result,
            };
            if self.external_models.get(connection) != Some(&update) {
                sources.events.external_models_updated(update.clone());
                self.external_models.insert(connection.into(), update);
            }
        }
    }

    async fn check(
        &mut self,
        sources: &Sources<M, E>,
        remote_due: bool,
        cancellation: &CancellationToken,
    ) {
        if cancellation.is_cancelled() {
            return;
        }
        self.check_external(sources, remote_due, cancellation).await;
        if cancellation.is_cancelled() {
            return;
        }
        let Ok(state) = sources.login.refresh_providers(&sources.connections).await else {
            log::warn!("Subscription account observation failed");
            return;
        };
        if !state
            .accounts
            .iter()
            .any(|account| account.status == AccountStatus::Ready)
        {
            self.models.clear();
            self.model_attempts.clear();
            self.remote_attempts.clear();
            return;
        }
        for &connection in &sources.connections {
            if cancellation.is_cancelled() {
                return;
            }
            if !sources.login.has_account_metadata_refresher(connection) {
                continue;
            }
            let Some(account) = state.accounts.iter().find(|account| {
                account.account.provider == connection && account.status == AccountStatus::Ready
            }) else {
                continue;
            };
            let changed = self.remote_attempts.get(connection) != Some(&account.account.account_id);
            if !remote_due && !changed {
                continue;
            }
            self.remote_attempts
                .insert(connection.into(), account.account.account_id.clone());
            if let Err(error) = sources
                .login
                .refresh_account_metadata(connection, &account.account.account_id, cancellation)
                .await
            {
                log::warn!("Subscription account refresh failed: {error}");
            }
        }
        if cancellation.is_cancelled() {
            return;
        }
        self.check_models(sources, remote_due, cancellation).await;
    }

    async fn check_models(
        &mut self,
        sources: &Sources<M, E>,
        remote_due: bool,
        cancellation: &CancellationToken,
    ) {
        if cancellation.is_cancelled() {
            return;
        }
        let Ok(state) = blocking(|| sources.login.read()) else {
            self.model_attempts.clear();
            log::warn!("Subscription account observation failed after metadata refresh");
            return;
        };
        self.models.retain(|provider, _| {
            state.accounts.iter().any(|account| {
                account.account.provider == *provider && account.status == AccountStatus::Ready
            })
        });
        self.model_attempts.retain(|provider, _| {
            state.accounts.iter().any(|account| {
                account.account.provider == *provider && account.status == AccountStatus::Ready
            })
        });
        self.remote_attempts.retain(|provider, _| {
            state.accounts.iter().any(|account| {
                account.account.provider == *provider && account.status == AccountStatus::Ready
            })
        });
        for &connection in &sources.connections {
            if cancellation.is_cancelled() {
                return;
            }
            let Some(account) = state.accounts.iter().find(|account| {
                account.account.provider == connection && account.status == AccountStatus::Ready
            }) else {
                continue;
            };
            let identity = CatalogIdentity {
                account_id: account.account.account_id.clone(),
                organization: account.organization.clone(),
                plan: account.plan.clone(),
            };
            let changed = self
                .model_attempts
                .get(connection)
                .is_none_or(|attempt| attempt.identity != identity);
            if changed {
                self.models.remove(connection);
                self.model_attempts.insert(
                    connection.into(),
                    CatalogAttempt {
                        identity,
                        discovered: false,
                        retry: None,
                    },
                );
            }
            let attempt = self
                .model_attempts
                .get_mut(connection)
                .expect("account attempt was registered");
            if !changed
                && !remote_due
                && !attempt.retry.is_some_and(|(due, _)| due <= Instant::now())
            {
                continue;
            }
            let id = ModelConnectionId::new(connection.to_owned())
                .expect("registered subscription provider ID");
            let result = sources.catalog.refresh(&id, cancellation).await;
            if cancellation.is_cancelled() {
                return;
            }
            match &result {
                Err(error)
                    if !attempt.discovered && sources.catalog.retry_initial_discovery(error) =>
                {
                    attempt.retry_after_failure()
                }
                Ok(_) => {
                    attempt.discovered = true;
                    attempt.retry = None;
                }
                Err(_) => attempt.retry = None,
            }
            if let Err(error) = &result {
                log::warn!("Subscription model refresh failed: {error:?}");
            }
            let Ok(current) = blocking(|| sources.login.read()) else {
                log::warn!("Subscription account observation failed after model refresh");
                continue;
            };
            if !current.accounts.iter().any(|current| {
                current.account.provider == connection
                    && current.account.account_id == account.account.account_id
                    && current.organization == account.organization
                    && current.plan == account.plan
                    && current.status == AccountStatus::Ready
            }) {
                self.models.remove(connection);
                self.model_attempts.remove(connection);
                continue;
            }
            let update = ModelsUpdate {
                connection: connection.into(),
                account_id: account.account.account_id.clone(),
                organization: account.organization.clone(),
                plan: account.plan.clone(),
                result,
            };
            if self.models.get(connection) != Some(&update) {
                sources.events.models_updated(update.clone());
                self.models.insert(connection.into(), update);
            }
        }
    }
}

#[cfg(test)]
#[path = "subscription_tests.rs"]
mod tests;
