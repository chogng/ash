//! Each activation owns its private jobs. The wire carries only bounded chunks,
//! content identities and opaque job IDs, never client-supplied file paths.
use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::io::Write;
use std::sync::Arc;
use std::sync::atomic::AtomicU32;
use std::sync::atomic::Ordering;
use std::time::Duration;
use std::time::Instant;

use anyhow::Context;
use anyhow::Result;
use anyhow::ensure;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use external_ext_sdk::CancellationToken;
use external_ext_sdk::Extension;
use external_ext_sdk::ExtensionContext;
use external_ext_sdk::ExtensionError;
use external_ext_sdk::HostErrorCode;
use serde::Deserialize;
use serde::Serialize;
use sha2::Digest;
use sha2::Sha256;
use tempfile::TempDir;
use tokio::sync::Mutex;
use tokio::sync::Notify;
use tokio::task::JoinHandle;
use uuid::Uuid;

use crate::render;
use crate::still;

#[derive(Clone, Copy, Eq, PartialEq)]
enum Capability {
    Motion,
    Still,
}

const CHUNK: usize = 256 * 1024;
// The owner polls while rendering. Reclaim abandoned jobs after a window crash.
const IDLE: Duration = Duration::from_secs(120);

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
enum Command {
    Begin,
    Append {
        job: String,
        name: String,
        offset: u64,
        size: u64,
        data: String,
    },
    Render {
        job: String,
    },
    Poll {
        job: String,
    },
    Read {
        job: String,
        offset: u64,
    },
    Release {
        job: String,
    },
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Reply {
    Started { job: String },
    Ok,
    Progress { progress: f64 },
    Output { size: u64 },
    Chunk { data: String },
    Failed { message: String },
}

struct Upload {
    name: String,
    file: File,
    size: u64,
    offset: u64,
    hash: Sha256,
}

enum Phase {
    Failed,
    Input(Option<Upload>),
    Rendering(JoinHandle<Result<()>>),
    Output {
        file: File,
        remaining: u64,
        size: u64,
    },
}

struct Job {
    updated: Instant,
    completion: Arc<Notify>,
    progress: Arc<AtomicU32>,
    phase: Phase,
    directory: Arc<TempDir>,
}

impl Drop for Job {
    fn drop(&mut self) {
        if let Phase::Rendering(task) = &self.phase {
            task.abort();
        }
    }
}

pub(super) fn digest(name: &str) -> bool {
    name.len() == 64
        && name
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

impl Job {
    fn append(&mut self, name: String, offset: u64, size: u64, data: &str) -> Result<Reply> {
        let Phase::Input(current) = &mut self.phase else {
            anyhow::bail!("Job already started")
        };
        ensure!(name == "scene" || digest(&name), "Invalid media identity");
        let bytes = STANDARD.decode(data)?;
        ensure!(
            !bytes.is_empty() && bytes.len() <= CHUNK,
            "Invalid media chunk"
        );
        if current.is_none() {
            ensure!(offset == 0, "Invalid initial offset");
            *current = Some(Upload {
                file: File::create_new(self.directory.path().join(&name))?,
                name: name.clone(),
                size,
                offset: 0,
                hash: Sha256::new(),
            });
        }
        let upload = current.as_mut().context("Missing media input")?;
        ensure!(
            name == upload.name
                && size == upload.size
                && offset == upload.offset
                && size - offset >= bytes.len() as u64,
            "Unexpected media offset"
        );
        upload.file.write_all(&bytes)?;
        upload.hash.update(&bytes);
        upload.offset += bytes.len() as u64;
        if upload.offset == size {
            let upload = current.take().context("Missing media input")?;
            if name != "scene" && format!("{:x}", upload.hash.finalize()) != name {
                drop(upload.file);
                std::fs::remove_file(self.directory.path().join(name))?;
                anyhow::bail!("Media digest mismatch");
            }
        }
        Ok(Reply::Ok)
    }

    async fn poll(&mut self) -> Result<Reply> {
        let Phase::Rendering(task) = &mut self.phase else {
            anyhow::bail!("Job is not rendering")
        };
        if !task.is_finished() {
            return Ok(Reply::Progress {
                progress: f64::from(self.progress.load(Ordering::Relaxed)) / 10000.,
            });
        }
        // A failed JoinHandle must never be polled a second time.
        let finished = task.await;
        self.phase = Phase::Failed;
        finished??;
        let file = File::open(self.directory.path().join("output"))?;
        let size = file.metadata()?.len();
        ensure!(size > 0, "Empty render result");
        self.phase = Phase::Output {
            file,
            size,
            remaining: size,
        };
        Ok(Reply::Output { size })
    }

    fn read(&mut self, offset: u64) -> Result<Reply> {
        let Phase::Output {
            file,
            size,
            remaining,
        } = &mut self.phase
        else {
            anyhow::bail!("No render output")
        };
        ensure!(
            *remaining > 0 && *size - *remaining == offset,
            "Invalid output offset"
        );
        let mut buffer = vec![0u8; (*remaining).min(CHUNK as u64) as usize];
        file.read_exact(&mut buffer)?;
        *remaining -= buffer.len() as u64;
        Ok(Reply::Chunk {
            data: STANDARD.encode(buffer),
        })
    }
}

#[derive(Default)]
struct Jobs(Mutex<HashMap<String, Job>>);

impl Jobs {
    async fn handle(&self, capability: Capability, request: Command) -> Result<Reply> {
        let mut jobs = self.0.lock().await;
        let id = match &request {
            Command::Begin => {
                ensure!(jobs.len() < 32, "Too many media jobs");
                let job = Uuid::new_v4().to_string();
                jobs.insert(
                    job.clone(),
                    Job {
                        updated: Instant::now(),
                        completion: Arc::default(),
                        progress: Arc::default(),
                        phase: Phase::Input(None),
                        directory: Arc::new(
                            tempfile::Builder::new().prefix("ash-media-").tempdir()?,
                        ),
                    },
                );
                return Ok(Reply::Started { job });
            }
            Command::Release { job } => {
                let removed = jobs.remove(job);
                drop(jobs);
                if let Some(mut removed) = removed
                    && let Phase::Rendering(task) = &mut removed.phase
                {
                    task.abort();
                    let _ = task.await;
                }
                return Ok(Reply::Ok);
            }
            Command::Append { job, .. }
            | Command::Render { job }
            | Command::Poll { job }
            | Command::Read { job, .. } => job.clone(),
        };
        // Let short stills finish during the first poll. Never hold the job
        // table across this wait. Other uploads and cancellation must proceed.
        if capability == Capability::Still
            && matches!(request, Command::Poll { .. })
            && let Some(job) = jobs.get(&id)
            && matches!(&job.phase, Phase::Rendering(task) if !task.is_finished())
        {
            let completion = Arc::clone(&job.completion);
            drop(jobs);
            let _ = tokio::time::timeout(Duration::from_millis(80), completion.notified()).await;
            jobs = self.0.lock().await;
        }
        let job = jobs.get_mut(&id).context("Export expired or stopped")?;
        job.updated = Instant::now();
        match request {
            Command::Append {
                name,
                offset,
                size,
                data,
                ..
            } => {
                if capability == Capability::Still {
                    let limit = if name == "scene" {
                        64 * 1024 * 1024
                    } else {
                        1024 * 1024 * 1024
                    };
                    ensure!((1..=limit).contains(&size), "Invalid still input size");
                }
                job.append(name, offset, size, &data)
            }
            Command::Render { .. } => {
                ensure!(
                    matches!(job.phase, Phase::Input(None)),
                    "Incomplete export input"
                );
                let dir = Arc::clone(&job.directory);
                let progress = Arc::clone(&job.progress);
                job.phase = Phase::Rendering(match capability {
                    Capability::Motion => tokio::spawn(render::run(dir, progress)),
                    Capability::Still => {
                        let completion = Arc::clone(&job.completion);
                        tokio::spawn(async move {
                            let result = still::run(dir, progress).await;
                            completion.notify_one();
                            result
                        })
                    }
                });
                Ok(Reply::Ok)
            }
            Command::Poll { .. } => job.poll().await,
            Command::Read { offset, .. } => job.read(offset),
            Command::Begin | Command::Release { .. } => unreachable!(),
        }
    }
}

pub struct MediaProcessing;

impl Extension for MediaProcessing {
    fn id(&self) -> &str {
        "ash.media-processing"
    }

    fn activate(&mut self, context: &mut ExtensionContext) -> Result<(), ExtensionError> {
        register(context, "media.motion.v1", Capability::Motion)?;
        register(context, "media.still.v1", Capability::Still)
    }
}

fn register(
    context: &mut ExtensionContext,
    channel: &'static str,
    capability: Capability,
) -> Result<(), ExtensionError> {
    let jobs = Arc::new(Jobs::default());
    let weak = Arc::downgrade(&jobs);
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(IDLE).await;
            let Some(jobs) = weak.upgrade() else { break };
            jobs.0
                .lock()
                .await
                .retain(|_, job| job.updated.elapsed() < IDLE);
        }
    });
    context.data_channels.register_async(
        channel,
        move |request: Command, token: CancellationToken| {
            let jobs = Arc::clone(&jobs);
            async move {
                token.check_cancelled()?;
                let allocating = matches!(request, Command::Begin);
                let polling = matches!(request, Command::Poll { .. });
                match jobs.handle(capability, request).await {
                    Ok(reply) => Ok(reply),
                    Err(_) if allocating => Err(ExtensionError::new(
                        HostErrorCode::Internal,
                        "Could not allocate a temporary media job",
                    )),
                    Err(error) if polling => Ok(Reply::Failed {
                        message: error.to_string(),
                    }),
                    Err(_) => Err(ExtensionError::new(
                        HostErrorCode::InvalidRequest,
                        if capability == Capability::Motion {
                            "Invalid Motion export request"
                        } else {
                            "Invalid still export request"
                        },
                    )),
                }
            }
        },
    )
}
