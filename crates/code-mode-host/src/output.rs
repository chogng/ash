use super::HostSession;
use ash_code_mode_protocol::CellOutcome;
use ash_code_mode_protocol::HostFrame;
use ash_code_mode_protocol::HostToClient;
use ash_code_mode_protocol::RuntimeResponse;
use ash_code_mode_protocol::WaitOutcome;
use ash_code_mode_protocol::write_frame;
use ash_code_mode_runtime::RuntimeError;
use std::io;
use std::io::BufWriter;
use std::sync::Arc;
use std::sync::Mutex;

pub(super) fn send(
    writer: &Mutex<BufWriter<io::Stdout>>,
    request_id: Option<u64>,
    message: HostToClient,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut writer = writer
        .lock()
        .map_err(|_| io::Error::other("Host output writer was poisoned"))?;
    write_frame(
        &mut *writer,
        &HostFrame {
            request_id,
            message,
        },
    )?;
    Ok(())
}

pub(super) fn send_wait_result(
    writer: &Mutex<BufWriter<io::Stdout>>,
    request_id: Option<u64>,
    session: &HostSession,
    result: Result<WaitOutcome, RuntimeError>,
) -> Result<(), Box<dyn std::error::Error>> {
    // Acquire the transport before taking a snapshot. Concurrent observations must
    // not publish an older snapshot after a newer one or interleave result frames.
    let mut writer = writer
        .lock()
        .map_err(|_| io::Error::other("Host output writer was poisoned"))?;
    let message = match result {
        Ok(WaitOutcome::LiveCell { response }) => {
            let values = match session.runtime.store_snapshot() {
                Ok(values) => values,
                Err(error) => {
                    write_frame(
                        &mut *writer,
                        &HostFrame {
                            request_id,
                            message: HostToClient::Error {
                                message: error.to_string(),
                            },
                        },
                    )?;
                    return Ok(());
                }
            };
            let terminal = match &response {
                RuntimeResponse::Result {
                    cell_id,
                    error_text,
                    ..
                } => Some((
                    cell_id.clone(),
                    if error_text.is_some() {
                        CellOutcome::Failed
                    } else {
                        CellOutcome::Completed
                    },
                )),
                RuntimeResponse::Terminated { cell_id, .. } => {
                    Some((cell_id.clone(), CellOutcome::Terminated))
                }
                RuntimeResponse::Unknown { cell_id, .. } => {
                    Some((cell_id.clone(), CellOutcome::Unknown))
                }
                RuntimeResponse::Running { .. } | RuntimeResponse::Yielded { .. } => None,
            };
            let current = Arc::downgrade(&values);
            let mut published = session
                .published
                .lock()
                .map_err(|_| io::Error::other("Host snapshot publication was poisoned"))?;
            if !published.ptr_eq(&current) {
                write_frame(
                    &mut *writer,
                    &HostFrame {
                        request_id: None,
                        message: HostToClient::StoreSnapshot {
                            session_id: session.runtime.session_id().clone(),
                            values: (*values).clone(),
                        },
                    },
                )?;
                *published = current;
            }
            drop(published);
            write_frame(
                &mut *writer,
                &HostFrame {
                    request_id,
                    message: HostToClient::Response { response },
                },
            )?;
            if let Some((cell_id, outcome)) = terminal {
                write_frame(
                    &mut *writer,
                    &HostFrame {
                        request_id: None,
                        message: HostToClient::CellClosed { cell_id, outcome },
                    },
                )?;
            }
            return Ok(());
        }
        Ok(WaitOutcome::MissingCell { cell_id }) => HostToClient::MissingCell { cell_id },
        Err(error) => HostToClient::Error {
            message: error.to_string(),
        },
    };
    write_frame(
        &mut *writer,
        &HostFrame {
            request_id,
            message,
        },
    )?;
    Ok(())
}
