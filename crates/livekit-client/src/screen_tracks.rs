use crate::ScreenFrame;
use std::collections::BTreeMap;
use std::time::Duration;

const MAX_TRACKS: usize = 8;
const MAX_FRAME_BYTES: usize = 64 * 1024 * 1024;
const MAX_FRAME_AGE: Duration = Duration::from_millis(500);

/// Retains the latest unread frame for each active screen track in a media room.
#[derive(Default)]
pub struct ScreenTracks {
    tracks: BTreeMap<String, (String, Option<ScreenFrame>)>,
}

impl ScreenTracks {
    pub fn add(&mut self, id: String, participant: String) -> Result<(), String> {
        if !self.tracks.contains_key(&id) && self.tracks.len() >= MAX_TRACKS {
            return Err("Too many shared screens".into());
        }
        self.tracks.entry(id).or_insert((participant, None));
        Ok(())
    }

    pub fn push(&mut self, frame: ScreenFrame) {
        if self
            .add(frame.track_id.clone(), frame.participant_id.clone())
            .is_err()
        {
            return;
        }
        let other_bytes: usize = self
            .tracks
            .iter()
            .filter(|(id, _)| **id != frame.track_id)
            .filter_map(|(_, (_, frame))| frame.as_ref())
            .map(|frame| frame.image.bytes().len())
            .sum();
        if other_bytes.saturating_add(frame.image.bytes().len()) <= MAX_FRAME_BYTES {
            if let Some((_, slot)) = self.tracks.get_mut(&frame.track_id) {
                *slot = Some(frame);
            }
        }
    }

    pub fn remove(&mut self, id: &str) {
        self.tracks.remove(id);
    }
    pub fn remove_participant(&mut self, id: &str) {
        self.tracks.retain(|_, (participant, _)| participant != id);
    }
    pub fn clear(&mut self) {
        self.tracks.clear();
    }

    /// Drain fresh frames while retaining the IDs of tracks waiting for their next frame.
    pub fn take(&mut self) -> (Vec<String>, Vec<ScreenFrame>) {
        let ids = self.tracks.keys().cloned().collect();
        let frames = self
            .tracks
            .values_mut()
            .filter_map(|(_, frame)| frame.take())
            .filter(|frame| frame.received_at.elapsed() <= MAX_FRAME_AGE)
            .collect();
        (ids, frames)
    }
}

#[cfg(test)]
#[path = "screen_tracks_tests.rs"]
mod tests;
