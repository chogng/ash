use wasm_bindgen::prelude::*;

use crate::scene::{self, Frame, SceneError};

#[wasm_bindgen(js_name = validGradientHandles)]
pub fn valid_gradient_handles(x: f64, y: f64, u: f64, v: f64, a: f64, b: f64) -> bool {
    crate::store::valid_gradient_handles([x, y, u, v, a, b])
}

fn frame(input: &[f64]) -> Result<Frame, JsError> {
    let values: [f64; 5] = input.try_into().map_err(|_| SceneError::InvalidScene)?;
    Ok(Frame::from(values))
}

#[wasm_bindgen(js_name = frameBounds)]
pub fn frame_bounds(input: &[f64]) -> Result<Vec<f64>, JsError> {
    let (frames, remainder) = input.as_chunks::<5>();
    if !remainder.is_empty() {
        return Err(SceneError::InvalidScene.into());
    }
    Ok(Frame::union(frames.iter().copied().map(Frame::from)).values()[..4].to_vec())
}

#[wasm_bindgen(js_name = localPoint)]
pub fn local_point(input: &[f64], x: f64, y: f64) -> Result<Vec<f64>, JsError> {
    Ok(frame(input)?.local([x, y]).to_vec())
}

#[wasm_bindgen(js_name = parentDelta)]
pub fn parent_delta(rotation: f64, scale: f64, x: f64, y: f64) -> Vec<f64> {
    scene::parent_delta(rotation, scale, [x, y]).to_vec()
}

#[wasm_bindgen(js_name = placeFrame)]
pub fn place_frame(parent: &[f64], child: &[f64], scale: f64) -> Result<Vec<f64>, JsError> {
    Ok(frame(child)?
        .placed(frame(parent)?, scale)
        .values()
        .to_vec())
}

#[wasm_bindgen(js_name = connectorRoute)]
pub fn connector_route(from: &[f64], to: &[f64], parent: &[f64]) -> Result<Vec<f64>, JsError> {
    Ok(scene::connector_route(from, to, parent)?)
}
