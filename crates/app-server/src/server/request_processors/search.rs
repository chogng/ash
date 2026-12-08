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
use grep::CaseSensitivity as ContentSearchCaseSensitivity;
use grep::JobError as ContentSearchError;
use grep::Owner as ContentSearchOwner;
use grep::Page as ContentSearchPage;
use grep::Pattern as ContentSearchPattern;
use grep::Query as ContentSearchQuery;
use serde_json::Value;

/// Coordinates the existing owners needed by the search adapter.
/// This contract deliberately exposes no server object or unrestricted service registry.
pub(super) trait SearchRequestProcessorContext: Send + Sync {
    fn content_search_service_for(
        &self,
        dir_id: Option<&str>,
    ) -> Result<std::sync::Arc<grep::Jobs>, super::RpcError>;
    fn content_search_service_for_session_directory(
        &self,
        selector: &ash_app_server_protocol::protocol::environment::SessionDirSelector,
    ) -> Result<std::sync::Arc<grep::Jobs>, super::RpcError>;
    fn grep_index_context(
        &self,
    ) -> Result<(std::sync::Arc<grep::Service>, ash_file_access::Dir), super::RpcError>;
    fn session_dir_authorization(
        &self,
        session_id: &ash_protocol::SessionId,
        root: &std::path::Path,
        permission: ash_file_access::Permission,
    ) -> Result<ash_file_access::Authorization, super::RpcError>;
}

pub(super) struct SearchRequestProcessor<'ctx, C: SearchRequestProcessorContext + ?Sized> {
    context: &'ctx C,
    environment_runtime: &'ctx super::Arc<super::RwLock<super::EnvironmentRuntime>>,
    file_search: &'ctx super::Arc<file_search::Service>,
    request_cancellations: &'ctx super::RequestCancellationRegistry,
    request_scheduler: &'ctx super::RequestScheduler,
}

impl<'ctx, C: SearchRequestProcessorContext + ?Sized> SearchRequestProcessor<'ctx, C> {
    pub(super) fn new(
        context: &'ctx C,
        environment_runtime: &'ctx super::Arc<super::RwLock<super::EnvironmentRuntime>>,
        file_search: &'ctx super::Arc<file_search::Service>,
        request_cancellations: &'ctx super::RequestCancellationRegistry,
        request_scheduler: &'ctx super::RequestScheduler,
    ) -> Self {
        Self {
            context,
            environment_runtime,
            file_search,
            request_cancellations,
            request_scheduler,
        }
    }
}

impl<'ctx, C: SearchRequestProcessorContext + ?Sized> SearchRequestProcessor<'ctx, C> {
    pub(super) fn file_fuzzy(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: FileFuzzyParams = decode(params)?;
        result(&self.file_fuzzy_query(params, cancellation)?)
    }

    pub(super) fn file_fuzzy_query(
        &self,
        params: FileFuzzyParams,
        cancellation: &CancellationToken,
    ) -> Result<FileFuzzyResult, RpcError> {
        if params.query.len() > 1024
            || params.query.contains('\0')
            || !(1..=5000).contains(&params.max_results)
        {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        let authorization = match params.target {
            FileGlobTarget::Workspace { dir_id } => self
                .environment_runtime
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .dirs
                .get(&dir_id)
                .map(|dir| &dir.grant)
                .ok_or_else(|| RpcError::new(-32602, AppServerErrorName::InvalidParams))?
                .authorize(Permission::SearchFiles)
                .map_err(|_| RpcError::new(-32043, AppServerErrorName::PermissionRequired))?,
            FileGlobTarget::Session { session_id, path } => self
                .context
                .session_dir_authorization(&session_id, &path, Permission::SearchFiles)
                .map_err(|error| {
                    if error.code == -32064 {
                        RpcError::new(-32043, AppServerErrorName::PermissionRequired)
                    } else {
                        error
                    }
                })?,
        };
        let grep = self
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .workspace
            .grep
            .clone();
        // Keep the directory grant alive through discovery and ranking, including index attachment.
        let (found, freshness) = authorization
            .execute(
                authorization.subject(),
                authorization.dir(),
                Permission::SearchFiles,
                || {
                    // An indexed finite ranking cannot be filtered afterwards without losing matches.
                    // Filtered requests scan the current authorized path set before ranking.
                    let indexed = match &grep {
                        Some(service)
                            if params.include_patterns.as_ref().is_none_or(Vec::is_empty)
                                && params.exclude_patterns.as_ref().is_none_or(Vec::is_empty) =>
                        {
                            service
                                .indexed_fuzzy(
                                    authorization.dir(),
                                    &params.query,
                                    params.max_results,
                                    cancellation,
                                )
                                .map_err(|error| match error {
                                    grep::Error::Cancelled(_) => {
                                        RpcError::new(-32800, AppServerErrorName::RequestCancelled)
                                    }
                                    grep::Error::InvalidInput(_) => {
                                        RpcError::new(-32602, AppServerErrorName::InvalidParams)
                                    }
                                    grep::Error::Failed(_) => {
                                        RpcError::new(-32050, AppServerErrorName::SearchUnavailable)
                                    }
                                })?
                        }
                        Some(_) | None => None,
                    };
                    match indexed {
                        Some(found) => Ok((
                            file_search::PathSearchSnapshot {
                                query: params.query.clone(),
                                matches: found
                                    .matches
                                    .into_iter()
                                    .map(|matched| file_search::PathMatch {
                                        score: matched.score,
                                        path: matched.path,
                                        indices: matched.indices,
                                    })
                                    .collect(),
                                total_match_count: found.total_match_count,
                                scanned_file_count: found.scanned_file_count,
                                scan_complete: true,
                                search_complete: true,
                                ..Default::default()
                            },
                            ContentSearchFreshness::Indexed,
                        )),
                        None => self
                            .file_search
                            .fuzzy_filtered(
                                authorization.dir().canonical_path().to_path_buf(),
                                &params.query,
                                params.max_results,
                                &file_search::PathFilters {
                                    include_patterns: params
                                        .include_patterns
                                        .clone()
                                        .unwrap_or_default(),
                                    exclude_patterns: params
                                        .exclude_patterns
                                        .clone()
                                        .unwrap_or_default(),
                                },
                                cancellation,
                            )
                            .map(|found| (found, ContentSearchFreshness::Current))
                            .map_err(file_glob_error),
                    }
                },
            )
            .map_err(|_| RpcError::new(-32043, AppServerErrorName::PermissionRequired))??;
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
            freshness,
        })
    }

    pub(super) fn file_glob(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: FileGlobParams = decode(params)?;
        let authorization = match params.target {
            FileGlobTarget::Workspace { dir_id } => {
                let runtime = self
                    .environment_runtime
                    .read()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                runtime
                    .dirs
                    .get(&dir_id)
                    .map(|dir| &dir.grant)
                    .ok_or_else(|| RpcError::new(-32602, AppServerErrorName::InvalidParams))?
                    .authorize(Permission::SearchFiles)
                    .map_err(|_| RpcError::new(-32043, AppServerErrorName::PermissionRequired))?
            }
            FileGlobTarget::Session { session_id, path } => self
                .context
                .session_dir_authorization(&session_id, &path, Permission::SearchFiles)
                .map_err(|error| {
                    if error.code == -32064 {
                        RpcError::new(-32043, AppServerErrorName::PermissionRequired)
                    } else {
                        error
                    }
                })?,
        };
        let query = file_search::GlobQuery {
            scope: Default::default(),
            include_patterns: params.include_patterns,
            exclude_patterns: params.exclude_patterns,
            required_pattern: params.required_pattern,
            max_results: params.max_results,
        };
        // Hold the grant lease for the scan; directory replacement/revocation waits for admitted I/O.
        let found = authorization
            .execute(
                authorization.subject(),
                authorization.dir(),
                Permission::SearchFiles,
                || {
                    self.file_search
                        .glob(authorization.dir(), &query, cancellation)
                },
            )
            .map_err(|_| RpcError::new(-32043, AppServerErrorName::PermissionRequired))?
            .map_err(file_glob_error)?;
        let paths = found
            .paths
            .into_iter()
            .map(|path| {
                path.components()
                    .map(|part| part.as_os_str().to_str().expect("glob returns UTF-8 paths"))
                    .collect::<Vec<_>>()
                    .join("/")
            })
            .collect();
        result(&FileGlobResult {
            paths,
            total_matches: found.total_matches,
        })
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

    pub(super) fn grep_index_status(&self, params: &Value) -> Result<Value, RpcError> {
        let _: EmptyParams = decode(params)?;
        let (service, root) = self.context.grep_index_context()?;
        let snapshot = service
            .index_status(&root, &ash_async_utils::CancellationSource::new().token())
            .map_err(|_| RpcError::new(-32050, AppServerErrorName::SearchUnavailable))?;
        result(&grep_status(snapshot))
    }

    pub(super) fn grep_index_rebuild(&self, params: &Value) -> Result<Value, RpcError> {
        let _: EmptyParams = decode(params)?;
        let (service, root) = self.context.grep_index_context()?;
        let snapshot = service
            .rebuild_index(&root, &ash_async_utils::CancellationSource::new().token())
            .map_err(|_| RpcError::new(-32050, AppServerErrorName::SearchUnavailable))?;
        result(&grep_status(snapshot))
    }

    pub(super) fn content_search_start(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ContentSearchStartParams = decode(params)?;
        let dir_id = params.dir_id.clone();
        let search =
            self.search_service_for_request(dir_id.as_deref(), params.session_directory.as_ref())?;
        let search_id = search
            .start(search_owner(connection), search_query(params))
            .map_err(search_error)?;
        result(&ContentSearchStartResult { search_id })
    }

    pub(super) fn content_search_read(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ContentSearchReadParams = decode(params)?;
        let dir_id = params.dir_id;
        let search =
            self.search_service_for_request(dir_id.as_deref(), params.session_directory.as_ref())?;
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

    pub(super) fn content_search_cancel(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ContentSearchCancelParams = decode(params)?;
        self.search_service_for_request(
            params.dir_id.as_deref(),
            params.session_directory.as_ref(),
        )?
        .cancel(search_owner(connection), &params.search_id)
        .map_err(search_error)?;
        result(&())
    }

    fn search_service_for_request(
        &self,
        dir_id: Option<&str>,
        session_directory: Option<
            &ash_app_server_protocol::protocol::environment::SessionDirSelector,
        >,
    ) -> Result<std::sync::Arc<grep::Jobs>, RpcError> {
        match (dir_id, session_directory) {
            (Some(_), Some(_)) => Err(RpcError::new(-32602, AppServerErrorName::InvalidParams)),
            (_, Some(selector)) => self
                .context
                .content_search_service_for_session_directory(selector),
            (_, None) => self.context.content_search_service_for(dir_id),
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
        freshness: match params.freshness.unwrap_or_default() {
            ContentSearchFreshness::Indexed => grep::Freshness::Indexed,
            ContentSearchFreshness::Current => grep::Freshness::Current,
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
        freshness: page.freshness.map(|freshness| match freshness {
            grep::Freshness::Indexed => ContentSearchFreshness::Indexed,
            grep::Freshness::Current => ContentSearchFreshness::Current,
        }),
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
    status: grep::IndexStatus,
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

fn file_glob_error(error: file_search::Error) -> RpcError {
    match error {
        file_search::Error::InvalidInput(_) => {
            RpcError::new(-32602, AppServerErrorName::InvalidParams)
        }
        file_search::Error::Cancelled(_) => {
            RpcError::new(-32800, AppServerErrorName::RequestCancelled)
        }
        file_search::Error::Failed(_) => {
            RpcError::new(-32050, AppServerErrorName::SearchUnavailable)
        }
    }
}
