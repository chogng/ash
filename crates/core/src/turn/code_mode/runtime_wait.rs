use crate::CoreError;
use ash_async_utils::CancellationToken;
use ash_code_mode::CodeModeSession;
use ash_code_mode_protocol::CellId;
use ash_code_mode_protocol::CodeModeLimits;
use ash_code_mode_protocol::RuntimeResponse;
use ash_code_mode_protocol::WaitOutcome;
use ash_code_mode_protocol::WaitRequest;
use std::time::Duration;
use std::time::Instant;

pub(super) fn runtime_error(error: ash_code_mode::RuntimeError) -> CoreError {
    CoreError::Execution(format!("Code Mode runtime error: {error}"))
}

fn cancellation_error(
    runtime: &CodeModeSession,
    cell_id: &CellId,
    cancellation: &CancellationToken,
) -> Result<(), CoreError> {
    if let Err(signal) = cancellation.check() {
        let _ = runtime.terminate(cell_id);
        return Err(CoreError::Cancelled(signal.reason().to_string()));
    }
    Ok(())
}

pub(super) fn cancellation_aware_terminate_or_wait(
    runtime: &CodeModeSession,
    cell_id: CellId,
    _: u64,
    max_output_tokens: Option<u32>,
    cancellation: &CancellationToken,
) -> Result<WaitOutcome, CoreError> {
    cancellation_error(runtime, &cell_id, cancellation)?;
    let mut outcome = runtime
        .wait(WaitRequest {
            cell_id,
            yield_time_ms: 0,
            max_output_tokens: None,
            terminate: true,
        })
        .map_err(runtime_error)?;
    if let WaitOutcome::LiveCell { response } = &mut outcome {
        ash_code_mode::limit_output(response, Some(max_output_tokens.unwrap_or(10_000)));
    }
    Ok(outcome)
}

pub(super) fn observe_runtime(
    runtime: &CodeModeSession,
    cell_id: CellId,
    yield_time_ms: u64,
    max_output_tokens: Option<u32>,
    cancellation: &CancellationToken,
) -> Result<WaitOutcome, CoreError> {
    let mut outcome = observe_unbounded(runtime, cell_id, yield_time_ms, cancellation)?;
    if let WaitOutcome::LiveCell { response } = &mut outcome {
        ash_code_mode::limit_output(response, Some(max_output_tokens.unwrap_or(10_000)));
    }
    Ok(outcome)
}

fn observe_unbounded(
    runtime: &CodeModeSession,
    cell_id: CellId,
    yield_time_ms: u64,
    cancellation: &CancellationToken,
) -> Result<WaitOutcome, CoreError> {
    let timeout_ms = yield_time_ms
        .min(CodeModeLimits::default().max_yield_time_ms)
        .max(1);
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut content_items = Vec::new();
    loop {
        cancellation_error(runtime, &cell_id, cancellation)?;
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Ok(WaitOutcome::LiveCell {
                response: RuntimeResponse::Running {
                    cell_id,
                    content_items,
                },
            });
        }
        let slice_ms = remaining.as_millis().min(100).max(1) as u64;
        let outcome = runtime
            .wait(WaitRequest {
                cell_id: cell_id.clone(),
                yield_time_ms: slice_ms,
                max_output_tokens: None,
                terminate: false,
            })
            .map_err(runtime_error)?;
        let WaitOutcome::LiveCell { response } = outcome else {
            return Ok(outcome);
        };
        cancellation_error(runtime, &cell_id, cancellation)?;
        match response {
            RuntimeResponse::Running {
                cell_id,
                content_items: new_items,
            } => {
                content_items.extend(new_items);
                if Instant::now() >= deadline {
                    return Ok(WaitOutcome::LiveCell {
                        response: RuntimeResponse::Running {
                            cell_id,
                            content_items,
                        },
                    });
                }
            }
            RuntimeResponse::Yielded {
                cell_id,
                content_items: new_items,
            } => {
                content_items.extend(new_items);
                return Ok(WaitOutcome::LiveCell {
                    response: RuntimeResponse::Yielded {
                        cell_id,
                        content_items,
                    },
                });
            }
            RuntimeResponse::Terminated {
                cell_id,
                content_items: new_items,
            } => {
                content_items.extend(new_items);
                return Ok(WaitOutcome::LiveCell {
                    response: RuntimeResponse::Terminated {
                        cell_id,
                        content_items,
                    },
                });
            }
            RuntimeResponse::Result {
                cell_id,
                content_items: new_items,
                error_text,
            } => {
                content_items.extend(new_items);
                return Ok(WaitOutcome::LiveCell {
                    response: RuntimeResponse::Result {
                        cell_id,
                        content_items,
                        error_text,
                    },
                });
            }
            RuntimeResponse::Unknown {
                cell_id,
                content_items: new_items,
                reason,
            } => {
                content_items.extend(new_items);
                return Ok(WaitOutcome::LiveCell {
                    response: RuntimeResponse::Unknown {
                        cell_id,
                        content_items,
                        reason,
                    },
                });
            }
        }
    }
}
