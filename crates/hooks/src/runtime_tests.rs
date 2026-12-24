use super::*;
use crate::HookRunEvent;
use crate::HookRunStatus;
use crate::process::HookProcessExecutor;
use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ExecutionDecision;
use ash_async_utils::CancellationSource;
use ash_config::HookAction;
use ash_config::HookConfig;
use ash_config::HookEnablement;
use ash_config::HookEvent as ConfigHookEvent;
use ash_file_access::GrantSource;
use ash_file_access::Permissions;
use ash_protocol::ThreadId;
use ash_protocol::ToolCallId;
use ash_protocol::TurnId;
use ash_sandboxing::FileSystemAccess;
use ash_sandboxing::NetworkAccess;
use ash_sandboxing::SandboxPolicy;
use ash_tool_executor::CommandExecutionAuthority;
use core_api::AfterToolHookRequest;
use core_api::BeforeToolHookRequest;
use core_api::HookEventRequest;
use core_api::HookEventScope;
use core_api::HookExecutionEvent;
use core_api::HookExecutionObserver;
use core_api::ToolExecutionOutcome;
use std::sync::Mutex;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;

struct TestPolicy;

impl core_api::ActionPolicyService for TestPolicy {
    fn revision(&self) -> String {
        "hook-test-policy".into()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        _: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            Ok(ExecutionDecision::RunSandboxed(SandboxPolicy::new(
                FileSystemAccess::DirectoryWrite,
                NetworkAccess::Denied,
            )))
        })
    }
}

struct RecordingProcess {
    dir: Dir,
    executions: Mutex<Vec<String>>,
    calls: AtomicUsize,
    decision: Mutex<crate::outcome::HookDecision>,
}

#[derive(Default)]
struct RecordingObserver {
    started: Mutex<Vec<HookExecutionEvent>>,
    finished: Mutex<Vec<HookExecutionEvent>>,
}

#[async_trait::async_trait]
impl HookExecutionObserver for RecordingObserver {
    async fn will_execute(
        &self,
        event: &HookExecutionEvent,
    ) -> Result<Option<Box<dyn core_api::HookExecutionGuard>>, CoreError> {
        self.started
            .lock()
            .expect("observer start lock")
            .push(event.clone());
        Ok(None)
    }

    async fn did_finish(&self, event: &HookExecutionEvent) {
        self.finished
            .lock()
            .expect("observer finish lock")
            .push(event.clone());
    }
}

impl HookProcessExecutor for RecordingProcess {
    fn dir(&self) -> &Dir {
        &self.dir
    }

    fn execute(
        &self,
        hook: &HookConfig,
        _: Vec<u8>,
        _: ash_tool_executor::CommandEnvironment,
        _: CommandExecutionAuthority,
        _: &CancellationToken,
        _: &mut core_api::HookRunEvidence,
    ) -> Result<crate::outcome::HookDecision, CoreError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.executions
            .lock()
            .expect("recording process lock")
            .push(hook.id.to_string());
        Ok(self
            .decision
            .lock()
            .expect("recording decision lock")
            .clone())
    }
}

fn hook(
    id: &str,
    event: ConfigHookEvent,
    tool_names: &[&str],
    enablement: HookEnablement,
) -> HookConfig {
    HookConfig {
        id: ash_config::HookId::new(id).expect("test Hook id"),
        event,
        matcher: ash_config::HookMatcher {
            tool_names: tool_names.iter().map(|name| (*name).into()).collect(),
        },
        action: HookAction::Process {
            program: "hook-program".into(),
            args: Vec::new(),
        },
        enablement,
        claude_pre_tool_use: None,
    }
}

fn runtime(
    hooks: impl IntoIterator<Item = HookConfig>,
) -> (DeclarativeHookRuntime, Arc<RecordingProcess>) {
    let dir = test_dir();
    let process = Arc::new(RecordingProcess {
        dir,
        executions: Mutex::new(Vec::new()),
        calls: AtomicUsize::new(0),
        decision: Mutex::new(crate::outcome::HookDecision::Continue),
    });
    let config = HooksConfig {
        hooks: hooks
            .into_iter()
            .map(|hook| (hook.id.clone(), hook))
            .collect(),
        ..HooksConfig::default()
    };
    (
        DeclarativeHookRuntime::with_process(config, Arc::new(TestPolicy), process.clone()),
        process,
    )
}

fn test_dir() -> Dir {
    Dir::open_local(std::env::current_dir().expect("test working directory")).expect("dir root")
}

#[test]
fn recipes_bind_the_product_binary_and_managed_hooks_never_fall_back_to_path() {
    let (runtime, _) = runtime([]);
    let mut hook = hook(
        "user:hook:log",
        ConfigHookEvent::PostToolUseFailure,
        &[],
        HookEnablement::Enabled,
    );
    hook.action = HookAction::Recipe {
        recipe: ash_protocol::HookRecipe::LogFailure,
        message: String::new(),
    };
    let (resolved, _) = runtime.resolve_action(&hook).unwrap();
    let HookAction::Process { program, args } = &resolved.action else {
        panic!("missing process")
    };
    assert_eq!(
        std::path::Path::new(program),
        std::env::current_exe().unwrap()
    );
    assert_eq!(args[0], ash_hook_actions::ARGUMENT);
    assert!(resolved.id.builtin().is_none());
    hook.action = HookAction::Runtime {
        runtime: ash_protocol::ToolRuntime::Node,
        args: vec!["-v".into()],
    };
    assert!(runtime.resolve_action(&hook).is_err());
}

#[test]
fn workflow_process_keeps_raw_output_and_nonzero_exit_status() {
    let output = ash_tool_executor::CommandOutput {
        exit_code: Some(7),
        stdout: "unstructured workflow output".into(),
        stderr: "diagnostic".into(),
        stdout_truncated: true,
        stderr_truncated: false,
    };
    let observed = crate::process::process_output(Ok(
        ash_tool_executor::CommandExecutionOutcome::Completed(output.clone()),
    ))
    .unwrap();
    assert_eq!(observed, output);
    let error = crate::process::process_output(Err(ash_tool_executor::ExecutionError::TimedOut))
        .unwrap_err();
    assert!(error.to_string().contains("timed out"));
}

#[tokio::test]
async fn workflow_process_never_runs_when_policy_blocks_it() {
    struct BlockedPolicy;
    impl core_api::ActionPolicyService for BlockedPolicy {
        fn revision(&self) -> String {
            "workflow-block-test".into()
        }
        fn decide_async<'a>(
            &'a self,
            _: Option<&'a core_api::ActionPolicyContext<'_>>,
            _: &'a ActionReviewRequest,
            _: &'a CancellationToken,
        ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
            Box::pin(async move {
                Ok(ExecutionDecision::Block(
                    ash_action_policy::BlockReason::ReviewFailed {
                        reason: "fixture rejection".into(),
                    },
                ))
            })
        }
    }
    let runtime =
        DeclarativeHookRuntime::new(ash_config::HooksConfig::default(), Arc::new(BlockedPolicy));
    let process = hook(
        "user:hook:workflow-block",
        ConfigHookEvent::Setup,
        &[],
        HookEnablement::Enabled,
    );
    let error = runtime
        .execute_process(
            &process,
            test_dir(),
            std::time::Duration::from_secs(1),
            &CancellationSource::new().token(),
        )
        .await
        .unwrap_err();
    assert!(error.to_string().contains("blocked by policy"));
    assert!(
        runtime
            .execute_process(
                &process,
                test_dir(),
                std::time::Duration::ZERO,
                &CancellationSource::new().token()
            )
            .await
            .unwrap_err()
            .to_string()
            .contains("timeout")
    );
}

fn before_request(tool_name: &str) -> BeforeToolHookRequest {
    BeforeToolHookRequest {
        session_id: ash_protocol::SessionId::new("session").unwrap(),
        thread_id: ThreadId::new("thread-test").unwrap(),
        turn_id: TurnId::new("turn-test").unwrap(),
        tool_call_id: ToolCallId::new("tool-test").unwrap(),
        tool_name: tool_name.into(),
        tool_input: serde_json::json!({}),
    }
}

fn after_request(tool_name: &str, outcome: ToolExecutionOutcome) -> AfterToolHookRequest {
    AfterToolHookRequest {
        session_id: ash_protocol::SessionId::new("session").unwrap(),
        thread_id: ThreadId::new("thread-test").unwrap(),
        turn_id: TurnId::new("turn-test").unwrap(),
        tool_call_id: ToolCallId::new("tool-test").unwrap(),
        tool_name: tool_name.into(),
        outcome,
    }
}

#[tokio::test]
async fn paused_event_skips_enabled_hooks_and_resume_restores_only_enabled_hooks() {
    let enabled = hook(
        "user:hook:enabled",
        ConfigHookEvent::PreToolUse,
        &[],
        HookEnablement::Enabled,
    );
    let disabled = hook(
        "user:hook:disabled",
        ConfigHookEvent::PreToolUse,
        &[],
        HookEnablement::Disabled,
    );
    let unrelated = hook(
        "user:hook:unrelated",
        ConfigHookEvent::PostToolUse,
        &[],
        HookEnablement::Enabled,
    );
    let mut config = HooksConfig {
        hooks: [enabled, disabled, unrelated]
            .into_iter()
            .map(|hook| (hook.id.clone(), hook))
            .collect(),
        paused_events: [ConfigHookEvent::PreToolUse].into(),
        ..HooksConfig::default()
    };
    let (runtime, process) = runtime([]);
    let source = CancellationSource::new();
    runtime.replace_config(config.clone());
    assert!(!runtime.has_enabled_event(ConfigHookEvent::PreToolUse));
    assert!(runtime.has_enabled_event(ConfigHookEvent::PostToolUse));
    runtime
        .before_tool(&before_request("shell-command"), &source.token())
        .await
        .unwrap();
    assert_eq!(process.calls.load(Ordering::SeqCst), 0);
    config.paused_events.clear();
    runtime.replace_config(config);
    assert!(runtime.has_enabled_event(ConfigHookEvent::PreToolUse));
    runtime
        .before_tool(&before_request("shell-command"), &source.token())
        .await
        .unwrap();
    assert_eq!(process.calls.load(Ordering::SeqCst), 1);
    assert_eq!(runtime.recent_runs()[0].hook_id, "user:hook:enabled");
}

#[tokio::test]
async fn builtin_hooks_follow_individual_choices_and_the_global_event_gate() {
    use ash_protocol::BuiltinHook;
    let choice = BuiltinHook::GitIndexCheckOnStop;
    let (runtime, process) = runtime([]);
    let session_id = ash_protocol::SessionId::new("builtin-hooks-session").unwrap();
    let thread_id = ThreadId::new("builtin-hooks-thread").unwrap();
    runtime.bind_thread_process(thread_id.clone(), process.clone());
    let invocation = TurnCompletedHookRequest {
        session_id,
        thread_id,
        turn_id: TurnId::new("builtin-hooks-turn").unwrap(),
    };
    let cancellation = CancellationSource::new();
    assert!(!runtime.has_enabled_event(ConfigHookEvent::Stop));
    runtime
        .turn_completed(&invocation, &cancellation.token())
        .await
        .unwrap();
    assert_eq!(process.calls.load(Ordering::SeqCst), 0);

    let mut config = HooksConfig {
        enabled_builtins: [choice].into(),
        paused_events: [choice.event()].into(),
        ..HooksConfig::default()
    };
    runtime.replace_config(config.clone());
    assert!(!runtime.has_enabled_event(ConfigHookEvent::Stop));
    runtime
        .turn_completed(&invocation, &cancellation.token())
        .await
        .unwrap();
    assert_eq!(process.calls.load(Ordering::SeqCst), 0);

    config.paused_events.clear();
    runtime.replace_config(config);
    assert!(runtime.has_enabled_event(ConfigHookEvent::Stop));
    runtime
        .turn_completed(&invocation, &cancellation.token())
        .await
        .unwrap();
    assert_eq!(*process.executions.lock().unwrap(), [choice.hook_id()]);
}

#[tokio::test]
async fn runtime_matches_events_and_tool_filters_in_stable_order() {
    let (runtime, process) = runtime([
        hook(
            "user:hook:after",
            ConfigHookEvent::AfterTool,
            &["shell-command"],
            HookEnablement::Enabled,
        ),
        hook(
            "user:hook:before-shell",
            ConfigHookEvent::BeforeTool,
            &["shell-command"],
            HookEnablement::Enabled,
        ),
        hook(
            "user:hook:before-all",
            ConfigHookEvent::BeforeTool,
            &[],
            HookEnablement::Enabled,
        ),
        hook(
            "user:hook:disabled",
            ConfigHookEvent::BeforeTool,
            &[],
            HookEnablement::Disabled,
        ),
    ]);
    let source = CancellationSource::new();

    runtime
        .before_tool(&before_request("shell-command"), &source.token())
        .await
        .expect("before Hook run");
    runtime
        .after_tool(
            &after_request("file-system", ToolExecutionOutcome::Succeeded),
            &source.token(),
        )
        .await
        .expect("non-matching after Hook run");

    assert_eq!(
        process
            .executions
            .lock()
            .expect("recording process lock")
            .as_slice(),
        ["user:hook:before-all", "user:hook:before-shell"]
    );
}

#[tokio::test]
async fn lifecycle_events_run_in_their_scope_and_record_the_declared_event() {
    let (runtime, process) = runtime([
        hook(
            "user:hook:config",
            ConfigHookEvent::ConfigChange,
            &[],
            HookEnablement::Enabled,
        ),
        hook(
            "user:hook:failure",
            ConfigHookEvent::StopFailure,
            &[],
            HookEnablement::Enabled,
        ),
    ]);
    let observer = Arc::new(RecordingObserver::default());
    runtime.set_execution_observer(observer.clone());
    assert!(runtime.has_enabled_event(ConfigHookEvent::ConfigChange));
    assert!(runtime.has_enabled_event(ConfigHookEvent::StopFailure));
    assert!(!runtime.has_enabled_event(ConfigHookEvent::FileChanged));
    let cancellation = CancellationSource::new();
    runtime
        .event(
            &HookEventRequest {
                event: ConfigHookEvent::ConfigChange,
                scope: HookEventScope::User,
                subject: None,
                tool_name: None,
            },
            &cancellation.token(),
        )
        .await
        .unwrap();
    runtime
        .event(
            &HookEventRequest {
                event: ConfigHookEvent::StopFailure,
                scope: HookEventScope::Turn {
                    session_id: ash_protocol::SessionId::new("session").unwrap(),
                    thread_id: ThreadId::new("thread-test").unwrap(),
                    turn_id: TurnId::new("turn-test").unwrap(),
                },
                subject: None,
                tool_name: None,
            },
            &cancellation.token(),
        )
        .await
        .unwrap();
    assert_eq!(process.calls.load(Ordering::SeqCst), 2);
    assert_eq!(observer.started.lock().unwrap().len(), 1);
    assert_eq!(observer.finished.lock().unwrap().len(), 1);
    assert_eq!(
        runtime.recent_runs()[0].event,
        ConfigHookEvent::ConfigChange
    );
    assert_eq!(runtime.recent_runs()[1].event, ConfigHookEvent::StopFailure);
}

#[test]
fn failed_session_hook_refresh_releases_revoked_bindings_and_preserves_live_ones() {
    let first = tempfile::tempdir().unwrap();
    let second = tempfile::tempdir().unwrap();
    let session = SessionId::new("hook-refresh").unwrap();
    let grant = |root: &std::path::Path| {
        Grant::for_session_tree(
            session.clone(),
            Dir::open_local(root).unwrap(),
            GrantSource::ExplicitUser,
            Permissions::new([Permission::DiscoverHooks, Permission::ExecuteCommands]),
        )
    };
    let revoked = grant(first.path());
    let live = grant(second.path());
    let hook = hook(
        "user:hook:refresh",
        ConfigHookEvent::BeforeTool,
        &[],
        HookEnablement::Enabled,
    );
    let config = HooksConfig {
        hooks: [(hook.id.clone(), hook)].into(),
        ..HooksConfig::default()
    };
    let runtime = DeclarativeHookRuntime::new(HooksConfig::default(), Arc::new(TestPolicy));
    runtime
        .refresh_session_dirs(&session, || {
            Ok(vec![
                (config.clone(), revoked.clone()),
                (config.clone(), live.clone()),
            ])
        })
        .unwrap();
    let stale_binding =
        Arc::downgrade(&runtime.session_bindings.read().unwrap()[&session].bindings[0]);

    revoked.revoke();
    assert!(
        runtime
            .refresh_session_dirs(&session, || {
                assert!(stale_binding.upgrade().is_none());
                Err("invalid TOML".into())
            })
            .is_err()
    );
    assert!(stale_binding.upgrade().is_none());
    assert!(runtime.has_enabled_event(ConfigHookEvent::BeforeTool));
    let live_binding =
        Arc::downgrade(&runtime.session_bindings.read().unwrap()[&session].bindings[0]);

    live.revoke();
    assert!(
        runtime
            .refresh_session_dirs(&session, || Ok(vec![(config, live)]))
            .is_err()
    );
    assert!(live_binding.upgrade().is_none());
    assert!(runtime.session_bindings.read().unwrap().is_empty());
}

#[test]
fn superseded_session_hook_refresh_cannot_overwrite_new_bindings_or_restore_cleared_ones() {
    let root = tempfile::tempdir().unwrap();
    let session = SessionId::new("overlapping-hook-refresh").unwrap();
    let grant = Grant::for_session_tree(
        session.clone(),
        Dir::open_local(root.path()).unwrap(),
        GrantSource::ExplicitUser,
        Permissions::new([Permission::DiscoverHooks, Permission::ExecuteCommands]),
    );
    let runtime = DeclarativeHookRuntime::new(HooksConfig::default(), Arc::new(TestPolicy));
    let load = || Ok(vec![(HooksConfig::default(), grant.clone())]);
    runtime
        .refresh_session_dirs(&session, || {
            runtime.refresh_session_dirs(&session, load).unwrap();
            Ok(Vec::new())
        })
        .unwrap();
    assert_eq!(
        runtime.session_bindings.read().unwrap()[&session]
            .bindings
            .len(),
        1
    );

    runtime
        .refresh_session_dirs(&session, || {
            runtime.clear_session_dirs();
            load()
        })
        .unwrap();
    assert!(runtime.session_bindings.read().unwrap().is_empty());
}

#[tokio::test]
async fn managed_thread_hooks_use_the_thread_process_and_report_its_lifecycle() {
    let (runtime, primary) = runtime([hook(
        "user:hook:thread",
        ConfigHookEvent::BeforeTool,
        &[],
        HookEnablement::Enabled,
    )]);
    let thread_process = Arc::new(RecordingProcess {
        dir: test_dir(),
        executions: Mutex::new(Vec::new()),
        calls: AtomicUsize::new(0),
        decision: Mutex::new(crate::outcome::HookDecision::Continue),
    });
    runtime.bind_thread_process(
        ThreadId::new("thread-test").unwrap(),
        thread_process.clone(),
    );
    let observer = Arc::new(RecordingObserver::default());
    runtime.set_execution_observer(observer.clone());

    runtime
        .before_tool(
            &before_request("shell-command"),
            &CancellationSource::new().token(),
        )
        .await
        .expect("thread Hook run");

    assert_eq!(primary.calls.load(Ordering::SeqCst), 0);
    assert_eq!(thread_process.calls.load(Ordering::SeqCst), 1);
    assert_eq!(observer.started.lock().unwrap().len(), 1);
    assert_eq!(observer.finished.lock().unwrap().len(), 1);
    assert_eq!(
        observer.started.lock().unwrap()[0].thread_id.as_str(),
        "thread-test"
    );
}

#[tokio::test]
async fn runtime_checks_cancellation_between_hooks() {
    let (runtime, process) = runtime([
        hook(
            "user:hook:first",
            ConfigHookEvent::BeforeTool,
            &[],
            HookEnablement::Enabled,
        ),
        hook(
            "user:hook:second",
            ConfigHookEvent::BeforeTool,
            &[],
            HookEnablement::Enabled,
        ),
    ]);
    let source = CancellationSource::new();
    source.cancel();

    let error = runtime
        .before_tool(&before_request("shell-command"), &source.token())
        .await
        .expect_err("cancelled Hook run");
    assert!(matches!(error, CoreError::Cancelled(_)));
    assert_eq!(process.calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn before_tool_denial_is_typed_and_projected_as_a_terminal_run() {
    let (runtime, process) = runtime([hook(
        "user:hook:guard",
        ConfigHookEvent::BeforeTool,
        &[],
        HookEnablement::Enabled,
    )]);
    *process.decision.lock().expect("recording decision lock") =
        crate::outcome::HookDecision::Deny {
            reason: "blocked by repository policy".into(),
        };

    let decision = runtime
        .before_tool(
            &before_request("shell-command"),
            &CancellationSource::new().token(),
        )
        .await
        .expect("typed Hook decision");

    assert_eq!(
        decision,
        BeforeToolHookDecision::Deny {
            reason: "blocked by repository policy".into(),
        }
    );
    let runs = runtime.recent_runs();
    assert_eq!(runs.len(), 1);
    assert!(runs[0].run_id.starts_with("hook-run-"));
    assert_eq!(runs[0].hook_id, "user:hook:guard");
    assert_eq!(runs[0].event, HookRunEvent::BeforeTool);
    assert_eq!(
        runs[0].status,
        HookRunStatus::Denied {
            reason: "blocked by repository policy".into(),
        }
    );
}
