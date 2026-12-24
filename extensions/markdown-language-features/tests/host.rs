use std::collections::BTreeMap;
use std::num::NonZeroU64;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::time::Duration;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

use ash_external_ext::ActivateParams;
use ash_external_ext::ActivationAuthority;
use ash_external_ext::ActivationLease;
use ash_external_ext::CancelReason;
use ash_external_ext::ExtensionActivationSpec;
use ash_external_ext::ExtensionCapability;
use ash_external_ext::ExtensionHostError;
use ash_external_ext::ExtensionHostLauncher;
use ash_external_ext::ExtensionHostLimits;
use ash_external_ext::ExtensionHostProcess;
use ash_external_ext::ExtensionHostStatus;
use ash_external_ext::ExtensionHostSupervisor;
use ash_external_ext::ExtensionInvocation;
use ash_external_ext::ExtensionLaunchCommand;
use ash_external_ext::HostErrorCode;
use ash_external_ext::PackageBinding;
use ash_external_ext::ProcessIsolationPolicy;
use ash_external_ext::ProductExecutableLauncher;
use ash_external_ext::RestartPolicy;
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

struct Launcher {
    inner: ProductExecutableLauncher,
    process: Mutex<Option<Arc<dyn ExtensionHostProcess>>>,
}
impl ExtensionHostLauncher for Launcher {
    fn spawn(
        &self,
        command: &ExtensionLaunchCommand,
        limits: &ExtensionHostLimits,
    ) -> Result<Arc<dyn ExtensionHostProcess>, ExtensionHostError> {
        let process = self.inner.spawn(command, limits)?;
        *self.process.lock().unwrap() = Some(Arc::clone(&process));
        Ok(process)
    }
}

struct Running {
    host: ExtensionHostSupervisor,
    authority: Arc<Authority>,
    launcher: Arc<Launcher>,
}
impl Running {
    async fn invoke(
        &self,
        request: ExtensionInvocation,
    ) -> Result<ash_external_ext::InvokeResult, ExtensionHostError> {
        self.host
            .begin_invoke(request)
            .await?
            .wait_with_client_async(
                || true,
                |operation, _, _| {
                    std::future::ready({
                        if let external_ext_protocol::ExtensionClientOperation::ReadConfiguration {
                    ..
                } = operation
                {
                    Ok(
                        external_ext_protocol::ExtensionClientResult::Configuration {
                            value: json!({}),
                        },
                    )
                } else {
                    Err(ash_external_ext::HostFailure {
                        code: HostErrorCode::RegistrationNotFound,
                        message: "optional capability unavailable".into(),
                    })
                }
                    })
                },
            )
            .await
    }
}

async fn start() -> Running {
    let executable = PathBuf::from(env!("CARGO_BIN_EXE_ash-markdown-language-features"));
    let directory = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let launcher = Arc::new(Launcher {
        inner: ProductExecutableLauncher::new(executable.clone()).unwrap(),
        process: Mutex::new(None),
    });
    let authority = Arc::new(Authority(AtomicBool::new(true)));
    let command =
        ExtensionLaunchCommand::new(executable, Vec::<String>::new(), directory, BTreeMap::new())
            .unwrap();
    let activation = ExtensionActivationSpec::new(
        ActivateParams {
            initialization: None,
            extension_id: "ash.markdown-language-features".into(),
            package: PackageBinding {
                package_id: "ash.markdown-language-features@1.0.0".into(),
                package_digest: format!("sha256:{}", "a".repeat(64)),
                entrypoint: "ash-markdown-language-features".into(),
            },
            runtime_api_version: 1,
            activation_events: vec!["onStartupFinished".into()],
            capabilities: vec![
                ExtensionCapability::Command,
                ExtensionCapability::LanguageProvider,
                ExtensionCapability::CustomTextEditor,
                ExtensionCapability::DataChannel,
            ],
        },
        NonZeroU64::new(1).unwrap(),
        authority.clone(),
    );
    let host = ExtensionHostSupervisor::new(
        launcher.clone(),
        command,
        activation,
        ExtensionHostLimits {
            isolation: ProcessIsolationPolicy::AuthorizedProduct,
            maximum_frame_bytes: 32 * 1024 * 1024,
            maximum_payload_bytes: 24 * 1024 * 1024,
            ..Default::default()
        },
        RestartPolicy::default(),
    )
    .unwrap();
    let snapshot = host.start().await.unwrap();
    assert_eq!(snapshot.status, ExtensionHostStatus::Ready);
    assert_eq!(snapshot.registrations.len(), 17);
    Running {
        host,
        authority,
        launcher,
    }
}
fn invocation(snapshot: Value) -> ExtensionInvocation {
    ExtensionInvocation {
        registration_id: "vscode.markdown.preview.editor".into(),
        operation: "resolveCustomTextEditor".into(),
        payload: json!({"document": snapshot}),
        deadline_unix_millis: NonZeroU64::new(
            (SystemTime::now().duration_since(UNIX_EPOCH).unwrap() + Duration::from_secs(20))
                .as_millis() as u64,
        )
        .unwrap(),
    }
}
fn snapshot(text: &str) -> Value {
    json!({"uri": "file:///synthetic.md", "version": 7, "text": text,"languageId":"markdown","readOnly":false})
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn real_preview_renders_original_source_and_rejects_invalid_contracts() {
    let running = start().await;
    let text =
        "\u{feff}# 中文😀\r\n\r\n**保真** [引用][id]  \r\n\r\n[id]: <https://example.com>\r\n";
    let result = running
        .invoke(invocation(snapshot(text)))
        .await
        .unwrap()
        .payload;
    assert_eq!(result["editable"], false);
    let html = result["update"]["html"].as_str().unwrap();
    assert!(html.contains("中文😀"));
    assert!(html.contains("<strong>保真</strong>"));
    assert!(html.contains("https://example.com"));
    let deep = format!("{}deep\n", "> ".repeat(256));
    let nested = running
        .invoke(invocation(snapshot(&deep)))
        .await
        .unwrap()
        .payload;
    assert!(nested["update"]["html"].as_str().unwrap().contains("deep"));
    let mut invalid = snapshot(text);
    invalid["version"] = json!(0);
    assert!(matches!(
        running.invoke(invocation(invalid)).await,
        Err(ExtensionHostError::HostRejected {
            code: HostErrorCode::InvalidRequest,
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
async fn real_parser_is_cancellable_and_remains_usable() {
    let running = start().await;
    let pending = running
        .host
        .begin_invoke(invocation(snapshot(&"# x\n\n".repeat(1_000_000))))
        .await
        .unwrap();
    pending.cancel(CancelReason::Caller).unwrap();
    assert!(matches!(
        pending.wait().await,
        Err(ExtensionHostError::HostRejected {
            code: HostErrorCode::Cancelled,
            ..
        })
    ));
    assert!(
        running
            .invoke(invocation(snapshot("# After cancellation")))
            .await
            .is_ok()
    );

    running
        .host
        .shutdown()
        .await
        .expect("extension host shuts down");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn product_process_transports_large_wide_and_nested_render_trees() {
    let source = format!(
        "\u{feff}# 大文件\r\n\r\n{}{}深层中文😀\r\n",
        "中文😀 **加粗** [引用](https://example.com)  \r\n原始转义\\*。\r\n\r\n".repeat(16000),
        "> ".repeat(40)
    );
    assert!(source.len() > 1024 * 1024);
    let running = start().await;
    let result = running
        .invoke(invocation(snapshot(&source)))
        .await
        .unwrap()
        .payload["update"]
        .clone();
    assert!(serde_json::to_vec(&result).unwrap().len() > 512 * 1024);
    let html = result["html"].as_str().unwrap();
    assert_eq!(html.matches("<strong>加粗</strong>").count(), 16_000);
    assert!(html.contains("深层中文😀"));

    running
        .host
        .shutdown()
        .await
        .expect("extension host shuts down");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn four_megabytes_of_prose_fit_the_response_contract_and_leave_the_process_usable() {
    let source = "A paragraph with **bold** text, [link](https://example.com) and 中文😀.\n\n"
        .repeat(55_000);
    assert!(source.len() >= 4 * 1024 * 1024);
    let running = start().await;
    let result = running
        .invoke(invocation(snapshot(&source)))
        .await
        .unwrap()
        .payload;
    let html = result["update"]["html"].as_str().unwrap();
    assert_eq!(html.matches("<strong>bold</strong>").count(), 55_000);
    assert!(serde_json::to_vec(&result).unwrap().len() < 24 * 1024 * 1024);
    let incarnation = running.host.snapshot().incarnation;
    // Oversized input must leave the process available for the next document.
    assert!(matches!(
        running
            .invoke(invocation(snapshot(&source.repeat(5))))
            .await,
        Err(ExtensionHostError::HostRejected {
            code: HostErrorCode::InvalidRequest,
            ..
        })
    ));
    assert!(
        running
            .invoke(invocation(snapshot("# Still alive")))
            .await
            .is_ok()
    );
    assert_eq!(running.host.snapshot().incarnation, incarnation);

    running
        .host
        .shutdown()
        .await
        .expect("extension host shuts down");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revocation_blocks_calls_and_process_crash_recovers_a_new_incarnation() {
    let running = start().await;
    let old = running.host.snapshot().incarnation;
    running
        .launcher
        .process
        .lock()
        .unwrap()
        .take()
        .unwrap()
        .terminate()
        .unwrap();
    let restored = running.host.reconcile().await.unwrap();
    assert_eq!(restored.status, ExtensionHostStatus::Ready);
    assert_ne!(old, restored.incarnation);
    assert!(
        running
            .invoke(invocation(snapshot("# Recovered")))
            .await
            .is_ok()
    );
    running.authority.0.store(false, Ordering::Release);
    assert!(matches!(
        running.invoke(invocation(snapshot("# Denied"))).await,
        Err(ExtensionHostError::AuthorityDenied)
    ));

    running
        .host
        .shutdown()
        .await
        .expect("extension host shuts down");
}
