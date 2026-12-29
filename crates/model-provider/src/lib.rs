//! Model-provider instantiation, transport configuration, and API adaptation.

mod auth;
mod catalog;
mod diagnostics;
mod error;
mod image_request;
mod lazy_client;
mod provider;
mod providers;
mod request_settings;
mod semantic_models;
mod semantic_runtime;
mod web_search;

pub use ash_api::ApiError;
pub use ash_api::ApiProtocol;
pub use ash_chatgpt::ChatGptDictation;
pub use ash_chatgpt::ChatGptDictationEvent;
pub use ash_protocol::CapabilitySupport;
pub use ash_protocol::ContextWindow;
pub use ash_protocol::Model;
pub use ash_protocol::ModelCapabilities;
pub use ash_protocol::ModelId;
pub use ash_protocol::ModelOutputTransport;
pub use ash_protocol::ModelRef;
pub use ash_protocol::ProviderId;
pub use catalog::ModelCatalogBinding;
pub use error::ModelProviderError;
pub use provider::EchoModel;
pub use provider::MeasurementFuture;
pub use provider::ModelEventSink;
pub use provider::ModelFuture;
pub use provider::ModelInvoker;
pub use provider::ModelProvider;
pub use provider::ModelProviderRuntime;
pub use provider::ModelRuntimeRequest;
pub use provider::Provider;
pub use provider::ProviderConnectionResolution;
pub use provider::ProviderConnectionSelection;
pub use provider::UnavailableModel;
pub use semantic_models::EmbeddingRuntimeIdentity;
pub use semantic_models::EmbeddingRuntimeRequest;
pub use semantic_models::RerankRuntimeRequest;
pub use semantic_models::SemanticModelProvider;
pub use semantic_models::SemanticRuntimeLocation;

#[cfg(test)]
#[path = "model_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "xai_tests.rs"]
mod xai_tests;

#[cfg(test)]
#[path = "auth_tests.rs"]
mod auth_tests;

#[cfg(test)]
#[path = "semantic_model_tests.rs"]
mod semantic_model_tests;
pub use auth::ProviderCredentialError;
pub use auth::ProviderCredentialService;
pub use auth::ProviderCredentialStatus;
pub use auth::provider_api_key_secret_key;

pub use provider::ResponsesModelSession;

pub use ash_api::LiveCommand as VoiceCommand;
pub use ash_api::LiveEvent as VoiceEvent;
pub use ash_api::TranscriptionEvent;
pub use ash_api::WebSocketSessionConfig as VoiceSessionLimits;
pub use ash_api::XaiTranscriptionEvent;
pub use provider::VoiceModelSession;
