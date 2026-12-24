use crate::ClientError;
use crate::RetryPolicy;
use ash_async_utils::CancellationSource;
use ash_async_utils::CancellationToken;
use ash_async_utils::FutureCancellationExt;
use ash_http_client::HttpBodySink;
use ash_http_client::HttpClient;
use ash_http_client::HttpClientError;
use ash_http_client::HttpMethod;
use ash_http_client::HttpRequest;
use ash_http_client::HttpResponse;
use std::sync::Arc;
use std::thread;
use std::time::Instant;
use tokio::sync::mpsc;

#[cfg(test)]
#[path = "operation_tests.rs"]
mod tests;

/// A provider operation paired with its explicit replay policy.
///
/// The raw request is owned by `ash-http-client`; this layer only decides
/// whether the complete operation may be replayed after a transport failure or
/// retryable HTTP response.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClientRequest {
    request: HttpRequest,
    retry_policy: RetryPolicy,
}

impl ClientRequest {
    pub fn new(
        method: HttpMethod,
        url: impl Into<String>,
        headers: Vec<ash_http_client::HttpHeader>,
        body: Vec<u8>,
        retry_policy: RetryPolicy,
    ) -> Result<Self, ClientError> {
        Ok(Self {
            request: HttpRequest::new(method, url, headers, body)?,
            retry_policy,
        })
    }

    pub fn post(
        url: impl Into<String>,
        headers: Vec<ash_http_client::HttpHeader>,
        body: Vec<u8>,
        retry_policy: RetryPolicy,
    ) -> Result<Self, ClientError> {
        Ok(Self {
            request: HttpRequest::post(url, headers, body)?,
            retry_policy,
        })
    }

    pub fn without_redirects(mut self) -> Self {
        self.request = self.request.without_redirects();
        self
    }

    pub fn request(&self) -> &HttpRequest {
        &self.request
    }

    pub fn method(&self) -> HttpMethod {
        self.request.method()
    }

    pub fn url(&self) -> &str {
        self.request.url()
    }

    pub fn headers(&self) -> &[ash_http_client::HttpHeader] {
        self.request.headers()
    }

    pub fn body(&self) -> &[u8] {
        self.request.body()
    }

    pub fn retry_policy(&self) -> RetryPolicy {
        self.retry_policy
    }
}

/// A provider-neutral unary HTTP response returned for operation decoding.
pub type ClientResponse = HttpResponse;

/// Receives ordered byte chunks from one successful provider operation.
///
/// Implementations own protocol framing above this layer and should return an
/// error when decoding, cancellation, or downstream backpressure prevents more
/// bytes from being accepted.
pub trait OperationStreamSink: Send {
    fn emit(&mut self, chunk: &[u8]) -> Result<(), ClientError>;
}

pub type OperationFuture<'a> =
    std::pin::Pin<Box<dyn Future<Output = Result<ClientResponse, ClientError>> + Send + 'a>>;

/// Executes a provider operation with its selected replay semantics.
///
/// Implementations must delegate each attempt to `ash-http-client` and keep
/// retry ownership here, where the caller has explicitly declared whether the
/// request can be replayed. Implementations that override
/// [`OperationClient::execute_with_cancellation`] must stop local waiting promptly when the token
/// is cancelled and must not begin another retry attempt.
pub trait OperationClient: Send + Sync {
    fn execute_async<'a>(
        &'a self,
        request: &'a ClientRequest,
        cancellation: &'a CancellationToken,
        sink: Option<&'a mut dyn OperationStreamSink>,
    ) -> OperationFuture<'a> {
        Box::pin(async move {
            match sink {
                Some(sink) => self.execute_streaming_with_cancellation(request, cancellation, sink),
                None => self.execute_with_cancellation(request, cancellation),
            }
        })
    }

    fn execute(&self, request: &ClientRequest) -> Result<ClientResponse, ClientError>;

    /// Executes one operation and incrementally emits its successful body.
    ///
    /// Clients without incremental execution reject this operation before sending a request.
    /// Streaming implementations retain non-success bodies for status handling.
    fn execute_streaming(
        &self,
        _: &ClientRequest,
        _: &mut dyn OperationStreamSink,
    ) -> Result<ClientResponse, ClientError> {
        Err(ClientError::InvalidRequest(
            "operation client does not support streaming".into(),
        ))
    }

    /// Executes one operation while observing a caller-owned cancellation scope.
    ///
    /// The default preserves compatibility for synchronous implementations by checking before
    /// and after execution. Implementations that own retry or transport waiting should override
    /// this method so cancellation also stops backoff and active local waiting.
    fn execute_with_cancellation(
        &self,
        request: &ClientRequest,
        cancellation: &CancellationToken,
    ) -> Result<ClientResponse, ClientError> {
        check_cancellation(cancellation)?;
        let response = self.execute(request)?;
        check_cancellation(cancellation)?;
        Ok(response)
    }

    /// Executes one streaming operation within a caller-owned cancellation scope.
    fn execute_streaming_with_cancellation(
        &self,
        request: &ClientRequest,
        cancellation: &CancellationToken,
        sink: &mut dyn OperationStreamSink,
    ) -> Result<ClientResponse, ClientError> {
        check_cancellation(cancellation)?;
        let response = self.execute_streaming(request, sink)?;
        check_cancellation(cancellation)?;
        Ok(response)
    }
}

/// Applies operation retry policy around a shared raw HTTP transport client.
pub struct AshClient {
    transport: Arc<dyn HttpClient>,
}

impl AshClient {
    pub fn new(transport: Arc<dyn HttpClient>) -> Self {
        Self { transport }
    }
}

impl OperationClient for AshClient {
    fn execute(&self, request: &ClientRequest) -> Result<ClientResponse, ClientError> {
        let mut attempt = 1;
        loop {
            let result = self.transport.execute(request.request());
            let retry_at = match &result {
                Ok(response)
                    if request
                        .retry_policy()
                        .should_retry_response(attempt, response.status()) =>
                {
                    response.retry_after_deadline().unwrap_or_else(|| {
                        Instant::now() + request.retry_policy().backoff_delay(attempt)
                    })
                }
                Err(error)
                    if request
                        .retry_policy()
                        .should_retry_transport_error(attempt, error) =>
                {
                    Instant::now() + request.retry_policy().backoff_delay(attempt)
                }
                _ => return result.map_err(ClientError::from),
            };
            attempt += 1;
            let delay = retry_at.saturating_duration_since(Instant::now());
            if !delay.is_zero() {
                thread::sleep(delay);
            }
        }
    }

    fn execute_with_cancellation(
        &self,
        request: &ClientRequest,
        cancellation: &CancellationToken,
    ) -> Result<ClientResponse, ClientError> {
        ash_async_utils::block_on(self.execute_async(request, cancellation, None))
    }

    fn execute_streaming(
        &self,
        request: &ClientRequest,
        sink: &mut dyn OperationStreamSink,
    ) -> Result<ClientResponse, ClientError> {
        self.execute_streaming_with_cancellation(request, &CancellationSource::new().token(), sink)
    }

    fn execute_streaming_with_cancellation(
        &self,
        request: &ClientRequest,
        cancellation: &CancellationToken,
        sink: &mut dyn OperationStreamSink,
    ) -> Result<ClientResponse, ClientError> {
        ash_async_utils::block_on(self.execute_async(request, cancellation, Some(sink)))
    }

    fn execute_async<'a>(
        &'a self,
        request: &'a ClientRequest,
        cancellation: &'a CancellationToken,
        sink: Option<&'a mut dyn OperationStreamSink>,
    ) -> OperationFuture<'a> {
        Box::pin(async move {
            let mut attempt = 1;
            let mut body = AttemptBody {
                sink,
                emitted: false,
                failure: None,
            };
            loop {
                check_cancellation(cancellation)?;
                let source = cancellation.child_source();
                let _guard = source.cancel_on_drop();
                let token = source.token();
                let streaming = body.sink.is_some();
                let result = if let Some(transport) = self.transport.async_client() {
                    transport
                        .send_async(
                            request.request(),
                            &token,
                            if streaming { Some(&mut body) } else { None },
                        )
                        .with_cancellation(token.clone())
                        .await
                        .map_err(|signal| ClientError::Cancelled(signal.reason().to_string()))?
                } else {
                    self.legacy_attempt(request, &token, &mut body).await?
                };
                check_cancellation(cancellation)?;
                if let Some(error) = body.failure.take() {
                    return Err(error);
                }
                let retry_at = match &result {
                    Ok(response)
                        if !body.emitted
                            && request
                                .retry_policy()
                                .should_retry_response(attempt, response.status()) =>
                    {
                        response.retry_after_deadline().unwrap_or_else(|| {
                            Instant::now() + request.retry_policy().backoff_delay(attempt)
                        })
                    }
                    Err(error)
                        if !body.emitted
                            && request
                                .retry_policy()
                                .should_retry_transport_error(attempt, error) =>
                    {
                        Instant::now() + request.retry_policy().backoff_delay(attempt)
                    }
                    _ => return result.map_err(ClientError::from),
                };
                attempt += 1;
                ash_async_utils::wait_until(std::future::pending::<()>(), retry_at, cancellation)
                    .await
                    .map_err(|signal| ClientError::Cancelled(signal.reason().to_string()))?;
            }
        })
    }
}

struct AttemptBody<'a> {
    sink: Option<&'a mut dyn OperationStreamSink>,
    emitted: bool,
    failure: Option<ClientError>,
}
impl HttpBodySink for AttemptBody<'_> {
    fn emit(&mut self, chunk: &[u8]) -> Result<(), HttpClientError> {
        let sink = self
            .sink
            .as_mut()
            .expect("only streaming attempts receive chunks");
        if let Err(error) = sink.emit(chunk) {
            self.failure = Some(error);
            return Err(HttpClientError::Transport(
                "stream consumer disconnected".into(),
            ));
        }
        self.emitted = true;
        Ok(())
    }
}

impl AshClient {
    // Synchronous third-party transports can ignore cancellation. Bound their
    // output and let the caller stop waiting even while a read is outstanding.
    async fn legacy_attempt(
        &self,
        request: &ClientRequest,
        token: &CancellationToken,
        body: &mut AttemptBody<'_>,
    ) -> Result<Result<ClientResponse, HttpClientError>, ClientError> {
        let transport = self.transport.clone();
        let request = request.request().clone();
        let cancellation = token.clone();
        let streaming = body.sink.is_some();
        let (sender, mut receiver) = mpsc::channel(1);
        let context = opentelemetry::Context::current();
        thread::Builder::new()
            .name("ash-http-legacy".into())
            .spawn(move || {
                let _context = context.attach();
                let response = if streaming {
                    transport.execute_streaming_with_cancellation(
                        &request,
                        &cancellation,
                        &mut ChannelHttpBodySink {
                            messages: sender.clone(),
                        },
                    )
                } else {
                    transport.execute_with_cancellation(&request, &cancellation)
                };
                let _ = sender.blocking_send(StreamingAttemptMessage::Complete(response));
            })
            .map_err(|_| ClientError::Transport("failed to start HTTP attempt".into()))?;
        loop {
            match receiver
                .recv()
                .with_cancellation(token.clone())
                .await
                .map_err(|signal| ClientError::Cancelled(signal.reason().to_string()))?
            {
                Some(StreamingAttemptMessage::Chunk(bytes)) => {
                    if let Err(error) = body.emit(&bytes) {
                        return Ok(Err(error));
                    }
                }
                Some(StreamingAttemptMessage::Complete(result)) => return Ok(result),
                None => {
                    return Err(ClientError::Transport(
                        "HTTP attempt ended without a result".into(),
                    ));
                }
            }
        }
    }
}

enum StreamingAttemptMessage {
    Chunk(Vec<u8>),
    Complete(Result<ClientResponse, HttpClientError>),
}

struct ChannelHttpBodySink {
    messages: mpsc::Sender<StreamingAttemptMessage>,
}

impl HttpBodySink for ChannelHttpBodySink {
    fn emit(&mut self, chunk: &[u8]) -> Result<(), HttpClientError> {
        self.messages
            .blocking_send(StreamingAttemptMessage::Chunk(chunk.to_vec()))
            .map_err(|_| HttpClientError::Transport("stream consumer disconnected".into()))
    }
}

fn check_cancellation(cancellation: &CancellationToken) -> Result<(), ClientError> {
    cancellation
        .check()
        .map_err(|signal| ClientError::Cancelled(signal.reason().to_string()))
}
