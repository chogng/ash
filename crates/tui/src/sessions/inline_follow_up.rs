use super::ActiveConversation;
use crate::thread::ThreadRequestScope;
use crate::thread::composer::ChatSubmission;
use crate::thread::materialize_submission;
use ash_app_server_client::AppServerClient;
use ash_app_server_client::JsonRpcTransport;
use ash_app_server_protocol::protocol::session::InlineQuestionParams;
use ash_app_server_protocol::protocol::session::SessionReadParams;
use ash_app_server_protocol::protocol::session::SessionRequest;
use ash_app_server_protocol::protocol::session::SessionRequestParams;
use ash_app_server_protocol::protocol::session::SessionThreadReadParams;
use ash_app_server_protocol::protocol::session::SessionThreadReadResult;
use ash_app_server_protocol::protocol::session::ThreadSnapshotHistory;
use ash_protocol::ApprovalMode;
use ash_protocol::SessionThread;
use ash_protocol::ThreadId;
use ash_protocol::ThreadItem;
use ash_protocol::Turn;
use ash_protocol::TurnId;
use ash_protocol::TurnStatus;
use std::collections::BTreeSet;

/// The visible part of one isolated question, attached to a Turn in the source transcript.
pub(crate) struct InlineFollowUpTurn {
    pub(crate) thread_id: ThreadId,
    pub(crate) source_turn_id: TurnId,
    pub(crate) turn_id: TurnId,
    pub(crate) question: String,
    pub(crate) reply: Option<String>,
    pub(crate) status: TurnStatus,
}

pub(super) async fn submit<T: JsonRpcTransport>(
    client: &mut AppServerClient<T>,
    source: &ActiveConversation,
    source_turn_id: Option<TurnId>,
    submission: ChatSubmission,
    approval_mode: ApprovalMode,
) -> Result<(), String> {
    let source_turn_id = source
        .side_chat_source_turn(client, source_turn_id)
        .await
        .map_err(|error| error.to_string())?;
    let command_id = submission.command_id.clone();
    let input = materialize_submission(client, submission)
        .await
        .map_err(|error| error.to_string())?;
    let result = client
        .request_session(SessionRequestParams {
            command_id,
            session_id: source.session_id().clone(),
            request: SessionRequest::AskInline(InlineQuestionParams {
                parent_thread_id: source.thread_id().clone(),
                source_turn_id,
                follow_up_thread_id: None,
                selection: None,
                approval_mode: Some(approval_mode),
                model: None,
                model_routing: None,
                reasoning_effort: None,
                input,
            }),
        })
        .await
        .and_then(super::active::expect_thread_result)
        .map_err(|error| error.to_string())?;
    if &result.session.session_id != source.session_id() {
        return Err("The follow-up returned a different session.".into());
    }
    Ok(())
}

pub(crate) async fn read<T: JsonRpcTransport>(
    client: &mut AppServerClient<T>,
    scope: &ThreadRequestScope,
) -> Result<Vec<InlineFollowUpTurn>, String> {
    let mut follow_ups = Vec::new();
    for summary in list(client, scope).await? {
        let Some((_, source_turn_id)) = summary
            .origin
            .as_ref()
            .and_then(|origin| origin.inline_follow_up_source())
        else {
            continue;
        };
        for turn in read_turns(client, scope, &summary, source_turn_id).await? {
            let question = turn.items.iter().find_map(|item| match item {
                ThreadItem::UserMessage { text, .. } => {
                    Some(text.strip_prefix("/ask ").unwrap_or(text).to_owned())
                }
                _ => None,
            });
            let Some(question) = question else {
                continue;
            };
            let answer = turn
                .items
                .iter()
                .filter_map(|item| match item {
                    ThreadItem::AgentMessage { text, .. } => Some(text.as_str()),
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join("\n\n");
            let reply = turn
                .error
                .as_ref()
                .map(crate::thread::present_turn_error)
                .or_else(|| (!answer.is_empty()).then_some(answer));
            follow_ups.push(InlineFollowUpTurn {
                thread_id: summary.thread_id.clone(),
                source_turn_id: source_turn_id.clone(),
                turn_id: turn.turn_id,
                question,
                reply,
                status: turn.status,
            });
        }
    }
    Ok(follow_ups)
}

async fn read_turns<T: JsonRpcTransport>(
    client: &mut AppServerClient<T>,
    scope: &ThreadRequestScope,
    summary: &SessionThread,
    source_turn_id: &TurnId,
) -> Result<Vec<Turn>, String> {
    const TURN_LIMIT: u32 = 50;
    let mut history = ThreadSnapshotHistory::Latest {
        turn_limit: TURN_LIMIT,
        preview_tool_results: Some(true),
    };
    let mut seen = BTreeSet::new();
    let mut pages = Vec::new();
    loop {
        let read = read_thread(client, scope, summary, Some(history)).await?;
        let mut turns = read.thread.turns;
        if let Some(source_index) = turns
            .iter()
            .position(|turn| &turn.turn_id == source_turn_id)
        {
            pages.push(turns.split_off(source_index + 1));
            break;
        }
        pages.push(turns);
        let Some(boundary) = read.history.filter(|history| history.has_older_turns) else {
            break;
        };
        let turn_id = boundary
            .oldest_turn_id
            .filter(|id| seen.insert(id.clone()))
            .ok_or("The follow-up history cursor did not advance.")?;
        history = ThreadSnapshotHistory::Before {
            turn_id,
            turn_limit: TURN_LIMIT,
            preview_tool_results: Some(true),
        };
    }
    Ok(pages.into_iter().rev().flatten().collect())
}

async fn list<T: JsonRpcTransport>(
    client: &mut AppServerClient<T>,
    scope: &ThreadRequestScope,
) -> Result<Vec<SessionThread>, String> {
    let session = client
        .read_session(SessionReadParams {
            session_id: scope.session_id().clone(),
        })
        .await
        .map_err(|error| error.to_string())?
        .session;
    if &session.session_id != scope.session_id() {
        return Err("The follow-up catalog returned a different session.".into());
    }
    let mut threads = session
        .threads
        .into_iter()
        .filter(|thread| {
            thread
                .origin
                .as_ref()
                .and_then(|origin| origin.inline_follow_up_source())
                .is_some_and(|(parent, _)| parent == scope.thread_id())
        })
        .collect::<Vec<_>>();
    threads.sort_by_key(|thread| thread.created_at_unix_ms);
    Ok(threads)
}

async fn read_thread<T: JsonRpcTransport>(
    client: &mut AppServerClient<T>,
    scope: &ThreadRequestScope,
    summary: &SessionThread,
    history: Option<ThreadSnapshotHistory>,
) -> Result<SessionThreadReadResult, String> {
    let read = client
        .read_session_thread(SessionThreadReadParams {
            session_id: scope.session_id().clone(),
            thread_id: summary.thread_id.clone(),
            history,
        })
        .await
        .map_err(|error| error.to_string())?;
    let thread = &read.thread;
    if thread.thread_id != summary.thread_id
        || &thread.session_id != scope.session_id()
        || Some(&thread.origin) != summary.origin.as_ref()
    {
        return Err("The follow-up has changed. Reopen the source session and try again.".into());
    }
    Ok(read)
}
