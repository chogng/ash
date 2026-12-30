mod geometry;
mod store;

use wasm_bindgen::prelude::*;

use crate::scene::Scene;

#[wasm_bindgen]
pub struct CanvasScene(Scene);

#[wasm_bindgen]
impl CanvasScene {
    #[wasm_bindgen(constructor)]
    pub fn new(input: &str) -> Result<CanvasScene, JsError> {
        Ok(Self(Scene::open(input)?))
    }
    pub fn geometry(&self) -> Vec<f64> {
        self.0.geometry()
    }
    pub fn patch(&mut self, input: &str) -> Result<Vec<f64>, JsError> {
        Ok(self.0.patch(input)?)
    }
    pub fn hit(&self, x: f64, y: f64, deep: bool, contours: bool) -> Option<usize> {
        self.0.hit([x, y], deep, contours)
    }
    #[wasm_bindgen(js_name = beginDrag)]
    pub fn begin_drag(&mut self, version: &str, slots: &[u32]) -> Result<(), JsError> {
        Ok(self.0.begin_drag(version, slots)?)
    }
    pub fn preview(&self, version: &str, dx: f64, dy: f64) -> Result<Vec<f64>, JsError> {
        Ok(self.0.preview(version, [dx, dy])?)
    }
    pub fn resize(
        &self,
        version: &str,
        dx: f64,
        dy: f64,
        corner_x: f64,
        corner_y: f64,
        proportional: bool,
    ) -> Result<Vec<f64>, JsError> {
        Ok(self
            .0
            .resize(version, [dx, dy], [corner_x, corner_y], proportional)?
            .to_vec())
    }
    #[wasm_bindgen(js_name = endDrag)]
    pub fn end_drag(&mut self, version: &str) -> bool {
        self.0.end_drag(version)
    }
    #[wasm_bindgen(js_name = cancelDrag)]
    pub fn cancel_drag(&mut self) {
        self.0.cancel_drag();
    }
}
