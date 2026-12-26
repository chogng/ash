use ash_external_ext::ExtensionHostSupervisor;
use std::path::Path;
use std::time::Duration;

#[tokio::test]
async fn process_registers_only_its_domain_and_preserves_invalid_request_errors() {
    let host = ExtensionHostSupervisor::start_product_resource(
        Path::new(env!("CARGO_BIN_EXE_ash-livekit-client")),
        "ash.livekit",
        48 * 1024 * 1024,
    )
    .await
    .unwrap();
    assert!(
        host.begin_data_channel(
            "recognition.v1",
            serde_json::json!({}),
            Duration::from_secs(5)
        )
        .await
        .is_err()
    );
    let request = serde_json::json!({"type":"connect", "server_url":"http://127.0.0.1", "token":"test", "publication":"SubscribeOnly"});
    let handle = host
        .begin_data_channel("livekit.v1", request, Duration::from_secs(5))
        .await
        .unwrap();
    let response = handle.wait().await.unwrap();
    assert!(
        response.payload.get("Err").is_some(),
        "{:?}",
        response.payload
    );
    host.shutdown().await.unwrap();
}
