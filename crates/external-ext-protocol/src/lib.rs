//! Versioned wire contract shared by the Ash extension host and extension SDK.
//! No installation, process management, or product implementation belongs here.

use serde::Deserialize;
use serde::Serialize;
use serde_json::Value;

/// Current Ash Editor Extension Host protocol version.
pub const PROTOCOL_VERSION: u16 = 1;
const MAX_IDENTIFIER_BYTES: usize = 256;
const MAX_OPERATION_BYTES: usize = 128;
const MAX_ACTIVATION_EVENTS: usize = 128;
const MAX_LANGUAGE_IDS: usize = 64;
const MAX_PROVIDER_OPERATIONS: usize = 32;
const MAX_DISPLAY_TEXT_BYTES: usize = 512;

mod client;
pub mod services;
mod statusbar;
pub use statusbar::ExtensionStatusBarAlignment;
pub use statusbar::ExtensionStatusBarCommand;
pub use statusbar::ExtensionStatusBarEntry;
mod output;
pub use client::ExtensionBackgroundClientRequest;
pub use client::ExtensionBackgroundClientResponse;
pub use client::ExtensionClientOperation;
pub use client::ExtensionClientRequest;
pub use client::ExtensionClientResponse;
pub use client::ExtensionClientResult;
pub use client::ExtensionConfigurationTarget;
pub use client::ExtensionDebugSessionOptions;
pub use client::ExtensionDiagnostic;
pub use client::ExtensionDiagnosticEntry;
pub use client::ExtensionDiagnosticSeverity;
pub use client::ExtensionDocumentEdit;
pub use client::ExtensionDocumentSnapshot;
pub use client::ExtensionHostStdinFrame;
pub use client::ExtensionMessageSeverity;
pub use client::ExtensionProgressOptions;
pub use client::ExtensionQuickPickItem;
pub use client::ExtensionTextEdit;
pub use client::ExtensionTextPosition;
mod transport;

pub use transport::read_frame;
pub use transport::write_frame;

/// Wire sizes accepted by both peers; process resource limits belong to the host.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ProtocolLimits {
    pub maximum_frame_bytes: usize,
    pub maximum_payload_bytes: usize,
    pub maximum_registrations: usize,
}

impl Default for ProtocolLimits {
    fn default() -> Self {
        Self {
            maximum_frame_bytes: 1024 * 1024,
            maximum_payload_bytes: 512 * 1024,
            maximum_registrations: 256,
        }
    }
}

/// Invalid peer input or an exceeded wire quota.
#[derive(Debug, thiserror::Error)]
pub enum ProtocolError {
    #[error("extension host protocol message is invalid: {0}")]
    InvalidProtocol(String),
    #[error("extension host quota exceeded: {0}")]
    QuotaExceeded(&'static str),
    #[error("extension host transport failed")]
    Transport(#[from] std::io::Error),
}
mod validation;

pub use output::ExtensionHostOutputEvent;
pub use output::HostEventContext;
pub use output::HostOutputChannelKind;
pub use output::HostOutputOperation;
pub use output::HostOutputSeverity;
pub use output::SequencedExtensionHostOutputEvent;

use validation::protocol_error;
use validation::validate_activation;
use validation::validate_encoded_size;
use validation::validate_identifier;
use validation::validate_registrations;
use validation::validate_response_kind;
use validation::validate_short_text;

/// Correlation and stale-process fence carried by every host request and response.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RequestContext {
    pub protocol_version: u16,
    pub request_id: u64,
    pub incarnation: u64,
    pub activation_generation: u64,
}

impl RequestContext {
    pub fn new(request_id: u64, incarnation: u64, activation_generation: u64) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION,
            request_id,
            incarnation,
            activation_generation,
        }
    }

    pub fn validate(self) -> Result<(), ProtocolError> {
        if self.protocol_version != PROTOCOL_VERSION {
            return Err(protocol_error("unsupported protocol version"));
        }
        if self.request_id == 0 || self.incarnation == 0 || self.activation_generation == 0 {
            return Err(protocol_error(
                "request, incarnation, and activation generation must be non-zero",
            ));
        }
        Ok(())
    }
}

/// Exact immutable package identity disclosed to its own runtime process.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageBinding {
    pub package_id: String,
    pub package_digest: String,
    pub entrypoint: String,
}

/// Handshake parameters for one freshly spawned process incarnation.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InitializeParams {
    pub extension_id: String,
    pub runtime_api_version: u16,
    /// Per-incarnation extension environment, delivered after the executable is confined.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub environment: Option<std::collections::BTreeMap<String, Option<String>>>,
}

/// Successful handshake returned only by the requested process incarnation.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InitializeResult {
    pub protocol_version: u16,
    pub runtime_api_version: u16,
}

/// Exact activation request sent after authority admission and handshake.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ActivateParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initialization: Option<ExtensionHostInitialization>,
    pub extension_id: String,
    pub package: PackageBinding,
    pub runtime_api_version: u16,
    pub activation_events: Vec<String>,
    pub capabilities: Vec<ExtensionCapability>,
}

/// Window-owned editor facts captured before package evaluation, never execution authority.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
#[cfg_attr(feature = "export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExtensionHostInitialization {
    /// The initiating window's UI language, absent only for older clients.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "export", ts(optional))]
    pub language: Option<String>,
    /// Static translations selected by the initiating client, never shared server locale state.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "export", ts(optional))]
    pub localization: Option<ExtensionLocalization>,
    pub workspace_folders: Vec<ExtensionWorkspaceFolder>,
    pub workspace_name: Option<String>,
    pub workspace_file: Option<String>,
    pub configuration_values: Value,
    pub configuration_data: Value,
}

/// Validated translation messages and their resource identity for one extension activation.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
#[cfg_attr(feature = "export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExtensionLocalization {
    pub uri: String,
    pub bundle: std::collections::BTreeMap<String, String>,
    pub package: std::collections::BTreeMap<String, String>,
}

/// A workspace folder identity visible to one initiating editor window.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
#[cfg_attr(feature = "export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExtensionWorkspaceFolder {
    pub uri: String,
    pub name: String,
    pub index: u32,
}

impl ExtensionHostInitialization {
    pub fn validate(&self) -> Result<(), ProtocolError> {
        if let Some(localization) = &self.localization {
            if localization.uri.is_empty()
                // Inline catalogs grow with their translations, especially percent-encoded
                // UTF-8. The complete initialization's 512 KiB quota bounds those data URIs.
                || (localization.uri.len() > 32768 && !localization.uri.starts_with("data:"))
                || localization.uri.chars().any(char::is_control)
                || localization.bundle.len() > 10000
                || localization.package.len() > 10000
                || localization
                    .bundle
                    .iter()
                    .chain(localization.package.iter())
                    .any(|(key, value)| {
                        key.is_empty() || key.len() > 1024 || value.len() > 64 * 1024
                    })
            {
                return Err(protocol_error("invalid extension localization snapshot"));
            }
        }
        if self.language.as_ref().is_some_and(|language| {
            language.is_empty()
                || language.len() > 64
                || !language
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        }) {
            return Err(protocol_error("invalid extension language snapshot"));
        }
        if self.workspace_folders.len() > 256 {
            return Err(ProtocolError::QuotaExceeded("workspace folders"));
        }
        for (index, folder) in self.workspace_folders.iter().enumerate() {
            if folder.index as usize != index
                || folder.name.is_empty()
                || folder.name.len() > 512
                || folder.uri.is_empty()
                || folder.uri.len() > 32768
                || folder.uri.chars().any(char::is_control)
            {
                return Err(protocol_error("invalid workspace folder snapshot"));
            }
        }
        if self
            .workspace_name
            .as_ref()
            .is_some_and(|name| name.len() > 512)
            || self.workspace_file.as_ref().is_some_and(|uri| {
                uri.is_empty() || uri.len() > 32768 || uri.chars().any(char::is_control)
            })
            || !self.configuration_values.is_object()
            || !self.configuration_data.is_object()
        {
            return Err(protocol_error("invalid extension initialization snapshot"));
        }
        validate_encoded_size(self, 512 * 1024)
    }
}

/// Manifest-declared ceiling on the registration kinds returned by one runtime process.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionCapability {
    RemoteAuthorityResolver,
    /// Product release authority only; installed manifests cannot request the reserved ssh prefix.
    ProductRemoteAuthorityResolver,
    StatusBar,
    SourceControl,
    TreeView,
    Command,
    LanguageProvider,
    CustomTextEditor,
    DebugAdapter,
    TaskProvider,
    TerminalProfileProvider,
    TerminalLinkProvider,
    TerminalCompletionProvider,
    TerminalQuickFixProvider,
    TestProfileProvider,
    DataChannel,
    SpeechProvider,
    LinkPresentationProvider,
    ExternalUriOpener,
}

/// Language provider operations understood by the v1 broker seam.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LanguageProviderOperation {
    Diagnostics,
    SelectionRanges,
    DocumentHighlights,
    WorkspaceSymbols,
    Completion,
    ParameterHints,
    Definition,
    Hover,
    References,
    Rename,
    Formatting,
    CodeAction,
    CodeLens,
    DocumentSymbols,
    FoldingRanges,
    DocumentLinks,
    DocumentColors,
    SemanticTokens,
    InlayHints,
    LinkedEditing,
}

/// One runtime registration returned atomically from activation.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RegistrationDescriptor {
    pub registration_id: String,
    #[serde(flatten)]
    pub kind: RegistrationKind,
}

impl<'de> Deserialize<'de> for RegistrationDescriptor {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Wire {
            registration_id: String,
            #[serde(flatten)]
            kind: serde_json::Map<String, Value>,
        }
        // Internally tagged enums do not consume flattened fields for an outer deny_unknown_fields.
        // Decode the remaining fields through the strict enum so valid variants and unknown fields stay distinct.
        let wire = Wire::deserialize(deserializer)?;
        let kind =
            serde_json::from_value(Value::Object(wire.kind)).map_err(serde::de::Error::custom)?;
        Ok(Self {
            registration_id: wire.registration_id,
            kind,
        })
    }
}

/// Command placement metadata; the client owns menu resolution and invocation.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(feature = "json-schema", derive(schemars::JsonSchema))]
#[cfg_attr(feature = "export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExtensionCommandMenu {
    #[cfg_attr(feature = "json-schema", schemars(length(min = 1, max = 128)))]
    pub menu: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "json-schema", schemars(length(min = 1, max = 2048)))]
    pub when: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "json-schema", schemars(length(min = 1, max = 256)))]
    pub group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "json-schema", schemars(length(min = 1, max = 256)))]
    pub alt: Option<String>,
}

/// Narrow v1 contribution types that App Server brokers can project to domain owners.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind",
    deny_unknown_fields
)]
pub enum RegistrationKind {
    /// The extension owns nodes and callbacks; the client owns the tree presentation.
    TreeDataProvider {
        view_id: String,
        title: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        container_id: Option<String>,
    },
    /// Client-rendered SCM snapshots; callbacks and repository policy belong to the provider.
    SourceControl {
        revision: u64,
        providers: Vec<Value>,
    },
    /// Window facts are read-only; their configuration/workspace owners remain in the editor.
    WorkspaceEvents {},
    /// Producer log level updates sent by the owning editor window.
    OutputEvents {},
    /// Selects an existing saved target; distinct from a transport endpoint resolver.
    RemoteConnectionResolver {
        authority_prefix: String,
    },
    RemoteAuthorityResolver {
        authority_prefix: String,
    },
    StatusBar {
        revision: u64,
        entries: Vec<ExtensionStatusBarEntry>,
    },
    /// Document observation shares the language capability ceiling; models remain client-owned.
    TextDocumentEvents {},
    /// Task observers borrow client-owned execution handles and do not create processes.
    TaskEvents {},
    /// Debug observation borrows client-owned sessions; adapter execution stays with the client.
    DebugEvents {},
    ExternalUriOpener {
        schemes: Vec<ExternalUriScheme>,
        label: String,
    },
    DataChannel {
        channel_id: String,
    },
    SpeechProvider {
        identifier: String,
        registration_generation: u64,
    },
    LinkPresentationProvider {
        uri_pattern: String,
        presentation_kind: String,
    },
    Command {
        command: String,
        title: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        category: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        enablement: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        icon: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        menus: Vec<ExtensionCommandMenu>,
    },
    /// Client owns the text model, webview and resource access; provider supplies content.
    CustomTextEditor {
        view_type: String,
        display_name: String,
        selectors: Vec<String>,
        priority: String,
    },
    LanguageProvider {
        language_ids: Vec<String>,
        operations: Vec<LanguageProviderOperation>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        completion_trigger_characters: Vec<String>,
    },
    DebugAdapter {
        debugger_type: String,
    },
    DebugAdapterTracker {
        debugger_type: String,
    },
    DebugConfigurationProvider {
        debugger_type: String,
        trigger_kind: u8,
    },
    TaskProvider {
        task_type: String,
    },
    TerminalProfileProvider {
        profile_id: String,
        title: String,
    },
    /// A created profile PTY outlives its factory registration until terminal or host closure.
    TerminalPty {},
    /// Extension-owned mutations for future shells; borrows the terminal provider ceiling.
    TerminalEnvironment {},
    /// Provides line-local links; activation remains an explicit client gesture.
    TerminalLinkProvider {},
    TerminalCompletionProvider {
        trigger_characters: Vec<String>,
    },
    TerminalQuickFixProvider {
        provider_id: String,
    },
    TestProfileProvider {
        provider_id: String,
        label: String,
    },
}

/// URL schemes that contributed openers may handle; privileged schemes stay with the platform.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ExternalUriScheme {
    Http,
    Https,
}

/// Registration set published only after the whole activation succeeds.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ActivateResult {
    pub registrations: Vec<RegistrationDescriptor>,
}

impl ActivateResult {
    /// Validates one complete admitted registry, including dynamic Speech replacements.
    pub fn validate(
        &self,
        capabilities: &[ExtensionCapability],
        limits: &ProtocolLimits,
    ) -> Result<(), ProtocolError> {
        validate_registrations(
            &self.registrations,
            limits.maximum_registrations,
            capabilities,
        )
    }
}

/// A bounded replacement of dynamically registered providers in one live activation.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExtensionHostRegistrationEvent {
    pub context: HostEventContext,
    pub revision: u64,
    pub speech_providers: Vec<RegistrationDescriptor>,
    #[serde(default)]
    pub terminal_providers: Vec<RegistrationDescriptor>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tree_providers: Vec<RegistrationDescriptor>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub canvas_providers: Vec<RegistrationDescriptor>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub comment_providers: Vec<RegistrationDescriptor>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub chat_context_providers: Vec<RegistrationDescriptor>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub chat_session_providers: Vec<RegistrationDescriptor>,
    /// Cumulative withdrawals of activation-only Mod registrations in this incarnation.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub retired_mod_registrations: Vec<String>,
}

impl ExtensionHostRegistrationEvent {
    pub fn validate(&self, limits: &ProtocolLimits) -> Result<(), ProtocolError> {
        self.context.validate()?;
        if self.retired_mod_registrations.len() > limits.maximum_registrations {
            return Err(validation::protocol_error(
                "too many retired Mod registrations",
            ));
        }
        for id in &self.retired_mod_registrations {
            validate_identifier(id)?;
            if !id.starts_with("ash.mod.") || id == "ash.mod." {
                return Err(validation::protocol_error(
                    "invalid retired Mod registration",
                ));
            }
        }
        if self.revision == 0
            || self.speech_providers.iter().any(|registration| {
                !matches!(registration.kind, RegistrationKind::SpeechProvider { .. })
            })
        {
            return Err(validation::protocol_error(
                "invalid dynamic Speech registrations",
            ));
        }
        if self.terminal_providers.iter().any(|registration| {
            !matches!(
                registration.kind,
                RegistrationKind::TerminalProfileProvider { .. }
                    | RegistrationKind::TerminalPty {}
                    | RegistrationKind::TerminalLinkProvider {}
                    | RegistrationKind::TerminalCompletionProvider { .. }
                    | RegistrationKind::TerminalQuickFixProvider { .. }
            )
        }) {
            return Err(validation::protocol_error(
                "invalid dynamic terminal registrations",
            ));
        }
        if self.tree_providers.iter().any(|registration| {
            !matches!(registration.kind, RegistrationKind::TreeDataProvider { .. })
        }) {
            return Err(validation::protocol_error(
                "invalid dynamic tree registrations",
            ));
        }
        if self.canvas_providers.iter().any(|registration| {
            !matches!(&registration.kind, RegistrationKind::DataChannel { channel_id } if channel_id == "canvas.provider.v1")
        }) {
            return Err(validation::protocol_error("invalid dynamic Canvas registrations"));
        }
        validate_registrations(
            &self.canvas_providers,
            limits.maximum_registrations,
            &[ExtensionCapability::DataChannel],
        )?;
        if self.comment_providers.iter().any(|registration| {
            !matches!(&registration.kind, RegistrationKind::DataChannel { channel_id } if channel_id == "comments.v1")
        }) {
            return Err(validation::protocol_error("invalid dynamic comment registrations"));
        }
        validate_registrations(
            &self.comment_providers,
            limits.maximum_registrations,
            &[ExtensionCapability::DataChannel],
        )?;
        if self.chat_context_providers.iter().any(|registration| {
            !matches!(&registration.kind, RegistrationKind::DataChannel { channel_id } if channel_id == "chat.context.v1")
        }) {
            return Err(validation::protocol_error("invalid dynamic chat context registrations"));
        }
        validate_registrations(
            &self.chat_context_providers,
            limits.maximum_registrations,
            &[ExtensionCapability::DataChannel],
        )?;
        if self.chat_session_providers.iter().any(|registration| {
            !matches!(&registration.kind, RegistrationKind::DataChannel { channel_id } if channel_id == "chat.sessions.v1")
        }) {
            return Err(validation::protocol_error("invalid dynamic chat session registrations"));
        }
        validate_registrations(
            &self.chat_session_providers,
            limits.maximum_registrations,
            &[ExtensionCapability::DataChannel],
        )?;
        validate_registrations(
            &self.tree_providers,
            limits.maximum_registrations,
            &[ExtensionCapability::TreeView],
        )?;
        validate_registrations(
            &self.terminal_providers,
            limits.maximum_registrations,
            &[
                ExtensionCapability::TerminalProfileProvider,
                ExtensionCapability::TerminalLinkProvider,
                ExtensionCapability::TerminalCompletionProvider,
                ExtensionCapability::TerminalQuickFixProvider,
            ],
        )?;
        validate_registrations(
            &self.speech_providers,
            limits.maximum_registrations,
            &[ExtensionCapability::SpeechProvider],
        )?;
        validation::validate_encoded_size(self, limits.maximum_payload_bytes)
    }
}

/// Invocation routed to one registration owned by the activated extension.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InvokeParams {
    pub extension_id: String,
    pub registration_id: String,
    /// Exact Speech handle selected before queueing; other registrations omit this fence.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub registration_generation: Option<u64>,
    pub operation: String,
    pub payload: Value,
    pub deadline_unix_millis: u64,
}

/// JSON result returned by an extension registration invocation.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InvokeResult {
    pub payload: Value,
}

/// Why an in-flight request is being cancelled.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CancelReason {
    Caller,
    Deadline,
    AuthorityRevoked,
    Shutdown,
}

/// Cancellation targets one request in the same process incarnation and activation generation.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CancelParams {
    pub target_request_id: u64,
    pub reason: CancelReason,
}

/// Typed v1 request methods.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "method", content = "params")]
pub enum HostRequestKind {
    Initialize(InitializeParams),
    Activate(ActivateParams),
    Deactivate,
    Invoke(InvokeParams),
    Cancel(CancelParams),
    Ping,
    Shutdown,
}

/// One request on the bounded process transport.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExtensionHostRequest {
    #[serde(flatten)]
    pub context: RequestContext,
    #[serde(flatten)]
    pub request: HostRequestKind,
}

impl ExtensionHostRequest {
    pub fn validate(&self, limits: &ProtocolLimits) -> Result<(), ProtocolError> {
        self.context.validate()?;
        match &self.request {
            HostRequestKind::Initialize(params) => {
                validate_identifier(&params.extension_id)?;
                if let Some(environment) = &params.environment {
                    validate_environment(environment)?;
                }
                if params.runtime_api_version == 0 {
                    return Err(protocol_error("runtime API version must be non-zero"));
                }
            }
            HostRequestKind::Activate(params) => validate_activation(params)?,
            HostRequestKind::Invoke(params) => {
                validate_identifier(&params.extension_id)?;
                validate_identifier(&params.registration_id)?;
                validate_short_text(&params.operation, MAX_OPERATION_BYTES, "operation")?;
                if params.registration_generation == Some(0) {
                    return Err(protocol_error(
                        "invoke registration generation must be non-zero",
                    ));
                }
                if params.deadline_unix_millis == 0 {
                    return Err(protocol_error("invoke deadline must be non-zero"));
                }
                let payload_bytes = serde_json::to_vec(&params.payload)
                    .map_err(|error| protocol_error(error.to_string()))?
                    .len();
                if payload_bytes > limits.maximum_payload_bytes {
                    return Err(ProtocolError::QuotaExceeded("invoke payload bytes"));
                }
            }
            HostRequestKind::Cancel(params) if params.target_request_id == 0 => {
                return Err(protocol_error("cancel target request ID must be non-zero"));
            }
            HostRequestKind::Deactivate
            | HostRequestKind::Cancel(_)
            | HostRequestKind::Ping
            | HostRequestKind::Shutdown => {}
        }
        validate_encoded_size(self, limits.maximum_frame_bytes)
    }
}

/// Stable runtime error categories exposed over the host protocol.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum HostErrorCode {
    InvalidRequest,
    UnsupportedProtocolVersion,
    UnsupportedRuntimeApiVersion,
    ActivationFailed,
    RegistrationNotFound,
    OperationNotSupported,
    PermissionDenied,
    Cancelled,
    DeadlineExceeded,
    QuotaExceeded,
    Internal,
}

/// Sanitized runtime failure. Host implementation details and paths must not be included.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HostFailure {
    pub code: HostErrorCode,
    pub message: String,
}

/// Typed successful response bodies.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "result", content = "body")]
pub enum HostSuccess {
    Initialized(InitializeResult),
    Activated(ActivateResult),
    Deactivated,
    Invoked(InvokeResult),
    Cancelled,
    Pong,
    Shutdown,
}

/// Exactly one success or failure outcome for a request.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "status", content = "body")]
pub enum HostResponseKind {
    Success(HostSuccess),
    Failure(HostFailure),
}

/// One response fenced to the request's process incarnation and activation generation.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExtensionHostResponse {
    #[serde(flatten)]
    pub context: RequestContext,
    #[serde(flatten)]
    pub response: HostResponseKind,
}

/// Frames that an extension may send on its dedicated stdout pipe.
#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum ExtensionHostStdoutFrame {
    Registrations(ExtensionHostRegistrationEvent),
    Response(ExtensionHostResponse),
    Output(ExtensionHostOutputEvent),
    ClientRequest(ExtensionClientRequest),
    BackgroundClientRequest(ExtensionBackgroundClientRequest),
}

impl ExtensionHostResponse {
    pub fn validate_for(
        &self,
        request: &ExtensionHostRequest,
        limits: &ProtocolLimits,
    ) -> Result<(), ProtocolError> {
        self.context.validate()?;
        if self.context != request.context {
            return Err(protocol_error(
                "response does not match request identity, incarnation, and generation",
            ));
        }
        if let HostResponseKind::Success(HostSuccess::Activated(result)) = &self.response {
            validate_registrations(
                &result.registrations,
                limits.maximum_registrations,
                match &request.request {
                    HostRequestKind::Activate(params) => &params.capabilities,
                    _ => {
                        return Err(protocol_error(
                            "activated response does not match an activate request",
                        ));
                    }
                },
            )?;
        }
        if let HostResponseKind::Success(HostSuccess::Invoked(result)) = &self.response {
            validate_encoded_size(&result.payload, limits.maximum_payload_bytes)?;
        }
        validate_response_kind(&request.request, &self.response)?;
        validate_encoded_size(self, limits.maximum_frame_bytes)
    }
}

#[cfg(test)]
#[path = "protocol_tests.rs"]
mod tests;

/// Validates values delivered in the handshake, without changing the executable's environment.
pub fn validate_environment(
    environment: &std::collections::BTreeMap<String, Option<String>>,
) -> Result<(), ProtocolError> {
    if environment.len() > 128 {
        return Err(ProtocolError::QuotaExceeded("environment entries"));
    }
    for (key, value) in environment {
        if key.is_empty()
            || key.len() > 128
            || !key.bytes().enumerate().all(|(index, byte)| {
                byte.is_ascii_alphabetic() || byte == b'_' || index > 0 && byte.is_ascii_digit()
            })
            || value
                .as_ref()
                .is_some_and(|value| value.encode_utf16().count() > 8192 || value.contains('\0'))
        {
            return Err(protocol_error("invalid extension environment"));
        }
    }
    Ok(())
}
