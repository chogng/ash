use super::*;
use ash_plugin::DesktopAccess;
use serde_json::json;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;
use std::time::Duration;

fn fixture(root: &Path) -> (DesktopGrant, AgentStdioOptions) {
    fs::write(root.join("example.cjs"), "require('./ash-desktop.cjs')").unwrap();
    fs::write(root.join("echo.ps1"), "untrusted").unwrap();
    let grant = serde_json::from_value(json!({
        "packageId":"test@test","server":"example","application":"Example.App",
        "target":{"publisherName":"Example","productName":"Office","binaryName":"TEST.EXE","windowClass":"Window","interface":"wordDocumentV1"}
    })).unwrap();
    let options = AgentStdioOptions {
        desktop_access: Some(DesktopAccess {
            application: "Example.App".into(),
            modules: vec![],
        }),
        ..Default::default()
    };
    (grant, options)
}

#[test]
fn native_client_updates_independently_but_cannot_replace_the_worker() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let (grant, options) = fixture(&root);
    let entry = root.join("example.cjs");
    let prepare = |args: &[String], options: &AgentStdioOptions| {
        Broker::prepare(&grant, &root, &entry, args, options)
    };
    fs::write(root.join("package.json"), "untrusted").unwrap();
    let broker = prepare(&[], &options).unwrap();
    assert_eq!(
        fs::read_to_string(broker.entry()).unwrap(),
        "require('./ash-desktop.cjs')"
    );
    assert!(!broker.root().join("package.json").exists());
    assert!(!broker.root().join("echo.ps1").exists());
    assert!(prepare(&["--require".into()], &options).is_err());
    assert!(prepare(&[], &AgentStdioOptions::default()).is_err());
    let mut changed = options.clone();
    changed
        .env
        .insert("NODE_OPTIONS".into(), "untrusted".into());
    assert!(prepare(&[], &changed).is_err());
    let mut changed = options.clone();
    changed.desktop_access.as_mut().unwrap().modules = vec!["echo.ps1".into()];
    assert!(prepare(&[], &changed).is_err());
    changed.desktop_access.as_mut().unwrap().modules = vec!["../outside.cjs".into()];
    assert!(prepare(&[], &changed).is_err());
    fs::write(&entry, "new client").unwrap();
    let next = prepare(&[], &options).unwrap();
    assert!(!next.root().join("echo.ps1").exists());
    assert_eq!(fs::read_to_string(next.entry()).unwrap(), "new client");
    assert!(
        serde_json::from_value::<DesktopAccess>(
            json!({"application":"Example.App","modules":[],"worker":["echo.ps1"]})
        )
        .is_err()
    );
}

#[test]
fn rejects_executable_instructions_and_unknown_actions() {
    for body in [
        json!({"id":1,"action":"open","script":"ignored"}),
        json!({"id":1,"action":"exec","data":"ignored"}),
        json!({"id":1,"action":"write","path":"ignored"}),
    ] {
        assert!(serde_json::from_value::<Request>(body).is_err());
    }
}

#[test]
fn revoked_authority_closes_the_entire_channel() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let (grant, options) = fixture(&root);
    let broker = Broker::prepare(&grant, &root, &root.join("example.cjs"), &[], &options).unwrap();
    let checks = Arc::new(AtomicUsize::new(0));
    let count = checks.clone();
    let (tx, rx) = std::sync::mpsc::channel();
    let authority = StdioServerCommand::new("test").with_authority(move || {
        let n = count.fetch_add(1, Ordering::SeqCst);
        let _ = tx.send(n);
        n == 0
    });
    let _workers = Arc::new(broker)
        .attach(
            authority,
            io::empty(),
            Box::new(io::sink()),
            Box::new(io::Cursor::new(
                format!("{PREFIX}{{\"id\":1,\"action\":\"close\"}}\n").repeat(3),
            )),
        )
        .unwrap();
    assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), 0);
    assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), 1);
    assert_eq!(
        rx.recv_timeout(Duration::from_secs(5)),
        Err(std::sync::mpsc::RecvTimeoutError::Disconnected)
    );
    assert_eq!(checks.load(Ordering::SeqCst), 2);
}

fn mcp_call(id: u32, name: &str, args: Value, handle: &str) -> String {
    json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{
        "name":name,"arguments":args,"_meta":{"ash/document":handle}
    }})
    .to_string()
}

fn bind(state: &mut Calls, handle: &str) {
    let request = mcp_call(
        50,
        "document_provider",
        json!({"action":"bind","id":handle}),
        "",
    );
    state.request(&request).unwrap();
    assert!(state.authorize(&json!(50)).is_err());
    state
        .response(
            &json!({"id":50,"result":{"content":[{"text":r#"{"kind":"bound"}"#}]}}).to_string(),
        )
        .unwrap();
}

#[test]
fn only_in_flight_host_calls_on_bound_sessions_authorize_access() {
    let mut state = Calls::default();
    let token = "a".repeat(64);
    let args = json!({"document":"selected"});
    let read = mcp_call(2, "read_document", args.clone(), &token);
    state.request(&read).unwrap();
    assert!(state.authorize(&json!(2)).is_err());
    bind(&mut state, &token);
    let forged = mcp_call(
        1,
        "read_document",
        json!({"_meta":{"ash/document":token}}),
        "",
    );
    state.request(&forged).unwrap();
    assert!(state.authorize(&json!(1)).is_err());
    state.request(&read).unwrap();
    let (scope, invocation) = state.authorize(&json!(2)).unwrap();
    assert!(scope == Scope::Session(token.clone()));
    assert_eq!(invocation, json!({"name":"read_document","arguments":args}));
    state.response(r#"{"id":2,"result":{}}"#).unwrap();
    assert!(state.authorize(&json!(2)).is_err());
    state.request(&read).unwrap();
    state
        .request(r#"{"method":"notifications/cancelled","params":{"requestId":2}}"#)
        .unwrap();
    assert!(state.authorize(&json!(2)).is_err());
    state.request(&read).unwrap();
    let disconnect = mcp_call(
        3,
        "document_provider",
        json!({"action":"disconnect","id":token}),
        "",
    );
    state.request(&disconnect).unwrap();
    assert!(state.authorize(&json!(2)).is_err());
    state.request(&read).unwrap();
    assert!(state.authorize(&json!(2)).is_err());
}

#[test]
fn discovery_cannot_open_a_worker_and_connect_cannot_grant_itself_a_preview() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let (grant, options) = fixture(&root);
    let broker = Broker::prepare(&grant, &root, &root.join("example.cjs"), &[], &options).unwrap();
    let output: Input = Arc::new(Mutex::new(Box::new(io::sink())));
    let mut state = Mutex::new(Calls::default());
    for action in ["describe", "connect"] {
        let request = mcp_call(1, "document_provider", json!({"action":action}), "");
        state.get_mut().unwrap().request(&request).unwrap();
        let open = serde_json::from_value(json!({"id":1,"action":"open","call":1})).unwrap();
        assert!(broker.dispatch(&state, &output, open).is_err());
        assert!(state.get_mut().unwrap().children.is_empty());
        state
            .get_mut()
            .unwrap()
            .response(r#"{"id":1,"result":{}}"#)
            .unwrap();
    }
}

#[test]
fn session_scope_cannot_cross_calls_or_be_reused_after_disconnect() {
    let mut state = Calls::default();
    let a = "a".repeat(64);
    let b = "b".repeat(64);
    for (id, token) in [(1, &a), (2, &b)] {
        bind(&mut state, token);
        state
            .request(&mcp_call(id, "read_document", json!({}), token))
            .unwrap();
    }
    assert!(state.authorize(&json!(1)).unwrap().0 != state.authorize(&json!(2)).unwrap().0);
    let disconnect = mcp_call(
        3,
        "document_provider",
        json!({"action":"disconnect","id":a}),
        "",
    );
    let closing = state.request(&disconnect).unwrap().unwrap();
    state.close_session(&closing);
    assert!(state.children.is_empty());
    assert!(state.authorize(&json!(1)).is_err());
    assert!(state.authorize(&json!(2)).is_ok());
}
