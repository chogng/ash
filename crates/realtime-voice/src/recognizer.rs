//! Local recognition protocol and client; inference remains in the packaged helper.
use ash_external_ext::ExtensionHostSupervisor;
use serde::Deserialize;
use serde::Serialize;
use std::path::Path;
use std::path::PathBuf;
use std::time::Duration;

pub const EXTENSION_ID: &str = "ash.recognition";
pub const MAX_PAYLOAD_BYTES: usize = 48 * 1024 * 1024;
pub const CHANNEL_ID: &str = "recognition.v1";
#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RecognitionMode {
    Dictation,
    Conversation,
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "type", content = "samples", rename_all = "camelCase")]
pub enum RecognitionInput {
    Audio(Vec<i16>),
    Finish,
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    OpenRecognizer {
        encoder: PathBuf,
        decoder: PathBuf,
        tokens: PathBuf,
        mode: RecognitionMode,
    },
    Recognize {
        input: RecognitionInput,
    },
    ResetRecognizer,
    RestartStream,
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum Response {
    Done,
    Recognition { text: String, endpoint: bool },
}
pub struct Recognition {
    pub text: String,
    pub endpoint: bool,
}
pub struct Recognizer(ExtensionHostSupervisor, tokio::runtime::Handle);
impl Recognizer {
    /// A meeting opens a separate streaming decoder per active microphone.
    /// Only use an installed package. Never capture the system default device.
    pub async fn open_meeting(
        home: &Path,
        network: &http_client::OutboundNetworkSnapshot,
    ) -> Result<Self, String> {
        let root = home.join("dictation-models");
        let package = crate::DictationModelManager::default()
            .list(&root)?
            .into_iter()
            .find_map(|id| crate::model_package::ModelPackage::read(&root.join(id)).ok())
            .ok_or_else(|| {
                "Install a local dictation model in Settings before starting a meeting.".to_owned()
            })?;
        package
            .recognizer(home, network, crate::LocalSpeechMode::Conversation)
            .await
    }

    pub async fn open(
        executable: &Path,
        encoder: &Path,
        decoder: &Path,
        tokens: &Path,
        mode: RecognitionMode,
    ) -> Result<Self, String> {
        if [encoder, decoder, tokens]
            .iter()
            .any(|path| !path.is_absolute() || !path.is_file())
        {
            return Err("invalid media capability response".into());
        }
        let worker = ExtensionHostSupervisor::start_product_resource(
            executable,
            EXTENSION_ID,
            MAX_PAYLOAD_BYTES,
        )
        .await
        .map_err(|error| error.to_string())?;
        let recognizer = Self(worker, tokio::runtime::Handle::current());
        match recognizer
            .request(Request::OpenRecognizer {
                encoder: encoder.into(),
                decoder: decoder.into(),
                tokens: tokens.into(),
                mode,
            })
            .await?
        {
            Response::Done => Ok(recognizer),
            Response::Recognition { .. } => Err("invalid media capability response".into()),
        }
    }
    async fn request(&self, request: Request) -> Result<Response, String> {
        let handle = self
            .0
            .begin_data_channel(
                CHANNEL_ID,
                serde_json::to_value(request).map_err(|error| error.to_string())?,
                Duration::from_secs(30),
            )
            .await
            .map_err(|error| error.to_string())?;
        let response = handle.wait().await.map_err(|error| error.to_string())?;
        serde_json::from_value::<Result<Response, String>>(response.payload)
            .map_err(|error| error.to_string())?
    }
    pub async fn accept_audio(&self, samples: &[i16]) -> Result<Recognition, String> {
        self.recognize(RecognitionInput::Audio(samples.into()))
            .await
    }
    pub async fn finish(&self) -> Result<Recognition, String> {
        self.recognize(RecognitionInput::Finish).await
    }
    async fn recognize(&self, input: RecognitionInput) -> Result<Recognition, String> {
        match self.request(Request::Recognize { input }).await? {
            Response::Recognition { text, endpoint } => Ok(Recognition { text, endpoint }),
            Response::Done => Err("invalid media capability response".into()),
        }
    }
    pub async fn reset(&self) -> Result<(), String> {
        match self.request(Request::ResetRecognizer).await? {
            Response::Done => Ok(()),
            Response::Recognition { .. } => Err("invalid media capability response".into()),
        }
    }

    /// Create a fresh input stream after finish(), keeping the loaded model.
    pub async fn restart_stream(&self) -> Result<(), String> {
        match self.request(Request::RestartStream).await? {
            Response::Done => Ok(()),
            Response::Recognition { .. } => Err("invalid media capability response".into()),
        }
    }

    pub(crate) fn is_running(&self) -> bool {
        self.0.is_running()
    }
}
impl Drop for Recognizer {
    fn drop(&mut self) {
        let worker = self.0.clone();
        self.1.spawn(async move {
            let _ = worker.shutdown().await;
        });
    }
}

/// Resolve only when loading inference, after model validation and background cancellation.
pub(crate) async fn executable(
    home: &Path,
    network: &http_client::OutboundNetworkSnapshot,
) -> Result<PathBuf, String> {
    if let Some(path) = std::env::var_os("ASH_RECOGNIZER_PATH") {
        let path = PathBuf::from(path);
        if !path.is_absolute() || !path.is_file() {
            return Err("optional media runtime is not installed or available".into());
        }
        return path.canonicalize().map_err(|error| error.to_string());
    }
    let offline = std::env::var_os("ASH_MEDIA_PACKAGE").map(PathBuf::from);
    let source = match offline.as_deref() {
        Some(path) => ash_package_store::CapabilitySource::Directory(path),
        None => ash_package_store::CapabilitySource::ProductBound,
    };
    ash_package_store::resolve_capability_executable(
        home,
        "media",
        "ash-realtime-voice",
        source,
        &http_client::ReqwestHttpClient::with_network(network.clone())
            .map_err(|error| error.to_string())?,
    )
    .await
    .map_err(|error| error.to_string())
}
