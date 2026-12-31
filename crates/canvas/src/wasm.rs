mod components;
mod geometry;
mod layout;
mod motion;
mod prototype;
mod store;
mod vector;
mod view;

use wasm_bindgen::prelude::*;

use crate::scene::FrameTree;
use crate::scene::Scene;

#[wasm_bindgen]
pub struct CanvasFrames(FrameTree);

#[wasm_bindgen]
impl CanvasFrames {
    #[wasm_bindgen(constructor)]
    pub fn new(rows: &[f64], kinds: &[u8]) -> Result<Self, JsError> {
        Ok(Self(FrameTree::from_codes(rows, kinds)?))
    }
}

#[wasm_bindgen]
pub struct CanvasScene(Scene);

#[wasm_bindgen]
impl CanvasScene {
    #[wasm_bindgen(constructor)]
    pub fn new(
        frames: &CanvasFrames,
        extras: &str,
        curves: &[f64],
    ) -> Result<CanvasScene, JsError> {
        Ok(Self(Scene::from_curves(&frames.0, extras, curves)?))
    }
    pub fn fork(&self) -> Self {
        Self(self.0.fork())
    }

    pub fn patch(&mut self, input: &str, curves: &[f64]) -> Result<(), JsError> {
        Ok(self.0.update_curves(input, curves, |_| {})?)
    }

    #[wasm_bindgen(js_name = coveredBy)]
    pub fn covered_by(&self, left: f64, top: f64, right: f64, bottom: f64) -> bool {
        self.0.covered_by([left, top], [right, bottom])
    }

    pub fn translate(&mut self, slot: usize, x: f64, y: f64) -> Result<(), JsError> {
        Ok(self.0.translate(slot, x, y)?)
    }

    pub fn draw(&mut self, left: f64, top: f64, right: f64, bottom: f64) -> Vec<f64> {
        self.0.draw([left, top], [right, bottom])
    }

    pub fn viewport(&mut self, left: f64, top: f64, right: f64, bottom: f64) -> Option<Vec<u32>> {
        self.0.viewport([left, top], [right, bottom])
    }

    pub fn hit(&self, x: f64, y: f64, deep: bool, contours: bool) -> Option<usize> {
        self.0.hit([x, y], deep, contours)
    }
    #[wasm_bindgen(js_name = beginDrag)]
    pub fn begin_drag(&mut self, version: &str, slots: &[u32]) -> Result<Vec<f64>, JsError> {
        if !self.0.begin_drag(version, slots)? {
            return Ok(Vec::new());
        }
        if slots.len() > 1 {
            return Ok(vec![slots.len() as f64]);
        }
        Ok(self.0.drag_transforms(version)?)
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
            .resize(version, [dx, dy], [corner_x, corner_y], proportional)?)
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
