use super::*;

#[test]
#[cfg(windows)]
fn approved_windows_command_with_multiple_writable_roots_keeps_scoped_authority() {
    let first = tempfile::tempdir().unwrap();
    let second = tempfile::tempdir().unwrap();
    let grant = |path: &Path| {
        ash_file_access::Grant::for_environment(
            Dir::open_local(path).unwrap(),
            ash_file_access::GrantSource::HostConfiguration,
            ash_file_access::Permissions::new([
                DirPermission::WriteFiles,
                DirPermission::ExecuteCommands,
            ]),
        )
    };
    let first_grant = grant(first.path());
    let second_grant = grant(second.path());
    let command = first_grant
        .authorize(DirPermission::ExecuteCommands)
        .unwrap();
    let first_write = first_grant.authorize(DirPermission::WriteFiles).unwrap();
    let second_write = second_grant.authorize(DirPermission::WriteFiles).unwrap();
    let approval = ToolAuthorization::UnsandboxedGrant {
        grant_id: ash_action_policy::GrantId::new("multiple-writable-roots"),
    };
    let single = local_sandbox_scope(&command, std::slice::from_ref(&first_write), None).unwrap();
    assert_eq!(
        local_command_authority(&approval, shell_sandbox(), Some(&single)).unwrap(),
        CommandExecutionAuthority::Unrestricted,
    );
    let scope = local_sandbox_scope(&command, &[first_write, second_write], None).unwrap();
    let CommandExecutionAuthority::Sandboxed(policy) =
        local_command_authority(&approval, shell_sandbox(), Some(&scope)).unwrap()
    else {
        panic!("multiple roots must retain scoped execution");
    };
    assert_eq!(policy.file_system(), FileSystemAccess::DirectoryWrite);
    assert_eq!(
        policy.file_system_isolation(),
        ash_sandboxing::FileSystemIsolation::WindowsAccount
    );
    let filesystem = scope.resolve_filesystem(policy.file_system()).unwrap();
    for grant in [&first_grant, &second_grant] {
        let root = grant.dir().canonical_path();
        assert!(filesystem.allows_write(&root.join("note")));
    }
}

#[test]
#[cfg(windows)]
fn approved_command_with_protected_metadata_uses_scoped_windows_authority() {
    let temporary = tempfile::tempdir().unwrap();
    std::fs::create_dir(temporary.path().join(".git")).unwrap();
    let grant = ash_file_access::Grant::for_environment(
        Dir::open_local(temporary.path()).unwrap(),
        ash_file_access::GrantSource::HostConfiguration,
        ash_file_access::Permissions::new([
            DirPermission::ReadFiles,
            DirPermission::WriteFiles,
            DirPermission::ExecuteCommands,
        ]),
    );
    let authorization = grant.authorize(DirPermission::ExecuteCommands).unwrap();
    let files = grant.authorize(DirPermission::WriteFiles).unwrap();
    let full = SandboxPolicy::new(FileSystemAccess::FullAccess, NetworkAccess::Allowed)
        .with_host_acl_changes(local_acl_changes())
        .with_file_system_isolation(local_isolation());
    for ceiling in [None, Some(full)] {
        let scope =
            local_sandbox_scope(&authorization, std::slice::from_ref(&files), ceiling).unwrap();
        for approval in [
            ToolAuthorization::UnsandboxedGrant {
                grant_id: ash_action_policy::GrantId::new("protected-metadata"),
            },
            ToolAuthorization::Sandboxed(full),
        ] {
            let CommandExecutionAuthority::Sandboxed(policy) =
                local_command_authority(&approval, shell_sandbox(), Some(&scope)).unwrap()
            else {
                panic!("repository metadata must retain scoped execution");
            };
            assert_eq!(policy.file_system(), FileSystemAccess::DirectoryWrite);
            assert_eq!(
                policy.file_system_isolation(),
                ash_sandboxing::FileSystemIsolation::WindowsAccount
            );
            let filesystem = scope.resolve_filesystem(policy.file_system()).unwrap();
            let root = grant.dir().canonical_path();
            assert!(filesystem.allows_write(&root.join("note")));
            assert!(!filesystem.allows_write(&root.join(".git/config")));
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sandbox_managed_ceilings_survive_approval_at_the_executor_boundary() {
    let directory = tempfile::tempdir().unwrap();
    let dir = Dir::open_local(directory.path()).unwrap();
    let grant = ash_file_access::Grant::for_environment(
        dir,
        ash_file_access::GrantSource::HostConfiguration,
        ash_file_access::Permissions::new([
            DirPermission::ReadFiles,
            DirPermission::WriteFiles,
            DirPermission::ExecuteCommands,
        ]),
    );
    for selected_profile in [None, Some(":fullAccess")] {
        let mut config = ResolvedConfig::default();
        config.execution.command_file_access = ash_config::CommandFileAccess::DirectoryWrite;
        config.execution.command_network_access = ash_config::CommandNetworkAccess::Allowed;
        config.permissions.default_profile = selected_profile.map(str::to_owned);
        let mut config = LocalToolConfig::from_resolved(&config);
        config.requirements = Ok(ash_config::ManagedPermissions {
            source: PathBuf::from("managed-permissions-fixture"),
            values: ash_config::PermissionRequirements {
                maximum_file_system: Some(ash_protocol::SandboxMode::ReadOnly),
                maximum_network: Some(ash_config::CommandNetworkAccess::Denied),
                host_read: Some(ash_config::HostReadAccess::GrantedRoots),
                ..Default::default()
            },
        });
        let grep = Arc::new(
            search::Service::new(
                search::Backend::Ripgrep,
                RipgrepExecutable::from_path(std::env::current_exe().unwrap()).unwrap(),
                None,
            )
            .unwrap(),
        );
        let threads = Arc::new(ash_core::ThreadController::with_store(Arc::new(
            ash_core::InMemoryThreadStore::default(),
        )));
        crate::tests::create_policy_probe_thread(&threads).await;
        let composition = compose_local_tools_with_config(
            grant.clone(),
            &config,
            Arc::new(DirGrants::default()),
            grep,
            None,
            threads,
            Arc::default(),
        )
        .unwrap();
        let shell = &composition.executors[0];
        let command = shell.executor.definition();
        let session = composition
            .suite
            .definitions()
            .into_iter()
            .find(|definition| definition.name.as_str() == "shell-session")
            .unwrap();
        for description in [command.description(), session.description.as_str()] {
            assert!(description.contains("Filesystem access is read-only."));
            assert!(description.contains("Network access is blocked."));
        }
        crate::tool_composition::executor::assert_managed_sandbox_execution(
            command,
            Arc::clone(&shell.reviewer),
        )
        .await;
    }
}

#[test]
fn sandbox_configuration_resolves_profiles_and_mandatory_ceilings() {
    let mut config = ResolvedConfig::default();
    config.execution.command_file_access = ash_config::CommandFileAccess::DirectoryWrite;
    config.execution.command_network_access = ash_config::CommandNetworkAccess::Allowed;
    config.permissions.default_profile = Some(":readOnly".into());
    let mut tools = LocalToolConfig::from_resolved(&config);
    tools.requirements = Ok(ash_config::ManagedPermissions {
        source: std::path::PathBuf::from("managed-permissions-fixture"),
        values: ash_config::PermissionRequirements::default(),
    });
    let (profile, policy) = tools.sandbox_configuration().unwrap();
    assert_eq!(profile.name, ":readOnly");
    assert_eq!(policy.file_system(), FileSystemAccess::ReadOnly);
    assert_eq!(policy.network(), NetworkAccess::Denied);
    tools.permissions.default_profile = None;
    let (_, policy) = tools.sandbox_configuration().unwrap();
    assert_eq!(policy.file_system(), FileSystemAccess::DirectoryWrite);
    assert_eq!(policy.network(), NetworkAccess::Allowed);
    let requirements = &mut tools.requirements.as_mut().unwrap().values;
    requirements.maximum_file_system = Some(ash_protocol::SandboxMode::ReadOnly);
    requirements.maximum_network = Some(ash_config::CommandNetworkAccess::Denied);
    let (profile, policy) = tools.sandbox_configuration().unwrap();
    assert_eq!(profile.file_system, ash_protocol::SandboxMode::ReadOnly);
    assert_eq!(policy.file_system(), FileSystemAccess::ReadOnly);
    assert_eq!(policy.network(), NetworkAccess::Denied);
}

#[test]
fn network_rules_select_managed_execution_without_broadening_the_default_policy() {
    let mut config = LocalToolConfig::default();
    config.execution.command_network_access = ash_config::CommandNetworkAccess::Allowed;
    let initial = configured_shell_policy(&config.snapshot().unwrap(), config.execution);
    assert_eq!(initial.file_system(), FileSystemAccess::DirectoryWrite);
    assert_eq!(initial.network(), NetworkAccess::Allowed);
    #[cfg(windows)]
    {
        assert_eq!(
            initial.file_system_isolation(),
            ash_sandboxing::FileSystemIsolation::WindowsAccount
        );
        assert_eq!(
            initial.host_acl_changes(),
            ash_sandboxing::HostAclChanges::ScopedWithTraversal
        );
    }
    #[cfg(not(windows))]
    assert_eq!(
        initial.file_system_isolation(),
        ash_sandboxing::FileSystemIsolation::Strict
    );
    config.user.rules.push(ExecPolicyRule::new(
        ExecPolicyRuleId::new("network"),
        ExecPolicySelector::all([
            ExecPolicySelector::source(Some("built_in_tool".into()), Some("shell-command".into())),
            ExecPolicySelector::Network {
                protocol: Some("https".into()),
                host: ash_execpolicy::HostMatcher::exact("example.com"),
                port: Some(443),
            },
        ]),
        ExecPolicyEffect::RequireApproval,
    ));
    let snapshot = config.snapshot().unwrap();
    assert_eq!(
        configured_shell_policy(&snapshot, config.execution),
        SandboxPolicy::new(FileSystemAccess::DirectoryWrite, NetworkAccess::Managed)
            .with_host_acl_changes(local_acl_changes())
            .with_file_system_isolation(local_isolation())
    );
    assert!(matches!(snapshot.default(), ExecPolicyDefault::Deny(_)));
}
