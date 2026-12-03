use crate::ThreadTranscriptSnapshot;
use crate::ThreadTranscriptTextAppend;
use crate::ThreadTranscriptUpdateEnvelope;
use crate::accumulator::TranscriptAccumulator;
use crate::accumulator::TranscriptApplyResult;
use ash_protocol::SessionId;
use ash_protocol::Thread;
use ash_protocol::ThreadId;
use ash_protocol::ThreadUpdateEnvelope;
use ash_protocol::VoiceTranscript;
use std::collections::BTreeMap;
use std::sync::Mutex;

/// In-memory transcript projections keyed by session and thread. Durable history is
/// supplied by the thread store when a reader requests a snapshot.
#[derive(Default)]
pub struct LiveThreadTranscripts {
    threads: Mutex<BTreeMap<(SessionId, ThreadId), TranscriptAccumulator>>,
}

impl LiveThreadTranscripts {
    pub fn apply(
        &self,
        update: &ThreadUpdateEnvelope,
    ) -> Option<(
        ThreadTranscriptUpdateEnvelope,
        Option<ThreadTranscriptTextAppend>,
    )> {
        let mut threads = self.threads.lock().ok()?;
        let key = (update.session_id.clone(), update.thread_id.clone());
        let accumulator = threads.entry(key).or_insert_with_key(|(session, thread)| {
            TranscriptAccumulator::new(session.clone(), thread.clone())
        });
        match accumulator.apply_with_text_append(update) {
            (TranscriptApplyResult::Applied(update), append) => Some((update, append)),
            (TranscriptApplyResult::Ignored, _) => None,
        }
    }

    pub fn snapshot(
        &self,
        thread: &Thread,
        include_transient: bool,
        voice: &[VoiceTranscript],
    ) -> ThreadTranscriptSnapshot {
        let live = if include_transient {
            self.threads.lock().ok().and_then(|threads| {
                threads
                    .get(&(thread.session_id.clone(), thread.thread_id.clone()))?
                    .snapshot(thread)
            })
        } else {
            None
        };
        live.unwrap_or_else(|| ThreadTranscriptSnapshot::from_thread(thread))
            .with_voice_transcripts(voice)
    }

    pub fn remove_thread(&self, session: &SessionId, thread: &ThreadId) {
        if let Ok(mut threads) = self.threads.lock() {
            threads.remove(&(session.clone(), thread.clone()));
        }
    }

    pub fn remove_session(&self, session: &SessionId) {
        if let Ok(mut threads) = self.threads.lock() {
            threads.retain(|(id, _), _| id != session);
        }
    }
}
