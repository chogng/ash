use super::*;
use ash_async_utils::CancellationSource;
use ash_protocol::CommandId;
use ash_protocol::TurnId;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;

#[derive(Default)]
struct WorkspaceSource(AtomicUsize);

#[async_trait::async_trait]
impl ContextSource for WorkspaceSource {
    async fn collect(
        &self,
        _: &ContextSourceRequest<'_>,
        _: &CancellationToken,
    ) -> Result<Vec<ContextEvidence>, CoreError> {
        self.0.fetch_add(1, Ordering::Relaxed);
        Ok(Vec::new())
    }
}

#[tokio::test]
async fn workspace_retrieval_follows_the_persisted_session_owner() {
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        ash_core::InMemoryThreadStore::default(),
    )));
    let workspace = Arc::new(WorkspaceSource::default());
    let router = SessionExecutionRouter::new(&threads);
    assert!(matches!(
        router
            .allows_workspace(&SessionId::new("unknown-session").unwrap())
            .await,
        Err(CoreError::NotFound(_))
    ));
    let source = router.workspace_evidence(workspace.clone());
    let turn_id = TurnId::new("turn").unwrap();
    let cancellation = CancellationSource::new();
    let workspace_target = || {
        Some(SessionExecutionTarget::Local {
            root: std::env::temp_dir(),
        })
    };
    for (title, access, target, expected_calls) in [
        ("unbound-profile", SessionAccess::Profile, None, 0),
        (
            "bound-profile",
            SessionAccess::Profile,
            workspace_target(),
            1,
        ),
        (
            "bound-workspace",
            SessionAccess::Workspace,
            workspace_target(),
            2,
        ),
        ("host-workspace", SessionAccess::Workspace, None, 3),
    ] {
        let root = threads
            .start_thread(
                &ash_core::NoThreadWorktreeBinder,
                core_api::StartThreadRequest {
                    access,
                    agent_id: None,
                    agent: None,
                    command_id: CommandId::new(title).unwrap(),
                    title: title.into(),
                    branch_name: None,
                    worktree_start: None,
                    execution_target: target,
                },
            )
            .await
            .unwrap();
        let branch = threads
            .create_branch(
                &ash_core::NoThreadWorktreeBinder,
                core_api::CreateBranchRequest {
                    agent_id: None,
                    command_id: CommandId::new(format!("{title}-branch")).unwrap(),
                    session_id: root.session_id,
                    title: format!("{title} branch"),
                },
            )
            .await
            .unwrap();
        source
            .collect(
                &ContextSourceRequest {
                    session_id: &branch.session_id,
                    thread_id: &branch.thread_id,
                    turn_id: &turn_id,
                    query: "source lookup",
                },
                &cancellation.token(),
            )
            .await
            .unwrap();
        assert_eq!(workspace.0.load(Ordering::Relaxed), expected_calls);
    }
}

#[test]
fn creation_and_approval_share_session_defaults() {
    let chat = SessionExecutionRoute::new(SessionAccess::Profile, None);
    assert_eq!(
        chat.approval_mode(None, || Ok(ApprovalMode::Auto)).unwrap(),
        ApprovalMode::Manual
    );
    assert_eq!(
        chat.approval_mode(Some(ApprovalMode::Auto), || unreachable!())
            .unwrap(),
        ApprovalMode::Auto
    );
    assert_eq!(
        SessionExecutionRoute::admit_creation(None, None).unwrap(),
        None
    );
    let code = SessionExecutionRoute::new(SessionAccess::Workspace, None);
    assert_eq!(
        code.approval_mode(None, || Ok(ApprovalMode::Auto)).unwrap(),
        ApprovalMode::Auto
    );
}

#[tokio::test]
async fn explicit_directory_binding_enables_and_clears_workspace_for_a_chat() {
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        ash_core::InMemoryThreadStore::default(),
    )));
    let chat = threads
        .start_thread(
            &ash_core::NoThreadWorktreeBinder,
            core_api::StartThreadRequest {
                access: SessionAccess::Profile,
                agent_id: None,
                agent: None,
                command_id: CommandId::new("chat-directory-toggle").unwrap(),
                title: "Chat".into(),
                branch_name: None,
                worktree_start: None,
                execution_target: None,
            },
        )
        .await
        .unwrap();
    let router = SessionExecutionRouter::new(&threads);
    assert!(!router.allows_workspace(&chat.session_id).await.unwrap());
    threads
        .change_session_directory(
            &chat.session_id,
            Some(&std::env::temp_dir()),
            CommandId::new("enable-workspace").unwrap(),
            |_, _| async { Ok(()) },
            |_, _| async { Ok(()) },
        )
        .await
        .unwrap();
    assert!(router.allows_workspace(&chat.session_id).await.unwrap());
    threads
        .change_session_directory(
            &chat.session_id,
            None,
            CommandId::new("disable-workspace").unwrap(),
            |_, _| async { Ok(()) },
            |_, _| async { Ok(()) },
        )
        .await
        .unwrap();
    assert!(!router.allows_workspace(&chat.session_id).await.unwrap());
    let saved = threads.read_thread(&chat.thread_id).await.unwrap();
    assert_eq!(saved.session_id, chat.session_id);
    assert_eq!(saved.access, SessionAccess::Profile);
    assert_eq!(saved.title, chat.title);
}
