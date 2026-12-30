//! A bounded, process-isolated native document pool. Idle helpers are evictable;
//! the owning document's disk snapshot remains authoritative after eviction or failure.
use crate::PdfError;
use crate::worker_protocol::EngineRequest;
use crate::worker_protocol::EngineResult;
use crate::worker_protocol::PROTOCOL_ARGUMENT;
use serde::Deserialize;
use std::fs::File;
use std::fs::OpenOptions;
use std::io::BufRead;
use std::io::Read;
use std::io::Write;
use std::path::Path;
use std::path::PathBuf;
use std::process::Child;
use std::process::ChildStdin;
use std::process::Command;
use std::process::Stdio;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::Weak;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::time::Duration;
use std::time::Instant;
use sysinfo::Pid;
use sysinfo::ProcessRefreshKind;
use sysinfo::ProcessesToUpdate;
use sysinfo::System;

pub(super) type Handle = Arc<Mutex<Option<Worker>>>;
static WORKERS: Mutex<Vec<Weak<Mutex<Option<Worker>>>>> = Mutex::new(Vec::new());
static ACTIVE: AtomicUsize = AtomicUsize::new(0);
const MAX_RETAINED_WORKER_BYTES: u64 = 96 * 1024 * 1024;
const SEARCH_MEMORY_PROBE_INTERVAL: Duration = Duration::from_millis(200);

pub(super) fn handle() -> Result<Handle, PdfError> {
    let handle = Arc::new(Mutex::new(None));
    let mut workers = WORKERS.lock().map_err(failed)?;
    workers.retain(|worker| worker.strong_count() > 0);
    workers.push(Arc::downgrade(&handle));
    Ok(handle)
}

pub(super) fn run(
    handle: &Handle,
    bundled_executable: &Path,
    development_runtime: Option<&Path>,
    request: &EngineRequest,
    cancelled: &dyn Fn() -> bool,
) -> Result<EngineResult, PdfError> {
    if cancelled() {
        return Err(PdfError::Cancelled);
    }
    let mut worker = handle.lock().map_err(failed)?;
    let replacement = development_runtime.and_then(select_development_worker);
    let executable = replacement
        .as_ref()
        .map_or(bundled_executable, |worker| worker.executable.as_path());
    // The document lock lets an in-flight operation finish on the version it began with.
    if worker
        .as_ref()
        .is_some_and(|running| running.executable != executable)
    {
        worker.take();
    }
    if worker.is_none() {
        // Spawn and eviction share one gate. An operation holds its own handle lock,
        // so eviction can only touch idle native documents, never an in-flight edit.
        let mut workers = WORKERS.lock().map_err(failed)?;
        workers.retain(|worker| worker.strong_count() > 0);
        if ACTIVE.load(Ordering::Acquire) >= 2 {
            for candidate in workers.iter().filter_map(Weak::upgrade) {
                if let Ok(mut idle) = candidate.try_lock() {
                    if idle.take().is_some() {
                        break;
                    }
                }
            }
        }
        if ACTIVE.load(Ordering::Acquire) >= 2 {
            return Err(PdfError::Capacity);
        }
        let executable = executable.to_owned();
        *worker = Some(Worker::spawn(
            executable,
            replacement.map(|worker| worker.lease),
        )?);
    }
    let active = worker.as_mut().ok_or(PdfError::Capacity)?;
    let result = active.request(request, cancelled);
    // Decoding a scan can leave PDFium and its allocator holding a large arena.
    // Cached page artifacts and the private source outlive the native worker.
    let release = match &result {
        Err(_) => true,
        Ok(reply) => {
            request.operation.modifies_document() || active.exceeds_retention_budget(reply)
        }
    };
    if release {
        worker.take();
    }
    result
}

struct DevelopmentWorker {
    executable: PathBuf,
    lease: File,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GenerationPointer {
    version: u32,
    runtime: String,
}

#[derive(Deserialize)]
struct WorkerGeneration {
    base_runtime: String,
}

fn select_development_worker(runtime: &Path) -> Option<DevelopmentWorker> {
    let base = runtime.file_name()?.to_str()?;
    let generations = runtime.parent()?;
    if generations.file_name()? != "generations" || !is_generation_id(base) {
        return None;
    }
    let store = generations.parent()?.join("pdf-worker");
    let publication = OpenOptions::new()
        .read(true)
        .write(true)
        .open(store.join("publish.lock"))
        .ok()?;
    // Use the same publication and lease locks as the development store's collector.
    publication.lock_shared().ok()?;
    let pointer: GenerationPointer = read_generation(&store.join("current.json"))?;
    let digest = pointer.runtime.strip_prefix("generations/")?;
    if pointer.version != 3 || !is_generation_id(digest) {
        return None;
    }
    let root = store.join(pointer.runtime);
    let generation: WorkerGeneration = read_generation(&root.join("ash-development.json"))?;
    if generation.base_runtime != base {
        return None;
    }
    let executable = root.join("bin").join(crate::worker_protocol::EXECUTABLE);
    if !executable.symlink_metadata().ok()?.is_file() {
        return None;
    }
    let lease = OpenOptions::new()
        .read(true)
        .write(true)
        .open(root.join(".lease"))
        .ok()?;
    lease.lock_shared().ok()?;
    Some(DevelopmentWorker { executable, lease })
}

fn is_generation_id(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn read_generation<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    let mut bytes = Vec::new();
    File::open(path)
        .ok()?
        .take(4097)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > 4096 {
        return None;
    }
    serde_json::from_slice(&bytes).ok()
}

pub(super) fn release(handle: &Handle) {
    if let Ok(mut worker) = handle.lock() {
        worker.take();
    }
}

pub(super) struct Worker {
    executable: PathBuf,
    _lease: Option<File>,
    child: Child,
    input: ChildStdin,
    replies: mpsc::Receiver<Result<EngineResult, String>>,
    reader: Option<std::thread::JoinHandle<()>>,
    last_memory_probe: Option<Instant>,
}

fn needs_memory_probe(result: &EngineResult, elapsed: Option<Duration>) -> bool {
    // On Windows even one PID lookup takes a system-wide process snapshot.
    // Coalesce only intermediate text batches. The final batch, outlines and
    // all image operations still check the retention budget before returning.
    !matches!(result, EngineResult::Search(batch) if batch.next.is_some())
        || elapsed.is_none_or(|age| age >= SEARCH_MEMORY_PROBE_INTERVAL)
}

impl Worker {
    fn exceeds_retention_budget(&mut self, result: &EngineResult) -> bool {
        if !needs_memory_probe(result, self.last_memory_probe.map(|probe| probe.elapsed())) {
            return false;
        }
        let pid = Pid::from_u32(self.child.id());
        let mut system = System::new();
        system.refresh_processes_specifics(
            ProcessesToUpdate::Some(&[pid]),
            true,
            ProcessRefreshKind::nothing().with_memory(),
        );
        self.last_memory_probe = Some(Instant::now());
        system
            .process(pid)
            .is_some_and(|process| process.memory() > MAX_RETAINED_WORKER_BYTES)
    }

    fn spawn(executable: PathBuf, lease: Option<File>) -> Result<Self, PdfError> {
        let mut command = Command::new(&executable);
        command
            .arg(PROTOCOL_ARGUMENT)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        // Return large raster buffers once PDFium and the encoder release them.
        #[cfg(target_os = "macos")]
        command.env("MallocLargeCache", "0");
        let mut child = command.spawn().map_err(failed)?;
        let input = child.stdin.take().expect("piped stdin");
        let stdout = child.stdout.take().expect("piped stdout");
        let (sender, replies) = mpsc::sync_channel(1);
        let reader = std::thread::spawn(move || {
            use std::io::Read;
            let mut input = std::io::BufReader::new(stdout);
            loop {
                let mut bytes = Vec::new();
                let result = input
                    .by_ref()
                    .take(4 * 1024 * 1024)
                    .read_until(b'\n', &mut bytes);
                if !matches!(result, Ok(length) if length > 0) {
                    break;
                }
                let result = if bytes.last() == Some(&b'\n') {
                    serde_json::from_slice::<Result<EngineResult, String>>(&bytes)
                        .unwrap_or_else(|error| Err(error.to_string()))
                } else {
                    Err("PDF worker reply exceeds output budget".into())
                };
                if sender.send(result).is_err() {
                    break;
                }
            }
        });
        ACTIVE.fetch_add(1, Ordering::AcqRel);
        Ok(Self {
            executable,
            _lease: lease,
            child,
            input,
            replies,
            reader: Some(reader),
            last_memory_probe: None,
        })
    }

    fn request(
        &mut self,
        request: &EngineRequest,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<EngineResult, PdfError> {
        let mut bytes = serde_json::to_vec(request).map_err(failed)?;
        bytes.push(b'\n');
        if bytes.len() > 64 * 1024 {
            return Err(PdfError::Invalid);
        }
        self.input.write_all(&bytes).map_err(failed)?;
        self.input.flush().map_err(failed)?;
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            if cancelled() {
                return Err(PdfError::Cancelled);
            }
            if Instant::now() >= deadline {
                return Err(PdfError::Failed("PDF operation timed out".into()));
            }
            match self.replies.recv_timeout(Duration::from_millis(10)) {
                Ok(result) => return result.map_err(PdfError::Failed),
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err(PdfError::Failed("Could not process this PDF".into()));
                }
            }
        }
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
        ACTIVE.fetch_sub(1, Ordering::AcqRel);
    }
}

fn failed(error: impl std::fmt::Display) -> PdfError {
    PdfError::Failed(error.to_string())
}

#[cfg(test)]
#[path = "worker_tests.rs"]
mod tests;
