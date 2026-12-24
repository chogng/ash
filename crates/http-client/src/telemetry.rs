use crate::HttpBodySink;
use crate::HttpClient;
use crate::HttpClientError;
use crate::HttpMethod;
use crate::HttpRequest;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// A low-cardinality classification of an HTTP response status.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum HttpStatusClass {
    Informational,
    Success,
    Redirection,
    ClientError,
    ServerError,
    Other,
}

impl HttpStatusClass {
    fn from_status(status: u16) -> Self {
        match status {
            100..=199 => Self::Informational,
            200..=299 => Self::Success,
            300..=399 => Self::Redirection,
            400..=499 => Self::ClientError,
            500..=599 => Self::ServerError,
            _ => Self::Other,
        }
    }
}

/// A safe outcome classification for one raw transport attempt.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum HttpTransportOutcome {
    Response { status_class: HttpStatusClass },
    TransportFailure,
}

/// Non-sensitive telemetry emitted for a single raw HTTP transport attempt.
///
/// URL, headers, certificate material, request body, and response body are
/// intentionally absent. Byte counts, method, response status class, and
/// elapsed time are safe for aggregate transport metrics.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct HttpClientTelemetryEvent {
    pub method: HttpMethod,
    pub outcome: HttpTransportOutcome,
    pub request_body_bytes: usize,
    pub response_body_bytes: usize,
    pub elapsed: Duration,
}

/// Receives safe, low-cardinality facts about raw HTTP transport attempts.
///
/// Implementations may forward these events to logging, tracing, or metrics,
/// but must not combine them with URLs, header values, TLS material, or raw
/// protocol payloads.
pub trait HttpClientTelemetry: Send + Sync {
    fn finish_async(&self, event: HttpClientTelemetryEvent) {
        self.start().finish(event)
    }

    fn start(&self) -> Box<dyn HttpClientTelemetrySpan + '_>;
}

/// Owns one HTTP attempt's instrumentation and restores the caller's context when dropped.
pub trait HttpClientTelemetrySpan {
    fn finish(self: Box<Self>, event: HttpClientTelemetryEvent);
}

/// Adds safe transport telemetry around a raw HTTP client without changing its behavior.
pub struct TelemetryHttpClient {
    inner: Arc<dyn HttpClient>,
    telemetry: Arc<dyn HttpClientTelemetry>,
}

impl TelemetryHttpClient {
    pub fn new(inner: Arc<dyn HttpClient>, telemetry: Arc<dyn HttpClientTelemetry>) -> Self {
        Self { inner, telemetry }
    }
}
impl HttpClient for TelemetryHttpClient {
    fn send_async<'a>(
        &'a self,
        request: &'a HttpRequest,
        cancellation: &'a ash_async_utils::CancellationToken,
        sink: Option<&'a mut (dyn HttpBodySink + Send)>,
    ) -> crate::HttpFuture<'a> {
        Box::pin(async move {
            let started = Instant::now();
            let mut counting = sink.map(|inner| CountingHttpBodySink {
                inner,
                emitted_bytes: 0,
            });
            let result = self
                .inner
                .send_async(
                    request,
                    cancellation,
                    counting
                        .as_mut()
                        .map(|s| s as &mut (dyn HttpBodySink + Send)),
                )
                .await;
            let emitted = counting.map_or(0, |s| s.emitted_bytes);
            let (outcome, buffered) = match &result {
                Ok(response) => (
                    HttpTransportOutcome::Response {
                        status_class: HttpStatusClass::from_status(response.status()),
                    },
                    response.body().len(),
                ),
                Err(_) => (HttpTransportOutcome::TransportFailure, 0),
            };
            self.telemetry.finish_async(HttpClientTelemetryEvent {
                method: request.method(),
                outcome,
                request_body_bytes: request.body().len(),
                response_body_bytes: emitted.saturating_add(buffered),
                elapsed: started.elapsed(),
            });
            result
        })
    }
}

struct CountingHttpBodySink<'a, S: HttpBodySink + ?Sized> {
    inner: &'a mut S,
    emitted_bytes: usize,
}

impl<S: HttpBodySink + ?Sized> HttpBodySink for CountingHttpBodySink<'_, S> {
    fn emit(&mut self, chunk: &[u8]) -> Result<(), HttpClientError> {
        self.inner.emit(chunk)?;
        self.emitted_bytes = self.emitted_bytes.saturating_add(chunk.len());
        Ok(())
    }
}
