use crate::AgentError;
use crate::audio::AudioBridge;
use ash_async_utils::CancellationSource;
use ash_async_utils::CancellationToken;
use ash_model_provider::VoiceCommand;
use ash_model_provider::VoiceEvent;
use ash_model_provider::VoiceModelSession;
use livekit_client::MediaEvent;
use livekit_client::MediaRoom;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::time::Duration;
use std::time::Instant;
use tokio::sync::mpsc;
use tokio::sync::oneshot;

pub enum AgentCommand {
    /// The host completes input control only after buffered audio is fenced and the model is updated.
    Input {
        enabled: bool,
        lease: Option<(String, Instant)>,
        reply: oneshot::Sender<Result<(), String>>,
    },
    /// App Server supplies only authorized task status, capped before entering model context.
    Commentary {
        delegation_id: String,
        text: String,
    },
    /// Permanently suppress this model session's output. A new session is required to speak again:
    /// the model stream has no response identity with which to reject late pre-stop audio.
    StopPlayback,
    Stop,
}

#[derive(Debug)]
pub enum AgentEvent {
    InputExpired {
        id: String,
    },
    InputTranscript {
        text: String,
        start_ms: u64,
        end_ms: u64,
    },
    OutputTranscript {
        text: String,
        start_ms: u64,
        end_ms: u64,
    },
    /// Mixed audio is not proof of requester identity. The host must authorize a requester.
    DelegationProposed {
        id: String,
        transcript: String,
        eligible_members: Vec<String>,
    },
    Usage {
        seconds: f64,
    },
    Closed {
        reason: String,
        seconds: f64,
    },
}

/// Owns one media epoch. Membership changes retire this worker and its model context.
pub struct VoiceAgent {
    room: MediaRoom,
    model: VoiceModelSession,
    audio: AudioBridge,
}

impl VoiceAgent {
    /// `human_participants` must exclude AI participants and come from call authority.
    pub fn new(
        room: MediaRoom,
        model: VoiceModelSession,
        human_participants: BTreeMap<String, String>,
    ) -> Result<Self, AgentError> {
        let mut audio = AudioBridge::new(human_participants)?;
        audio.set_input(false);
        Ok(Self { room, model, audio })
    }

    pub async fn run(
        mut self,
        mut commands: mpsc::Receiver<AgentCommand>,
        events: mpsc::Sender<AgentEvent>,
        cancellation: &CancellationToken,
    ) -> Result<(), AgentError> {
        let result = async {
            self.model
                .send(VoiceCommand::MuteInput, cancellation)
                .await?;
            self.pump(&mut commands, &events, cancellation).await
        }
        .await;
        // Leave media before waiting for model billing, including failed or revoked sessions.
        let media = self.room.close().await.map_err(AgentError::from);
        // Cancellation stops the bridge, but final billing requires a fresh bounded close attempt.
        let finalize = if self.model.is_open() {
            self.model
                .close(&CancellationSource::new().token())
                .await
                .map_err(AgentError::from)
                .and_then(|event| {
                    if let VoiceEvent::Closed { reason, seconds } = event {
                        emit(&events, AgentEvent::Closed { reason, seconds })
                    } else {
                        Err(AgentError::Consumer)
                    }
                })
        } else {
            Ok(())
        };
        result.and(finalize).and(media)
    }

    async fn pump(
        &mut self,
        commands: &mut mpsc::Receiver<AgentCommand>,
        events: &mpsc::Sender<AgentEvent>,
        cancellation: &CancellationToken,
    ) -> Result<(), AgentError> {
        let mut clock = tokio::time::interval(Duration::from_millis(10));
        clock.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        // Dropping a Live receive is cancellation-safe; cancelling its token retires the
        // socket. Let the select cancellation branch drop the read so finalization can close it.
        let receive_token = CancellationSource::new().token();
        let mut transcript = String::new();
        let mut delegations = BTreeSet::new();
        let mut humans = BTreeSet::new();
        let mut input_lease: Option<(String, Instant)> = None;
        loop {
            tokio::select! {
                _ = cancellation.cancelled() => return Ok(()),
                _ = events.closed() => return Err(AgentError::Consumer),
                command = commands.recv() => match command {
                    Some(AgentCommand::Input { enabled, lease, reply }) => {
                        input_lease = lease;
                        let result = if self.audio.input_enabled() == enabled { Ok(()) } else {
                            self.audio.set_input(enabled);
                            self.model.send(if enabled { VoiceCommand::UnmuteInput } else { VoiceCommand::MuteInput }, cancellation).await
                        };
                        let _ = reply.send(result.as_ref().map(|_| ()).map_err(ToString::to_string));
                        result?;
                    }
                    Some(AgentCommand::Stop) | None => return Ok(()),
                    Some(AgentCommand::StopPlayback) => { self.audio.stop_playback(); self.room.mute().await?; }
                    Some(AgentCommand::Commentary { delegation_id, text }) => {
                        // A byte bound also bounds byte-level tokens for non-ASCII commentary.
                        if !delegations.contains(&delegation_id) || text.is_empty() || text.len() > 500 { return Err(AgentError::Consumer); }
                        self.model.send(VoiceCommand::Commentary { delegation_id, content: text }, cancellation).await?;
                    }
                },
                event = self.room.next_event() => match event {
                    Some(MediaEvent::Audio(frame)) => self.audio.push_input(frame)?,
                    Some(MediaEvent::Connected { participant_ids, .. }) => {
                        humans = participant_ids.into_iter().filter(|id| self.audio.is_human(id)).collect();
                        if humans.is_empty() { return Ok(()); }
                    }
                    Some(MediaEvent::ParticipantJoined { participant_id, .. }) => {
                        if self.audio.is_human(&participant_id) { humans.insert(participant_id); }
                    }
                    Some(MediaEvent::Disconnected) | None => return Err(livekit_client::MediaError::Connection.into()),
                    Some(MediaEvent::Reconnecting) => return Err(livekit_client::MediaError::Connection.into()),
                    Some(MediaEvent::TrackRemoved { track_id } | MediaEvent::TrackMuted { track_id }) => self.audio.remove_track(&track_id),
                    Some(MediaEvent::ParticipantLeft { participant_id }) => {
                        self.audio.remove_participant(&participant_id);
                        if humans.remove(&participant_id) && humans.is_empty() { return Ok(()); }
                    }
                    _ => {}
                },
                event = self.model.receive(&receive_token) => match event? {
                    VoiceEvent::Audio { pcm16 } => self.audio.push_output(&pcm16)?,
                    VoiceEvent::InputTranscript { text, start_ms, end_ms } => {
                        transcript.push_str(&text);
                        if transcript.len() > 16 * 1024 {
                            let mut start = transcript.len() - 16 * 1024;
                            while !transcript.is_char_boundary(start) { start += 1; }
                            transcript.drain(..start);
                        }
                        emit(events, AgentEvent::InputTranscript { text, start_ms, end_ms })?;
                    }
                    VoiceEvent::OutputTranscript { text, start_ms, end_ms } => emit(events, AgentEvent::OutputTranscript { text, start_ms, end_ms })?,
                    VoiceEvent::Delegation { id, .. } => {
                        if delegations.len() >= 256 || !delegations.insert(id.clone()) { return Err(AgentError::Consumer); }
                        emit(events, AgentEvent::DelegationProposed { id, transcript: std::mem::take(&mut transcript), eligible_members: self.audio.members(&humans) })?;
                    }
                    VoiceEvent::Usage { seconds } => emit(events, AgentEvent::Usage { seconds })?,
                    VoiceEvent::Closed { reason, seconds } => { emit(events, AgentEvent::Closed { reason, seconds })?; return Ok(()); }
                    VoiceEvent::Error { code } => return Err(ash_model_provider::ModelProviderError::InvalidResponse(code).into()),
                    VoiceEvent::Other { .. } => {}
                },
                _ = clock.tick() => {
                    if input_lease.as_ref().is_some_and(|(_, deadline)| Instant::now() >= *deadline) {
                        let (id, _) = input_lease.take().expect("expired input lease");
                        self.audio.set_input(false);
                        self.model.send(VoiceCommand::MuteInput, cancellation).await?;
                        emit(events, AgentEvent::InputExpired { id })?;
                    }
                    if self.audio.input_enabled() {
                        self.model.send(VoiceCommand::AppendAudio { pcm16: self.audio.input(Instant::now())? }, cancellation).await?;
                    }
                    if let Some(samples) = self.audio.output()? { self.room.send_audio(&samples).await?; }
                }
            }
        }
    }
}

fn emit(events: &mpsc::Sender<AgentEvent>, event: AgentEvent) -> Result<(), AgentError> {
    events.try_send(event).map_err(|_| AgentError::Consumer)
}
