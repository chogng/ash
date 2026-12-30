use super::*;

#[test]
fn only_a_pdf_header_permits_larger_streamed_pages() {
    let chunk = vec![0; read::MAX_PAGE_BYTES];
    let mut pdf = PageBody::default();
    pdf.emit(b"\r\n%P").unwrap();
    pdf.emit(b"DF-1.7").unwrap();
    pdf.emit(&chunk).unwrap();
    assert!(is_pdf(&pdf.0));

    let mut other = PageBody::default();
    other.emit(b"HTML %PDF-1.7").unwrap();
    assert!(matches!(
        other.emit(&chunk),
        Err(HttpClientError::ResponseTooLarge)
    ));
}

#[test]
fn pdf_stream_rejects_the_first_byte_beyond_the_limit() {
    let mut pdf = PageBody(b"%PDF-1.7".to_vec());
    pdf.0.resize(MAX_PDF_BYTES, 0);
    assert!(matches!(
        pdf.emit(&[1]),
        Err(HttpClientError::ResponseTooLarge)
    ));
    assert_eq!(pdf.0.len(), MAX_PDF_BYTES);
}

#[tokio::test]
async fn only_retry_a_page_connection_once_before_receiving_bytes() {
    use ash_async_utils::CancellationSource;
    use std::sync::atomic::AtomicUsize;
    use std::sync::atomic::Ordering;

    struct Connection {
        attempts: AtomicUsize,
        failure: HttpConnectionFailure,
    }

    impl HttpClient for Connection {
        fn send_async<'a>(
            &'a self,
            request: &'a HttpRequest,
            _: &'a CancellationToken,
            _: Option<&'a mut (dyn HttpBodySink + Send)>,
        ) -> ash_http_client::HttpFuture<'a> {
            assert_eq!(request.url(), "https://example.org/paper");
            assert!(request.rejects_redirects());
            self.attempts.fetch_add(1, Ordering::Relaxed);
            Box::pin(async { Err(HttpClientError::Connection(self.failure)) })
        }
    }
    let request = HttpRequest::new(HttpMethod::Get, "https://example.org/paper", vec![], vec![])
        .unwrap()
        .without_redirects();
    let cancel = CancellationSource::new();
    for (failure, mut body, expected) in [
        (HttpConnectionFailure::Connect, Some(PageBody::default()), 2),
        (HttpConnectionFailure::Connect, None, 1),
        (HttpConnectionFailure::Connect, Some(PageBody(vec![1])), 1),
        (HttpConnectionFailure::Tls, Some(PageBody::default()), 1),
        (
            HttpConnectionFailure::SyntheticDns,
            Some(PageBody::default()),
            1,
        ),
    ] {
        let client = Connection {
            attempts: AtomicUsize::new(0),
            failure,
        };
        assert!(matches!(
            send(&client, &request, &cancel.token(), &mut body).await,
            Err(HttpClientError::Connection(e)) if e == failure
        ));
        assert_eq!(client.attempts.load(Ordering::Relaxed), expected);
    }
}
