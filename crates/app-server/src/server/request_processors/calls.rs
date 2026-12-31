use super::ConnectionState;
use super::RpcError;
use super::decode;
use super::result;
use ash_app_server_protocol::protocol::call::CallControlParams;
use ash_app_server_protocol::protocol::call::CallDocumentParams;
use ash_app_server_protocol::protocol::call::CallEndParams;
use ash_app_server_protocol::protocol::call::CallInvitation;
use ash_app_server_protocol::protocol::call::CallInviteParams;
use ash_app_server_protocol::protocol::call::CallMemberParams;
use ash_app_server_protocol::protocol::call::CallResourceParams;
use ash_app_server_protocol::protocol::call::CallRoleParams;
use ash_app_server_protocol::protocol::call::CallStartParams;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::registry::ClientMethod;
use serde_json::Value;

/// Borrows only the calls domain services for one request.
/// Composition retains their lifetimes; this adapter cannot access other server state.
pub(super) struct CallRequestProcessor<'a> {
    calls: &'a super::Arc<super::call_runtime::Calls>,
    dictation: &'a realtime_voice::DictationManager,
    home: &'a Option<super::Arc<ash_home::AshHome>>,
    microphone_gate: &'a tokio::sync::Mutex<()>,
}

impl<'a> CallRequestProcessor<'a> {
    pub(super) fn new(
        calls: &'a super::Arc<super::call_runtime::Calls>,
        dictation: &'a realtime_voice::DictationManager,
        home: &'a Option<super::Arc<ash_home::AshHome>>,
        microphone_gate: &'a tokio::sync::Mutex<()>,
    ) -> Self {
        Self {
            calls,
            dictation,
            home,
            microphone_gate,
        }
    }
}

impl<'a> CallRequestProcessor<'a> {
    pub(super) async fn call_operation(
        &self,
        connection: &ConnectionState,
        method: ClientMethod,
        params: &Value,
    ) -> Result<Value, RpcError> {
        if !connection.allows_local_media() {
            return Err(RpcError::new(
                -32073,
                AppServerErrorName::PermissionRequired,
            ));
        }
        let closed = || {
            connection
                .state
                .lock()
                .map(|state| state.closed)
                .map_err(|_| failure("Connection state unavailable".into()))
        };
        if closed()? {
            return Err(RpcError::new(-32800, AppServerErrorName::RequestCancelled));
        }
        let owner = connection.connection_id;
        match method {
            ClientMethod::MeetingControl => {
                let page = super::meeting::control(
                    self.calls,
                    owner,
                    self.home.as_ref().map(|home| home.root()),
                    decode(params)?,
                )
                .await
                .map_err(failure)?;
                result(&page)
            }
            ClientMethod::CallScreenSources | ClientMethod::CallScreenFrames => {
                let params: CallResourceParams = decode(params)?;
                let (status, screens, media) = {
                    let sessions = self
                        .calls
                        .sessions
                        .lock()
                        .map_err(|_| failure("Call state unavailable".into()))?;
                    let session = sessions
                        .get(&(owner, params.resource_id))
                        .ok_or_else(|| failure("Call not found".into()))?;
                    let status = session
                        .state
                        .lock()
                        .map_err(|_| failure("Call state unavailable".into()))?
                        .clone();
                    (status, session.screens.clone(), session.media.clone())
                };
                if status.connection != call::CallConnection::Connected {
                    return Err(failure("Call is not connected".into()));
                }
                if method == ClientMethod::CallScreenSources {
                    if !status.call.members.iter().any(|member| {
                        member.id == status.member_id && member.role.can_share_screen()
                    }) {
                        return Err(failure("You do not have screen sharing permission".into()));
                    }
                    use ash_app_server_protocol::protocol::call::CallScreenSource;
                    use ash_app_server_protocol::protocol::call::CallScreenSources;
                    let sources = livekit_client::screen_sources(&media)
                        .await
                        .map_err(|error| failure(error.to_string()))?
                        .into_iter()
                        .filter_map(|source| {
                            Some(CallScreenSource {
                                target: match source.target {
                                    livekit_client::ScreenTarget::Display(id) => {
                                        call::ScreenTarget::Display(id)
                                    }
                                    livekit_client::ScreenTarget::Window(id) => {
                                        call::ScreenTarget::Window(id)
                                    }
                                    // Renderer capture is offered only by the owning desktop client.
                                    livekit_client::ScreenTarget::Renderer { .. } => return None,
                                },
                                title: source.title,
                                width: source.width,
                                height: source.height,
                            })
                        })
                        .collect();
                    result(&CallScreenSources { sources })
                } else {
                    let (tracks, frames, channel) = {
                        let mut screens = screens
                            .lock()
                            .map_err(|_| failure("Screen state unavailable".into()))?;
                        let (tracks, frames) = screens.take();
                        // The local renderer can also publish before any remote screen exists.
                        let channel = screens.channel.as_ref().map(|endpoint| {
                            ash_app_server_protocol::protocol::call::CallScreenChannel {
                                port: endpoint.port,
                                ticket: endpoint.ticket.clone(),
                            }
                        });
                        (tracks, frames, channel)
                    };
                    let frames = frames
                        .into_iter()
                        .map(super::call_video::encode)
                        .collect::<Result<Vec<_>, _>>()
                        .map_err(failure)?;
                    result(&ash_app_server_protocol::protocol::call::CallScreenFrames {
                        media_epoch: status.call.media_epoch,
                        channel,
                        tracks,
                        frames,
                    })
                }
            }
            ClientMethod::CallStart => {
                let params: CallStartParams = decode(params)?;
                let _microphone = self.microphone_gate.lock().await;
                if self.dictation.is_active() {
                    return Err(failure(
                        "The microphone is already in use for dictation".into(),
                    ));
                }
                let home = self
                    .home
                    .as_ref()
                    .ok_or_else(|| failure("Call storage unavailable".into()))?;
                if closed()? {
                    return Err(RpcError::new(-32800, AppServerErrorName::RequestCancelled));
                }
                let started = self
                    .calls
                    .start(
                        owner,
                        params,
                        home.root(),
                        connection.outbound_notifications.clone(),
                    )
                    .await
                    .map_err(failure)?;
                // Disconnect may race a device opening before the session has been published.
                if closed()? {
                    self.calls.close(owner).await;
                    return Err(RpcError::new(-32800, AppServerErrorName::RequestCancelled));
                }
                result(&started)
            }
            ClientMethod::CallControl => {
                let params: CallControlParams = decode(params)?;
                result(
                    &self
                        .calls
                        .control(owner, &params.resource_id, Some(params.control))
                        .await
                        .map_err(failure)?,
                )
            }
            ClientMethod::CallLeave => {
                let params: CallResourceParams = decode(params)?;
                result(
                    &self
                        .calls
                        .control(owner, &params.resource_id, None)
                        .await
                        .map_err(failure)?,
                )
            }
            ClientMethod::CallRead | ClientMethod::CallEnd => {
                let ending: Option<CallEndParams> = if method == ClientMethod::CallEnd {
                    Some(decode(params)?)
                } else {
                    None
                };
                let params: CallResourceParams = if let Some(ending) = &ending {
                    CallResourceParams {
                        resource_id: ending.resource_id.clone(),
                    }
                } else {
                    decode(params)?
                };
                let (client, snapshot) = {
                    let sessions = self
                        .calls
                        .sessions
                        .lock()
                        .map_err(|_| failure("Call state unavailable".into()))?;
                    let session = sessions
                        .get(&(owner, params.resource_id.clone()))
                        .ok_or_else(|| failure("Call not found".into()))?;
                    let snapshot = session
                        .state
                        .lock()
                        .map_err(|_| failure("Call state unavailable".into()))?
                        .clone();
                    (session.client.clone(), snapshot)
                };
                if let Some(ending) = ending {
                    client
                        .end(&ending.operation_id, ending.revision)
                        .await
                        .map_err(|e| failure(e.to_string()))?;
                    result(
                        &self
                            .calls
                            .control(owner, &params.resource_id, None)
                            .await
                            .map_err(failure)?,
                    )
                } else {
                    result(&snapshot)
                }
            }
            ClientMethod::CallDocument => {
                let params: CallDocumentParams = decode(params)?;
                let (client, mut status) = {
                    let sessions = self
                        .calls
                        .sessions
                        .lock()
                        .map_err(|_| failure("Call state unavailable".into()))?;
                    let session = sessions
                        .get(&(owner, params.resource_id.clone()))
                        .ok_or_else(|| failure("Call not found".into()))?;
                    let status = session
                        .state
                        .lock()
                        .map_err(|_| failure("Call state unavailable".into()))?
                        .clone();
                    (session.client.clone(), status)
                };
                status.call = client
                    .update_document(&params.operation_id, params.revision, &params.change)
                    .await
                    .map_err(|error| failure(error.to_string()))?;
                result(&status)
            }
            ClientMethod::CallInvite => {
                let params: CallInviteParams = decode(params)?;
                if matches!(params.role, call::CallRole::Owner | call::CallRole::Agent) {
                    return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
                }
                let client = self
                    .calls
                    .sessions
                    .lock()
                    .map_err(|_| failure("Call state unavailable".into()))?
                    .get(&(owner, params.resource_id))
                    .ok_or_else(|| failure("Call not found".into()))?
                    .client
                    .clone();
                let credential = client
                    .invite_member(&params.operation_id, params.revision, params.role)
                    .await
                    .map_err(|error| match error {
                        call::InvitationError::OperationConflict => {
                            RpcError::new(-32004, AppServerErrorName::CommandConflict)
                        }
                        call::InvitationError::Authority(error) => failure(error.to_string()),
                    })?;
                result(&CallInvitation {
                    url: client.url().to_owned(),
                    credential: credential.expose().to_owned(),
                })
            }
            ClientMethod::CallRemove => {
                let params: CallMemberParams = decode(params)?;
                let (client, state) = {
                    let sessions = self
                        .calls
                        .sessions
                        .lock()
                        .map_err(|_| failure("Call state unavailable".into()))?;
                    let session = sessions
                        .get(&(owner, params.resource_id))
                        .ok_or_else(|| failure("Call not found".into()))?;
                    (session.client.clone(), session.state.clone())
                };
                client
                    .remove(&params.operation_id, params.revision, &params.member_id)
                    .await
                    .map_err(|e| failure(e.to_string()))?;
                result(
                    &*state
                        .lock()
                        .map_err(|_| failure("Call state unavailable".into()))?,
                )
            }
            ClientMethod::CallRole => {
                let params: CallRoleParams = decode(params)?;
                let (client, state) = {
                    let sessions = self
                        .calls
                        .sessions
                        .lock()
                        .map_err(|_| failure("Call state unavailable".into()))?;
                    let session = sessions
                        .get(&(owner, params.resource_id))
                        .ok_or_else(|| failure("Call not found".into()))?;
                    (session.client.clone(), session.state.clone())
                };
                client
                    .set_role(
                        &params.operation_id,
                        params.revision,
                        &params.member_id,
                        params.role,
                    )
                    .await
                    .map_err(|e| failure(e.to_string()))?;
                result(
                    &*state
                        .lock()
                        .map_err(|_| failure("Call state unavailable".into()))?,
                )
            }
            _ => Err(RpcError::new(-32601, AppServerErrorName::MethodNotFound)),
        }
    }
}

fn failure(detail: String) -> RpcError {
    RpcError::with_details(-32070, AppServerErrorName::CallOperationFailed, detail)
}
