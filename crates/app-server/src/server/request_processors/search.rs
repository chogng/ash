use super::ConnectionState;
use super::RpcError;
use super::decode;
use super::result;
use ash_app_server_protocol::protocol::common::EmptyParams;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::search::ContentSearchCancelParams;
use ash_app_server_protocol::protocol::search::ContentSearchCaseSensitivity as ContentSearchProtocolCaseSensitivity;
use ash_app_server_protocol::protocol::search::ContentSearchFreshness;
use ash_app_server_protocol::protocol::search::ContentSearchIndexStats;
use ash_app_server_protocol::protocol::search::ContentSearchMatch as ContentSearchProtocolMatch;
use ash_app_server_protocol::protocol::search::ContentSearchMatchRange as ContentSearchProtocolMatchRange;
use ash_app_server_protocol::protocol::search::ContentSearchPatternKind;
use ash_app_server_protocol::protocol::search::ContentSearchReadParams;
use ash_app_server_protocol::protocol::search::ContentSearchReadResult;
use ash_app_server_protocol::protocol::search::ContentSearchStartParams;
use ash_app_server_protocol::protocol::search::ContentSearchStartResult;
use ash_app_server_protocol::protocol::search::FileFuzzyMatch;
use ash_app_server_protocol::protocol::search::FileFuzzyParams;
use ash_app_server_protocol::protocol::search::FileFuzzyResult;
use ash_app_server_protocol::protocol::search::FileGlobCancelParams;
use ash_app_server_protocol::protocol::search::FileGlobParams;
use ash_app_server_protocol::protocol::search::FileGlobResult;
use ash_app_server_protocol::protocol::search::FileGlobTarget;
use ash_async_utils::CancellationToken;
use ash_file_access::Permission;
use search::CaseSensitivity as ContentSearchCaseSensitivity;
use search::JobError as ContentSearchError;
use search::Owner as ContentSearchOwner;
use search::Page as ContentSearchPage;
use search::Pattern as ContentSearchPattern;
use search::Query as ContentSearchQuery;
use serde_json::Value;
use std::sync::OnceLock;

pub(super) type GlobSnapshot = OnceLock<CompletedGlob>;

#[derive(Debug)]
pub(super) struct CompletedGlob {
    authorization: ash_file_access::Authorization,
    query: search::GlobQuery,
    result: FileGlobResult,
}

/// Coordinates the existing owners needed by the search adapter.
/// This contract deliberately exposes no server object or unrestricted service registry.
pub(super) trait SearchRequestProcessorContext: Send + Sync {
    async fn content_search_service_for(
        &self,
        dir_id: Option<&str>,
    ) -> Result<std::sync::Arc<search::Jobs>, super::RpcError>;
    async fn content_search_service_for_session_directory(
        &self,
        selector: &ash_app_server_protocol::protocol::environment::SessionDirSelector,
    ) -> Result<std::sync::Arc<search::Jobs>, super::RpcError>;
    fn grep_index_context(
        &self,
    ) -> Result<(std::sync::Arc<search::Service>, ash_file_access::Dir), super::RpcError>;
    async fn session_dir_authorization(
        &self,
        session_id: &ash_protocol::SessionId,
        root: &std::path::Path,
        permission: ash_file_access::Permission,
    ) -> Result<ash_file_access::Authorization, super::RpcError>;
}

pub(super) struct SearchRequestProcessor<'ctx, C: SearchRequestProcessorContext + ?Sized> {
    context: &'ctx C,
    environment_runtime: &'ctx super::Arc<super::RwLock<super::EnvironmentRuntime>>,
    request_cancellations: &'ctx super::RequestCancellationRegistry,
    request_scheduler: &'ctx super::RequestScheduler,
}

impl<'ctx, C: SearchRequestProcessorContext + ?Sized> SearchRequestProcessor<'ctx, C> {
    pub(super) fn new(
        context: &'ctx C,
        environment_runtime: &'ctx super::Arc<super::RwLock<super::EnvironmentRuntime>>,
        request_cancellations: &'ctx super::RequestCancellationRegistry,
        request_scheduler: &'ctx super::RequestScheduler,
    ) -> Self {
        Self {
            context,
            environment_runtime,
            request_cancellations,
            request_scheduler,
        }
    }
}

impl<'ctx, C: SearchRequestProcessorContext + ?Sized> SearchRequestProcessor<'ctx, C> {
    pub(super) async fn file_fuzzy(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: FileFuzzyParams = decode(params)?;
        result(&self.file_fuzzy_query(params, cancellation).await?)
    }

    pub(super) async fn file_fuzzy_query(
        &self,
        params: FileFuzzyParams,
        cancellation: &CancellationToken,
    ) -> Result<FileFuzzyResult, RpcError> {
        let query = search::FuzzyQuery {
            query: params.query,
            filters: search::PathFilters {
                include_patterns: params.include_patterns.unwrap_or_default(),
                exclude_patterns: params.exclude_patterns.unwrap_or_default(),
            },
            max_results: params.max_results,
        };
        let found = self
            .with_file_search(params.target, |service, authorization| {
                service.fuzzy(authorization.dir(), &query, cancellation)
            })
            .await?;
        Ok(FileFuzzyResult {
            matches: found
                .matches
                .into_iter()
                .map(|matched| FileFuzzyMatch {
                    score: matched.score,
                    path: matched
                        .path
                        .components()
                        .map(|part| {
                            part.as_os_str()
                                .to_str()
                                .expect("fuzzy search returns UTF-8 paths")
                        })
                        .collect::<Vec<_>>()
                        .join("/"),
                })
                .collect(),
            total_matches: found.total_match_count,
            freshness: protocol_freshness(found.freshness),
        })
    }

    pub(super) async fn file_glob(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
        snapshot: Option<&GlobSnapshot>,
    ) -> Result<Value, RpcError> {
        let params: FileGlobParams = decode(params)?;
        let query = search::GlobQuery {
            scope: Default::default(),
            include_patterns: params.include_patterns,
            exclude_patterns: params.exclude_patterns,
            required_pattern: params.required_pattern,
            max_results: params.max_results,
        };
        let found = self
            .with_file_search(params.target, |service, authorization| {
                // Never wait on another operation's cancellation token. Concurrent
                // leaders may both scan, but queued readers only reuse a success.
                if let Some(done) = snapshot.and_then(OnceLock::get)
                    && done.authorization.same_grant(authorization)
                    && done.query == query
                    && !cancellation.is_cancelled()
                {
                    return Ok(done.result.clone());
                }
                let found = service.glob(authorization.dir(), &query, cancellation)?;
                let paths = found
                    .paths
                    .into_iter()
                    .map(|path| {
                        path.components()
                            .map(|part| {
                                part.as_os_str().to_str().expect("glob returns UTF-8 paths")
                            })
                            .collect::<Vec<_>>()
                            .join("/")
                    })
                    .collect();
                let result = FileGlobResult {
                    paths,
                    total_matches: found.total_matches,
                };
                if let Some(snapshot) = snapshot
                    && snapshot.get().is_none()
                {
                    let _ = snapshot.set(CompletedGlob {
                        authorization: authorization.clone(),
                        query,
                        result: result.clone(),
                    });
                }
                Ok(result)
            })
            .await?;
        result(&found)
    }

    async fn with_file_search<T>(
        &self,
        target: FileGlobTarget,
        run: impl FnOnce(&search::Service, &ash_file_access::Authorization) -> Result<T, search::Error>,
    ) -> Result<T, RpcError> {
        let (authorization, service) = match target {
            FileGlobTarget::Workspace { dir_id } => {
                let runtime = self
                    .environment_runtime
                    .read()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                let authorization = runtime
                    .dirs
                    .get(&dir_id)
                    .ok_or_else(|| RpcError::new(-32602, AppServerErrorName::InvalidParams))?
                    .grant
                    .authorize(Permission::SearchFiles)
                    .map_err(|_| RpcError::new(-32043, AppServerErrorName::PermissionRequired))?;
                (authorization, runtime.workspace.search.clone())
            }
            FileGlobTarget::Session { session_id, path } => {
                let authorization = self
                    .context
                    .session_dir_authorization(&session_id, &path, Permission::SearchFiles)
                    .await
                    .map_err(|error| {
                        if error.code == -32064 {
                            RpcError::new(-32043, AppServerErrorName::PermissionRequired)
                        } else {
                            error
                        }
                    })?;
                let runtime = self
                    .environment_runtime
                    .read()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                (authorization, runtime.workspace.search.clone())
            }
        };
        let service =
            service.ok_or_else(|| RpcError::new(-32050, AppServerErrorName::SearchUnavailable))?;
        // Directory replacement or revocation waits for the full authorized scan.
        crate::host_runtime::blocking(|| {
            authorization.execute(
                authorization.subject(),
                authorization.dir(),
                Permission::SearchFiles,
                || run(&service, &authorization),
            )
        })
        .map_err(|_| RpcError::new(-32043, AppServerErrorName::PermissionRequired))?
        .map_err(file_search_error)
    }

    pub(super) fn file_glob_cancel(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: FileGlobCancelParams = decode(params)?;
        if params.operation_id.is_empty() || params.operation_id.chars().count() > 128 {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        self.request_cancellations
            .cancel_operation(connection.connection_id, params.operation_id);
        self.request_scheduler.cancel_waiting_requests();
        result(&())
    }

    pub(super) fn grep_index_status(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let _: EmptyParams = decode(params)?;
        let (service, root) = self.context.grep_index_context()?;
        let snapshot = crate::host_runtime::blocking(|| service.index_status(&root, cancellation))
            .map_err(file_search_error)?;
        result(&grep_status(snapshot))
    }

    pub(super) fn grep_index_rebuild(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let _: EmptyParams = decode(params)?;
        let (service, root) = self.context.grep_index_context()?;
        let snapshot = crate::host_runtime::blocking(|| service.rebuild_index(&root, cancellation))
            .map_err(file_search_error)?;
        result(&grep_status(snapshot))
    }

    pub(super) async fn content_search_start(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ContentSearchStartParams = decode(params)?;
        let dir_id = params.dir_id.clone();
        let search = self
            .search_service_for_request(dir_id.as_deref(), params.session_directory.as_ref())
            .await?;
        let search_id = search
            .start(search_owner(connection), search_query(params))
            .map_err(search_error)?;
        result(&ContentSearchStartResult { search_id })
    }

    pub(super) async fn content_search_read(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ContentSearchReadParams = decode(params)?;
        let dir_id = params.dir_id;
        let search = self
            .search_service_for_request(dir_id.as_deref(), params.session_directory.as_ref())
            .await?;
        let search_id = params.search_id;
        let page = search
            .read(
                search_owner(connection),
                &search_id,
                params.after_match,
                params.max_matches,
            )
            .map_err(search_error)?;
        result(&search_page(search_id, page))
    }

    pub(super) async fn content_search_cancel(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ContentSearchCancelParams = decode(params)?;
        self.search_service_for_request(
            params.dir_id.as_deref(),
            params.session_directory.as_ref(),
        )
        .await?
        .cancel(search_owner(connection), &params.search_id)
        .map_err(search_error)?;
        result(&())
    }

    async fn search_service_for_request(
        &self,
        dir_id: Option<&str>,
        session_directory: Option<
            &ash_app_server_protocol::protocol::environment::SessionDirSelector,
        >,
    ) -> Result<std::sync::Arc<search::Jobs>, RpcError> {
        match (dir_id, session_directory) {
            (Some(_), Some(_)) => Err(RpcError::new(-32602, AppServerErrorName::InvalidParams)),
            (_, Some(selector)) => {
                self.context
                    .content_search_service_for_session_directory(selector)
                    .await
            }
            (_, None) => self.context.content_search_service_for(dir_id).await,
        }
    }
}

fn search_owner(connection: &ConnectionState) -> ContentSearchOwner {
    ContentSearchOwner::new(connection.connection_id)
}

fn search_query(params: ContentSearchStartParams) -> ContentSearchQuery {
    ContentSearchQuery {
        query: params.query,
        pattern: match params.pattern_kind {
            ContentSearchPatternKind::Literal => ContentSearchPattern::Literal,
            ContentSearchPatternKind::Regex => ContentSearchPattern::Regex,
        },
        case_sensitivity: match params.case_sensitivity {
            ContentSearchProtocolCaseSensitivity::Smart => ContentSearchCaseSensitivity::Smart,
            ContentSearchProtocolCaseSensitivity::Sensitive => {
                ContentSearchCaseSensitivity::Sensitive
            }
            ContentSearchProtocolCaseSensitivity::Insensitive => {
                ContentSearchCaseSensitivity::Insensitive
            }
        },
        include_patterns: params.include_patterns,
        exclude_patterns: params.exclude_patterns,
        max_results: params.max_results,
        scope: Default::default(),
        mode: match params.freshness.unwrap_or_default() {
            ContentSearchFreshness::Indexed => search::TextSearchMode::WaitForIndex,
            ContentSearchFreshness::Current => search::TextSearchMode::Current,
        },
    }
}

fn search_page(search_id: String, page: ContentSearchPage) -> ContentSearchReadResult {
    ContentSearchReadResult {
        search_id,
        matches: page
            .matches
            .into_iter()
            .map(|search_match| ContentSearchProtocolMatch {
                path: search_match.path,
                line_number: search_match.line_number,
                preview: search_match.content.clone(),
                ranges: search_match
                    .ranges
                    .into_iter()
                    .map(|range| ContentSearchProtocolMatchRange {
                        start: search_match.content[..range.start].encode_utf16().count(),
                        end: search_match.content[..range.end].encode_utf16().count(),
                    })
                    .collect(),
            })
            .collect(),
        next_match: page.next_match,
        completed: page.completed,
        limit_hit: page.limit_hit,
        error: page.error,
        index_stats: page.index_stats.map(|stats| ContentSearchIndexStats {
            query_plan: stats.query_plan,
            raw_candidates: stats.raw_candidates,
            candidates: stats.candidates,
            total_files: stats.total_files,
        }),
        freshness: page.freshness.map(protocol_freshness),
    }
}

fn search_error(error: ContentSearchError) -> RpcError {
    match error {
        ContentSearchError::InvalidInput => {
            RpcError::new(-32602, AppServerErrorName::InvalidParams)
        }
        ContentSearchError::NotFound => RpcError::new(-32051, AppServerErrorName::SearchNotFound),
        ContentSearchError::NotOwner => RpcError::new(-32052, AppServerErrorName::SearchNotOwner),
        ContentSearchError::Busy => RpcError::new(-32053, AppServerErrorName::SearchBusy),
        ContentSearchError::Unavailable => {
            RpcError::new(-32050, AppServerErrorName::SearchUnavailable)
        }
    }
}

#[cfg(test)]
#[path = "../search_operations_tests.rs"]
mod tests;

fn grep_status(
    status: search::IndexStatus,
) -> ash_app_server_protocol::protocol::search::GrepIndexStatusResult {
    ash_app_server_protocol::protocol::search::GrepIndexStatusResult {
        enabled: status.enabled,
        active: status.active,
        indexing: status.indexing,
        ready: status.ready,
        indexed_file_count: status.indexed_file_count,
        watcher_active: status.watcher_active,
    }
}

fn protocol_freshness(freshness: search::Freshness) -> ContentSearchFreshness {
    match freshness {
        search::Freshness::Indexed => ContentSearchFreshness::Indexed,
        search::Freshness::Current => ContentSearchFreshness::Current,
    }
}

fn file_search_error(error: search::Error) -> RpcError {
    match error {
        search::Error::InvalidInput(_) => RpcError::new(-32602, AppServerErrorName::InvalidParams),
        search::Error::Cancelled(_) => RpcError::new(-32800, AppServerErrorName::RequestCancelled),
        search::Error::Failed(_) => RpcError::new(-32050, AppServerErrorName::SearchUnavailable),
    }
}
