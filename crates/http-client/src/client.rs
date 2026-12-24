use crate::HttpBodySink;
use crate::HttpClientError;
use crate::HttpRequest;
use crate::HttpResponse;
use ash_async_utils::CancellationSource;

pub type HttpFuture<'a> =
    std::pin::Pin<Box<dyn Future<Output = Result<HttpResponse, HttpClientError>> + Send + 'a>>;

/// Executes one HTTP attempt in the caller's task without retrying.
/// Successful streams deliver chunks to the sink. Other bodies stay buffered.
/// Redirect restrictions on the request take precedence over the network policy.
pub trait HttpClient: Send + Sync {
    fn send_async<'a>(
        &'a self,
        request: &'a HttpRequest,
        cancellation: &'a ash_async_utils::CancellationToken,
        sink: Option<&'a mut (dyn HttpBodySink + Send)>,
    ) -> HttpFuture<'a>;

    fn execute<'a>(&'a self, request: &'a HttpRequest) -> HttpFuture<'a> {
        Box::pin(async move {
            self.send_async(request, &CancellationSource::new().token(), None)
                .await
        })
    }

    fn execute_streaming<'a>(
        &'a self,
        request: &'a HttpRequest,
        sink: &'a mut (dyn HttpBodySink + Send),
    ) -> HttpFuture<'a> {
        Box::pin(async move {
            self.send_async(request, &CancellationSource::new().token(), Some(sink))
                .await
        })
    }
}
