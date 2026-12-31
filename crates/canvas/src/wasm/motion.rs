use wasm_bindgen::prelude::*;

use crate::Error;
use crate::motion;

#[wasm_bindgen(js_name = sampleMotion)]
pub fn sample_motion(
    input: &[f64],
    time: f64,
    duration: f64,
    repeat: bool,
) -> Result<Vec<f64>, JsError> {
    let (keys, rest) = input.as_chunks::<5>();
    if !rest.is_empty() {
        return Err(Error::InvalidBatch.into());
    }
    Ok(motion::sample(keys, time, duration, repeat)?.to_vec())
}

#[wasm_bindgen(js_name = motionCuts)]
pub fn motion_cuts(input: &mut [f64]) -> Result<(), JsError> {
    let (shots, rest) = input.as_chunks_mut::<4>();
    if !rest.is_empty() {
        return Err(Error::InvalidBatch.into());
    }
    Ok(motion::cuts(shots)?)
}

#[wasm_bindgen(js_name = motionPosition)]
pub fn motion_position(input: &[f64], time: f64, fps: f64) -> Result<Option<Vec<f64>>, JsError> {
    let (shots, rest) = input.as_chunks::<4>();
    if !rest.is_empty() {
        return Err(Error::InvalidBatch.into());
    }
    Ok(motion::position(shots, time, fps).map(|data| data.to_vec()))
}

#[wasm_bindgen(js_name = restoreMotion)]
pub fn restore_motion(
    start: f64,
    end: f64,
    total: f64,
    duration: f64,
    progress: f64,
    fps: f64,
) -> f64 {
    motion::restore(start, end, total, duration, progress, fps)
}

#[wasm_bindgen(js_name = splitMotion)]
pub fn split_motion(duration: f64, source: f64, length: f64, at: f64) -> Vec<f64> {
    motion::split(duration, source, length, at).to_vec()
}

#[wasm_bindgen]
#[derive(Default)]
pub struct CanvasMotionTracks(motion::Tracks);

#[wasm_bindgen]
impl CanvasMotionTracks {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn add(&mut self, input: &[f64], duration: f64, repeat: bool) -> Result<(), JsError> {
        let (keys, rest) = input.as_chunks::<5>();
        if !rest.is_empty() {
            return Err(Error::InvalidBatch.into());
        }
        Ok(self.0.add(keys, duration, repeat)?)
    }

    pub fn duration(&self) -> f64 {
        self.0.duration()
    }

    pub fn looping(&self) -> bool {
        self.0.looping()
    }

    pub fn sample(&self, time: f64) -> Result<Vec<f64>, JsError> {
        Ok(self.0.sample(time)?.into_flattened())
    }
}

#[wasm_bindgen(js_name = interactionProgress)]
pub fn interaction_progress(time: f64, easing: &str) -> f64 {
    motion::transition::progress(time, easing)
}

#[wasm_bindgen(js_name = springProgress)]
pub fn spring_progress(
    mass: f64,
    stiffness: f64,
    damping: f64,
    velocity: f64,
    time: Option<f64>,
) -> f64 {
    let spring = motion::transition::Spring {
        mass,
        stiffness,
        damping,
        velocity,
    };
    time.map_or_else(|| spring.duration_ms(), |time| spring.sample(time))
}

#[wasm_bindgen(js_name = transitionLayers)]
pub fn transition_layers(kind: &str, direction: &str, t: f64, width: f64, height: f64) -> Vec<f64> {
    motion::transition::layers(kind, direction, t, [width, height])
        .as_flattened()
        .to_vec()
}

#[wasm_bindgen(js_name = transitionPairs)]
pub fn transition_pairs(from: &[f64], to: &[f64]) -> Result<Vec<f64>, JsError> {
    let (a, extra_a) = from.as_chunks();
    let (b, extra_b) = to.as_chunks();
    if !extra_a.is_empty() || !extra_b.is_empty() {
        return Err(Error::InvalidBatch.into());
    }
    Ok(motion::transition::pairs(a, b)?.into_flattened())
}

#[wasm_bindgen(js_name = sampleTransition)]
pub fn sample_transition(input: &[f64], time: f64) -> Result<Vec<f64>, JsError> {
    let (pairs, extra) = input.as_chunks();
    if !extra.is_empty() {
        return Err(Error::InvalidBatch.into());
    }
    Ok(pairs
        .iter()
        .map(|row| motion::transition::sample(row, time))
        .collect::<Vec<_>>()
        .into_flattened())
}
