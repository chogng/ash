use super::*;

#[test]
fn environment_cannot_change_endpoint() {
    assert_eq!(
        environment_path("env-1").unwrap(),
        "cmc_internal/api/agents/environments/env-1"
    );
    for id in ["", "..", "../other", "a?b", "%2f", "a#b"] {
        assert!(environment_path(id).is_err());
    }
}

#[test]
fn only_private_credential_free_addresses_are_published() {
    let check = |url: &str, visibility: &str| {
        Forwarding {
            port: 3000,
            visibility: visibility.into(),
            url: url.into(),
        }
        .validate()
    };
    assert!(check("https://example.test/", "private").is_ok());
    assert!(check("https://example.test/", "public").is_err());
    assert!(check("http://example.test/", "private").is_err());
    assert!(check("https://user:pass@example.test/", "private").is_err());
}

#[tokio::test]
async fn mission_control_uses_the_environment_authority_and_private_port_gateway() {
    use crate::tests::FakeHttp;
    use std::sync::Arc;
    let http = Arc::new(FakeHttp::default());
    let client = crate::tests::github(http.clone()).await;
    let port = serde_json::json!({"port":6080,"url":"https://preview.test","visibility":"private"});
    http.push(
        200,
        serde_json::json!({"id":"env","capabilities":{"features":["desktop-preview"]}}),
    );
    http.push(200, serde_json::json!({"ports":[port.clone()]}));
    http.push(200, port);
    http.push(204, serde_json::Value::Null);
    for action in [
        SandboxAction::Environment,
        SandboxAction::List,
        SandboxAction::Forward(6080),
        SandboxAction::Stop(6080),
    ] {
        execute(&client, "env", action).await.unwrap();
    }
    let requests = http.requests.lock().unwrap();
    assert_eq!(
        requests[0].url(),
        "https://api.githubcopilot.com/agents/environments/env"
    );
    assert_eq!(
        requests[1].url(),
        "https://api.github.com/cmc_internal/api/agents/environments/env/ports"
    );
    assert_eq!(requests[2].url(), format!("{}/6080", requests[1].url()));
    assert_eq!(requests[2].method(), HttpMethod::Put);
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(requests[2].body()).unwrap(),
        serde_json::json!({"visibility":"private"})
    );
    assert_eq!(requests[3].method(), HttpMethod::Delete);
    assert_eq!(requests[3].url(), requests[2].url());
}

#[tokio::test]
async fn preview_control_requires_both_features_and_a_supported_port() {
    let http = std::sync::Arc::new(crate::tests::FakeHttp::default());
    let client = crate::tests::github(http.clone()).await;
    for (port, features, expected) in [
        (6080, vec!["desktop-preview"], true),
        (6081, vec!["desktop-preview"], false),
        (6081, vec!["desktop-control"], false),
        (6081, vec!["desktop-preview", "desktop-control"], true),
        (3000, vec!["desktop-preview", "desktop-control"], false),
    ] {
        http.push(
            200,
            serde_json::json!({"id":"env","capabilities":{"features":features}}),
        );
        let result = execute(&client, "env", SandboxAction::Preview(port))
            .await
            .unwrap();
        assert!(
            matches!(result, SandboxResult::PreviewSupported(supported) if supported == expected)
        );
    }
}
