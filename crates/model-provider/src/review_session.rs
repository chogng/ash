//! One idle connection per frozen reviewer. No transcript or decision is reused.
use super::Model;
use super::ModelEventSink;
use super::Provider;
use super::websocket_session::Events;
use crate::ModelProviderError;
use ash_api::ApiEndpoint;
use ash_api::ModelRequest;
use ash_api::ModelResponse;
use ash_api::ResponsesWebSocketSession;
use ash_async_utils::CancellationSource;
use ash_async_utils::CancellationToken;
use ash_client::ResolvedApiTarget;
use model_provider_info::WebSocketApiProfile;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;

#[cfg(test)]
#[path = "review_session_tests.rs"]
mod tests;

struct Connection {
    target: ResolvedApiTarget,
    socket: ResponsesWebSocketSession,
}

pub(super) struct ReviewSession {
    idle: Arc<Mutex<Option<Connection>>>,
    warmup: tokio::task::JoinHandle<()>,
}

impl ReviewSession {
    pub(super) fn start(provider: &Provider, model: &Model) -> Option<Self> {
        let connector = provider.review_connector.clone()?;
        let endpoint = provider.target.endpoint(provider.adapter.endpoint());
        if !(endpoint == ApiEndpoint::ChatGptResponses
            || (endpoint == ApiEndpoint::OpenAiResponses
                && provider.definition.websocket_api_profile
                    == WebSocketApiProfile::OpenAiResponses))
        {
            return None;
        }
        let idle = Arc::new(Mutex::new(None));
        let slot = idle.clone();
        let provider = provider.clone();
        let model = model.clone();
        let warmup = tokio::runtime::Handle::try_current()
            .ok()?
            .spawn(async move {
                // Only the handshake is speculative. No user evidence or generated tokens.
                let connect = async {
                    let cancellation = CancellationSource::new().token();
                    provider.ensure_account().await?;
                    let target = provider
                        .target
                        .resolve_for_model(&model.id, &cancellation)
                        .await?;
                    target.ensure_account(&provider.account_identity)?;
                    let target = target.into_api_target();
                    let socket = ResponsesWebSocketSession::connect(
                        &connector,
                        &target,
                        endpoint,
                        provider.upstream_model(&model),
                        None,
                        Default::default(),
                        &cancellation,
                    )
                    .await?;
                    Ok::<_, ModelProviderError>(Connection { target, socket })
                };
                if let Ok(Ok(connection)) =
                    tokio::time::timeout(Duration::from_secs(10), connect).await
                {
                    *slot.lock().unwrap() = Some(connection);
                }
            });
        Some(Self { idle, warmup })
    }

    /// Called only after the usual live credential and account checks. A cold, busy or
    /// mismatched connection leaves the caller on its normal HTTP path without queuing.
    pub(super) async fn invoke(
        &self,
        target: &ResolvedApiTarget,
        request: &ModelRequest,
        cancellation: &CancellationToken,
        sink: &mut dyn ModelEventSink,
    ) -> Option<Result<ModelResponse, ModelProviderError>> {
        if request.prompt_cache_key.is_some() {
            return None;
        }
        let mut connection = self.idle.lock().unwrap().take()?;
        if &connection.target != target {
            return None;
        }
        let mut events = Events {
            inner: sink,
            failure: None,
        };
        let response = connection
            .socket
            .invoke(request, cancellation, &mut events)
            .await;
        if let Some(error) = events.failure {
            return Some(Err(error));
        }
        if response.is_ok() {
            connection.socket.forget_response();
            *self.idle.lock().unwrap() = Some(connection);
        }
        // A failed or cancelled exchange discards the socket. Never replay a sent review.
        Some(response.map_err(Into::into))
    }
}

impl Drop for ReviewSession {
    fn drop(&mut self) {
        self.warmup.abort();
    }
}
