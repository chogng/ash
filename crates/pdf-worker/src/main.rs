//! Native PDF rendering process. Document state and file authorization stay with the host.

mod annotations;
mod engine;
mod text_layer;

use ash_pdf::worker_protocol::{FILE_TOOL_ARGUMENT, PROTOCOL_ARGUMENT};
use std::process::ExitCode;

fn run() -> Result<(), String> {
    let mut arguments = std::env::args_os().skip(1);
    let document_info = match arguments.next().as_deref().and_then(|arg| arg.to_str()) {
        Some(PROTOCOL_ARGUMENT) => true,
        Some(FILE_TOOL_ARGUMENT) => false,
        _ => return Err("Unsupported PDF worker protocol".into()),
    };
    if arguments.next().is_some() {
        return Err("Unsupported PDF worker protocol".into());
    }
    process_hardening::initialize().map_err(|error| error.to_string())?;
    engine::serve(document_info)
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("ash-pdf-worker: {error}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
#[path = "pdf_tests.rs"]
mod tests;
