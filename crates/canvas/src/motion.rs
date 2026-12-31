//! Sampling for the editor, presentation and export. Times are milliseconds.
pub mod transition;
use crate::Error;

pub fn sample(
    keyframes: &[[f64; 5]],
    time: f64,
    duration: f64,
    repeat: bool,
) -> Result<[f64; 5], Error> {
    if duration <= 0. || !duration.is_finite() || !time.is_finite() {
        return Err(Error::InvalidBatch);
    }
    let offset = if repeat {
        time % duration / duration
    } else {
        time / duration
    }
    .clamp(0., 1.);
    let end = keyframes.partition_point(|key| key[0] < offset);
    let b = keyframes.get(end).ok_or(Error::InvalidBatch)?;
    let a = &keyframes[end.saturating_sub(1)];
    let fraction = if end == 0 {
        0.
    } else {
        (offset - a[0]) / (b[0] - a[0])
    };
    let mut result = [offset; 5];
    for i in 1..5 {
        result[i] = a[i] + (b[i] - a[i]) * fraction;
    }
    Ok(result)
}

/// A row contains the shot's end, authored duration, source start and source length.
pub fn cuts(shots: &mut [[f64; 4]]) -> Result<(), Error> {
    let mut end = 0.;
    for [cut, duration, _, _] in shots {
        if *duration <= 0. || !duration.is_finite() {
            return Err(Error::InvalidBatch);
        }
        end += *duration;
        *cut = end;
    }
    Ok(())
}

pub fn position(shots: &[[f64; 4]], time: f64, fps: f64) -> Option<[f64; 3]> {
    let total = shots.last()?[0];
    let time = time.max(0.).min(total);
    let i = shots
        .partition_point(|shot| shot[0] <= time)
        .min(shots.len() - 1);
    let [_, duration, source, length] = shots[i];
    let start = if i == 0 { 0. } else { shots[i - 1][0] };
    // Hold the last output frame at the end, including on looping tracks.
    let sample = if time == total {
        ((time * fps / 1000.).ceil() - 1.) * 1000. / fps
    } else {
        time
    };
    Some([
        i as f64,
        (time - start) / duration,
        source + length * (sample - start) / duration,
    ])
}

pub fn restore(start: f64, end: f64, total: f64, duration: f64, progress: f64, fps: f64) -> f64 {
    if progress == 1. && end < total {
        end - 1000. / fps
    } else {
        start + progress * duration
    }
}

pub fn split(duration: f64, source: f64, length: f64, at: f64) -> [f64; 4] {
    let cut = length * at / duration;
    [cut, duration - at, source + cut, length - cut]
}

#[cfg(test)]
mod tests;

/// An immutable scene uploads each layer's keys once. Playback projects
/// the animated layers in submission order, with one buffer per frame.
#[derive(Default)]
pub struct Tracks {
    layers: Vec<Track>,
    duration: f64,
    looping: bool,
}

struct Track {
    keys: Vec<[f64; 5]>,
    duration: f64,
    repeat: bool,
}

impl Tracks {
    pub fn add(&mut self, keys: &[[f64; 5]], duration: f64, repeat: bool) -> Result<(), Error> {
        if keys.is_empty() || duration <= 0. || !duration.is_finite() {
            return Err(Error::InvalidBatch);
        }
        self.layers.push(Track {
            keys: keys.to_vec(),
            duration,
            repeat,
        });
        self.duration = self.duration.max(duration);
        self.looping |= repeat;
        Ok(())
    }

    pub fn duration(&self) -> f64 {
        self.duration
    }

    pub fn looping(&self) -> bool {
        self.looping
    }

    pub fn sample(&self, time: f64) -> Result<Vec<[f64; 4]>, Error> {
        self.layers
            .iter()
            .map(|track| {
                let [_, x, y, rotation, opacity] =
                    sample(&track.keys, time, track.duration, track.repeat)?;
                Ok([x, y, rotation, opacity])
            })
            .collect()
    }
}
