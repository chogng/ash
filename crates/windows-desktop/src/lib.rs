//! A closed Windows document interface. No plugin code is loaded here.
//! The broker chooses the window before the native bridge starts; the plugin
//! stays on its private desktop and receives neither HWNDs nor COM pointers.
#![cfg(windows)]

mod automation;
mod document;
mod excel;
mod identity;
mod picture;
mod powerpoint;
mod process;
mod window;
mod word;

use anyhow::Context;
use anyhow::Result;
use anyhow::ensure;
use ash_utils_process::JobObject;
pub use picture::RequestFiles;
use process::Child;
use serde::Deserialize;
use serde::Serialize;
use serde_json::Value;
use serde_json::json;
use std::io;
use std::io::BufRead;
use std::io::Read;
use std::io::Write;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use windows::Win32::Foundation::HWND;

pub const ROLE: &str = "--ash-desktop-bridge";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    publisher_name: String,
    product_name: String,
    binary_name: String,
    window_class: String,
    interface: Interface,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Interface {
    WordDocumentV1,
    ExcelWorkbookV1,
    PowerPointPresentationV1,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Start {
    interface: Interface,
    packet: Option<Vec<u8>>,
}

pub struct Worker {
    pub process: Child,
    job: JobObject,
    image: Option<Arc<identity::Image>>,
    view: isize,
}

impl Worker {
    pub fn check_target(&self) -> Result<()> {
        if let Some(image) = &self.image {
            ensure!(
                image.running() && window::owned(HWND(self.view as _), image.pid),
                "expired desktop view"
            );
        }
        Ok(())
    }

    // Only the host can send this first frame. Do not return the pipes to
    // the caller until the restricted process has imported the reference.
    fn initialize(&mut self, interface: Interface) -> Result<()> {
        let image = self.image.clone();
        let view = self.view;
        let mut input = self.process.stdin.take().context("missing bridge input")?;
        let mut output = self
            .process
            .stdout
            .take()
            .context("missing bridge output")?;
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        std::thread::Builder::new()
            .name("desktop-attach".into())
            .spawn(move || {
                let mut transmit = |packet| -> Result<()> {
                    writeln!(
                        input,
                        "{}",
                        serde_json::to_string(&Start { interface, packet })?
                    )?;
                    let mut ack = [0u8; 1];
                    output.read_exact(&mut ack)?;
                    ensure!(ack == [1], "invalid desktop acknowledgement");
                    Ok(())
                };
                let result = match image {
                    Some(image) if image.running() => {
                        automation::with_view(HWND(view as _), image.pid, |bytes| {
                            transmit(Some(bytes))
                        })
                    }
                    Some(_) => Err(anyhow::anyhow!("desktop process closed")),
                    None => transmit(None),
                };
                let _ = tx.send(result.map(|()| (input, output)));
            })?;
        let (input, output) = rx.recv_timeout(Duration::from_secs(10))??;
        self.process.stdin = Some(input);
        self.process.stdout = Some(output);
        self.check_target()
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        if !self.process.finish() {
            let _ = self.job.terminate();
            self.process.wait();
        }
    }
}

impl Target {
    pub fn installed(&self) -> bool {
        self.registered().is_ok()
    }

    pub fn start(&self, host: &Path) -> Result<Worker> {
        self.attach(host, None)
    }

    /// Isolate a disposable test instance from any other running workbooks.
    /// The image, session, native view and bridge checks still run.
    #[cfg(feature = "test-support")]
    pub fn start_fixture(&self, host: &Path, pid: u32) -> Result<Worker> {
        self.attach(host, Some(pid))
    }

    fn attach(&self, host: &Path, fixture: Option<u32>) -> Result<Worker> {
        let image = self.resolve(fixture)?.map(Arc::new);
        let view = match &image {
            Some(i) => window::locate(i.pid, &self.window_class)?.0 as isize,
            None => 0,
        };
        let job = JobObject::create()?;
        window::confine(&job)?;
        let process = process::spawn(&job, host, ROLE)?;
        let mut worker = Worker {
            process,
            job,
            image,
            view,
        };
        worker.initialize(self.interface)?;
        Ok(worker)
    }
}

fn read(input: &mut impl BufRead) -> Result<Option<String>> {
    let mut line = String::new();
    if input.take(10 * 1024 * 1024).read_line(&mut line)? == 0 {
        return Ok(None);
    }
    ensure!(line.ends_with('\n'), "invalid bridge message");
    Ok(Some(line))
}

pub fn run() -> Result<()> {
    window::check_job()?;
    process::check_token()?;
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    let init: Start = serde_json::from_str(
        &read(&mut input)?.ok_or_else(|| anyhow::anyhow!("missing bridge handshake"))?,
    )?;
    let _apartment = automation::Apartment::bridge()?;
    let app = init
        .packet
        .as_deref()
        .map(automation::application)
        .transpose()?;
    output.write_all(&[1])?;
    output.flush()?;
    match init.interface {
        Interface::WordDocumentV1 => serve::<word::Word>(app, &mut input, &mut output),
        Interface::ExcelWorkbookV1 => serve::<excel::Excel>(app, &mut input, &mut output),
        Interface::PowerPointPresentationV1 => {
            serve::<powerpoint::PowerPoint>(app, &mut input, &mut output)
        }
    }
}

fn serve<D: document::OfficeDocument>(
    app: Option<automation::Object>,
    input: &mut impl BufRead,
    output: &mut impl Write,
) -> Result<()> {
    let mut document = document::Session::<D>::new(app);
    while let Some(line) = read(input)? {
        let message: Value = serde_json::from_str(&line)?;
        let result = document
            .request(&message)
            .unwrap_or_else(|_| json!({"kind":"unavailable"}));
        writeln!(output, "{result}")?;
    }
    Ok(())
}
