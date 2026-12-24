use serde_json::json;

#[test]
fn document_provider_accepts_only_bound_document_operations() {
    let id = "d".repeat(64);
    let revision = "a".repeat(64);
    for request in [
        json!({"action":"describe"}),
        json!({"action":"authorize","application":"App.A","id":id}),
        json!({"action":"revoke","id":id}),
        json!({"action":"bind","grant":id,"id":id,"sessionId":"s","threadId":"t"}),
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
        json!({"action":"authorize","application":"App.A","id":"bad"}),
        json!({"action":"revoke","id":id,"application":"App.B"}),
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
    let binding_id = grants
        .bind("s".into(), "t".into(), "handle".into(), None)
        .unwrap();
    assert!(grants.handle_for("s", "t", Some(&binding_id)).is_some());
    assert!(grants.handle_for("s", "t", Some("other")).is_none());
    assert!(grants.visible("s"));
    assert!(!grants.visible("other"));
    assert!(
        grants
            .bind("s".into(), "t".into(), "new".into(), None)
            .is_none()
    );
    assert!(
        grants
            .bind("other".into(), "t".into(), "handle".into(), None)
            .is_none()
    );
    assert_eq!(grants.handle("s", "t").as_deref(), Some("handle"));
    assert_eq!(grants.handle("other", "t"), None);
    assert_eq!(grants.handle("s", "other"), None);
    assert_eq!(super::DocumentBindings::default().handle("s", "t"), None);
    grants.disconnect("handle");
    assert_eq!(grants.handle("s", "t"), None);
    assert!(!grants.visible("s"));
    let replacement = grants
        .bind("s".into(), "t".into(), "handle".into(), None)
        .unwrap();
    assert_ne!(replacement, binding_id);
    assert_eq!(grants.handle_for("s", "t", Some(&binding_id)), None);
    assert_eq!(
        grants.handle_for("s", "t", Some(&replacement)).as_deref(),
        Some("handle")
    );
}

#[test]
fn desktop_authority_is_scoped_to_one_server_and_window_and_rechecked_after_bind() {
    let writer = super::DocumentBindings::new(Some("App.Writer"));
    let sheets = super::DocumentBindings::new(Some("App.Sheets"));
    let local = super::DocumentBindings::default();
    assert!(local.authorize("App.Writer", "window".into()).is_none());
    assert!(!local.can_bind(Some("window")));
    assert!(!writer.can_bind(None));
    assert!(writer.authorize("App.Sheets", "window".into()).is_none());
    writer.authorize("App.Writer", "window".into()).unwrap();
    assert!(!sheets.can_bind(Some("window")));
    for (owner, grant, id) in [
        (&writer, "window", "one"),
        (&writer, "window", "two"),
        (&writer, "other", "three"),
        (&sheets, "window", "four"),
    ] {
        if !owner.can_bind(Some(grant)) {
            owner
                .authorize(owner.application.as_deref().unwrap(), grant.into())
                .unwrap();
        }
        owner
            .bind("s".into(), id.into(), id.into(), Some(grant.into()))
            .unwrap();
    }
    assert!(writer.can_bind(Some("window")));
    writer.revoke("window").unwrap();
    assert!(
        writer
            .bind(
                "s".into(),
                "late".into(),
                "late".into(),
                Some("window".into())
            )
            .is_none()
    );
    assert_eq!(writer.handle("s", "one"), None);
    assert_eq!(writer.handle("s", "two"), None);
    assert_eq!(writer.handle("s", "three").as_deref(), Some("three"));
    assert_eq!(sheets.handle("s", "four").as_deref(), Some("four"));
}

#[test]
fn retired_catalog_closes_existing_threads_and_rejects_pending_and_new_grants() {
    let grants = super::DocumentBindings::new(Some("App.Writer"));
    grants.authorize("App.Writer", "window".into()).unwrap();
    grants
        .bind(
            "s".into(),
            "t".into(),
            "handle".into(),
            Some("window".into()),
        )
        .unwrap();
    grants.retire();
    assert!(!grants.visible("s"));
    assert!(grants.handle("s", "t").is_none());
    assert!(grants.authorize("App.Writer", "new".into()).is_none());
    assert!(!grants.can_bind(Some("window")));
    let plain = super::DocumentBindings::default();
    plain.retire();
    assert!(!plain.can_bind(None));
}
