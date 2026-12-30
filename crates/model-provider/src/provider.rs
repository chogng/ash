#[path = "review_session.rs"]
mod review_session;
#[path = "websocket_session.rs"]
mod websocket_session;
pub use websocket_session::ResponsesModelSession;
pub use websocket_session::VoiceModelSession;

use crate::ModelCatalogBinding;
use crate::ModelProviderError;
use crate::ProviderCredentialService;
use crate::diagnostics::DiagnosticClient;
use crate::lazy_client::LazyOperationClient;
use crate::providers;
use crate::providers::ProviderAdapter;
use ash_api::ApiEndpoint;
use ash_api::ApiProtocol;
use ash_api::ApiRequestOptions;
use ash_api::ApiStreamSink;
use ash_api::ContentPart;
use ash_api::InputItem;
use ash_api::ModelRequest;
use ash_api::ModelResponse;
use ash_api::ModelStreamEvent;
use ash_api::OutputItem;
use ash_api::StopReason;
use ash_async_utils::CancellationSource;
use ash_async_utils::CancellationToken;
use ash_chatgpt::ChatGptApiTarget;
use ash_chatgpt::ChatGptOAuth;
use ash_chatgpt::ChatGptPlanOAuth;
use ash_client::AshClient;
use ash_client::ClientError;
use ash_client::ClientRequest;
use ash_client::ClientResponse;
use ash_client::OperationClient;
use ash_client::OperationStreamSink;
use ash_client::ResolvedApiTarget;
use ash_context_engine::ContextTokenMeasurementCapability;
use ash_context_engine::ContextTokenMeasurementOutcome;
use ash_glm::GlmApiTarget;
use ash_glm::GlmOAuth;
use ash_http_client::ReqwestHttpClient;
use ash_kimi::KimiCli;
use ash_kimi::KimiDesktop;
use ash_kimi::KimiOAuth;
use ash_models_manager::ModelRequirements;
use ash_models_manager::ModelsManager;
use ash_models_manager::ModelsManagerError;
use ash_protocol::ModelOutputTransport;
use ash_protocol::ModelRef;
use ash_secrets::SecretStore;
use ash_utils_image::PromptImageDetailLimits;
use model_provider_info::Model;
use model_provider_info::ModelId;
use model_provider_info::ModelProviderConfig;
use model_provider_info::NormalizedModelProviderConfig;
use model_provider_info::ProviderAccessMode;
use model_provider_info::ProviderConfigError;
use model_provider_info::ProviderConfigRegistry;
use model_provider_info::ProviderDefinition;
use model_provider_info::ProviderId;
use response_debug_context::AuthRecovery;
use response_debug_context::ResponseDiagnosticSink;
use response_debug_context::ResponseOperation;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;

#[cfg(test)]
#[path = "provider_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "chatgpt_connections_tests.rs"]
mod chatgpt_connections_tests;

enum ProviderConnection {
    ChatGptPlan {
        auth: Arc<ChatGptPlanOAuth>,
    },
    ChatGpt {
        auth: Arc<ChatGptOAuth>,
    },
    Xai {
        auth: Arc<supergrok::SuperGrokOAuth>,
    },
    Direct {
        headers: crate::auth::ModelHeaders,
    },
    Kimi {
        auth: Arc<KimiOAuth>,
    },
    KimiDesktop {
        desktop: Arc<KimiDesktop>,
    },
    KimiCli {
        cli: Arc<KimiCli>,
    },
    Glm {
        auth: Arc<GlmOAuth>,
    },
}

#[derive(Clone)]
enum ProviderTarget {
    ChatGptPlan(Arc<ChatGptPlanOAuth>),
    Fixed(ResolvedApiTarget),
    ChatGpt(Arc<ChatGptOAuth>),
    Xai(Arc<supergrok::SuperGrokOAuth>),
    Kimi(Arc<KimiOAuth>),
    KimiDesktop(Arc<KimiDesktop>),
    KimiCli(Arc<KimiCli>),
    Glm(Arc<GlmOAuth>),
}

enum ResolvedProviderTarget {
    ChatGptPlan(ResolvedApiTarget),
    Fixed(ResolvedApiTarget),
    ChatGpt(ChatGptApiTarget),
    Xai(supergrok::SuperGrokApiTarget),
    Kimi(ResolvedApiTarget),
    KimiDesktop(ResolvedApiTarget),
    KimiCli(ResolvedApiTarget),
    Glm(GlmApiTarget),
}

impl ResolvedProviderTarget {
    fn api_target(&self) -> &ResolvedApiTarget {
        match self {
            Self::ChatGptPlan(target) => target,
            Self::Fixed(target) => target,
            Self::Kimi(target) | Self::KimiDesktop(target) | Self::KimiCli(target) => target,
            Self::Glm(target) => &target.target,
            Self::ChatGpt(target) => target.api_target(),
            Self::Xai(target) => &target.target,
        }
    }

    fn into_api_target(self) -> ResolvedApiTarget {
        match self {
            Self::ChatGptPlan(target) => target,
            Self::Fixed(target) => target,
            Self::Kimi(target) | Self::KimiDesktop(target) | Self::KimiCli(target) => target,
            Self::Glm(target) => target.target,
            Self::ChatGpt(target) => target.into_api_target(),
            Self::Xai(target) => target.target,
        }
    }

    fn ensure_account(&self, expected: &Option<String>) -> Result<(), ModelProviderError> {
        // The credential snapshot can change after the pre-call identity read.
        // Compare the account issued with the actual headers before dispatch.
        if matches!(self, Self::ChatGptPlan(_) | Self::ChatGpt(_)) {
            let ash_client::RequestIdentity::Account { account_id, .. } =
                self.api_target().binding().identity()
            else {
                unreachable!("ChatGPT targets always carry an account identity");
            };
            if expected.as_deref() != Some(account_id.as_str()) {
                return Err(ModelProviderError::Credential(
                    "the connection account changed or is no longer ready".into(),
                ));
            }
        }
        if let Self::Glm(target) = self
            && expected.as_deref() != Some(target.account_id.as_str())
        {
            return Err(ModelProviderError::Credential(
                "the connection account changed or is no longer ready".into(),
            ));
        }
        Ok(())
    }
}

impl ProviderTarget {
    async fn identity(&self) -> Result<Option<String>, ModelProviderError> {
        match self {
            Self::ChatGptPlan(auth) => auth
                .account_id()
                .map_err(|error| ModelProviderError::Credential(error.to_string())),
            Self::Fixed(_) => Ok(None),
            Self::ChatGpt(auth) => auth
                .model_execution_identity()
                .await
                .map_err(|error| ModelProviderError::Credential(error.to_string())),
            Self::Xai(auth) => auth
                .account_id()
                .map_err(|error| ModelProviderError::Credential(error.to_string())),
            Self::Kimi(auth) => auth
                .subscription_catalog_identity()
                .map_err(|error| ModelProviderError::Credential(error.to_string())),
            Self::KimiDesktop(_) | Self::KimiCli(_) => Ok(None),
            Self::Glm(auth) => auth
                .account_id()
                .map_err(|error| ModelProviderError::Credential(error.to_string())),
        }
    }

    fn endpoint(&self, direct: ApiEndpoint) -> ApiEndpoint {
        match self {
            Self::ChatGptPlan(_) => ApiEndpoint::ChatGptPlanResponses,
            Self::ChatGpt(_) => ApiEndpoint::ChatGptResponses,
            Self::Xai(_) => ApiEndpoint::XaiSubscriptionResponses,
            Self::Fixed(_)
            | Self::Kimi(_)
            | Self::KimiDesktop(_)
            | Self::KimiCli(_)
            | Self::Glm(_) => direct,
        }
    }

    async fn resolve_for_model(
        &self,
        model_id: &ModelId,
        cancellation: &CancellationToken,
    ) -> Result<ResolvedProviderTarget, ModelProviderError> {
        match self {
            Self::Glm(auth) => auth
                .model_api_target(model_id.as_str(), cancellation)
                .await
                .map(ResolvedProviderTarget::Glm)
                .map_err(|error| {
                    if cancellation.is_cancelled() {
                        ModelProviderError::Cancelled("model request cancelled".into())
                    } else {
                        ModelProviderError::Credential(error.to_string())
                    }
                }),
            _ => self.resolve().await,
        }
    }

    async fn resolve(&self) -> Result<ResolvedProviderTarget, ModelProviderError> {
        match self {
            Self::ChatGptPlan(auth) => auth
                .api_target()
                .await
                .map(ResolvedProviderTarget::ChatGptPlan)
                .map_err(|error| ModelProviderError::Credential(error.to_string())),
            Self::Fixed(target) => Ok(ResolvedProviderTarget::Fixed(target.clone())),
            Self::Kimi(auth) => auth
                .api_target()
                .await
                .map(ResolvedProviderTarget::Kimi)
                .map_err(|error| ModelProviderError::Credential(error.to_string())),
            Self::KimiDesktop(desktop) => desktop
                .api_target()
                .map(ResolvedProviderTarget::KimiDesktop)
                .map_err(|error| ModelProviderError::Credential(error.to_string())),
            Self::KimiCli(cli) => cli
                .api_target()
                .map(ResolvedProviderTarget::KimiCli)
                .map_err(|error| ModelProviderError::Credential(error.to_string())),
            Self::Glm(auth) => auth
                .api_target()
                .map(ResolvedProviderTarget::Glm)
                .map_err(|error| ModelProviderError::Credential(error.to_string())),
            Self::Xai(auth) => auth
                .api_target()
                .await
                .map(ResolvedProviderTarget::Xai)
                .map_err(|error| ModelProviderError::Credential(error.to_string())),
            Self::ChatGpt(auth) => auth
                .api_target()
                .await
                .map(ResolvedProviderTarget::ChatGpt)
                .map_err(|error| ModelProviderError::Credential(error.to_string())),
        }
    }

    async fn recover_unauthorized(
        &self,
        rejected: &ResolvedProviderTarget,
    ) -> Result<Option<ResolvedProviderTarget>, ModelProviderError> {
        match (self, rejected) {
            (Self::Xai(auth), ResolvedProviderTarget::Xai(rejected)) => auth
                .recover_unauthorized(rejected)
                .await
                .map(|target| target.map(ResolvedProviderTarget::Xai))
                .map_err(|error| ModelProviderError::Credential(error.to_string())),
            (Self::ChatGpt(auth), ResolvedProviderTarget::ChatGpt(rejected)) => auth
                .recover_unauthorized(rejected)
                .await
                .map(|target| target.map(ResolvedProviderTarget::ChatGpt))
                .map_err(|error| ModelProviderError::Credential(error.to_string())),
            _ => Ok(None),
        }
    }

    async fn note_rejected(&self, target: &ResolvedProviderTarget) {
        if let (Self::Xai(auth), ResolvedProviderTarget::Xai(target)) = (self, target) {
            auth.note_rejected(target).await;
        }
        if let (Self::ChatGpt(auth), ResolvedProviderTarget::ChatGpt(target)) = (self, target) {
            auth.note_rejected(target).await;
        }
    }
}

struct AttemptEvents<'a> {
    sink: &'a mut dyn ModelEventSink,
    emitted: bool,
}

// Only an HTTP 401 proves rejection before model execution. A similarly named
// error inside an accepted response stream must not cause the request to replay.
struct AttemptClient<'a> {
    client: &'a dyn OperationClient,
    unauthorized: AtomicBool,
}

impl<'a> AttemptClient<'a> {
    fn new(client: &'a dyn OperationClient) -> Self {
        Self {
            client,
            unauthorized: AtomicBool::new(false),
        }
    }

    fn observe(
        &self,
        result: Result<ClientResponse, ClientError>,
    ) -> Result<ClientResponse, ClientError> {
        if result
            .as_ref()
            .is_ok_and(|response| response.status() == 401)
        {
            self.unauthorized.store(true, Ordering::Relaxed);
        }
        result
    }

    fn was_unauthorized(&self) -> bool {
        self.unauthorized.load(Ordering::Relaxed)
    }
}

impl OperationClient for AttemptClient<'_> {
    fn execute_async<'a>(
        &'a self,
        request: &'a ClientRequest,
        cancellation: &'a CancellationToken,
        sink: Option<&'a mut dyn OperationStreamSink>,
    ) -> ash_client::OperationFuture<'a> {
        Box::pin(async move {
            self.observe(self.client.execute_async(request, cancellation, sink).await)
        })
    }
}

impl ModelEventSink for AttemptEvents<'_> {
    fn emit(&mut self, event: ModelStreamEvent) -> Result<(), ModelProviderError> {
        // Speculative review is not user-visible output and must not disable retries.
        self.emitted |= !matches!(event, ModelStreamEvent::ToolCallCompleted(_));
        self.sink.emit(event)
    }
}

#[derive(Clone)]
enum RemoteMeasurement {
    Enabled(ResolvedApiTarget),
    Authenticated(Arc<GlmOAuth>),
    Disabled,
}

#[derive(Clone)]
pub struct Provider {
    review_connector: Option<ash_websocket_client::WebSocketConnector>,
    review_session: Option<Arc<review_session::ReviewSession>>,
    definition: ProviderDefinition,
    config: NormalizedModelProviderConfig,
    models: ModelsManager,
    adapter: Arc<dyn ProviderAdapter>,
    target: ProviderTarget,
    account_identity: Option<String>,
    remote_measurement: RemoteMeasurement,
    client: Arc<dyn OperationClient>,
    diagnostics: Option<Arc<dyn ResponseDiagnosticSink>>,
}

impl Provider {
    async fn instantiate(
        definition: ProviderDefinition,
        config: NormalizedModelProviderConfig,
        models: ModelsManager,
        client: Arc<dyn OperationClient>,
        connection: ProviderConnection,
    ) -> Result<Self, ModelProviderError> {
        if definition.id != config.provider {
            return Err(ProviderConfigError::ProviderMismatch {
                configured: config.provider,
                selected: definition.id,
            }
            .into());
        }
        let adapter = providers::instantiate(definition.adapter, &config);
        let (target, remote_measurement) = match connection {
            ProviderConnection::ChatGptPlan { auth } => (
                ProviderTarget::ChatGptPlan(auth),
                RemoteMeasurement::Disabled,
            ),
            ProviderConnection::Direct {
                headers: credentials,
            } => {
                let mut headers = adapter.fixed_headers();
                headers.extend(credentials.invocation);
                let mut count_headers = adapter.fixed_headers();
                count_headers.extend(credentials.measurement);
                (
                    ProviderTarget::Fixed(ResolvedApiTarget::new(
                        config.base_url.clone(),
                        headers,
                        ash_client::RequestBinding::new(
                            ash_client::RequestPurpose::Model,
                            credentials.identity.clone(),
                        ),
                    )),
                    match &config.input_token_count {
                        Some(count) => RemoteMeasurement::Enabled(ResolvedApiTarget::new(
                            count.base_url.clone(),
                            count_headers,
                            ash_client::RequestBinding::new(
                                ash_client::RequestPurpose::InputTokenCount,
                                credentials.identity,
                            ),
                        )),
                        None => RemoteMeasurement::Disabled,
                    },
                )
            }
            ProviderConnection::Kimi { auth } => {
                (ProviderTarget::Kimi(auth), RemoteMeasurement::Disabled)
            }
            ProviderConnection::KimiDesktop { desktop } => (
                ProviderTarget::KimiDesktop(desktop),
                RemoteMeasurement::Disabled,
            ),
            ProviderConnection::KimiCli { cli } => {
                (ProviderTarget::KimiCli(cli), RemoteMeasurement::Disabled)
            }
            ProviderConnection::Glm { auth } => {
                let measurement = if auth.is_start_plan() {
                    RemoteMeasurement::Disabled
                } else {
                    RemoteMeasurement::Authenticated(Arc::clone(&auth))
                };
                (ProviderTarget::Glm(auth), measurement)
            }
            ProviderConnection::Xai { auth } => {
                (ProviderTarget::Xai(auth), RemoteMeasurement::Disabled)
            }
            ProviderConnection::ChatGpt { auth } => {
                (ProviderTarget::ChatGpt(auth), RemoteMeasurement::Disabled)
            }
        };
        Ok(Self {
            definition,
            config,
            models,
            adapter,
            account_identity: target.identity().await?,
            target,
            remote_measurement,
            client,
            diagnostics: None,
            review_connector: None,
            review_session: None,
        })
    }

    async fn prepare_request(
        &self,
        model: &Model,
        request: &ModelRequest,
    ) -> Result<ModelRequest, ModelProviderError> {
        let mut request = request.clone();
        if request.hosted_web_search
            && !matches!(
                self.web_search(model),
                ash_web_search::ModelWebSearch::Hosted
            )
        {
            return Err(ModelProviderError::InvalidRequest(
                "hosted web search is unavailable for this model connection".into(),
            ));
        }
        if let Some(reasoning) = &request.reasoning
            && !reasoning.effort.is_fixed()
            && (reasoning.effort == ash_protocol::ReasoningEffort::Ultra
                || self.config.provider.as_str() != "openai"
                || !model
                    .supported_reasoning_levels
                    .iter()
                    .any(|level| level.effort == reasoning.effort))
        {
            return Err(ModelProviderError::InvalidRequest(
                "unsupported reasoning preset for this connection".into(),
            ));
        }
        if self.config.ultra_models.contains(&model.id)
            && let Some(effort) = ultra_override_effort(self.config.provider.as_str(), model)
                .or_else(|| {
                    if request.reasoning.is_none() {
                        ultra_default_effort(self.config.provider.as_str(), model)
                    } else {
                        None
                    }
                })
        {
            request
                .reasoning
                .get_or_insert(ash_protocol::ReasoningConfig {
                    effort,
                    summary: false,
                })
                .effort = effort;
        }
        request.max_output_tokens = request.max_output_tokens.or(self.config.max_output_tokens);
        let acceleration = self.selected_acceleration(model).await?;
        // An explicit request may override the saved choice, but it cannot bypass this
        // connection's option restrictions. Default tiers are not acceleration choices.
        let declared = model.settings.acceleration_options();
        let available = self.acceleration_options(model).await?;
        let requested = request
            .service_tier
            .as_deref()
            .into_iter()
            .chain(request.speed.map(|speed| match speed {
                ash_protocol::ModelSpeed::Fast => "speed:fast",
            }));
        if requested.into_iter().any(|id| {
            declared.iter().any(|option| option.id == id)
                && !available.iter().any(|option| option.id == id)
        }) {
            return Err(ModelProviderError::InvalidRequest(
                "acceleration option is unavailable for this model connection".into(),
            ));
        }
        if request.service_tier.is_none() && self.config.connection.as_str() != "xai-subscription" {
            if request.speed.is_none()
                && let Some(acceleration) = acceleration
            {
                match acceleration {
                    ash_protocol::ModelAcceleration::ServiceTier { service_tier } => {
                        request.service_tier = Some(service_tier)
                    }
                    ash_protocol::ModelAcceleration::Speed { speed, .. } => {
                        request.speed = Some(speed)
                    }
                    ash_protocol::ModelAcceleration::Model { .. } => {}
                }
            }
            request.service_tier = request
                .service_tier
                .or_else(|| model.settings.default_service_tier.clone());
        }
        crate::request_settings::apply_settings(model, self.protocol(), &mut request)?;
        if let ProviderTarget::ChatGpt(auth) = &self.target {
            let access = auth
                .speed_access()
                .await
                .map_err(|error| ModelProviderError::Credential(error.to_string()))?;
            if match request.service_tier.as_deref() {
                Some("priority") => access.fast == Some(false),
                Some("ultrafast") => access.ultrafast != Some(true),
                _ => false,
            } {
                return Err(ModelProviderError::InvalidRequest(
                    "speed tier is unavailable for the current ChatGPT account".into(),
                ));
            }
        }
        crate::image_request::normalize_image_details(
            &mut request,
            model.capabilities.image_detail_original,
        );
        Ok(request)
    }

    async fn acceleration_options(
        &self,
        model: &Model,
    ) -> Result<Vec<ash_protocol::ModelAccelerationOption>, ModelProviderError> {
        let auth = match &self.target {
            ProviderTarget::ChatGpt(auth) => Some(auth.as_ref()),
            _ => None,
        };
        connection_acceleration_options(&self.config, model, auth).await
    }

    async fn selected_acceleration(
        &self,
        model: &Model,
    ) -> Result<Option<ash_protocol::ModelAcceleration>, ModelProviderError> {
        let Some(option) = self.config.model_acceleration.get(&model.id) else {
            return Ok(None);
        };
        if !self
            .acceleration_options(model)
            .await?
            .iter()
            .any(|entry| &entry.id == option)
        {
            return Err(ModelProviderError::InvalidRequest(
                "selected acceleration option is unavailable for this model connection".into(),
            ));
        }
        Ok(model.settings.resolve_acceleration(option))
    }

    fn web_search(&self, model: &Model) -> ash_web_search::ModelWebSearch {
        use ash_web_search::ModelWebSearch;
        let model_provider_info::EndpointPolicy::ProviderDefault { base_url } =
            &self.definition.endpoint
        else {
            return ModelWebSearch::Unavailable;
        };
        // Compatibility does not establish search support on proxies or subscription routes.
        if self.config.base_url != *base_url {
            return ModelWebSearch::Unavailable;
        }
        let connection = self.config.connection.as_str();
        let endpoint = self.target.endpoint(self.adapter.endpoint());
        // External Kimi model IDs come from signed-in catalogs. Validate the actual
        // service and its credential owner separately from the model endpoint.
        if endpoint == ApiEndpoint::OpenAiChatCompletions {
            match &self.target {
                ProviderTarget::KimiCli(cli) => {
                    return crate::web_search::kimi_external(
                        &self.config.connection,
                        cli.clone(),
                        &self.client,
                    );
                }
                ProviderTarget::KimiDesktop(desktop) => {
                    return crate::web_search::kimi_external(
                        &self.config.connection,
                        desktop.clone(),
                        &self.client,
                    );
                }
                _ => {}
            }
        }
        let spec = |id: &str| {
            model_provider_info::STATIC_MODEL_CATALOG
                .iter()
                .find(|spec| {
                    spec.provider_id == self.config.provider.as_str() && spec.model_id == id
                })
        };
        match (connection, endpoint) {
            ("openai" | "xai" | "meta", ApiEndpoint::OpenAiResponses)
            | ("chatgpt-subscription", ApiEndpoint::ChatGptResponses)
            | ("chatgpt-plan", ApiEndpoint::ChatGptPlanResponses)
            | ("anthropic", ApiEndpoint::AnthropicMessages)
                if spec(self.upstream_model(model))
                    .is_some_and(|spec| spec.hosted_web_search == Some(true)) =>
            {
                ModelWebSearch::Hosted
            }
            // Standalone search does not send a model ID. Acceleration aliases such as
            // kimi-for-coding-highspeed use the same API as their catalog model.
            _ if spec(model.id.as_str()).is_none() => ModelWebSearch::Unavailable,
            ("google", ApiEndpoint::OpenAiChatCompletions) => {
                let ProviderTarget::Fixed(target) = &self.target else {
                    return ModelWebSearch::Unavailable;
                };
                crate::web_search::google::for_model(
                    &self.config.connection,
                    self.upstream_model(model),
                    target,
                    &self.client,
                )
            }
            ("bigmodel-coding-plan" | "zai-coding-plan", ApiEndpoint::OpenAiChatCompletions) => {
                let (ProviderTarget::Glm(auth), Some(account)) =
                    (&self.target, &self.account_identity)
                else {
                    return ModelWebSearch::Unavailable;
                };
                crate::web_search::glm_coding::for_account(connection, auth, account)
            }
            ("kimi-subscription", ApiEndpoint::OpenAiChatCompletions) => {
                let (ProviderTarget::Kimi(auth), Some(account)) =
                    (&self.target, &self.account_identity)
                else {
                    return ModelWebSearch::Unavailable;
                };
                crate::web_search::kimi_code(auth, account, &self.client)
            }
            _ => {
                let ProviderTarget::Fixed(target) = &self.target else {
                    return ModelWebSearch::Unavailable;
                };
                crate::web_search::for_connection(
                    &self.config.connection,
                    endpoint,
                    target,
                    &self.client,
                )
            }
        }
    }

    fn upstream_model<'a>(&'a self, model: &'a Model) -> &'a str {
        let id = if let Some(option) = self.config.model_acceleration.get(&model.id)
            && let Some(ash_protocol::ModelAcceleration::Model { model, .. }) = model
                .settings
                .acceleration
                .as_ref()
                .filter(|acceleration| acceleration.id() == *option)
        {
            model.as_str()
        } else {
            model.id.as_str()
        };
        self.config.upstream_model(id)
    }

    fn is_start_plan(&self) -> bool {
        matches!(&self.target, ProviderTarget::Glm(auth) if auth.is_start_plan())
    }

    pub fn id(&self) -> &ProviderId {
        &self.definition.id
    }

    pub fn definition(&self) -> &ProviderDefinition {
        &self.definition
    }

    pub fn config(&self) -> &NormalizedModelProviderConfig {
        &self.config
    }

    pub fn protocol(&self) -> ApiProtocol {
        self.target.endpoint(self.adapter.endpoint()).protocol()
    }

    pub async fn build_model(
        &self,
        model_id: &ModelId,
    ) -> Result<Arc<dyn ModelInvoker>, ModelProviderError> {
        let model = self.resolve_model(model_id).await?;
        Ok(Arc::new(RegisteredModelInvoker {
            provider: self.clone(),
            model,
        }))
    }

    pub async fn complete(
        &self,
        model_id: &ModelId,
        request: &ModelRequest,
    ) -> Result<ModelResponse, ModelProviderError> {
        self.complete_with_cancellation(model_id, request, &CancellationSource::new().token())
            .await
    }

    pub async fn complete_with_cancellation(
        &self,
        model_id: &ModelId,
        request: &ModelRequest,
        cancellation: &CancellationToken,
    ) -> Result<ModelResponse, ModelProviderError> {
        self.execute_with_cancellation(model_id, request, cancellation, &mut DiscardModelEvents)
            .await
    }

    pub async fn stream_with_cancellation(
        &self,
        model_id: &ModelId,
        request: &ModelRequest,
        cancellation: &CancellationToken,
        sink: &mut dyn ModelEventSink,
    ) -> Result<ModelResponse, ModelProviderError> {
        check_cancellation(cancellation)?;
        if self.definition.output_transport == ModelOutputTransport::Unary {
            return Err(ModelProviderError::Unavailable(
                "the configured model endpoint does not support streaming".into(),
            ));
        }
        self.execute_with_cancellation(model_id, request, cancellation, sink)
            .await
    }

    async fn execute_with_cancellation(
        &self,
        model_id: &ModelId,
        request: &ModelRequest,
        cancellation: &CancellationToken,
        sink: &mut dyn ModelEventSink,
    ) -> Result<ModelResponse, ModelProviderError> {
        let model = self.resolve_model(model_id).await?;
        self.execute_model_async(&model, request, cancellation, sink)
            .await
    }

    // Bound runtimes use their captured metadata; discovery cannot rewrite an accepted call.

    async fn execute_model_async(
        &self,
        model: &Model,
        request: &ModelRequest,
        cancellation: &CancellationToken,
        sink: &mut dyn ModelEventSink,
    ) -> Result<ModelResponse, ModelProviderError> {
        let diagnostic = DiagnosticClient::new(
            self.client.clone(),
            self.diagnostics.clone(),
            ResponseOperation::Model,
        );
        let result = async {
            // Catalog metadata is frozen; credentials remain revocable for every invocation.
            self.ensure_account().await?;
            let request = self.prepare_request(model, request).await?;
            check_cancellation(cancellation)?;
            let target = self
                .target
                .resolve_for_model(&model.id, cancellation)
                .await?;
            check_cancellation(cancellation)?;
            target.ensure_account(&self.account_identity)?;
            let attempt_client = AttemptClient::new(&diagnostic);
            let mut attempt = AttemptEvents {
                sink,
                emitted: false,
            };
            let response = self
                .execute_attempt(
                    &target,
                    model,
                    &request,
                    &attempt_client,
                    cancellation,
                    &mut attempt,
                )
                .await;
            if matches!(
                response,
                Err(ModelProviderError::AuthFailed(_)
                    | ModelProviderError::Api(ash_api::ApiError::HttpStatus(401)))
            ) && !attempt.emitted
                && attempt_client.was_unauthorized()
            {
                check_cancellation(cancellation)?;
                let recovered = self.target.recover_unauthorized(&target).await;
                diagnostic.recovery(match &recovered {
                    Ok(Some(_)) => AuthRecovery::CredentialsRecovered,
                    Ok(None) => AuthRecovery::Unavailable,
                    Err(_) => AuthRecovery::Failed,
                });
                if let Some(renewed) = recovered? {
                    renewed.ensure_account(&self.account_identity)?;
                    let retry_client = AttemptClient::new(&diagnostic);
                    let response = self
                        .execute_attempt(
                            &renewed,
                            model,
                            &request,
                            &retry_client,
                            cancellation,
                            &mut attempt,
                        )
                        .await;
                    if matches!(
                        response,
                        Err(ModelProviderError::AuthFailed(_)
                            | ModelProviderError::Api(ash_api::ApiError::HttpStatus(401)))
                    ) && retry_client.was_unauthorized()
                    {
                        self.target.note_rejected(&renewed).await;
                    }
                    check_cancellation(cancellation)?;
                    return response;
                }
                self.target.note_rejected(&target).await;
            }
            check_cancellation(cancellation)?;
            response
        }
        .await;
        diagnostic.finish(&result);
        result
    }

    async fn execute_attempt(
        &self,
        target: &ResolvedProviderTarget,
        model: &Model,
        request: &ModelRequest,
        client: &dyn OperationClient,
        cancellation: &CancellationToken,
        sink: &mut dyn ModelEventSink,
    ) -> Result<ModelResponse, ModelProviderError> {
        use sha2::Digest;
        let endpoint = self.target.endpoint(self.adapter.endpoint());
        let model = self.upstream_model(model);
        let mut digest = sha2::Sha256::new();
        let mut hash = |value: &str| {
            digest.update((value.len() as u64).to_be_bytes());
            digest.update(value.as_bytes());
        };
        hash(self.id().as_str());
        hash(&format!("{endpoint:?}"));
        hash(model);
        match target {
            ResolvedProviderTarget::Xai(target) => hash(&target.account_id),
            _ => {
                hash(target.api_target().base_url());
                for header in target.api_target().headers() {
                    hash(header.name());
                    hash(header.value());
                }
            }
        }
        let scope = format!("{:x}", digest.finalize());
        let mut request = request.clone();
        let mut retained_prefix: u32 = 0;
        let mut index = 0;
        request.input.retain(|item| {
            let keep = match item {
                InputItem::Reasoning(state) => {
                    endpoint.protocol() == ApiProtocol::OpenAiResponses && state.scope == scope
                }
                _ => true,
            };
            if keep
                && request
                    .prompt_cache_prefix_end
                    .is_some_and(|end| index <= end)
            {
                retained_prefix += 1;
            }
            index += 1;
            keep
        });
        request.prompt_cache_prefix_end = retained_prefix.checked_sub(1);
        let target = target.api_target();
        if let Some(session) = &self.review_session
            && let Some(response) = session.invoke(target, &request, cancellation, sink).await
        {
            return response;
        }
        let options = ApiRequestOptions {
            system_prelude: if self.is_start_plan() {
                providers::start_plan::SYSTEM_PRELUDE
            } else {
                &[]
            },
        };
        let mut response = match self.definition.output_transport {
            ModelOutputTransport::NativeStreaming => {
                stream_endpoint(
                    endpoint,
                    target,
                    model,
                    &request,
                    options,
                    client,
                    cancellation,
                    sink,
                )
                .await
            }
            ModelOutputTransport::Unary => endpoint
                .complete_with_options(target, model, &request, options, client, cancellation)
                .await
                .map_err(Into::into),
        }?;
        for item in &mut response.output {
            if let OutputItem::ReasoningState(state) = item {
                state.scope = scope.clone();
            }
        }
        Ok(response)
    }

    pub async fn input_token_measurement_capability(
        &self,
        model_id: &ModelId,
    ) -> Result<ContextTokenMeasurementCapability, ModelProviderError> {
        let model = self.resolve_model(model_id).await?;
        Ok(self.model_input_token_measurement_capability(&model))
    }

    fn model_input_token_measurement_capability(
        &self,
        model: &Model,
    ) -> ContextTokenMeasurementCapability {
        match self.remote_measurement {
            RemoteMeasurement::Disabled => ContextTokenMeasurementCapability::Unavailable,
            RemoteMeasurement::Enabled(_) | RemoteMeasurement::Authenticated(_) => self
                .adapter
                .input_token_measurement_capability(model.id.as_str()),
        }
    }

    pub async fn measure_input_with_cancellation(
        &self,
        model_id: &ModelId,
        request: &ModelRequest,
        cancellation: &CancellationToken,
    ) -> Result<ContextTokenMeasurementOutcome, ModelProviderError> {
        let model = self.resolve_model(model_id).await?;
        self.measure_model_with_cancellation(&model, request, cancellation)
            .await
    }

    async fn measure_model_with_cancellation(
        &self,
        model: &Model,
        request: &ModelRequest,
        cancellation: &CancellationToken,
    ) -> Result<ContextTokenMeasurementOutcome, ModelProviderError> {
        self.ensure_account().await?;
        let request = self.prepare_request(model, request).await?;
        check_cancellation(cancellation)?;
        let target = match &self.remote_measurement {
            RemoteMeasurement::Enabled(target) => target.clone(),
            RemoteMeasurement::Authenticated(auth) => {
                let target = ResolvedProviderTarget::Glm({
                    let auth = auth.clone();
                    credential_task(move || {
                        auth.input_token_count_target()
                            .map_err(|error| ModelProviderError::Credential(error.to_string()))
                    })
                    .await?
                });
                target.ensure_account(&self.account_identity)?;
                target.into_api_target()
            }
            RemoteMeasurement::Disabled => return Ok(ContextTokenMeasurementOutcome::Unavailable),
        };
        let diagnostic = DiagnosticClient::new(
            self.client.clone(),
            self.diagnostics.clone(),
            ResponseOperation::InputTokenCount,
        );
        let result = self
            .adapter
            .measure_input(
                &target,
                self.upstream_model(model),
                &request,
                &diagnostic,
                cancellation,
            )
            .await;
        diagnostic.finish(&result);
        check_cancellation(cancellation)?;
        match result {
            Ok(outcome) => Ok(outcome),
            Err(ModelProviderError::Cancelled(message)) => {
                Err(ModelProviderError::Cancelled(message))
            }
            Err(_) => Ok(ContextTokenMeasurementOutcome::Unavailable),
        }
    }

    async fn ensure_account(&self) -> Result<(), ModelProviderError> {
        if self.target.identity().await? != self.account_identity {
            return Err(ModelProviderError::Credential(
                "the connection account changed or is no longer ready".into(),
            ));
        }
        Ok(())
    }

    async fn resolve_model(&self, model_id: &ModelId) -> Result<Model, ModelProviderError> {
        self.ensure_account().await?;
        let model_ref = ModelRef::new(self.definition.id.clone(), model_id.clone());
        // The provider registry seeds built-in membership independently of remote listings.
        // Resolve through its catalog so every transport observes the same declarations.
        let mut model = self
            .models
            .resolve_static(&model_ref, &ModelRequirements::agent())
            .map(|resolved| resolved.entry().info().clone())
            .map_err(model_resolution_error)?;
        model.access = match self.config.access_mode {
            ProviderAccessMode::Api => ash_protocol::ModelAccess::ApiKey,
            ProviderAccessMode::Subscription => ash_protocol::ModelAccess::Subscription,
        };
        Ok(model)
    }
}

/// The local evidence used by automatic connection selection.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ProviderConnectionSelection {
    Selected,
    LowerPriority {
        selected_connection: ash_protocol::ModelConnectionId,
    },
    CredentialsNotReady,
    ConfigurationRequired,
    Disconnected,
}

/// One resolution supplies both invocation bindings and connection diagnostics.
pub struct ProviderConnectionResolution {
    pub preferred: BTreeMap<ProviderId, ModelProviderConfig>,
    pub reasons: BTreeMap<ash_protocol::ModelConnectionId, ProviderConnectionSelection>,
}

/// Process-local runtime that instantiates declarative provider configuration.
#[derive(Clone)]
pub struct ModelProviderRuntime {
    review_connector: Option<ash_websocket_client::WebSocketConnector>,
    configs: ProviderConfigRegistry,
    models: ModelsManager,
    client: Arc<dyn OperationClient>,
    credentials: Option<ProviderCredentialService>,
    chatgpt_oauth: Option<Arc<ChatGptOAuth>>,
    chatgpt_plan: Option<Arc<ChatGptPlanOAuth>>,
    kimi_oauth: Option<Arc<KimiOAuth>>,
    kimi_desktop: Option<Arc<KimiDesktop>>,
    kimi_cli: Option<Arc<KimiCli>>,
    supergrok_oauth: Option<Arc<supergrok::SuperGrokOAuth>>,
    glm_accounts: BTreeMap<String, Arc<GlmOAuth>>,
    diagnostics: Option<Arc<dyn ResponseDiagnosticSink>>,
}

fn ultra_override_effort(provider: &str, model: &Model) -> Option<ash_protocol::ReasoningEffort> {
    if provider == "openai" {
        model_provider_info::effective_ultra_reasoning_effort(provider, model)
    } else {
        None
    }
}

fn ultra_default_effort(provider: &str, model: &Model) -> Option<ash_protocol::ReasoningEffort> {
    if provider == "anthropic" {
        model_provider_info::effective_ultra_reasoning_effort(provider, model)
    } else {
        None
    }
}

impl ModelProviderRuntime {
    /// Catalog projection of the effort that Ultra applies even to an explicit selection.
    pub fn ultra_override_reasoning_effort(
        config: &ModelProviderConfig,
        model: &Model,
    ) -> Option<ash_protocol::ReasoningEffort> {
        if config.ultra_mode(model) == Some(true) {
            ultra_override_effort(config.provider.as_str(), model)
        } else {
            None
        }
    }

    /// Resolve the Ultra default before the ordinary model fallback consumes the absence
    /// of an explicit effort. Catalog presentation continues to use the ordinary default.
    pub fn ultra_default_reasoning_effort(
        config: &ModelProviderConfig,
        model: &Model,
    ) -> Option<ash_protocol::ReasoningEffort> {
        if config.ultra_mode(model) == Some(true) {
            ultra_default_effort(config.provider.as_str(), model)
        } else {
            None
        }
    }

    /// Admits subscription dictation independently of the selected text model or API key.
    pub async fn codex_dictation(
        &self,
    ) -> Result<ash_chatgpt::ChatGptDictation, ModelProviderError> {
        let auth = self.chatgpt_oauth.as_ref().ok_or_else(|| {
            ModelProviderError::Credential("CodexDictationAuthenticationRequired".into())
        })?;
        ash_chatgpt::ChatGptDictation::new(Arc::clone(auth))
            .await
            .map_err(|error| ModelProviderError::Credential(error.to_string()))
    }

    /// Resolves a connection through the same registry used by model requests.
    pub fn connection_endpoint(
        &self,
        config: &ModelProviderConfig,
    ) -> Result<String, ModelProviderError> {
        Ok(self
            .with_configs([config])?
            .configs
            .normalize(config)?
            .base_url)
    }

    /// Chooses one ready connection per model vendor before an invocation is bound.
    /// Credential changes affect later bindings; a running invocation keeps its own connection.
    /// Readiness proves local credentials only; upstream plan eligibility is checked by the call.
    /// Unreadable credentials make only their connection unready. Binding that connection
    /// directly still reports its credential error instead of changing authentication or storage.
    pub async fn preferred_connections(
        &self,
        configs: &BTreeMap<ash_protocol::ModelConnectionId, ModelProviderConfig>,
    ) -> Result<BTreeMap<ProviderId, ModelProviderConfig>, ModelProviderError> {
        Ok(self.resolve_connection_selection(configs).await?.preferred)
    }

    /// Explains the same profile-level selection used to bind an automatic invocation.
    pub async fn resolve_connection_selection(
        &self,
        configs: &BTreeMap<ash_protocol::ModelConnectionId, ModelProviderConfig>,
    ) -> Result<ProviderConnectionResolution, ModelProviderError> {
        let runtime = self.with_configs(configs.values())?;
        let mut selected: BTreeMap<ProviderId, (u8, ModelProviderConfig)> = BTreeMap::new();
        let mut reasons = BTreeMap::new();
        let mut ready_connections = Vec::new();
        let connections = runtime.configs.connections();
        let needs_config = |id: &ash_protocol::ModelConnectionId| {
            id.as_str() == "openai-compatible" && !configs.contains_key(id)
        };
        let configured = runtime.credentials.as_ref().map(|credentials| {
            credentials.configured_api_keys(
                connections
                    .iter()
                    .filter(|connection| {
                        connection.runtime
                            == model_provider_info::ModelConnectionRuntime::ProviderApi
                            && connection.transport.api_key_policy
                                != model_provider_info::ApiKeyPolicy::Unsupported
                            && !needs_config(&connection.id)
                    })
                    .map(|connection| &connection.id),
            )
        });
        let mut glm_ready = None;
        for connection in connections {
            let check_key = |credentials: &ProviderCredentialService| match configured
                .as_ref()
                .and_then(|flags| flags.get(&connection.id))
            {
                Some(flag) => Ok(*flag),
                None => credentials.api_key_configured(&connection.id),
            };
            if needs_config(&connection.id) {
                reasons.insert(
                    connection.id,
                    ProviderConnectionSelection::ConfigurationRequired,
                );
                continue;
            }
            let ready = match connection.id.as_str() {
                "chatgpt-plan" => runtime
                    .chatgpt_plan
                    .as_ref()
                    .is_some_and(|auth| auth.account_id().is_ok_and(|id| id.is_some())),
                "chatgpt-subscription" => match &runtime.chatgpt_oauth {
                    Some(auth) => auth
                        .model_execution_identity()
                        .await
                        .is_ok_and(|id| id.is_some()),
                    None => false,
                },
                "kimi-subscription" => match &runtime.kimi_oauth {
                    Some(auth) => auth.subscription_ready().is_ok_and(|ready| ready),
                    None => false,
                },
                "kimi-desktop" => runtime
                    .kimi_desktop
                    .as_ref()
                    .is_some_and(|desktop| desktop.is_ready()),
                "kimi-cli" => runtime.kimi_cli.as_ref().is_some_and(|cli| cli.is_ready()),
                "xai-subscription" => match &runtime.supergrok_oauth {
                    Some(auth) => auth.subscription_ready().is_ok_and(|ready| ready),
                    None => false,
                },
                "bigmodel-coding-plan"
                | "zai-coding-plan"
                | "bigmodel-start-plan"
                | "zai-start-plan" => glm_ready
                    .get_or_insert_with(|| {
                        GlmOAuth::ready_connections(runtime.glm_accounts.values().map(Arc::as_ref))
                    })
                    .contains(&connection.id.as_str()),
                _ => match connection.transport.api_key_policy {
                    model_provider_info::ApiKeyPolicy::Unsupported => true,
                    model_provider_info::ApiKeyPolicy::Optional => runtime
                        .credentials
                        .as_ref()
                        .is_none_or(|credentials| check_key(credentials).is_ok()),
                    model_provider_info::ApiKeyPolicy::Required => {
                        runtime.credentials.as_ref().is_some_and(|credentials| {
                            check_key(credentials).is_ok_and(|configured| configured)
                        })
                    }
                },
            };
            if !ready {
                let reason = if connection.id.as_str() == "kimi-desktop"
                    && runtime
                        .kimi_desktop
                        .as_ref()
                        .is_some_and(|desktop| desktop.can_reconnect())
                {
                    ProviderConnectionSelection::Disconnected
                } else {
                    ProviderConnectionSelection::CredentialsNotReady
                };
                reasons.insert(connection.id, reason);
                continue;
            }
            ready_connections.push((connection.id.clone(), connection.provider.clone()));
            let rank = model_provider_info::connection_priority(&connection.id);
            let provider = connection.provider;
            if selected
                .get(&provider)
                .is_some_and(|(current, _)| *current <= rank)
            {
                continue;
            }
            let config = configs
                .get(&connection.id)
                .cloned()
                .unwrap_or_else(|| ModelProviderConfig::for_connection(connection.id));
            selected.insert(provider, (rank, config));
        }
        for (connection, provider) in ready_connections {
            let preferred = &selected[&provider].1.connection;
            let selection = if &connection == preferred {
                ProviderConnectionSelection::Selected
            } else {
                ProviderConnectionSelection::LowerPriority {
                    selected_connection: preferred.clone(),
                }
            };
            reasons.insert(connection, selection);
        }
        Ok(ProviderConnectionResolution {
            preferred: selected
                .into_iter()
                .map(|(provider, (_, config))| (provider, config))
                .collect(),
            reasons,
        })
    }

    /// Creates an immutable runtime for the exact persisted connection definitions.
    pub fn with_configs<'a>(
        &self,
        configs: impl IntoIterator<Item = &'a ModelProviderConfig>,
    ) -> Result<Self, ModelProviderError> {
        let configs = self.configs.with_configs(configs)?;
        let mut runtime = self.clone();
        runtime.models = self.models.with_registry(configs.clone());
        runtime.credentials = self
            .credentials
            .as_ref()
            .map(|credentials| credentials.with_registry(configs.clone()));
        runtime.configs = configs;
        Ok(runtime)
    }
    pub fn new(configs: ProviderConfigRegistry) -> Self {
        Self::with_client(
            configs,
            Arc::new(LazyOperationClient::new(production_client)),
        )
    }

    pub fn with_client(configs: ProviderConfigRegistry, client: Arc<dyn OperationClient>) -> Self {
        let models = ModelsManager::new(configs.clone());
        Self {
            configs,
            models,
            client,
            credentials: None,
            chatgpt_oauth: None,
            chatgpt_plan: None,
            kimi_oauth: None,
            kimi_desktop: None,
            kimi_cli: None,
            supergrok_oauth: None,
            glm_accounts: BTreeMap::new(),
            diagnostics: None,
            review_connector: None,
        }
    }

    pub fn with_secrets(configs: ProviderConfigRegistry, secrets: Arc<dyn SecretStore>) -> Self {
        Self::with_client_and_secrets(
            configs,
            Arc::new(LazyOperationClient::new(production_client)),
            secrets,
        )
    }

    pub fn with_client_and_secrets(
        configs: ProviderConfigRegistry,
        client: Arc<dyn OperationClient>,
        secrets: Arc<dyn SecretStore>,
    ) -> Self {
        let models = ModelsManager::new(configs.clone());
        let credentials = ProviderCredentialService::new(configs.clone(), Arc::clone(&secrets));
        Self {
            configs,
            models,
            client,
            credentials: Some(credentials),
            chatgpt_oauth: None,
            chatgpt_plan: None,
            kimi_oauth: None,
            kimi_desktop: None,
            kimi_cli: None,
            supergrok_oauth: None,
            glm_accounts: BTreeMap::new(),
            diagnostics: None,
            review_connector: None,
        }
    }

    pub fn with_catalog_cache(mut self, directory: PathBuf) -> Self {
        self.models = self.models.with_disk_cache(directory);
        self
    }

    /// Installs the xAI subscription credential authority.
    pub fn with_supergrok_oauth(mut self, auth: Arc<supergrok::SuperGrokOAuth>) -> Self {
        self.supergrok_oauth = Some(auth);
        self
    }

    /// Installs the independent Coding Plan and Start Plan account authorities.
    pub fn with_glm_accounts(mut self, accounts: impl IntoIterator<Item = Arc<GlmOAuth>>) -> Self {
        self.glm_accounts = accounts
            .into_iter()
            .map(|auth| (auth.connection_id().into(), auth))
            .collect();
        self
    }

    /// Installs the Kimi Code OAuth authority used by subscription model rows.
    pub fn with_kimi_oauth(mut self, kimi_oauth: Arc<KimiOAuth>) -> Self {
        self.kimi_oauth = Some(kimi_oauth);
        self
    }

    /// Installs the read-only connection to Kimi Desktop's separate Code gateway.
    pub fn with_kimi_desktop(mut self, desktop: Arc<KimiDesktop>) -> Self {
        self.kimi_desktop = Some(desktop);
        self
    }

    pub async fn read_kimi_desktop_usage(
        &self,
        cancellation: &CancellationToken,
    ) -> Result<ash_kimi::DesktopUsage, ash_kimi::KimiError> {
        let Some(desktop) = &self.kimi_desktop else {
            return Ok(ash_kimi::DesktopUsage::default());
        };
        desktop.read_usage(self.client.as_ref(), cancellation).await
    }

    fn kimi_desktop_connection(&self) -> Result<&KimiDesktop, ModelProviderError> {
        self.kimi_desktop.as_deref().ok_or_else(|| {
            ModelProviderError::Credential("Kimi Desktop connection is unavailable".into())
        })
    }

    pub async fn set_kimi_desktop_renewal(
        &self,
        scope: &str,
        enabled: bool,
    ) -> Result<(), ModelProviderError> {
        self.kimi_desktop_connection()?
            .set_membership_renewal(scope, enabled)
            .await
            .map_err(|error| ModelProviderError::Credential(error.to_string()))
    }

    pub async fn set_kimi_desktop_reuse(&self, enabled: bool) -> Result<(), ModelProviderError> {
        self.kimi_desktop_connection()?
            .set_reuse_enabled(enabled)
            .await
            .map_err(|error| ModelProviderError::Credential(error.to_string()))
    }

    pub fn with_kimi_cli(mut self, cli: Arc<KimiCli>) -> Self {
        self.kimi_cli = Some(cli);
        self
    }

    /// Installs the ChatGPT OAuth authority used by subscription model rows.
    pub fn with_chatgpt_oauth(mut self, chatgpt_oauth: Arc<ChatGptOAuth>) -> Self {
        self.chatgpt_oauth = Some(chatgpt_oauth);
        self
    }

    pub fn with_chatgpt_plan(mut self, auth: Arc<ChatGptPlanOAuth>) -> Self {
        self.chatgpt_plan = Some(auth);
        self
    }

    pub async fn probe_connection_async(
        &self,
        config: &ModelProviderConfig,
        api_key: Option<Vec<u8>>,
        model: Option<&str>,
    ) -> Result<Option<Vec<String>>, ModelProviderError> {
        // Use the real subscription adapter and account, including provider-specific authentication.
        if let Some(id) = model
            && api_key.is_none()
            && config.access_mode() == ProviderAccessMode::Subscription
        {
            let id = ModelId::new(id)
                .map_err(|error| ModelProviderError::InvalidRequest(error.to_string()))?;
            let runtime = self.clone();
            let config = config.clone();
            let (provider, info) = {
                let provider = runtime.instantiate(&config).await?;
                let info = match runtime.catalog_binding(&config).await? {
                    Some(binding) => provider
                        .models
                        .resolve(binding.scope(), &id, &ModelRequirements::agent())
                        .map(|entry| entry.entry().info().clone())
                        .map_err(model_resolution_error)?,
                    None => provider.resolve_model(&id).await?,
                };
                (provider, info)
            };
            let mut request = ModelRequest::text("Reply with OK.");
            request.max_output_tokens = Some(1024);
            provider
                .execute_model_async(
                    &info,
                    &request,
                    &CancellationSource::new().token(),
                    &mut DiscardModelEvents,
                )
                .await?;
            return Ok(None);
        }
        let diagnostic = DiagnosticClient::new(
            self.client.clone(),
            self.diagnostics.clone(),
            ResponseOperation::ConnectionProbe,
        );
        let result = async {
            let runtime = self.with_configs([config])?;
            let normalized = runtime.configs.normalize(config)?;
            let definition = runtime
                .configs
                .get(&config.provider)
                .expect("validated provider");
            let adapter = providers::instantiate(definition.adapter, &normalized);
            let credentials = match api_key {
                Some(key) => {
                    let credentials = ProviderCredentialService::new(
                        runtime.configs.clone(),
                        Arc::new(ash_secrets::MemorySecretStore::default()),
                    );
                    credentials
                        .set_api_key(&config.connection, key)
                        .map_err(|error| ModelProviderError::Credential(error.to_string()))?;
                    Some(credentials)
                }
                None => runtime.credentials.clone(),
            };
            let connection = config.connection.clone();
            let authentication = credential_task(move || {
                credentials
                    .as_ref()
                    .map(|credentials| credentials.request_authentication(&connection))
                    .transpose()
                    .map_err(|error| ModelProviderError::Credential(error.to_string()))
            })
            .await?
            .unwrap_or_default();
            let target = authentication
                .into_target(normalized.base_url.clone())
                .with_headers(adapter.fixed_headers())?;
            let cancellation = CancellationSource::new();
            if let Some(model) = model {
                ModelId::new(model)
                    .map_err(|error| ModelProviderError::InvalidRequest(error.to_string()))?;
                let mut request = ModelRequest::text("Reply with OK.");
                request.max_output_tokens = Some(1024);
                let endpoint = adapter.endpoint();
                let model = normalized.upstream_model(model);
                match definition.output_transport {
                    ModelOutputTransport::NativeStreaming => {
                        stream_endpoint(
                            endpoint,
                            &target,
                            model,
                            &request,
                            ApiRequestOptions::default(),
                            &diagnostic,
                            &cancellation.token(),
                            &mut DiscardModelEvents,
                        )
                        .await?
                    }
                    ModelOutputTransport::Unary => {
                        endpoint
                            .complete_with_options(
                                &target,
                                model,
                                &request,
                                ApiRequestOptions::default(),
                                &diagnostic,
                                &cancellation.token(),
                            )
                            .await?
                    }
                };
                return Ok(None);
            }
            let endpoint = adapter.endpoint();
            let (target, model_list_path) = if matches!(
                endpoint,
                ApiEndpoint::AnthropicMessages | ApiEndpoint::AnthropicMessagesAtBase
            ) {
                crate::catalog::anthropic_model_list_target(target, endpoint)?
            } else {
                (target, "models")
            };
            let request = target
                .request(
                    ash_http_client::HttpMethod::Get,
                    target
                        .endpoint(model_list_path)
                        .map_err(|error| ModelProviderError::InvalidRequest(error.to_string()))?,
                    Vec::new(),
                    Vec::new(),
                )
                .map_err(|error| ModelProviderError::InvalidRequest(error.to_string()))?;
            let response = diagnostic
                .execute_async(&request, &cancellation.token(), None)
                .await
                .map_err(|error| ModelProviderError::Unavailable(error.to_string()))?;
            if !(200..300).contains(&response.status()) {
                return Err(ash_api::ApiError::HttpStatus(response.status()).into());
            }
            let value: serde_json::Value = serde_json::from_slice(response.body())
                .map_err(|_| ModelProviderError::InvalidResponse("Invalid model list".into()))?;
            let rows = value
                .get("data")
                .and_then(serde_json::Value::as_array)
                .ok_or_else(|| {
                    ModelProviderError::InvalidResponse("Expected a model data list".into())
                })?;
            let mut models = Vec::new();
            for row in rows {
                let id = row
                    .get("id")
                    .and_then(serde_json::Value::as_str)
                    .ok_or_else(|| {
                        ModelProviderError::InvalidResponse("Model entry has no ID".into())
                    })?;
                ModelId::new(id)
                    .map_err(|error| ModelProviderError::InvalidResponse(error.to_string()))?;
                if !models.iter().any(|existing| existing == id) {
                    models.push(id.to_owned());
                }
            }
            Ok(Some(models))
        }
        .await;
        diagnostic.finish(&result);
        result
    }

    /// Installs the product-owned bounded diagnostic destination.
    pub fn with_response_diagnostics(
        mut self,
        diagnostics: Arc<dyn ResponseDiagnosticSink>,
    ) -> Self {
        self.diagnostics = Some(diagnostics);
        self
    }

    pub fn builtin() -> Self {
        Self::new(ProviderConfigRegistry::builtin())
    }

    /// Allows isolated review sockets on the host's network policy. Injected HTTP clients
    /// remain the only transport unless the host explicitly supplies a connector.
    pub fn with_review_connector(
        mut self,
        connector: ash_websocket_client::WebSocketConnector,
    ) -> Self {
        self.review_connector = Some(connector);
        self
    }

    pub fn builtin_with_client(client: Arc<dyn OperationClient>) -> Self {
        Self::with_client(ProviderConfigRegistry::builtin(), client)
    }

    /// Returns the shared catalog manager used by this runtime for model resolution.
    pub fn models_manager(&self) -> ModelsManager {
        self.models.clone()
    }

    pub fn models_manager_for_config(
        &self,
        config: &ModelProviderConfig,
    ) -> Result<ModelsManager, ModelProviderError> {
        let registry = self.configs.with_configs([config])?;
        Ok(self.models.with_registry(registry))
    }

    /// Resolves a dynamic model catalog source for one immutable provider configuration.
    pub async fn catalog_binding(
        &self,
        config: &ModelProviderConfig,
    ) -> Result<Option<ModelCatalogBinding>, ModelProviderError> {
        let runtime = self.with_configs([config])?;
        let normalized = runtime.configs.normalize(config)?;
        if normalized.connection.as_str() == "chatgpt-plan" {
            return self
                .chatgpt_plan
                .as_ref()
                .map(|auth| {
                    crate::catalog::chatgpt_plan_catalog_binding(
                        &normalized,
                        Arc::clone(auth),
                        Arc::clone(&self.client),
                    )
                })
                .transpose()
                .map(Option::flatten);
        }
        if normalized.access_mode == ProviderAccessMode::Subscription
            && normalized.provider.as_str() == "xai"
        {
            return self
                .supergrok_oauth
                .as_ref()
                .map(|auth| crate::catalog::xai_catalog_binding(&normalized, Arc::clone(auth)))
                .transpose()
                .map(Option::flatten);
        }
        if normalized.access_mode == ProviderAccessMode::Subscription
            && normalized.provider.as_str() == "openai"
        {
            let Some(auth) = &self.chatgpt_oauth else {
                return Ok(None);
            };
            return crate::catalog::chatgpt_catalog_binding(
                &normalized,
                Arc::clone(auth),
                Arc::clone(&self.client),
                self.diagnostics.clone(),
            )
            .await;
        }
        if normalized.access_mode == ProviderAccessMode::Subscription
            && normalized.provider.as_str() == "kimi"
            && normalized.connection.as_str() == "kimi-subscription"
        {
            return self
                .kimi_oauth
                .as_ref()
                .map(|auth| crate::catalog::kimi_catalog_binding(&normalized, Arc::clone(auth)))
                .transpose()
                .map(Option::flatten);
        }
        if normalized.connection.as_str() == "kimi-desktop" {
            return self
                .kimi_desktop
                .as_ref()
                .map(|desktop| {
                    crate::catalog::kimi_external_catalog_binding(
                        &normalized,
                        "kimi-desktop",
                        desktop.clone(),
                        Arc::clone(&self.client),
                    )
                })
                .transpose();
        }
        if normalized.connection.as_str() == "kimi-cli" {
            return self
                .kimi_cli
                .as_ref()
                .map(|cli| {
                    crate::catalog::kimi_external_catalog_binding(
                        &normalized,
                        "kimi-cli",
                        cli.clone(),
                        Arc::clone(&self.client),
                    )
                })
                .transpose();
        }
        if let Some(auth) = match normalized.connection.as_str() {
            "bigmodel-coding-plan"
            | "zai-coding-plan"
            | "bigmodel-start-plan"
            | "zai-start-plan" => self.glm_accounts.get(normalized.connection.as_str()),
            _ => None,
        } {
            return crate::catalog::glm_catalog_binding(&normalized, Arc::clone(auth));
        }
        let definition = runtime
            .configs
            .get(&normalized.provider)
            .expect("normalization only succeeds for registered providers");
        match definition.adapter {
            model_provider_info::ProviderAdapter::Xai => {
                let authentication = runtime
                    .credentials
                    .as_ref()
                    .map(|credentials| credentials.request_authentication(&config.connection))
                    .transpose()
                    .map_err(|error| ModelProviderError::Credential(error.to_string()))?
                    .unwrap_or_default();
                crate::catalog::xai_api_catalog_binding(
                    &normalized,
                    authentication.into_target(normalized.base_url.clone()),
                    Arc::clone(&self.client),
                    self.diagnostics.clone(),
                )
                .map(Some)
            }
            model_provider_info::ProviderAdapter::OpenAi
            | model_provider_info::ProviderAdapter::OpenAiCompatible => {
                let authentication = runtime
                    .credentials
                    .as_ref()
                    .map(|credentials| credentials.request_authentication(&config.connection))
                    .transpose()
                    .map_err(|error| ModelProviderError::Credential(error.to_string()))?
                    .unwrap_or_default();
                crate::catalog::openai_catalog_binding(
                    &normalized,
                    authentication.into_target(normalized.base_url.clone()),
                    Arc::clone(&self.client),
                    self.diagnostics.clone(),
                )
                .map(Some)
            }
            model_provider_info::ProviderAdapter::Anthropic => {
                let adapter = providers::instantiate(definition.adapter, &normalized);
                let authentication = runtime
                    .credentials
                    .as_ref()
                    .map(|credentials| credentials.request_authentication(&config.connection))
                    .transpose()
                    .map_err(|error| ModelProviderError::Credential(error.to_string()))?
                    .unwrap_or_default();
                let target = authentication
                    .into_target(normalized.base_url.clone())
                    .with_headers(adapter.fixed_headers())?;
                crate::catalog::anthropic_catalog_binding(
                    &normalized,
                    target,
                    Arc::clone(&self.client),
                    self.diagnostics.clone(),
                    adapter.endpoint(),
                )
                .map(Some)
            }
            model_provider_info::ProviderAdapter::Ollama => crate::catalog::ollama_catalog_binding(
                normalized.provider,
                &normalized.base_url,
                Arc::clone(&self.client),
            )
            .map(Some)
            .map_err(|error| ModelProviderError::Unavailable(error.to_string())),
            _ => Ok(None),
        }
    }

    pub async fn instantiate(
        &self,
        config: &ModelProviderConfig,
    ) -> Result<Provider, ModelProviderError> {
        let runtime = self.with_configs([config])?;
        let normalized = runtime.configs.normalize(config)?;
        runtime.instantiate_normalized(normalized).await
    }

    /// Effective choices combine model capability, connection restrictions and current account
    /// permissions. Reading this list never fetches an endpoint or persists account permissions.
    pub async fn acceleration_options(
        &self,
        config: &ModelProviderConfig,
        model: &Model,
    ) -> Result<Vec<ash_protocol::ModelAccelerationOption>, ModelProviderError> {
        if config.connection.as_str() != "chatgpt-subscription" {
            return Ok(config.acceleration_options(model));
        }
        let runtime = self.with_configs([config])?;
        let normalized = runtime.configs.normalize(config)?;
        connection_acceleration_options(&normalized, model, runtime.chatgpt_oauth.as_deref()).await
    }

    pub async fn model_info(
        &self,
        config: &ModelProviderConfig,
        model: &ModelRef,
    ) -> Result<Model, ModelProviderError> {
        let runtime = self.with_configs([config])?;
        let normalized = runtime.configs.normalize_for(config, &model.provider)?;
        let connection = runtime.connection(&normalized).await?;
        runtime
            .instantiate_normalized_with_connection(normalized, connection)
            .await?
            .resolve_model(&model.model)
            .await
    }

    pub async fn build_model(
        &self,
        config: &ModelProviderConfig,
        model_ref: &ModelRef,
    ) -> Result<Arc<dyn ModelInvoker>, ModelProviderError> {
        let runtime = self.with_configs([config])?;
        let normalized = runtime.configs.normalize_for(config, &model_ref.provider)?;
        let connection = runtime.connection(&normalized).await?;
        runtime
            .instantiate_normalized_with_connection(normalized, connection)
            .await?
            .build_model(&model_ref.model)
            .await
    }

    pub async fn complete(
        &self,
        config: &ModelProviderConfig,
        model_ref: &ModelRef,
        request: &ModelRequest,
    ) -> Result<ModelResponse, ModelProviderError> {
        let runtime = self.with_configs([config])?;
        let normalized = runtime.configs.normalize_for(config, &model_ref.provider)?;
        let connection = runtime.connection(&normalized).await?;
        runtime
            .instantiate_normalized_with_connection(normalized, connection)
            .await?
            .complete(&model_ref.model, request)
            .await
    }

    async fn instantiate_normalized(
        &self,
        normalized: NormalizedModelProviderConfig,
    ) -> Result<Provider, ModelProviderError> {
        let connection = self.connection(&normalized).await?;
        self.instantiate_normalized_with_connection(normalized, connection)
            .await
    }

    async fn instantiate_normalized_with_connection(
        &self,
        normalized: NormalizedModelProviderConfig,
        connection: ProviderConnection,
    ) -> Result<Provider, ModelProviderError> {
        let definition = self
            .configs
            .get(&normalized.provider)
            .expect("normalization only succeeds for registered providers")
            .clone();
        let mut provider = Provider::instantiate(
            definition,
            normalized,
            self.models.clone(),
            self.client.clone(),
            connection,
        )
        .await?;
        provider.diagnostics = self.diagnostics.clone();
        provider.review_connector = self.review_connector.clone();
        Ok(provider)
    }

    async fn connection(
        &self,
        normalized: &NormalizedModelProviderConfig,
    ) -> Result<ProviderConnection, ModelProviderError> {
        use model_provider_info::ModelConnectionRuntime;
        let connection = self
            .configs
            .connection(&normalized.connection)
            .ok_or_else(|| {
                ModelProviderError::Unavailable(format!(
                    "unknown connection '{}'",
                    normalized.connection
                ))
            })?;
        match connection.runtime {
            ModelConnectionRuntime::ChatGptPlan => {
                let auth = self.chatgpt_plan.as_ref().ok_or_else(|| {
                    ModelProviderError::Credential(
                        "ChatGPT plan authorization is unavailable".into(),
                    )
                })?;
                auth.api_target()
                    .await
                    .map_err(|error| ModelProviderError::Credential(error.to_string()))?;
                Ok(ProviderConnection::ChatGptPlan {
                    auth: Arc::clone(auth),
                })
            }
            ModelConnectionRuntime::XaiSubscription => self.xai_connection(),
            ModelConnectionRuntime::GlmSubscription => {
                let auth = self
                    .glm_accounts
                    .get(normalized.connection.as_str())
                    .ok_or_else(|| {
                        ModelProviderError::Credential(
                            "GLM subscription login is unavailable".into(),
                        )
                    })?;
                auth.api_target()
                    .map_err(|error| ModelProviderError::Credential(error.to_string()))?;
                Ok(ProviderConnection::Glm {
                    auth: Arc::clone(auth),
                })
            }
            ModelConnectionRuntime::KimiCode => {
                let auth = self.kimi_oauth.as_ref().ok_or_else(|| {
                    ModelProviderError::Credential("Kimi Code OAuth is unavailable".into())
                })?;
                auth.api_target()
                    .await
                    .map_err(|error| ModelProviderError::Credential(error.to_string()))?;
                Ok(ProviderConnection::Kimi {
                    auth: Arc::clone(auth),
                })
            }
            ModelConnectionRuntime::KimiDesktop => {
                let desktop = self.kimi_desktop.as_ref().ok_or_else(|| {
                    ModelProviderError::Credential("Kimi Desktop connection is unavailable".into())
                })?;
                desktop
                    .api_target()
                    .map_err(|error| ModelProviderError::Credential(error.to_string()))?;
                Ok(ProviderConnection::KimiDesktop {
                    desktop: Arc::clone(desktop),
                })
            }
            ModelConnectionRuntime::KimiCli => {
                let cli = self.kimi_cli.as_ref().ok_or_else(|| {
                    ModelProviderError::Credential("Kimi Code CLI connection is unavailable".into())
                })?;
                cli.api_target()
                    .map_err(|error| ModelProviderError::Credential(error.to_string()))?;
                Ok(ProviderConnection::KimiCli {
                    cli: Arc::clone(cli),
                })
            }
            ModelConnectionRuntime::ChatGptSubscription => {
                let auth = self.chatgpt_oauth.as_ref().ok_or_else(|| {
                    ModelProviderError::Credential("ChatGPT OAuth is unavailable".into())
                })?;
                auth.api_target()
                    .await
                    .map_err(|error| ModelProviderError::Credential(error.to_string()))?;
                // Keep the authority so each invocation still observes token rotation and logout.
                Ok(ProviderConnection::ChatGpt {
                    auth: Arc::clone(auth),
                })
            }
            ModelConnectionRuntime::ProviderApi => self.direct_connection(normalized),
        }
    }

    fn xai_connection(&self) -> Result<ProviderConnection, ModelProviderError> {
        let auth = self.supergrok_oauth.as_ref().ok_or_else(|| {
            ModelProviderError::Credential("xAI subscription login is unavailable".into())
        })?;
        Ok(ProviderConnection::Xai {
            auth: Arc::clone(auth),
        })
    }

    fn direct_connection(
        &self,
        normalized: &NormalizedModelProviderConfig,
    ) -> Result<ProviderConnection, ModelProviderError> {
        let headers = self
            .credentials
            .as_ref()
            .map(|credentials| credentials.request_model_headers(normalized))
            .transpose()
            .map_err(|error| ModelProviderError::Credential(error.to_string()))?
            .unwrap_or(crate::auth::ModelHeaders {
                identity: ash_client::RequestIdentity::Anonymous,
                invocation: Vec::new(),
                measurement: Vec::new(),
            });
        Ok(ProviderConnection::Direct { headers })
    }
}

fn model_resolution_error(error: ModelsManagerError) -> ModelProviderError {
    match error {
        ModelsManagerError::ModelNotListed { provider, model } => {
            ModelProviderError::ModelNotRegistered { provider, model }
        }
        error => ModelProviderError::Unavailable(error.to_string()),
    }
}

fn production_client() -> Result<Arc<dyn OperationClient>, ClientError> {
    let network = ash_http_client::OutboundNetworkSnapshot::new(
        ash_http_client::HttpClientConfig::default(),
    )?;
    let transport = ReqwestHttpClient::with_network(network)?;
    Ok(Arc::new(AshClient::new(Arc::new(transport))))
}

impl crate::SemanticModelProvider for ModelProviderRuntime {
    fn embedding_runtime_identity(
        &self,
        request: &crate::EmbeddingRuntimeRequest,
    ) -> Result<crate::EmbeddingRuntimeIdentity, ModelProviderError> {
        crate::semantic_runtime::SemanticRuntimeResolver {
            configs: self.configs.clone(),
            client: Arc::clone(&self.client),
            credentials: self.credentials.clone(),
        }
        .embedding_runtime_identity(request)
    }

    fn embedding_runtime_location(
        &self,
        request: &crate::EmbeddingRuntimeRequest,
    ) -> Result<crate::SemanticRuntimeLocation, ModelProviderError> {
        crate::semantic_runtime::SemanticRuntimeResolver {
            configs: self.configs.clone(),
            client: Arc::clone(&self.client),
            credentials: self.credentials.clone(),
        }
        .embedding_runtime_location(request)
    }

    fn rerank_runtime_location(
        &self,
        request: &crate::RerankRuntimeRequest,
    ) -> Result<crate::SemanticRuntimeLocation, ModelProviderError> {
        crate::semantic_runtime::SemanticRuntimeResolver {
            configs: self.configs.clone(),
            client: Arc::clone(&self.client),
            credentials: self.credentials.clone(),
        }
        .rerank_runtime_location(request)
    }

    fn embedding_runtime(
        &self,
        request: crate::EmbeddingRuntimeRequest,
    ) -> Result<Arc<dyn ash_semantic_model::EmbeddingInvoker>, ModelProviderError> {
        crate::semantic_runtime::SemanticRuntimeResolver {
            configs: self.configs.clone(),
            client: Arc::clone(&self.client),
            credentials: self.credentials.clone(),
        }
        .embedding_runtime(request)
    }

    fn rerank_runtime(
        &self,
        request: crate::RerankRuntimeRequest,
    ) -> Result<Arc<dyn ash_semantic_model::RerankInvoker>, ModelProviderError> {
        crate::semantic_runtime::SemanticRuntimeResolver {
            configs: self.configs.clone(),
            client: Arc::clone(&self.client),
            credentials: self.credentials.clone(),
        }
        .rerank_runtime(request)
    }
}

impl Default for ModelProviderRuntime {
    fn default() -> Self {
        Self::builtin()
    }
}

#[derive(Clone)]
pub struct ModelRuntimeRequest {
    pub model: ModelRef,
    pub config: ModelProviderConfig,
    /// Effective metadata captured from the same catalog as the Turn's context budget.
    pub info: Option<Model>,
}

/// Receives provider-neutral model deltas from one immutable model invocation.
///
/// Implementations must preserve event order and should return an error when
/// cancellation or downstream lifecycle prevents more output from being
/// accepted.
pub trait ModelEventSink: Send {
    fn emit(&mut self, event: ModelStreamEvent) -> Result<(), ModelProviderError>;
}

impl ModelRuntimeRequest {
    pub fn new(model: ModelRef, config: ModelProviderConfig) -> Self {
        Self {
            model,
            config,
            info: None,
        }
    }

    pub fn with_info(mut self, info: Model) -> Self {
        self.info = Some(info);
        self
    }
}
pub type ModelFuture<'a> =
    std::pin::Pin<Box<dyn Future<Output = Result<ModelResponse, ModelProviderError>> + Send + 'a>>;

/// Invokes one immutable provider/model selection with a canonical request.
///
/// Implementations own provider transport and wire adaptation. They must not read Core Thread
/// state or mutable product configuration; a newly resolved invoker is used when configuration
/// changes should affect a later invocation.
pub trait ModelInvoker: Send + Sync {
    /// Effective support for images inside tool results, independent of user uploads.
    fn tool_image_support(&self) -> ash_protocol::CapabilitySupport {
        ash_protocol::CapabilitySupport::Unknown
    }

    /// Resolves the native search route of this exact model and connection.
    fn web_search(&self) -> ash_web_search::ModelWebSearch {
        ash_web_search::ModelWebSearch::Unavailable
    }

    /// Starts a dedicated, best-effort transport for one frozen automatic reviewer.
    /// Providers without a review transport keep their existing invoker.
    fn review_session(&self) -> Option<Arc<dyn ModelInvoker>> {
        None
    }

    /// Runs one cancellation-bound invocation and forwards deltas when a sink is present.
    fn execute_async<'a>(
        &'a self,
        request: &'a ModelRequest,
        cancellation: &'a CancellationToken,
        sink: Option<&'a mut dyn ModelEventSink>,
    ) -> ModelFuture<'a>;

    /// Returns image limits belonging to this immutable provider/model selection.
    fn image_input_policy(&self) -> PromptImageDetailLimits {
        PromptImageDetailLimits::default()
    }

    /// Reports whether this immutable runtime uses a native provider stream or a unary call.
    fn output_transport(&self) -> ModelOutputTransport;

    /// Reports the cost category of this immutable model's input-token measurement contract.
    fn input_token_measurement_capability(&self) -> ContextTokenMeasurementCapability {
        ContextTokenMeasurementCapability::Unavailable
    }

    /// Measures the same canonical request as execution using caller-owned cancellation.
    fn measure_input_async<'a>(
        &'a self,
        _: &'a ModelRequest,
        cancellation: &'a CancellationToken,
    ) -> MeasurementFuture<'a> {
        Box::pin(async move {
            check_cancellation(cancellation)?;
            Ok(ContextTokenMeasurementOutcome::Unavailable)
        })
    }
}

/// Resolves declarative provider configuration into immutable Ash model runtimes.
///
/// Implementations must validate and normalize configuration before creating runtime state,
/// resolve the provider-specific API adapter and endpoint, and keep transport or client state out
/// of the serializable configuration layer.
#[async_trait::async_trait]
pub trait ModelProvider: Send + Sync {
    async fn runtime(
        &self,
        request: ModelRuntimeRequest,
    ) -> Result<Arc<dyn ModelInvoker>, ModelProviderError>;
}

#[async_trait::async_trait]
impl ModelProvider for ModelProviderRuntime {
    async fn runtime(
        &self,
        request: ModelRuntimeRequest,
    ) -> Result<Arc<dyn ModelInvoker>, ModelProviderError> {
        let Some(info) = request.info else {
            return self.build_model(&request.config, &request.model).await;
        };
        if info.id != request.model.model {
            return Err(ModelProviderError::InvalidRequest(
                "model metadata identity mismatch".into(),
            ));
        }
        info.settings
            .validate()
            .map_err(|message| ModelProviderError::InvalidRequest(message.into()))?;
        let runtime = self.with_configs([&request.config])?;
        let normalized = runtime
            .configs
            .normalize_for(&request.config, &request.model.provider)?;
        let provider = runtime.instantiate_normalized(normalized).await?;
        // The caller supplies a catalog-validated identity, including models learned by discovery.
        // Static membership cannot validate an account-scoped discovered model.
        provider.ensure_account().await?;
        Ok(Arc::new(RegisteredModelInvoker {
            provider,
            model: info,
        }))
    }
}

struct RegisteredModelInvoker {
    provider: Provider,
    model: Model,
}

impl ModelInvoker for RegisteredModelInvoker {
    fn tool_image_support(&self) -> ash_protocol::CapabilitySupport {
        use ash_protocol::CapabilitySupport;
        use ash_protocol::ModelInputModality;

        // Chat Completions only encodes text in role=tool, even on vision models.
        if self.provider.protocol() == ApiProtocol::OpenAiCompletions {
            return CapabilitySupport::Unsupported;
        }
        match &self.model.settings.input_modalities {
            Some(kinds) if kinds.contains(&ModelInputModality::Image) => {
                CapabilitySupport::Supported
            }
            Some(_) => CapabilitySupport::Unsupported,
            None => CapabilitySupport::Unknown,
        }
    }

    fn web_search(&self) -> ash_web_search::ModelWebSearch {
        self.provider.web_search(&self.model)
    }

    fn review_session(&self) -> Option<Arc<dyn ModelInvoker>> {
        let mut provider = self.provider.clone();
        let session = review_session::ReviewSession::start(&provider, &self.model)?;
        provider.review_session = Some(Arc::new(session));
        Some(Arc::new(Self {
            provider,
            model: self.model.clone(),
        }))
    }

    fn execute_async<'a>(
        &'a self,
        request: &'a ModelRequest,
        cancellation: &'a CancellationToken,
        sink: Option<&'a mut dyn ModelEventSink>,
    ) -> ModelFuture<'a> {
        Box::pin(async move {
            if sink.is_some() && self.output_transport() == ModelOutputTransport::Unary {
                return Err(ModelProviderError::Unavailable(
                    "the configured model endpoint does not support streaming".into(),
                ));
            }
            let mut discard = DiscardModelEvents;
            self.provider
                .execute_model_async(
                    &self.model,
                    request,
                    cancellation,
                    sink.unwrap_or(&mut discard),
                )
                .await
        })
    }

    fn image_input_policy(&self) -> PromptImageDetailLimits {
        self.provider.adapter.image_input_policy(&self.model)
    }

    fn output_transport(&self) -> ModelOutputTransport {
        self.provider.definition.output_transport
    }

    fn input_token_measurement_capability(&self) -> ContextTokenMeasurementCapability {
        self.provider
            .model_input_token_measurement_capability(&self.model)
    }

    fn measure_input_async<'a>(
        &'a self,
        request: &'a ModelRequest,
        cancellation: &'a CancellationToken,
    ) -> MeasurementFuture<'a> {
        Box::pin(
            self.provider
                .measure_model_with_cancellation(&self.model, request, cancellation),
        )
    }
}

/// Returns a clear model error when Ash cannot resolve a configured model runtime.
pub struct UnavailableModel {
    error: ModelProviderError,
}

impl UnavailableModel {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            error: ModelProviderError::Unavailable(message.into()),
        }
    }

    pub fn from_error(error: ModelProviderError) -> Self {
        Self { error }
    }
}

impl ModelInvoker for UnavailableModel {
    fn output_transport(&self) -> ModelOutputTransport {
        ModelOutputTransport::Unary
    }

    fn execute_async<'a>(
        &'a self,
        _: &'a ModelRequest,
        cancellation: &'a CancellationToken,
        _: Option<&'a mut dyn ModelEventSink>,
    ) -> ModelFuture<'a> {
        Box::pin(async move {
            check_cancellation(cancellation)?;
            Err(self.error.clone())
        })
    }
}

/// Deterministic model adapter used only by unit tests and local protocol fixtures.
pub struct EchoModel;

impl ModelInvoker for EchoModel {
    fn output_transport(&self) -> ModelOutputTransport {
        ModelOutputTransport::NativeStreaming
    }

    fn execute_async<'a>(
        &'a self,
        request: &'a ModelRequest,
        cancellation: &'a CancellationToken,
        sink: Option<&'a mut dyn ModelEventSink>,
    ) -> ModelFuture<'a> {
        Box::pin(async move {
            check_cancellation(cancellation)?;
            let prompt = request
                .input
                .iter()
                .rev()
                .find_map(|item| match item {
                    InputItem::Message(message) => message.content.iter().find_map(|content| {
                        let ContentPart::Text(text) = content else {
                            return None;
                        };
                        Some(text.as_str())
                    }),
                    InputItem::ToolResult(_) | InputItem::Reasoning(_) => None,
                })
                .unwrap_or_default();
            let text = format!("Ash: {prompt}");
            if let Some(sink) = sink {
                sink.emit(ModelStreamEvent::TextDelta(text.clone()))?;
            }
            check_cancellation(cancellation)?;
            Ok(ModelResponse {
                output: vec![OutputItem::Text(text)],
                usage: None,
                billing: None,
                stop_reason: StopReason::Completed,
            })
        })
    }
}

fn check_cancellation(cancellation: &CancellationToken) -> Result<(), ModelProviderError> {
    cancellation
        .check()
        .map_err(|signal| ModelProviderError::Cancelled(signal.reason().to_string()))
}

struct DiscardModelEvents;

impl ModelEventSink for DiscardModelEvents {
    fn emit(&mut self, _: ModelStreamEvent) -> Result<(), ModelProviderError> {
        Ok(())
    }
}

async fn stream_endpoint(
    endpoint: ApiEndpoint,
    target: &ash_client::ResolvedApiTarget,
    model: &str,
    request: &ModelRequest,
    options: ApiRequestOptions<'_>,
    client: &dyn OperationClient,
    cancellation: &CancellationToken,
    sink: &mut dyn ModelEventSink,
) -> Result<ModelResponse, ModelProviderError> {
    let mut sink = ProviderApiStreamSink {
        inner: sink,
        failure: None,
    };
    let response = endpoint
        .stream_with_options(
            target,
            model,
            request,
            options,
            client,
            cancellation,
            &mut sink,
        )
        .await;
    if let Some(error) = sink.failure {
        return Err(error);
    }
    response.map_err(Into::into)
}

struct ProviderApiStreamSink<'a> {
    inner: &'a mut dyn ModelEventSink,
    failure: Option<ModelProviderError>,
}

impl ApiStreamSink for ProviderApiStreamSink<'_> {
    fn emit(&mut self, event: ModelStreamEvent) -> Result<(), ash_api::ApiError> {
        if let Err(error) = self.inner.emit(event) {
            self.failure = Some(error);
            return Err(ash_api::ApiError::Transport(
                "model stream consumer rejected an event".into(),
            ));
        }
        Ok(())
    }
}

async fn connection_acceleration_options(
    config: &NormalizedModelProviderConfig,
    model: &Model,
    auth: Option<&ChatGptOAuth>,
) -> Result<Vec<ash_protocol::ModelAccelerationOption>, ModelProviderError> {
    let mut options = config.acceleration_options(model);
    if config.connection.as_str() == "chatgpt-subscription" {
        let access = match auth {
            Some(auth) => auth
                .speed_access()
                .await
                .map_err(|error| ModelProviderError::Credential(error.to_string()))?,
            None => ash_chatgpt::ChatGptSpeedAccess {
                fast: None,
                ultrafast: None,
            },
        };
        options.retain(|option| match option.id.as_str() {
            "priority" => access.fast != Some(false),
            "ultrafast" => access.ultrafast == Some(true),
            _ => true,
        });
    }
    Ok(options)
}

pub type MeasurementFuture<'a> = std::pin::Pin<
    Box<
        dyn Future<Output = Result<ContextTokenMeasurementOutcome, ModelProviderError>> + Send + 'a,
    >,
>;

async fn credential_task<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, ModelProviderError> + Send + 'static,
) -> Result<T, ModelProviderError> {
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|_| ModelProviderError::Credential("credential task stopped".into()))?
}
