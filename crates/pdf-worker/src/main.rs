//! Native PDF rendering process. Document state and file authorization stay with the host.

mod annotations;
mod engine;
mod text_layer;

use std::ffi::OsStr;
use std::process::ExitCode;

fn run() -> Result<(), String> {
    if !std::env::args_os()
        .skip(1)
        .eq([OsStr::new(ash_pdf::worker_protocol::PROTOCOL_ARGUMENT)])
    {
        return Err("Unsupported PDF worker protocol".into());
    }
    process_hardening::initialize().map_err(|error| error.to_string())?;
    engine::serve()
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
