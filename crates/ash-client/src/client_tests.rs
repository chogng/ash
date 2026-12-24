use super::*;
use ash_async_utils::CancellationSource;
use ash_http_client::HttpHeader;
use std::num::NonZeroU8;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

#[test]
fn target_rejects_a_non_http_base_url() {
    let target = ResolvedApiTarget::new(
        "file:///tmp/ash",
        Vec::new(),
        crate::RequestBinding::new(
            crate::RequestPurpose::Model,
            crate::RequestIdentity::Anonymous,
        ),
    );
    assert!(matches!(
        target.endpoint("responses"),
        Err(ClientError::InvalidRequest(_))
    ));
}

#[test]
fn retry_policy_never_replays_inference_by_default() {
    let policy = RetryPolicy::never();
    assert_eq!(policy.safety(), RetrySafety::Never);
    assert_eq!(policy.max_attempts(), NonZeroU8::MIN);
}

#[test]
fn retry_backoff_is_bounded() {
    let backoff = BackoffPolicy::new(Duration::from_millis(50), Duration::from_millis(120));
    assert_eq!(backoff.delay_before_retry(0), Duration::from_millis(50));
    assert_eq!(backoff.delay_before_retry(1), Duration::from_millis(100));
    assert_eq!(backoff.delay_before_retry(2), Duration::from_millis(120));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancellation_stops_waiting_for_an_active_transport_attempt() {
    let transport = Arc::new(BlockingHttpClient::default());
    let client = AshClient::new(transport.clone());
    let request = ClientRequest::post(
        "https://example.test/responses",
        Vec::new(),
        Vec::new(),
        RetryPolicy::never(),
    )
    .unwrap();
    let cancellation = CancellationSource::new();
    let canceller_source = cancellation.clone();
    let canceller_transport = transport.clone();
    let canceller = std::thread::spawn(move || {
        canceller_transport.wait_until_entered();
        canceller_source.cancel();
    });

    let result = client
        .execute_async(&request, &cancellation.token(), None)
        .await;

    assert!(matches!(result, Err(ClientError::Cancelled(_))));
    transport.release();
    transport.wait_until_finished();
    canceller.join().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn streaming_transport_failure_after_a_chunk_is_never_replayed() {
    let transport = Arc::new(PartialStreamingHttpClient::default());
    let client = AshClient::new(transport.clone());
    let request = ClientRequest::post(
        "https://example.test/responses",
        Vec::new(),
        Vec::new(),
        RetryPolicy::replayable(
            RetrySafety::Idempotent,
            NonZeroU8::new(2).unwrap(),
            BackoffPolicy::new(Duration::ZERO, Duration::ZERO),
        ),
    )
    .unwrap();
    let mut sink = CollectedBytes::default();

    let result = client.execute_streaming(&request, &mut sink).await;

    assert!(matches!(result, Err(ClientError::Transport(_))));
    assert_eq!(sink.bytes, b"partial");
    assert_eq!(transport.attempts.load(Ordering::Relaxed), 1);
}

#[test]
fn sse_decoder_joins_multiline_data_across_chunks() {
    let mut decoder = SseDecoder::new(1024).unwrap();
    assert!(
        decoder
            .push(b"event: update\r\ndata: first")
            .unwrap()
            .is_empty()
    );
    let frames = decoder.push(b"\r\ndata: second\r\n\r\n").unwrap();

    assert_eq!(
        frames,
        vec![SseFrame::Event(SseEvent {
            event: Some("update".into()),
            data: "first\nsecond".into(),
            id: None,
            retry: None,
        })]
    );
    decoder.finish().unwrap();
}

#[test]
fn sse_decoder_keeps_comments_separate_from_protocol_events() {
    let mut decoder = SseDecoder::new(1024).unwrap();
    let frames = decoder.push(b": keep-alive\n\ndata: [DONE]\n\n").unwrap();

    assert_eq!(frames.len(), 2);
    assert_eq!(frames[0], SseFrame::Comment);
    assert_eq!(
        frames[1],
        SseFrame::Event(SseEvent {
            event: None,
            data: "[DONE]".into(),
            id: None,
            retry: None,
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn telemetry_client_records_only_safe_operation_metadata() {
    let telemetry = Arc::new(CapturingTelemetry::default());
    let client = TelemetryOperationClient::new(
        Arc::new(StaticClient),
        telemetry.clone(),
        ClientOperation::new("model.inference.openai_responses"),
    );

    client
        .execute(
            &ClientRequest::post(
                "https://example.test/responses",
                vec![HttpHeader::new("Authorization", "Bearer secret")],
                br#"{"input":"private prompt"}"#.to_vec(),
                RetryPolicy::never(),
            )
            .unwrap(),
        )
        .await
        .unwrap();

    let event = telemetry.events.lock().unwrap()[0];
    assert_eq!(event.operation.name(), "model.inference.openai_responses");
    assert_eq!(event.outcome, ClientTelemetryOutcome::Succeeded);
}

#[derive(Default)]
struct CapturingTelemetry {
    events: Mutex<Vec<ClientTelemetryEvent>>,
}

impl ClientTelemetry for CapturingTelemetry {
    fn start(&self, _: ClientOperation) -> Box<dyn crate::ClientTelemetrySpan + '_> {
        Box::new(self)
    }
}

impl crate::ClientTelemetrySpan for &CapturingTelemetry {
    fn finish(self: Box<Self>, event: ClientTelemetryEvent) {
        self.events.lock().unwrap().push(event);
    }
}

struct StaticClient;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn operation_retries_only_retryable_http_failures() {
    use ash_http_client::HttpClientError;
    use ash_http_client::HttpConnectionFailure;

    for (error, attempts) in [
        (HttpClientError::InvalidRequest("policy denied".into()), 1),
        (
            HttpClientError::InvalidConfiguration("invalid proxy".into()),
            1,
        ),
        (
            HttpClientError::Connection(HttpConnectionFailure::CertificateConfiguration),
            1,
        ),
        (HttpClientError::ResponseTooLarge, 1),
        (HttpClientError::RedirectLimitExceeded, 1),
        (
            HttpClientError::Connection(HttpConnectionFailure::Connect),
            2,
        ),
        (
            HttpClientError::Transport("connection interrupted".into()),
            2,
        ),
    ] {
        for streaming in [false, true] {
            for cancellable in [false, true] {
                let transport = Arc::new(FailingHttpClient {
                    error: error.clone(),
                    attempts: AtomicUsize::new(0),
                });
                let client = AshClient::new(transport.clone());
                let request = ClientRequest::new(
                    ash_http_client::HttpMethod::Get,
                    "https://example.test/catalog",
                    vec![],
                    vec![],
                    RetryPolicy::replayable(
                        RetrySafety::Idempotent,
                        NonZeroU8::new(2).unwrap(),
                        BackoffPolicy::new(Duration::ZERO, Duration::ZERO),
                    ),
                )
                .unwrap();
                let source = CancellationSource::new();
                let mut sink = CollectedBytes::default();
                let result = match (streaming, cancellable) {
                    (false, false) => client.execute(&request).await,
                    (false, true) => client.execute_async(&request, &source.token(), None).await,
                    (true, false) => client.execute_streaming(&request, &mut sink).await,
                    (true, true) => {
                        client
                            .execute_async(&request, &source.token(), Some(&mut sink))
                            .await
                    }
                };
                assert_eq!(result, Err(ClientError::from(error.clone())));
                assert_eq!(
                    transport.attempts.load(Ordering::Relaxed),
                    attempts,
                    "{error:?}, streaming={streaming}, cancellable={cancellable}"
                );
                assert!(sink.bytes.is_empty());
                assert!(!source.token().is_cancelled());
            }
        }
    }
}

struct FailingHttpClient {
    error: ash_http_client::HttpClientError,
    attempts: AtomicUsize,
}

impl ash_http_client::HttpClient for FailingHttpClient {
    fn send_async<'a>(
        &'a self,
        request: &'a ash_http_client::HttpRequest,
        _: &'a ash_http_client::CancellationToken,
        sink: Option<&'a mut (dyn ash_http_client::HttpBodySink + Send)>,
    ) -> ash_http_client::HttpFuture<'a> {
        Box::pin(async move {
            match sink {
                Some(_) => self.execute(request).await,
                None => {
                    self.attempts.fetch_add(1, Ordering::Relaxed);
                    Err(self.error.clone())
                }
            }
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unary_operation_clients_reject_streaming_before_sending() {
    struct UnaryOnly;
    impl OperationClient for UnaryOnly {
        fn execute_async<'a>(
            &'a self,
            _: &'a crate::ClientRequest,
            _: &'a crate::CancellationToken,
            sink: Option<&'a mut dyn crate::OperationStreamSink>,
        ) -> crate::OperationFuture<'a> {
            Box::pin(async move {
                if sink.is_some() {
                    return Err(crate::ClientError::InvalidRequest(
                        "streaming unavailable".into(),
                    ));
                }
                panic!("a streaming request must not execute a unary operation")
            })
        }
    }
    let request = ClientRequest::post(
        "https://example.test/stream",
        Vec::new(),
        Vec::new(),
        RetryPolicy::never(),
    )
    .unwrap();
    let mut sink = CollectedBytes::default();
    assert_eq!(
        UnaryOnly.execute_streaming(&request, &mut sink).await,
        Err(ClientError::InvalidRequest(
            "operation client does not support streaming".into()
        ))
    );
    assert!(sink.bytes.is_empty());
}

impl OperationClient for StaticClient {
    fn execute_async<'a>(
        &'a self,
        _: &'a crate::ClientRequest,
        _: &'a crate::CancellationToken,
        sink: Option<&'a mut dyn crate::OperationStreamSink>,
    ) -> crate::OperationFuture<'a> {
        Box::pin(async move {
            if sink.is_some() {
                return Err(crate::ClientError::InvalidRequest(
                    "streaming unavailable".into(),
                ));
            }
            Ok(ClientResponse::new(
                200,
                Vec::new(),
                br#"{"ok":true}"#.to_vec(),
            ))
        })
    }
}

#[derive(Default)]
struct CollectedBytes {
    bytes: Vec<u8>,
}

impl OperationStreamSink for CollectedBytes {
    fn emit(&mut self, chunk: &[u8]) -> Result<(), ClientError> {
        self.bytes.extend_from_slice(chunk);
        Ok(())
    }
}

#[derive(Default)]
struct PartialStreamingHttpClient {
    attempts: AtomicUsize,
}

impl ash_http_client::HttpClient for PartialStreamingHttpClient {
    fn send_async<'a>(
        &'a self,
        _: &'a ash_http_client::HttpRequest,
        _: &'a ash_http_client::CancellationToken,
        sink: Option<&'a mut (dyn ash_http_client::HttpBodySink + Send)>,
    ) -> ash_http_client::HttpFuture<'a> {
        Box::pin(async move {
            match sink {
                Some(sink) => {
                    self.attempts.fetch_add(1, Ordering::Relaxed);
                    sink.emit(b"partial")?;
                    Err(ash_http_client::HttpClientError::Transport(
                        "fixture stream interrupted".into(),
                    ))
                }
                None => {
                    panic!("streaming operation must use the streaming transport path")
                }
            }
        })
    }
}

#[derive(Default)]
struct BlockingHttpClient {
    state: Mutex<BlockingHttpState>,
    changed: Condvar,
}

#[derive(Default)]
struct BlockingHttpState {
    entered: bool,
    released: bool,
    finished: bool,
}

impl BlockingHttpClient {
    fn wait_until_entered(&self) {
        let mut state = self.state.lock().unwrap();
        while !state.entered {
            state = self.changed.wait(state).unwrap();
        }
    }

    fn release(&self) {
        let mut state = self.state.lock().unwrap();
        state.released = true;
        self.changed.notify_all();
    }

    fn wait_until_finished(&self) {
        let mut state = self.state.lock().unwrap();
        while !state.finished {
            state = self.changed.wait(state).unwrap();
        }
    }
}

impl ash_http_client::HttpClient for BlockingHttpClient {
    fn send_async<'a>(
        &'a self,
        _: &'a ash_http_client::HttpRequest,
        _: &'a ash_http_client::CancellationToken,
        sink: Option<&'a mut (dyn ash_http_client::HttpBodySink + Send)>,
    ) -> ash_http_client::HttpFuture<'a> {
        Box::pin(async move {
            if sink.is_some() {
                return Err(ash_http_client::HttpClientError::InvalidRequest(
                    "streaming unavailable".into(),
                ));
            }
            let mut state = self.state.lock().unwrap();
            state.entered = true;
            self.changed.notify_all();
            while !state.released {
                state = self.changed.wait(state).unwrap();
            }
            state.finished = true;
            self.changed.notify_all();
            Ok(ClientResponse::new(200, Vec::new(), Vec::new()))
        })
    }
}
