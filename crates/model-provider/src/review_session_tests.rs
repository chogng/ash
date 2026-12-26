use super::*;
use crate::ModelId;
use crate::ModelProviderRuntime;
use crate::provider::DiscardModelEvents;
use crate::tests::FailingTransport;
use crate::tests::provider_config_with_endpoint;
use ash_api::InputItem;
use ash_api::Message;
use ash_api::MessageRole;
use ash_http_client::HttpClientConfig;
use ash_http_client::OutboundNetworkSnapshot;
use ash_http_client::ProxyPolicy;
use ash_secrets::MemorySecretStore;
use ash_secrets::SecretStore;
use ash_secrets::SecretValue;
use ash_websocket_client::WebSocketConnector;
use futures::SinkExt;
use futures::StreamExt;
use model_provider_info::ProviderConfigRegistry;
use serde_json::Value;
use serde_json::json;
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message as Frame;

#[tokio::test]
async fn prewarms_one_socket_but_never_continues_an_earlier_review() {
    let secrets = Arc::new(MemorySecretStore::default());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let config = provider_config_with_endpoint(
        "openai",
        format!("http://{}/v1", listener.local_addr().unwrap()),
    );
    secrets
        .store(
            &crate::provider_api_key_secret_key(&config.connection),
            &SecretValue::new(b"fixture-key".to_vec()),
        )
        .unwrap();
    let runtime = ModelProviderRuntime::with_client_and_secrets(
        ProviderConfigRegistry::builtin(),
        Arc::new(FailingTransport),
        secrets,
    );
    let id = ModelId::new("gpt-5.6").unwrap();
    let provider = runtime.instantiate(&config).await.unwrap();
    let model = provider.resolve_model(&id).await.unwrap();
    assert!(ReviewSession::start(&provider, &model).is_none());
    let runtime = runtime.with_review_connector(WebSocketConnector::new(
        OutboundNetworkSnapshot::new(
            HttpClientConfig::new().with_proxy_policy(ProxyPolicy::Direct),
        )
        .unwrap(),
    ));
    let server = tokio::spawn(async move {
        let (tcp, _) = listener.accept().await.unwrap();
        let mut ws = tokio_tungstenite::accept_async(tcp).await.unwrap();
        for (id, count) in [("one", 1), ("two", 3)] {
            let frame = ws.next().await.unwrap().unwrap();
            let body: Value = serde_json::from_str(frame.to_text().unwrap()).unwrap();
            assert_eq!(body["model"], "gpt-5.6");
            assert_eq!(body["input"].as_array().unwrap().len(), count);
            assert!(body.get("previous_response_id").is_none());
            let response = json!({"type":"response.completed","response":{
                "id":id,"status":"completed","output":[{"type":"message","id":"reply",
                "role":"assistant","status":"completed","content":[{"type":"output_text","text":"deny","annotations":[]}]}]
            }});
            ws.send(Frame::Text(response.to_string().into()))
                .await
                .unwrap();
        }
    });
    let mut provider = runtime.instantiate(&config).await.unwrap();
    let session = ReviewSession::start(&provider, &model).unwrap();
    let token = CancellationSource::new().token();
    let mut request = ModelRequest::text("original");
    // No socket yet. The ordinary provider path stays available during setup.
    assert!(session.idle.lock().unwrap().is_none());
    tokio::time::timeout(Duration::from_secs(5), async {
        while !session.warmup.is_finished() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert!(session.idle.lock().unwrap().is_some());
    provider.review_session = Some(Arc::new(session));
    let invoker = provider.build_model(&id).await.unwrap();
    assert_eq!(
        invoker
            .execute_async(&request, &token, None)
            .await
            .unwrap()
            .text(),
        "deny"
    );
    // An exact append would normally be eligible for a previous_response_id delta.
    request.input.extend([
        InputItem::Message(Message::text(MessageRole::Assistant, "deny")),
        InputItem::Message(Message::text(MessageRole::User, "next")),
    ]);
    assert_eq!(
        invoker
            .execute_async(&request, &token, None)
            .await
            .unwrap()
            .text(),
        "deny"
    );
    server.await.unwrap();
    let session = provider.review_session.unwrap();
    let other = ResolvedApiTarget::new(
        "https://other.invalid".to_owned(),
        vec![],
        ash_client::RequestBinding::new(
            ash_client::RequestPurpose::Model,
            ash_client::RequestIdentity::Anonymous,
        ),
    );
    assert!(
        session
            .invoke(&other, &request, &token, &mut DiscardModelEvents)
            .await
            .is_none()
    );
    assert!(session.idle.lock().unwrap().is_none());
}
