use super::McpRuntimeControl;
use crate::McpServerRuntimeIntent;
use ash_config::McpServerId;
use std::sync::mpsc::TryRecvError;

#[test]
fn runtime_intents_publish_process_local_changes() {
    let intents = McpRuntimeControl::default();
    let changes = intents.subscribe();
    let server = McpServerId::new("user:mcp:test").unwrap();

    assert_eq!(changes.try_recv(), Err(TryRecvError::Empty));
    intents.set_intent(server.clone(), McpServerRuntimeIntent::Connect);
    assert_eq!(changes.try_recv(), Ok(()));
    assert_eq!(
        intents.intents().get(&server).copied(),
        Some(McpServerRuntimeIntent::Connect)
    );

    intents.set_intent(server.clone(), McpServerRuntimeIntent::Connect);
    assert_eq!(changes.try_recv(), Err(TryRecvError::Empty));
    intents.reconcile(server.clone(), McpServerRuntimeIntent::Connect);
    assert_eq!(changes.try_recv(), Ok(()));
    intents.set_intent(server.clone(), McpServerRuntimeIntent::Disconnect);
    assert_eq!(changes.try_recv(), Ok(()));
    assert_eq!(
        intents.intents().get(&server).copied(),
        Some(McpServerRuntimeIntent::Disconnect)
    );
}

#[tokio::test]
async fn disconnect_wait_observes_installed_catalog_even_after_intent_changes() {
    use crate::McpRuntimeStatusSnapshot;
    use crate::McpServerRuntimeState;
    use crate::McpServerRuntimeStatus;
    use std::time::Duration;

    let control = McpRuntimeControl::default();
    let server = McpServerId::new("user:mcp:test").unwrap();
    control.publish_status(McpRuntimeStatusSnapshot {
        catalog_generation: 2,
        servers: vec![McpServerRuntimeStatus {
            server_id: server.to_string(),
            display_name: "test".into(),
            state: McpServerRuntimeState::Stale,
            catalog_generation: 2,
            connection_generation: Some(1),
            tool_count: 1,
            diagnostic: None,
            http_origin: None,
        }],
    });
    let config: ash_config::McpConfig = serde_json::from_value(serde_json::json!({
        "servers": {"user:mcp:test": {"id": "user:mcp:test", "displayName": "test",
            "transport": {"type": "stdio", "command": "test", "args": []}, "enablement": "enabled"}}
    }))
    .unwrap();
    control.set_intent(server.clone(), McpServerRuntimeIntent::Disconnect);
    assert_eq!(
        control.status(&config).servers[0].state,
        McpServerRuntimeState::Stale
    );
    assert!(!control.wait_for_disconnect(&server, Duration::ZERO).await);
    let wait = control.wait_for_disconnect(&server, Duration::from_secs(5));
    tokio::pin!(wait);
    tokio::select! {
        biased;
        _ = &mut wait => panic!("the stale catalog is still installed"),
        _ = tokio::task::yield_now() => {}
    }
    control.publish_status(McpRuntimeStatusSnapshot::empty(3));
    assert!(wait.await);
    assert!(control.wait_for_disconnect(&server, Duration::ZERO).await);
    let snapshot = control.status(&config);
    assert_eq!(snapshot.catalog_generation, 3);
    assert_eq!(
        snapshot.servers[0].state,
        McpServerRuntimeState::Disconnected
    );
}
