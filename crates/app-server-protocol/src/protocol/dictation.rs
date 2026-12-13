use crate::JsonSchema;
use crate::TS;
use serde::Deserialize;
use serde::Serialize;

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DictationResourceParams {
    #[schemars(length(min = 1, max = 128))]
    pub resource_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DictationStartParams {
    #[schemars(length(min = 1, max = 128))]
    pub resource_id: String,
    pub backend: DictationBackend,
    /// Physical microphone identity from dictation/options; None follows the system default.
    #[schemars(length(max = 2048))]
    pub input_device: Option<String>,
    /// Explicit provider language hint; None delegates detection to the model.
    #[schemars(length(max = 32))]
    pub language: Option<String>,
    /// Omitted for device capture. PCM input is mono signed little-endian 16 kHz audio.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_input: Option<DictationAudioInput>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum DictationAudioInput {
    Pcm16,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DictationAudioParams {
    #[schemars(length(min = 1, max = 128))]
    pub resource_id: String,
    /// Base64 PCM16, bounded to one second of mono 16 kHz audio per request.
    #[schemars(length(min = 1, max = 42668))]
    pub audio: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DictationCleanupParams {
    #[schemars(length(min = 1, max = 128))]
    pub operation_id: String,
    #[schemars(length(min = 1, max = 4000))]
    pub text: String,
    #[ts(optional = nullable)]
    pub model: Option<ash_protocol::ModelRef>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DictationCleanupResult {
    pub text: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DictationOptionsParams {
    pub backend: DictationBackend,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_input: Option<DictationAudioInput>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DictationInputDevice {
    pub id: String,
    pub label: String,
    pub is_default: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DictationOptions {
    pub input_devices: Vec<DictationInputDevice>,
    /// Empty means language hints are not supported by this backend/model.
    pub languages: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum DictationBackend {
    /// Subscription file transcription uses the connected Codex account and has no model selector.
    Codex {},
    Local {
        model_id: String,
    },
    Cloud {
        provider: DictationCloudProvider,
        model_id: String,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum DictationCloudProvider {
    OpenAi,
    Xai,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DictationTranscript {
    pub resource_id: String,
    pub text: String,
    pub is_final: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DictationEnded {
    pub resource_id: String,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DictationStopResult {
    pub text: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DictationModelParams {
    #[schemars(length(min = 1, max = 128))]
    pub model_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DictationModelStatus {
    pub model_id: String,
    /// Installed package availability does not imply an active loaded recognizer.
    pub available: bool,
    #[ts(type = "number")]
    pub size_bytes: u64,
    /// Expected download size, when Ash can fetch the model package.
    #[ts(type = "number | null")]
    pub download_size_bytes: Option<u64>,
    /// Ordered BCP 47 tags for languages recommended by the model catalog.
    pub recommended_languages: Vec<String>,
    /// Last process-owned preparation stage, including its terminal result.
    pub stage: Option<DictationModelStage>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DictationModelList {
    pub models: Vec<DictationModelStatus>,
    /// Authoritative model cache root for product-host transcription clients.
    pub cache_directory: String,
    /// Revision of the prepared package format accepted by local imports.
    pub package_version: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DictationModelChanged {
    pub model_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DictationModelStartParams {
    #[schemars(length(min = 1, max = 128))]
    pub resource_id: String,
    #[schemars(length(min = 1, max = 128))]
    pub model_id: String,
    pub operation: DictationModelOperation,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum DictationModelOperation {
    Prepare,
    Import { source_directory: String },
    Warm,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum DictationModelStage {
    Checking,
    Downloading {
        file: String,
        #[ts(type = "number")]
        downloaded_bytes: u64,
        /// Cumulative bytes across the model's package files.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional, type = "number")]
        package_downloaded_bytes: Option<u64>,
    },
    Loading,
    Ready,
    Cancelled,
    Failed {
        error: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct DictationModelProgress {
    pub resource_id: String,
    pub model_id: String,
    pub stage: DictationModelStage,
}

#[cfg(test)]
#[path = "dictation_tests.rs"]
mod tests;
