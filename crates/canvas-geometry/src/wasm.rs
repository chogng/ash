use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn contours(input: &[f64], stroke_only: bool, clip: &[f64]) -> Result<Vec<f64>, JsError> {
    Ok(crate::contours(input, stroke_only, clip)?)
}

#[wasm_bindgen]
pub fn intersections(input: &[f64], w: f64, h: f64) -> Result<Vec<f64>, JsError> {
    let (rows, tail) = input.as_chunks::<10>();
    if !tail.is_empty() {
        return Err(crate::Error::Geometry.into());
    }
    Ok(crate::intersections(rows, w, h)?.into_flattened())
}

#[wasm_bindgen]
pub fn offset(
    input: &[f64],
    w: f64,
    h: f64,
    amount: f64,
    round: bool,
    even_odd: bool,
) -> Result<Vec<f64>, JsError> {
    Ok(crate::offset(input, w, h, amount, round, even_odd)?)
}
