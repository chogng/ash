//! A recorder belongs to the renderer's existing channel call. The renderer
//! never receives the recorder lease, media ticket or audio.
use super::call_runtime::Calls;
use super::desktop_capabilities::media_download_network;
use ash_collab::channels::MeetingAction;
use ash_collab::channels::MeetingPage;
use ash_collab::channels::MeetingParams;
use ash_collab::channels::MeetingState;
use ash_http_client::OutboundNetworkPolicy;
use ash_http_client::OutboundNetworkSnapshot;
use call::CallClient;
use call::CallConnection;
use call::CallStatus;
use call::MemberCredential;
use livekit_client::AudioPublication;
use livekit_client::AudioRate;
use livekit_client::AudioResampler;
use livekit_client::MediaEvent;
use livekit_client::MediaRoom;
use realtime_voice::recognizer::Recognizer;
use serde::Deserialize;
use serde_json::json;
use std::collections::BTreeMap;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;
use std::time::Instant;
use tokio::sync::mpsc;
use tokio_util::task::AbortOnDropHandle;

pub(super) struct MeetingTask {
    id: String,
    finish: tokio::sync::oneshot::Sender<()>,
    worker: AbortOnDropHandle<()>,
}

pub(super) async fn control(
    calls: &Calls,
    owner: u64,
    home: Option<&Path>,
    params: MeetingParams,
) -> Result<MeetingPage, String> {
    let key = (owner, params.resource_id);
    let (client, state, media) = {
        let sessions = calls
            .sessions
            .lock()
            .map_err(|_| "Call state unavailable")?;
        let session = sessions.get(&key).ok_or("Call not found")?;
        (
            session.client.clone(),
            session.state.clone(),
            session.media.clone(),
        )
    };
    {
        let status = state.lock().map_err(|_| "Call state unavailable")?;
        if status.connection != CallConnection::Connected || status.call.channel_id.is_none() {
            return Err("Join a channel call before starting a meeting.".into());
        }
    }
    let mut body = serde_json::to_value(&params.action).map_err(|e| e.to_string())?;
    let recorder = if matches!(
        params.action,
        MeetingAction::Start { .. } | MeetingAction::Resume { .. }
    ) {
        let lease = MemberCredential::generate();
        body["lease"] = json!(lease.expose());
        let home = home.ok_or("Ash home unavailable")?.to_path_buf();
        let network = media_download_network(calls.network_policy.clone())?;
        let initial = Recognizer::open_meeting(&home, &network).await?;
        Some((lease, home, network, initial))
    } else {
        None
    };
    // A deliberate stop can finalize the last phrase under the existing lease.
    // Pause, withdrawal and disconnect must cancel immediately without a flush.
    if let MeetingAction::Stop { meeting_id }
    | MeetingAction::Pause { meeting_id }
    | MeetingAction::Consent {
        meeting_id,
        accept: false,
    } = &params.action
    {
        let task = calls
            .sessions
            .lock()
            .map_err(|_| "Call state unavailable")?
            .get_mut(&key)
            .and_then(|s| s.meeting.take_if(|task| task.id == *meeting_id));
        if let Some(task) = task {
            if matches!(params.action, MeetingAction::Stop { .. }) {
                let _ = task.finish.send(());
                let _ = tokio::time::timeout(Duration::from_secs(3), task.worker).await;
            } else {
                task.worker.abort();
            }
        }
    }
    let page: MeetingPage = client.meeting(body).await.map_err(|e| e.to_string())?;
    let mut sessions = calls
        .sessions
        .lock()
        .map_err(|_| "Call state unavailable")?;
    let session = sessions
        .get_mut(&key)
        .filter(|s| Arc::ptr_eq(&s.state, &state))
        .ok_or("Call ended")?;
    // Cloud revokes the lease on handoff or when the owner disables transcription.
    let revoked = match &params.action {
        MeetingAction::TransferHost { meeting_id, .. }
        | MeetingAction::TakeOver { meeting_id, .. } => Some(meeting_id),
        _ if page
            .permissions
            .as_ref()
            .is_some_and(|policy| !policy.transcription) =>
        {
            page.meetings.first().map(|meeting| &meeting.id)
        }
        _ => None,
    };
    if let Some(task) = session.meeting.take_if(|task| Some(&task.id) == revoked) {
        task.worker.abort();
    }
    if let Some((lease, home, network, initial)) = recorder {
        let info = page.meetings.first().ok_or("Missing meeting")?;
        if info.can_manage && !matches!(info.state, MeetingState::Paused | MeetingState::Ended) {
            let recorder = Recorder {
                client,
                lease,
                home,
                media,
                network,
                state,
                policy: calls.network_policy.clone(),
                meeting_id: info.id.clone(),
            };
            let (finish, stopped) = tokio::sync::oneshot::channel();
            let worker = calls.executor().spawn(async move {
                if recorder.run(initial, stopped).await.is_err() {
                    let body = json!({
                        "type": "failed",
                        "meetingId": recorder.meeting_id,
                        "lease": recorder.lease.expose()
                    });
                    let _ = recorder.client.meeting::<MeetingPage>(body).await;
                }
            });
            session.meeting = Some(MeetingTask {
                id: info.id.clone(),
                finish,
                worker: AbortOnDropHandle::new(worker),
            });
        }
    }
    Ok(page)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Ticket {
    server_url: String,
    token: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Tick {
    generation: String,
    elapsed_ms: u64,
    publishers: BTreeMap<String, String>,
    ticket: Option<Ticket>,
    recording: bool,
    stopped: bool,
}

struct Recorder {
    client: CallClient,
    state: Arc<Mutex<CallStatus>>,
    media: PathBuf,
    home: PathBuf,
    policy: OutboundNetworkPolicy,
    network: OutboundNetworkSnapshot,
    meeting_id: String,
    lease: MemberCredential,
}

struct Track {
    sender: mpsc::Sender<(u64, Vec<i16>)>,
    worker: AbortOnDropHandle<()>,
}

struct Utterance {
    generation: String,
    participant: String,
    track: String,
    start: u64,
    end: u64,
    text: String,
}

struct Capture {
    room: Option<MediaRoom>,
    generation: String,
    // Only the server can grant a microphone SID to a participant.
    publishers: BTreeMap<String, String>,
    tracks: BTreeMap<String, Track>,
    initial: Option<Recognizer>,
    output: mpsc::Sender<Result<Utterance, String>>,
    results: mpsc::Receiver<Result<Utterance, String>>,
    elapsed: u64,
    synced: Instant,
}

impl Capture {
    fn new(model: Recognizer) -> Self {
        let (output, results) = mpsc::channel(32);
        Self {
            room: None,
            generation: String::new(),
            publishers: BTreeMap::new(),
            tracks: BTreeMap::new(),
            initial: Some(model),
            output,
            results,
            elapsed: 0,
            synced: Instant::now(),
        }
    }

    fn clear(&mut self) {
        self.tracks.clear();
        self.publishers.clear();
        while self.results.try_recv().is_ok() {}
    }

    fn take_segments(&mut self) -> Result<Vec<serde_json::Value>, String> {
        let mut segments = vec![];
        while segments.len() < 3 {
            let Ok(item) = self.results.try_recv() else {
                break;
            };
            let segment = item?;
            if segment.generation == self.generation
                && self.publishers.get(&segment.track) == Some(&segment.participant)
            {
                segments.push(json!({
                    "participantId":segment.participant,
                    "trackId":segment.track,
                    "nonce":MemberCredential::generate().expose(),
                    "startMs":segment.start,
                    "endMs":segment.end,
                    "text":segment.text
                }));
            }
        }
        Ok(segments)
    }

    fn event(&mut self, recorder: &Recorder, event: Option<MediaEvent>) -> Result<bool, String> {
        match event {
            Some(MediaEvent::Audio(frame))
                if self.publishers.get(&frame.track_id) == Some(&frame.participant_id) =>
            {
                let at = self.elapsed + self.synced.elapsed().as_millis() as u64;
                if !self.tracks.contains_key(&frame.track_id) {
                    if self.tracks.len() >= 8 {
                        return Err("Meeting microphone capacity exceeded".into());
                    }
                    let (sender, receiver) = mpsc::channel(400);
                    let worker = recorder.stream(
                        self.initial.take(),
                        receiver,
                        self.output.clone(),
                        self.generation.clone(),
                        frame.participant_id,
                        frame.track_id.clone(),
                    );
                    self.tracks
                        .insert(frame.track_id.clone(), Track { sender, worker });
                }
                self.tracks[&frame.track_id]
                    .sender
                    .try_send((at, frame.samples))
                    .map_err(|_| "Meeting decoder fell behind")?;
            }
            Some(MediaEvent::TrackRemoved { track_id }) => {
                self.tracks.remove(&track_id);
            }
            Some(MediaEvent::ParticipantLeft { participant_id }) => {
                self.tracks
                    .retain(|id, _| self.publishers.get(id) != Some(&participant_id));
                return Ok(true);
            }
            Some(MediaEvent::ParticipantJoined { participant_id, .. })
                if !self.publishers.values().any(|id| id == &participant_id) =>
            {
                self.clear();
                return Ok(true);
            }
            Some(MediaEvent::Disconnected | MediaEvent::Reconnecting) | None => {
                self.clear();
                self.room = None;
                return Ok(true);
            }
            _ => {}
        }
        Ok(false)
    }
}

impl Recorder {
    async fn run(
        &self,
        initial: Recognizer,
        mut stopped: tokio::sync::oneshot::Receiver<()>,
    ) -> Result<(), String> {
        let mut capture = Capture::new(initial);
        let mut timer = tokio::time::interval(Duration::from_millis(900));
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                biased;
                finish = &mut stopped => {
                    if finish.is_ok() {
                        self.finalize(&mut capture).await?;
                    }
                    return Ok(());
                }
                _ = timer.tick() => {
                    let tick = self.tick(&mut capture).await?;
                    if tick.stopped { return Ok(()); }
                    let connecting = tick.ticket.is_some();
                    self.apply(&mut capture, tick).await?;
                    if connecting { timer.reset_immediately(); }
                }
                event = async {
                    match &mut capture.room {
                        Some(room) => room.next_event().await,
                        None => std::future::pending().await,
                    }
                } => {
                    if capture.event(self,event)? { timer.reset_immediately(); }
                }
            }
        }
    }

    async fn finalize(&self, capture: &mut Capture) -> Result<(), String> {
        let workers = std::mem::take(&mut capture.tracks)
            .into_values()
            .map(|track| {
                drop(track.sender);
                track.worker
            })
            .collect::<Vec<_>>();
        for worker in workers {
            worker.await.map_err(|_| "Meeting decoder stopped")?;
        }
        while !capture.results.is_empty() {
            let tick = self.tick(capture).await?;
            if !tick.recording || tick.generation != capture.generation {
                break;
            }
        }
        Ok(())
    }

    async fn tick(&self, capture: &mut Capture) -> Result<Tick, String> {
        if self
            .state
            .lock()
            .map_err(|_| "Call unavailable")?
            .connection
            != CallConnection::Connected
        {
            return Err("Call disconnected".into());
        }
        let request = json!({
            "type":"tick",
            "meetingId":self.meeting_id,
            "lease":self.lease.expose(),
            "generation":capture.generation,
            "connected":capture.room.is_some(),
            "segments":capture.take_segments()?
        });
        tokio::time::timeout(Duration::from_secs(6), self.client.meeting(request))
            .await
            .map_err(|_| "Meeting expired")?
            .map_err(|e| e.to_string())
    }

    async fn apply(&self, capture: &mut Capture, tick: Tick) -> Result<(), String> {
        capture.elapsed = tick.elapsed_ms;
        capture.synced = Instant::now();
        if capture.generation != tick.generation || !tick.recording {
            capture.clear();
            capture.room = None;
            capture.generation = tick.generation;
        }
        capture.publishers = tick.publishers;
        capture
            .tracks
            .retain(|track, _| capture.publishers.contains_key(track));
        if let Some(ticket) = tick.ticket {
            self.policy
                .check_url(&ticket.server_url)
                .map_err(|e| e.to_string())?;
            capture.room = Some(
                tokio::time::timeout(
                    Duration::from_secs(8),
                    MediaRoom::connect(
                        &self.media,
                        &ticket.server_url,
                        &ticket.token,
                        AudioPublication::Meeting,
                    ),
                )
                .await
                .map_err(|_| "Recorder connection timed out")?
                .map_err(|e| e.to_string())?,
            );
        }
        Ok(())
    }

    fn stream(
        &self,
        initial: Option<Recognizer>,
        receiver: mpsc::Receiver<(u64, Vec<i16>)>,
        output: mpsc::Sender<Result<Utterance, String>>,
        generation: String,
        participant: String,
        track: String,
    ) -> AbortOnDropHandle<()> {
        let home = self.home.clone();
        let network = self.network.clone();
        AbortOnDropHandle::new(tokio::spawn(async move {
            let result = async {
                let model = match initial {
                    Some(r) => r,
                    None => Recognizer::open_meeting(&home, &network).await?,
                };
                decode(model, receiver, &output, generation, participant, track).await
            }
            .await;
            if let Err(e) = result {
                let _ = output.send(Err(e)).await;
            }
        }))
    }
}

// A subscribed LiveKit track can keep delivering quiet PCM between sentences.
// Paraformer may then report only its maximum-duration endpoint. Keep feeding
// every sample (including quiet speech), but also flush after a quiet tail.
#[derive(Default)]
struct SpeechSpan {
    first: Option<u64>,
    last: u64,
    quiet_samples: usize,
}

impl SpeechSpan {
    fn observe(&mut self, samples: &[i16], at: u64) -> bool {
        // 16 kHz mono, about -60 dBFS. Count samples, not packet arrival time.
        let energy: i64 = samples.iter().map(|&s| i64::from(s).pow(2)).sum();
        if energy > 32 * 32 * samples.len() as i64 {
            self.first.get_or_insert(at);
            self.last = at;
            self.quiet_samples = 0;
        } else if self.first.is_some() {
            self.quiet_samples += samples.len();
        }
        self.quiet_samples >= 16_000 * 12 / 10
    }

    fn bounds(&self, start: u64, end: u64) -> (u64, u64) {
        match self.first {
            Some(first) => (first, self.last.max(first)),
            None => (start, end.max(start)),
        }
    }
}

// Bound memory independently for each microphone. A gap (including mute)
// finalizes the last phrase. Cancelling a generation drops every partial.
async fn decode(
    model: Recognizer,
    mut receiver: mpsc::Receiver<(u64, Vec<i16>)>,
    output: &mpsc::Sender<Result<Utterance, String>>,
    generation: String,
    participant: String,
    track: String,
) -> Result<(), String> {
    let mut rate = AudioResampler::new(AudioRate::Room, AudioRate::Recognition);
    let mut samples = Vec::with_capacity(1600);
    let mut start = None;
    let mut end = 0;
    let mut speech = SpeechSpan::default();
    loop {
        let gap = match tokio::time::timeout(Duration::from_millis(900), receiver.recv()).await {
            Ok(Some((ms, frame))) => {
                start.get_or_insert(ms);
                end = ms;
                for chunk in frame.chunks(480) {
                    samples.extend(rate.process(chunk).map_err(|e| e.to_string())?);
                }
                if samples.len() < 1600 {
                    continue;
                }
                false
            }
            Ok(None) if start.is_none() => return Ok(()),
            Ok(None) => true,
            Err(_) if start.is_none() => continue,
            Err(_) => true,
        };
        let mut final_text = None;
        let mut quiet = false;
        if !samples.is_empty() {
            quiet = speech.observe(&samples, end);
            let result = model.accept_audio(&samples).await?;
            samples.clear();
            if result.endpoint {
                final_text = Some(result.text);
            }
        }
        let finish = final_text.is_none()
            && (gap || quiet || end.saturating_sub(start.unwrap_or(end)) >= 30_000);
        if finish {
            final_text = Some(model.finish().await?.text);
        }
        if let Some(text) = final_text {
            let (from, through) = speech.bounds(start.take().unwrap_or(end), end);
            speech = SpeechSpan::default();
            if !text.trim().is_empty() {
                output
                    .send(Ok(Utterance {
                        generation: generation.clone(),
                        participant: participant.clone(),
                        track: track.clone(),
                        start: from,
                        end: through,
                        text,
                    }))
                    .await
                    .map_err(|_| "Meeting ended")?;
            }
            if finish {
                // input_finished is terminal. Reset only applies to live endpoints.
                model.restart_stream().await?;
            } else {
                model.reset().await?;
            }
        }
    }
}

#[cfg(test)]
#[path = "meeting_tests.rs"]
mod tests;
