use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;
use std::time::Instant;
use tokio::sync::mpsc;
use tokio::sync::oneshot;

use ash_async_utils::CancellationToken;
use ash_config::LanguageServerModeConfig;
use ash_config::LanguageServersConfig;
use ash_external_ext::packages::DeferredExtensionPackage;
use ash_install_context::InstallContext;
use ash_lsp_manager::LanguageRequestId;
use ash_lsp_manager::LanguageRequestMetric;
use ash_lsp_manager::LanguageServerFeature;
use ash_lsp_manager::LanguageServerMessageSeverity;
use ash_lsp_manager::LanguageServerMessageSource;
use ash_lsp_manager::LanguageServerState;
use ash_lsp_manager::LspDocumentSnapshot;
use ash_lsp_manager::LspManager;
use ash_lsp_manager::LspManagerConfiguration;
use ash_lsp_manager::LspManagerEvent;
use ash_lsp_manager::LspManagerEventSink;
use ash_lsp_manager::LspManagerNotification;
use ash_lsp_manager::LspManagerRequestResult;
use ash_lsp_manager::LspRequestMetricsSink;
use ash_lsp_server_provider::BASH_LANGUAGE_SERVER_ID;
use ash_lsp_server_provider::JSON_LANGUAGE_SERVER_ID;
use ash_lsp_server_provider::LanguageServerAcquisition;
use ash_lsp_server_provider::LanguageServerExecutionPolicy;
use ash_lsp_server_provider::LanguageServerPreference;
use ash_lsp_server_provider::LspServerLaunch;
use ash_lsp_server_provider::LspServerProviders;
use ash_lsp_server_provider::LspServerResolver;
use ash_lsp_server_provider::ManagedLanguageServer;
use ash_lsp_server_provider::ManagedLanguageServerError;
use ash_lsp_server_provider::TYPESCRIPT_LANGUAGE_SERVER_ID;

use ash_app_server_protocol::protocol::language::LanguageDiagnosticsNotification;
use ash_app_server_protocol::protocol::language::LanguageServerInventoryDto;
use ash_app_server_protocol::protocol::language::LanguageServerInventoryEntryDto;
use ash_app_server_protocol::protocol::language::LanguageServerMessageNotification;
use ash_app_server_protocol::protocol::language::LanguageServerMessageSeverityDto;
use ash_app_server_protocol::protocol::language::LanguageServerMessageSourceDto;
use ash_app_server_protocol::protocol::language::LanguageServerProgressNotification;
use ash_app_server_protocol::protocol::language::LanguageServerSourceDto;
use ash_app_server_protocol::protocol::language::LanguageServerStateDto;
use ash_app_server_protocol::protocol::language::LanguageServerStateNotification;

use super::language_operations::diagnostic_to_dto;
use super::update_broker::UpdateBroker;

const SERVER_START_TIMEOUT: Duration = Duration::from_secs(15);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const FALLBACK_RETRY_DELAY: Duration = Duration::from_secs(30);

/// Document transport retains edits while stopped; semantic requests require a ready server.
#[derive(Clone, Copy, Eq, PartialEq)]
pub(super) enum LanguageDocumentPurpose {
    Synchronization,
    SemanticRequest,
}

struct AppServerLanguageMetrics;

impl LspRequestMetricsSink for AppServerLanguageMetrics {
    fn record(&self, metric: LanguageRequestMetric) {
        log::debug!(
            target: "ash_lsp_manager",
            "request completed: kind={:?} server={} incarnation={} config_generation={} service_generation={} cold={} elapsed_ms={} results={} outcome={:?}",
            metric.kind,
            metric.server.as_deref().unwrap_or("none"),
            metric.server_incarnation.map_or_else(|| "none".into(), |value| value.to_string()),
            metric.configuration_generation,
            metric.service_generation,
            metric.cold_for_incarnation,
            metric.elapsed_millis,
            metric.result_count,
            metric.outcome,
        );
    }
}

struct AppServerLanguageEventSink {
    routes: Arc<std::sync::RwLock<BTreeMap<String, Vec<String>>>>,
    requests: Arc<LanguageRequestResults>,
    sources: Arc<Mutex<LanguageRuntimeSources>>,
    launch_versions: Arc<std::sync::RwLock<BTreeMap<String, u64>>>,
    active_versions: Mutex<BTreeMap<String, u64>>,
    sender: mpsc::UnboundedSender<LspManagerEvent>,
    diagnostics: Arc<LanguageDiagnosticPublisher>,
}

impl LspManagerEventSink for AppServerLanguageEventSink {
    fn on_request_queued(&self, id: LanguageRequestId) {
        self.requests.register(id);
    }

    fn on_request_abandoned(&self, id: LanguageRequestId) {
        self.requests.remove(id);
    }
    fn on_event(&self, event: LspManagerEvent) {
        if let LspManagerEvent::RequestResult(result) = event {
            self.requests.publish(result);
            return;
        }
        // Events already queued by a retiring incarnation must not republish diagnostics or
        // Ready after its source is disabled. Starting binds a replacement's source version.
        let server = match &event {
            LspManagerEvent::Notification(
                LspManagerNotification::ServerStateChanged { server, .. }
                | LspManagerNotification::ServerMessage { server, .. }
                | LspManagerNotification::DiagnosticsRefresh { server }
                | LspManagerNotification::CapabilitiesChanged { server, .. },
            ) => Some(server.clone()),
            LspManagerEvent::Notification(LspManagerNotification::ServerProgress(progress)) => {
                Some(progress.server.clone())
            }
            LspManagerEvent::Notification(LspManagerNotification::Diagnostics(diagnostics))
                if !diagnostics.diagnostics().is_empty() =>
            {
                let language = self
                    .diagnostics
                    .documents
                    .lock()
                    .ok()
                    .and_then(|documents| {
                        documents
                            .get(diagnostics.path())
                            .map(|snapshot| snapshot.document.language_id().to_owned())
                    });
                language.and_then(|language| {
                    self.routes
                        .read()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .iter()
                        .find(|(_, languages)| languages.contains(&language))
                        .map(|(server, _)| server.clone())
                })
            }
            _ => None,
        };
        if server.is_none()
            && matches!(&event, LspManagerEvent::Notification(LspManagerNotification::Diagnostics(diagnostics)) if !diagnostics.diagnostics().is_empty())
        {
            return;
        }
        if let Some(server) = server {
            if matches!(
                &event,
                LspManagerEvent::Notification(LspManagerNotification::ServerStateChanged {
                    state: LanguageServerState::Starting,
                    ..
                })
            ) {
                let version = self
                    .launch_versions
                    .read()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .get(&server)
                    .copied()
                    .unwrap_or(0);
                self.active_versions
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .insert(server.clone(), version);
            }
            let active = self
                .active_versions
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .get(&server)
                .copied()
                .unwrap_or(0);
            let current = self
                .sources
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .versions
                .get(&server)
                .copied()
                .unwrap_or(0);
            if active != current
                && !matches!(
                    &event,
                    LspManagerEvent::Notification(LspManagerNotification::ServerStateChanged {
                        state: LanguageServerState::Stopped,
                        ..
                    })
                )
            {
                return;
            }
        }
        if let LspManagerEvent::Notification(LspManagerNotification::Diagnostics(diagnostics)) =
            &event
        {
            self.diagnostics.publish(diagnostics);
            return;
        }
        if let LspManagerEvent::Notification(LspManagerNotification::ServerMessage {
            server,
            severity,
            source,
            show,
            message,
        }) = &event
        {
            self.diagnostics.updates.publish_language_server_message(
                self.diagnostics.connection_id,
                LanguageServerMessageNotification {
                    dir_id: self.diagnostics.dir_id.clone(),
                    server: server.clone(),
                    severity: match severity {
                        LanguageServerMessageSeverity::Error => {
                            LanguageServerMessageSeverityDto::Error
                        }
                        LanguageServerMessageSeverity::Warning => {
                            LanguageServerMessageSeverityDto::Warning
                        }
                        LanguageServerMessageSeverity::Information => {
                            LanguageServerMessageSeverityDto::Information
                        }
                        LanguageServerMessageSeverity::Log => LanguageServerMessageSeverityDto::Log,
                    },
                    source: match source {
                        LanguageServerMessageSource::Protocol => {
                            LanguageServerMessageSourceDto::Protocol
                        }
                        LanguageServerMessageSource::Stderr => {
                            LanguageServerMessageSourceDto::Stderr
                        }
                        LanguageServerMessageSource::Service => {
                            LanguageServerMessageSourceDto::Service
                        }
                    },
                    show: *show,
                    message: message.clone(),
                },
            );
            return;
        }
        if let LspManagerEvent::Notification(LspManagerNotification::ServerProgress(progress)) =
            &event
        {
            self.diagnostics.updates.publish_language_server_progress(
                self.diagnostics.connection_id,
                LanguageServerProgressNotification {
                    dir_id: self.diagnostics.dir_id.clone(),
                    server: progress.server.clone(),
                    token: progress.token.clone(),
                    title: progress.title.clone(),
                    message: progress.message.clone(),
                    percentage: progress.percentage,
                    done: progress.done,
                },
            );
            return;
        }
        if let LspManagerEvent::Notification(LspManagerNotification::ServerStateChanged {
            server,
            state,
        }) = &event
        {
            self.diagnostics.updates.publish_language_server_state(
                self.diagnostics.connection_id,
                LanguageServerStateNotification {
                    dir_id: self.diagnostics.dir_id.clone(),
                    server: server.clone(),
                    state: language_server_state_to_dto(state),
                },
            );
        }
        if let LspManagerEvent::Notification(LspManagerNotification::DiagnosticsRefresh {
            server,
        }) = &event
        {
            self.diagnostics.updates.publish_language_diagnostics_refresh(
                self.diagnostics.connection_id,
                ash_app_server_protocol::protocol::language::LanguageDiagnosticsRefreshNotification {
                    dir_id: self.diagnostics.dir_id.clone(),
                    server: server.clone(),
                },
            );
            return;
        }
        if let LspManagerEvent::Notification(LspManagerNotification::CapabilitiesChanged {
            server,
            capabilities,
        }) = &event
        {
            self.diagnostics.updates.publish_language_server_capabilities(
                self.diagnostics.connection_id,
                ash_app_server_protocol::protocol::language::LanguageServerCapabilitiesNotification {
                    dir_id: self.diagnostics.dir_id.clone(), server: server.clone(),
                    language_ids: self.routes.read().unwrap_or_else(std::sync::PoisonError::into_inner).get(server).cloned().unwrap_or_default(),
                    features: capabilities.features.iter().map(|feature| match feature {
                        LanguageServerFeature::Hover => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::Hover,
                        LanguageServerFeature::Completion => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::Completion,
                        LanguageServerFeature::CompletionResolve => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::CompletionResolve,
                        LanguageServerFeature::ExecuteCommand => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::ExecuteCommand,
                        LanguageServerFeature::Declaration => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::Declaration,
                        LanguageServerFeature::Definition => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::Definition,
                        LanguageServerFeature::Implementation => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::Implementation,
                        LanguageServerFeature::TypeDefinition => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::TypeDefinition,
                        LanguageServerFeature::References => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::References,
                        LanguageServerFeature::CallHierarchy => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::CallHierarchy,
                        LanguageServerFeature::TypeHierarchy => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::TypeHierarchy,
                        LanguageServerFeature::WorkspaceSymbols => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::WorkspaceSymbols,
                        LanguageServerFeature::Rename => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::Rename,
                        LanguageServerFeature::RenamePrepare => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::RenamePrepare,
                        LanguageServerFeature::CodeActions => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::CodeActions,
                        LanguageServerFeature::CodeActionResolve => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::CodeActionResolve,
                        LanguageServerFeature::DocumentFormatting => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::DocumentFormatting,
                        LanguageServerFeature::RangeFormatting => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::RangeFormatting,
                        LanguageServerFeature::OnTypeFormatting => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::OnTypeFormatting,
                        LanguageServerFeature::SignatureHelp => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::SignatureHelp,
                        LanguageServerFeature::InlayHints => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::InlayHints,
                        LanguageServerFeature::LinkedEditingRanges => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::LinkedEditingRanges,
                        LanguageServerFeature::SemanticTokens => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::SemanticTokens,
                        LanguageServerFeature::DocumentSymbols => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::DocumentSymbols,
                        LanguageServerFeature::CodeLens => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::CodeLens,
                        LanguageServerFeature::CodeLensResolve => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::CodeLensResolve,
                        LanguageServerFeature::DocumentLinks => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::DocumentLinks,
                        LanguageServerFeature::DocumentLinkResolve => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::DocumentLinkResolve,
                        LanguageServerFeature::DocumentColors => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::DocumentColors,
                        LanguageServerFeature::FoldingRanges => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::FoldingRanges,
                        LanguageServerFeature::PullDiagnostics => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::PullDiagnostics,
                        LanguageServerFeature::WorkspaceDiagnostics => ash_app_server_protocol::protocol::language::LanguageServerFeatureDto::WorkspaceDiagnostics,
                    }).collect(),
                    completion_trigger_characters: capabilities.completion_trigger_characters.clone(),
                    on_type_formatting_trigger_characters: capabilities.on_type_formatting_trigger_characters.clone(),
                    signature_help_trigger_characters: capabilities.signature_help_trigger_characters.clone(),
                    signature_help_retrigger_characters: capabilities.signature_help_retrigger_characters.clone(),
                },
            );
        }
        let _ = self.sender.send(event);
    }
}

pub(super) fn language_server_state_to_dto(state: &LanguageServerState) -> LanguageServerStateDto {
    match state {
        LanguageServerState::Starting => LanguageServerStateDto::Starting,
        LanguageServerState::Ready => LanguageServerStateDto::Ready,
        LanguageServerState::Idle => LanguageServerStateDto::Idle,
        LanguageServerState::BackingOff {
            attempt,
            retry_after,
        } => LanguageServerStateDto::BackingOff {
            attempt: *attempt,
            retry_after_millis: retry_after.as_millis().min(u128::from(u64::MAX)) as u64,
        },
        LanguageServerState::CrashLoop {
            restart_attempts,
            message,
        } => LanguageServerStateDto::CrashLoop {
            restart_attempts: *restart_attempts,
            message: message.clone(),
        },
        LanguageServerState::Failed(message) => LanguageServerStateDto::Failed {
            message: message.clone(),
        },
        LanguageServerState::Stopped | LanguageServerState::UserStopped => {
            LanguageServerStateDto::Stopped
        }
    }
}

#[path = "language_folding.rs"]
mod folding;

#[derive(Clone)]
struct AppServerLanguageDocumentSnapshot {
    folds: folding::FoldingResults,
    relative_path: PathBuf,
    document: LspDocumentSnapshot,
}

/// Captures the open editor baselines owned by one connection and directory session.
/// Responses must project ranges and expected text against this request-time view even
/// when another request synchronizes or closes a target while the language server waits.
pub(super) struct LanguageDocumentSnapshots {
    documents: BTreeMap<PathBuf, AppServerLanguageDocumentSnapshot>,
}

impl LanguageDocumentSnapshots {
    pub(super) fn text(&self, path: &Path) -> Option<String> {
        self.documents
            .get(path)
            .map(|snapshot| snapshot.document.text().to_string())
    }
}

struct LanguageDiagnosticPublisher {
    documents: Arc<Mutex<BTreeMap<PathBuf, AppServerLanguageDocumentSnapshot>>>,
    updates: Arc<UpdateBroker>,
    dir_id: Option<String>,
    connection_id: Option<u64>,
}

impl LanguageDiagnosticPublisher {
    fn publish(&self, diagnostics: &ash_lsp_manager::LanguageDiagnostics) {
        let snapshot = self
            .documents
            .lock()
            .ok()
            .and_then(|documents| documents.get(diagnostics.path()).cloned());
        let Some(snapshot) =
            snapshot.filter(|snapshot| snapshot.document.revision() == diagnostics.revision())
        else {
            return;
        };
        let mut coordinates = ash_lsp_manager::DocumentCoordinates::new(snapshot.document.text());
        let diagnostics = diagnostics
            .diagnostics()
            .iter()
            .cloned()
            .filter_map(|diagnostic| diagnostic_to_dto(&mut coordinates, diagnostic))
            .collect();
        self.updates.publish_language_diagnostics(
            self.connection_id,
            LanguageDiagnosticsNotification {
                dir_id: self.dir_id.clone(),
                path: snapshot.relative_path,
                revision: snapshot.document.revision().value(),
                diagnostics,
            },
        );
    }
}

struct AppServerLanguageDirState {
    documents: Arc<Mutex<BTreeMap<PathBuf, AppServerLanguageDocumentSnapshot>>>,
    root: Option<PathBuf>,
    language_servers: BTreeMap<String, String>,
    server_states: BTreeMap<String, LanguageServerState>,
    dir_id: Option<String>,
    settings: BTreeMap<String, serde_json::Value>,
    acquisition_retries: BTreeMap<String, Instant>,
}

impl Default for AppServerLanguageDirState {
    fn default() -> Self {
        Self {
            documents: Arc::new(Mutex::new(BTreeMap::new())),
            root: None,
            language_servers: BTreeMap::new(),
            server_states: BTreeMap::new(),
            dir_id: None,
            settings: BTreeMap::new(),
            acquisition_retries: BTreeMap::new(),
        }
    }
}

/// Source changes and session retirement are serialized here; no process I/O or request wait
/// holds this lock. Per-server versions also reject responses completed just before revocation.
#[derive(Default)]
struct LanguageRuntimeSources {
    providers: LspServerProviders,
    acquisitions: Arc<BTreeMap<String, CatalogLanguageServer>>,
    configuration: Option<LanguageServersConfig>,
    projects: BTreeMap<PathBuf, ash_file_access::DirId>,
    versions: BTreeMap<String, u64>,
    retired: BTreeMap<String, ash_async_utils::CancellationSource>,
    sessions: Vec<std::sync::Weak<LanguageSession>>,
    retained_roots: Option<LanguageDirectoryRoots>,
}

/// One immutable source view for the request's configuration. Waiting for a connection
/// must not pair that configuration with versions published by a later update.
struct LanguageRuntimeSourceSnapshot {
    providers: LspServerProviders,
    acquisitions: Arc<BTreeMap<String, CatalogLanguageServer>>,
    versions: BTreeMap<String, u64>,
    retained_roots: Option<LanguageDirectoryRoots>,
    worktrees_enabled: bool,
}

#[derive(Clone, Default)]
pub(super) struct LanguageDirectoryRoots {
    pub(super) granted: BTreeSet<PathBuf>,
    pub(super) worktrees: BTreeSet<PathBuf>,
}

impl LanguageDirectoryRoots {
    fn retains(&self, root: &Path, worktrees_enabled: bool) -> bool {
        self.granted.contains(root) && (worktrees_enabled || !self.worktrees.contains(root))
    }
}

#[derive(Clone)]
struct CatalogLanguageServer {
    acquisition: LanguageServerAcquisition,
    package: Option<Arc<DeferredExtensionPackage>>,
    development_lease: Option<Arc<std::fs::File>>,
}

impl CatalogLanguageServer {
    fn same_policy(&self, other: &Self) -> bool {
        self.acquisition.same_policy(&other.acquisition) && self.package == other.package
    }
}

impl LanguageRuntimeSources {
    fn changed_fallbacks<'a>(
        &'a self,
        providers: &'a LspServerProviders,
        configuration: Option<&'a LanguageServersConfig>,
    ) -> impl Iterator<Item = String> + 'a {
        self.acquisitions.values().filter_map(move |server| {
            let server = &server.acquisition;
            if !server.fallback {
                return None;
            }
            let old =
                fallback_has_alternative(server, &self.providers, self.configuration.as_ref());
            let new = fallback_has_alternative(server, providers, configuration);
            (old != new).then(|| server.id.clone())
        })
    }

    fn directory_enabled(&self, root: &Path, configuration: &LanguageServersConfig) -> bool {
        configuration.enabled
            && !self
                .project(root, configuration)
                .is_some_and(|policy| policy.disabled)
            && (configuration.worktrees_enabled
                || !self
                    .retained_roots
                    .as_ref()
                    .is_some_and(|roots| roots.worktrees.contains(root)))
    }

    fn project<'a>(
        &self,
        root: &Path,
        configuration: &'a LanguageServersConfig,
    ) -> Option<&'a ash_config::ProjectLanguageServers> {
        self.projects
            .get(root)
            .and_then(|dir| configuration.projects.get(dir))
    }

    fn worktrees_enabled(&self) -> bool {
        self.configuration
            .as_ref()
            .is_some_and(|config| config.worktrees_enabled)
    }

    fn retire_unavailable_directories(&self) {
        let Some(roots) = &self.retained_roots else {
            return;
        };
        let worktrees_enabled = self.worktrees_enabled();
        for session in self.sessions.iter().filter_map(std::sync::Weak::upgrade) {
            if !roots.retains(&session.root, worktrees_enabled) {
                session.cancellation.cancel();
                let _ = session
                    .manager
                    .set_enablement(ash_lsp_manager::LspManagerEnablement::Disabled);
            }
        }
    }

    fn retirement(&mut self, server: &str, version: u64) -> Result<CancellationToken, String> {
        if self.versions.get(server).copied().unwrap_or(0) != version {
            return Err("language server source was retired".into());
        }
        Ok(self
            .retired
            .entry(server.to_owned())
            .or_insert_with(ash_async_utils::CancellationSource::new)
            .token())
    }

    fn retire(&mut self, names: Vec<String>) {
        if names.is_empty() {
            return;
        }
        for name in &names {
            let version = self.versions.entry(name.clone()).or_default();
            *version = version.saturating_add(1);
            if let Some(source) = self.retired.remove(name) {
                source.cancel();
            }
        }
        self.sessions.retain(|session| {
            if let Some(session) = session.upgrade() {
                session.retire(&names);
                true
            } else {
                false
            }
        });
    }
}

#[derive(Default)]
struct LanguageRequestResults {
    // Registration happens before queueing, so even a synchronous rejection has a receiver.
    requests: Mutex<
        BTreeMap<
            LanguageRequestId,
            (
                Option<oneshot::Sender<LspManagerRequestResult>>,
                Option<oneshot::Receiver<LspManagerRequestResult>>,
            ),
        >,
    >,
}

impl LanguageRequestResults {
    fn register(&self, id: LanguageRequestId) {
        let (sender, receiver) = oneshot::channel();
        self.requests
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(id, (Some(sender), Some(receiver)));
    }

    fn publish(&self, result: LspManagerRequestResult) {
        if let Some(sender) = self
            .requests
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get_mut(&result.request_id())
            .and_then(|(sender, _)| sender.take())
        {
            let _ = sender.send(result);
        }
    }

    fn take(
        &self,
        id: LanguageRequestId,
    ) -> Result<oneshot::Receiver<LspManagerRequestResult>, String> {
        self.requests
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get_mut(&id)
            .and_then(|(_, receiver)| receiver.take())
            .ok_or_else(|| "language request has no result destination".into())
    }

    fn remove(&self, id: LanguageRequestId) {
        self.requests
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&id);
    }
}

struct PendingLanguageRequest {
    session: Arc<LanguageSession>,
    id: LanguageRequestId,
    completed: bool,
}

impl Drop for PendingLanguageRequest {
    fn drop(&mut self) {
        if self.completed {
            self.session.requests.remove(self.id);
        } else {
            let _ = self.session.manager.cancel_request(self.id);
        }
    }
}

type AcquiredLanguageServers = Arc<Mutex<BTreeMap<String, ManagedLanguageServer>>>;

struct LanguageSession {
    acquired: AcquiredLanguageServers,
    manager: Arc<LspManager>,
    requests: Arc<LanguageRequestResults>,
    routes: Arc<std::sync::RwLock<BTreeMap<String, Vec<String>>>>,
    launch_versions: Arc<std::sync::RwLock<BTreeMap<String, u64>>>,
    root: PathBuf,
    connection_id: Option<u64>,
    cancellation: ash_async_utils::CancellationSource,
}

impl LanguageSession {
    fn retire(&self, names: &[String]) {
        if names.is_empty() {
            return;
        }
        self.routes
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .retain(|id, _| !names.contains(id));
        let _ = self.manager.retire_servers(names.to_vec());
        self.acquired
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .retain(|id, _| !names.contains(id));
    }
}

struct LanguageConnection {
    runtime: Arc<tokio::sync::Mutex<AppServerLanguageRuntime>>,
    cancellation: ash_async_utils::CancellationSource,
}

/// Holds only one client's short mutation phase. Request waiting consumes this guard and keeps
/// its own result channel, so neither other clients nor retirement need to wait for its reply.
pub(super) struct LanguageRuntimeGuard {
    runtime: tokio::sync::OwnedMutexGuard<AppServerLanguageRuntime>,
    connection: Arc<LanguageConnection>,
}

impl LanguageRuntimeGuard {
    pub(super) fn acquire(
        mut runtime: std::sync::MutexGuard<'_, AppServerLanguageRuntime>,
        connection_id: u64,
    ) -> impl Future<Output = Self> + use<> {
        if !runtime.connections.contains_key(&connection_id) {
            let mut child = runtime.child_runtime();
            child.connection_id = Some(connection_id);
            let cancellation = ash_async_utils::CancellationSource::new();
            child.connection_cancellation = Some(cancellation.token());
            runtime.connections.insert(
                connection_id,
                Arc::new(LanguageConnection {
                    runtime: Arc::new(tokio::sync::Mutex::new(child)),
                    cancellation,
                }),
            );
        }
        let connection = runtime.connections[&connection_id].clone();
        // The adapter selects the committed snapshot under the registry lock. Capture its
        // matching sources before releasing that lock, then wait only on this connection.
        let snapshot = runtime.source_snapshot();
        drop(runtime);
        async move {
            let mut runtime = Arc::clone(&connection.runtime).lock_owned().await;
            runtime.refresh_source_snapshot(&snapshot);
            Self {
                runtime,
                connection,
            }
        }
    }

    pub(super) fn folding_results(&self, path: &Path) -> folding::FoldingResults {
        self.selected_runtime()
            .dir_state
            .documents
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(path)
            .map(|snapshot| snapshot.folds.clone())
            .unwrap_or_default()
    }

    pub(super) fn document_snapshots(&self) -> LanguageDocumentSnapshots {
        LanguageDocumentSnapshots {
            documents: self
                .selected_runtime()
                .dir_state
                .documents
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .clone(),
        }
    }

    pub(super) async fn wait_for_request(
        self,
        request_id: LanguageRequestId,
        cancellation: &CancellationToken,
    ) -> Result<LspManagerRequestResult, String> {
        let runtime = self.selected_runtime();
        let session = runtime
            .session
            .clone()
            .ok_or_else(|| "language session is unavailable".to_owned())?;
        let mut pending = PendingLanguageRequest {
            session,
            id: request_id,
            completed: false,
        };
        let session = &pending.session;
        let server = runtime
            .active_language_id
            .as_ref()
            .and_then(|language| runtime.dir_state.language_servers.get(language))
            .cloned()
            .ok_or_else(|| "language route is unavailable".to_owned())?;
        let version = runtime.source_versions.get(&server).copied().unwrap_or(0);
        let sources = Arc::clone(&runtime.sources);
        let receiver = session.requests.take(request_id)?;
        let connection_cancellation = self.connection.cancellation.token();
        drop(self);
        let retired = sources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .retirement(&server, version)?;
        let stopped = session.cancellation.token();
        let result = tokio::select! {
            biased;
            _ = cancellation.cancelled() => return Err("language request cancelled".into()),
            _ = connection_cancellation.cancelled() => return Err("language request cancelled".into()),
            _ = stopped.cancelled() => return Err("language request cancelled".into()),
            _ = retired.cancelled() => return Err("language server source was retired".into()),
            result = tokio::time::timeout(REQUEST_TIMEOUT, receiver) => result
                .map_err(|_| "language service request timed out")?
                .map_err(|_| "language service event channel is unavailable")?,
        };
        if retired.is_cancelled() {
            return Err("language server source was retired".into());
        }
        pending.completed = true;
        Ok(result)
    }
}

impl std::ops::Deref for LanguageRuntimeGuard {
    type Target = AppServerLanguageRuntime;
    fn deref(&self) -> &Self::Target {
        &self.runtime
    }
}
impl std::ops::DerefMut for LanguageRuntimeGuard {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.runtime
    }
}

pub(super) struct AppServerLanguageRuntime {
    pub(super) manager: Option<Arc<LspManager>>,
    receiver: Option<mpsc::UnboundedReceiver<LspManagerEvent>>,
    updates: Arc<UpdateBroker>,
    dir_state: AppServerLanguageDirState,
    providers: LspServerProviders,
    dir_runtimes: BTreeMap<PathBuf, Box<AppServerLanguageRuntime>>,
    active_dir_root: Option<PathBuf>,
    home: Option<PathBuf>,
    network_policy: ash_http_client::OutboundNetworkPolicy,
    extension_generation: Option<(u64, u64)>,
    development: Option<development::LanguageUpdates>,
    connections: BTreeMap<u64, Arc<LanguageConnection>>,
    connection_id: Option<u64>,
    acquisitions: Arc<BTreeMap<String, CatalogLanguageServer>>,
    acquired: AcquiredLanguageServers,
    sources: Arc<Mutex<LanguageRuntimeSources>>,
    source_versions: BTreeMap<String, u64>,
    session: Option<Arc<LanguageSession>>,
    definitions_dirty: bool,
    active_language_id: Option<String>,
    connection_cancellation: Option<CancellationToken>,
}

impl AppServerLanguageRuntime {
    pub(super) fn new(updates: Arc<UpdateBroker>) -> Self {
        Self {
            manager: None,
            receiver: None,
            updates,
            dir_state: AppServerLanguageDirState::default(),
            providers: LspServerProviders::new(),
            dir_runtimes: BTreeMap::new(),
            active_dir_root: None,
            home: None,
            network_policy: ash_http_client::OutboundNetworkPolicy::default(),
            extension_generation: None,
            development: None,
            connections: BTreeMap::new(),
            connection_id: None,
            acquisitions: Arc::default(),
            acquired: Arc::new(Mutex::new(BTreeMap::new())),
            sources: Arc::new(Mutex::new(LanguageRuntimeSources::default())),
            source_versions: BTreeMap::new(),
            session: None,
            definitions_dirty: false,
            active_language_id: None,
            connection_cancellation: None,
        }
    }

    fn child_runtime(&self) -> Self {
        let mut runtime = Self::new(Arc::clone(&self.updates));
        runtime.sources = Arc::clone(&self.sources);
        runtime.source_versions = self.source_versions.clone();
        runtime.connection_cancellation = self.connection_cancellation.clone();
        runtime.providers = self.providers.clone();
        runtime.acquisitions = self.acquisitions.clone();
        runtime.extension_generation = self.extension_generation;
        runtime.home = self.home.clone();
        runtime.network_policy = self.network_policy.clone();
        runtime.connection_id = self.connection_id;
        runtime
    }

    fn selected_runtime(&self) -> &Self {
        self.active_dir_root
            .as_ref()
            .and_then(|root| self.dir_runtimes.get(root))
            .map_or(self, |runtime| runtime.selected_runtime())
    }

    fn source_snapshot(&self) -> LanguageRuntimeSourceSnapshot {
        let sources = self
            .sources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        LanguageRuntimeSourceSnapshot {
            providers: sources.providers.clone(),
            acquisitions: sources.acquisitions.clone(),
            versions: sources.versions.clone(),
            retained_roots: sources.retained_roots.clone(),
            worktrees_enabled: sources.worktrees_enabled(),
        }
    }

    fn refresh_sources(&mut self) {
        self.refresh_source_snapshot(&self.source_snapshot());
    }

    fn refresh_source_snapshot(&mut self, snapshot: &LanguageRuntimeSourceSnapshot) {
        let versions = &snapshot.versions;
        let changed_names = self
            .source_versions
            .keys()
            .chain(versions.keys())
            .filter(|id| self.source_versions.get(*id) != versions.get(*id))
            .cloned()
            .collect::<std::collections::BTreeSet<_>>();
        let changed = !changed_names.is_empty();
        {
            let events = self.drain_events();
            for event in events {
                if !matches!(&event, LspManagerEvent::Notification(LspManagerNotification::ServerStateChanged { server, .. }) if changed_names.contains(server))
                {
                    self.accept_state(&event);
                }
            }
        }
        self.dir_state
            .server_states
            .retain(|id, _| !changed_names.contains(id));
        self.dir_state
            .acquisition_retries
            .retain(|id, _| !changed_names.contains(id));
        self.acquired
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .retain(|id, _| self.source_versions.get(id) == versions.get(id));
        if let Some(session) = &self.session {
            if session.cancellation.token().is_cancelled() {
                self.shutdown_selected();
            } else {
                let routes = session
                    .routes
                    .read()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                self.dir_state
                    .language_servers
                    .retain(|_, id| routes.contains_key(id));
                self.dir_state
                    .server_states
                    .retain(|id, _| routes.contains_key(id));
            }
        }
        self.providers = snapshot.providers.clone();
        self.acquisitions = snapshot.acquisitions.clone();
        self.source_versions = versions.clone();
        self.definitions_dirty |= changed;
        if let Some(roots) = &snapshot.retained_roots {
            let worktrees_enabled = snapshot.worktrees_enabled;
            self.dir_runtimes
                .retain(|root, _| roots.retains(root, worktrees_enabled));
            if self
                .dir_state
                .root
                .as_ref()
                .is_some_and(|root| !roots.retains(root, worktrees_enabled))
            {
                self.shutdown_selected();
            }
        }
        for runtime in self.dir_runtimes.values_mut() {
            runtime.refresh_source_snapshot(snapshot);
        }
    }

    pub(super) fn reconcile_configuration(&mut self, configuration: &LanguageServersConfig) {
        let mut sources = self
            .sources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if sources.configuration.as_ref() != Some(configuration) {
            let worktrees_disabled =
                sources.worktrees_enabled() && !configuration.worktrees_enabled;
            let enablement_changed = sources
                .configuration
                .as_ref()
                .is_none_or(|config| config.enabled)
                != configuration.enabled;
            let old = sources.configuration.as_ref().map(|config| &config.servers);
            let ids = old
                .into_iter()
                .flat_map(|servers| servers.keys())
                .chain(configuration.servers.keys())
                .cloned()
                .collect::<std::collections::BTreeSet<_>>();
            let mut changed: Vec<_> = ids
                .into_iter()
                .filter(|id| {
                    enablement_changed
                        || old.and_then(|servers| servers.get(id)) != configuration.servers.get(id)
                })
                .map(|id| id.to_string())
                .collect();
            if enablement_changed {
                changed.extend(sources.providers.ids().map(str::to_owned));
                changed.extend(sources.acquisitions.keys().cloned());
            }
            changed.extend(sources.changed_fallbacks(&sources.providers, Some(configuration)));
            changed.sort_unstable();
            changed.dedup();
            // Retire only the affected project's routes, including those in other windows.
            for session in sources.sessions.iter().filter_map(std::sync::Weak::upgrade) {
                let old = sources
                    .configuration
                    .as_ref()
                    .and_then(|config| sources.project(&session.root, config));
                let next = sources.project(&session.root, configuration);
                if old == next {
                    continue;
                }
                if next.is_some_and(|policy| policy.disabled) {
                    session.cancellation.cancel();
                    let _ = session
                        .manager
                        .set_enablement(ash_lsp_manager::LspManagerEnablement::Disabled);
                } else if let Some(policy) = next {
                    let names = policy
                        .disabled_servers
                        .iter()
                        .map(ToString::to_string)
                        .collect::<Vec<_>>();
                    session.retire(&names);
                }
            }
            sources.configuration = Some(configuration.clone());
            sources.retire(changed);
            if worktrees_disabled {
                sources.retire_unavailable_directories();
            }
        }
        drop(sources);
        self.refresh_sources();
    }

    pub(super) fn close_connection(&mut self, connection_id: u64) {
        if let Some(connection) = self.connections.remove(&connection_id) {
            connection.cancellation.cancel();
        }
        let sources = self
            .sources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for session in sources
            .sessions
            .iter()
            .filter_map(std::sync::Weak::upgrade)
            .filter(|session| session.connection_id == Some(connection_id))
        {
            session.cancellation.cancel();
            let _ = session
                .manager
                .set_enablement(ash_lsp_manager::LspManagerEnablement::Disabled);
        }
    }

    pub(super) fn set_server_providers(&mut self, providers: LspServerProviders) {
        let mut sources = self
            .sources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let ids = sources
            .providers
            .ids()
            .chain(providers.ids())
            .map(str::to_owned)
            .collect::<std::collections::BTreeSet<_>>();
        let mut changed: Vec<String> = ids
            .into_iter()
            .filter(|id| !sources.providers.same_provider(&providers, id))
            .collect();
        changed.extend(sources.changed_fallbacks(&providers, sources.configuration.as_ref()));
        changed.sort_unstable();
        changed.dedup();
        sources.providers = providers;
        if let Some(manager) = &self.manager {
            let _ = manager.retire_servers(changed.clone());
        }
        sources.retire(changed);
        drop(sources);
        self.refresh_sources();
    }

    pub(super) fn set_home(&mut self, home: &Path) {
        self.home = Some(home.to_path_buf());
    }

    pub(super) fn set_network_policy(&mut self, policy: ash_http_client::OutboundNetworkPolicy) {
        self.network_policy = policy;
    }

    /// Reconcile the existing frozen extension catalog before language operations. Revocation
    /// retires processes and leases before any request can reuse the previous contribution.
    pub(super) fn reconcile_extensions(
        &mut self,
        snapshot: &ash_external_ext::packages::ExtensionPackagesSnapshot,
        policy: Option<&ash_core_plugins::EditorExtensionPolicy>,
    ) -> Result<(), String> {
        let generation = (
            snapshot.generation,
            policy.map_or(0, |policy| policy.generation()),
        );
        // An extension or policy revision must re-authorize every overlay against its
        // current built-in owner. Drop selections for revoked or replaced packages.
        if self
            .extension_generation
            .is_some_and(|previous| previous != generation)
        {
            self.development = None;
        }
        let development = self
            .development
            .get_or_insert_with(development::LanguageUpdates::current);
        let updated = development.poll(snapshot, policy);
        if !updated && self.extension_generation == Some(generation) {
            return Ok(());
        }
        let contributions =
            super::extension_packages_language_runtime::language_server_contributions(snapshot)?;
        let mut acquisitions: BTreeMap<String, CatalogLanguageServer> = contributions
            .into_iter()
            .filter(|(id, _)| policy.is_none_or(|policy| policy.is_extension_enabled(id)))
            .flat_map(|(id, servers)| {
                let package = snapshot
                    .extensions
                    .iter()
                    .find(|extension| extension.id == id)
                    .and_then(|extension| extension.deferred_package.as_ref());
                servers.into_iter().map(move |acquisition| {
                    (
                        acquisition.id.clone(),
                        CatalogLanguageServer {
                            acquisition,
                            package: package.cloned(),
                            development_lease: None,
                        },
                    )
                })
            })
            .collect();
        development.apply(&mut acquisitions);
        let mut sources = self
            .sources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let ids = sources
            .acquisitions
            .keys()
            .chain(acquisitions.keys())
            .cloned()
            .collect::<std::collections::BTreeSet<_>>();
        let changed = ids
            .into_iter()
            .filter(
                |id| match (sources.acquisitions.get(id), acquisitions.get(id)) {
                    (Some(old), Some(new)) => !old.same_policy(new),
                    (None, None) => false,
                    _ => true,
                },
            )
            .collect();
        sources.acquisitions = Arc::new(acquisitions);
        sources.retire(changed);
        drop(sources);
        self.refresh_sources();
        self.extension_generation = Some(generation);
        Ok(())
    }

    pub(super) fn bind_project(&mut self, root: &Path, id: ash_file_access::DirId) {
        let mut sources = self
            .sources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if sources.projects.get(root) != Some(&id) {
            sources.projects.insert(root.to_owned(), id);
        }
    }

    pub(super) fn project_configuration<'a>(
        &self,
        root: &Path,
        config: &'a LanguageServersConfig,
    ) -> std::borrow::Cow<'a, LanguageServersConfig> {
        let sources = self
            .sources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut result = std::borrow::Cow::Borrowed(config);
        if let Some(project) = sources.project(root, config) {
            for id in &project.disabled_servers {
                result.to_mut().servers.entry(id.clone()).or_default().mode =
                    LanguageServerModeConfig::Disabled;
            }
        }
        result
    }

    pub(super) fn directory_enabled(
        &self,
        root: &Path,
        configuration: &LanguageServersConfig,
    ) -> bool {
        let sources = self
            .sources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        sources.directory_enabled(root, configuration)
            && sources
                .configuration
                .as_ref()
                .is_none_or(|current| sources.directory_enabled(root, current))
    }

    pub(super) fn acquisitions<'a>(
        &'a self,
        configuration: &'a LanguageServersConfig,
    ) -> impl Iterator<Item = &'a LanguageServerAcquisition> {
        self.acquisitions
            .values()
            .map(|server| &server.acquisition)
            .filter(move |server| {
                configuration.enabled
                    && match server.marketplace_package.as_deref() {
                        None => !self.providers.contains(&server.id),
                        Some(package) => {
                            // A configured local executable is already an explicit choice.
                            if self.providers.contains(&server.id) {
                                !server.bundled()
                                    && self
                                        .providers
                                        .marketplace_provider(&server.id, package)
                                        .is_some_and(|provider| {
                                            provider.languages() == server.languages
                                        })
                            } else {
                                configuration.servers.iter().any(|(id, pref)| {
                                    id.as_str() == server.id && pref.executable.is_some()
                                })
                            }
                        }
                    }
                    && configuration
                        .servers
                        .iter()
                        .find(|(id, _)| id.as_str() == server.id)
                        .is_none_or(|(_, config)| config.mode == LanguageServerModeConfig::Enabled)
                    && !fallback_has_alternative(server, &self.providers, Some(configuration))
            })
    }

    /// Discovery inspects installed receipts and declarations without probing or starting tools.
    pub(super) fn inventory(
        &self,
        root: Option<&Path>,
        config: &LanguageServersConfig,
    ) -> LanguageServerInventoryDto {
        let (project_id, allowed) = {
            let sources = self
                .sources
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let project = root.and_then(|path| sources.projects.get(path)).cloned();
            let worktree = root.is_some_and(|path| {
                sources
                    .retained_roots
                    .as_ref()
                    .is_some_and(|roots| roots.worktrees.contains(path))
            });
            (
                project,
                config.enabled && (!worktree || config.worktrees_enabled),
            )
        };
        let policy = project_id.as_ref().and_then(|id| config.projects.get(id));
        let mut entries = BTreeMap::new();
        let mut add = |id: &str,
                       languages: &[String],
                       source: LanguageServerSourceDto,
                       default_enabled: bool| {
            let preference = config
                .servers
                .iter()
                .find_map(|(key, pref)| (key.as_str() == id).then_some(pref));
            let languages = preference
                .filter(|p| !p.language_ids.is_empty())
                .map_or(languages, |p| p.language_ids.as_slice());
            let local = preference
                .and_then(|p| p.executable.as_ref())
                .is_some_and(|path| path.is_file());
            entries.insert(
                id.to_owned(),
                LanguageServerInventoryEntryDto {
                    id: id.to_owned(),
                    language_ids: languages.to_vec(),
                    marketplace_package: self
                        .acquisitions
                        .get(id)
                        .filter(|_| source == LanguageServerSourceDto::OnDemand && !local)
                        .and_then(|server| server.acquisition.marketplace_package.clone()),
                    source: if local {
                        LanguageServerSourceDto::Local
                    } else {
                        source
                    },
                    enabled: preference.map_or(default_enabled, |p| {
                        p.mode == LanguageServerModeConfig::Enabled
                    }),
                    project_enabled: !policy
                        .is_some_and(|p| p.disabled_servers.iter().any(|key| key.as_str() == id)),
                },
            );
        };
        // PATH-backed profile entries stay visible even when the project is switched off.
        if let Some(root) = root.or(self.home.as_deref())
            && let Ok(definitions) = self.builtin_definitions(root, config)
        {
            for definition in definitions {
                let languages = definition
                    .language_ids()
                    .map(str::to_owned)
                    .collect::<Vec<_>>();
                add(
                    definition.name().as_str(),
                    &languages,
                    LanguageServerSourceDto::Local,
                    true,
                );
            }
        }
        for (id, config) in &config.servers {
            if !config.language_ids.is_empty()
                && config
                    .executable
                    .as_ref()
                    .is_some_and(|path| path.is_file())
            {
                add(
                    id.as_str(),
                    &config.language_ids,
                    LanguageServerSourceDto::Local,
                    true,
                );
            }
        }
        let runtime = root
            .and_then(|path| self.dir_runtimes.get(path))
            .map_or(self, Box::as_ref);
        let resolved = runtime
            .acquired
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .keys()
            .cloned()
            .collect::<std::collections::BTreeSet<_>>();
        for (id, server) in self.acquisitions.iter() {
            let deferred = server.acquisition.desktop_capability().filter(|kind| {
                server.package.is_some() && super::desktop_capabilities::is_declared(kind)
            });
            let source = if server.acquisition.marketplace_package.is_some() {
                // A cached binary is not a substitute for an installed and activated plugin.
                LanguageServerSourceDto::OnDemand
            } else if server.acquisition.bundled() && deferred.is_none() {
                LanguageServerSourceDto::Bundled
            } else if self.home.as_deref().is_some_and(|home| {
                super::desktop_capabilities::downloaded(home, deferred.unwrap_or(id))
            }) {
                LanguageServerSourceDto::Managed
            } else if resolved.contains(id) {
                // A system executable is only known to work after the first real open.
                LanguageServerSourceDto::Local
            } else {
                LanguageServerSourceDto::OnDemand
            };
            add(id, &server.acquisition.languages, source, true);
        }
        for id in self.providers.ids() {
            if let Some(languages) = self.providers.languages(id) {
                add(
                    id,
                    languages,
                    LanguageServerSourceDto::Extension,
                    self.providers.activation_enables(id),
                );
            }
        }
        LanguageServerInventoryDto {
            project_id: project_id.map(|id| id.to_string()),
            project_enabled: !policy.is_some_and(|p| p.disabled),
            allowed,
            entries: entries.into_values().collect(),
        }
    }

    /// Drains the supervisor's existing lifecycle projection without starting a process.
    pub(super) fn server_states(&mut self, root: &Path) -> BTreeMap<String, LanguageServerState> {
        if self
            .dir_state
            .root
            .as_deref()
            .is_some_and(|current| current != root)
        {
            return self
                .dir_runtimes
                .get_mut(root)
                .map_or_else(BTreeMap::new, |runtime| runtime.server_states(root));
        }
        let events = self.drain_events();
        for event in events {
            self.accept_state(&event);
        }
        self.dir_state.server_states.clone()
    }

    pub(super) async fn control_servers(
        &mut self,
        root: &Path,
        dir_id: Option<&str>,
        generation: u64,
        configuration: &LanguageServersConfig,
        target: Option<(&str, &str)>,
        action: ash_lsp_manager::LanguageServerControl,
    ) -> Result<(), String> {
        if !self.directory_enabled(root, configuration) {
            return Ok(());
        }
        if self.dir_runtimes.contains_key(root)
            || self
                .dir_state
                .root
                .as_deref()
                .is_some_and(|current| current != root)
        {
            if !self.dir_runtimes.contains_key(root) {
                if action != ash_lsp_manager::LanguageServerControl::Restart {
                    return Ok(());
                }
                let child = self.child_runtime();
                self.dir_runtimes
                    .insert(root.to_path_buf(), Box::new(child));
            }
            return Box::pin(
                self.dir_runtimes
                    .get_mut(root)
                    .expect("directory runtime")
                    .control_servers(root, dir_id, generation, configuration, target, action),
            )
            .await;
        }
        let states = self.server_states(root);
        self.dir_state.dir_id = dir_id.map(str::to_owned);
        if let Some((id, language)) = target
            && !states.contains_key(id)
            && action == ash_lsp_manager::LanguageServerControl::Restart
        {
            // Starting an idle declaration is explicit intent. Batch controls never acquire
            // unused tools merely because they appear in discovery.
            return self
                .restart_selected(root, generation, configuration, language, Some(id))
                .await;
        }
        let Some(manager) = &self.manager else {
            return Ok(());
        };
        let names = states
            .keys()
            .filter(|id| target.is_none_or(|(target, _)| target == id.as_str()))
            .map(|id| ash_lsp_manager::LanguageServerName::new(id.clone()))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?;
        manager
            .control_servers(action, names)
            .await
            .map_err(|error| error.to_string())
    }

    /// Background diagnostics consume a ready session; only document/semantic demand and
    /// explicit controls may acquire a server or resume one released while idle.
    pub(super) fn request_workspace_diagnostics(
        &mut self,
        root: &Path,
        language: &str,
    ) -> Result<Option<LanguageRequestId>, String> {
        if self.dir_state.root.as_deref() != Some(root) {
            let Some(runtime) = self.dir_runtimes.get_mut(root) else {
                return Ok(None);
            };
            self.active_dir_root = Some(root.to_path_buf());
            return runtime.request_workspace_diagnostics(root, language);
        }
        self.active_dir_root = None;
        let Some(server) = self.dir_state.language_servers.get(language).cloned() else {
            return Ok(None);
        };
        if self.server_states(root).get(&server) != Some(&LanguageServerState::Ready) {
            return Ok(None);
        }
        self.active_language_id = Some(language.to_owned());
        self.manager
            .as_ref()
            .map(|manager| manager.request_workspace_diagnostics(language))
            .transpose()
            .map_err(|error| error.to_string())
    }

    pub(super) fn server_running(&self, id: &str) -> bool {
        let sessions = self
            .sources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .sessions
            .iter()
            .filter_map(std::sync::Weak::upgrade)
            .collect::<Vec<_>>();
        self.acquired
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .contains_key(id)
            || sessions.iter().any(|session| {
                session
                    .routes
                    .read()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .contains_key(id)
                    && !session.cancellation.token().is_cancelled()
            })
            || self
                .dir_runtimes
                .values()
                .any(|runtime| runtime.server_running(id))
    }

    pub(super) fn invalidate_extensions(&mut self) {
        self.extension_generation = None;
        self.development = None;
    }

    pub(super) fn reset_dirs(&mut self) {
        self.shutdown();
        // The directory owner has replaced the whole grant set. Requests already holding the
        // old set are cancelled above; new requests must resolve against the new authority.
        let mut sources = self
            .sources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        sources.retained_roots = None;
        sources.projects.clear();
    }

    pub(super) fn retain_dir_roots(&mut self, roots: LanguageDirectoryRoots) {
        let mut sources = self
            .sources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        sources
            .projects
            .retain(|root, _| roots.granted.contains(root));
        sources.retained_roots = Some(roots);
        sources.retire_unavailable_directories();
        drop(sources);
        self.refresh_sources();
    }

    /// Keeps each renderer's effective settings with its directory's language session.
    pub(super) fn configure_workspace_settings(
        &mut self,
        dir_root: &Path,
        settings: BTreeMap<String, serde_json::Value>,
    ) {
        if self.dir_runtimes.contains_key(dir_root)
            || self
                .dir_state
                .root
                .as_deref()
                .is_some_and(|root| root != dir_root)
        {
            if !self.dir_runtimes.contains_key(dir_root) {
                let runtime = self.child_runtime();
                self.dir_runtimes
                    .insert(dir_root.to_path_buf(), Box::new(runtime));
            }
            self.dir_runtimes
                .get_mut(dir_root)
                .expect("directory runtime")
                .configure_workspace_settings(dir_root, settings);
            return;
        }
        if self.dir_state.root.is_none() || self.dir_state.settings != settings {
            let changed = self
                .dir_state
                .settings
                .keys()
                .chain(settings.keys())
                .filter(|name| self.dir_state.settings.get(*name) != settings.get(*name))
                .cloned()
                .collect::<std::collections::BTreeSet<_>>();
            // Retire before replacement even if an override equals the profile value.
            // Otherwise the old Ready state can admit requests during initialization.
            if let Some(manager) = &self.manager {
                let _ = manager.retire_servers(changed.iter().cloned().collect());
            }
            self.dir_state
                .server_states
                .retain(|name, _| !changed.contains(name));
            self.dir_state.root = Some(dir_root.to_path_buf());
            self.dir_state.settings = settings;
            self.definitions_dirty = true;
        }
    }

    pub(super) async fn ensure(
        &mut self,
        dir_root: &Path,
        dir_id: Option<&str>,
        config_generation: u64,
        configuration: &LanguageServersConfig,
        language_id: &str,
        purpose: LanguageDocumentPurpose,
    ) -> Result<&LspManager, String> {
        if !self.directory_enabled(dir_root, configuration) {
            return Err("language servers are disabled".into());
        }
        if self.dir_runtimes.contains_key(dir_root)
            || (self.dir_state.root.is_some() && self.dir_state.root.as_deref() != Some(dir_root))
        {
            self.active_dir_root = Some(dir_root.to_path_buf());
            if !self.dir_runtimes.contains_key(dir_root) {
                let runtime = self.child_runtime();
                self.dir_runtimes
                    .insert(dir_root.to_path_buf(), Box::new(runtime));
            }
            let runtime = self
                .dir_runtimes
                .get_mut(dir_root)
                .expect("directory session exists");
            return Box::pin(runtime.ensure(
                dir_root,
                dir_id,
                config_generation,
                configuration,
                language_id,
                purpose,
            ))
            .await;
        }
        self.active_dir_root = None;
        self.active_language_id = Some(language_id.to_owned());
        self.dir_state.dir_id = dir_id.map(str::to_owned);
        if self
            .session
            .as_ref()
            .is_some_and(|session| session.cancellation.token().is_cancelled())
        {
            self.shutdown_selected();
        }
        if !self.dir_state.acquisition_retries.is_empty()
            && !self.dir_state.language_servers.contains_key(language_id)
            && self
                .acquisitions(&self.project_configuration(dir_root, configuration))
                .any(|server| {
                    server.languages.iter().any(|id| id == language_id)
                        && self
                            .dir_state
                            .acquisition_retries
                            .get(&server.id)
                            .is_some_and(|retry| *retry > Instant::now())
                })
        {
            return Err("language server acquisition is waiting to retry".into());
        }
        if self.manager.is_none()
            || self.dir_state.root.as_deref() != Some(dir_root)
            || self.definitions_dirty
            || !self.dir_state.language_servers.contains_key(language_id)
        {
            self.restart(dir_root, config_generation, configuration, language_id)
                .await?;
        }
        self.wait_until_ready(language_id, purpose).await?;
        self.manager
            .as_deref()
            .ok_or_else(|| "language service is unavailable".into())
    }

    pub(super) fn manager(&self) -> Option<&LspManager> {
        match &self.active_dir_root {
            Some(root) => self
                .dir_runtimes
                .get(root)
                .and_then(|runtime| runtime.manager()),
            None => self.manager.as_deref(),
        }
    }

    pub(super) fn synchronized_document(
        &self,
        root: &Path,
        path: &Path,
    ) -> Option<LspDocumentSnapshot> {
        let selected = if self.dir_state.root.as_deref() == Some(root) {
            self
        } else {
            self.dir_runtimes.get(root)?
        };
        let documents = selected.dir_state.documents.lock().ok()?;
        documents.get(path).map(|entry| entry.document.clone())
    }

    pub(super) async fn synchronize_document(
        &mut self,
        dir_root: &Path,
        dir_id: Option<&str>,
        config_generation: u64,
        configuration: &LanguageServersConfig,
        relative_path: &Path,
        document: LspDocumentSnapshot,
        purpose: LanguageDocumentPurpose,
    ) -> Result<(), String> {
        let language_id = document.language_id().to_owned();
        self.ensure(
            dir_root,
            dir_id,
            config_generation,
            configuration,
            &language_id,
            purpose,
        )
        .await?;
        if let Some(root) = self.active_dir_root.clone() {
            return self
                .dir_runtimes
                .get_mut(&root)
                .ok_or_else(|| String::from("language directory runtime is unavailable"))?
                .synchronize_selected_document(relative_path, document);
        }
        self.synchronize_selected_document(relative_path, document)
    }

    fn synchronize_selected_document(
        &mut self,
        relative_path: &Path,
        document: LspDocumentSnapshot,
    ) -> Result<(), String> {
        let mut documents = self
            .dir_state
            .documents
            .lock()
            .map_err(|_| String::from("language document snapshots are unavailable"))?;
        let previous = documents
            .get(document.path())
            .filter(|old| old.document.language_id() == document.language_id());
        if let Some(old) = previous
            && old.document.revision() >= document.revision()
        {
            if old.document == document {
                return Ok(());
            }
            return Err(String::from("language document revision did not advance"));
        }
        let folds = previous.map(|old| old.folds.clone()).unwrap_or_default();
        self.manager
            .as_ref()
            .ok_or_else(|| String::from("language service is unavailable"))?
            .synchronize_document(document.clone())
            .map_err(|error| error.to_string())?;
        documents.insert(
            document.path().to_path_buf(),
            AppServerLanguageDocumentSnapshot {
                folds,
                relative_path: relative_path.to_path_buf(),
                document,
            },
        );
        Ok(())
    }

    pub(super) fn save_document(
        &mut self,
        root: &Path,
        path: &Path,
        text: String,
    ) -> Result<(), String> {
        if self.dir_state.root.as_deref() != Some(root) {
            return self
                .dir_runtimes
                .get_mut(root)
                .ok_or_else(|| "language directory runtime is unavailable".to_owned())?
                .save_document(root, path, text);
        }
        self.manager
            .as_ref()
            .ok_or_else(|| "language service is unavailable".to_owned())?
            .save_document(path, text)
            .map_err(|error| error.to_string())
    }

    pub(super) fn close_document(&mut self, dir_root: &Path, path: &Path) -> Result<(), String> {
        if self.dir_state.root.as_deref() != Some(dir_root) {
            return self
                .dir_runtimes
                .get_mut(dir_root)
                .map_or(Ok(()), |runtime| runtime.close_selected_document(path));
        }
        self.close_selected_document(path)
    }

    fn close_selected_document(&mut self, path: &Path) -> Result<(), String> {
        self.dir_state
            .documents
            .lock()
            .map_err(|_| String::from("language document snapshots are unavailable"))?
            .remove(path);
        if let Some(manager) = &self.manager {
            manager
                .close_document(path)
                .map_err(|error| error.to_string())?;
        }
        Ok(())
    }

    fn builtin_definitions(
        &self,
        dir_root: &Path,
        configuration: &LanguageServersConfig,
    ) -> Result<Vec<ash_lsp_manager::LanguageServerDefinition>, String> {
        let builtin = |id| {
            if self.providers.contains(id) || self.acquisitions.contains_key(id) {
                LanguageServerPreference::disabled()
            } else {
                preference(configuration, id)
            }
        };
        // Extension-owned servers are advertised without executing their acquisition recipes.
        let resolver = LspServerResolver::disabled()
            .with_json_language_server(builtin(JSON_LANGUAGE_SERVER_ID))
            .with_bash_language_server(builtin(BASH_LANGUAGE_SERVER_ID))
            .with_typescript_language_server(builtin(TYPESCRIPT_LANGUAGE_SERVER_ID));
        let resolution = resolver
            .resolve(
                &InstallContext::current(),
                LanguageServerExecutionPolicy::Allowed,
                dir_root,
            )
            .map_err(|error| error.to_string())?;
        Ok(resolution.into_definitions())
    }

    pub(super) fn definitions(
        &self,
        dir_root: &Path,
        configuration: &LanguageServersConfig,
    ) -> Result<Vec<ash_lsp_manager::LanguageServerDefinition>, String> {
        if !self.directory_enabled(dir_root, configuration) {
            return Ok(Vec::new());
        }
        if let Some(runtime) = self.dir_runtimes.get(dir_root) {
            return runtime.definitions(dir_root, configuration);
        }
        let projection = self.project_configuration(dir_root, configuration);
        let configuration = projection.as_ref();
        let mut definitions = self.builtin_definitions(dir_root, configuration)?;
        definitions.extend(configured_provider_definitions(
            &self.acquisitions,
            &self.providers,
            configuration,
            dir_root,
        )?);
        for (id, config) in &configuration.servers {
            if config.mode == LanguageServerModeConfig::Disabled
                || config.language_ids.is_empty()
                || definitions
                    .iter()
                    .any(|definition| definition.name().as_str() == id.as_str())
                || self.acquisitions.contains_key(id.as_str())
            {
                continue;
            }
            if let Some(executable) = &config.executable {
                match ash_lsp_server_provider::resolve_executable(
                    id.as_str(),
                    &config.language_ids,
                    executable,
                    dir_root,
                ) {
                    Ok(definition) => definitions.push(definition),
                    Err(error) => log::warn!("language server {id} is unavailable: {error}"),
                }
            }
        }
        Ok(definitions
            .into_iter()
            .filter_map(|definition| {
                let id = definition.name().to_string();
                match configure_definition(definition, configuration, &self.dir_state.settings) {
                    Ok(definition) => Some(definition),
                    Err(error) => {
                        log::warn!("language server {id} is unavailable: {error}");
                        None
                    }
                }
            })
            .collect())
    }

    async fn restart(
        &mut self,
        dir_root: &Path,
        config_generation: u64,
        configuration: &LanguageServersConfig,
        language_id: &str,
    ) -> Result<(), String> {
        self.restart_selected(
            dir_root,
            config_generation,
            configuration,
            language_id,
            None,
        )
        .await
    }

    async fn restart_selected(
        &mut self,
        dir_root: &Path,
        config_generation: u64,
        configuration: &LanguageServersConfig,
        language_id: &str,
        selected: Option<&str>,
    ) -> Result<(), String> {
        if !self.directory_enabled(dir_root, configuration) {
            return Err("language servers are disabled".into());
        }
        let projection = self.project_configuration(dir_root, configuration);
        let configuration = projection.as_ref();
        let now = Instant::now();
        let needed = {
            let acquired = self
                .acquired
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            self.acquisitions(configuration)
                .filter(|server| {
                    server.languages.iter().any(|id| id == language_id)
                        && !acquired.contains_key(&server.id)
                        && selected.map_or_else(
                            || {
                                self.dir_state
                                    .acquisition_retries
                                    .get(&server.id)
                                    .is_none_or(|retry| *retry <= now)
                            },
                            |id| id == server.id,
                        )
                })
                .cloned()
                .collect::<Vec<_>>()
        };
        for server in needed {
            match self.resolve_server(&server, dir_root, configuration).await {
                Ok(resolved) => {
                    self.dir_state.acquisition_retries.remove(&server.id);
                    self.acquired
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .insert(server.id, resolved);
                }
                Err(error) => {
                    if server.fallback {
                        self.dir_state
                            .acquisition_retries
                            .insert(server.id.clone(), Instant::now() + FALLBACK_RETRY_DELAY);
                    }
                    // A single-server control reports the requested server's outcome.
                    if selected == Some(server.id.as_str()) {
                        return Err(error);
                    }
                }
            }
        }
        let mut definitions = self.definitions(dir_root, configuration)?;
        for server in self
            .acquired
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .values()
        {
            definitions.push(configure_definition(
                server.definition().clone(),
                configuration,
                &self.dir_state.settings,
            )?);
        }
        // Discovery includes configured executables for every language. Admit only the
        // current demand plus existing routes, whose running/idle/user-stopped states the
        // supervisor preserves. Otherwise opening JSON can also launch an unused Rust server.
        definitions.retain(|definition| {
            if configuration.servers.iter().any(|(id, config)| {
                id.as_str() == definition.name().as_str()
                    && config.mode == LanguageServerModeConfig::Disabled
            }) {
                return false;
            }
            selected.map_or_else(
                || definition.language_ids().any(|id| id == language_id),
                |selected| definition.name().as_str() == selected,
            ) || self
                .dir_state
                .language_servers
                .values()
                .any(|id| id == definition.name().as_str())
        });
        if let Some(id) = selected
            && !definitions
                .iter()
                .any(|definition| definition.name().as_str() == id)
        {
            return Err(format!("language server '{id}' is unavailable"));
        }
        // Selection can perform process/network I/O. Recheck its source while registering the
        // manager, so a concurrent disable or uninstall cannot launch a retired recipe.
        let mut sources = self
            .sources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if sources.configuration.as_ref().is_some_and(|config| {
            !sources.directory_enabled(dir_root, config)
                || sources.project(dir_root, config) != sources.project(dir_root, configuration)
        }) || self
            .connection_cancellation
            .as_ref()
            .is_some_and(CancellationToken::is_cancelled)
            || sources
                .retained_roots
                .as_ref()
                .is_some_and(|roots| !roots.granted.contains(dir_root))
            || definitions.iter().any(|definition| {
                sources.versions.get(definition.name().as_str())
                    != self.source_versions.get(definition.name().as_str())
            })
        {
            return Err("language server source was retired during resolution".into());
        }
        self.dir_state.language_servers = definitions
            .iter()
            .flat_map(|definition| {
                let server = definition.name().to_string();
                definition
                    .language_ids()
                    .map(move |language| (language.to_owned(), server.clone()))
            })
            .collect();
        if definitions.is_empty() {
            return Err("no configured language-server executable is available".into());
        }
        let routes: BTreeMap<String, Vec<String>> = definitions
            .iter()
            .map(|definition| {
                (
                    definition.name().as_str().to_owned(),
                    definition.language_ids().map(str::to_owned).collect(),
                )
            })
            .collect();
        if let Some(session) = &self.session {
            *session
                .launch_versions
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner) = self.source_versions.clone();
            *session
                .routes
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner) = routes;
            session
                .manager
                .replace_servers(definitions, config_generation)
                .map_err(|error| error.to_string())?;
        } else {
            let (sender, receiver) = mpsc::unbounded_channel();
            let requests = Arc::new(LanguageRequestResults::default());
            let routes = Arc::new(std::sync::RwLock::new(routes));
            let launch_versions = Arc::new(std::sync::RwLock::new(self.source_versions.clone()));
            let manager = Arc::new(
                crate::host_runtime::blocking(|| {
                    LspManager::start_with_events_and_metrics(
                        LspManagerConfiguration::enabled(dir_root, definitions)
                            .with_generation(config_generation),
                        Arc::new(AppServerLanguageEventSink {
                            routes: Arc::clone(&routes),
                            requests: Arc::clone(&requests),
                            sender,
                            sources: Arc::clone(&self.sources),
                            launch_versions: Arc::clone(&launch_versions),
                            active_versions: Mutex::new(self.source_versions.clone()),
                            diagnostics: Arc::new(LanguageDiagnosticPublisher {
                                documents: Arc::clone(&self.dir_state.documents),
                                updates: Arc::clone(&self.updates),
                                dir_id: self.dir_state.dir_id.clone(),
                                connection_id: self.connection_id,
                            }),
                        }),
                        Arc::new(AppServerLanguageMetrics),
                    )
                })
                .map_err(|error| error.to_string())?,
            );
            let session = Arc::new(LanguageSession {
                acquired: Arc::clone(&self.acquired),
                manager: Arc::clone(&manager),
                requests,
                routes,
                launch_versions,
                root: dir_root.to_path_buf(),
                connection_id: self.connection_id,
                cancellation: ash_async_utils::CancellationSource::new(),
            });
            sources
                .sessions
                .retain(|session| session.strong_count() > 0);
            sources.sessions.push(Arc::downgrade(&session));
            self.session = Some(session);
            self.manager = Some(manager);
            self.receiver = Some(receiver);
        }
        self.dir_state.root = Some(dir_root.to_path_buf());
        self.definitions_dirty = false;
        Ok(())
    }

    async fn resolve_server(
        &mut self,
        server: &LanguageServerAcquisition,
        dir_root: &Path,
        configuration: &LanguageServersConfig,
    ) -> Result<ManagedLanguageServer, String> {
        let config = configuration
            .servers
            .iter()
            .find_map(|(id, config)| (id.as_str() == server.id).then_some(config));
        let explicit = config.and_then(|config| {
            config
                .executable
                .as_deref()
                .map(|path| (path, config.args.as_slice()))
        });
        let environment = config
            .map(|config| config.environment.clone())
            .unwrap_or_default();
        let network_policy = &self.network_policy;
        let updates = &self.updates;
        let connection_id = self.connection_id;
        let dir_id = &self.dir_state.dir_id;
        let home_path = self.home.as_deref();
        let acquisitions = &self.acquisitions;
        let download_progress = |done: bool| {
            updates.publish_language_server_progress(
                connection_id,
                LanguageServerProgressNotification {
                    dir_id: dir_id.clone(),
                    server: server.id.clone(),
                    token: "ash.language-server.download".into(),
                    title: (!done).then(|| server.id.clone()),
                    message: None,
                    percentage: None,
                    done,
                },
            );
        };
        let result = async {
            // Check the exact signed plugin again before any probe or network operation.
            let plugin_lease = if explicit.is_none()
                && let Some(package) = &server.marketplace_package
            {
                let provider = self
                    .providers
                    .marketplace_provider(&server.id, package)
                    .filter(|provider| {
                        !server.bundled() && provider.languages() == server.languages
                    })
                    .ok_or_else(|| {
                        ManagedLanguageServerError::Installation(format!(
                            "language plugin {package} is not active"
                        ))
                    })?;
                Some(provider.acquire_package_lease()?)
            } else {
                None
            };
            let package = acquisitions
                .get(&server.id)
                .and_then(|server| server.package.as_ref());
            let mut source = server.clone();
            let mut lease = None;
            if explicit.is_none()
                && let Some(package) = package
            {
                if let Some(kind) = server
                    .desktop_capability()
                    .filter(|kind| super::desktop_capabilities::is_declared(kind))
                {
                    let home = home_path.ok_or_else(|| {
                        ManagedLanguageServerError::Installation("Ash home is unavailable".into())
                    })?;
                    let missing = !super::desktop_capabilities::downloaded(home, kind);
                    if missing {
                        download_progress(false);
                    }
                    let installed =
                        super::desktop_capabilities::install(home, network_policy.clone(), kind)
                            .await;
                    if missing {
                        download_progress(true);
                    }
                    let root = installed.map_err(ManagedLanguageServerError::Installation)?;
                    lease = Some(ash_package_store::PackageLease::acquire(&root).map_err(
                        |error| ManagedLanguageServerError::Installation(error.to_string()),
                    )?);
                    // The verified package index owns this single directory component.
                    let name = package.root().file_name().ok_or_else(|| {
                        ManagedLanguageServerError::Unavailable(package.root().to_owned())
                    })?;
                    let extension = root.join("ash-resources/extensions").join(name);
                    package
                        .verify_at(&extension)
                        .map_err(|_| ManagedLanguageServerError::Unavailable(extension.clone()))?;
                    source.bind_package(&extension)?;
                } else {
                    package.verify().map_err(|_| {
                        ManagedLanguageServerError::Unavailable(package.root().to_path_buf())
                    })?;
                }
            }
            source
                .resolve(
                    dir_root,
                    explicit,
                    &InstallContext::current(),
                    &environment,
                    async || {
                        let home = home_path.ok_or_else(|| {
                            ManagedLanguageServerError::Installation(
                                "Ash home is unavailable".into(),
                            )
                        })?;
                        let mut downloading = false;
                        let result = server
                            .install(home, async |request| {
                                use ash_http_client::HttpClient;
                                use ash_http_client::ReqwestHttpClient;
                                let network = ash_package_store::capability_download_network(
                                    network_policy.clone(),
                                    Default::default(),
                                )
                                .map_err(|_| {
                                    ash_package_store::CapabilityInstallError::Connection
                                })?;
                                let http =
                                    ReqwestHttpClient::with_network(network).map_err(|_| {
                                        ash_package_store::CapabilityInstallError::Connection
                                    })?;
                                downloading = true;
                                download_progress(false);
                                http.execute(request).await.map_err(|_| {
                                    ash_package_store::CapabilityInstallError::Connection
                                })
                            })
                            .await;
                        if downloading {
                            download_progress(true);
                        }
                        result
                    },
                    || {
                        ash_lsp_server_provider::ManagedNodeRuntime::from_install_context(
                            &InstallContext::current(),
                        )
                        .map_err(Into::into)
                    },
                )
                .await
                .map(|runtime| match plugin_lease {
                    Some(lease) => runtime.with_lease(lease),
                    None => runtime,
                })
                .map(|runtime| match lease {
                    Some(lease) => runtime.with_lease(lease),
                    None => match acquisitions
                        .get(&server.id)
                        .and_then(|source| source.development_lease.clone())
                    {
                        Some(lease) => runtime.with_lease(lease),
                        None => runtime,
                    },
                })
        }
        .await;
        if let Err(error) = &result {
            self.updates.publish_language_server_state(
                self.connection_id,
                LanguageServerStateNotification {
                    dir_id: self.dir_state.dir_id.clone(),
                    server: server.id.clone(),
                    state: LanguageServerStateDto::Failed {
                        message: error.to_string(),
                    },
                },
            );
        }
        result.map_err(|error| error.to_string())
    }

    fn drain_events(&mut self) -> Vec<LspManagerEvent> {
        let Some(receiver) = &mut self.receiver else {
            return Vec::new();
        };
        std::iter::from_fn(|| receiver.try_recv().ok()).collect()
    }

    async fn wait_until_ready(
        &mut self,
        language_id: &str,
        purpose: LanguageDocumentPurpose,
    ) -> Result<(), String> {
        let server = self
            .dir_state
            .language_servers
            .get(language_id)
            .cloned()
            .ok_or_else(|| format!("no language server is available for '{language_id}'"))?;
        let deadline = tokio::time::Instant::now() + SERVER_START_TIMEOUT;
        let retired = self
            .sources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .retirement(
                &server,
                self.source_versions.get(&server).copied().unwrap_or(0),
            )?;
        let stopped = self
            .session
            .as_ref()
            .map(|session| session.cancellation.token());
        loop {
            // A renderer may already have observed Ready after explicitly resuming an idle
            // server. Drain the same ordered state stream before deciding to start it again.
            let queued = self.drain_events();
            for event in queued {
                self.accept_state(&event);
            }
            if retired.is_cancelled() {
                return Err("language server source was retired".into());
            }
            if self
                .connection_cancellation
                .as_ref()
                .is_some_and(CancellationToken::is_cancelled)
                || stopped
                    .as_ref()
                    .is_some_and(CancellationToken::is_cancelled)
            {
                return Err("language session was cancelled".into());
            }
            match self.dir_state.server_states.get(&server) {
                Some(LanguageServerState::Ready) => return Ok(()),
                Some(LanguageServerState::Idle) => {
                    // Only demand work reaches this wait; syntax rendering uses its own service.
                    self.manager
                        .as_ref()
                        .ok_or("language manager is unavailable")?
                        .control_servers(
                            ash_lsp_manager::LanguageServerControl::Resume,
                            vec![
                                ash_lsp_manager::LanguageServerName::new(server.clone())
                                    .map_err(|error| error.to_string())?,
                            ],
                        )
                        .await
                        .map_err(|error| error.to_string())?;
                }
                Some(LanguageServerState::Failed(message)) => return Err(message.clone()),
                Some(LanguageServerState::CrashLoop { message, .. }) => return Err(message.clone()),
                Some(LanguageServerState::UserStopped)
                    if purpose == LanguageDocumentPurpose::Synchronization =>
                {
                    // The manager retains the unrouted snapshot and replays it only after
                    // an explicit restart. Editing must neither wake the process nor fail.
                    return Ok(());
                }
                Some(LanguageServerState::UserStopped) => {
                    return Err("language server was stopped by the user".into());
                }
                _ => {}
            }
            let receiver = self
                .receiver
                .as_mut()
                .ok_or("language service event channel is unavailable")?;
            let event = tokio::select! {
                biased;
                _ = retired.cancelled() => return Err("language server source was retired".into()),
                _ = cancelled_if_present(self.connection_cancellation.as_ref()) => return Err("language session was cancelled".into()),
                _ = cancelled_if_present(stopped.as_ref()) => return Err("language session was cancelled".into()),
                _ = tokio::time::sleep_until(deadline) => return Err("language service request timed out".into()),
                event = receiver.recv() => event.ok_or("language service event channel is unavailable")?,
            };
            self.accept_state(&event);
        }
    }

    fn accept_state(&mut self, event: &LspManagerEvent) {
        if let LspManagerEvent::Notification(LspManagerNotification::ServerStateChanged {
            server,
            state,
        }) = event
        {
            self.dir_state
                .server_states
                .insert(server.clone(), state.clone());
        }
    }

    fn shutdown(&mut self) {
        let connections = self.connections.keys().copied().collect::<Vec<_>>();
        for connection in connections {
            self.close_connection(connection);
        }
        self.dir_runtimes.clear();
        self.active_dir_root = None;
        self.shutdown_selected();
    }

    fn shutdown_selected(&mut self) {
        if let Ok(mut documents) = self.dir_state.documents.lock() {
            documents.clear();
        }
        if let Some(session) = self.session.take() {
            session.cancellation.cancel();
        }
        if let Some(manager) = self.manager.take() {
            let _ = manager.set_enablement(ash_lsp_manager::LspManagerEnablement::Disabled);
        }
        self.acquired
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
        self.receiver = None;
        self.dir_state.root = None;
        self.dir_state.language_servers.clear();
        self.dir_state.server_states.clear();
        self.dir_state.acquisition_retries.clear();
    }
}

async fn cancelled_if_present(token: Option<&CancellationToken>) {
    match token {
        Some(token) => {
            token.cancelled().await;
        }
        None => std::future::pending().await,
    }
}

fn configured_provider_definitions(
    acquisitions: &BTreeMap<String, CatalogLanguageServer>,
    providers: &LspServerProviders,
    configuration: &LanguageServersConfig,
    dir_root: &Path,
) -> Result<Vec<ash_lsp_manager::LanguageServerDefinition>, String> {
    let mut definitions = Vec::new();
    for server_id in providers.ids() {
        let declared = acquisitions
            .get(server_id)
            .map(|item| &item.acquisition)
            .filter(|server| {
                server
                    .marketplace_package
                    .as_deref()
                    .and_then(|package| providers.marketplace_provider(server_id, package))
                    .is_some_and(|provider| provider.languages() == server.languages)
            });
        if declared.is_some_and(|server| !server.bundled()) {
            // Native packages are resolved on first use with the product's pinned binaries.
            continue;
        }
        let config = configuration
            .servers
            .iter()
            .find_map(|(id, config)| (id.as_str() == server_id).then_some(config));
        if config.is_none() && !providers.activation_enables(server_id) {
            continue;
        }
        if config.is_some_and(|config| config.mode == LanguageServerModeConfig::Disabled) {
            continue;
        }
        let launch = config
            .and_then(|config| config.executable.as_deref())
            .map_or(
                LspServerLaunch::Packaged,
                LspServerLaunch::ExplicitExecutable,
            );
        match providers.definition(server_id, dir_root, launch) {
            Ok(Some(definition)) => definitions.push(match declared {
                Some(server) => server.apply_node_defaults(definition),
                None => definition,
            }),
            Ok(None) => {}
            Err(error) => log::warn!("language server {server_id} is unavailable: {error}"),
        }
    }
    Ok(definitions)
}

impl Drop for AppServerLanguageRuntime {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn fallback_has_alternative(
    server: &LanguageServerAcquisition,
    providers: &LspServerProviders,
    configuration: Option<&LanguageServersConfig>,
) -> bool {
    if !server.fallback {
        return false;
    }
    let language = &server.languages[0];
    let configured = |id: &str| {
        configuration?
            .servers
            .iter()
            .find_map(|(key, config)| (key.as_str() == id).then_some(config))
    };
    if configured(&server.id).is_some_and(|config| config.executable.is_some()) {
        return false;
    }
    configuration.is_some_and(|configuration| {
        configuration.servers.iter().any(|(id, config)| {
            id.as_str() != server.id
                && config.mode == LanguageServerModeConfig::Enabled
                && config.executable.is_some()
                && config.language_ids.contains(language)
        })
    }) || providers.ids().any(|id| {
        id != server.id
            && configured(id).map_or_else(
                || providers.activation_enables(id),
                |config| config.mode == LanguageServerModeConfig::Enabled,
            )
            && configured(id)
                .filter(|config| !config.language_ids.is_empty())
                .map(|config| config.language_ids.as_slice())
                .or_else(|| providers.languages(id))
                .is_some_and(|languages| languages.contains(language))
    })
}

fn preference(configuration: &LanguageServersConfig, server_id: &str) -> LanguageServerPreference {
    let Some(configured) = configuration
        .servers
        .iter()
        .find_map(|(id, config)| (id.as_str() == server_id).then_some(config))
    else {
        return LanguageServerPreference::disabled();
    };
    let preference = match configured.mode {
        LanguageServerModeConfig::Disabled => LanguageServerPreference::disabled(),
        LanguageServerModeConfig::Enabled => LanguageServerPreference::enabled(),
    };
    configured
        .executable
        .as_ref()
        .map_or(preference.clone(), |path| {
            preference.with_explicit_executable(path)
        })
}

#[path = "language_development.rs"]
mod development;

#[cfg(test)]
#[path = "language_runtime_tests.rs"]
mod tests;

fn configure_definition(
    mut definition: ash_lsp_manager::LanguageServerDefinition,
    configuration: &LanguageServersConfig,
    workspace_settings: &BTreeMap<String, serde_json::Value>,
) -> Result<ash_lsp_manager::LanguageServerDefinition, String> {
    let mut settings = serde_json::to_value(definition.settings()).expect("JSON settings");
    let mut initialization_options = definition.initialization_options().cloned();
    if let Some(config) = configuration
        .servers
        .iter()
        .find_map(|(id, config)| (id.as_str() == definition.name().as_str()).then_some(config))
    {
        if !config.language_ids.is_empty() {
            definition = definition
                .with_language_ids(&config.language_ids)
                .map_err(|error| error.to_string())?;
        }
        definition = definition.with_launch_options(&config.args, &config.environment);
        merge_settings(
            &mut settings,
            &serde_json::to_value(&config.settings).expect("JSON settings"),
        );
        if let Some(options) = &config.initialization_options {
            initialization_options = Some(options.clone());
        }
    }
    if let Some(value) = workspace_settings.get(definition.name().as_str()) {
        merge_settings(&mut settings[definition.name().as_str()], value);
    }
    if definition.initialization_from_settings()
        && let Some(section) = settings.get(definition.name().as_str())
    {
        merge_settings(
            initialization_options.get_or_insert_with(|| serde_json::json!({})),
            section,
        );
    }
    if let Some(options) = initialization_options {
        definition = definition.with_initialization_options(options);
    }
    definition =
        definition.with_settings(serde_json::from_value(settings).expect("settings object"));
    Ok(definition)
}

fn merge_settings(base: &mut serde_json::Value, overlay: &serde_json::Value) {
    if let (Some(base), Some(overlay)) = (base.as_object_mut(), overlay.as_object()) {
        for (key, value) in overlay {
            merge_settings(base.entry(key).or_insert(serde_json::Value::Null), value);
        }
    } else {
        *base = overlay.clone();
    }
}

#[cfg(all(test, unix))]
#[path = "language_runtime_regression_tests.rs"]
mod regression_tests;
