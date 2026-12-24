use super::ActiveConversation;
use super::Command;
use super::Conversation;
use super::ConversationChange;
use super::archive;
use crate::thread::ThreadRequestScope;
use crate::thread::ThreadSubscription;
use crate::thread::ThreadSwitch;
use crate::thread::TurnStartCompletion;
use crate::thread::composer::ChatSubmission;
use crate::thread::start_turn_and_read;
use ash_app_server_client::AppServerRequestHandle;
use ash_app_server_client::ClientError;
use ash_app_server_protocol::protocol::session::SessionThreadReadParams;
use ash_app_server_protocol::protocol::session::SessionThreadReadResult;
use ash_protocol::ApprovalMode;
use ash_protocol::Session;
use ash_protocol::SessionId;
use ash_protocol::SideChatPresentation;
use ash_protocol::ThreadId;
use ash_protocol::TurnId;
use std::path::Path;

pub(crate) struct ConversationCompletion {
    pub(crate) conversation: ActiveConversation,
    pub(crate) change: ConversationChange,
    pub(crate) subscription: ThreadSubscription,
    pub(crate) switch: ThreadSwitch,
}

pub(crate) struct ManagerSessionCompletion {
    pub(crate) conversation: ConversationCompletion,
    pub(crate) turn: TurnStartCompletion,
}

/// Result of one asynchronous Session or active-conversation operation.
pub(crate) enum SessionCompletion {
    Forked {
        command: String,
        result: Result<ForkCompletion, String>,
    },
    Preview {
        generation: u64,
        result: Result<SessionThreadReadResult, String>,
    },
    Catalog(Result<Vec<Session>, String>),
    Changed {
        command: String,
        result: Result<ConversationCompletion, String>,
    },
    ThreadChanged(Result<ConversationCompletion, String>),
    InlineQuestionSubmitted {
        scope: ThreadRequestScope,
        result: Result<(), String>,
    },
    ManagerCreated(Result<ManagerSessionCompletion, String>),
}

pub(crate) enum CommandRequest {
    SideChat {
        source_turn_id: Option<TurnId>,
        submission: ChatSubmission,
        approval_mode: ApprovalMode,
        presentation: SideChatPresentation,
    },
    Fork {
        prompt: String,
        approval_mode: ApprovalMode,
    },
    Preview {
        generation: u64,
        params: SessionThreadReadParams,
    },
    Restore {
        session_id: SessionId,
    },
    RestoreAndOpen {
        session_id: SessionId,
    },
    Delete {
        session_id: SessionId,
    },

    Resume {
        session_id: String,
        preferred_thread_id: Option<ThreadId>,
    },
    Archive {
        session_ids: Vec<SessionId>,
    },
    CreateAndEnter {
        submission: ChatSubmission,
        approval_mode: ApprovalMode,
    },
    SwitchThread {
        thread_id: ThreadId,
    },
}

impl Command {
    pub(crate) fn command_line(&self) -> Option<String> {
        match self {
            Self::Fork { prompt, .. } => Some(fork_command(prompt)),
            Self::Resume { session_id, .. } => Some(format!("/resume {session_id}")),
            Self::SideChat { .. }
            | Self::Preview { .. }
            | Self::Restore { .. }
            | Self::RestoreAndOpen { .. }
            | Self::Delete { .. }
            | Self::Archive { .. }
            | Self::CreateAndEnter { .. }
            | Self::SwitchThread { .. } => None,
        }
    }
}

impl CommandRequest {
    pub(crate) const fn name(&self) -> &'static str {
        match self {
            Self::SideChat { .. } => "ash-tui-side-chat",
            Self::Fork { .. } => "ash-tui-fork-session",
            Self::Preview { .. } => "ash-tui-preview-session",
            Self::Restore { .. } => "ash-tui-restore-session",
            Self::RestoreAndOpen { .. } => "ash-tui-restore-and-open-session",
            Self::Delete { .. } => "ash-tui-delete-session",
            Self::Resume { .. } => "ash-tui-resume-session",
            Self::Archive { .. } => "ash-tui-archive-sessions",
            Self::CreateAndEnter { .. } => "ash-tui-create-manager-session",
            Self::SwitchThread { .. } => "ash-tui-switch-thread",
        }
    }

    pub(crate) async fn execute(
        self,
        mut client: AppServerRequestHandle,
        current: Option<Conversation>,
        root: &Path,
    ) -> SessionCompletion {
        match self {
            Self::SideChat {
                source_turn_id,
                submission,
                approval_mode,
                presentation,
            } => {
                if presentation == SideChatPresentation::Inline
                    && let Some(current) = &current
                {
                    let source = &current.conversation;
                    let scope = ThreadRequestScope::new(
                        source.session_id(),
                        source.thread_id(),
                        source.thread_sequence(),
                    );
                    let result = super::inline_follow_up::submit(
                        &mut client,
                        source,
                        source_turn_id,
                        submission,
                        approval_mode,
                    )
                    .await;
                    return SessionCompletion::InlineQuestionSubmitted { scope, result };
                }
                let result = async {
                    let current = current.ok_or_else(|| {
                        "Send a message in this session before starting a side chat.".to_owned()
                    })?;
                    let title = submission
                        .display_text
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ");
                    let source_turn_id = current
                        .conversation
                        .side_chat_source_turn(&mut client, source_turn_id)
                        .await
                        .map_err(|error| error.to_string())?;
                    let branch = current
                        .conversation
                        .create_side_chat(
                            &mut client,
                            source_turn_id,
                            title.chars().take(100).collect(),
                            presentation,
                        )
                        .await
                        .map_err(|error| error.to_string())?;
                    crate::thread::submit_side_question(
                        &mut client,
                        ThreadRequestScope::new(
                            branch.session_id(),
                            branch.thread_id(),
                            branch.thread_sequence(),
                        ),
                        submission,
                        approval_mode,
                    )
                    .await
                    .map_err(|error| error.to_string())?;
                    finish_conversation_request(
                        &mut client,
                        branch,
                        Some(current.subscription),
                        ConversationChange {
                            notice: "Opened a side chat.".into(),
                            transcript: super::ConversationTranscript::Replace,
                        },
                    )
                    .await
                }
                .await;
                SessionCompletion::ThreadChanged(result)
            }
            Self::Fork {
                prompt,
                approval_mode,
            } => SessionCompletion::Forked {
                command: fork_command(&prompt),
                result: match current.ok_or_else(|| "No active session".to_owned()) {
                    Ok(current) => {
                        fork_session(&mut client, &current.conversation, &prompt, approval_mode)
                            .await
                    }
                    Err(error) => Err(error),
                },
            },
            Self::Preview { generation, params } => SessionCompletion::Preview {
                generation,
                result: client
                    .read_session_thread(params)
                    .await
                    .map_err(|error| error.to_string()),
            },
            Self::Restore { session_id } => SessionCompletion::Catalog(
                super::restore(&mut client, session_id)
                    .await
                    .map_err(|error| error.to_string()),
            ),
            Self::RestoreAndOpen { session_id } => {
                let command = format!("/resume {session_id}");
                let result = match ActiveConversation::restore_and_open(&mut client, session_id)
                    .await
                    .map_err(|error| error.to_string())
                {
                    Ok(conversation) => finish_resume(&mut client, current, conversation).await,
                    Err(error) => Err(error),
                };
                SessionCompletion::Changed { command, result }
            }
            Self::Delete { session_id } => SessionCompletion::Catalog(
                super::delete(&mut client, session_id)
                    .await
                    .map_err(|error| error.to_string()),
            ),
            Self::Resume {
                session_id,
                preferred_thread_id,
            } => {
                let command = format!("/resume {session_id}");
                let result = match ActiveConversation::open(
                    &mut client,
                    &session_id,
                    preferred_thread_id.as_ref(),
                )
                .await
                .map_err(|error| error.to_string())
                {
                    Ok(conversation) => finish_resume(&mut client, current, conversation).await,
                    Err(error) => Err(error),
                };
                SessionCompletion::Changed { command, result }
            }
            Self::Archive { session_ids } => SessionCompletion::Catalog(
                archive(&mut client, session_ids)
                    .await
                    .map_err(|error| error.to_string()),
            ),
            Self::CreateAndEnter {
                submission,
                approval_mode,
            } => SessionCompletion::ManagerCreated(
                create_manager_session_and_start(
                    client,
                    current.map(|c| c.subscription),
                    submission,
                    approval_mode,
                    root,
                )
                .await,
            ),
            Self::SwitchThread { thread_id } => {
                let result = async {
                    let mut current = current.ok_or_else(|| "No active session".to_owned())?;
                    let change = current
                        .conversation
                        .select_thread(&mut client, thread_id)
                        .await
                        .map_err(|error| error.to_string())?;
                    finish_conversation_request(
                        &mut client,
                        current.conversation,
                        Some(current.subscription),
                        change,
                    )
                    .await
                }
                .await;
                SessionCompletion::ThreadChanged(result)
            }
        }
    }
}

pub(crate) fn prepare_command(approval_mode: ApprovalMode, command: Command) -> CommandRequest {
    match command {
        Command::SideChat {
            source_turn_id,
            submission,
            presentation,
            ..
        } => CommandRequest::SideChat {
            source_turn_id,
            submission,
            approval_mode,
            presentation,
        },
        Command::Fork { prompt } => CommandRequest::Fork {
            prompt,
            approval_mode,
        },
        Command::Preview { generation, params } => CommandRequest::Preview { generation, params },
        Command::Restore { session_id } => CommandRequest::Restore { session_id },
        Command::RestoreAndOpen { session_id } => CommandRequest::RestoreAndOpen { session_id },
        Command::Delete { session_id } => CommandRequest::Delete { session_id },
        Command::Resume {
            session_id,
            preferred_thread_id,
        } => CommandRequest::Resume {
            session_id,
            preferred_thread_id,
        },
        Command::Archive { session_ids } => CommandRequest::Archive { session_ids },
        Command::CreateAndEnter { submission } => CommandRequest::CreateAndEnter {
            submission,
            approval_mode,
        },
        Command::SwitchThread { thread_id } => CommandRequest::SwitchThread { thread_id },
    }
}

async fn finish_resume(
    client: &mut AppServerRequestHandle,
    current: Option<Conversation>,
    conversation: ActiveConversation,
) -> Result<ConversationCompletion, String> {
    let change = ConversationChange {
        notice: format!(
            "Resumed session {} on thread {}.",
            conversation.session_id(),
            conversation.thread_id()
        ),
        transcript: super::ConversationTranscript::Replace,
    };
    finish_conversation_request(
        client,
        conversation,
        current.map(|value| value.subscription),
        change,
    )
    .await
}

pub(crate) async fn finish_conversation_request(
    client: &mut AppServerRequestHandle,
    conversation: ActiveConversation,
    subscription: Option<ThreadSubscription>,
    change: ConversationChange,
) -> Result<ConversationCompletion, String> {
    let (subscription, switch) = match subscription {
        Some(mut subscription) => {
            let switch = subscription
                .switch(client, conversation.session_id(), conversation.thread_id())
                .await
                .map_err(subscription_error)?;
            (subscription, switch)
        }
        None => {
            let (subscription, snapshot, transcript) = ThreadSubscription::start(
                client,
                conversation.session_id(),
                conversation.thread_id(),
            )
            .await
            .map_err(subscription_error)?;
            (
                subscription,
                ThreadSwitch::Complete {
                    snapshot,
                    transcript,
                },
            )
        }
    };
    Ok(ConversationCompletion {
        conversation,
        change,
        subscription,
        switch,
    })
}

pub(crate) async fn create_manager_session_and_start(
    mut client: AppServerRequestHandle,
    subscription: Option<ThreadSubscription>,
    submission: ChatSubmission,
    approval_mode: ApprovalMode,
    root: &Path,
) -> Result<ManagerSessionCompletion, String> {
    let conversation = ActiveConversation::start_at(&mut client, String::new(), root)
        .await
        .map_err(|error| error.to_string())?;
    let change = ConversationChange {
        notice: String::new(),
        transcript: super::ConversationTranscript::Clear,
    };
    let conversation =
        finish_conversation_request(&mut client, conversation, subscription, change).await?;
    let scope = ThreadRequestScope::new(
        conversation.conversation.session_id(),
        conversation.conversation.thread_id(),
        conversation.conversation.thread_sequence(),
    );
    let turn = start_turn_and_read(
        client,
        scope,
        submission,
        approval_mode,
        conversation.subscription.history(),
    )
    .await;
    Ok(ManagerSessionCompletion { conversation, turn })
}

pub(crate) fn subscription_error(error: ClientError) -> String {
    format!("the command changed the session, but the TUI could not subscribe to it: {error}")
}

pub(crate) struct ForkCompletion {
    session_id: SessionId,
    status: ForkStatus,
}

enum ForkStatus {
    Waiting,
    Started,
    StartFailed(String),
}

impl ForkCompletion {
    pub(crate) fn into_event(self, command: String) -> crate::thread::Event {
        let session_id = self.session_id;
        let result = match self.status {
            ForkStatus::Waiting => format!(
                "Copied to session {session_id}. Waiting for input. Open with /resume {session_id}."
            ),
            ForkStatus::Started => format!(
                "Started session {session_id} in the background. Results stay there. Open with /resume {session_id}."
            ),
            ForkStatus::StartFailed(error) => {
                return crate::thread::Event::CommandFailed {
                    command,
                    error: format!(
                        "Copied to session {session_id}, but could not start the prompt: {error}. Open with /resume {session_id}."
                    ),
                };
            }
        };
        crate::thread::Event::CommandCompleted { command, result }
    }
}

fn fork_command(prompt: &str) -> String {
    if prompt.is_empty() {
        "/fork".into()
    } else {
        format!("/fork {prompt}")
    }
}

async fn fork_session(
    client: &mut AppServerRequestHandle,
    source: &ActiveConversation,
    prompt: &str,
    approval_mode: ApprovalMode,
) -> Result<ForkCompletion, String> {
    use ash_app_server_protocol::protocol::session::SessionRequest;
    use ash_app_server_protocol::protocol::session::SessionRequestParams;
    let result = client
        .request_session(SessionRequestParams {
            command_id: crate::client::new_command_id("fork-session"),
            session_id: source.session_id().clone(),
            request: SessionRequest::ForkSession {
                parent_thread_id: source.thread_id().clone(),
                title: format!("Fork of {}", source.title()),
            },
        })
        .await
        .and_then(super::active::expect_thread_result)
        .map_err(|error| error.to_string())?;
    let session_id = result.session.session_id;
    let status = if prompt.is_empty() {
        ForkStatus::Waiting
    } else {
        let start = (async || {
            let thread = client
                .read_session_thread(SessionThreadReadParams {
                    session_id: session_id.clone(),
                    thread_id: result.thread_id.clone(),
                    history: None,
                })
                .await?
                .thread;
            crate::thread::submit_prompt(
                client,
                ThreadRequestScope::new(&session_id, &result.thread_id, thread.sequence),
                ChatSubmission {
                    command_id: crate::client::new_command_id("input"),
                    display_text: prompt.into(),
                    input: vec![crate::thread::composer::ChatInputItem::Text(prompt.into())],
                },
                approval_mode,
            )
            .await
        })()
        .await;
        match start {
            Ok(_) => ForkStatus::Started,
            Err(error) => ForkStatus::StartFailed(error.to_string()),
        }
    };
    Ok(ForkCompletion { session_id, status })
}

#[cfg(test)]
#[path = "completion_tests.rs"]
mod tests;
