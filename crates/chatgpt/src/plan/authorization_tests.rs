use super::*;

#[tokio::test]
async fn independent_registration_has_its_own_client_host_and_resource() {
    let grant = Grant::new("urn:uuid:ash-host", None).await.unwrap();
    let url = Url::parse(&grant.url).unwrap();
    let query: BTreeMap<_, _> = url.query_pairs().into_owned().collect();
    assert_eq!(query["client_id"], DYNAMIC_CLIENT);
    assert_eq!(query["ext_agent_host_id"], "urn:uuid:ash-host");
    assert_eq!(query["resource"], RESOURCE);
    assert_eq!(query["code_challenge_method"], "S256");
    assert!(query["scope"].contains("chatgpt.tokens.use.direct"));
    assert_ne!(query["client_id"], crate::oauth::CLIENT_ID);
}

#[tokio::test]
async fn returning_registration_uses_its_issued_client_and_workspace_identity() {
    let registration = Registration {
        client_id: "oaiapp_workspace".into(),
        subject: "user".into(),
        email: None,
        revision: 1,
        tokens: None,
    };
    let grant = Grant::new("urn:uuid:ash-host", Some(registration))
        .await
        .unwrap();
    let url = Url::parse(&grant.url).unwrap();
    let query: BTreeMap<_, _> = url.query_pairs().into_owned().collect();
    assert_eq!(query["client_id"], "oaiapp_workspace");
    assert!(!query.contains_key("id_token_hint"));
    assert!(!query.contains_key("agent_name_hint"));
}

#[test]
fn token_response_requires_plan_grant_and_trusted_destination() {
    let mut response: TokenResponse = serde_json::from_value(serde_json::json!({
        "access_token":"access", "refresh_token":"refresh", "id_token":"id", "token_type":"Bearer", "expires_in":3600, "scope":"openid profile email"
    })).unwrap();
    assert!(response.into_tokens(None).is_err());
    assert!(trusted_auth_url("https://chatgpt.com/backend-api/codex").is_err());
    assert!(trusted_auth_url("https://evil.example/token").is_err());
}

#[tokio::test]
async fn cancelling_login_interrupts_an_incomplete_callback() {
    let grant = Grant::new("urn:uuid:ash-host", None).await.unwrap();
    let source = CancellationSource::new();
    let token = source.token();
    let mut peer = TcpStream::connect(grant.listener.local_addr().unwrap())
        .await
        .unwrap();
    peer.write_all(b"GET /auth/callback").await.unwrap();
    let callback = grant.callback(&token);
    tokio::pin!(callback);
    tokio::select! {
        biased;
        _ = &mut callback => panic!("incomplete request finished early"),
        _ = tokio::task::yield_now() => source.cancel(),
    };
    let result = timeout(Duration::from_secs(1), callback).await.unwrap();
    assert!(result.unwrap_err().to_string().contains("cancelled"));
}
