use wasm_bindgen::prelude::*;

use crate::layout;
use crate::scene::SceneError;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(
        typescript_type = "{ measure(index: number, width: number, height: number, auto: boolean, wrap: boolean): Float64Array }"
    )]
    pub type Measurer;

    #[wasm_bindgen(method, catch)]
    fn measure(
        this: &Measurer,
        index: usize,
        width: f64,
        height: f64,
        auto: bool,
        wrap: bool,
    ) -> Result<Box<[f64]>, JsValue>;
}

impl From<SceneError> for JsValue {
    fn from(error: SceneError) -> Self {
        JsError::from(error).into()
    }
}

#[wasm_bindgen(js_name = layoutTree)]
pub fn layout_tree(rows: &[f64], layouts: &[f64], host: &Measurer) -> Result<Vec<f64>, JsValue> {
    layout::layout_tree(rows, layouts, &mut |index, [w, h], auto, wrap| {
        host.measure(index, w, h, auto, wrap)?
            .as_ref()
            .try_into()
            .map_err(|_| SceneError::InvalidScene.into())
    })
}

#[wasm_bindgen(js_name = gridCells)]
pub fn grid_cells(input: &[f64]) -> Result<Vec<u32>, JsError> {
    Ok(layout::grid_cells(input)?)
}

#[wasm_bindgen(js_name = affectedVariables)]
pub fn affected_variables(input: &[i32], removed: &[u32]) -> Result<Vec<u32>, JsError> {
    Ok(crate::bindings::affected(input, removed)?)
}

#[wasm_bindgen(js_name = resolveVariables)]
pub fn resolve_variables(
    input: &[i32],
    selection: &[i32],
    overrides: &[i32],
) -> Result<Vec<i32>, JsError> {
    Ok(crate::bindings::resolve(input, selection, overrides)?)
}

#[wasm_bindgen(js_name = bindingNumber)]
pub fn binding_number(property: &str, value: f64) -> f64 {
    crate::bindings::normalize(property, value)
}

#[wasm_bindgen(js_name = supportsBinding)]
pub fn supports_binding(kind: &str, layout: bool, property: &str) -> bool {
    crate::bindings::supports(kind, layout, property)
}

#[wasm_bindgen(js_name = projectBindingBatch)]
pub fn project_binding_batch(input: &str) -> Result<String, JsError> {
    let mut rows: Vec<serde_json::Value> = serde_json::from_str(input)?;
    for row in &mut rows {
        *row = crate::bindings::project(row);
    }
    Ok(serde_json::to_string(&rows)?)
}
