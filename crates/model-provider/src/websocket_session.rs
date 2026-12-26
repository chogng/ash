use super::ModelEventSink;
use super::ModelProviderRuntime;
use super::Provider;
use crate::ModelProviderError;
use crate::ProviderCredentialService;
use ash_api::ApiError;
use ash_api::ApiStreamSink;
use ash_api::ModelRequest;
use ash_api::ModelResponse;
use ash_api::ModelStreamEvent;
use ash_api::RealtimeSession;
use ash_api::ResponsesWebSocketSession;
use ash_api::TranscriptionSession;
use ash_api::WebSocketSessionConfig;
use ash_api::XaiTranscriptionSession;
use ash_async_utils::CancellationToken;
use ash_client::ResolvedApiTarget;
use ash_protocol::ModelRef;
use ash_websocket_client::WebSocketConnector;
use model_provider_info::ModelProviderConfig;
use model_provider_info::RealtimeApiProfile;
use model_provider_info::TranscriptionApiProfile;
use model_provider_info::WebSocketApiProfile;

/// Explicit caller-owned Responses connection. Separate instances isolate execution branches.
/// Credentials are rechecked before each invocation; rotation discards all connection history.
pub struct ResponsesModelSession {
    provider: Provider,
    model: String,
    cache_key: Option<String>,
    connector: WebSocketConnector,
    limits: WebSocketSessionConfig,
    target: ResolvedApiTarget,
    session: ResponsesWebSocketSession,
    credentials: Option<ProviderCredentialService>,
}

impl ModelProviderRuntime {
    /// Opens a microphone-only Realtime transcription session with direct provider credentials.
    pub async fn connect_transcription(
        &self,
        config: &ModelProviderConfig,
        model: &ModelRef,
        connector: &WebSocketConnector,
        limits: WebSocketSessionConfig,
        language: Option<&str>,
        prompt: Option<&str>,
        cancellation: &CancellationToken,
    ) -> Result<TranscriptionSession, ModelProviderError> {
        super::check_cancellation(cancellation)?;
        let runtime = self.with_configs([config])?;
        let normalized = runtime.configs.normalize_for(config, &model.provider)?;
        let definition = runtime
            .configs
            .get(&normalized.provider)
            .expect("normalized provider exists");
        if definition.transcription_api_profile != TranscriptionApiProfile::OpenAiRealtime {
            return Err(ModelProviderError::Unavailable(
                "provider has no declared transcription protocol".into(),
            ));
        }
        if config.access_mode() == model_provider_info::ProviderAccessMode::Subscription {
            return Err(ModelProviderError::Unavailable(
                "subscription text models do not authorize transcription".into(),
            ));
        }
        let connection = runtime.direct_connection(&normalized)?;
        let provider = runtime
            .instantiate_normalized_with_connection(normalized, connection)
            .await?;
        let target = provider.target.resolve().await?;
        TranscriptionSession::connect(
            connector,
            target.api_target(),
            model.model.as_str(),
            limits,
            language,
            prompt,
            cancellation,
        )
        .await
        .map_err(Into::into)
    }

    /// Opens xAI's binary-audio STT protocol using direct xAI API credentials.
    pub async fn connect_xai_transcription(
        &self,
        config: &ModelProviderConfig,
        model: &ModelRef,
        connector: &WebSocketConnector,
        limits: WebSocketSessionConfig,
        language: Option<&str>,
        cancellation: &CancellationToken,
    ) -> Result<XaiTranscriptionSession, ModelProviderError> {
        super::check_cancellation(cancellation)?;
        let runtime = self.with_configs([config])?;
        let normalized = runtime.configs.normalize_for(config, &model.provider)?;
        let definition = runtime
            .configs
            .get(&normalized.provider)
            .expect("normalized provider exists");
        if definition.transcription_api_profile != TranscriptionApiProfile::XaiStt {
            return Err(ModelProviderError::Unavailable(
                "provider has no declared xAI transcription protocol".into(),
            ));
        }
        if config.access_mode() == model_provider_info::ProviderAccessMode::Subscription {
            return Err(ModelProviderError::Unavailable(
                "subscription text models do not authorize transcription".into(),
            ));
        }
        let connection = runtime.direct_connection(&normalized)?;
        let provider = runtime
            .instantiate_normalized_with_connection(normalized, connection)
            .await?;
        let target = provider.target.resolve().await?;
        XaiTranscriptionSession::connect(
            connector,
            target.api_target(),
            model.model.as_str(),
            limits,
            language,
            cancellation,
        )
        .await
        .map_err(Into::into)
    }

    /// Creates a voice session using the provider's independent speech catalog and credentials.
    pub async fn connect_voice(
        &self,
        config: &ModelProviderConfig,
        selection: &model_provider_info::VoiceModelConfig,
        instructions: &str,
        connector: &WebSocketConnector,
        limits: WebSocketSessionConfig,
        cancellation: &CancellationToken,
    ) -> Result<VoiceModelSession, ModelProviderError> {
        super::check_cancellation(cancellation)?;
        let (provider, voice) = self.voice_provider(config, selection).await?;
        let model = ModelRef::new(provider.definition.id.clone(), voice.model.clone());
        let target = provider.target.resolve().await?;
        let session = ash_api::LiveSession::connect(
            connector,
            target.api_target(),
            voice.model.as_str(),
            &ash_api::LiveConfig {
                instructions: instructions.into(),
                voice: voice.voice.clone(),
            },
            limits,
            cancellation,
        )
        .await?;
        Ok(VoiceModelSession {
            model,
            voice: voice.voice,
            session,
        })
    }

    /// Prepares the same direct voice target as `connect_voice`, without starting media or a socket.
    pub async fn check_voice_selection(
        &self,
        config: &ModelProviderConfig,
        selection: &model_provider_info::VoiceModelConfig,
    ) -> Result<(), ModelProviderError> {
        let (provider, _) = self.voice_provider(config, selection).await?;
        provider.target.resolve().await?;
        Ok(())
    }

    async fn voice_provider(
        &self,
        config: &ModelProviderConfig,
        selection: &model_provider_info::VoiceModelConfig,
    ) -> Result<(Provider, model_provider_info::ResolvedVoiceModel), ModelProviderError> {
        let runtime = self.with_configs([config])?;
        let normalized = runtime.configs.normalize_for(config, &config.provider)?;
        let definition = runtime
            .configs
            .get(&normalized.provider)
            .expect("normalized provider exists");
        if definition.live_api_profile != model_provider_info::LiveApiProfile::OpenAiLive {
            return Err(ModelProviderError::Unavailable(
                "provider has no declared voice session protocol".into(),
            ));
        }
        let voice = definition.resolve_voice(selection)?;
        // This factory always resolves direct provider credentials, independently of text subscriptions.
        let connection = runtime.direct_connection(&normalized)?;
        let provider = runtime
            .instantiate_normalized_with_connection(normalized, connection)
            .await?;
        Ok((provider, voice))
    }

    /// Opens an explicitly declared Responses WebSocket service. Does not change HTTP defaults.
    pub async fn connect_responses(
        &self,
        config: &ModelProviderConfig,
        model: &ModelRef,
        cache_key: Option<String>,
        connector: WebSocketConnector,
        limits: WebSocketSessionConfig,
        cancellation: &CancellationToken,
    ) -> Result<ResponsesModelSession, ModelProviderError> {
        super::check_cancellation(cancellation)?;
        let runtime = self.with_configs([config])?;
        let normalized = runtime.configs.normalize_for(config, &model.provider)?;
        let definition = runtime
            .configs
            .get(&normalized.provider)
            .expect("normalized provider exists");
        if definition.websocket_api_profile != WebSocketApiProfile::OpenAiResponses {
            return Err(ModelProviderError::Unavailable(
                "provider has no declared Responses WebSocket protocol".into(),
            ));
        }
        let connection = runtime.connection(&normalized).await?;
        let credentials = if matches!(&connection, super::ProviderConnection::Direct { .. }) {
            runtime.credentials.clone()
        } else {
            None
        };
        let provider = runtime
            .instantiate_normalized_with_connection(normalized, connection)
            .await?;
        let resolved = provider.resolve_model(&model.model).await?;
        provider.selected_acceleration(&resolved).await?;
        let target = provider.target.resolve().await?.into_api_target();
        let endpoint = provider.target.endpoint(provider.adapter.endpoint());
        let session = ResponsesWebSocketSession::connect(
            &connector,
            &target,
            endpoint,
            provider.upstream_model(&resolved),
            cache_key.clone(),
            limits,
            cancellation,
        )
        .await?;
        Ok(ResponsesModelSession {
            provider,
            model: model.model.to_string(),
            cache_key,
            connector,
            limits,
            target,
            session,
            credentials,
        })
    }

    /// Opens a public Realtime GA session using its own declared capability and direct credentials.
    /// The caller owns session retirement and audio capture/playback. ChatGPT text subscriptions
    /// do not authorize this distinct service.
    pub async fn connect_realtime(
        &self,
        config: &ModelProviderConfig,
        model: &ModelRef,
        connector: &WebSocketConnector,
        limits: WebSocketSessionConfig,
        cancellation: &CancellationToken,
    ) -> Result<RealtimeSession, ModelProviderError> {
        super::check_cancellation(cancellation)?;
        let runtime = self.with_configs([config])?;
        let normalized = runtime.configs.normalize_for(config, &model.provider)?;
        let definition = runtime
            .configs
            .get(&normalized.provider)
            .expect("normalized provider exists");
        if definition.realtime_api_profile != RealtimeApiProfile::OpenAiRealtime {
            return Err(ModelProviderError::Unavailable(
                "provider has no declared Realtime GA protocol".into(),
            ));
        }
        if config.access_mode() == model_provider_info::ProviderAccessMode::Subscription {
            return Err(ModelProviderError::Unavailable(
                "subscription text models do not authorize the Realtime service".into(),
            ));
        }
        let connection = runtime.direct_connection(&normalized)?;
        let provider = runtime
            .instantiate_normalized_with_connection(normalized, connection)
            .await?;
        let target = provider.target.resolve().await?;
        RealtimeSession::connect(
            connector,
            target.api_target(),
            model.model.as_str(),
            limits,
            cancellation,
        )
        .await
        .map_err(Into::into)
    }
}

impl ResponsesModelSession {
    pub fn connection_stats(&self) -> ash_api::ResponsesConnectionStats {
        self.session.stats()
    }
    pub fn is_open(&self) -> bool {
        self.session.is_open()
    }
    pub async fn close(
        &mut self,
        cancellation: &CancellationToken,
    ) -> Result<(), ModelProviderError> {
        self.session.close(cancellation).await.map_err(Into::into)
    }

    pub async fn invoke(
        &mut self,
        request: &ModelRequest,
        cancellation: &CancellationToken,
        sink: &mut dyn ModelEventSink,
    ) -> Result<ModelResponse, ModelProviderError> {
        let model = self
            .provider
            .resolve_model(
                &model_provider_info::ModelId::new(&self.model).expect("validated model ID"),
            )
            .await?;
        let request = self.provider.prepare_request(&model, request).await?;
        self.refresh_auth(cancellation).await?;
        let mut events = Events {
            inner: sink,
            failure: None,
        };
        let result = self
            .session
            .invoke(&request, cancellation, &mut events)
            .await;
        if let Some(error) = events.failure {
            return Err(error);
        }
        result.map_err(Into::into)
    }
    pub async fn warm_up(
        &mut self,
        request: &ModelRequest,
        cancellation: &CancellationToken,
    ) -> Result<ash_api::ResponsesWarmup, ModelProviderError> {
        let model = self
            .provider
            .resolve_model(
                &model_provider_info::ModelId::new(&self.model).expect("validated model ID"),
            )
            .await?;
        let request = self.provider.prepare_request(&model, request).await?;
        self.refresh_auth(cancellation).await?;
        self.session
            .warm_up(&request, cancellation)
            .await
            .map_err(Into::into)
    }

    async fn refresh_auth(
        &mut self,
        cancellation: &CancellationToken,
    ) -> Result<(), ModelProviderError> {
        super::check_cancellation(cancellation)?;
        let target = match self.current_target().await {
            Ok(target) => target,
            Err(error) => {
                self.session.abort();
                return Err(error);
            }
        };
        if target != self.target {
            self.session.abort();
            let model = self
                .provider
                .resolve_model(
                    &model_provider_info::ModelId::new(&self.model).expect("validated model ID"),
                )
                .await?;
            self.session = ResponsesWebSocketSession::connect(
                &self.connector,
                &target,
                self.provider
                    .target
                    .endpoint(self.provider.adapter.endpoint()),
                self.provider.upstream_model(&model),
                self.cache_key.clone(),
                self.limits,
                cancellation,
            )
            .await?;
            self.target = target;
        }
        Ok(())
    }

    async fn current_target(&self) -> Result<ResolvedApiTarget, ModelProviderError> {
        let Some(credentials) = &self.credentials else {
            return self
                .provider
                .target
                .resolve()
                .await
                .map(|target| target.into_api_target());
        };
        let authentication = credentials
            .request_model_headers(&self.provider.config)
            .map_err(|error| ModelProviderError::Credential(error.to_string()))?;
        Ok(ResolvedApiTarget::new(
            self.provider.config.base_url.clone(),
            authentication.invocation,
            ash_client::RequestBinding::new(
                ash_client::RequestPurpose::Model,
                authentication.identity,
            ),
        )
        .with_headers(self.provider.adapter.fixed_headers())?)
    }
}
pub(super) struct Events<'a> {
    pub(super) inner: &'a mut dyn ModelEventSink,
    pub(super) failure: Option<ModelProviderError>,
}
impl ApiStreamSink for Events<'_> {
    fn emit(&mut self, event: ModelStreamEvent) -> Result<(), ApiError> {
        if let Err(error) = self.inner.emit(event) {
            self.failure = Some(error);
            return Err(ApiError::Transport(
                "model stream consumer rejected a WebSocket event".into(),
            ));
        }
        Ok(())
    }
}

/// A caller-owned speech session with a resolved provider/model identity and fixed voice.
/// Created only through ModelProviderRuntime so room consumers cannot bypass model admission.
pub struct VoiceModelSession {
    model: ModelRef,
    voice: String,
    session: ash_api::LiveSession,
}

impl VoiceModelSession {
    pub fn model(&self) -> &ModelRef {
        &self.model
    }
    pub fn voice(&self) -> &str {
        &self.voice
    }
    pub fn session_id(&self) -> &str {
        self.session.session_id()
    }
    pub fn is_open(&self) -> bool {
        self.session.is_open()
    }
    pub async fn send(
        &mut self,
        command: ash_api::LiveCommand,
        cancellation: &CancellationToken,
    ) -> Result<(), ModelProviderError> {
        self.session
            .send(command, cancellation)
            .await
            .map_err(Into::into)
    }
    pub async fn receive(
        &mut self,
        cancellation: &CancellationToken,
    ) -> Result<ash_api::LiveEvent, ModelProviderError> {
        self.session.receive(cancellation).await.map_err(Into::into)
    }
    pub async fn close(
        &mut self,
        cancellation: &CancellationToken,
    ) -> Result<ash_api::LiveEvent, ModelProviderError> {
        self.session.close(cancellation).await.map_err(Into::into)
    }
}
