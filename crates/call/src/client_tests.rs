use super::*;
use ash_http_client::HttpClientError;
use ash_http_client::HttpResponse;

#[derive(Default)]
struct Authority(Mutex<Vec<Value>>);

impl HttpClient for Authority {
    fn execute(&self, request: &HttpRequest) -> Result<HttpResponse, HttpClientError> {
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
    }
}

#[test]
fn retry_after_authority_failure_reuses_the_original_invitation() {
    let authority = Arc::new(Authority::default());
    let client = CallClient::new(
        "http://localhost/",
        MemberCredential::generate(),
        authority.clone(),
    )
    .unwrap();
    assert!(matches!(
        client.invite_member("invite", 1, CallRole::Speaker),
        Err(InvitationError::Authority(CallError::Transport))
    ));
    let credential = client
        .clone()
        .invite_member("invite", 1, CallRole::Speaker)
        .unwrap();
    for (revision, role) in [(2, CallRole::Speaker), (1, CallRole::Listener)] {
        assert!(matches!(
            client.invite_member("invite", revision, role),
            Err(InvitationError::OperationConflict)
        ));
    }
    let requests = authority.0.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert!(requests[0] == requests[1]);
    assert!(requests[1]["memberCredential"] == credential.expose());
}
