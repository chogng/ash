use std::collections::VecDeque;
use std::sync::Mutex;

use crate::ConnectorDefinition;
use crate::ConnectorId;
use crate::ConnectorRuntimeBinding;
use ash_http_client::HttpClient;
use ash_http_client::HttpClientError;
use ash_http_client::HttpRequest;
use ash_http_client::HttpResponse;

pub(super) struct RecordingHttpClient {
    pub(super) requests: Mutex<Vec<HttpRequest>>,
    responses: Mutex<VecDeque<HttpResponse>>,
}

impl RecordingHttpClient {
    pub(super) fn new(responses: impl IntoIterator<Item = HttpResponse>) -> Self {
        Self {
            requests: Mutex::new(Vec::new()),
            responses: Mutex::new(responses.into_iter().collect()),
        }
    }
}

impl HttpClient for RecordingHttpClient {
    fn send_async<'a>(
        &'a self,
        request: &'a ash_http_client::HttpRequest,
        _: &'a ash_http_client::CancellationToken,
        sink: Option<&'a mut (dyn ash_http_client::HttpBodySink + Send)>,
    ) -> ash_http_client::HttpFuture<'a> {
        Box::pin(async move {
            if sink.is_some() {
                return Err(ash_http_client::HttpClientError::InvalidRequest(
                    "streaming unavailable".into(),
                ));
            }
            self.requests.lock().unwrap().push(request.clone());
            self.responses
                .lock()
                .unwrap()
                .pop_front()
                .ok_or_else(|| HttpClientError::Transport("missing test response".into()))
        })
    }
}

pub(super) fn definition() -> ConnectorDefinition {
    ConnectorDefinition::new(
        ConnectorId::new("acme/github:connector:account").unwrap(),
        "GitHub",
        "Connect GitHub.",
        ConnectorRuntimeBinding::mcp_server("plugin:acme/github:mcp:github").unwrap(),
    )
    .unwrap()
}
