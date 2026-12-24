use super::LazyOperationClient;
use ash_client::ClientError;
use ash_client::ClientRequest;
use ash_client::ClientResponse;
use ash_client::OperationClient;
use ash_client::RetryPolicy;
use std::sync::Arc;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;

struct FixedClient;

impl OperationClient for FixedClient {
    fn execute_async<'a>(
        &'a self,
        _: &'a ash_client::ClientRequest,
        _: &'a ash_client::CancellationToken,
        sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
    ) -> ash_client::OperationFuture<'a> {
        Box::pin(async move {
            if sink.is_some() {
                return Err(ash_client::ClientError::InvalidRequest(
                    "streaming unavailable".into(),
                ));
            }
            Ok(ClientResponse::new(200, Vec::new(), b"ok".to_vec()))
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn initializes_once_when_the_first_operation_executes() {
    let calls = Arc::new(AtomicUsize::new(0));
    let factory_calls = Arc::clone(&calls);
    let client = LazyOperationClient::new(move || {
        factory_calls.fetch_add(1, Ordering::Relaxed);
        Ok(Arc::new(FixedClient))
    });
    assert_eq!(calls.load(Ordering::Relaxed), 0);
    let request = request();

    assert_eq!(client.execute(&request).await.unwrap().body(), b"ok");
    assert_eq!(client.execute(&request).await.unwrap().body(), b"ok");
    assert_eq!(calls.load(Ordering::Relaxed), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn caches_initialization_failure_as_a_transport_error() {
    let calls = Arc::new(AtomicUsize::new(0));
    let factory_calls = Arc::clone(&calls);
    let client = LazyOperationClient::new(move || {
        factory_calls.fetch_add(1, Ordering::Relaxed);
        Err(ClientError::Transport("platform roots unavailable".into()))
    });
    let request = request();

    for _ in 0..2 {
        assert_eq!(
            client.execute(&request).await,
            Err(ClientError::Transport("platform roots unavailable".into()))
        );
    }
    assert_eq!(calls.load(Ordering::Relaxed), 1);
}

fn request() -> ClientRequest {
    ClientRequest::post(
        "https://example.test/v1/responses",
        Vec::new(),
        Vec::new(),
        RetryPolicy::never(),
    )
    .unwrap()
}
