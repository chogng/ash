use super::*;
use ash_http_client::HttpResponse;

#[derive(Default)]
struct Authority(Mutex<Vec<Value>>);

impl HttpClient for Authority {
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
            let mut requests = self.0.lock().unwrap();
            requests.push(serde_json::from_slice(request.body()).unwrap());
            if requests.len() == 1 {
                return Ok(HttpResponse::new(503, vec![], vec![]));
            }
            Ok(HttpResponse::new(
                200,
                vec![],
                serde_json::to_vec(&CallSnapshot {
                    id: "call".into(),
                    channel_id: None,
                    revision: 2,
                    media_epoch: 1,
                    media_room: "room".into(),
                    media_state: crate::MediaState::Ready,
                    members: vec![],
                    documents: vec![],
                })
                .unwrap(),
            ))
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn retry_after_authority_failure_reuses_the_original_invitation() {
    let authority = Arc::new(Authority::default());
    let client = CallClient::new(
        "http://localhost/",
        MemberCredential::generate(),
        authority.clone(),
    )
    .unwrap();
    assert!(matches!(
        client.invite_member("invite", 1, CallRole::Speaker).await,
        Err(InvitationError::Authority(CallError::Transport))
    ));
    let credential = client
        .clone()
        .invite_member("invite", 1, CallRole::Speaker)
        .await
        .unwrap();
    for (revision, role) in [(2, CallRole::Speaker), (1, CallRole::Listener)] {
        assert!(matches!(
            client.invite_member("invite", revision, role).await,
            Err(InvitationError::OperationConflict)
        ));
    }
    let requests = authority.0.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert!(requests[0] == requests[1]);
    assert!(requests[1]["memberCredential"] == credential.expose());
}
