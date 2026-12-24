#![cfg(unix)]

use super::*;
use crate::tool_composition::executor::ToolExecutorRuntime;
use ash_action_policy::GrantId;
use ash_async_utils::CancellationSource;
use ash_file_access::Grant;
use ash_file_access::GrantSource;
use ash_file_access::Permission;
use ash_file_access::Permissions;
use ash_protocol::SessionId;
use ash_protocol::ToolCallId;
use ash_protocol::ToolExecutionOutput;
use ash_protocol::ToolName;
use ash_sandboxing::PreparedCommand;
use ash_sandboxing::SandboxCommand;
use ash_sandboxing::SandboxError;
use ash_sandboxing::SandboxKind;
use ash_shell_command::CommandExecutionOutcome;
use std::fs;
use std::path::Path;
use std::path::PathBuf;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;

fn shell_runtime<B: SandboxBackend + 'static>(
    dir: &TestDir,
    shell: LocalShellSessions<B>,
) -> ToolExecutorRuntime {
    let reviewer = shell.reviewer(dir.grant(), Arc::default(), None);
    ToolExecutorRuntime::new(shell.executor, ash_tools::EnvironmentId::local(), reviewer)
}

fn shell_result(output: ToolExecutionOutput) -> serde_json::Value {
    let ToolExecutionOutput::SuccessContent(content) = output else {
        panic!("shell command failed: {output:?}");
    };
    let [ash_protocol::ContentPart::Text(text)] = content.as_slice() else {
        panic!("expected a single command result: {content:?}");
    };
    let mut value: serde_json::Value = serde_json::from_str(text).unwrap();
    assert_eq!(value["tool"], "shell-command");
    assert_eq!(value["result"]["exit_code"], 0, "{value}");
    value["result"].take()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn directory_copy_shell_stops_git_discovery_at_the_copy() {
    let outer = TestDir::new();
    let dir = TestDir {
        path: outer.path().join("profile/copy"),
    };
    fs::create_dir_all(dir.path().join("nested")).unwrap();
    let init = |path: &Path, branch: &str| {
        assert!(
            std::process::Command::new("git")
                .args(["init", "--quiet", "--initial-branch", branch])
                .current_dir(path)
                .status()
                .unwrap()
                .success()
        );
    };
    init(outer.path(), "outer");
    let shell = LocalShellSessions::new(
        dir.authorization(),
        RipgrepExecutable::from_path(dir.ripgrep()).unwrap(),
        PassThroughBackend,
    )
    .unwrap();
    let grants = Arc::clone(&shell.environments.dirs);
    let thread = ash_protocol::ThreadId::new("local-thread").unwrap();
    let service = shell_runtime(&dir, shell);
    let branch = async |cwd: &str| {
        let call = tool_call(json!({
            "program": "/bin/sh",
            "arguments": ["-c", "git branch --show-current || printf none"],
            "working_directory": cwd
        }));
        let output = service
            .execute_test_call(&call, &ToolAuthorization::Sandboxed(shell_sandbox()))
            .await
            .unwrap();
        shell_result(output)["stdout"]
            .as_str()
            .unwrap()
            .trim()
            .to_owned()
    };
    grants.bind_managed_thread_dir(thread.clone(), dir.root(), worktree::ManagedDirKind::Git);
    assert_eq!(branch(".").await, "outer");
    grants.bind_managed_thread_dir(thread, dir.root(), worktree::ManagedDirKind::Directory);
    assert_eq!(branch(".").await, "none");
    assert_eq!(branch("nested").await, "none");
    init(dir.path(), "inner");
    assert_eq!(branch("nested").await, "inner");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "downloads the pinned releases through the host repair RPC"]
async fn agent_tools_execute_the_reviewed_interpreters_and_release_them_after_the_call() {
    use ash_package_store::tools::Tool;
    let dir = TestDir::new();
    let home = tempfile::tempdir().unwrap();
    let server = crate::tests::server()
        .await
        .with_home(Arc::new(ash_home::AshHome::new(
            ash_utils_absolute_path::AbsolutePathBuf::try_from(home.path()).unwrap(),
        )));
    let mut host = server.product_host_connection();
    crate::tests::initialize(&server, &mut host).await;
    let mut request_id = 10;
    let python = r#"import docx, pptx, openpyxl, pandas
d = docx.Document()
d.add_paragraph('Ash 42 中文测试')
d.save('report.docx')
w = openpyxl.Workbook()
w.active['A1'] = 'Ash 42 中文测试'
w.active.column_dimensions['A'].width = 36
w.save('report.xlsx')
p = pptx.Presentation()
p.slides.add_slide(p.slide_layouts[0]).shapes.title.text = 'Ash 42 中文测试'
p.save('report.pptx')
print(pandas.Series([20,22]).sum())"#;
    for (name, args) in [
        ("python", ["-c", python]),
        (
            "node",
            [
                "-e",
                "console.log(JSON.parse('[20,22]').reduce((a,b)=>a+b))",
            ],
        ),
    ] {
        let Some(tool) = Tool::for_host(home.path(), name) else {
            continue;
        };
        request_id += 1;
        let response: serde_json::Value = serde_json::from_str(&server.handle_json(
            &mut host,
            &json!({"jsonrpc":"2.0", "id":request_id, "method":"agentTools/update", "params":{"runtime":name, "operation":"repair"}}).to_string(),
        ).await).unwrap();
        assert!(
            response["result"]["tools"]
                .as_array()
                .is_some_and(|tools| tools
                    .iter()
                    .any(|t| t["runtime"] == name && t["state"] == "ready")),
            "{response}"
        );
        let shell = LocalShellSessions::new(
            dir.authorization(),
            RipgrepExecutable::from_path(dir.ripgrep()).unwrap(),
            PassThroughBackend,
        )
        .unwrap();
        shell
            .environments
            .sessions
            .tools_home
            .set(home.path().to_owned())
            .unwrap();
        let service = shell_runtime(&dir, shell);
        let call = tool_call(
            json!({"program": format!("ash:{name}"), "arguments": args, "working_directory":"."}),
        );
        let output = service
            .execute_test_call(&call, &ToolAuthorization::Sandboxed(shell_sandbox()))
            .await
            .unwrap();
        assert_eq!(
            shell_result(output)["stdout"].as_str().unwrap().trim(),
            "42"
        );
        if name == "node" {
            for extension in ["docx", "xlsx", "pptx"] {
                let input = format!("report.{extension}");
                let pdf = format!("{extension}.pdf");
                let export = tool_call(
                    json!({"program":"ash:office", "arguments":[input, pdf], "working_directory":"."}),
                );
                let output = service
                    .execute_test_call(&export, &ToolAuthorization::Sandboxed(shell_sandbox()))
                    .await
                    .unwrap();
                shell_result(output);
                assert!(
                    fs::read(dir.path().join(pdf))
                        .unwrap()
                        .starts_with(b"%PDF-")
                );
            }
            let verify = tool_call(
                json!({"program":"ash:python", "arguments":["-c", "from pypdf import PdfReader\nfor ext in ('docx','xlsx','pptx'):\n text = PdfReader(ext+'.pdf').pages[0].extract_text()\n assert '42' in text and '中文测试' in text, text"], "working_directory":"."}),
            );
            shell_result(
                service
                    .execute_test_call(&verify, &ToolAuthorization::Sandboxed(shell_sandbox()))
                    .await
                    .unwrap(),
            );
        }
        tool.set_enabled(false).unwrap();
        assert!(
            service
                .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
                .await
                .is_err()
        );
        service.finish_call(&ash_action_policy::ToolCallScope {
            thread_id: ash_protocol::ThreadId::new("local-thread").unwrap(),
            turn_id: ash_protocol::TurnId::new("local-turn").unwrap(),
            call_id: call.id.clone(),
        });
        tool.set_enabled(true).unwrap();
    }
}

#[test]
fn agent_tools_do_not_replace_project_programs_or_download_missing_runtimes() {
    let dir = tempfile::tempdir().unwrap();
    let environments = crate::session_environment::SessionEnvironments::default();
    environments.tools_home.set(dir.path().to_owned()).unwrap();
    for name in ["node", "python", "python3", "./venv/bin/python", "npm"] {
        let request = ShellCommandRequest::new(name, ["--version"], ".").unwrap();
        let (result, lease) = resolve_agent_command(&environments, request).unwrap();
        assert_eq!(result.program(), name);
        assert_eq!(result.arguments(), ["--version"]);
        assert!(lease.is_none());
    }
    for name in ["ash:node", "ash:python", "ash:office"] {
        let request = ShellCommandRequest::new(name, ["--version"], ".").unwrap();
        assert!(resolve_agent_command(&environments, request).is_err());
    }
    assert!(!dir.path().join("capabilities").exists());
}

struct PassThroughBackend;

struct DeniedPathBackend {
    prepared: Arc<AtomicUsize>,
}

#[test]
fn approved_command_keeps_execute_only_cwd_read_only() {
    let root = TestDir::new();
    let grant = Grant::for_environment(
        root.root(),
        GrantSource::ExplicitUser,
        Permissions::new([Permission::ExecuteCommands]),
    );
    let scope = local_sandbox_scope(
        &grant.authorize(Permission::ExecuteCommands).unwrap(),
        &[],
        None,
    )
    .unwrap();
    let approval = ToolAuthorization::UnsandboxedGrant {
        grant_id: GrantId::new("execute-only-command"),
    };
    assert!(matches!(
        local_command_authority(&approval, shell_sandbox(), Some(&scope)).unwrap(),
        CommandExecutionAuthority::Sandboxed(_)
    ));
    let files = scope
        .resolve_filesystem_with_continuous_patterns(FileSystemAccess::FullAccess)
        .unwrap();
    assert!(!files.allows_write(&grant.dir().canonical_path().join("new.txt")));
}

impl SandboxBackend for DeniedPathBackend {
    fn kind(&self) -> SandboxKind {
        SandboxKind::Restricted
    }

    fn prepare(
        &self,
        _: &SandboxCommand,
        _: SandboxPolicy,
        _: &Dir,
    ) -> Result<PreparedCommand, SandboxError> {
        panic!("approved commands with an existing denied path must keep their scope");
    }

    fn prepare_scoped(
        &self,
        _: &SandboxCommand,
        policy: SandboxPolicy,
        scope: &SandboxScope,
    ) -> Result<PreparedCommand, SandboxError> {
        assert_eq!(policy.file_system(), FileSystemAccess::FullAccess);
        assert_eq!(policy.network(), NetworkAccess::Allowed);
        #[cfg(target_os = "macos")]
        {
            scope
                .resolve_filesystem_with_continuous_patterns(policy.file_system())
                .unwrap();
            assert!(scope.path_rules().iter().any(|rule| {
                rule.access() == SandboxPathAccess::Denied
                    && rule.continuous_pattern() == Some("**/.env")
            }));
        }
        #[cfg(not(target_os = "macos"))]
        let filesystem = scope.resolve_filesystem(policy.file_system()).unwrap();
        #[cfg(not(target_os = "macos"))]
        assert!(
            filesystem
                .denied_paths()
                .iter()
                .any(|path| path.ends_with(".env"))
        );
        self.prepared.fetch_add(1, Ordering::SeqCst);
        Err(SandboxError::UnsupportedPolicy("denied-path probe".into()))
    }
}

#[test]
fn approved_shell_keeps_an_existing_env_denial() {
    let temp = tempfile::tempdir().unwrap();
    let dir = Dir::open_local(temp.path()).unwrap();
    let grant = Grant::for_environment(
        dir.clone(),
        GrantSource::ExplicitUser,
        Permissions::new([Permission::ExecuteCommands, Permission::WriteFiles]),
    );
    let scope = local_sandbox_scope(
        &grant.authorize(Permission::ExecuteCommands).unwrap(),
        &[grant.authorize(Permission::WriteFiles).unwrap()],
        None,
    )
    .unwrap();
    let approval = ToolAuthorization::UnsandboxedGrant {
        grant_id: GrantId::new("approved-shell"),
    };

    let before_creation =
        local_command_authority(&approval, shell_sandbox(), Some(&scope)).unwrap();
    #[cfg(target_os = "macos")]
    assert!(matches!(
        before_creation,
        CommandExecutionAuthority::Sandboxed(_)
    ));
    #[cfg(not(target_os = "macos"))]
    assert_eq!(before_creation, CommandExecutionAuthority::Unrestricted);

    let managed = SandboxPolicy::new(FileSystemAccess::DirectoryWrite, NetworkAccess::Managed)
        .with_host_acl_changes(local_acl_changes())
        .with_file_system_isolation(local_isolation());
    let CommandExecutionAuthority::Sandboxed(managed_policy) =
        local_command_authority(&approval, managed, Some(&scope)).unwrap()
    else {
        panic!("managed network policy must remain enforced after approval");
    };
    assert_eq!(managed_policy.network(), NetworkAccess::Managed);

    fs::write(temp.path().join(".env"), "secret").unwrap();
    let authority = local_command_authority(&approval, shell_sandbox(), Some(&scope)).unwrap();
    let CommandExecutionAuthority::Sandboxed(policy) = authority else {
        panic!("an existing denied file must keep the approved command sandboxed");
    };
    assert_eq!(policy.file_system(), FileSystemAccess::FullAccess);
    assert_eq!(policy.network(), NetworkAccess::Allowed);
    assert_eq!(
        policy.file_system_isolation(),
        shell_sandbox().file_system_isolation()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn approved_shell_reaches_the_restricted_backend_with_an_env_denial() {
    let dir = TestDir::new();
    fs::write(dir.path().join(".env"), "secret").unwrap();
    let prepared = Arc::new(AtomicUsize::new(0));
    let service = shell_runtime(
        &dir,
        LocalShellSessions::new(
            dir.authorization(),
            RipgrepExecutable::from_path(dir.ripgrep()).unwrap(),
            DeniedPathBackend {
                prepared: Arc::clone(&prepared),
            },
        )
        .unwrap(),
    );
    let call = tool_call(json!({
        "program": "/bin/cat",
        "arguments": [".env"],
        "working_directory": "."
    }));
    let approval = ToolAuthorization::UnsandboxedGrant {
        grant_id: GrantId::new("approved-shell"),
    };

    let result = service.execute_test_call(&call, &approval).await.unwrap();
    assert!(
        matches!(result, ToolExecutionOutput::Failure(ref reason) if reason.contains("denied-path probe")),
        "{result:?}"
    );
    assert_eq!(prepared.load(Ordering::SeqCst), 1);
}

impl SandboxBackend for PassThroughBackend {
    fn kind(&self) -> SandboxKind {
        SandboxKind::Unrestricted
    }

    fn prepare(
        &self,
        command: &SandboxCommand,
        policy: SandboxPolicy,
        _: &Dir,
    ) -> Result<PreparedCommand, SandboxError> {
        assert!(policy == read_only_sandbox() || policy == shell_sandbox());
        Ok(PreparedCommand::unrestricted(command))
    }
    fn prepare_scoped(
        &self,
        command: &SandboxCommand,
        policy: SandboxPolicy,
        scope: &ash_sandboxing::SandboxScope,
    ) -> Result<PreparedCommand, SandboxError> {
        self.prepare(command, policy, scope.command_dir())
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_registry_exposes_shell_command_and_preserves_read_only_ripgrep() {
    let dir = TestDir::new();
    let service = shell_runtime(
        &dir,
        LocalShellSessions::new(
            dir.authorization(),
            RipgrepExecutable::from_path(dir.ripgrep()).unwrap(),
            PassThroughBackend,
        )
        .unwrap(),
    );
    let definition =
        ash_tools::to_protocol_tool_definition(&service.executor().definition()).unwrap();
    assert_eq!(definition.name.as_str(), "shell-command");
    assert_eq!(
        definition.parameters["properties"]["program"]["type"],
        "string"
    );

    let call = tool_call(json!({
        "program": "rg",
        "arguments": ["needle", "."],
        "working_directory": "."
    }));
    let review = service
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();
    let policy = LocalShellPolicy::default();
    assert_eq!(
        policy
            .decide_async(None, &review, &CancellationSource::new().token())
            .await
            .unwrap(),
        ExecutionDecision::RunSandboxed(read_only_sandbox())
    );
    let output = service
        .execute_test_call(&call, &ToolAuthorization::Sandboxed(read_only_sandbox()))
        .await
        .unwrap();
    assert!(
        shell_result(output)["stdout"]
            .as_str()
            .unwrap()
            .contains("--no-config needle .")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_registry_accepts_shell_processes_but_rejects_ripgrep_dir_escape_arguments() {
    let dir = TestDir::new();
    let service = shell_runtime(
        &dir,
        LocalShellSessions::new(
            dir.authorization(),
            RipgrepExecutable::from_path(dir.ripgrep()).unwrap(),
            PassThroughBackend,
        )
        .unwrap(),
    );

    let shell = tool_call(json!({
        "program": "/usr/bin/printf",
        "arguments": ["hello"],
        "working_directory": "."
    }));
    let review = service
        .prepare_with_facts(&shell, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();
    assert_eq!(
        LocalShellPolicy::default()
            .decide_async(None, &review, &CancellationSource::new().token())
            .await
            .unwrap(),
        ExecutionDecision::RunSandboxed(shell_sandbox())
    );

    assert!(
        service
            .prepare_with_facts(
                &tool_call(json!({
                    "program": "rg",
                    "arguments": ["--pre", "decoder", "needle"],
                    "working_directory": "."
                })),
                &ash_core::ToolExecutionFacts::test_turn()
            )
            .await
            .is_err()
    );
    assert!(
        service
            .prepare_with_facts(
                &tool_call(json!({
                    "program": "rg",
                    "arguments": ["needle", "../outside"],
                    "working_directory": "."
                })),
                &ash_core::ToolExecutionFacts::test_turn()
            )
            .await
            .is_err()
    );
    std::os::unix::fs::symlink("/etc", dir.path().join("outside-link")).unwrap();
    assert!(
        service
            .prepare_with_facts(
                &tool_call(json!({
                    "program": "rg",
                    "arguments": ["needle", "outside-link/passwd"],
                    "working_directory": "."
                })),
                &ash_core::ToolExecutionFacts::test_turn()
            )
            .await
            .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shell_executor_runs_in_a_session_dir() {
    let cwd_dir = TestDir::new();
    let session_dir = TestDir::new();
    let access = Arc::new(crate::dir_grants::DirGrants::default());
    let session_id = SessionId::new("shell-session-dir").unwrap();
    access
        .add_dir(
            session_id.clone(),
            Grant::for_session_tree(
                session_id.clone(),
                session_dir.root(),
                GrantSource::ExplicitUser,
                Permissions::new([Permission::ReadFiles, Permission::ExecuteCommands]),
            ),
        )
        .unwrap();
    let reviewer = LocalExecutorReviewer {
        session_environments: Arc::default(),
        shell_policy: shell_sandbox(),
        profile_policy: None,
        threads: None,
        grant: cwd_dir.grant(),
        authorization: cwd_dir.authorization(),
        ripgrep: RipgrepExecutable::from_path(cwd_dir.ripgrep()).unwrap(),
        action_policy_revision: local_policy_revision(),
        dir_grants: Arc::clone(&access),
    };
    let call = tool_call(json!({
        "program": "/bin/sh",
        "arguments": ["-lc", "pwd"],
        "working_directory": session_dir.path(),
    }));
    let prepared = reviewer
        .prepare_shell(&call, Some(&session_id), None)
        .await
        .unwrap();
    let (request, authorizations) =
        crate::tool_composition::executor::prepared_shell_parts(prepared);
    let authorization = authorizations[0].clone();
    assert_eq!(
        authorizations[0].dir().canonical_path(),
        session_dir.root().canonical_path()
    );
    reviewer
        .prepare_shell(
            &tool_call(json!({
                "program": "rg",
                "arguments": ["needle", "."],
                "working_directory": session_dir.path(),
            })),
            Some(&session_id),
            None,
        )
        .await
        .expect("ripgrep should use the selected directory boundary");

    let executor = ShellCommandTool::new(
        ash_tools::EnvironmentId::new("session-dir-shell").unwrap(),
        cwd_dir.root(),
        PassThroughBackend,
        CoreAuthorized,
        ShellCommandLimits {
            timeout: DEFAULT_TIMEOUT,
            max_output_bytes: DEFAULT_OUTPUT_BYTES,
        },
    )
    .unwrap();
    let outcome = executor
        .execute_authorized(
            request,
            CommandExecutionAuthority::Sandboxed(shell_sandbox()),
            &CancellationSource::new().token(),
        )
        .unwrap();
    let CommandExecutionOutcome::Completed(output) = outcome else {
        panic!("session-dir shell command should complete: {outcome:?}");
    };
    assert_eq!(
        PathBuf::from(output.stdout.trim()).canonicalize().unwrap(),
        session_dir.root().canonical_path()
    );

    access
        .set_permissions(
            &session_id,
            session_dir.path(),
            1,
            Permissions::new([Permission::ReadFiles]),
        )
        .unwrap();
    assert!(authorization.ensure_active().is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn durable_user_and_dir_exec_rules_drive_local_authorization() {
    let dir = TestDir::new();
    let user_rule = ExecPolicyRule::new(
        ExecPolicyRuleId::new("user-safe-shell"),
        ExecPolicySelector::all([
            ExecPolicySelector::source(Some("built_in_tool".into()), Some("shell-command".into())),
            ExecPolicySelector::command_prefix([
                ash_execpolicy::ExecPolicyToken::literal("/usr/bin/printf"),
                ash_execpolicy::ExecPolicyToken::literal("safe"),
            ]),
        ]),
        ExecPolicyEffect::AllowUnsandboxed,
    );
    let policy_config = LocalToolConfig {
        execution: ash_config::ExecutionConfig::default(),
        permissions: ash_config::PermissionsConfig::default(),
        requirements: ash_config::load_system_permission_requirements(),
        user: UserExecPolicyConfig {
            rules: vec![user_rule],
        },
        dir_config: None,
    };
    let exec_policy = policy_config.snapshot().unwrap();
    let action_policy_revision = ash_action_policy::derive_action_policy_revision(
        exec_policy.revision(),
        LOCAL_GRANT_SNAPSHOT_REVISION,
        LOCAL_REVIEWER_POLICY_REVISION,
    );
    let service = shell_runtime(
        &dir,
        LocalShellSessions::new_with_action_policy_revision(
            dir.authorization(),
            RipgrepExecutable::from_path(dir.ripgrep()).unwrap(),
            PassThroughBackend,
            action_policy_revision.clone(),
            shell_sandbox(),
            Arc::default(),
        )
        .unwrap(),
    );
    let call = tool_call(json!({
        "program": "/usr/bin/printf",
        "arguments": ["safe"],
        "working_directory": "."
    }));
    let review = service
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();
    let decision = LocalShellPolicy {
        exec_policy,
        action_policy_revision,
    }
    .decide_async(None, &review, &CancellationSource::new().token())
    .await
    .unwrap();
    assert!(matches!(
        decision,
        ExecutionDecision::RunExecPolicyGranted(grant)
            if grant.source().rule_id().as_str() == "user-safe-shell"
    ));

    let restrictive_config = LocalToolConfig {
        execution: policy_config.execution,
        permissions: policy_config.permissions,
        requirements: policy_config.requirements,
        user: policy_config.user,
        dir_config: Some((
            dir.root().id(),
            DirExecPolicyConfig {
                rules: vec![ExecPolicyRule::new(
                    ExecPolicyRuleId::new("dir-block-shell"),
                    ExecPolicySelector::source(
                        Some("built_in_tool".into()),
                        Some("shell-command".into()),
                    ),
                    ExecPolicyEffect::Deny("repository policy blocks shell".into()),
                )],
            },
        )),
    };
    let exec_policy = restrictive_config.snapshot().unwrap();
    let action_policy_revision = ash_action_policy::derive_action_policy_revision(
        exec_policy.revision(),
        LOCAL_GRANT_SNAPSHOT_REVISION,
        LOCAL_REVIEWER_POLICY_REVISION,
    );
    let restrictive_service = shell_runtime(
        &dir,
        LocalShellSessions::new_with_action_policy_revision(
            dir.authorization(),
            RipgrepExecutable::from_path(dir.ripgrep()).unwrap(),
            PassThroughBackend,
            action_policy_revision.clone(),
            shell_sandbox(),
            Arc::default(),
        )
        .unwrap(),
    );
    let restrictive_review = restrictive_service
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();
    let decision = LocalShellPolicy {
        exec_policy,
        action_policy_revision,
    }
    .decide_async(
        None,
        &restrictive_review,
        &CancellationSource::new().token(),
    )
    .await
    .unwrap();
    assert!(matches!(
        decision,
        ExecutionDecision::Block(ash_action_policy::BlockReason::DeterministicRule {
            reason,
            ..
        }) if reason.contains("repository policy")
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_policy_runs_agent_coordination_without_an_external_approval() {
    for tool_name in [
        crate::server::update_plan_tool::UPDATE_PLAN_TOOL_NAME,
        agent::SPAWN_AGENT_TOOL_NAME,
        agent::SEND_AGENT_MESSAGE_TOOL_NAME,
        agent::WAIT_AGENT_TOOL_NAME,
    ] {
        let request = ActionReviewRequest::new(
            ResolvedAction::new(
                ActionDigest::from_canonical_bytes(tool_name.as_bytes()),
                ActionKind::SystemOperation,
                "coordinate child Agent",
                CapabilitySet::new([]),
            ),
            ActionProvenance::new(ActionSource::BuiltInTool, tool_name),
            SandboxCompatibility::NotApplicable {
                reason: "durable Session/Thread mutation".into(),
            },
            local_policy_revision(),
        );

        assert!(matches!(
            LocalShellPolicy::default()
                .decide_async(None, &request, &CancellationSource::new().token())
                .await
                .unwrap(),
            ExecutionDecision::RunExecPolicyGranted(_)
        ));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn apply_patch_reviewer_materializes_paths_before_policy() {
    let dir = TestDir::new();
    let reviewer = LocalExecutorReviewer {
        session_environments: Arc::default(),
        shell_policy: shell_sandbox(),
        profile_policy: None,
        threads: None,
        grant: dir.grant(),
        authorization: dir.authorization(),
        ripgrep: RipgrepExecutable::from_path(dir.ripgrep()).unwrap(),
        action_policy_revision: local_policy_revision(),
        dir_grants: Arc::new(crate::dir_grants::DirGrants::default()),
    };
    let patch = ToolCall {
        id: ToolCallId::new("apply-patch").unwrap(),
        name: ToolName::new("apply_patch").unwrap(),
        arguments: json!({
            "patch": "*** Begin Patch\n*** Add File: added.txt\n+hello\n*** End Patch"
        }),
    };
    let (review, _, _) = reviewer
        .prepare_apply_patch(&patch, None, None)
        .await
        .unwrap();
    assert!(matches!(
        LocalShellPolicy::default()
            .decide_async(None, &review, &CancellationSource::new().token())
            .await
            .unwrap(),
        ExecutionDecision::AskUser(_)
    ));

    let escaping = ToolCall {
        id: ToolCallId::new("escaping-patch").unwrap(),
        name: ToolName::new("apply_patch").unwrap(),
        arguments: json!({
            "patch": "*** Begin Patch\n*** Add File: ../outside.txt\n+bad\n*** End Patch"
        }),
    };
    assert!(
        reviewer
            .prepare_apply_patch(&escaping, None, None)
            .await
            .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn apply_patch_reviewer_selects_the_session_dir() {
    let cwd_dir = TestDir::new();
    let session_dir = TestDir::new();
    let access = Arc::new(crate::dir_grants::DirGrants::default());
    let session_id = SessionId::new("apply-patch-session-dir").unwrap();
    access
        .add_dir(
            session_id.clone(),
            Grant::for_session_tree(
                session_id.clone(),
                session_dir.root(),
                GrantSource::ExplicitUser,
                Permissions::new([
                    Permission::ReadFiles,
                    Permission::WriteFiles,
                    Permission::MutateRepository,
                ]),
            ),
        )
        .unwrap();
    let reviewer = LocalExecutorReviewer {
        session_environments: Arc::default(),
        shell_policy: shell_sandbox(),
        profile_policy: None,
        threads: None,
        grant: cwd_dir.grant(),
        authorization: cwd_dir.authorization(),
        ripgrep: RipgrepExecutable::from_path(cwd_dir.ripgrep()).unwrap(),
        action_policy_revision: local_policy_revision(),
        dir_grants: access,
    };
    let absolute = session_dir.path().join("added.txt");
    let call = ToolCall {
        id: ToolCallId::new("apply-patch-session-dir").unwrap(),
        name: ToolName::new("apply_patch").unwrap(),
        arguments: json!({
            "patch": format!(
                "*** Begin Patch\n*** Add File: {}\n+hello\n*** End Patch",
                absolute.display()
            )
        }),
    };

    let (_, rewritten, dir) = reviewer
        .prepare_apply_patch(&call, Some(&session_id), None)
        .await
        .unwrap();

    assert_eq!(dir.dir(), &session_dir.root());
    assert!(rewritten.contains("*** Add File: added.txt"));
    assert!(!rewritten.contains(&absolute.display().to_string()));
}

fn local_composition(
    dir: &TestDir,
    dir_grants: Arc<crate::dir_grants::DirGrants>,
) -> LocalToolComposition {
    let authorization = dir.authorization();
    let ripgrep = RipgrepExecutable::from_path(dir.ripgrep()).unwrap();
    let environment_id = ash_tools::EnvironmentId::local();
    let shell = LocalShellSessions::new(authorization.clone(), ripgrep.clone(), PassThroughBackend)
        .unwrap();
    let reviewer = shell.reviewer(dir.grant(), Arc::clone(&dir_grants), None);
    let executor = Arc::clone(&shell.executor);
    let grep =
        Arc::new(search::Service::new(search::Backend::Tgrep, ripgrep.clone(), None).unwrap());
    let suite = Arc::new(LocalToolSuite::new(shell, grep, dir_grants, dir.grant()));
    LocalToolComposition {
        command_terminals: None,
        services: Vec::new(),
        plugin_files: Some(suite.clone()),
        suite,
        policy: Arc::new(LocalShellPolicy::default()),
        action_policy_revision: local_policy_revision(),
        executors: vec![
            LocalExecutorContribution {
                executor,
                environment_id: environment_id.clone(),
                reviewer: Arc::clone(&reviewer),
            },
            LocalExecutorContribution {
                executor: Arc::new(
                    ApplyPatchTool::new(
                        environment_id.clone(),
                        authorization.dir().clone(),
                        ApplyPatchLimits::default(),
                    )
                    .unwrap(),
                ),
                environment_id,
                reviewer,
            },
        ],
    }
}

#[test]
fn local_tool_source_exposes_one_canonical_coding_tool_surface() {
    let dir = TestDir::new();
    let composition = local_composition(&dir, Arc::new(crate::dir_grants::DirGrants::default()));
    let combined =
        crate::tool_composition::compose_test_tools(vec![composition.into_tool_source().unwrap()])
            .unwrap()
            .unwrap();

    let visible = combined
        .tools
        .model_definitions(&std::collections::BTreeSet::new())
        .unwrap()
        .into_iter()
        .map(|definition| definition.name.to_string())
        .collect::<Vec<_>>();

    let expected = vec![
        "apply_patch",
        "edit",
        "glob",
        "grep",
        "read_file",
        "shell-command",
        "shell-session",
        "write_file",
    ];
    assert_eq!(visible, expected);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_tool_source_uses_the_selected_repository_for_commands_and_sessions() {
    let default_dir = TestDir::new();
    let selected_dir = TestDir::new();
    let session_id = SessionId::new("command-session").unwrap();
    let thread_id = ash_protocol::ThreadId::new("command-thread").unwrap();
    let dir_grants = Arc::new(crate::dir_grants::DirGrants::default());
    let grant = selected_dir.grant();
    dir_grants
        .add_dir(
            session_id.clone(),
            Grant::for_session_tree(
                session_id.clone(),
                grant.dir().clone(),
                grant.source(),
                grant.permissions().clone(),
            ),
        )
        .unwrap();
    let mut composition = local_composition(&default_dir, dir_grants);
    composition.policy = Arc::new(CommandWorkflowPolicy);
    let combined =
        crate::tool_composition::compose_test_tools(vec![composition.into_tool_source().unwrap()])
            .unwrap()
            .unwrap();
    let threads = Arc::new(ash_core::ThreadController::with_store(Arc::new(
        ash_core::InMemoryThreadStore::default(),
    )));
    threads
        .create_thread(ash_core::CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("command-agent").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id,
            thread_id: thread_id.clone(),
            title: "command workflow".into(),
        })
        .await
        .unwrap();
    let turn_id = threads
        .start_turn(
            &thread_id,
            ash_core::StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                command_id: ash_protocol::CommandId::new("command-start").unwrap(),
                expected_sequence: core_api::SequenceExpectation::Exact(1),
                model: None,
                reasoning_effort: None,
                policy_revision: combined.policy.revision(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![ash_protocol::UserInput::Text {
                    text: "run commands in the selected repository".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id;
    let model = Arc::new(CommandWorkflowModel {
        directory: selected_dir.root().canonical_path().to_path_buf(),
        results: std::sync::Mutex::new(Vec::new()),
    });
    let executor = ash_core::TurnExecutor::new(
        threads.clone(),
        model.clone(),
        combined.tools,
        combined.policy,
    );
    executor.start(&thread_id, &turn_id).await.unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    loop {
        let snapshot = threads.read_thread(&thread_id).await.unwrap();
        if snapshot.turns[0].status == ash_protocol::TurnStatus::Completed {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "agent did not complete: status={:?}, failure={:?}",
            snapshot.turns[0].status,
            snapshot.turns[0].failure,
        );
        std::thread::sleep(Duration::from_millis(10));
    }

    let results = model.results.lock().unwrap();
    assert_eq!(results.len(), 5);
    let values = results
        .iter()
        .map(command_workflow_result)
        .collect::<Vec<_>>();
    assert_eq!(values[0]["result"]["exit_code"], 0);
    assert_eq!(values[1]["status"], "running");
    assert_eq!(values[2]["status"], "running");
    assert_eq!(values[4]["status"], "exited");
    let stdout = [1, 2, 4]
        .map(|i| values[i]["stdout"]["text"].as_str().unwrap())
        .join("");
    let stderr = [1, 2, 4]
        .map(|i| values[i]["stderr"]["text"].as_str().unwrap())
        .join("");
    assert_eq!(stdout, "readydone:test");
    assert_eq!(stderr, "warning");
    assert!(!default_dir.path().join(".git").exists());
    assert_eq!(
        fs::read_to_string(selected_dir.path().join(".git/HEAD")).unwrap(),
        "ref: refs/heads/agent-test\n"
    );
}

struct CommandWorkflowModel {
    directory: PathBuf,
    results: std::sync::Mutex<Vec<ash_protocol::ToolResult>>,
}

impl core_api::ModelService for CommandWorkflowModel {
    fn execute_async<'a>(
        &'a self,
        _: core_api::ModelSelection<'a>,
        request: &'a ash_protocol::ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let results = request
                .input
                .iter()
                .filter_map(|item| match item {
                    ash_protocol::InputItem::ToolResult(result) => Some(result.clone()),
                    _ => None,
                })
                .collect::<Vec<_>>();
            let step = results.len();
            let (name, arguments) = match step {
                0 => (
                    "shell-command",
                    json!({
                        "program": "git", "arguments": ["init", "--quiet"],
                        "working_directory": self.directory,
                    }),
                ),
                1 => {
                    assert_eq!(
                        command_workflow_result(&results[0])["result"]["exit_code"],
                        0
                    );
                    (
                        "shell-session",
                        json!({
                            "action": "start", "program": "/bin/sh",
                            "arguments": ["-c", "printf ready; printf warning >&2; read line; git symbolic-ref HEAD refs/heads/agent-$line; printf 'done:%s' \"$line\""],
                            "working_directory": self.directory, "wait_ms": 0, "timeout_ms": 5000,
                        }),
                    )
                }
                2..=4 => {
                    let started = command_workflow_result(&results[1]);
                    let mut arguments = json!({"session_id": started["session_id"]});
                    match step {
                        2 => {
                            arguments["action"] = json!("read");
                            arguments["stdout_cursor"] = started["stdout"]["next_cursor"].clone();
                            arguments["stderr_cursor"] = started["stderr"]["next_cursor"].clone();
                            arguments["wait_ms"] = json!(100);
                        }
                        3 => {
                            arguments["action"] = json!("write");
                            arguments["input"] = json!("test\n");
                        }
                        4 => {
                            let progress = command_workflow_result(&results[2]);
                            arguments["action"] = json!("wait");
                            arguments["stdout_cursor"] = progress["stdout"]["next_cursor"].clone();
                            arguments["stderr_cursor"] = progress["stderr"]["next_cursor"].clone();
                            arguments["wait_ms"] = json!(5000);
                        }
                        _ => unreachable!(),
                    }
                    ("shell-session", arguments)
                }
                5 => {
                    assert!(results.iter().all(|result| !result.is_error), "{results:?}");
                    *self.results.lock().unwrap() = results;
                    return Ok(command_workflow_response(ash_protocol::ResponseItem::Text(
                        "done".into(),
                    )));
                }
                _ => panic!("unexpected command workflow step {step}"),
            };
            Ok(command_workflow_response(
                ash_protocol::ResponseItem::ToolCall(ToolCall {
                    id: ToolCallId::new(format!("command-step-{step}")).unwrap(),
                    name: ToolName::new(name).unwrap(),
                    arguments,
                }),
            ))
        })
    }
}

fn command_workflow_result(result: &ash_protocol::ToolResult) -> serde_json::Value {
    assert!(!result.is_error, "{result:?}");
    let [ash_protocol::ContentPart::Text(text)] = result.content.as_slice() else {
        panic!("expected one text tool result: {result:?}");
    };
    if result.call_id.as_str() == "command-step-3" {
        assert_eq!(text, "input accepted");
        return serde_json::Value::Null;
    }
    serde_json::from_str(text).unwrap()
}

fn command_workflow_response(item: ash_protocol::ResponseItem) -> ash_protocol::ModelResponse {
    ash_protocol::ModelResponse {
        output: vec![item],
        usage: None,
        billing: None,
        stop_reason: ash_protocol::StopReason::Completed,
    }
}

struct CommandWorkflowPolicy;

impl ActionPolicyService for CommandWorkflowPolicy {
    fn revision(&self) -> String {
        local_policy_revision().as_str().to_owned()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        _: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move { Ok(ExecutionDecision::RunSandboxed(shell_sandbox())) })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn agent_edit_refreshes_an_existing_tgrep_generation_before_returning() {
    let dir = TestDir::new();
    fs::create_dir_all(dir.path().join("src")).unwrap();
    let path = dir.path().join("src/current.rs");
    fs::write(&path, "before_immediate_marker\n").unwrap();
    let ripgrep = RipgrepExecutable::from_path(dir.ripgrep()).unwrap();
    let shell =
        LocalShellSessions::new(dir.authorization(), ripgrep.clone(), PassThroughBackend).unwrap();
    let grep =
        Arc::new(search::Service::new(search::Backend::Tgrep, ripgrep.clone(), None).unwrap());
    let cancellation = CancellationSource::new().token();
    // This test requires an existing generation. Agent queries intentionally use
    // a disk scan during index startup; the argument-echoing rg fixture is not a scanner.
    let initial = search::Search::search(
        grep.as_ref(),
        &dir.root(),
        &search::Query {
            query: "before_immediate_marker".into(),
            pattern: search::Pattern::Literal,
            case_sensitivity: search::CaseSensitivity::Sensitive,
            scope: PathBuf::new(),
            include_patterns: Vec::new(),
            exclude_patterns: Vec::new(),
            max_results: 10,
            mode: search::TextSearchMode::WaitForIndex,
        },
        &cancellation,
    )
    .unwrap();
    assert!(initial.index_stats.is_some());
    assert_eq!(initial.matches.len(), 1);
    let suite = LocalToolSuite::new(
        shell,
        grep,
        Arc::new(crate::dir_grants::DirGrants::default()),
        dir.grant(),
    );
    let authorization = ToolAuthorization::Sandboxed(read_only_sandbox());
    let grep = |pattern: &str| ToolCall {
        id: ToolCallId::new(format!("grep-{pattern}")).unwrap(),
        name: ToolName::new("grep").unwrap(),
        arguments: json!({
            "pattern": pattern,
            "path": null,
            "glob": null,
            "case_insensitive": false,
        }),
    };
    assert!(matches!(
        suite
            .execute_scoped(&grep("before_immediate_marker"),&authorization,&cancellation,"direct",None,None).await
            .unwrap(),
        ToolExecutionOutput::Success(text) if text.contains("before_immediate_marker")
    ));
    suite
        .execute_scoped(
            &ToolCall {
                id: ToolCallId::new("read-before-edit").unwrap(),
                name: ToolName::new("read_file").unwrap(),
                arguments: json!({"path": path, "offset": null, "limit": null}),
            },
            &authorization,
            &cancellation,
            "direct",
            None,
            None,
        )
        .await
        .unwrap();

    suite
        .execute_scoped(
            &ToolCall {
                id: ToolCallId::new("edit-immediate").unwrap(),
                name: ToolName::new("edit").unwrap(),
                arguments: json!({
                    "path": path,
                    "old_string": "before_immediate_marker",
                    "new_string": "after_immediate_marker",
                    "replace_all": false,
                }),
            },
            &authorization,
            &cancellation,
            "direct",
            None,
            None,
        )
        .await
        .unwrap();

    assert!(matches!(
        suite
            .execute_scoped(&grep("after_immediate_marker"),&authorization,&cancellation,"direct",None,None).await
            .unwrap(),
        ToolExecutionOutput::Success(text) if text.contains("after_immediate_marker")
    ));
    let mut excluded = grep("after_immediate_marker");
    excluded.arguments["glob"] = json!("!*.rs");
    assert!(
        matches!(suite.execute_scoped(&excluded,&authorization,&cancellation,"direct",None,None).await.unwrap(), ToolExecutionOutput::Success(text) if text.starts_with("no matches"))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_suite_reads_and_edits_with_spec_errors() {
    let dir = TestDir::new();
    let ripgrep = RipgrepExecutable::from_path(dir.ripgrep()).unwrap();
    let shell =
        LocalShellSessions::new(dir.authorization(), ripgrep.clone(), PassThroughBackend).unwrap();
    let grep =
        Arc::new(search::Service::new(search::Backend::Ripgrep, ripgrep.clone(), None).unwrap());
    let suite = LocalToolSuite::new(
        shell,
        grep,
        Arc::new(crate::dir_grants::DirGrants::default()),
        dir.grant(),
    );
    let path = dir.path().join("src/main.rs");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let original = "fn main() {\n    println!(\"old\");\n}\n";
    fs::write(&path, original).unwrap();
    let cancellation = CancellationSource::new().token();
    let authorization = ToolAuthorization::Sandboxed(read_only_sandbox());

    let unread_edit = suite
        .execute_scoped(
            &ToolCall {
                id: ToolCallId::new("edit-unread").unwrap(),
                name: ToolName::new("edit").unwrap(),
                arguments: json!({
                    "path": path.clone(),
                    "old_string": "old",
                    "new_string": "new",
                    "replace_all": false
                }),
            },
            &authorization,
            &cancellation,
            "direct",
            None,
            None,
        )
        .await
        .unwrap();
    assert!(
        matches!(&unread_edit, ToolExecutionOutput::Failure(message) if message.contains("must be read again before editing")),
        "{unread_edit:?}"
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), original);

    let read = suite
        .execute_scoped(
            &ToolCall {
                id: ToolCallId::new("read").unwrap(),
                name: ToolName::new("read_file").unwrap(),
                arguments: json!({"path": path.clone(), "offset": null, "limit": null}),
            },
            &authorization,
            &cancellation,
            "direct",
            None,
            None,
        )
        .await
        .unwrap();
    assert!(matches!(read, ToolExecutionOutput::Success(text) if text.contains("println")));

    let edit = suite
        .execute_scoped(
            &ToolCall {
                id: ToolCallId::new("edit").unwrap(),
                name: ToolName::new("edit").unwrap(),
                arguments: json!({
                    "path": path.clone(),
                    "old_string": "old",
                    "new_string": "new",
                    "replace_all": false
                }),
            },
            &authorization,
            &cancellation,
            "direct",
            None,
            None,
        )
        .await
        .unwrap();
    assert!(matches!(edit, ToolExecutionOutput::Success(text) if text.contains("new")));
    assert!(fs::read_to_string(&path).unwrap().contains("new"));

    let external = "fn main() { println!(\"external\"); }\n";
    fs::write(&path, external).unwrap();
    let stale_edit = suite
        .execute_scoped(
            &ToolCall {
                id: ToolCallId::new("stale-edit").unwrap(),
                name: ToolName::new("edit").unwrap(),
                arguments: json!({
                    "path": path.clone(),
                    "old_string": "external",
                    "new_string": "overwritten",
                    "replace_all": false
                }),
            },
            &authorization,
            &cancellation,
            "direct",
            None,
            None,
        )
        .await
        .unwrap();
    assert!(
        matches!(&stale_edit, ToolExecutionOutput::Failure(message) if message.contains("must be read again before editing")),
        "{stale_edit:?}"
    );
    assert_eq!(fs::read_to_string(path).unwrap(), external);
}

fn tool_call(arguments: serde_json::Value) -> ToolCall {
    ToolCall {
        id: ToolCallId::new("call-1").unwrap(),
        name: ToolName::new("shell-command").unwrap(),
        arguments,
    }
}

static NEXT_DIR: AtomicUsize = AtomicUsize::new(0);

struct TestDir {
    path: PathBuf,
}

impl TestDir {
    fn new() -> Self {
        let sequence = NEXT_DIR.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "ash-local-tools-tests-{}-{sequence}",
            std::process::id()
        ));
        fs::create_dir_all(&path).unwrap();
        Self { path }
    }

    fn root(&self) -> Dir {
        Dir::open_local(&self.path).unwrap()
    }

    fn grant(&self) -> Grant {
        Grant::for_environment(
            self.root(),
            GrantSource::HostConfiguration,
            Permissions::new([
                Permission::ExecuteCommands,
                Permission::ReadFiles,
                Permission::WriteFiles,
                Permission::InspectRepository,
                Permission::SearchFiles,
                Permission::BrowseFiles,
                Permission::MutateRepository,
            ]),
        )
    }

    fn authorization(&self) -> Authorization {
        self.grant().authorize(Permission::ExecuteCommands).unwrap()
    }

    fn ripgrep(&self) -> PathBuf {
        let path = self.path.join("rg");
        fs::write(&path, "#!/bin/sh\nprintf '%s' \"$*\"\n").unwrap();
        use std::os::unix::fs::PermissionsExt;
        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&path, permissions).unwrap();
        path
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(self.path());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn agent_glob_uses_public_path_search_and_honors_exclusions_and_cancellation() {
    let dir = TestDir::new();
    fs::create_dir_all(dir.path().join("src")).unwrap();
    fs::write(dir.path().join("src/visible.rs"), "").unwrap();
    fs::write(dir.path().join("src/.env"), "marker").unwrap();
    // This rg fixture only echoes arguments; successful paths must come from file-search.
    let ripgrep = RipgrepExecutable::from_path(dir.ripgrep()).unwrap();
    let shell =
        LocalShellSessions::new(dir.authorization(), ripgrep.clone(), PassThroughBackend).unwrap();
    let search =
        Arc::new(search::Service::new(search::Backend::Ripgrep, ripgrep.clone(), None).unwrap());
    let suite = LocalToolSuite::new(
        shell,
        search,
        Arc::new(crate::dir_grants::DirGrants::default()),
        Grant::for_environment(
            dir.root(),
            GrantSource::HostConfiguration,
            Permissions::new([Permission::BrowseFiles]),
        ),
    );
    let call = ToolCall {
        id: ToolCallId::new("glob-public").unwrap(),
        name: ToolName::new("glob").unwrap(),
        arguments: json!({"pattern": "src/**", "path": null}),
    };
    let cancellation = CancellationSource::new();
    let authorization = ToolAuthorization::Sandboxed(read_only_sandbox());
    let review = suite
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();
    assert_eq!(review.action().kind(), &ActionKind::SystemOperation);
    assert_eq!(
        review
            .action()
            .required_capabilities()
            .iter()
            .map(|capability| capability.kind())
            .collect::<Vec<_>>(),
        vec![&CapabilityKind::FileRead]
    );
    assert_eq!(
        LocalShellPolicy::default()
            .decide_async(None, &review, &cancellation.token())
            .await
            .unwrap(),
        ExecutionDecision::RunSandboxed(read_only_sandbox())
    );
    let result = suite
        .execute_scoped(
            &call,
            &authorization,
            &cancellation.token(),
            "direct",
            None,
            None,
        )
        .await
        .unwrap();
    assert!(
        matches!(result, ToolExecutionOutput::Success(ref text)
        if text == &dir.root().canonical_path().join("src/visible.rs").display().to_string()),
        "{result:?}"
    );
    cancellation.cancel();
    assert!(matches!(
        suite
            .execute_scoped(
                &call,
                &authorization,
                &cancellation.token(),
                "direct",
                None,
                None
            )
            .await,
        Err(CoreError::Cancelled(_))
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn agent_shell_git_changes_refresh_every_connected_git_client() {
    use crate::server::AppServer;
    use ash_core::{InMemoryThreadStore, ThreadController};
    use ash_model_provider::EchoModel;
    use std::time::{Duration, Instant};
    let dir = TestDir::new();
    let service = shell_runtime(
        &dir,
        LocalShellSessions::new(
            dir.authorization(),
            RipgrepExecutable::from_path(dir.ripgrep()).unwrap(),
            PassThroughBackend,
        )
        .unwrap(),
    );
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(crate::local::ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_ephemeral_environment_state()
    .with_git_root(dir.grant().authorize(Permission::MutateRepository).unwrap())
    .await
    .unwrap();
    let mut clients = [server.connection(), server.connection()];
    for client in &mut clients {
        let response: serde_json::Value = serde_json::from_str(
            &server
                .handle_json(
                    client,
                    &json!({
                        "jsonrpc":"2.0", "id":1, "method":"initialize",
                        "params":{"clientInfo":{"name":"test","version":"1"},"capabilities":{}}
                    })
                    .to_string(),
                )
                .await,
        )
        .unwrap();
        assert!(response.get("result").is_some(), "{response}");
    }
    let execute_git = async |arguments: &[&str]| {
        let call =
            tool_call(json!({"program":"git", "arguments":arguments, "working_directory":"."}));
        let review = service
            .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
            .await
            .unwrap();
        assert_eq!(
            LocalShellPolicy::default()
                .decide_async(None, &review, &CancellationSource::new().token())
                .await
                .unwrap(),
            ExecutionDecision::RunSandboxed(shell_sandbox())
        );
        let output = service
            .execute_test_call(&call, &ToolAuthorization::Sandboxed(shell_sandbox()))
            .await
            .unwrap();
        shell_result(output);
    };
    execute_git(&["init", "-b", "main"]).await;
    let mut request_id = 2;
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        request_id += 1;
        let response: serde_json::Value = serde_json::from_str(
            &server
                .handle_json(
                    &mut clients[0],
                    &json!({
                        "jsonrpc":"2.0", "id":request_id, "method":"git/repositories", "params":{}
                    })
                    .to_string(),
                )
                .await,
        )
        .unwrap();
        if response["result"]["repositories"].as_array().unwrap().len() == 1 {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "agent init did not discover a repository"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    execute_git(&[
        "-c",
        "user.name=Ash",
        "-c",
        "user.email=ash@example.invalid",
        "commit",
        "--allow-empty",
        "-m",
        "agent commit",
    ])
    .await;
    // Initialize the observable status before the ref-only command and drain earlier notifications.
    request_id += 1;
    server
        .handle_json(
            &mut clients[0],
            &json!({"jsonrpc":"2.0","id":request_id,"method":"git/status","params":{}}).to_string(),
        )
        .await;
    for client in &mut clients {
        server.drain_notifications(client);
    }
    execute_git(&["branch", "agent-topic"]).await;
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut observed = [false, false];
    while !observed.iter().all(|value| *value) {
        for (index, client) in clients.iter_mut().enumerate() {
            observed[index] |= server.drain_notifications(client).iter().any(|raw| {
                let event: serde_json::Value = serde_json::from_str(raw).unwrap();
                event["method"] == "git/statusChanged"
            });
        }
        assert!(
            Instant::now() < deadline,
            "agent branch did not refresh every connection"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    for client in &mut clients {
        request_id += 1;
        let response: serde_json::Value = serde_json::from_str(
            &server
                .handle_json(
                    client,
                    &json!({
                        "jsonrpc":"2.0","id":request_id,"method":"git/graph","params":{"limit":10}
                    })
                    .to_string(),
                )
                .await,
        )
        .unwrap();
        assert!(
            response["result"]["references"]
                .as_array()
                .unwrap_or_else(|| panic!("Git graph request failed: {response}"))
                .iter()
                .any(|reference| reference["name"] == "agent-topic")
        );
    }
}

struct ExecutionDefaultsBackend(SandboxPolicy, Arc<AtomicUsize>);
impl SandboxBackend for ExecutionDefaultsBackend {
    fn kind(&self) -> SandboxKind {
        SandboxKind::Restricted
    }
    fn prepare(
        &self,
        command: &SandboxCommand,
        policy: SandboxPolicy,
        _: &Dir,
    ) -> Result<PreparedCommand, SandboxError> {
        assert_eq!(policy, self.0);
        self.1.fetch_add(1, Ordering::SeqCst);
        Ok(PreparedCommand::unrestricted(command))
    }
    fn prepare_scoped(
        &self,
        command: &SandboxCommand,
        policy: SandboxPolicy,
        scope: &ash_sandboxing::SandboxScope,
    ) -> Result<PreparedCommand, SandboxError> {
        self.prepare(command, policy, scope.command_dir())
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn execution_defaults_reach_shell_review_and_process_preparation() {
    let dir = TestDir::new();
    for (files, network, expected_files, expected_network) in [
        (
            ash_config::CommandFileAccess::ReadOnly,
            ash_config::CommandNetworkAccess::Denied,
            FileSystemAccess::ReadOnly,
            NetworkAccess::Denied,
        ),
        (
            ash_config::CommandFileAccess::ReadOnly,
            ash_config::CommandNetworkAccess::Allowed,
            FileSystemAccess::ReadOnly,
            NetworkAccess::Allowed,
        ),
        (
            ash_config::CommandFileAccess::DirectoryWrite,
            ash_config::CommandNetworkAccess::Allowed,
            FileSystemAccess::DirectoryWrite,
            NetworkAccess::Allowed,
        ),
    ] {
        let mut config = LocalToolConfig::default();
        config.execution.command_file_access = files;
        config.execution.command_network_access = network;
        let snapshot = config.snapshot().unwrap();
        let policy = configured_shell_policy(&snapshot, config.execution);
        assert_eq!(policy.file_system(), expected_files);
        assert_eq!(policy.network(), expected_network);
        let prepared = Arc::new(AtomicUsize::new(0));
        let service = shell_runtime(
            &dir,
            LocalShellSessions::new_with_action_policy_revision(
                dir.authorization(),
                RipgrepExecutable::from_path(dir.ripgrep()).unwrap(),
                ExecutionDefaultsBackend(policy, Arc::clone(&prepared)),
                local_policy_revision(),
                policy,
                Arc::default(),
            )
            .unwrap(),
        );
        let call = tool_call(
            json!({"program":"/bin/sh","arguments":["-c","printf defaults"],"working_directory":"."}),
        );
        let review = service
            .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
            .await
            .unwrap();
        let decision = LocalShellPolicy {
            exec_policy: snapshot,
            action_policy_revision: local_policy_revision(),
        }
        .decide_async(None, &review, &CancellationSource::new().token())
        .await
        .unwrap();
        assert_eq!(decision, ExecutionDecision::RunSandboxed(policy));
        let output = service
            .execute_test_call(&call, &ToolAuthorization::Sandboxed(policy))
            .await
            .unwrap();
        assert_eq!(shell_result(output)["stdout"], "defaults");
        assert_eq!(prepared.load(Ordering::SeqCst), 1);
    }
}

#[path = "tool_composition/pdf_integration_tests.rs"]
mod pdf_integration;
