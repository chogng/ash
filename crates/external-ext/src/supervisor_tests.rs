use std::collections::BTreeMap;
use std::num::NonZeroU64;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;
use std::thread;
use std::time::Duration;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

use serde_json::json;

use super::ExtensionHostStatus;
use super::ExtensionHostSupervisor;
use super::ExtensionInvocation;
use super::ExtensionInvocationTarget;
use crate::ActivateParams;
use crate::ActivateResult;
use crate::ActivationAuthority;
use crate::ActivationLease;
use crate::CancelReason;
use crate::ExtensionActivationSpec;
use crate::ExtensionCapability;
use crate::ExtensionHostError;
use crate::ExtensionHostLauncher;
use crate::ExtensionHostLimits;
use crate::ExtensionHostOutputEvent;
use crate::ExtensionHostProcess;
use crate::ExtensionHostRequest;
use crate::ExtensionHostResponse;
use crate::ExtensionLaunchCommand;
use crate::HostEventContext;
use crate::HostOutputOperation;
use crate::HostOutputSeverity;
use crate::HostRequestKind;
use crate::HostResponseKind;
use crate::HostSuccess;
use crate::InitializeResult;
use crate::InvokeResult;
use crate::PROTOCOL_VERSION;
use crate::PackageBinding;
use crate::PendingHostRequest;
use crate::ProcessIsolationPolicy;
use crate::RegistrationDescriptor;
use crate::RegistrationKind;
use crate::RestartPolicy;

#[derive(Default)]
struct TestAuthority {
    authorized: AtomicBool,
    active_leases: Arc<AtomicUsize>,
}

impl TestAuthority {
    fn authorized() -> Self {
        Self {
            authorized: AtomicBool::new(true),
            active_leases: Arc::new(AtomicUsize::new(0)),
        }
    }
}

impl ActivationAuthority for TestAuthority {
    fn authorizes(&self) -> bool {
        self.authorized.load(Ordering::Acquire)
    }

    fn acquire(&self) -> Option<Box<dyn ActivationLease>> {
        self.authorizes().then(|| {
            self.active_leases.fetch_add(1, Ordering::AcqRel);
            Box::new(TestLease(Arc::clone(&self.active_leases))) as Box<dyn ActivationLease>
        })
    }
}

struct TestLease(Arc<AtomicUsize>);

impl ActivationLease for TestLease {}

impl Drop for TestLease {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

#[derive(Default)]
struct TestLauncher {
    starting_speech: AtomicUsize,
    spawns: AtomicUsize,
    processes: Mutex<Vec<Arc<TestProcess>>>,
}

impl ExtensionHostLauncher for TestLauncher {
    fn spawn(
        &self,
        _command: &ExtensionLaunchCommand,
        _limits: &ExtensionHostLimits,
    ) -> Result<Arc<dyn ExtensionHostProcess>, ExtensionHostError> {
        self.spawns.fetch_add(1, Ordering::AcqRel);
        let process = Arc::new(TestProcess {
            starting_speech: self.starting_speech.load(Ordering::Acquire),
            ..TestProcess::default()
        });
        self.processes.lock().unwrap().push(Arc::clone(&process));
        Ok(process)
    }
}

#[derive(Default)]
struct TestProcess {
    starting_speech: usize,
    debug_pause: Mutex<Option<Duration>>,
    exited: AtomicBool,
    hang_invocations: AtomicBool,
    hang_pings: AtomicBool,
    pings: AtomicUsize,
    client_on_invoke: AtomicBool,
    client_replies: AtomicUsize,
    cancels: AtomicUsize,
    output_events: Mutex<Vec<ExtensionHostOutputEvent>>,
    initializations: Mutex<Vec<Option<external_ext_protocol::ExtensionHostInitialization>>>,
    registration_handler: Mutex<Option<Arc<crate::ExtensionRegistrationHandler>>>,
}

impl ExtensionHostProcess for TestProcess {
    fn debug_pause_time(&self) -> Option<Duration> {
        *self.debug_pause.lock().unwrap()
    }

    fn set_registration_handler(&self, handler: Arc<crate::ExtensionRegistrationHandler>) {
        *self.registration_handler.lock().unwrap() = Some(handler);
    }
    fn respond_client(
        &self,
        _: external_ext_protocol::ExtensionClientResponse,
    ) -> Result<(), ExtensionHostError> {
        self.client_replies.fetch_add(1, Ordering::AcqRel);
        Ok(())
    }
    fn dispatch(
        &self,
        request: ExtensionHostRequest,
    ) -> Result<PendingHostRequest, ExtensionHostError> {
        if self.exited.load(Ordering::Acquire) {
            return Err(ExtensionHostError::HostExited);
        }
        let (pending, sender) = PendingHostRequest::channel(request.context.request_id);
        let response = match &request.request {
            HostRequestKind::Initialize(params) => {
                Some(HostSuccess::Initialized(InitializeResult {
                    protocol_version: PROTOCOL_VERSION,
                    runtime_api_version: params.runtime_api_version,
                }))
            }
            HostRequestKind::Activate(params) => {
                if self.starting_speech != 0 {
                    let handler = self.registration_handler.lock().unwrap().clone().unwrap();
                    let context = HostEventContext::new(
                        request.context.incarnation,
                        request.context.activation_generation,
                    );
                    handler(crate::ExtensionHostRegistrationEvent {
                        context,
                        revision: 1,
                        terminal_providers: vec![],
                        canvas_providers: vec![],
                        comment_providers: vec![],
                        chat_context_providers: vec![],
                        retired_mod_registrations: vec![],
                        chat_session_providers: vec![],
                        tree_providers: vec![],
                        speech_providers: vec![RegistrationDescriptor {
                            registration_id: "starting.speech".into(),
                            kind: RegistrationKind::SpeechProvider {
                                identifier: "starting".into(),
                                registration_generation: 1,
                            },
                        }],
                    })
                    .unwrap();
                    if self.starting_speech == 1 {
                        handler(crate::ExtensionHostRegistrationEvent {
                            context,
                            revision: 2,
                            terminal_providers: vec![],
                            canvas_providers: vec![],
                            comment_providers: vec![],
                            chat_context_providers: vec![],
                            retired_mod_registrations: vec![],
                            chat_session_providers: vec![],
                            tree_providers: vec![],
                            speech_providers: vec![],
                        })
                        .unwrap();
                    }
                }

                self.initializations
                    .lock()
                    .unwrap()
                    .push(params.initialization.clone());
                Some(HostSuccess::Activated(ActivateResult {
                    registrations: vec![RegistrationDescriptor {
                        registration_id: "review.command".into(),
                        kind: RegistrationKind::Command {
                            command: "acme.review".into(),
                            title: "Review".into(),
                            category: None,
                            enablement: None,
                            icon: None,
                            menus: Vec::new(),
                        },
                    }],
                }))
            }
            HostRequestKind::Invoke(_) if self.client_on_invoke.load(Ordering::Acquire) => {
                sender
                    .try_send(Ok(crate::process::PendingMessage::ClientRequest(
                        external_ext_protocol::ExtensionClientRequest {
                            context: request.context,
                            call_id: 1,
                            operation:
                                external_ext_protocol::ExtensionClientOperation::ReadConfiguration {
                                    section: "test".into(),
                                    resource: None,
                                },
                        },
                    )))
                    .unwrap();
                None
            }
            HostRequestKind::Invoke(_) if self.hang_invocations.load(Ordering::Acquire) => None,
            HostRequestKind::Invoke(_) => Some(HostSuccess::Invoked(InvokeResult {
                payload: json!({"ok": true}),
            })),
            HostRequestKind::Cancel(_) => {
                self.cancels.fetch_add(1, Ordering::AcqRel);
                Some(HostSuccess::Cancelled)
            }
            HostRequestKind::Deactivate => Some(HostSuccess::Deactivated),
            HostRequestKind::Ping => {
                self.pings.fetch_add(1, Ordering::Release);
                (!self.hang_pings.load(Ordering::Acquire)).then_some(HostSuccess::Pong)
            }
            HostRequestKind::Shutdown => Some(HostSuccess::Shutdown),
        };
        if let Some(response) = response {
            sender
                .try_send(Ok(crate::process::PendingMessage::Response(
                    ExtensionHostResponse {
                        context: request.context,
                        response: HostResponseKind::Success(response),
                    },
                )))
                .unwrap();
        } else {
            std::mem::forget(sender);
        }
        Ok(pending)
    }

    fn has_exited(&self) -> bool {
        self.exited.load(Ordering::Acquire)
    }

    fn terminate(&self) -> Result<(), ExtensionHostError> {
        self.exited.store(true, Ordering::Release);
        Ok(())
    }

    fn stderr(&self) -> String {
        String::new()
    }

    fn background_ready(&self) -> Arc<tokio::sync::Notify> {
        Arc::default()
    }
    fn drain_background_client_requests(
        &self,
    ) -> Vec<external_ext_protocol::ExtensionBackgroundClientRequest> {
        Vec::new()
    }

    fn respond_background_client(
        &self,
        _: external_ext_protocol::ExtensionBackgroundClientResponse,
    ) -> Result<(), ExtensionHostError> {
        Err(ExtensionHostError::InvalidProtocol(
            "test process has no background call".into(),
        ))
    }

    fn drain_output_events(&self) -> Vec<ExtensionHostOutputEvent> {
        self.output_events
            .lock()
            .map(|mut events| std::mem::take(&mut *events))
            .unwrap_or_default()
    }
}

fn supervisor(
    launcher: Arc<TestLauncher>,
    authority: Arc<TestAuthority>,
) -> ExtensionHostSupervisor {
    supervisor_with_capabilities(launcher, authority, vec![ExtensionCapability::Command])
}

fn supervisor_with_capabilities(
    launcher: Arc<TestLauncher>,
    authority: Arc<TestAuthority>,
    capabilities: Vec<ExtensionCapability>,
) -> ExtensionHostSupervisor {
    let params = ActivateParams {
        initialization: None,
        extension_id: "acme.review".into(),
        package: PackageBinding {
            package_id: "acme/review@1.0.0".into(),
            package_digest: format!("sha256:{}", "a".repeat(64)),
            entrypoint: "bin/review-host".into(),
        },
        runtime_api_version: 1,
        activation_events: vec!["onCommand:acme.review".into()],
        capabilities,
    };
    let activation = ExtensionActivationSpec::new(params, NonZeroU64::new(9).unwrap(), authority);
    let limits = ExtensionHostLimits {
        isolation: ProcessIsolationPolicy::TrustedDevelopment,
        request_timeout: Duration::from_millis(30),
        cancellation_grace: Duration::from_millis(10),
        ..ExtensionHostLimits::default()
    };
    let restart = RestartPolicy {
        maximum_restarts: 3,
        window: Duration::from_secs(10),
        initial_delay: Duration::from_millis(1),
        maximum_delay: Duration::from_millis(2),
    };
    ExtensionHostSupervisor::new(
        launcher,
        ExtensionLaunchCommand::new(
            std::env::temp_dir().join("immutable/review-host"),
            Vec::<String>::new(),
            std::env::temp_dir().join("immutable"),
            BTreeMap::new(),
        )
        .unwrap(),
        activation,
        limits,
        restart,
    )
    .unwrap()
}

fn invocation() -> ExtensionInvocation {
    let deadline = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
        + 5_000;
    ExtensionInvocation {
        registration_id: "review.command".into(),
        operation: "execute".into(),
        payload: json!({}),
        deadline_unix_millis: NonZeroU64::new(deadline).unwrap(),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn scm_updates_during_an_invocation_preserve_its_registration_lifetime() {
    let supervisor = supervisor_with_capabilities(
        Arc::new(TestLauncher::default()),
        Arc::new(TestAuthority::authorized()),
        vec![
            ExtensionCapability::Command,
            ExtensionCapability::SourceControl,
        ],
    );
    let original = supervisor.start().await.unwrap().registrations[0].clone();
    supervisor.inner.state.lock().unwrap().registrations[0].kind =
        RegistrationKind::SourceControl {
            revision: 1,
            providers: vec![],
        };
    let mut request = invocation();
    request.operation = "scm".into();
    let pending = supervisor.begin_invoke(request.clone()).await.unwrap();
    ash_async_utils::block_on(supervisor.inner.service_client_operation(
        1,
        external_ext_protocol::ExtensionClientOperation::ScmUpdate {
            registration_id: original.registration_id.clone(),
            revision: 2,
            providers: vec![json!({"id":"repository", "statusMessage":"Recorded"})],
        },
        |_| async { Ok(external_ext_protocol::ExtensionClientResult::Done) },
    ))
    .unwrap()
    .unwrap();
    assert_eq!(pending.wait().await.unwrap().payload, json!({"ok":true}));
    assert!(
        matches!(&supervisor.snapshot().registrations[0].kind, RegistrationKind::SourceControl { revision: 2, providers } if providers[0]["statusMessage"] == "Recorded")
    );
    let retired = supervisor.begin_invoke(request).await.unwrap();
    // Keeping an ID while changing its capability is a different registration.
    supervisor.inner.state.lock().unwrap().registrations[0] = original;
    assert!(matches!(
        retired.wait().await,
        Err(ExtensionHostError::RegistrationNotFound)
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn handshake_activation_and_invoke_hold_exact_authority_leases() {
    let launcher = Arc::new(TestLauncher::default());
    let authority = Arc::new(TestAuthority::authorized());
    let supervisor = supervisor(Arc::clone(&launcher), Arc::clone(&authority));
    let snapshot = supervisor.start().await.unwrap();
    assert_eq!(snapshot.status, ExtensionHostStatus::Ready);
    assert_eq!(snapshot.extension_id, "acme.review");
    assert_eq!(snapshot.runtime_api_version, 1);
    assert!(snapshot.package.package_digest.starts_with("sha256:"));
    assert_eq!(snapshot.incarnation, 1);
    assert_eq!(snapshot.activation_generation, 9);
    assert_eq!(authority.active_leases.load(Ordering::Acquire), 1);

    let handle = Arc::new(supervisor.begin_invoke(invocation()).await.unwrap());
    assert_eq!(authority.active_leases.load(Ordering::Acquire), 2);
    assert_eq!(handle.wait().await.unwrap().payload, json!({"ok": true}));
    assert_eq!(authority.active_leases.load(Ordering::Acquire), 1);
    handle.cancel(CancelReason::Caller).unwrap();
    assert_eq!(
        launcher.processes.lock().unwrap()[0]
            .cancels
            .load(Ordering::Acquire),
        0
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn snapshot_retains_ordered_process_fenced_output_events() {
    let launcher = Arc::new(TestLauncher::default());
    let authority = Arc::new(TestAuthority::authorized());
    let supervisor = supervisor(Arc::clone(&launcher), authority);
    supervisor.start().await.unwrap();
    let process = launcher.processes.lock().unwrap()[0].clone();
    process
        .output_events
        .lock()
        .unwrap()
        .push(ExtensionHostOutputEvent {
            context: HostEventContext::new(1, 9),
            operation: HostOutputOperation::Append {
                channel_id: "review".into(),
                text: "ready\n".into(),
                severity: HostOutputSeverity::Information,
                category: None,
            },
        });

    let first = supervisor.snapshot();
    let second = supervisor.snapshot();

    assert_eq!(first.output_events.len(), 1);
    assert_eq!(first.output_events[0].sequence, 1);
    assert_eq!(second.output_events, first.output_events);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_debugger_pause_never_extends_revoked_authority_or_a_later_call() {
    let launcher = Arc::new(TestLauncher::default());
    let authority = Arc::new(TestAuthority::authorized());
    let supervisor = supervisor(Arc::clone(&launcher), Arc::clone(&authority));
    supervisor.start().await.unwrap();
    let process = Arc::clone(&launcher.processes.lock().unwrap()[0]);
    *process.debug_pause.lock().unwrap() = Some(Duration::from_secs(40));
    let host: Arc<dyn ExtensionHostProcess> = process.clone();
    let first = super::DebugPause::start(&host);
    *process.debug_pause.lock().unwrap() = Some(Duration::from_secs(75));
    assert_eq!(first.elapsed(&host), Duration::from_secs(35));
    let second = super::DebugPause::start(&host);
    assert_eq!(second.elapsed(&host), Duration::ZERO);
    *process.debug_pause.lock().unwrap() = Some(Duration::from_secs(3600));
    assert_eq!(second.elapsed(&host), super::DebugPause::LIMIT);

    process.hang_invocations.store(true, Ordering::Release);
    let handle = supervisor.begin_invoke(invocation()).await.unwrap();
    assert_eq!(handle.debug_pause_budget(), Some(super::DebugPause::LIMIT));
    authority.authorized.store(false, Ordering::Release);
    assert!(handle.wait().await.is_err());
    assert_eq!(process.cancels.load(Ordering::Acquire), 1);
    assert!(process.has_exited());
    assert_eq!(launcher.spawns.load(Ordering::Acquire), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn timeout_dispatches_cancel_then_restarts_and_replays_activation() {
    let launcher = Arc::new(TestLauncher::default());
    let authority = Arc::new(TestAuthority::authorized());
    let supervisor = supervisor(Arc::clone(&launcher), Arc::clone(&authority));
    supervisor.start().await.unwrap();
    let first = Arc::clone(&launcher.processes.lock().unwrap()[0]);
    first.hang_invocations.store(true, Ordering::Release);

    let error = supervisor.invoke(invocation()).await.unwrap_err();

    assert!(matches!(error, ExtensionHostError::OutcomeIndeterminate));
    assert_eq!(first.cancels.load(Ordering::Acquire), 1);
    assert!(first.has_exited());
    assert_eq!(launcher.spawns.load(Ordering::Acquire), 2);
    assert_eq!(supervisor.snapshot().incarnation, 2);
    assert_eq!(supervisor.snapshot().status, ExtensionHostStatus::Ready);
    assert_eq!(authority.active_leases.load(Ordering::Acquire), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn caller_cancel_is_dispatched_while_invoke_is_pending() {
    let launcher = Arc::new(TestLauncher::default());
    let authority = Arc::new(TestAuthority::authorized());
    let supervisor = supervisor(Arc::clone(&launcher), authority);
    supervisor.start().await.unwrap();
    let process = Arc::clone(&launcher.processes.lock().unwrap()[0]);
    process.hang_invocations.store(true, Ordering::Release);
    let handle = Arc::new(supervisor.begin_invoke(invocation()).await.unwrap());
    let waiting = Arc::clone(&handle);
    let waiter = tokio::spawn(async move { waiting.wait().await });
    thread::sleep(Duration::from_millis(2));

    handle.cancel(CancelReason::Caller).unwrap();

    assert!(waiter.await.unwrap().is_err());
    assert!(process.cancels.load(Ordering::Acquire) >= 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delayed_wait_does_not_run_client_calls_after_the_original_deadline() {
    let launcher = Arc::new(TestLauncher::default());
    let authority = Arc::new(TestAuthority::authorized());
    let supervisor = supervisor(Arc::clone(&launcher), Arc::clone(&authority));
    supervisor.start().await.unwrap();
    let process = Arc::clone(&launcher.processes.lock().unwrap()[0]);
    process.client_on_invoke.store(true, Ordering::Release);
    let handle = supervisor.begin_invoke(invocation()).await.unwrap();
    // The public begin/wait API permits a caller to schedule its waiter later.
    thread::sleep(Duration::from_millis(60));
    let calls = AtomicUsize::new(0);
    let result = handle
        .wait_with_client_async(
            || true,
            |_, _, _| async {
                calls.fetch_add(1, Ordering::AcqRel);
                Ok(
                    external_ext_protocol::ExtensionClientResult::Configuration {
                        value: json!({}),
                    },
                )
            },
        )
        .await;
    assert!(matches!(
        result,
        Err(ExtensionHostError::OutcomeIndeterminate)
    ));
    assert_eq!(calls.load(Ordering::Acquire), 0);
    assert_eq!(process.client_replies.load(Ordering::Acquire), 1);
    assert_eq!(authority.active_leases.load(Ordering::Acquire), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revoked_authority_blocks_new_invocations() {
    let launcher = Arc::new(TestLauncher::default());
    let authority = Arc::new(TestAuthority::authorized());
    let supervisor = supervisor(launcher, Arc::clone(&authority));
    supervisor.start().await.unwrap();
    authority.authorized.store(false, Ordering::Release);
    assert!(matches!(
        supervisor.begin_invoke(invocation()).await,
        Err(ExtensionHostError::AuthorityDenied)
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shutdown_releases_in_flight_authority_leases_even_if_handle_is_retained() {
    let launcher = Arc::new(TestLauncher::default());
    let authority = Arc::new(TestAuthority::authorized());
    let supervisor = supervisor(Arc::clone(&launcher), Arc::clone(&authority));
    supervisor.start().await.unwrap();
    launcher.processes.lock().unwrap()[0]
        .hang_invocations
        .store(true, Ordering::Release);
    let handle = supervisor.begin_invoke(invocation()).await.unwrap();
    assert_eq!(authority.active_leases.load(Ordering::Acquire), 2);

    supervisor.shutdown().await.unwrap();

    assert_eq!(authority.active_leases.load(Ordering::Acquire), 0);
    drop(handle);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn process_authority_drain_waits_until_the_child_is_confirmed_terminated() {
    let launcher = Arc::new(TestLauncher::default());
    let authority = Arc::new(TestAuthority::authorized());
    let supervisor = supervisor(Arc::clone(&launcher), Arc::clone(&authority));
    supervisor.start().await.unwrap();
    let process = Arc::clone(&launcher.processes.lock().unwrap()[0]);
    authority.authorized.store(false, Ordering::Release);
    let leases = Arc::clone(&authority.active_leases);
    let (drained, receiver) = std::sync::mpsc::channel();
    let waiter = thread::spawn(move || {
        while leases.load(Ordering::Acquire) != 0 {
            thread::yield_now();
        }
        drained.send(()).unwrap();
    });

    assert!(receiver.recv_timeout(Duration::from_millis(10)).is_err());
    assert!(!process.has_exited());

    supervisor.shutdown().await.unwrap();

    receiver.recv_timeout(Duration::from_secs(1)).unwrap();
    assert!(process.has_exited());
    waiter.join().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn request_identity_exhaustion_fails_closed_without_reuse() {
    let launcher = Arc::new(TestLauncher::default());
    let authority = Arc::new(TestAuthority::authorized());
    let supervisor = supervisor(launcher, authority);
    supervisor
        .inner
        .next_request_id
        .store(u64::MAX, Ordering::Release);

    assert!(matches!(
        supervisor.start().await,
        Err(ExtensionHostError::RequestIdentityExhausted)
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reconcile_recovers_an_idle_crash_and_replays_activation() {
    let launcher = Arc::new(TestLauncher::default());
    let authority = Arc::new(TestAuthority::authorized());
    let supervisor = supervisor(Arc::clone(&launcher), authority);
    supervisor.start().await.unwrap();
    launcher.processes.lock().unwrap()[0]
        .exited
        .store(true, Ordering::Release);

    let snapshot = supervisor.reconcile().await.unwrap();

    assert_eq!(snapshot.status, ExtensionHostStatus::Ready);
    assert_eq!(snapshot.incarnation, 2);
    assert_eq!(launcher.spawns.load(Ordering::Acquire), 2);
    assert_eq!(snapshot.registrations.len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reconcile_retires_an_idle_unresponsive_peer_and_replays_activation() {
    let launcher = Arc::new(TestLauncher::default());
    let authority = Arc::new(TestAuthority::authorized());
    let supervisor = supervisor(Arc::clone(&launcher), Arc::clone(&authority));
    supervisor.start().await.unwrap();
    let first = Arc::clone(&launcher.processes.lock().unwrap()[0]);
    first.hang_pings.store(true, Ordering::Release);
    std::thread::sleep(Duration::from_millis(35));
    assert_eq!(supervisor.reconcile().await.unwrap().incarnation, 1);
    std::thread::sleep(Duration::from_millis(35));

    let snapshot = supervisor.reconcile().await.unwrap();

    assert!(first.has_exited());
    assert_eq!(snapshot.status, ExtensionHostStatus::Ready);
    assert_eq!(snapshot.incarnation, 2);
    assert_eq!(launcher.spawns.load(Ordering::Acquire), 2);
    assert_eq!(authority.active_leases.load(Ordering::Acquire), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shutdown_wins_over_an_in_flight_health_probe_without_restarting_the_peer() {
    let launcher = Arc::new(TestLauncher::default());
    let supervisor = supervisor(Arc::clone(&launcher), Arc::new(TestAuthority::authorized()));
    supervisor.start().await.unwrap();
    let first = Arc::clone(&launcher.processes.lock().unwrap()[0]);
    first.hang_pings.store(true, Ordering::Release);
    std::thread::sleep(Duration::from_millis(35));
    supervisor.reconcile().await.unwrap();
    assert_eq!(first.pings.load(Ordering::Acquire), 1);
    supervisor.shutdown().await.unwrap();
    std::thread::sleep(Duration::from_millis(35));
    assert_eq!(
        supervisor.reconcile().await.unwrap().status,
        ExtensionHostStatus::Stopped
    );
    assert_eq!(launcher.spawns.load(Ordering::Acquire), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fenced_invoke_never_replays_on_a_new_incarnation() {
    let launcher = Arc::new(TestLauncher::default());
    let authority = Arc::new(TestAuthority::authorized());
    let supervisor = supervisor(Arc::clone(&launcher), authority);
    let advertised = supervisor.start().await.unwrap();
    launcher.processes.lock().unwrap()[0]
        .exited
        .store(true, Ordering::Release);

    let error = match supervisor
        .begin_fenced_invoke(
            ExtensionInvocationTarget {
                registration_generation: None,
                incarnation: NonZeroU64::new(advertised.incarnation).unwrap(),
                activation_generation: NonZeroU64::new(advertised.activation_generation).unwrap(),
            },
            invocation(),
        )
        .await
    {
        Ok(_) => panic!("stale incarnation was accepted"),
        Err(error) => error,
    };

    assert!(matches!(error, ExtensionHostError::RegistrationNotFound));
    assert_eq!(
        supervisor.snapshot().incarnation,
        advertised.incarnation + 1
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn initialization_is_bound_once_and_replayed_after_an_idle_crash() {
    let launcher = Arc::new(TestLauncher::default());
    let authority = Arc::new(TestAuthority::authorized());
    let supervisor = supervisor(Arc::clone(&launcher), authority);
    let initial = external_ext_protocol::ExtensionHostInitialization {
        language: None,
        localization: None,
        workspace_folders: Vec::new(),
        workspace_name: None,
        workspace_file: None,
        configuration_values: json!({"debug":{"saveBeforeStart":"none"}}),
        configuration_data: json!({"defaults":{}}),
    };
    supervisor
        .start_with_initialization(Some(initial.clone()))
        .await
        .unwrap();
    let mut replacement = initial.clone();
    replacement.configuration_values = json!({"different":true});
    supervisor
        .start_with_initialization(Some(replacement))
        .await
        .unwrap();
    let first = Arc::clone(&launcher.processes.lock().unwrap()[0]);
    assert_eq!(
        *first.initializations.lock().unwrap(),
        vec![Some(initial.clone())]
    );
    first.exited.store(true, Ordering::Release);
    supervisor.reconcile().await.unwrap();
    let second = Arc::clone(&launcher.processes.lock().unwrap()[1]);
    assert_eq!(*second.initializations.lock().unwrap(), vec![Some(initial)]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dynamic_speech_registry_is_admitted_ordered_and_fenced_to_its_activation() {
    let launcher = Arc::new(TestLauncher::default());
    let host = supervisor_with_capabilities(
        launcher.clone(),
        Arc::new(TestAuthority::authorized()),
        vec![
            ExtensionCapability::Command,
            ExtensionCapability::SpeechProvider,
        ],
    );
    host.start().await.unwrap();
    let process = launcher.processes.lock().unwrap()[0].clone();
    let handler = process
        .registration_handler
        .lock()
        .unwrap()
        .clone()
        .unwrap();
    let changes = Arc::new(AtomicUsize::new(0));
    let observed = changes.clone();
    host.set_registration_listener(Arc::new(move |_| {
        observed.fetch_add(1, Ordering::SeqCst);
    }));
    let speech = RegistrationDescriptor {
        registration_id: "speech.1".into(),
        kind: RegistrationKind::SpeechProvider {
            registration_generation: 1,
            identifier: "acme.recognition".into(),
        },
    };
    let event = |context, revision, speech_providers| crate::ExtensionHostRegistrationEvent {
        context,
        revision,
        speech_providers,
        terminal_providers: vec![],
        canvas_providers: vec![],
        comment_providers: vec![],
        chat_context_providers: vec![],
        retired_mod_registrations: vec![],
        chat_session_providers: vec![],
        tree_providers: vec![],
    };
    handler(event(HostEventContext::new(1, 9), 2, vec![speech.clone()])).unwrap();
    assert_eq!(host.snapshot().registrations.len(), 2);
    handler(event(HostEventContext::new(1, 9), 1, vec![])).unwrap();
    handler(event(HostEventContext::new(1, 8), 3, vec![])).unwrap();
    assert_eq!(host.snapshot().registrations.len(), 2);
    assert_eq!(changes.load(Ordering::SeqCst), 1);
    process.hang_invocations.store(true, Ordering::Release);
    let mut request = invocation();
    request.registration_id = speech.registration_id.clone();
    let pending = host.begin_invoke(request).await.unwrap();
    handler(event(HostEventContext::new(1, 9), 3, vec![])).unwrap();
    let mut replacement = speech.clone();
    if let RegistrationKind::SpeechProvider {
        registration_generation,
        ..
    } = &mut replacement.kind
    {
        *registration_generation = 2;
    }
    handler(event(HostEventContext::new(1, 9), 4, vec![replacement])).unwrap();
    assert!(matches!(
        pending.wait().await,
        Err(ExtensionHostError::RegistrationNotFound)
    ));
    assert_eq!(process.cancels.load(Ordering::SeqCst), 1);
    assert_eq!(host.snapshot().registrations.len(), 1);
    handler(event(HostEventContext::new(1, 9), 99, vec![speech.clone()])).unwrap();
    assert_eq!(host.snapshot().registrations.len(), 1);
    assert_eq!(changes.load(Ordering::SeqCst), 3);
    host.shutdown().await.unwrap();
    handler(event(HostEventContext::new(1, 9), 100, vec![speech])).unwrap();
    assert!(host.snapshot().registrations.is_empty());

    let unauthorized = supervisor(
        Arc::new(TestLauncher::default()),
        Arc::new(TestAuthority::authorized()),
    );
    unauthorized.start().await.unwrap();
    assert!(
        unauthorized
            .inner
            .update_registrations(event(
                HostEventContext::new(1, 9),
                1,
                vec![RegistrationDescriptor {
                    registration_id: "speech".into(),
                    kind: RegistrationKind::SpeechProvider {
                        registration_generation: 1,
                        identifier: "denied".into()
                    }
                }]
            ))
            .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn starting_speech_updates_keep_the_observed_generation_after_the_activate_receipt() {
    for mode in [1, 2] {
        let launcher = Arc::new(TestLauncher::default());
        launcher.starting_speech.store(mode, Ordering::Release);
        let host = supervisor_with_capabilities(
            launcher.clone(),
            Arc::new(TestAuthority::authorized()),
            vec![
                ExtensionCapability::Command,
                ExtensionCapability::SpeechProvider,
            ],
        );
        host.start().await.unwrap();
        assert_eq!(
            host.snapshot().registrations.len(),
            if mode == 1 { 1 } else { 2 }
        );
        let process = launcher.processes.lock().unwrap()[0].clone();
        let handler = process
            .registration_handler
            .lock()
            .unwrap()
            .clone()
            .unwrap();
        let mut event = crate::ExtensionHostRegistrationEvent {
            context: HostEventContext::new(1, 9),
            revision: 3,
            terminal_providers: vec![],
            canvas_providers: vec![],
            comment_providers: vec![],
            chat_context_providers: vec![],
            retired_mod_registrations: vec![],
            chat_session_providers: vec![],
            tree_providers: vec![],
            speech_providers: vec![RegistrationDescriptor {
                registration_id: "replacement".into(),
                kind: RegistrationKind::SpeechProvider {
                    identifier: "replacement".into(),
                    registration_generation: 1,
                },
            }],
        };
        assert!(handler(event.clone()).is_err());
        if let RegistrationKind::SpeechProvider {
            registration_generation,
            ..
        } = &mut event.speech_providers[0].kind
        {
            *registration_generation = 2;
        }
        handler(event).unwrap();
        assert_eq!(host.snapshot().registrations.len(), 2);
        host.shutdown().await.unwrap();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn process_registration_callback_does_not_retain_its_supervisor() {
    let launcher = Arc::new(TestLauncher::default());
    let host = supervisor_with_capabilities(
        launcher.clone(),
        Arc::new(TestAuthority::authorized()),
        vec![
            ExtensionCapability::Command,
            ExtensionCapability::SpeechProvider,
        ],
    );
    host.start().await.unwrap();
    let process = launcher.processes.lock().unwrap()[0].clone();
    let handler = process
        .registration_handler
        .lock()
        .unwrap()
        .clone()
        .unwrap();
    let weak = Arc::downgrade(&host.inner);
    host.shutdown().await.unwrap();
    drop(host);
    assert!(weak.upgrade().is_none());
    handler(crate::ExtensionHostRegistrationEvent {
        context: HostEventContext::new(1, 9),
        revision: 99,
        terminal_providers: vec![],
        canvas_providers: vec![],
        comment_providers: vec![],
        chat_context_providers: vec![],
        retired_mod_registrations: vec![],
        chat_session_providers: vec![],
        tree_providers: vec![],
        speech_providers: vec![],
    })
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dynamic_terminal_providers_revoke_pending_calls_and_keep_activation_authority() {
    let launcher = Arc::new(TestLauncher::default());
    let host = supervisor_with_capabilities(
        launcher.clone(),
        Arc::new(TestAuthority::authorized()),
        vec![
            ExtensionCapability::Command,
            ExtensionCapability::TerminalProfileProvider,
            ExtensionCapability::TerminalLinkProvider,
            ExtensionCapability::TerminalCompletionProvider,
            ExtensionCapability::TerminalQuickFixProvider,
        ],
    );
    host.start().await.unwrap();
    let process = launcher.processes.lock().unwrap()[0].clone();
    let handler = process
        .registration_handler
        .lock()
        .unwrap()
        .clone()
        .unwrap();
    let providers = vec![
        RegistrationDescriptor {
            registration_id: "profile.1".into(),
            kind: RegistrationKind::TerminalProfileProvider {
                profile_id: "shell".into(),
                title: "Shell".into(),
            },
        },
        RegistrationDescriptor {
            registration_id: "profile.1.pty.1".into(),
            kind: RegistrationKind::TerminalPty {},
        },
        RegistrationDescriptor {
            registration_id: "links.1".into(),
            kind: RegistrationKind::TerminalLinkProvider {},
        },
        RegistrationDescriptor {
            registration_id: "completion.1".into(),
            kind: RegistrationKind::TerminalCompletionProvider {
                trigger_characters: vec!["-".into()],
            },
        },
        RegistrationDescriptor {
            registration_id: "fix.1".into(),
            kind: RegistrationKind::TerminalQuickFixProvider {
                provider_id: "acme.fix".into(),
            },
        },
    ];
    let event = |context, revision, terminal_providers| crate::ExtensionHostRegistrationEvent {
        context,
        revision,
        speech_providers: vec![],
        terminal_providers,
        canvas_providers: vec![],
        comment_providers: vec![],
        chat_context_providers: vec![],
        retired_mod_registrations: vec![],
        chat_session_providers: vec![],
        tree_providers: vec![],
    };
    handler(event(HostEventContext::new(1, 9), 1, providers.clone())).unwrap();
    assert_eq!(host.snapshot().registrations.len(), 6);
    handler(event(HostEventContext::new(1, 8), 2, vec![])).unwrap();
    assert_eq!(host.snapshot().registrations.len(), 6);
    process.hang_invocations.store(true, Ordering::Release);
    let mut request = invocation();
    request.registration_id = "completion.1".into();
    request.operation = "provideTerminalCompletions".into();
    let pending = host.begin_invoke(request).await.unwrap();
    handler(event(HostEventContext::new(1, 9), 2, vec![])).unwrap();
    assert!(handler(event(HostEventContext::new(1, 9), 3, providers.clone())).is_err());
    assert!(matches!(
        pending.wait().await,
        Err(ExtensionHostError::RegistrationNotFound)
    ));
    assert_eq!(process.cancels.load(Ordering::SeqCst), 1);
    assert_eq!(host.snapshot().registrations.len(), 1);
    host.shutdown().await.unwrap();
    handler(event(HostEventContext::new(1, 9), 99, providers.clone())).unwrap();
    assert!(host.snapshot().registrations.is_empty());
    let denied = supervisor(
        Arc::new(TestLauncher::default()),
        Arc::new(TestAuthority::authorized()),
    );
    denied.start().await.unwrap();
    assert!(
        denied
            .inner
            .update_registrations(event(HostEventContext::new(1, 9), 1, providers))
            .is_err()
    );
    denied.shutdown().await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn mod_disposal_only_withdraws_an_active_mod_from_the_current_incarnation() {
    let host = supervisor_with_capabilities(
        Arc::new(TestLauncher::default()),
        Arc::new(TestAuthority::authorized()),
        vec![
            ExtensionCapability::Command,
            ExtensionCapability::DataChannel,
        ],
    );
    host.start().await.unwrap();
    let channel = |id: &str, channel: &str| RegistrationDescriptor {
        registration_id: id.into(),
        kind: RegistrationKind::DataChannel {
            channel_id: channel.into(),
        },
    };
    let counter = channel("ash.mod.counter", "mod.ui.v1");
    let other = channel("ash.mod.other", "other.v1");
    host.inner
        .state
        .lock()
        .unwrap()
        .registrations
        .extend([counter.clone(), other.clone()]);
    let update = |incarnation, revision, retired| {
        let event = serde_json::from_value(json!({
            "context": HostEventContext::new(incarnation, 9),
            "revision": revision, "speechProviders": [], "retiredModRegistrations": retired,
        }))
        .unwrap();
        host.inner.update_registrations(event).unwrap();
    };
    update(2, 1, vec!["ash.mod.counter"]);
    assert!(host.snapshot().registrations.contains(&counter));
    update(1, 1, vec!["ash.mod.counter", "ash.mod.other"]);
    assert!(!host.snapshot().registrations.contains(&counter));
    assert!(host.snapshot().registrations.contains(&other));
    update(1, 2, vec![]);
    assert!(!host.snapshot().registrations.contains(&counter));
    host.shutdown().await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dynamic_data_channel_registrations_retire_without_reviving_old_callback_handles() {
    for channel in [
        "canvas.provider.v1",
        "chat.context.v1",
        "chat.sessions.v1",
        "comments.v1",
    ] {
        let launcher = Arc::new(TestLauncher::default());
        let host = supervisor_with_capabilities(
            launcher.clone(),
            Arc::new(TestAuthority::authorized()),
            vec![
                ExtensionCapability::Command,
                ExtensionCapability::DataChannel,
            ],
        );
        host.start().await.unwrap();
        let process = launcher.processes.lock().unwrap()[0].clone();
        let handler = process
            .registration_handler
            .lock()
            .unwrap()
            .clone()
            .unwrap();
        let canvas = RegistrationDescriptor {
            registration_id: "canvas.1".into(),
            kind: RegistrationKind::DataChannel {
                channel_id: channel.into(),
            },
        };
        let event = |revision, providers: Vec<RegistrationDescriptor>| {
            crate::ExtensionHostRegistrationEvent {
                context: HostEventContext::new(1, 9),
                revision,
                speech_providers: vec![],
                tree_providers: vec![],
                terminal_providers: vec![],
                canvas_providers: if channel == "canvas.provider.v1" {
                    providers.clone()
                } else {
                    vec![]
                },
                comment_providers: if channel == "comments.v1" {
                    providers.clone()
                } else {
                    vec![]
                },
                chat_context_providers: if channel == "chat.context.v1" {
                    providers.clone()
                } else {
                    vec![]
                },
                retired_mod_registrations: vec![],
                chat_session_providers: if channel == "chat.sessions.v1" {
                    providers
                } else {
                    vec![]
                },
            }
        };
        handler(event(1, vec![canvas.clone()])).unwrap();
        assert!(host.snapshot().registrations.contains(&canvas));
        handler(event(2, vec![])).unwrap();
        assert!(!host.snapshot().registrations.contains(&canvas));
        assert!(handler(event(3, vec![canvas])).is_err());
        host.shutdown().await.unwrap();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn async_wait_rechecks_live_caller_authority_after_yielding() {
    let launcher = Arc::new(TestLauncher::default());
    let supervisor = supervisor(Arc::clone(&launcher), Arc::new(TestAuthority::authorized()));
    supervisor.start().await.unwrap();
    let process = Arc::clone(&launcher.processes.lock().unwrap()[0]);
    process.hang_invocations.store(true, Ordering::Release);
    let handle = supervisor.begin_invoke(invocation()).await.unwrap();
    let active = AtomicBool::new(true);
    let mut waiting = Box::pin(handle.wait_while(|| active.load(Ordering::Acquire)));
    assert!(
        waiting
            .as_mut()
            .poll(&mut std::task::Context::from_waker(std::task::Waker::noop()))
            .is_pending()
    );
    active.store(false, Ordering::Release);
    assert!(ash_async_utils::block_on(waiting).is_err());
    assert_eq!(process.cancels.load(Ordering::Acquire), 1);
}
