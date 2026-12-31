use wasm_bindgen::prelude::*;

use crate::layout;
use crate::scene::SceneError;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(
        typescript_type = "{ resize(index: number, width: number, height: number): Float64Array }"
    )]
    pub type Measurer;

    #[wasm_bindgen(method, catch)]
    fn resize(
        this: &Measurer,
        index: usize,
        width: f64,
        height: f64,
    ) -> Result<Box<[f64]>, JsValue>;
}

impl From<SceneError> for JsValue {
    fn from(error: SceneError) -> Self {
        JsError::from(error).into()
    }
}

#[wasm_bindgen(js_name = layoutFrame)]
pub fn layout_frame(
    header: &[f64],
    children: &[f64],
    grid: &[f64],
    host: &Measurer,
) -> Result<Vec<f64>, JsValue> {
    layout::layout_frame(header, children, grid, &mut |index, [w, h]| {
        host.resize(index, w, h)?
            .as_ref()
            .try_into()
            .map_err(|_| SceneError::InvalidScene.into())
    })
}

#[wasm_bindgen(js_name = gridCells)]
pub fn grid_cells(input: &[f64]) -> Result<Vec<u32>, JsError> {
    Ok(layout::grid_cells(input)?)
}

#[wasm_bindgen(js_name = constrainChildren)]
pub fn constrain_children(input: &mut [f64]) -> Result<(), JsError> {
    Ok(layout::constrain(input)?)
}

#[wasm_bindgen(js_name = validAliases)]
pub fn valid_aliases(input: &[i32]) -> bool {
    crate::bindings::validate_aliases(input).is_ok()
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
