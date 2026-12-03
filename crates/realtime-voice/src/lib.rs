//! Device-local dictation sessions. The product host owns connection identity and delivery;
//! this crate owns microphone exclusivity, recognition, and session teardown.

mod audio_input;
#[cfg(feature = "cloud")]
mod cloud;
mod local;
mod model_package;
mod models;
pub mod recognizer;
#[cfg(feature = "cloud")]
mod subscription;
#[cfg(feature = "cloud")]
mod xai;

use http_client::OutboundNetworkSnapshot;
#[cfg(feature = "cloud")]
use model_provider::ModelProviderRuntime;
#[cfg(feature = "cloud")]
use model_provider_info::ModelProviderConfig;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::thread;
use tokio::sync::mpsc;
use tokio::sync::oneshot;
#[cfg(feature = "cloud")]
use websocket_client::WebSocketConnector;

pub use model_package::MODEL_PACKAGE_FORMAT_VERSION;
pub use model_package::model_download_network;
pub use models::DictationModelManager;
pub use models::ModelOperation;
pub use models::ModelProgress;
pub use models::ModelRequest;

/// Selects the installed local model package and the audio helper for one session.
pub struct LocalDictationRequest {
    pub home: std::path::PathBuf,
    pub media_network: http_client::OutboundNetworkSnapshot,
    pub model_id: String,
    pub model_root: PathBuf,
    pub audio_host: PathBuf,
    pub network: OutboundNetworkSnapshot,
    pub input_device: Option<String>,
}

#[cfg(feature = "cloud")]
/// Cloud dictation uses a separate transcription session and direct model credentials.
pub struct CloudDictationRequest {
    pub provider: CloudTranscriptionProvider,
    pub model_id: String,
    pub audio_host: PathBuf,
    pub provider_runtime: Arc<ModelProviderRuntime>,
    pub provider_config: ModelProviderConfig,
    pub connector: WebSocketConnector,
    pub input_device: Option<String>,
    pub language: Option<String>,
    /// Native recognition context, captured from the Profile before opening the audio session.
    pub prompt: Option<String>,
}

/// Subscription authority is admitted before capture and rechecked during streaming and delivery.
#[cfg(feature = "cloud")]
pub struct SubscriptionDictationRequest {
    pub dictation: Arc<model_provider::ChatGptDictation>,
    pub connector: WebSocketConnector,
    pub audio_host: PathBuf,
    pub input_device: Option<String>,
    pub language: Option<String>,
}

/// Language hints declared by the shipping transcription adapters, independent of UI locale.
#[cfg(feature = "cloud")]
pub fn transcription_languages(provider: CloudTranscriptionProvider) -> &'static [&'static str] {
    match provider {
        CloudTranscriptionProvider::OpenAi => {
            &["en", "zh", "es", "fr", "de", "ja", "ko", "pt", "it", "ar"]
        }
        CloudTranscriptionProvider::Xai => &["en", "es", "fr", "de", "ja", "ko", "pt", "it", "ar"],
    }
}

#[cfg(feature = "cloud")]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CloudTranscriptionProvider {
    OpenAi,
    Xai,
}

pub enum DictationRequest {
    Local(LocalDictationRequest),
    #[cfg(feature = "cloud")]
    Cloud(CloudDictationRequest),
    #[cfg(feature = "cloud")]
    Subscription(SubscriptionDictationRequest),
}

/// A local microphone session either fills a draft or emits completed spoken turns.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LocalSpeechMode {
    Dictation,
    Conversation,
}

/// Ordered recognition facts; only `Utterance` is suitable for submitting a user turn.
#[derive(Debug, Eq, PartialEq)]
pub enum LocalSpeechEvent {
    ModelProgress(ModelProgress),
    Ready,
    Partial { text: String },
    Utterance { text: String },
    Ended { error: Option<String> },
}

/// Owns capture on the user's machine, independently of the selected App Server.
pub struct LocalSpeechSession {
    stop: Option<oneshot::Sender<()>>,
    worker: Option<thread::JoinHandle<()>>,
}

impl LocalSpeechSession {
    pub fn start(
        request: LocalDictationRequest,
        mode: LocalSpeechMode,
        on_event: impl Fn(LocalSpeechEvent) + Send + Sync + 'static,
    ) -> Result<Self, String> {
        let (stop, mut stopped) = oneshot::channel();
        let on_event: Arc<dyn Fn(LocalSpeechEvent) + Send + Sync> = Arc::new(on_event);
        let worker = thread::Builder::new()
            .name("ash-local-speech".into())
            .spawn(move || {
                let result = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .map_err(|error| error.to_string())
                    .and_then(|runtime| {
                        runtime.block_on(local::run_session(
                            request,
                            &mut stopped,
                            mode,
                            Arc::clone(&on_event),
                        ))
                    });
                on_event(LocalSpeechEvent::Ended {
                    error: result.err(),
                });
            })
            .map_err(|error| error.to_string())?;
        Ok(Self {
            stop: Some(stop),
            worker: Some(worker),
        })
    }

    /// Stops capture and waits until its final utterance and completion events are delivered.
    pub fn stop(&mut self) -> Result<(), String> {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        if let Some(worker) = self.worker.take() {
            worker
                .join()
                .map_err(|_| "Local speech worker failed".to_owned())?;
        }
        Ok(())
    }
}

impl Drop for LocalSpeechSession {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

#[derive(Debug, Eq, PartialEq)]
pub enum DictationEvent {
    ModelProgress(ModelProgress),
    Transcript { text: String, is_final: bool },
    Ended { error: Option<String> },
}

/// A recognizer owns every resource needed to turn one live microphone session into text.
/// Implementations send ordered events to `on_event` and release their resources in `stop`.
trait Recognizer: Send + Sync {
    fn start(
        &self,
        request: DictationRequest,
        audio: Option<audio_input::AudioReceiver>,
        cancellation: async_utils::CancellationToken,
        on_event: Box<dyn Fn(DictationEvent) + Send + Sync>,
    ) -> Result<Box<dyn RecognitionSession>, String>;

    fn local_cache(&self) -> Option<Arc<local::RecognizerCache>> {
        None
    }
}

/// The active recognition session releases capture and finishes delivery before `stop` returns.
trait RecognitionSession: Send {
    fn stop(&mut self);
}

#[derive(Default)]
struct SessionRecognizer {
    local: Arc<local::RecognizerCache>,
}

enum CaptureMode {
    Device,
    Stream,
}

struct WorkerSession {
    stop: Option<oneshot::Sender<()>>,
    worker: Option<thread::JoinHandle<()>>,
    capture_mode: CaptureMode,
    cancellation: async_utils::CancellationToken,
}

impl Recognizer for SessionRecognizer {
    fn start(
        &self,
        request: DictationRequest,
        audio: Option<audio_input::AudioReceiver>,
        cancellation: async_utils::CancellationToken,
        on_event: Box<dyn Fn(DictationEvent) + Send + Sync>,
    ) -> Result<Box<dyn RecognitionSession>, String> {
        let (stop, mut stopped) = oneshot::channel();
        let capture_mode = if audio.is_some() {
            CaptureMode::Stream
        } else {
            CaptureMode::Device
        };
        let worker_cancellation = cancellation.clone();
        let local = Arc::clone(&self.local);
        let on_event: Arc<dyn Fn(DictationEvent) + Send + Sync> = Arc::from(on_event);
        let worker = thread::Builder::new()
            .name("ash-dictation".into())
            .spawn(move || {
                let result = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .map_err(|error| error.to_string())
                    .and_then(|runtime| {
                        runtime.block_on(async {
                            if cancellation.is_cancelled() {
                                return Ok(());
                            }
                            match request {
                                DictationRequest::Local(request) => {
                                    local::run(
                                        request,
                                        &mut stopped,
                                        Arc::clone(&on_event),
                                        audio,
                                        &local,
                                        &cancellation,
                                    )
                                    .await
                                }
                                #[cfg(feature = "cloud")]
                                DictationRequest::Cloud(request) => {
                                    cloud::run(request, &mut stopped, on_event.as_ref(), audio)
                                        .await
                                }
                                #[cfg(feature = "cloud")]
                                DictationRequest::Subscription(request) => {
                                    subscription::run(
                                        request,
                                        &mut stopped,
                                        cancellation,
                                        on_event.as_ref(),
                                        audio,
                                    )
                                    .await
                                }
                            }
                        })
                    });
                on_event(DictationEvent::Ended {
                    error: result.err(),
                });
            })
            .map_err(|error| error.to_string())?;
        Ok(Box::new(WorkerSession {
            stop: Some(stop),
            worker: Some(worker),
            capture_mode,
            cancellation: worker_cancellation,
        }))
    }

    fn local_cache(&self) -> Option<Arc<local::RecognizerCache>> {
        Some(Arc::clone(&self.local))
    }
}

impl RecognitionSession for WorkerSession {
    fn stop(&mut self) {
        // PCM stop closes its producer first. Let queued audio drain before finalizing;
        // cancellation still interrupts provider acquisition or an in-flight upload.
        if matches!(self.capture_mode, CaptureMode::Device) || self.cancellation.is_cancelled() {
            if let Some(stop) = self.stop.take() {
                let _ = stop.send(());
            }
        }
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
        self.stop.take();
    }
}

struct ActiveDictation {
    owner: u64,
    resource_id: String,
    session: Option<Box<dyn RecognitionSession>>,
    cancellation: async_utils::CancellationSource,
    ended: Arc<AtomicBool>,
    outcome: Arc<Mutex<DictationOutcome>>,
    audio: Option<mpsc::Sender<Vec<i16>>>,
}

#[derive(Default)]
struct DictationOutcome {
    final_text: Option<String>,
    error: Option<String>,
}

/// One device-local dictation manager shared by all product connections in a process.
/// The owner and resource ID jointly identify the session; closing that owner releases it.
pub struct DictationManager {
    recognizer: Box<dyn Recognizer>,
    active: Mutex<Option<ActiveDictation>>,
}

impl Default for DictationManager {
    fn default() -> Self {
        Self {
            recognizer: Box::<SessionRecognizer>::default(),
            active: Mutex::new(None),
        }
    }
}

impl DictationManager {
    fn local_cache(&self) -> Option<Arc<local::RecognizerCache>> {
        self.recognizer.local_cache()
    }

    /// Releases an idle recognizer after its installed package is removed.
    pub fn forget_local_model(&self, root: &std::path::Path, model_id: &str) {
        if let Some(cache) = self.local_cache() {
            cache.forget(&root.join(model_id));
        }
    }

    /// Synchronous RPC handlers use a device-query worker, independently of any capture session.
    pub fn input_devices(
        &self,
        executable: &std::path::Path,
    ) -> Result<Vec<voice_host::InputDevice>, String> {
        std::thread::scope(|scope| {
            scope
                .spawn(|| {
                    let runtime = tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()
                        .map_err(|error| error.to_string())?;
                    runtime
                        .block_on(voice_host::input_devices(executable))
                        .map_err(|error| error.to_string())
                })
                .join()
                .map_err(|_| "Microphone enumeration worker failed".to_owned())?
        })
    }

    pub fn is_active(&self) -> bool {
        self.active.lock().is_ok_and(|active| {
            active
                .as_ref()
                .is_some_and(|session| !session.ended.load(Ordering::Acquire))
        })
    }

    pub fn validate_resource_id(resource_id: &str) -> Result<(), String> {
        if resource_id.is_empty()
            || resource_id.len() > 128
            || !resource_id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        {
            return Err("Invalid dictation resource ID".into());
        }
        Ok(())
    }

    pub fn start(
        &self,
        owner: u64,
        resource_id: String,
        request: DictationRequest,
        on_event: impl Fn(DictationEvent) + Send + Sync + 'static,
    ) -> Result<(), String> {
        self.start_with_audio(owner, resource_id, request, on_event, None)
    }

    /// Starts inference for externally captured PCM16 mono 16 kHz audio.
    /// Audio is bounded per session and remains private to its owning connection.
    pub fn start_stream(
        &self,
        owner: u64,
        resource_id: String,
        request: DictationRequest,
        on_event: impl Fn(DictationEvent) + Send + Sync + 'static,
    ) -> Result<(), String> {
        // Local inference can be loading while the renderer is already recording. Allow
        // over eight minutes of desktop PCM while keeping the per-session queue bounded.
        let capacity = if matches!(&request, DictationRequest::Local(_)) {
            2048
        } else {
            64
        };
        self.start_with_audio(
            owner,
            resource_id,
            request,
            on_event,
            Some(mpsc::channel(capacity)),
        )
    }

    fn start_with_audio(
        &self,
        owner: u64,
        resource_id: String,
        request: DictationRequest,
        on_event: impl Fn(DictationEvent) + Send + Sync + 'static,
        audio: Option<(mpsc::Sender<Vec<i16>>, audio_input::AudioReceiver)>,
    ) -> Result<(), String> {
        Self::validate_resource_id(&resource_id)?;
        let mut active = self
            .active
            .lock()
            .map_err(|_| "Dictation state unavailable")?;
        if active.as_ref().is_some_and(|session| {
            session.session.is_some() && session.ended.load(Ordering::Acquire)
        }) {
            let mut completed = active.take().expect("validated completed dictation");
            completed
                .session
                .as_mut()
                .expect("completed session")
                .stop();
        }
        if active.is_some() {
            return Err("The microphone is already in use for dictation".into());
        }
        let ended = Arc::new(AtomicBool::new(false));
        let event_ended = Arc::clone(&ended);
        let outcome = Arc::new(Mutex::new(DictationOutcome::default()));
        let event_outcome = Arc::clone(&outcome);
        let cancellation = async_utils::CancellationSource::new();
        let event_cancellation = cancellation.token();
        let (audio, receiver) = match audio {
            Some((sender, receiver)) => (Some(sender), Some(receiver)),
            None => (None, None),
        };
        let session = self.recognizer.start(
            request,
            receiver,
            cancellation.token(),
            Box::new(move |event| {
                if event_cancellation.is_cancelled()
                    && matches!(event, DictationEvent::Transcript { .. })
                {
                    return;
                }
                if let Ok(mut outcome) = event_outcome.lock() {
                    match &event {
                        DictationEvent::Transcript {
                            text,
                            is_final: true,
                        } => {
                            outcome.final_text = Some(text.clone());
                        }
                        DictationEvent::Ended { error } => outcome.error = error.clone(),
                        DictationEvent::ModelProgress(_)
                        | DictationEvent::Transcript {
                            is_final: false, ..
                        } => {}
                    }
                }
                if matches!(event, DictationEvent::Ended { .. }) {
                    event_ended.store(true, Ordering::Release);
                }
                on_event(event);
            }),
        )?;
        *active = Some(ActiveDictation {
            owner,
            resource_id,
            session: Some(session),
            cancellation,
            ended,
            outcome,
            audio,
        });
        Ok(())
    }

    /// Accepts bounded PCM packets after the caller's protocol boundary decoded them.
    pub fn push_audio(
        &self,
        owner: u64,
        resource_id: &str,
        samples: Vec<i16>,
    ) -> Result<(), String> {
        let active = self
            .active
            .lock()
            .map_err(|_| "Dictation state unavailable")?;
        let session = active
            .as_ref()
            .filter(|session| session.owner == owner && session.resource_id == resource_id)
            .ok_or("Dictation session not found")?;
        session
            .audio
            .as_ref()
            .ok_or("Dictation session does not accept PCM input")?
            .try_send(samples)
            .map_err(|_| "Dictation audio input is closed or backpressured".to_owned())
    }

    /// Releases the session before responding with its final text or worker failure.
    /// The Ended notification may arrive before this response, including during cancellation.
    pub fn stop(&self, owner: u64, resource_id: &str) -> Result<Option<String>, String> {
        let mut active = self
            .active
            .lock()
            .map_err(|_| "Dictation state unavailable")?;
        if active
            .as_ref()
            .is_none_or(|session| session.owner != owner || session.resource_id != resource_id)
        {
            return Err("Dictation session not found".into());
        }
        let session = active.as_mut().expect("validated active dictation");
        session.audio.take();
        let mut worker = session
            .session
            .take()
            .ok_or("Dictation is already stopping")?;
        let outcome = Arc::clone(&session.outcome);
        // Keep the cancellation authority discoverable while stop waits for the upload.
        drop(active);
        worker.stop();
        let mut active = self
            .active
            .lock()
            .map_err(|_| "Dictation state unavailable")?;
        if active
            .as_ref()
            .is_some_and(|session| session.owner == owner && session.resource_id == resource_id)
        {
            active.take();
        }
        drop(active);
        // Ended precedes the stop response. Retain worker failures in that response so
        // clients waiting to submit a draft cannot mistake a failed download for success.
        let outcome = outcome.lock().map_err(|_| "Dictation state unavailable")?;
        match &outcome.error {
            Some(error) => Err(error.clone()),
            None => Ok(outcome.final_text.clone()),
        }
    }

    /// Cancels capture or an in-flight upload without waiting behind the stop RPC.
    pub fn cancel(&self, owner: u64, resource_id: &str) -> Result<(), String> {
        let mut active = self
            .active
            .lock()
            .map_err(|_| "Dictation state unavailable")?;
        let session = active
            .as_mut()
            .filter(|session| session.owner == owner && session.resource_id == resource_id)
            .ok_or("Dictation session not found")?;
        session.cancellation.cancel();
        session.audio.take();
        let worker = session.session.take();
        // If stop owns the worker, it removes this record after joining it.
        drop(active);
        if let Some(mut worker) = worker {
            worker.stop();
            let mut active = self
                .active
                .lock()
                .map_err(|_| "Dictation state unavailable")?;
            if active
                .as_ref()
                .is_some_and(|session| session.owner == owner && session.resource_id == resource_id)
            {
                active.take();
            }
        }
        Ok(())
    }

    pub fn close(&self, owner: u64) {
        let Ok(mut active) = self.active.lock() else {
            return;
        };
        let mut session = if active
            .as_ref()
            .is_some_and(|session| session.owner == owner)
        {
            active.take()
        } else {
            None
        };
        if let Some(session) = session.as_mut() {
            session.cancellation.cancel();
            if let Some(worker) = session.session.as_mut() {
                worker.stop();
            }
        }
    }
}

#[cfg(test)]
#[path = "dictation_tests.rs"]
mod tests;
