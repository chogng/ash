use crate::github_test_support::RecordingHttpClient;
use crate::github_test_support::definition;
use ash_http_client::HttpClient;
use ash_http_client::HttpResponse;
use std::sync::Arc;

use super::*;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_device_flow_uses_public_client_protocol_and_projects_account() {
    let http = Arc::new(RecordingHttpClient::new([
        HttpResponse::new(
            200,
            Vec::new(),
            br#"{"device_code":"device-secret","user_code":"ABCD-EFGH","verification_uri":"https://github.com/login/device","expires_in":900,"interval":5}"#.to_vec(),
        ),
        HttpResponse::new(
            200,
            Vec::new(),
            br#"{"error":"authorization_pending"}"#.to_vec(),
        ),
        HttpResponse::new(
            200,
            Vec::new(),
            br#"{"access_token":"gho_access","token_type":"bearer","scope":"repo"}"#.to_vec(),
        ),
        HttpResponse::new(
            200,
            Vec::new(),
            br#"{"id":42,"login":"octocat","name":"  "}"#.to_vec(),
        ),
    ]));
    let port: Arc<dyn HttpClient> = http.clone();
    let provider = GitHubDeviceOAuthProvider::new(
        GitHubDeviceOAuthConfig {
            client_id: "public-client".into(),
            scopes: vec!["repo".into()],
        },
        port,
    )
    .unwrap();
    let grant = provider.start(&definition()).await.unwrap();
    assert_eq!(grant.user_code, "ABCD-EFGH");
    assert!(matches!(
        provider
            .poll(
                &definition(),
                ConnectorDeviceOAuthPollRequest {
                    device_code: &grant.device_code,
                },
            )
            .await
            .unwrap(),
        ConnectorDeviceOAuthPoll::Pending
    ));
    let completed = provider
        .poll(
            &definition(),
            ConnectorDeviceOAuthPollRequest {
                device_code: &grant.device_code,
            },
        )
        .await
        .unwrap();
    let ConnectorDeviceOAuthPoll::Complete(credential) = completed else {
        panic!("expected completed credential");
    };
    assert_eq!(credential.account_id.as_str(), "42");
    assert_eq!(credential.account_display_name, "octocat");
    assert_eq!(credential.runtime_secret.expose(), b"gho_access");
    let requests = http.requests.lock().unwrap();
    let token_body = std::str::from_utf8(requests[1].body()).unwrap();
    let token_fields = url::form_urlencoded::parse(token_body.as_bytes())
        .collect::<std::collections::BTreeMap<_, _>>();
    assert_eq!(
        token_fields.get("grant_type").map(|value| value.as_ref()),
        Some("urn:ietf:params:oauth:grant-type:device_code")
    );
    assert!(!token_body.contains("client_secret"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_slow_down_maps_to_generic_poll_control() {
    let http: Arc<dyn HttpClient> = Arc::new(RecordingHttpClient::new([HttpResponse::new(
        200,
        Vec::new(),
        br#"{"error":"slow_down"}"#.to_vec(),
    )]));
    let provider = GitHubDeviceOAuthProvider::new(
        GitHubDeviceOAuthConfig {
            client_id: "public-client".into(),
            scopes: Vec::new(),
        },
        http,
    )
    .unwrap();
    assert!(matches!(
        provider
            .poll(
                &definition(),
                ConnectorDeviceOAuthPollRequest {
                    device_code: &SecretValue::new(b"device".to_vec()),
                },
            )
            .await
            .unwrap(),
        ConnectorDeviceOAuthPoll::SlowDown
    ));
}
