use serde_json::json;

use super::ArchiveRequest;
use super::ConnectedRequest;
use super::SessionRequest;
use super::StandaloneRequest;

#[test]
fn session_requests_forward_only_chat_arguments() {
    for request in [
        json!({"action": "list"}),
        json!({"action": "read", "sessionId": "s"}),
        json!({"action": "respond", "projectId": "p", "text": "sample"}),
        json!({"action": "respond", "modelId": "m", "sessionId": "s", "text": "reply"}),
    ] {
        let bound: ConnectedRequest = serde_json::from_value(json!({
            "connectorId": "example/echo:connector:demo",
            "connectionGeneration": 3,
            "packageDigest": "digest",
            "request": request,
        }))
        .unwrap();
        assert_eq!(serde_json::to_value(bound.request).unwrap(), request);
    }
}

#[test]
fn session_requests_reject_redirects_and_extra_arguments() {
    for request in [
        json!({"action": "list", "tool": "other"}),
        json!({"action": "read", "sessionId": "s", "server": "other"}),
        json!({"action": "read"}),
        json!({"action": "respond", "text": "reply", "connectionGeneration": 4}),
        json!({"action": "execute"}),
        json!({"action": "poll", "scope": "account", "turnId": "t"}),
        json!({"action": "startSync", "url": "https://example.org/"}),
    ] {
        assert!(serde_json::from_value::<SessionRequest>(request).is_err());
    }
}

#[test]
fn standalone_chat_cannot_receive_a_connected_envelope() {
    let standalone = json!({"packageDigest": "digest", "request": {"action": "list"}});
    assert!(serde_json::from_value::<StandaloneRequest>(standalone.clone()).is_ok());
    assert!(serde_json::from_value::<ConnectedRequest>(standalone).is_err());
    let connected = json!({
        "packageDigest": "digest",
        "connectorId": "example",
        "connectionGeneration": 1,
        "request": {"action": "list"}
    });
    assert!(serde_json::from_value::<StandaloneRequest>(connected).is_err());
}

#[test]
fn archive_requests_are_bounded_and_never_accepted_as_connected_chat() {
    let id = "142cbcee-16ed-48ba-bb0c-e1c558b815a1";
    for request in [
        json!({"action": "describe"}),
        json!({"action": "append", "transferId": id, "index": 0, "data": "e30=", "final": true}),
        json!({"action": "read", "transferId": id, "index": 511}),
        json!({"action": "discard", "transferId": id}),
    ] {
        let bound: StandaloneRequest<ArchiveRequest> = serde_json::from_value(json!({
            "packageDigest": "digest",
            "request": request,
        }))
        .unwrap();
        assert!(bound.request.valid());
        assert_eq!(serde_json::to_value(bound.request).unwrap(), request);
        assert!(serde_json::from_value::<SessionRequest>(request).is_err());
    }
    for request in [
        json!({"action": "describe", "path": "/example"}),
        json!({"action": "read", "sessionId": "s"}),
        json!({"action": "read", "transferId": id, "index": 512}),
        json!({"action": "append", "transferId": "file", "index": 0, "data": "QQ==", "final": true}),
        json!({"action": "append", "transferId": id, "index": 0, "data": "A".repeat(174765), "final": true}),
    ] {
        assert!(!serde_json::from_value::<ArchiveRequest>(request).is_ok_and(|item| item.valid()));
    }
}

#[test]
fn document_provider_accepts_only_bound_document_operations() {
    let id = "d".repeat(64);
    let revision = "a".repeat(64);
    for request in [
        json!({"action":"describe"}),
        json!({"action":"connect"}),
        json!({"action":"disconnect","id":id}),
        json!({"action":"bind","id":id,"sessionId":"s","threadId":"t"}),
    ] {
        let parsed: super::DocumentRequest = serde_json::from_value(request.clone()).unwrap();
        assert!(parsed.valid());
        assert_eq!(serde_json::to_value(parsed).unwrap(), request);
    }
    for request in [
        json!({"action":"bind","id":id,"sessionId":"","threadId":"t"}),
        json!({"action":"bind","id":id,"sessionId":"s","threadId":"t","tools":["forged"]}),
        json!({"action":"connect","path":"elsewhere"}),
        json!({"action":"apply","id":id,"name":"highlight","input":{}}),
        json!({"action":"apply","id":id,"revision":revision,"name":"any/tool","input":{}}),
        json!({"action":"apply","id":id,"revision":revision,"name":"highlight","input":{},"tool":"other"}),
        json!({"action":"apply","id":id,"revision":revision,"name":"highlight","input":{"text":"a".repeat(131072)}}),
        json!({"action":"read","id":"file","offset":0}),
        json!({"action":"read","id":id,"offset":1}),
        json!({"action":"edit","id":id,"revision":revision,"changes":[]}),
        json!({"action":"edit","id":id,"revision":revision,"changes":[{"start":3,"end":1,"text":"bad"}]}),
        json!({"action":"execute","code":"invalid"}),
    ] {
        assert!(
            !serde_json::from_value::<super::DocumentRequest>(request).is_ok_and(|r| r.valid())
        );
    }
}

#[test]
fn document_access_requires_the_original_server_session_and_thread() {
    let grants = super::DocumentBindings::default();
    grants
        .bind("s".into(), "t".into(), "handle".into())
        .unwrap();
    assert!(grants.visible("s"));
    assert!(!grants.visible("other"));
    assert!(grants.bind("s".into(), "t".into(), "new".into()).is_none());
    assert!(
        grants
            .bind("other".into(), "t".into(), "handle".into())
            .is_none()
    );
    assert_eq!(grants.handle("s", "t").as_deref(), Some("handle"));
    assert_eq!(grants.handle("other", "t"), None);
    assert_eq!(grants.handle("s", "other"), None);
    assert_eq!(super::DocumentBindings::default().handle("s", "t"), None);
    grants.disconnect("handle");
    assert_eq!(grants.handle("s", "t"), None);
    assert!(!grants.visible("s"));
}
