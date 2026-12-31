use super::*;
use app_tools::AppToolContext;
use app_tools::AppToolOperation;
use ash_async_utils::CancellationSource;
use ash_protocol::AgentId;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_protocol::ThreadOrigin;
use ash_protocol::ToolCallId;
use ash_protocol::TurnId;

fn cell(row: u32, column: u32) -> ArtifactSheetEdit {
    ArtifactSheetEdit::Cells {
        row,
        column,
        rows: vec![vec![String::from("value")]],
    }
}

#[test]
fn worksheet_batches_respect_intermediate_dimensions_and_deletions() {
    use ArtifactSheetEdit::DeleteColumns;
    use ArtifactSheetEdit::DeleteRows;
    assert!(validate_creation(&[]).is_err());
    assert!(validate_creation(&[vec![String::new()], vec![]]).is_err());
    assert!(validate_edits(&[cell(512, 512)]).is_ok());
    assert!(validate_edits(&[cell(513, 1), cell(1, 512)]).is_err());
    assert!(validate_edits(&[cell(513, 1), DeleteRows { row: 1, count: 1 }, cell(1, 512)]).is_ok());
    assert!(validate_edits(&[cell(1, 512), DeleteRows { row: 1, count: 512 }]).is_err());
    assert!(
        validate_edits(&[DeleteColumns {
            column: 1,
            count: 0
        }])
        .is_err()
    );
    assert!(
        validate_edits(&[DeleteColumns {
            column: u32::MAX,
            count: 2
        }])
        .is_err()
    );
    assert!(validate_edits(&[cell(1, 0)]).is_err());
    assert!(validate_edits(&[cell(u32::MAX, u32::MAX)]).is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn impossible_sheet_batch_fails_before_requesting_a_window() {
    let server = crate::tests::server().await;
    let context = AppToolContext {
        session_id: SessionId::new("sheet").unwrap(),
        thread_id: ThreadId::new("sheet").unwrap(),
        turn_id: TurnId::new("sheet-turn").unwrap(),
        call_id: ToolCallId::new("sheet-edit").unwrap(),
    };
    server
        .threads()
        .create_thread(ash_core::CreateThreadRequest {
            agent_id: AgentId::new("sheet-agent").unwrap(),
            origin: ThreadOrigin::Root,
            agent: None,
            session_id: context.session_id.clone(),
            thread_id: context.thread_id.clone(),
            title: "Sheet edits".into(),
            execution_target: None,
        })
        .await
        .unwrap();
    let result = server
        .app_tools_processor()
        .execute_app_tool(
            AppToolOperation::EditBoundSheet {
                revision: "0".repeat(64),
                edits: vec![cell(1, 1024), cell(257, 1)],
            },
            &context,
            &CancellationSource::new().token(),
        )
        .await;
    assert!(matches!(result, Err(CoreError::InvalidInput(message)) if message.contains("262144")));
}
