use crate::AppServerRequestHandle;
use ash_app_server_protocol::protocol::memory_diagnostics::MemoryDiagnosticsSessionParams;
use ash_memory_diagnostics::MemoryEvidence;
use ash_memory_diagnostics::MemoryMetric;
use ash_memory_diagnostics::MemoryProduct;
use ash_memory_diagnostics::MemoryReport;
use ash_memory_diagnostics::MemoryRole;
use ash_memory_diagnostics::MemoryStart;
use ash_memory_diagnostics::MemoryStatus;
use ash_memory_diagnostics::ProcessResourceMetrics;
use ash_memory_diagnostics::ProcessResourceTargets;
use ash_memory_diagnostics::ProcessResourcesSampler;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

/// Runs only the client-host evidence collector; the server owns recording and analysis.
pub struct MemoryRecording {
    id: String,
    control: CancellationToken,
    report: Arc<Mutex<Result<MemoryReport, String>>>,
    worker: Option<JoinHandle<()>>,
}

impl MemoryRecording {
    /// Starts an evidence collector on the host runtime.
    pub async fn start(
        mut client: AppServerRequestHandle,
        product: MemoryProduct,
        request_id: String,
        metrics: impl Fn() -> Vec<MemoryMetric> + Send + 'static,
    ) -> Result<Self, String> {
        let report = client
            .start_memory_diagnostics(MemoryStart {
                request_id,
                product,
                duration_secs: 1800,
            })
            .await
            .map_err(|error| error.to_string())?;
        let id = report.session_id.clone();
        let control = CancellationToken::new();
        let snapshot = Arc::new(Mutex::new(Ok(report.clone())));
        let in_process = client.transport.in_process;
        let mut worker_client = client;
        let worker_control = control.clone();
        let worker_snapshot = Arc::clone(&snapshot);
        let worker_id = id.clone();
        let worker = tokio::spawn(async move {
            let role = match product {
                MemoryProduct::Tui => MemoryRole::Tui,
                MemoryProduct::RustGui => MemoryRole::RustGui,
                MemoryProduct::Electron | MemoryProduct::Browser => MemoryRole::Renderer,
            };
            let mut sampler = ProcessResourcesSampler::new(
                ProcessResourceTargets::Current,
                ProcessResourceMetrics::Memory,
                0,
            );
            let mut sequence = 0;
            let mut embedded_observations = None;
            loop {
                if worker_control.is_cancelled() {
                    break;
                }
                let current = worker_client
                    .read_memory_diagnostics(MemoryDiagnosticsSessionParams {
                        session_id: worker_id.clone(),
                    })
                    .await
                    .map_err(|error| error.to_string());
                if !current
                    .as_ref()
                    .is_ok_and(|report| report.status == MemoryStatus::Recording)
                {
                    *worker_snapshot.lock().unwrap() = current;
                    break;
                }
                let mut observations = if in_process {
                    embedded_observations
                        .get_or_insert_with(|| {
                            let mut observations = sampler.memory_observations(role);
                            for observation in &mut observations {
                                observation.metrics.clear();
                            }
                            observations
                        })
                        .clone()
                } else {
                    sampler.memory_observations(role)
                };
                if let Some(observation) = observations.first_mut() {
                    observation.metrics.extend(metrics());
                }
                sequence += 1;
                let result = async {
                    if !observations.is_empty() {
                        worker_client
                            .submit_memory_diagnostics(MemoryEvidence {
                                session_id: worker_id.clone(),
                                sequence,
                                observations,
                            })
                            .await?;
                    }
                    worker_client
                        .read_memory_diagnostics(MemoryDiagnosticsSessionParams {
                            session_id: worker_id.clone(),
                        })
                        .await
                }
                .await
                .map_err(|error| error.to_string());
                let finished = result
                    .as_ref()
                    .map_or(true, |report| report.status != MemoryStatus::Recording);
                *worker_snapshot.lock().unwrap() = result;
                if finished {
                    break;
                }
                tokio::select! {
                    _=worker_control.cancelled()=>break,
                    _=tokio::time::sleep(Duration::from_millis(u64::from(report.sample_interval_ms)))=>{},
                }
            }
            // Only the collector ends the backend recording, including on owner drop.
            let result = worker_client
                .stop_memory_diagnostics(MemoryDiagnosticsSessionParams {
                    session_id: worker_id,
                })
                .await
                .map_err(|error| error.to_string());
            let mut snapshot = worker_snapshot.lock().unwrap();
            if snapshot.is_ok() {
                *snapshot = result;
            }
        });
        Ok(Self {
            id,
            control,
            report: snapshot,
            worker: Some(worker),
        })
    }

    pub fn session_id(&self) -> &str {
        &self.id
    }

    pub fn report(&self) -> Result<MemoryReport, String> {
        self.report.lock().unwrap().clone()
    }

    pub fn status(&self) -> Result<MemoryStatus, String> {
        match &*self.report.lock().unwrap() {
            Ok(report) => Ok(report.status),
            Err(error) => Err(error.clone()),
        }
    }

    /// Waits for the final evidence submission and the server's report.
    pub async fn stop(&mut self) -> Result<MemoryReport, String> {
        self.control.cancel();
        if let Some(worker) = self.worker.as_mut() {
            worker.await.map_err(|error| error.to_string())?;
        }
        self.worker.take();
        self.report()
    }
}

impl Drop for MemoryRecording {
    fn drop(&mut self) {
        self.control.cancel();
    }
}
