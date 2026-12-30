use crate::ScreenFrame;
use crate::ScreenImage;
use std::collections::BTreeMap;
use std::time::Duration;

const MAX_TRACKS: usize = 8;
const MAX_FRAME_BYTES: usize = 64 * 1024 * 1024;
const MAX_FRAME_AGE: Duration = Duration::from_millis(500);

// A poll may span multiple interdependent frames. Keep at most 200 ms at 60 fps.
const MAX_ACCESS_UNITS: usize = 12;
const MAX_ENCODED_BYTES_PER_TRACK: usize = 2 * 1024 * 1024;

/// Independent images replace each other. H.264 must be drained in decode order.
#[derive(Default)]
pub struct ScreenTracks {
    pub channel: Option<crate::protocol::ScreenChannel>,
    tracks: BTreeMap<String, (String, Vec<ScreenFrame>)>,
}

impl ScreenTracks {
    pub fn add(&mut self, id: String, participant: String) -> Result<(), String> {
        if !self.tracks.contains_key(&id) && self.tracks.len() >= MAX_TRACKS {
            return Err("Too many shared screens".into());
        }
        self.tracks.entry(id).or_insert((participant, Vec::new()));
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
            .flat_map(|(_, (_, frames))| frames)
            .map(|old| old.image.bytes().len())
            .sum();
        let Some((_, queue)) = self.tracks.get_mut(&frame.track_id) else {
            return;
        };
        let size = frame.image.bytes().len();
        let encoded = matches!(frame.image, ScreenImage::H264 { .. });
        let mut budget = MAX_FRAME_BYTES.saturating_sub(other_bytes);
        if encoded {
            budget = budget.min(MAX_ENCODED_BYTES_PER_TRACK);
        }
        if size > budget {
            return;
        }
        // On overload the sequence gap tells the viewer to await the next IDR.
        if !encoded
            || queue.len() == MAX_ACCESS_UNITS
            || queue
                .iter()
                .map(|old| old.image.bytes().len())
                .sum::<usize>()
                > budget - size
        {
            queue.clear();
        }
        queue.push(frame);
    }

    pub fn remove(&mut self, id: &str) {
        self.tracks.remove(id);
    }
    pub fn remove_participant(&mut self, id: &str) {
        self.tracks.retain(|_, (participant, _)| participant != id);
    }
    pub fn clear(&mut self) {
        self.channel = None;
        self.tracks.clear();
    }

    /// Drain fresh frames while retaining the IDs of tracks waiting for their next frame.
    pub fn take(&mut self) -> (Vec<String>, Vec<ScreenFrame>) {
        let ids = self.tracks.keys().cloned().collect();
        let frames = self
            .tracks
            .values_mut()
            .flat_map(|(_, queue)| queue.drain(..))
            .filter(|frame| frame.received_at.elapsed() <= MAX_FRAME_AGE)
            .collect();
        (ids, frames)
    }
}

#[cfg(test)]
#[path = "screen_tracks_tests.rs"]
mod tests;
