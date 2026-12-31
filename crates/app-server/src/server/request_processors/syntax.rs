use super::ConnectionState;
use super::RpcError;
use super::decode;
use super::result;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::syntax::SyntaxAnalyzeParams;
use ash_app_server_protocol::protocol::syntax::SyntaxAnalyzeResult;
use ash_app_server_protocol::protocol::syntax::SyntaxBracketDto;
use ash_app_server_protocol::protocol::syntax::SyntaxCancelParams;
use ash_app_server_protocol::protocol::syntax::SyntaxCaptureDto;
use ash_app_server_protocol::protocol::syntax::SyntaxCloseParams;
use ash_app_server_protocol::protocol::syntax::SyntaxDiagnosticDto;
use ash_app_server_protocol::protocol::syntax::SyntaxDiagnosticKindDto;
use ash_app_server_protocol::protocol::syntax::SyntaxDiagnosticsSpliceDto;
use ash_app_server_protocol::protocol::syntax::SyntaxFactsDeltaDto;
use ash_app_server_protocol::protocol::syntax::SyntaxFoldingRangeDto;
use ash_app_server_protocol::protocol::syntax::SyntaxFoldsSpliceDto;
use ash_app_server_protocol::protocol::syntax::SyntaxLanguageDto;
use ash_app_server_protocol::protocol::syntax::SyntaxOpenParams;
use ash_app_server_protocol::protocol::syntax::SyntaxPositionDto;
use ash_app_server_protocol::protocol::syntax::SyntaxQueryKindDto;
use ash_app_server_protocol::protocol::syntax::SyntaxQueryParams;
use ash_app_server_protocol::protocol::syntax::SyntaxQueryResult;
use ash_app_server_protocol::protocol::syntax::SyntaxQueryTimingDto;
use ash_app_server_protocol::protocol::syntax::SyntaxRangeDto;
use ash_app_server_protocol::protocol::syntax::SyntaxRowDto;
use ash_app_server_protocol::protocol::syntax::SyntaxSelectionRangeDto;
use ash_app_server_protocol::protocol::syntax::SyntaxSelectionRangesParams;
use ash_app_server_protocol::protocol::syntax::SyntaxSelectionRangesResult;
use ash_app_server_protocol::protocol::syntax::SyntaxSymbolDto;
use ash_app_server_protocol::protocol::syntax::SyntaxSymbolKindDto;
use ash_app_server_protocol::protocol::syntax::SyntaxSymbolsSpliceDto;
use ash_app_server_protocol::protocol::syntax::SyntaxTokenDto;
use ash_app_server_protocol::protocol::syntax::SyntaxTokenKindDto;
use ash_app_server_protocol::protocol::syntax::SyntaxUpdateParams;
use ash_async_utils::CancellationToken;
use ash_syntax::DocumentRevision;
use ash_syntax::DocumentSymbolKind;
use ash_syntax::ScheduledSyntaxSession;
use ash_syntax::SyntaxDiagnosticKind;
use ash_syntax::SyntaxDocument;
use ash_syntax::SyntaxEdit;
use ash_syntax::SyntaxError;
use ash_syntax::SyntaxLanguage;
use ash_syntax::SyntaxRange;
use ash_syntax::SyntaxSession;
use ash_syntax::SyntaxSnapshot;
use ash_syntax::SyntaxTokenKind;
use ash_syntax::Utf16PositionIndex;
use serde_json::Value;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::MutexGuard;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::Ordering;
use std::time::Instant;

// The viewport never takes the structure lock. Both sessions initially
// share immutable Rope and Tree storage. A bounded journal lets structure
// catch up lazily without retaining an unbounded history during typing.
struct SyntaxHandle {
    viewport: Mutex<ScheduledSyntaxSession>,
    structure: Option<Mutex<ScheduledSyntaxSession>>,
    journal: Mutex<Option<EditJournal>>,
    revision: AtomicU64,
}

#[derive(Default)]
struct EditJournal {
    updates: Vec<(DocumentRevision, Vec<SyntaxEdit>)>,
    bytes: usize,
}

impl SyntaxHandle {
    fn new(session: SyntaxSession) -> Result<Arc<Self>, RpcError> {
        let shared = session.snapshot().is_none();
        let viewport = ScheduledSyntaxSession::new(session);
        let structure = if shared {
            Some(Mutex::new(viewport.fork_shared().map_err(syntax_error)?))
        } else {
            None
        };
        Ok(Arc::new(Self {
            revision: AtomicU64::new(viewport.revision().value()),
            viewport: Mutex::new(viewport),
            structure,
            journal: Mutex::new(Some(EditJournal::default())),
        }))
    }

    fn record(&self, revision: DocumentRevision, edits: Vec<SyntaxEdit>) -> Result<(), RpcError> {
        self.revision.store(revision.value(), Ordering::Release);
        if self.structure.is_some() {
            let mut pending = self.journal.lock().map_err(|_| internal_error())?;
            if let Some(journal) = pending.as_mut() {
                journal.bytes += edits
                    .iter()
                    .map(|e| std::mem::size_of::<SyntaxEdit>() + e.replacement().len())
                    .sum::<usize>();
                if journal.updates.len() >= 1024 || journal.bytes > 1024 * 1024 {
                    *pending = None;
                } else {
                    journal.updates.push((revision, edits));
                }
            }
        }
        Ok(())
    }

    fn for_query(
        &self,
        kind: SyntaxQueryKindDto,
        revision: u64,
    ) -> Result<MutexGuard<'_, ScheduledSyntaxSession>, RpcError> {
        if kind != SyntaxQueryKindDto::Facts {
            return self.viewport.lock().map_err(|_| internal_error());
        }
        let mut structure = self
            .structure
            .as_ref()
            .ok_or_else(invalid_params)?
            .lock()
            .map_err(|_| internal_error())?;
        // Hold the viewport only for the revision fence and the journal swap.
        // Replay edits, parse and build facts after releasing it.
        let (journal, replacement) = {
            let viewport = self.viewport.lock().map_err(|_| internal_error())?;
            validate_revision(&viewport, revision)?;
            let mut pending = self.journal.lock().map_err(|_| internal_error())?;
            let replacement = pending
                .is_none()
                .then(|| viewport.fork_shared())
                .transpose()
                .map_err(syntax_error)?;
            (pending.replace(EditJournal::default()), replacement)
        };
        if let Some(replacement) = replacement {
            // Releasing an old facts cache can be expensive too.
            *structure = replacement;
        }
        if let Some(journal) = journal {
            for (version, edits) in journal.updates {
                if let Err(error) = structure.update(version, &edits) {
                    *self.journal.lock().map_err(|_| internal_error())? = None;
                    return Err(syntax_error(error));
                }
            }
        }
        Ok(structure)
    }
}

/// Owns connection-scoped syntax documents; request cancellation shares the RPC registry.
pub(super) struct SyntaxRequestProcessor {
    syntax_documents: Mutex<std::collections::HashMap<(u64, String), Arc<SyntaxHandle>>>,
    request_scheduler: super::request_serialization::RequestScheduler,
    request_cancellations: super::request_serialization::RequestCancellationRegistry,
}

impl SyntaxRequestProcessor {
    pub(super) fn new(
        request_scheduler: super::request_serialization::RequestScheduler,
        request_cancellations: super::request_serialization::RequestCancellationRegistry,
    ) -> Self {
        Self {
            syntax_documents: Mutex::new(Default::default()),
            request_scheduler,
            request_cancellations,
        }
    }

    pub(super) fn connection_closed(&self, connection_id: u64) {
        if let Ok(mut documents) = self.syntax_documents.lock() {
            documents.retain(|(owner, _), _| *owner != connection_id);
        }
    }

    pub(super) fn syntax_open(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SyntaxOpenParams = decode(params)?;
        validate_document_id(&params.document_id)?;
        let session = SyntaxSession::open(
            syntax_language(params.language),
            DocumentRevision::new(params.revision),
            &params.text,
        )
        .map_err(syntax_error)?;
        self.syntax_documents
            .lock()
            .map_err(|_| internal_error())?
            .insert(
                (connection.connection_id, params.document_id),
                SyntaxHandle::new(session)?,
            );
        result(&())
    }

    /// Dedicated request workers perform CPU work, outside the renderer and async reactor.
    pub(super) fn syntax_open_shared(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SyntaxOpenParams = decode(params)?;
        validate_document_id(&params.document_id)?;
        let session = SyntaxSession::open_shared(
            syntax_language(params.language),
            DocumentRevision::new(params.revision),
            &params.text,
        )
        .map_err(syntax_error)?;
        self.syntax_documents
            .lock()
            .map_err(|_| internal_error())?
            .insert(
                (connection.connection_id, params.document_id),
                SyntaxHandle::new(session)?,
            );
        result(&())
    }

    pub(super) fn syntax_query_at(
        &self,
        connection: &ConnectionState,
        params: &Value,
        cancellation: &CancellationToken,
        timing: super::RequestTiming,
    ) -> Result<Value, RpcError> {
        let handler = Instant::now();
        let cpu_start = thread_cpu_time();
        let params: SyntaxQueryParams = decode(params)?;
        if params.tab_size == 0
            || params.tab_size > 1000
            || params.operation_id.is_empty()
            || params.operation_id.len() > 128
        {
            return Err(invalid_params());
        }
        cancellation
            .check()
            .map_err(|_| syntax_error(SyntaxError::ParseCancelled))?;
        let handle = self.syntax_document(connection, &params.document_id)?;
        let mut session = handle.for_query(params.kind, params.revision)?;
        validate_revision(&session, params.revision)?;
        let ranges = params
            .ranges
            .iter()
            .map(|range| {
                if range.start_line_index >= range.end_line_index
                    || range.end_line_index > session.line_count()
                {
                    Err(invalid_params())
                } else {
                    Ok(range.start_line_index..range.end_line_index)
                }
            })
            .collect::<Result<Vec<_>, _>>()?;
        let started;
        let cancelled = || {
            cancellation.is_cancelled()
                || handle.revision.load(Ordering::Acquire) != params.revision
        };
        let mut response = SyntaxQueryResult {
            revision: params.revision,
            highlight_base_revision: None,
            rows: Vec::new(),
            facts: None,
            brackets: Vec::new(),
            timing: None,
            parse_ms: 0.0,
            query_ms: 0.0,
            incremental: session.is_incremental(),
        };
        match params.kind {
            SyntaxQueryKindDto::Highlight => {
                if ranges.iter().map(std::ops::Range::len).sum::<usize>() > 10_000 {
                    return Err(invalid_params());
                }
                let document = session
                    .viewport_document(&cancelled)
                    .map_err(syntax_error)?;
                started = Instant::now();
                let highlights = document
                    .editor_viewport_since(
                        &ranges,
                        params.tab_size,
                        params.highlight_base_revision.map(DocumentRevision::new),
                        &cancelled,
                    )
                    .map_err(syntax_error)?;
                response.highlight_base_revision =
                    highlights.base_revision.map(DocumentRevision::value);
                response.rows = project_rows(highlights.rows);
                let range = |value: &SyntaxRange| SyntaxRangeDto {
                    start: SyntaxPositionDto {
                        line_index: value.start.row,
                        column_index: session.utf16_column(value.start),
                    },
                    end: SyntaxPositionDto {
                        line_index: value.end.row,
                        column_index: session.utf16_column(value.end),
                    },
                };
                response.brackets = highlights
                    .brackets
                    .into_iter()
                    .map(|bracket| SyntaxBracketDto {
                        range: range(&bracket.range),
                        opening: range(&bracket.opening),
                        closing: bracket.closing.as_ref().map(range),
                        text: bracket.text,
                        close_text: bracket.close_text,
                        level: bracket.level,
                        equal_level: bracket.equal_level,
                        min_indent: bracket.min_indent,
                    })
                    .collect();
            }
            SyntaxQueryKindDto::Facts => {
                session
                    .prepare_structure(&cancelled)
                    .map_err(syntax_error)?;
                started = Instant::now();
                let requested = params
                    .facts_revision
                    .map(DocumentRevision::new)
                    .zip(params.facts_tab_size);
                let update = session
                    .facts_delta(params.tab_size, requested, &cancelled)
                    .map_err(syntax_error)?;
                let delta = update.delta;
                response.facts = Some(SyntaxFactsDeltaDto {
                    base_revision: update.base_revision.map(DocumentRevision::value),
                    edits: update.edits,
                    symbols: SyntaxSymbolsSpliceDto {
                        start: delta.symbols.start,
                        delete_count: delta.symbols.delete_count,
                        items: delta
                            .symbols
                            .items
                            .into_iter()
                            .map(|symbol| {
                                (
                                    symbol.name,
                                    symbol_kind(symbol.kind),
                                    symbol.range,
                                    symbol.selection_range,
                                )
                            })
                            .collect(),
                    },
                    folds: SyntaxFoldsSpliceDto {
                        start: delta.folds.start,
                        delete_count: delta.folds.delete_count,
                        items: delta
                            .folds
                            .items
                            .into_iter()
                            .map(|fold| {
                                (
                                    fold.start_line_index,
                                    fold.end_line_index,
                                    fold.kind.map(str::to_owned),
                                )
                            })
                            .collect(),
                    },
                    diagnostics: SyntaxDiagnosticsSpliceDto {
                        start: delta.diagnostics.start,
                        delete_count: delta.diagnostics.delete_count,
                        items: delta
                            .diagnostics
                            .items
                            .into_iter()
                            .map(|diagnostic| {
                                (
                                    diagnostic.range,
                                    match diagnostic.kind {
                                        SyntaxDiagnosticKind::Error => {
                                            SyntaxDiagnosticKindDto::Error
                                        }
                                        SyntaxDiagnosticKind::Missing => {
                                            SyntaxDiagnosticKindDto::Missing
                                        }
                                    },
                                )
                            })
                            .collect(),
                    },
                });
            }
            SyntaxQueryKindDto::Preview => {
                let session = session.prepare(&cancelled).map_err(syntax_error)?;
                if session.snapshot().is_some() {
                    return Err(invalid_params());
                }
                started = Instant::now();
                let row = params.line_index.ok_or_else(invalid_params)?;
                if row >= session.document().line_count()
                    || params.lines.is_empty()
                    || params.lines.iter().any(|line| line.contains(['\r', '\n']))
                    || params.lines.iter().map(String::len).sum::<usize>() > 4_194_304
                {
                    return Err(invalid_params());
                }
                response.rows = project_rows(
                    session
                        .document()
                        .editor_preview(row, &params.lines, &cancelled)
                        .map_err(syntax_error)?,
                );
            }
        }
        if cancelled()
            || (params.kind == SyntaxQueryKindDto::Facts
                && !Arc::ptr_eq(
                    &handle,
                    &self.syntax_document(connection, &params.document_id)?,
                ))
        {
            return Err(syntax_error(SyntaxError::ParseCancelled));
        }
        response.parse_ms = session.take_parse_time().as_secs_f64() * 1000.0;
        let finished = Instant::now();
        response.query_ms = finished.duration_since(started).as_secs_f64() * 1000.0;
        let offset = |at: Instant| at.duration_since(timing.received).as_secs_f64() * 1000.0;
        response.timing = Some(SyntaxQueryTimingDto {
            admitted_ms: offset(timing.admitted),
            executing_ms: offset(timing.executing),
            handler_ms: offset(handler),
            prepared_ms: offset(started),
            finished_ms: offset(finished),
            thread_cpu_ms: cpu_start
                .zip(thread_cpu_time())
                .map(|(start, end)| end.saturating_sub(start).as_secs_f64() * 1000.0),
        });
        result(&response)
    }

    pub(super) fn syntax_cancel(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SyntaxCancelParams = decode(params)?;
        if params.operation_id.is_empty() || params.operation_id.len() > 128 {
            return Err(invalid_params());
        }
        self.request_cancellations
            .cancel_operation(connection.connection_id, params.operation_id);
        self.request_scheduler.cancel_waiting_requests();
        result(&())
    }

    pub(super) fn syntax_update(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SyntaxUpdateParams = decode(params)?;
        let handle = self.syntax_document(connection, &params.document_id)?;
        let mut session = handle.viewport.lock().map_err(|_| internal_error())?;
        if session.revision().value() != params.previous_revision
            || params.revision <= params.previous_revision
        {
            return Err(invalid_params());
        }
        let mut edits = Vec::with_capacity(params.edits.len());
        for edit in params.edits {
            let start = session
                .byte_offset_at_utf16_index(edit.start_offset)
                .ok_or_else(invalid_params)?;
            let end = session
                .byte_offset_at_utf16_index(edit.end_offset)
                .ok_or_else(invalid_params)?;
            edits.push(SyntaxEdit::replace(start..end, edit.text));
        }
        let revision = DocumentRevision::new(params.revision);
        let edits = session
            .update_recorded(revision, edits)
            .map_err(syntax_error)?;
        handle.record(revision, edits)?;
        result(&())
    }

    pub(super) fn syntax_analyze(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SyntaxAnalyzeParams = decode(params)?;
        let document = self.syntax_document(connection, &params.document_id)?;
        let mut document = document.viewport.lock().map_err(|_| internal_error())?;
        validate_revision(&document, params.revision)?;
        let document = document.prepare(&|| false).map_err(syntax_error)?;
        let Some(snapshot) = document.snapshot() else {
            return Err(invalid_params());
        };
        result(&project(document.document(), snapshot))
    }

    pub(super) fn syntax_selection_ranges(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SyntaxSelectionRangesParams = decode(params)?;
        let document = self.syntax_document(connection, &params.document_id)?;
        let mut document = document.viewport.lock().map_err(|_| internal_error())?;
        validate_revision(&document, params.revision)?;
        let document = document.prepare(&|| false).map_err(syntax_error)?;
        let mut ranges = Vec::new();
        for requested in params.ranges {
            let requested = byte_range_for_utf16(document.document(), requested)
                .ok_or_else(|| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
            ranges.extend(
                document
                    .document()
                    .selection_ranges(requested)
                    .map_err(syntax_error)?,
            );
        }
        ranges.sort_by_key(|selection| {
            (
                selection.range.bytes.start,
                std::cmp::Reverse(selection.range.bytes.end),
            )
        });
        ranges.dedup_by(|left, right| left.range.bytes == right.range.bytes);
        let positions = Utf16PositionIndex::for_selection_ranges(document.document(), &ranges);
        result(&SyntaxSelectionRangesResult {
            revision: params.revision,
            ranges: ranges
                .iter()
                .map(|selection| SyntaxSelectionRangeDto {
                    range: project_range(&positions, &selection.range),
                })
                .collect(),
        })
    }

    pub(super) fn syntax_close(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SyntaxCloseParams = decode(params)?;
        validate_document_id(&params.document_id)?;
        self.syntax_documents
            .lock()
            .map_err(|_| internal_error())?
            .remove(&(connection.connection_id, params.document_id));
        result(&())
    }

    /// Detach the immutable text under the revision fence. The language
    /// worker can flatten it without holding either parser's lock.
    pub(super) async fn resolve_language_text(
        &self,
        connection: &ConnectionState,
        params: &mut Value,
        cancellation: &CancellationToken,
    ) -> Result<(), RpcError> {
        let Some(id) = params.get("syntaxDocumentId") else {
            return Ok(());
        };
        let handle = self.syntax_document(connection, id.as_str().ok_or_else(invalid_params)?)?;
        let document = params
            .pointer_mut("/request/document")
            .ok_or_else(invalid_params)?;
        let revision = document["revision"].as_u64().ok_or_else(invalid_params)?;
        if handle.structure.is_none() || document["text"].as_str() != Some("") {
            return Err(invalid_params());
        }
        let token = cancellation.clone();
        let text = tokio::task::spawn_blocking(move || {
            let snapshot = {
                let viewport = handle.viewport.lock().map_err(|_| internal_error())?;
                if token.is_cancelled() || viewport.revision().value() != revision {
                    return Err(super::language_operations::language_error(
                        AppServerErrorName::RequestCancelled,
                    ));
                }
                viewport.text_snapshot()
            };
            if snapshot.len_bytes() > 10 * 1024 * 1024 {
                return Err(invalid_params());
            }
            Ok(snapshot.to_string())
        })
        .await
        .map_err(|_| internal_error())??;
        document["text"] = Value::String(text);
        Ok(())
    }

    fn syntax_document(
        &self,
        connection: &ConnectionState,
        document_id: &str,
    ) -> Result<Arc<SyntaxHandle>, RpcError> {
        validate_document_id(document_id)?;
        self.syntax_documents
            .lock()
            .map_err(|_| internal_error())?
            .get(&(connection.connection_id, document_id.to_owned()))
            .cloned()
            .ok_or_else(invalid_params)
    }
}

// The processor is synchronous. Both samples belong to the same worker.
fn thread_cpu_time() -> Option<std::time::Duration> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        let now = rustix::time::clock_gettime(rustix::time::ClockId::ThreadCPUTime);
        Some(std::time::Duration::new(
            now.tv_sec as u64,
            now.tv_nsec as u32,
        ))
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        None
    }
}

fn project_rows(rows: Vec<ash_syntax::EditorRow>) -> Vec<SyntaxRowDto> {
    rows.into_iter()
        .map(|row| SyntaxRowDto {
            row: row.row,
            tokens: row
                .tokens
                .into_iter()
                .map(|token| SyntaxCaptureDto {
                    language_id: token.language_id.map(str::to_owned),
                    stable_identifier: token.stable_identifier.then_some(true),
                    start: token.start,
                    end: token.end,
                    name: token.name,
                })
                .collect(),
        })
        .collect()
}

fn validate_revision(document: &ScheduledSyntaxSession, revision: u64) -> Result<(), RpcError> {
    if document.revision().value() != revision {
        return Err(invalid_params());
    }
    Ok(())
}

fn invalid_params() -> RpcError {
    RpcError::new(-32602, AppServerErrorName::InvalidParams)
}

fn validate_document_id(document_id: &str) -> Result<(), RpcError> {
    if document_id.is_empty() || document_id.len() > 128 {
        return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
    }
    Ok(())
}

fn internal_error() -> RpcError {
    RpcError::new(-32603, AppServerErrorName::InternalError)
}

include!("../syntax_language.generated.rs");

fn project(document: &SyntaxDocument, snapshot: &SyntaxSnapshot) -> SyntaxAnalyzeResult {
    let positions = Utf16PositionIndex::for_snapshot(document, snapshot);
    SyntaxAnalyzeResult {
        revision: snapshot.revision().value(),
        has_errors: snapshot.has_errors(),
        tokens: snapshot
            .tokens()
            .iter()
            .map(|token| SyntaxTokenDto {
                range: project_range(&positions, &token.range),
                kind: token_kind(token.kind),
            })
            .collect(),
        folding_ranges: snapshot
            .folding_ranges()
            .iter()
            .map(|fold| SyntaxFoldingRangeDto {
                range: project_range(&positions, &fold.range),
            })
            .collect(),
        symbols: snapshot
            .symbols()
            .iter()
            .map(|symbol| SyntaxSymbolDto {
                name: symbol.name.clone(),
                kind: symbol_kind(symbol.kind),
                range: project_range(&positions, &symbol.range),
                selection_range: project_range(&positions, &symbol.selection_range),
            })
            .collect(),
        diagnostics: snapshot
            .diagnostics()
            .iter()
            .map(|diagnostic| SyntaxDiagnosticDto {
                range: project_range(&positions, &diagnostic.range),
                kind: diagnostic_kind(diagnostic.kind),
            })
            .collect(),
    }
}

fn token_kind(kind: SyntaxTokenKind) -> SyntaxTokenKindDto {
    match kind {
        SyntaxTokenKind::Attribute => SyntaxTokenKindDto::Attribute,
        SyntaxTokenKind::Comment => SyntaxTokenKindDto::Comment,
        SyntaxTokenKind::Constant => SyntaxTokenKindDto::Constant,
        SyntaxTokenKind::Constructor => SyntaxTokenKindDto::Constructor,
        SyntaxTokenKind::Embedded => SyntaxTokenKindDto::Embedded,
        SyntaxTokenKind::Function => SyntaxTokenKindDto::Function,
        SyntaxTokenKind::Keyword => SyntaxTokenKindDto::Keyword,
        SyntaxTokenKind::Label => SyntaxTokenKindDto::Label,
        SyntaxTokenKind::Module => SyntaxTokenKindDto::Module,
        SyntaxTokenKind::Number => SyntaxTokenKindDto::Number,
        SyntaxTokenKind::Operator => SyntaxTokenKindDto::Operator,
        SyntaxTokenKind::Property => SyntaxTokenKindDto::Property,
        SyntaxTokenKind::Punctuation => SyntaxTokenKindDto::Punctuation,
        SyntaxTokenKind::String => SyntaxTokenKindDto::String,
        SyntaxTokenKind::Type => SyntaxTokenKindDto::Type,
        SyntaxTokenKind::Variable => SyntaxTokenKindDto::Variable,
    }
}

fn symbol_kind(kind: DocumentSymbolKind) -> SyntaxSymbolKindDto {
    match kind {
        DocumentSymbolKind::Constant => SyntaxSymbolKindDto::Constant,
        DocumentSymbolKind::Enum => SyntaxSymbolKindDto::Enum,
        DocumentSymbolKind::Field => SyntaxSymbolKindDto::Field,
        DocumentSymbolKind::Function => SyntaxSymbolKindDto::Function,
        DocumentSymbolKind::Macro => SyntaxSymbolKindDto::Macro,
        DocumentSymbolKind::Method => SyntaxSymbolKindDto::Method,
        DocumentSymbolKind::Module => SyntaxSymbolKindDto::Module,
        DocumentSymbolKind::Static => SyntaxSymbolKindDto::Static,
        DocumentSymbolKind::Struct => SyntaxSymbolKindDto::Struct,
        DocumentSymbolKind::Trait => SyntaxSymbolKindDto::Trait,
        DocumentSymbolKind::Type => SyntaxSymbolKindDto::Type,
        DocumentSymbolKind::Variable => SyntaxSymbolKindDto::Variable,
    }
}

fn diagnostic_kind(kind: SyntaxDiagnosticKind) -> SyntaxDiagnosticKindDto {
    match kind {
        SyntaxDiagnosticKind::Error => SyntaxDiagnosticKindDto::Error,
        SyntaxDiagnosticKind::Missing => SyntaxDiagnosticKindDto::Missing,
    }
}

fn syntax_error(error: SyntaxError) -> RpcError {
    match error {
        SyntaxError::RequiresSharedSession | SyntaxError::DocumentTooLarge { .. } => {
            RpcError::new(-32602, AppServerErrorName::InvalidParams)
        }
        SyntaxError::NativeGrammarUnavailable { .. }
        | SyntaxError::Language { .. }
        | SyntaxError::Query { .. }
        | SyntaxError::ParseCancelled
        | SyntaxError::NonIncreasingRevision { .. }
        | SyntaxError::InvalidEditRange { .. }
        | SyntaxError::InvalidEditBoundary { .. }
        | SyntaxError::InvalidSelectionRange { .. }
        | SyntaxError::InvalidSelectionBoundary { .. }
        | SyntaxError::OverlappingEdits => {
            RpcError::new(-32071, AppServerErrorName::SyntaxAnalysisFailed)
        }
    }
}

fn project_range(positions: &Utf16PositionIndex, range: &SyntaxRange) -> SyntaxRangeDto {
    let position = |offset| {
        let position = positions.position(offset);
        SyntaxPositionDto {
            line_index: position.line_index,
            column_index: position.column_index,
        }
    };
    SyntaxRangeDto {
        start: position(range.bytes.start),
        end: position(range.bytes.end),
    }
}

fn byte_range_for_utf16(
    document: &SyntaxDocument,
    range: SyntaxRangeDto,
) -> Option<std::ops::Range<usize>> {
    let start = byte_offset_for_utf16(document, range.start)?;
    let end = byte_offset_for_utf16(document, range.end)?;
    (start <= end).then_some(start..end)
}

fn byte_offset_for_utf16(document: &SyntaxDocument, requested: SyntaxPositionDto) -> Option<usize> {
    document.byte_offset_at_utf16_position(ash_syntax::Utf16Position {
        line_index: requested.line_index,
        column_index: requested.column_index,
    })
}

#[cfg(test)]
#[path = "../syntax_operations_tests.rs"]
mod tests;
