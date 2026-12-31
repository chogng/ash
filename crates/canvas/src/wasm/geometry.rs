use wasm_bindgen::prelude::*;

use crate::scene::{self, Frame, SceneError};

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

#[wasm_bindgen(js_name = relativeFrame)]
pub fn relative_frame(parent: &[f64], child: &[f64], scale: f64) -> Result<Vec<f64>, JsError> {
    Ok(frame(child)?
        .relative_to(frame(parent)?, scale)
        .values()
        .to_vec())
}

#[wasm_bindgen(js_name = scaleFrame)]
pub fn scale_frame(input: &[f64], x: f64, y: f64, scale: f64) -> Result<Vec<f64>, JsError> {
    Ok(frame(input)?.scaled([x, y], scale).values().to_vec())
}

#[wasm_bindgen(js_name = resizeFrame)]
pub fn resize_frame(
    input: &[f64],
    x: f64,
    y: f64,
    cx: f64,
    cy: f64,
    proportional: bool,
) -> Result<Vec<f64>, JsError> {
    Ok(frame(input)?
        .resize([x, y], [cx, cy], proportional)?
        .to_vec())
}

#[wasm_bindgen(js_name = projectSegment)]
pub fn project_segment(x: f64, y: f64, ax: f64, ay: f64, bx: f64, by: f64) -> Vec<f64> {
    scene::project_segment([x, y], [ax, ay], [bx, by]).to_vec()
}

#[wasm_bindgen(js_name = polygonWinding)]
pub fn polygon_winding(values: &[f64], x: f64, y: f64) -> Result<i32, JsError> {
    let (points, remainder) = values.as_chunks::<2>();
    if !remainder.is_empty() {
        return Err(SceneError::InvalidScene.into());
    }
    Ok(scene::winding(points, [x, y]))
}

#[wasm_bindgen(js_name = flattenCubic)]
pub fn flatten_cubic(controls: &[f64], tolerance: f64) -> Result<Vec<f64>, JsError> {
    let (points, remainder) = controls.as_chunks::<2>();
    if !remainder.is_empty() {
        return Err(SceneError::InvalidScene.into());
    }
    let curve = points.try_into().map_err(|_| SceneError::InvalidScene)?;
    Ok(scene::flatten_cubic(curve, tolerance).into_flattened())
}

#[wasm_bindgen(js_name = connectorRoute)]
pub fn connector_route(from: &[f64], to: &[f64], parent: &[f64]) -> Result<Vec<f64>, JsError> {
    Ok(scene::connector_route(from, to, parent)?)
}
