use crate::client::new_command_id;
use crate::thread::composer::ChatInputItem;
use crate::thread::composer::ChatSubmission;
use ash_app_server_client::AppServerClient;
use ash_app_server_client::ClientError;
use ash_app_server_client::JsonRpcTransport;
use ash_app_server_protocol::protocol::attachments::AttachmentImportRemoteParams;
use ash_app_server_protocol::protocol::attachments::AttachmentUploadCancelParams;
use ash_app_server_protocol::protocol::attachments::AttachmentUploadFinishParams;
use ash_app_server_protocol::protocol::attachments::AttachmentUploadStartParams;
use ash_app_server_protocol::protocol::attachments::AttachmentUploadWriteParams;
use ash_app_server_protocol::protocol::fs::FsDirectoryTarget;
use ash_app_server_protocol::protocol::fs::FsFileType;
use ash_app_server_protocol::protocol::fs::FsReadDirectoryParams;
use ash_app_server_protocol::protocol::fs::FsReadFileParams;
use ash_app_server_protocol::protocol::fs::FsResolvePathParams;
use ash_app_server_protocol::protocol::session::SessionRequest;
use ash_app_server_protocol::protocol::session::SessionRequestParams;
use ash_app_server_protocol::protocol::session::SessionRequestResult;
use ash_app_server_protocol::protocol::session::SessionStartTurnParams;
use ash_app_server_protocol::protocol::session::SessionThreadReadParams;
use ash_app_server_protocol::protocol::session::ThreadHistoryBoundary;
use ash_app_server_protocol::protocol::session::ThreadSnapshotHistory;
use ash_app_server_protocol::protocol::transcript::ThreadTranscriptSnapshot;
use ash_app_server_protocol::protocol::turn::InputItem;
use ash_app_server_protocol::protocol::turn::TurnInteractionResolveResult;
use ash_app_server_protocol::protocol::turn::TurnInterruptResult;
use ash_app_server_protocol::protocol::turn::TurnStartResult;
use ash_app_server_protocol::protocol::turn::TurnSteerResult;
use ash_protocol::AgentResponse;
use ash_protocol::ApprovalMode;
use ash_protocol::ImageAttachmentRef;
use ash_protocol::ImageDetail;
use ash_protocol::ImageMediaType;
use ash_protocol::RequestId;
use ash_protocol::SessionId;
use ash_protocol::Thread;
use ash_protocol::ThreadId;
use ash_protocol::TurnId;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum ThreadRequestKind {
    Approval,
    Query,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct ThreadRequestIdentity {
    pub(crate) kind: ThreadRequestKind,
    pub(crate) request_id: RequestId,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct ThreadRequestResponse {
    pub(crate) kind: ThreadRequestKind,
    pub(crate) turn_id: TurnId,
    pub(crate) request_id: RequestId,
    pub(crate) response: AgentResponse,
}

impl ThreadRequestResponse {
    pub(crate) fn identity(&self) -> ThreadRequestIdentity {
        ThreadRequestIdentity {
            kind: self.kind,
            request_id: self.request_id.clone(),
        }
    }
}

/// Identifies the aggregate and canonical sequence used by one typed Thread request.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct ThreadRequestScope {
    session_id: SessionId,
    thread_id: ThreadId,
    expected_sequence: u64,
}

impl ThreadRequestScope {
    pub(crate) fn new(
        session_id: &SessionId,
        thread_id: &ThreadId,
        expected_sequence: u64,
    ) -> Self {
        Self {
            session_id: session_id.clone(),
            thread_id: thread_id.clone(),
            expected_sequence,
        }
    }

    pub(crate) fn session_id(&self) -> &SessionId {
        &self.session_id
    }

    pub(crate) fn thread_id(&self) -> &ThreadId {
        &self.thread_id
    }

    pub(crate) fn targets(&self, session_id: &SessionId, thread_id: &ThreadId) -> bool {
        self.session_id == *session_id && self.thread_id == *thread_id
    }
}

pub(super) fn validate_thread_scope(
    thread: &Thread,
    session_id: &SessionId,
    thread_id: &ThreadId,
) -> Result<(), ClientError> {
    if thread.session_id == *session_id && thread.thread_id == *thread_id {
        return Ok(());
    }
    Err(ClientError::Protocol(format!(
        "thread read returned snapshot for {}/{}; expected {session_id}/{thread_id}",
        thread.session_id, thread.thread_id
    )))
}

pub(super) fn validate_transcript_scope(
    transcript: &ThreadTranscriptSnapshot,
    session_id: &SessionId,
    thread_id: &ThreadId,
) -> Result<(), ClientError> {
    if transcript.session_id == *session_id && transcript.thread_id == *thread_id {
        return Ok(());
    }
    Err(ClientError::Protocol(format!(
        "thread read returned transcript for {}/{}; expected {session_id}/{thread_id}",
        transcript.session_id, transcript.thread_id
    )))
}

pub(crate) async fn submit_prompt<T>(
    client: &mut AppServerClient<T>,
    scope: ThreadRequestScope,
    submission: ChatSubmission,
    approval_mode: ApprovalMode,
) -> Result<TurnStartResult, ClientError>
where
    T: JsonRpcTransport,
{
    submit_input(
        client,
        scope,
        submission,
        approval_mode,
        SubmissionSource::Composer,
    )
    .await
}

pub(crate) async fn submit_side_question<T>(
    client: &mut AppServerClient<T>,
    scope: ThreadRequestScope,
    submission: ChatSubmission,
    approval_mode: ApprovalMode,
) -> Result<TurnStartResult, ClientError>
where
    T: JsonRpcTransport,
{
    submit_input(
        client,
        scope,
        submission,
        approval_mode,
        SubmissionSource::SideChat,
    )
    .await
}

#[derive(Clone, Copy)]
enum SubmissionSource {
    Composer,
    SideChat,
}

async fn submit_input<T>(
    client: &mut AppServerClient<T>,
    scope: ThreadRequestScope,
    submission: ChatSubmission,
    approval_mode: ApprovalMode,
    source: SubmissionSource,
) -> Result<TurnStartResult, ClientError>
where
    T: JsonRpcTransport,
{
    let command_id = submission.command_id.clone();
    let text = match (source, submission.input.as_slice()) {
        (SubmissionSource::Composer, [ChatInputItem::Text(text)]) => Some(text.trim()),
        (SubmissionSource::Composer | SubmissionSource::SideChat, _) => None,
    };
    let command = text.and_then(|text| {
        let (name, arguments) = text.split_once(char::is_whitespace).unwrap_or((text, ""));
        matches!(name, "/advisor" | "/compact").then_some((name, arguments.trim()))
    });
    // These commands use typed operations; attachments cannot be retained in a compaction prompt.
    if matches!(source, SubmissionSource::Composer)
        && text.is_none()
        && submission.display_text.trim().split_whitespace().next() == Some("/compact")
    {
        return Err(ClientError::Protocol("Compaction retention instructions must be text; send attachments to the session before compacting.".into()));
    }
    if matches!(source, SubmissionSource::Composer)
        && text.is_none()
        && submission.display_text.trim().starts_with("/advisor ")
    {
        return Err(ClientError::Protocol(
            "Advisor questions must be text; send attachments to the session before consulting."
                .into(),
        ));
    }
    let (ide_window_id, ide) = if command.is_none() {
        match client
            .request_ide(
                ash_app_server_protocol::protocol::ide::IdeRequest::Context {
                    session_id: scope.session_id.clone(),
                    thread_id: scope.thread_id.clone(),
                },
            )
            .await?
        {
            ash_app_server_protocol::protocol::ide::IdeResult::Context { window, context } => (
                window.as_ref().map(|window| window.id.clone()),
                window.zip(context),
            ),
            _ => {
                return Err(ClientError::Protocol(
                    "Unexpected IDE context response".into(),
                ));
            }
        }
    } else {
        (None, None)
    };
    let request = match command {
        Some(("/compact", arguments)) => SessionRequest::CompactContext {
            thread_id: scope.thread_id,
            expected_sequence: scope.expected_sequence,
            retention_prompt: (!arguments.is_empty()).then(|| arguments.to_owned()),
        },
        Some(("/advisor", question)) if !question.is_empty() => SessionRequest::ConsultAdvisor {
            thread_id: scope.thread_id,
            expected_sequence: scope.expected_sequence,
            question: question.to_owned(),
        },
        _ => SessionRequest::StartTurn(SessionStartTurnParams {
            command_interpretation: None,
            ide_window_id,
            thread_id: scope.thread_id,
            expected_sequence: scope.expected_sequence,
            approval_mode: Some(approval_mode),
            model: None,
            model_routing: None,
            reasoning_effort: None,
            tool_mode: None,
            input: {
                let mut input = materialize_submission(client, submission).await?;
                if let Some((window, context)) = ide {
                    input.push(InputItem::Context {
                        source_url: None,
                        name: "Ash IDE context".into(),
                        content: serde_json::to_string(
                            &serde_json::json!({ "window": window, "context": context }),
                        )
                        .map_err(|error| ClientError::Protocol(error.to_string()))?,
                    });
                }
                input
            },
        }),
    };
    match client
        .request_session(SessionRequestParams {
            command_id,
            session_id: scope.session_id,
            request,
        })
        .await?
    {
        SessionRequestResult::Turn(result) => Ok(result),
        other => Err(ClientError::Protocol(format!(
            "session request returned {other:?} for StartTurn"
        ))),
    }
}

pub(crate) async fn steer_prompt<T>(
    client: &mut AppServerClient<T>,
    scope: ThreadRequestScope,
    turn_id: TurnId,
    submission: ChatSubmission,
) -> Result<TurnSteerResult, ClientError>
where
    T: JsonRpcTransport,
{
    let command_id = submission.command_id.clone();
    let input = materialize_submission(client, submission).await?;
    match client
        .request_session(SessionRequestParams {
            command_id,
            session_id: scope.session_id,
            request: SessionRequest::SteerTurn {
                thread_id: scope.thread_id,
                expected_sequence: scope.expected_sequence,
                turn_id,
                input,
            },
        })
        .await?
    {
        SessionRequestResult::TurnSteer(result) => Ok(result),
        other => Err(ClientError::Protocol(format!(
            "session request returned {other:?} for SteerTurn"
        ))),
    }
}

pub(crate) async fn materialize_submission<T>(
    client: &mut AppServerClient<T>,
    submission: ChatSubmission,
) -> Result<Vec<InputItem>, ClientError>
where
    T: JsonRpcTransport,
{
    let mut input = Vec::with_capacity(submission.input.len());
    for item in submission.input {
        input.push(match item {
            ChatInputItem::Context { name, content } => InputItem::Context {
                name,
                content,
                source_url: None,
            },
            ChatInputItem::WorkspaceResource {
                name,
                path,
                is_directory,
            } => {
                let content = read_workspace_context(client, &name, path, is_directory).await?;
                InputItem::Context {
                    name,
                    content,
                    source_url: None,
                }
            }
            ChatInputItem::ChatReference {
                name,
                session_id,
                thread_id,
            } => InputItem::ChatReference {
                name,
                session_id,
                thread_id,
            },
            ChatInputItem::Attachment(attachment) => InputItem::ImageAttachment { attachment },
            ChatInputItem::Text(text) => InputItem::Text { text },
            ChatInputItem::AudioAttachment(attachment) => InputItem::AudioAttachment { attachment },
            ChatInputItem::Audio { url } => InputItem::Audio { url },
            ChatInputItem::Image { url } => InputItem::ImageAttachment {
                attachment: materialize_image(client, &url).await?,
            },
            ChatInputItem::Skill { skill } => InputItem::Skill { skill },
        });
    }
    Ok(input)
}

async fn read_workspace_context<T: JsonRpcTransport>(
    client: &mut AppServerClient<T>,
    name: &str,
    absolute_path: std::path::PathBuf,
    is_directory: bool,
) -> Result<String, ClientError> {
    // A working directory switch must not change what a staged reference points to.
    let resolved = client
        .resolve_file_path(FsResolvePathParams {
            path: absolute_path.clone(),
        })
        .await?;
    let path = absolute_path
        .strip_prefix(resolved.root)
        .map_err(|_| {
            ClientError::Protocol("workspace reference is outside the resolved directory".into())
        })?
        .to_path_buf();
    let (dir_id, session_directory) = match resolved.target {
        FsDirectoryTarget::Environment { dir_id } => (Some(dir_id), None),
        FsDirectoryTarget::Session { session_directory } => (None, Some(session_directory)),
    };
    if !is_directory {
        let file = client
            .read_file(FsReadFileParams {
                read_access: None,
                dir_id,
                session_directory,
                path,
                encoding: Some("auto".into()),
                auto_guess_encoding: None,
                candidate_guess_encodings: None,
            })
            .await?;
        return Ok(file.content);
    }
    let mut directory = client
        .read_directory(FsReadDirectoryParams {
            dir_id,
            session_directory,
            path,
        })
        .await?;
    directory
        .entries
        .sort_unstable_by(|left, right| left.name.cmp(&right.name));
    let mut content = format!("Directory: {name}\n");
    for (index, entry) in directory.entries.into_iter().take(1000).enumerate() {
        if index > 0 {
            content.push('\n');
        }
        content.push_str(&entry.name);
        if entry.file_type == FsFileType::Directory {
            content.push('/');
        }
    }
    Ok(content)
}

async fn materialize_image<T>(
    client: &mut AppServerClient<T>,
    url: &str,
) -> Result<ImageAttachmentRef, ClientError>
where
    T: JsonRpcTransport,
{
    if url.starts_with("https://") || url.starts_with("http://") {
        return client
            .import_remote_attachment(AttachmentImportRemoteParams {
                url: url.to_owned(),
                detail: ImageDetail::Auto,
            })
            .await
            .and_then(|result| match result.attachment {
                ash_protocol::AttachmentRef::Image(attachment) => Ok(attachment),
                ash_protocol::AttachmentRef::Audio(_) => Err(ClientError::Protocol(
                    "image upload returned an audio attachment".into(),
                )),
            });
    }
    let (media_type, bytes) = decode_image_data_url(url)?;
    let started = client
        .start_attachment_upload(AttachmentUploadStartParams::Image {
            media_type,
            encoded_bytes: bytes.len() as u64,
            detail: ImageDetail::Auto,
        })
        .await?;
    let upload_id = started.upload_id;
    let upload_result = (async || {
        let mut offset = 0usize;
        for chunk in bytes.chunks(started.max_chunk_bytes) {
            let written = client
                .write_attachment_upload(AttachmentUploadWriteParams {
                    upload_id: upload_id.clone(),
                    offset: offset as u64,
                    data_base64: STANDARD.encode(chunk),
                })
                .await?;
            offset = usize::try_from(written.next_offset).map_err(|_| {
                ClientError::Protocol("attachment upload offset exceeds this platform".into())
            })?;
        }
        client
            .finish_attachment_upload(AttachmentUploadFinishParams {
                upload_id: upload_id.clone(),
            })
            .await
            .and_then(|result| match result.attachment {
                ash_protocol::AttachmentRef::Image(attachment) => Ok(attachment),
                ash_protocol::AttachmentRef::Audio(_) => Err(ClientError::Protocol(
                    "image upload returned an audio attachment".into(),
                )),
            })
    })()
    .await;
    if upload_result.is_err() {
        let _ = client
            .cancel_attachment_upload(AttachmentUploadCancelParams { upload_id })
            .await;
    }
    upload_result
}

fn decode_image_data_url(url: &str) -> Result<(ImageMediaType, Vec<u8>), ClientError> {
    let rest = url
        .strip_prefix("data:")
        .ok_or_else(|| ClientError::Protocol("chat_input image is not a data URL".into()))?;
    let (metadata, encoded) = rest
        .split_once(',')
        .ok_or_else(|| ClientError::Protocol("chat_input image data URL is malformed".into()))?;
    let mut metadata = metadata.split(';');
    let media_type = match metadata.next() {
        Some("image/png") => ImageMediaType::Png,
        Some("image/jpeg") => ImageMediaType::Jpeg,
        Some("image/gif") => ImageMediaType::Gif,
        Some("image/webp") => ImageMediaType::WebP,
        _ => {
            return Err(ClientError::Protocol(
                "chat_input image MIME type is unsupported".into(),
            ));
        }
    };
    if !metadata.any(|part| part.eq_ignore_ascii_case("base64")) {
        return Err(ClientError::Protocol(
            "chat_input image data URL must use base64".into(),
        ));
    }
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| ClientError::Protocol("chat_input image base64 is invalid".into()))?;
    Ok((media_type, bytes))
}

#[cfg(all(test, feature = "in-process-tests"))]
pub(crate) async fn read_thread<T>(
    client: &mut AppServerClient<T>,
    session_id: &SessionId,
    thread_id: &ThreadId,
) -> Result<Thread, ClientError>
where
    T: JsonRpcTransport,
{
    let result = client
        .read_session_thread(SessionThreadReadParams {
            session_id: session_id.clone(),
            thread_id: thread_id.clone(),
            history: None,
        })
        .await?;
    validate_thread_scope(&result.thread, session_id, thread_id)?;
    Ok(result.thread)
}

pub(crate) struct LatestThreadSnapshot {
    pub(crate) thread: Thread,
    pub(crate) transcript: ThreadTranscriptSnapshot,
    pub(crate) boundary: ThreadHistoryBoundary,
}

pub(crate) async fn read_thread_history<T>(
    client: &mut AppServerClient<T>,
    session_id: &SessionId,
    thread_id: &ThreadId,
    history: ThreadSnapshotHistory,
) -> Result<LatestThreadSnapshot, ClientError>
where
    T: JsonRpcTransport,
{
    let result = client
        .read_session_thread(SessionThreadReadParams {
            session_id: session_id.clone(),
            thread_id: thread_id.clone(),
            history: Some(history),
        })
        .await?;
    validate_thread_scope(&result.thread, session_id, thread_id)?;
    validate_transcript_scope(&result.transcript, session_id, thread_id)?;
    let boundary = require_history_boundary(result.history)?;
    Ok(LatestThreadSnapshot {
        thread: result.thread,
        transcript: result.transcript,
        boundary,
    })
}

pub(crate) struct OlderThreadHistoryPage {
    pub(crate) thread: Thread,
    pub(crate) transcript: ThreadTranscriptSnapshot,
    pub(crate) boundary: ThreadHistoryBoundary,
}

pub(crate) async fn read_older_thread_history<T>(
    client: &mut AppServerClient<T>,
    session_id: &SessionId,
    thread_id: &ThreadId,
    turn_id: ash_protocol::TurnId,
) -> Result<OlderThreadHistoryPage, ClientError>
where
    T: JsonRpcTransport,
{
    let result = client
        .read_session_thread(SessionThreadReadParams {
            session_id: session_id.clone(),
            thread_id: thread_id.clone(),
            history: Some(ThreadSnapshotHistory::Before {
                turn_id,
                preview_tool_results: None,
                turn_limit: 50,
            }),
        })
        .await?;
    validate_thread_scope(&result.thread, session_id, thread_id)?;
    validate_transcript_scope(&result.transcript, session_id, thread_id)?;
    let boundary = require_history_boundary(result.history)?;
    Ok(OlderThreadHistoryPage {
        thread: result.thread,
        transcript: result.transcript,
        boundary,
    })
}

pub(super) fn require_history_boundary(
    boundary: Option<ThreadHistoryBoundary>,
) -> Result<ThreadHistoryBoundary, ClientError> {
    boundary.ok_or_else(|| {
        ClientError::Protocol("bounded Thread snapshot omitted its history boundary".into())
    })
}

pub(crate) async fn interrupt_turn<T>(
    client: &mut AppServerClient<T>,
    scope: ThreadRequestScope,
    turn_id: &TurnId,
) -> Result<TurnInterruptResult, ClientError>
where
    T: JsonRpcTransport,
{
    match client
        .request_session(SessionRequestParams {
            command_id: new_command_id("interrupt"),
            session_id: scope.session_id,
            request: SessionRequest::InterruptTurn {
                thread_id: scope.thread_id,
                expected_sequence: scope.expected_sequence,
                turn_id: turn_id.clone(),
            },
        })
        .await?
    {
        SessionRequestResult::TurnInterrupt(result) => Ok(result),
        other => Err(ClientError::Protocol(format!(
            "session request returned {other:?} for InterruptTurn"
        ))),
    }
}

pub(crate) async fn resolve_interaction<T>(
    client: &mut AppServerClient<T>,
    scope: ThreadRequestScope,
    turn_id: TurnId,
    request_id: RequestId,
    response: AgentResponse,
) -> Result<TurnInteractionResolveResult, ClientError>
where
    T: JsonRpcTransport,
{
    match client
        .request_session(SessionRequestParams {
            command_id: new_command_id("interaction"),
            session_id: scope.session_id,
            request: SessionRequest::ResolveInteraction {
                thread_id: scope.thread_id,
                expected_sequence: scope.expected_sequence,
                turn_id,
                request_id,
                response,
            },
        })
        .await?
    {
        SessionRequestResult::Interaction(result) => Ok(result),
        other => Err(ClientError::Protocol(format!(
            "session request returned {other:?} for ResolveInteraction"
        ))),
    }
}

#[cfg(test)]
#[path = "request_tests.rs"]
mod tests;
