use std::collections::BTreeMap;
use std::num::NonZeroU64;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::thread;
use std::time::Duration;
use std::time::Instant;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

use host::ActivateParams;
use host::ActivationAuthority;
use host::ActivationLease;
use host::CancelReason;
use host::ExtensionActivationSpec;
use host::ExtensionCapability;
use host::ExtensionHostError;
use host::ExtensionHostLimits;
use host::ExtensionHostStatus;
use host::ExtensionHostSupervisor;
use host::ExtensionInvocation;
use host::ExtensionLaunchCommand;
use host::HostErrorCode;
use host::HostOutputOperation;
use host::PackageBinding;
use host::ProcessIsolationPolicy;
use host::RestartPolicy;
use host::TrustedDevelopmentLauncher;
use serde_json::Value;
use serde_json::json;

struct Authority(AtomicBool);
struct Lease;
impl ActivationLease for Lease {}

impl ActivationAuthority for Authority {
    fn authorizes(&self) -> bool {
        self.0.load(Ordering::Acquire)
    }
    fn acquire(&self) -> Option<Box<dyn ActivationLease>> {
        self.authorizes()
            .then(|| Box::new(Lease) as Box<dyn ActivationLease>)
    }
}

struct RunningExtension {
    host: ExtensionHostSupervisor,
    authority: Arc<Authority>,
}

async fn start() -> RunningExtension {
    let executable = PathBuf::from(env!("CARGO_BIN_EXE_review"));
    let directory = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let command =
        ExtensionLaunchCommand::new(executable, Vec::<String>::new(), directory, BTreeMap::new())
            .unwrap();
    let authority = Arc::new(Authority(AtomicBool::new(true)));
    let activation = ExtensionActivationSpec::new(
        ActivateParams {
            initialization: None,
            extension_id: "example.review".into(),
            package: PackageBinding {
                package_id: "example/review@1.0.0".into(),
                package_digest: format!("sha256:{}", "a".repeat(64)),
                entrypoint: "bin/review".into(),
            },
            runtime_api_version: 1,
            activation_events: vec!["onCommand:review.echo".into()],
            capabilities: vec![
                ExtensionCapability::Command,
                ExtensionCapability::LanguageProvider,
            ],
        },
        NonZeroU64::new(1).unwrap(),
        authority.clone(),
    );
    let host = ExtensionHostSupervisor::new(
        Arc::new(TrustedDevelopmentLauncher),
        command,
        activation,
        ExtensionHostLimits {
            isolation: ProcessIsolationPolicy::TrustedDevelopment,
            ..ExtensionHostLimits::default()
        },
        RestartPolicy::default(),
    )
    .unwrap();
    let snapshot = host.start().await.unwrap();
    assert_eq!(snapshot.status, ExtensionHostStatus::Ready);
    assert_eq!(snapshot.registrations.len(), 4);
    RunningExtension { host, authority }
}

fn invocation(id: &str, operation: &str, payload: Value) -> ExtensionInvocation {
    let deadline = (SystemTime::now().duration_since(UNIX_EPOCH).unwrap() + Duration::from_secs(10))
        .as_millis() as u64;
    ExtensionInvocation {
        registration_id: id.into(),
        operation: operation.into(),
        payload,
        deadline_unix_millis: NonZeroU64::new(deadline).unwrap(),
    }
}

fn wait_until_waiting(host: &ExtensionHostSupervisor) {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if host.snapshot().output_events.iter().any(|entry| matches!(&entry.event.operation, HostOutputOperation::Append { text, .. } if text == "waiting\n")) { return; }
        assert!(
            Instant::now() < deadline,
            "SDK example did not start its waiting callback"
        );
        thread::yield_now();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn independent_sdk_program_registers_invokes_and_emits_output_through_the_real_host() {
    let running = start().await;
    let result = running
        .host
        .invoke(invocation(
            "review.echo",
            "execute",
            json!({"arguments": ["hello", 7]}),
        ))
        .await
        .unwrap();
    assert_eq!(result.payload, json!(["hello", 7]));
    assert!(running.host.snapshot().output_events.iter().any(|entry| matches!(&entry.event.operation, HostOutputOperation::Append { text, .. } if text == "echo\n")));

    running
        .host
        .shutdown()
        .await
        .expect("extension host shuts down");
}

#[cfg(windows)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unrepresentable_deadline_is_rejected_without_stopping_the_sdk_process() {
    let running = start().await;
    let mut request = invocation(
        "review.echo",
        "execute",
        json!({"arguments": ["must not run"]}),
    );
    request.deadline_unix_millis = NonZeroU64::new(u64::MAX).unwrap();
    assert!(matches!(
        running.host.invoke(request).await,
        Err(ExtensionHostError::HostRejected {
            code: HostErrorCode::InvalidRequest,
            ..
        })
    ));
    assert!(!running.host.snapshot().output_events.iter().any(|entry| matches!(&entry.event.operation, HostOutputOperation::Append { text, .. } if text == "echo\n")));
    assert_eq!(running.host.snapshot().status, ExtensionHostStatus::Ready);

    let result = running
        .host
        .invoke(invocation(
            "review.echo",
            "execute",
            json!({"arguments": ["still alive"]}),
        ))
        .await
        .unwrap();
    assert_eq!(result.payload, json!(["still alive"]));

    running
        .host
        .shutdown()
        .await
        .expect("extension host shuts down");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn independent_rust_sdk_uses_simple_profile_state_and_private_secrets() {
    use external_ext_sdk::services::CoreServiceRequest;
    use external_ext_sdk::services::CoreServiceResponse;
    for action in ["storage", "secrets"] {
        let running = start().await;
        let mut values = BTreeMap::new();
        let result = running
            .host
            .begin_invoke(invocation(
                "review.echo",
                "execute",
                json!({"arguments":[action]}),
            ))
            .await
            .unwrap()
            .wait_with_client_async(
                || true,
                |operation, _, _| {
                    std::future::ready((|| {
                        let response = match operation {
                            external_ext_protocol::ExtensionClientOperation::CoreService {
                                request: CoreServiceRequest::StorageSet { key, value },
                            } => {
                                values.insert(key, value);
                                CoreServiceResponse::StorageUpdated
                            }
                            external_ext_protocol::ExtensionClientOperation::CoreService {
                                request: CoreServiceRequest::StorageDelete { key },
                            } => {
                                values.remove(&key);
                                CoreServiceResponse::StorageUpdated
                            }
                            external_ext_protocol::ExtensionClientOperation::CoreService {
                                request: CoreServiceRequest::StorageGet { key },
                            } => {
                                let value = values.get(&key).cloned();
                                CoreServiceResponse::StorageValue {
                                    found: value.is_some(),
                                    value: value.unwrap_or(Value::Null),
                                }
                            }
                            external_ext_protocol::ExtensionClientOperation::CoreService {
                                request: CoreServiceRequest::SecretStore { key, value },
                            } => {
                                assert_eq!(key, "token");
                                assert_eq!(value, b"synthetic");
                                CoreServiceResponse::SecretStored
                            }
                            external_ext_protocol::ExtensionClientOperation::CoreService {
                                request: CoreServiceRequest::SecretLoad { key },
                            } => {
                                assert_eq!(key, "token");
                                CoreServiceResponse::SecretLoaded {
                                    value: Some(b"synthetic".to_vec()),
                                }
                            }
                            external_ext_protocol::ExtensionClientOperation::CoreService {
                                request: CoreServiceRequest::SecretDelete { key },
                            } => {
                                assert_eq!(key, "token");
                                CoreServiceResponse::SecretDeleted { deleted: true }
                            }
                            other => panic!("unexpected operation: {other:?}"),
                        };
                        Ok(external_ext_protocol::ExtensionClientResult::CoreService { response })
                    })())
                },
            )
            .await
            .unwrap();
        assert_eq!(
            result.payload,
            if action == "storage" {
                json!({"count":1,"cleared":true})
            } else {
                json!({"restored":true,"deleted":true})
            }
        );

        running
            .host
            .shutdown()
            .await
            .expect("extension host shuts down");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hover_receives_the_frontend_snapshot_and_zero_based_utf16_position() {
    let running = start().await;
    let result = running.host.invoke(invocation("review.hover", "hover", json!({
        "languageId": "rust", "version": 7, "resource": "file:///workspace/main.rs", "text": "😀 x\r\n", "position": {"lineIndex": 0, "columnIndex": 2}
    }))).await.unwrap();
    assert_eq!(
        result.payload,
        json!({"contents": ["version 7 at 0:2"], "range": {"start": {"lineIndex": 0, "columnIndex": 0}, "end": {"lineIndex": 0, "columnIndex": 2}}})
    );
    let error = running.host.invoke(invocation("review.hover", "hover", json!({
        "languageId": "rust", "version": 7, "text": "😀", "position": {"lineIndex": 0, "columnIndex": 3}
    }))).await.unwrap_err();
    assert!(matches!(
        error,
        ExtensionHostError::HostRejected {
            code: HostErrorCode::InvalidRequest,
            ..
        }
    ));

    running
        .host
        .shutdown()
        .await
        .expect("extension host shuts down");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_waiting_callback_does_not_block_other_commands_or_cancellation() {
    let running = start().await;
    let pending = running
        .host
        .begin_invoke(invocation(
            "review.wait",
            "execute",
            json!({"arguments": []}),
        ))
        .await
        .unwrap();
    wait_until_waiting(&running.host);
    assert_eq!(
        running
            .host
            .invoke(invocation(
                "review.echo",
                "execute",
                json!({"arguments": ["parallel"]})
            ))
            .await
            .unwrap()
            .payload,
        json!(["parallel"])
    );
    pending.cancel(CancelReason::Caller).unwrap();
    assert!(matches!(
        pending.wait().await,
        Err(ExtensionHostError::HostRejected {
            code: HostErrorCode::Cancelled,
            ..
        })
    ));
    assert_eq!(running.host.snapshot().status, ExtensionHostStatus::Ready);

    running
        .host
        .shutdown()
        .await
        .expect("extension host shuts down");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_host_deadline_reaches_a_waiting_callback_as_a_typed_error() {
    let running = start().await;
    let mut request = invocation("review.wait", "execute", json!({"arguments": []}));
    let deadline = (SystemTime::now().duration_since(UNIX_EPOCH).unwrap()
        + Duration::from_millis(500))
    .as_millis() as u64;
    request.deadline_unix_millis = NonZeroU64::new(deadline).unwrap();
    assert!(matches!(
        running.host.invoke(request).await,
        Err(ExtensionHostError::HostRejected {
            code: HostErrorCode::DeadlineExceeded,
            ..
        })
    ));

    running
        .host
        .shutdown()
        .await
        .expect("extension host shuts down");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn callback_failures_and_wrong_operations_do_not_crash_the_process() {
    let running = start().await;
    for (id, operation) in [("review.fail", "execute"), ("review.echo", "hover")] {
        let error = running
            .host
            .invoke(invocation(id, operation, json!({"arguments": []})))
            .await
            .unwrap_err();
        assert!(matches!(
            error,
            ExtensionHostError::HostRejected {
                code: HostErrorCode::OperationNotSupported,
                ..
            }
        ));
    }
    assert_eq!(
        running
            .host
            .invoke(invocation(
                "review.echo",
                "execute",
                json!({"arguments": []})
            ))
            .await
            .unwrap()
            .payload,
        json!([])
    );

    running
        .host
        .shutdown()
        .await
        .expect("extension host shuts down");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revoking_authority_prevents_further_sdk_callbacks() {
    let running = start().await;
    running.authority.0.store(false, Ordering::Release);
    assert!(matches!(
        running
            .host
            .invoke(invocation(
                "review.echo",
                "execute",
                json!({"arguments": []})
            ))
            .await,
        Err(ExtensionHostError::AuthorityDenied)
    ));

    running
        .host
        .shutdown()
        .await
        .expect("extension host shuts down");
}
