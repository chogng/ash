use super::AppServer;
use super::AppServerError;
use super::AppServerErrorName;
use super::ConnectionState;
use super::JsonRpcFailure;
use super::JsonRpcId;
use super::JsonRpcRequest;
use super::JsonRpcSuccess;
use super::PreparedRequest;
use super::RpcError;
use super::Value;
use super::client_method;
use super::client_method_definition;
use super::error_response;
use super::git_operations;
use super::request_dispatch;
use super::request_dispatch::RequestLane;
use super::request_serialization;
use super::serialize_response;
use ash_app_server_protocol::protocol::registry::ClientMethod;
use ash_app_server_protocol::rpc::JsonRpcVersion;
use ash_async_utils::CancellationToken;
use std::collections::BTreeMap;
use std::time::Instant;
use std::time::SystemTime;

/// Connection-wide uniqueness without retaining every ID in a sequential client stream.
/// Disjoint inclusive intervals also preserve arbitrary ordering and gaps; evicting old
/// IDs or keeping only a high-water mark would change the protocol's replay checks.
#[derive(Debug, Default)]
pub(super) struct RequestIds {
    ranges: BTreeMap<u64, u64>,
}

impl RequestIds {
    pub(super) fn insert(&mut self, id: u64) -> bool {
        let previous = self
            .ranges
            .range(..=id)
            .next_back()
            .map(|(&start, &end)| (start, end));
        if previous.is_some_and(|(_, end)| id <= end) {
            return false;
        }
        let next = self
            .ranges
            .range(id..)
            .next()
            .map(|(&start, &end)| (start, end));
        let left = previous.filter(|(_, end)| end.checked_add(1) == Some(id));
        let right = next.filter(|(start, _)| id.checked_add(1) == Some(*start));
        match (left, right) {
            (Some((start, _)), Some((next_start, next_end))) => {
                *self.ranges.get_mut(&start).expect("existing interval") = next_end;
                self.ranges.remove(&next_start);
            }
            (Some((start, _)), None) => {
                *self.ranges.get_mut(&start).expect("existing interval") = id;
            }
            (None, Some((start, end))) => {
                self.ranges.remove(&start);
                self.ranges.insert(id, end);
            }
            (None, None) => {
                self.ranges.insert(id, id);
            }
        }
        true
    }
}

impl RequestLane {
    fn for_method(method: Option<ClientMethod>) -> Self {
        match method {
            // Registered cancellation requests reserve control capacity by protocol convention.
            Some(method) if method.as_str().ends_with("/cancel") => Self::Control,
            // Language service startup and requests can wait on another process. In particular,
            // passive semantic tokens and outline requests must leave syntax edits and queries runnable.
            Some(method) if method.as_str().starts_with("language/") => Self::Language,
            Some(ClientMethod::SessionRuntimeInvoke | ClientMethod::BrowserFaviconRead) => Self::Network,
            Some(method) if super::github_processor::GitHubRequestProcessor::handles(method)
                || super::issue_operations::IssueRequestProcessor::handles(method) => Self::Network,
            Some(
                ClientMethod::WireLogStop
                | ClientMethod::VoiceStop
                | ClientMethod::VoiceInterrupt
                | ClientMethod::VoiceRejectDelegation
                | ClientMethod::PdfCancelRender
                | ClientMethod::PdfClose
                | ClientMethod::AutomationStop
                | ClientMethod::TerminalClose
                | ClientMethod::DebugAdapterClose,
            ) => Self::Control,
            Some(
                ClientMethod::VoiceStart
                | ClientMethod::ToolAppList
                | ClientMethod::ToolAppCall
                | ClientMethod::ToolAppResourceOpen
                | ClientMethod::ToolResourceOpen
                | ClientMethod::GitHubAccountList
                | ClientMethod::GitHubAccountConnect
                | ClientMethod::GitCommand
                | ClientMethod::GitClone
                | ClientMethod::GitCloneTo
                | ClientMethod::GitFetch
                | ClientMethod::GitPull
                | ClientMethod::GitPush
                | ClientMethod::GitWorktreeCreate
                | ClientMethod::GitWorktreeDelete
                | ClientMethod::NetworkDiagnosticsRun
                | ClientMethod::IssueReporterSearch
                | ClientMethod::IssueReporterSubmit
                | ClientMethod::ProviderProbe
                | ClientMethod::ProviderModelsList
                | ClientMethod::ProviderSubscriptionQuotaRead
                // Upload and model inference must leave the interactive workers available.
                | ClientMethod::SessionActivityTitle
                | ClientMethod::DictationStop
                | ClientMethod::DictationCleanup
                // Catalog I/O can outlive navigation and must not occupy the workers used by Settings reads.
                | ClientMethod::ExtensionsLookup
                | ClientMethod::ExtensionsSearch
                | ClientMethod::ExtensionsSearchPage
                | ClientMethod::ExtensionsRecommendationEnvironment
                | ClientMethod::ExtensionsGet
                | ClientMethod::ExtensionsIcon
                | ClientMethod::FsCopy
                | ClientMethod::FsPasteSystemFiles
                | ClientMethod::GrepIndexRebuild,
            ) => Self::Background,
            _ => Self::Interactive,
        }
    }

    pub(crate) fn for_message(method: &str, params: &serde_json::Value) -> Self {
        let method = super::client_method(method);
        // Inspect only the routing tag; the domain processor remains the typed params owner.
        if method == Some(ClientMethod::SessionRequest)
            && matches!(
                params
                    .pointer("/request/type")
                    .and_then(serde_json::Value::as_str),
                Some("stop" | "interruptTurn" | "resolveInteraction" | "cancelUserInput")
            )
        {
            return Self::Control;
        }
        Self::for_method(method)
    }
}

impl AppServer {
    /// Only owned domain handles and request values enter the shared async executor.
    /// Connection state, resource admission and response delivery remain with its dispatcher.
    pub(super) fn prepare_network_request(
        &self,
        connection: &ConnectionState,
        prepared: &mut PreparedRequest,
        admission: &request_dispatch::RequestAdmission,
    ) -> request_dispatch::NetworkFuture {
        let method = client_method(&prepared.request.method).expect("network method is registered");
        let params = std::mem::take(&mut prepared.request.params);
        let token = prepared.cancellation.clone();
        if admission.permit.is_err() || token.is_cancelled() {
            return Box::pin(async { None });
        }
        if method == ClientMethod::BrowserFaviconRead {
            let authority = connection.authority;
            let favicons = self.browser_favicons.clone();
            let policy = self.network_policy.clone();
            return Box::pin(async move {
                Some(
                    tokio::task::spawn_blocking(move || {
                        super::browser_processor::BrowserRequestProcessor::read_favicon(
                            authority, &favicons, policy, &params, &token,
                        )
                    })
                    .await
                    .unwrap_or_else(|_| {
                        Err(RpcError::new(-32603, AppServerErrorName::InternalError))
                    }),
                )
            });
        }
        if method == ClientMethod::SessionRuntimeInvoke {
            let runtimes = self.session_runtimes.clone();
            return Box::pin(async move {
                // Provisioning has bounded network admission and its own profile owner.
                // A build must not hold the global Session/Settings lock or a UI worker.
                Some(
                    match tokio::task::spawn_blocking(move || {
                        super::session_runtime_processor::SessionRuntimeRequestProcessor::invoke(
                            runtimes.as_ref(),
                            &params,
                            &token,
                        )
                    })
                    .await
                    {
                        Ok(result) => result,
                        Err(error) => Err(RpcError::with_details(
                            -32603,
                            AppServerErrorName::InternalError,
                            error.to_string(),
                        )),
                    },
                )
            });
        }
        if super::issue_operations::IssueRequestProcessor::handles(method) {
            let processor = self.issue_processor.clone();
            let github = self.github_processor().cloned();
            let config = self.config.clone();
            return Box::pin(async move {
                Some(match processor {
                    Some(processor) => {
                        let client = github.and_then(|provider| provider.client(&token));
                        processor
                            .request(method, &params, client, config.as_deref())
                            .await
                    }
                    None => Err(super::issue_operations::issue_error(
                        "Issue runtime unavailable".into(),
                    )),
                })
            });
        }
        let processor = self.github_processor().cloned();
        let store = self.history_store.clone();
        Box::pin(async move {
            Some(match processor {
                Ok(processor) => {
                    processor
                        .request_with_artifact(store.as_deref(), method, &params, &token)
                        .await
                }
                Err(error) => Err(error),
            })
        })
    }

    pub fn handle_json(&self, connection: &mut ConnectionState, raw: &str) -> String {
        // A synchronous caller cannot yield to replenish an enclosing Tokio task's
        // cooperative budget. The async dispatcher retains Tokio's normal scheduling.
        ash_async_utils::block_on(tokio::task::unconstrained(self.handle_json_with_delivery(
            connection,
            raw,
            std::convert::identity,
        )))
    }

    pub(crate) async fn handle_json_with_delivery<R>(
        &self,
        connection: &mut ConnectionState,
        raw: &str,
        deliver: impl FnOnce(String) -> R,
    ) -> R {
        let prepared = match self.prepare_request(connection, raw) {
            Ok(prepared) => prepared,
            Err(response) => return deliver(response),
        };
        let _inline_admission = if connection.is_initialized() {
            match request_dispatch::inline_admission(
                &prepared.request.method,
                &prepared.request.params,
                raw.len(),
            ) {
                Ok(admission) => Some(admission),
                Err(()) => {
                    drop(prepared.registration);
                    return deliver(serialize_response(error_response(
                        prepared.request.id,
                        -32000,
                        AppServerErrorName::ServerOverloaded,
                    )));
                }
            }
        } else {
            None
        };
        let permit = match prepared.scope.clone() {
            Some(scope) => self
                .request_scheduler
                .acquire_with_cancellation(connection.connection_id, scope, &prepared.cancellation)
                .await
                .map(Some),
            None => Ok(None),
        };
        self.execute_request(
            connection,
            prepared,
            request_dispatch::RequestAdmission {
                permit,
                ready_at: Instant::now(),
            },
            async move |response| deliver(response),
        )
        .await
    }

    pub(super) fn prepare_request(
        &self,
        connection: &ConnectionState,
        raw: &str,
    ) -> Result<PreparedRequest, String> {
        let received_at = Instant::now();
        let received_time = SystemTime::now();
        let raw_request: Value = match serde_json::from_str(raw) {
            Ok(request) => request,
            Err(_) => {
                return Err(serialize_response(error_response(
                    JsonRpcId::Null(()),
                    -32700,
                    AppServerErrorName::ParseError,
                )));
            }
        };
        let request = match serde_json::from_value::<JsonRpcRequest<Value>>(raw_request) {
            Ok(request)
                if request.jsonrpc == JsonRpcVersion::V2
                    && request.id.as_u64().is_some_and(|request_id| request_id > 0) =>
            {
                request
            }
            _ => {
                return Err(serialize_response(error_response(
                    JsonRpcId::Null(()),
                    -32600,
                    AppServerErrorName::InvalidRequest,
                )));
            }
        };
        let request_id = request.id.as_u64().expect("validated request ID");
        if connection.is_closed()
            || self
                .request_scheduler
                .is_connection_cancelled(connection.connection_id)
        {
            return Err(serialize_response(error_response(
                request.id,
                -32800,
                AppServerErrorName::RequestCancelled,
            )));
        }
        if !connection.record_request_id(request_id) {
            return Err(serialize_response(error_response(
                request.id,
                -32600,
                AppServerErrorName::InvalidRequest,
            )));
        }
        let operation_id = match client_method_definition(&request.method)
            .map(|definition| definition.cancellation_operation_id(&request.params))
            .transpose()
        {
            Ok(operation_id) => operation_id.flatten(),
            Err(_) => {
                return Err(serialize_response(error_response(
                    request.id,
                    -32602,
                    AppServerErrorName::InvalidParams,
                )));
            }
        };
        let serialization_scope = if client_method(&request.method)
            != Some(ClientMethod::Initialize)
            && !connection.is_initialized()
        {
            None
        } else {
            match client_method_definition(&request.method)
                .map(|definition| definition.serialization_scope(&request.params))
                .transpose()
            {
                Ok(scope) => scope.flatten(),
                Err(_) => {
                    return Err(serialize_response(error_response(
                        request.id,
                        -32602,
                        AppServerErrorName::InvalidParams,
                    )));
                }
            }
        };
        // A draft path is a read-only projection and may have no window Git runtime.
        // Repository-ID requests still serialize with mutations in the window catalog.
        let serialization_scope = serialization_scope.filter(|_| {
            client_method(&request.method) != Some(ClientMethod::GitWorktreeList)
                || request.params.get("sourcePath").is_none_or(Value::is_null)
        });
        let mut admitted_git_runtime = None;
        let serialization_scope = serialization_scope.map(|scope| {
            use ash_app_server_protocol::protocol::registry::ClientRequestSerializationScope as Declared;
            use request_serialization::RequestSerializationScope as Resolved;
            Ok(match scope {
                Declared::HostedAccount { account_id, access } => Resolved::HostedAccount { account_id, access },
                Declared::Global { access } => Resolved::Global { access },
                Declared::HostedRepository { host, owner, name, access } => Resolved::HostedRepository { host, owner, name, access },
                Declared::Session { session_id, access } => Resolved::Session { session_id, access },
                Declared::ConnectionResource { namespace, resource_id, access } => Resolved::ConnectionResource { namespace, resource_id, access },
                Declared::Repository { repository_id, access } => {
                    let runtime = self.git_runtime_for_connection(connection, repository_id.as_deref())?;
                    let common_dir = runtime
                        .common_dir_for(repository_id.as_deref())
                        .map_err(git_operations::git_error)?;
                    // Dispatch must use the same repository owner used for scheduling, even
                    // if the renderer selects a different Session while this request waits.
                    admitted_git_runtime = Some(runtime);
                    Resolved::Repository { common_dir, access }
                },
            })
        }).transpose().map_err(|error: RpcError| {
            log::debug!("{} stage=repository_resolution kind={:?}", request.method, error.message);
            serialize_response(error_response(request.id.clone(), error.code, error.message))
        })?;
        let cancellation = match self.request_cancellations.start(
            connection.connection_id,
            request_id,
            operation_id,
        ) {
            Ok(cancellation) => cancellation,
            Err(_) => {
                return Err(serialize_response(error_response(
                    request.id,
                    -32602,
                    AppServerErrorName::InvalidParams,
                )));
            }
        };
        Ok(PreparedRequest {
            registration: super::RequestRegistration {
                registry: self.request_cancellations.clone(),
                connection_id: connection.connection_id,
                request_id,
            },
            request,
            cancellation,
            scope: serialization_scope,
            admitted_git_runtime,
            received_at,
            received_time,
        })
    }

    pub(super) async fn execute_request<R>(
        &self,
        connection: &mut ConnectionState,
        prepared: PreparedRequest,
        admission: request_dispatch::RequestAdmission,
        deliver: impl AsyncFnOnce(String) -> R,
    ) -> R {
        let mut dispatch_connection = connection.clone();
        let admitted_git_runtime = prepared.admitted_git_runtime.clone();
        self.execute_request_with(
            connection,
            prepared,
            admission,
            Instant::now(),
            async |request, cancellation| {
                if cancellation.is_cancelled() {
                    return None;
                }
                let client =
                    if dispatch_connection.is_initialized() && request.method.starts_with("git/") {
                        match git_operations::request_client(&request.params) {
                            Ok(client) => client,
                            Err(error) => return Some(Err(error)),
                        }
                    } else {
                        None
                    };
                Some(
                    crate::git_service::with_invocation(
                        cancellation.clone(),
                        client,
                        Box::pin(self.dispatch_request(
                            &mut dispatch_connection,
                            request,
                            cancellation,
                            admitted_git_runtime.as_ref(),
                        )),
                    )
                    .await,
                )
            },
            deliver,
        )
        .await
    }

    // Network operations return to their connection's completion worker. Delivery can await route cleanup.
    pub(super) async fn execute_request_with<R>(
        &self,
        connection: &mut ConnectionState,
        prepared: PreparedRequest,
        admission: request_dispatch::RequestAdmission,
        execution_started: Instant,
        dispatch: impl AsyncFnOnce(
            &mut JsonRpcRequest<Value>,
            &CancellationToken,
        ) -> Option<Result<Value, RpcError>>,
        deliver: impl AsyncFnOnce(String) -> R,
    ) -> R {
        let PreparedRequest {
            registration,
            mut request,
            cancellation,
            received_at,
            received_time,
            scope,
            ..
        } = prepared;
        let request_id = request.id.as_u64().expect("validated request ID");
        let initializing = client_method(&request.method) == Some(ClientMethod::Initialize);
        let request_span = self
            .telemetry
            .start_at(diagnostics::Activity::Rpc, received_time);
        let method = client_method_definition(&request.method)
            .map(|definition| definition.method)
            .unwrap_or("unknown");
        request_span.record_rpc(method, connection.connection_id, request_id);
        request_span.record_duration(
            "rpc.resource_wait_ms",
            admission.ready_at.duration_since(received_at),
        );
        request_span.record_duration(
            "rpc.execution_queue_wait_ms",
            execution_started.duration_since(admission.ready_at),
        );
        let _permit = match admission.permit {
            Ok(permit) => permit,
            Err(_) => {
                drop(registration);
                let delivered = deliver(serialize_response(error_response(
                    request.id,
                    -32800,
                    AppServerErrorName::RequestCancelled,
                )))
                .await;
                request_span.finish(diagnostics::Outcome::Cancelled);
                return delivered;
            }
        };
        let session_id = match &scope {
            Some(request_serialization::RequestSerializationScope::Session {
                session_id,
                access: ash_app_server_protocol::protocol::registry::SerializationAccess::Exclusive,
            }) => Some(session_id.as_str()),
            _ => None,
        };
        // Turn producers can publish from another thread before their start response. Delay only
        // that Session's events, while unrelated background events and host calls keep flowing.
        let queue = connection.outbound_notifications.clone();
        queue
            .defer_causal_notifications(session_id, async {
                let (dispatch_result, processes) = if method.starts_with("git/") {
                    crate::git_service::observe_request(dispatch(&mut request, &cancellation)).await
                } else {
                    (
                        dispatch(&mut request, &cancellation).await,
                        Default::default(),
                    )
                };
                request_span.record_count(
                    "git.process.count",
                    processes.records.len() + processes.omitted,
                );
                request_span.record_count("git.process.omitted_count", processes.omitted);
                for process in processes.records {
                    request_span.record_interval(
                        process.kind.name(),
                        process.started,
                        process.elapsed,
                    );
                    request_span.record_interval(
                        "git.spawn",
                        process.started,
                        process.spawn_elapsed,
                    );
                }
                // A dispatched operation can own a side effect or a resource that the
                // client must see even when cancellation races the response.
                let preserves_outcome =
                    client_method_definition(&request.method).is_some_and(|definition| {
                        use ash_app_server_protocol::protocol::registry::CancellationDefinition;
                        matches!(
                            definition.cancellation,
                            CancellationDefinition::OperationIdPreserveOutcome(_)
                                | CancellationDefinition::OptionalOperationIdPreserveOutcome(_)
                        )
                    });
                let cancelled = cancellation.is_cancelled()
                    && (dispatch_result.is_none() || !preserves_outcome);
                let (response, outcome) = if cancelled {
                    (
                        serialize_response(error_response(
                            request.id,
                            -32800,
                            AppServerErrorName::RequestCancelled,
                        )),
                        diagnostics::Outcome::Cancelled,
                    )
                } else {
                    match dispatch_result.expect("uncancelled request must have a dispatch result")
                    {
                        Ok(result) => (
                            serde_json::to_string(&JsonRpcSuccess::new(request.id, result))
                                .expect("JSON-RPC success response must serialize"),
                            diagnostics::Outcome::Succeeded,
                        ),
                        Err(error) => {
                            let mut failure = AppServerError::new(error.code, error.message);
                            if let Some(detail) = error.detail {
                                failure.message.push_str(&format!(": {detail}"));
                            }
                            (
                                serde_json::to_string(&JsonRpcFailure::new(request.id, failure))
                                    .expect("JSON-RPC error response must serialize"),
                                if error.message == AppServerErrorName::RequestCancelled {
                                    diagnostics::Outcome::Cancelled
                                } else {
                                    diagnostics::Outcome::Failed
                                },
                            )
                        }
                    }
                };
                drop(registration);
                // State is committed before delivery. A slow connection's output queue must not retain
                // resource admission shared with other connections.
                drop(_permit);
                request_span.record_duration("rpc.execution_ms", execution_started.elapsed());
                let outbound_started = Instant::now();
                let delivered = deliver(response).await;
                if initializing && outcome == diagnostics::Outcome::Succeeded {
                    connection.outbound_notifications.initialized();
                }

                request_span
                    .record_duration("rpc.outbound_queue_wait_ms", outbound_started.elapsed());
                request_span.finish(outcome);
                delivered
            })
            .await
    }
}

#[cfg(test)]
#[path = "request_processing_tests.rs"]
mod tests;
