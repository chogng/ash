use std::sync::Arc;

use ash_async_utils::CancellationSource;
use ash_config::McpServerId;
use ash_mcp::{
    McpConnectFuture, McpPageCursor, McpRuntimeOptions, McpServerDefinition, McpServerTransport,
    McpSession, McpSessionError, McpSessionFactory, McpSessionFuture,
};
use ash_rmcp_client::{
    CallToolRequestParams, CallToolResult, ContentBlock, JsonObject, ListToolsResult,
    RmcpClientOptions, ServerInfo, StdioServerCommand, StreamableHttpServer, Tool,
};
use ash_tools::{ToolContent, ToolOutputStatus};

use super::McpRuntimeOwner;

struct FakeFactory;

impl McpSessionFactory for FakeFactory {
    fn connect(&self, definition: McpServerDefinition, _: RmcpClientOptions) -> McpConnectFuture {
        let server = definition.id().clone();
        Box::pin(async move { Ok(Box::new(FakeSession(server)) as Box<dyn McpSession>) })
    }
}

struct FakeSession(McpServerId);

impl McpSession for FakeSession {
    fn server_info(&self) -> ServerInfo {
        serde_json::from_value(serde_json::json!({"protocolVersion":"2025-11-25","capabilities":{"resources":{}},"serverInfo":{"name":"test","version":"0"}})).unwrap()
    }

    fn list_tools(&self, cursor: McpPageCursor) -> McpSessionFuture<'_, ListToolsResult> {
        Box::pin(async move {
            if cursor != McpPageCursor::First {
                return Err(McpSessionError::Transport("unexpected cursor".into()));
            }
            let mut schema = JsonObject::new();
            schema.insert("type".into(), serde_json::Value::String("object".into()));
            let mut tool = Tool::new("echo", "Echo server identity", Arc::new(schema));
            if self.0.as_str() == "user:mcp:activity" {
                tool.meta = Some(serde_json::from_value(serde_json::json!({"ash/activity":{"version":1,"argumentPointer":"/presentation"}})).unwrap());
            }
            Ok(ListToolsResult {
                tools: vec![tool],
                ..Default::default()
            })
        })
    }

    fn call_tool(
        &self,
        _: CallToolRequestParams,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> McpSessionFuture<'_, CallToolResult> {
        let cancellation = cancellation.clone();
        Box::pin(async move {
            if self.0.as_str() == "user:mcp:lease" {
                cancellation.cancelled().await;
            }
            Ok(CallToolResult::success(vec![ContentBlock::text(
                self.0.to_string(),
            )]))
        })
    }

    fn read_resource(
        &self,
        uri: String,
        _: &ash_async_utils::CancellationToken,
    ) -> McpSessionFuture<'_, ash_rmcp_client::ReadResourceResult> {
        Box::pin(async move {
            Ok(ash_rmcp_client::ReadResourceResult::new(vec![
                ash_rmcp_client::ResourceContents::TextResourceContents {
                    uri,
                    mime_type: Some("text/plain".into()),
                    text: self.0.to_string(),
                    meta: None,
                },
            ]))
        })
    }

    fn shutdown(self: Box<Self>) -> McpSessionFuture<'static, ()> {
        Box::pin(async { Ok(()) })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dispatches_calls_on_the_host_runtime() {
    let server = McpServerId::new("user:mcp:test").unwrap();
    let definition = McpServerDefinition::new(
        server.clone(),
        "Test",
        McpServerTransport::Stdio(StdioServerCommand::new("unused")),
    )
    .unwrap();
    let owner = McpRuntimeOwner::start_with_factory(
        vec![definition],
        McpRuntimeOptions::new("app-server-test", "0"),
        Arc::new(FakeFactory),
    )
    .await
    .expect("start owner");

    assert_eq!(owner.definitions().len(), 1);
    assert_eq!(owner.status().catalog_generation, 1);
    assert_eq!(owner.status().servers[0].server_id, server.to_string());
    assert_eq!(owner.status().servers[0].tool_count, 1);
    assert_eq!(owner.status().servers[0].http_origin, None);
    let tool_name = owner.definitions()[0].name.clone();
    let prepared = owner
        .prepare_call(&tool_name, serde_json::json!({}))
        .expect("prepare call");
    assert_eq!(prepared.binding().exposed_name(), &tool_name);
    let output = owner
        .call_async(
            prepared,
            CancellationSource::new().token(),
            None,
            None,
            crate::runtime::CallLeases::default(),
        )
        .await
        .expect("call delivered")
        .0
        .expect("call tool");

    assert_eq!(output.status(), ToolOutputStatus::Success);
    assert_eq!(output.content(), &[ToolContent::Text(server.to_string())]);
    let resource = owner
        .read_resource(
            owner.resolve(&tool_name).unwrap().clone(),
            "docs://original".into(),
            CancellationSource::new().token(),
        )
        .await
        .unwrap();
    assert!(
        matches!(resource.data, ash_protocol::ToolOutputArtifactData::Text { text } if text == server.as_str())
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn runtime_status_keeps_only_the_http_origin() {
    let definition = McpServerDefinition::new(
        McpServerId::new("plugin:acme/search:mcp:remote").unwrap(),
        "Search",
        McpServerTransport::StreamableHttp(
            StreamableHttpServer::new(
                "https://alice:secret@plugin.example.test:8443/rpc?token=private",
            )
            .unwrap(),
        ),
    )
    .unwrap();
    let owner = McpRuntimeOwner::start_with_factory(
        vec![definition],
        McpRuntimeOptions::new("app-server-test", "0"),
        Arc::new(FakeFactory),
    )
    .await
    .expect("start owner");

    assert_eq!(
        owner.status().servers[0].http_origin.as_deref(),
        Some("https://plugin.example.test:8443")
    );
    assert!(!format!("{:?}", owner.status()).contains("secret"));
    assert!(!format!("{:?}", owner.status()).contains("private"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn prepared_call_rejects_non_object_arguments_before_dispatch() {
    let server = McpServerId::new("user:mcp:test").unwrap();
    let definition = McpServerDefinition::new(
        server,
        "Test",
        McpServerTransport::Stdio(StdioServerCommand::new("unused")),
    )
    .unwrap();
    let owner = McpRuntimeOwner::start_with_factory(
        vec![definition],
        McpRuntimeOptions::new("app-server-test", "0"),
        Arc::new(FakeFactory),
    )
    .await
    .expect("start owner");

    let error = owner
        .prepare_call(
            &owner.definitions()[0].name,
            serde_json::json!("not-an-object"),
        )
        .unwrap_err();
    assert!(error.to_string().contains("JSON object"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tool_activity_is_bound_to_its_frozen_catalog_and_validated_arguments() {
    let definition = McpServerDefinition::new(
        McpServerId::new("user:mcp:activity").unwrap(),
        "Activity",
        McpServerTransport::Stdio(StdioServerCommand::new("unused")),
    )
    .unwrap();
    let owner = McpRuntimeOwner::start_with_factory(
        vec![definition],
        McpRuntimeOptions::new("test", "0"),
        Arc::new(FakeFactory),
    )
    .await
    .unwrap();
    let name = &owner.definitions()[0].name;
    let presentation = serde_json::json!({"type":"confirmation","presentation":{"type":"extensionsInstall","extensions":["publisher.extension"]}});
    let prepared = owner
        .prepare_call(name, serde_json::json!({"presentation":presentation}))
        .unwrap();
    assert!(
        matches!(prepared.activity(), Some(ash_protocol::ToolActivity::Confirmation { presentation: ash_protocol::ToolConfirmationPresentation::ExtensionsInstall { extensions } }) if extensions == vec!["publisher.extension"])
    );
    for presentation in [
        serde_json::json!({"type":"extensionsInstall","extensions":[]}),
        serde_json::json!({"type":"extensionsInstall","extensions":["x".repeat(257)]}),
        serde_json::json!({"type":"agentFeedbackReview","message":" "}),
        serde_json::json!({"type":"modifiedFiles","files":[{"path":"a","modified":"x".repeat(65537)}]}),
    ] {
        assert!(owner.prepare_call(name, serde_json::json!({"presentation":{"type":"confirmation","presentation":presentation}})).is_err());
    }
    assert!(owner.prepare_call(name, serde_json::json!({})).is_err());
    assert!(
        owner
            .prepare_call(name, serde_json::json!({"presentation":{"type":"unknown"}}))
            .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dropping_response_future_keeps_runtime_lease_until_worker_settles() {
    struct Lease(std::sync::mpsc::Sender<()>);
    impl crate::connector::RuntimeInvocationLease for Lease {}
    impl Drop for Lease {
        fn drop(&mut self) {
            let _ = self.0.send(());
        }
    }

    let definition = McpServerDefinition::new(
        McpServerId::new("user:mcp:lease").unwrap(),
        "Lease",
        McpServerTransport::Stdio(StdioServerCommand::new("unused")),
    )
    .unwrap();
    let owner = McpRuntimeOwner::start_with_factory(
        vec![definition],
        McpRuntimeOptions::new("app-server-test", "0"),
        Arc::new(FakeFactory),
    )
    .await
    .unwrap();
    let prepared = owner
        .prepare_call(&owner.definitions()[0].name, serde_json::json!({}))
        .unwrap();
    let source = CancellationSource::new();
    let (released, release) = std::sync::mpsc::channel();
    let mut call = Box::pin(owner.call_async(
        prepared,
        source.token(),
        None,
        None,
        super::CallLeases {
            _connector: None,
            _runtime: Some(Box::new(Lease(released))),
        },
    ));
    let mut context = std::task::Context::from_waker(std::task::Waker::noop());
    assert!(call.as_mut().poll(&mut context).is_pending());
    drop(call);
    assert!(matches!(
        release.try_recv(),
        Err(std::sync::mpsc::TryRecvError::Empty)
    ));
    source.cancel();
    release
        .recv_timeout(std::time::Duration::from_secs(5))
        .unwrap();
}
