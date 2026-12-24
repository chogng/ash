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
use std::time::Instant;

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

/// Executes a provider operation with the caller's cancellation token.
/// Implementations own retries and must stop replaying after the first emitted chunk.
pub trait OperationClient: Send + Sync {
    fn execute_async<'a>(
        &'a self,
        request: &'a ClientRequest,
        cancellation: &'a CancellationToken,
        sink: Option<&'a mut dyn OperationStreamSink>,
    ) -> OperationFuture<'a>;

    fn execute<'a>(&'a self, request: &'a ClientRequest) -> OperationFuture<'a> {
        Box::pin(async move {
            self.execute_async(request, &CancellationSource::new().token(), None)
                .await
        })
    }

    fn execute_streaming<'a>(
        &'a self,
        request: &'a ClientRequest,
        sink: &'a mut dyn OperationStreamSink,
    ) -> OperationFuture<'a> {
        Box::pin(async move {
            self.execute_async(request, &CancellationSource::new().token(), Some(sink))
                .await
        })
    }
}

/// Applies the request retry policy to a shared HTTP transport.
pub struct AshClient {
    transport: Arc<dyn HttpClient>,
}

impl AshClient {
    pub fn new(transport: Arc<dyn HttpClient>) -> Self {
        Self { transport }
    }
}

impl OperationClient for AshClient {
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
                let result = self
                    .transport
                    .send_async(
                        request.request(),
                        &token,
                        if streaming { Some(&mut body) } else { None },
                    )
                    .with_cancellation(token.clone())
                    .await
                    .map_err(|signal| ClientError::Cancelled(signal.reason().to_string()))?;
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

fn check_cancellation(cancellation: &CancellationToken) -> Result<(), ClientError> {
    cancellation
        .check()
        .map_err(|signal| ClientError::Cancelled(signal.reason().to_string()))
}
