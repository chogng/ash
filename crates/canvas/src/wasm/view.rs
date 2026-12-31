use crate::scene::Camera;
use crate::scene::Frame;
use crate::scene::Selection;
use crate::scene::snap_angle;
use crate::scene::split_cubic;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct CanvasCamera(Camera);

#[wasm_bindgen]
impl CanvasCamera {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self(Camera::default())
    }

    #[wasm_bindgen(getter)]
    pub fn scale(&self) -> f64 {
        self.0.scale
    }
    #[wasm_bindgen(getter, js_name = panX)]
    pub fn pan_x(&self) -> f64 {
        self.0.pan[0]
    }
    #[wasm_bindgen(getter, js_name = panY)]
    pub fn pan_y(&self) -> f64 {
        self.0.pan[1]
    }
    pub fn world(&self, x: f64, y: f64) -> Vec<f64> {
        self.0.world([x, y]).to_vec()
    }
    pub fn pan(&mut self, x: f64, y: f64, step: bool) {
        self.0.pan_by([x, y], step);
    }
    pub fn zoom(&mut self, x: f64, y: f64, factor: f64, min: f64, max: f64) {
        self.0.zoom([x, y], factor, [min, max]);
    }
    #[wasm_bindgen(js_name = zoomStep)]
    pub fn zoom_step(&mut self, x: f64, y: f64, step: f64, min: f64, max: f64) {
        self.0.zoom([x, y], 1.2_f64.powf(step), [min, max]);
    }
    pub fn wheel(&mut self, x: f64, y: f64, delta: f64, min: f64, max: f64) {
        self.0.zoom([x, y], (-delta * 0.005).exp(), [min, max]);
    }
    pub fn clamp(scale: f64, min: f64, max: f64) -> f64 {
        Camera::constrain(scale, [min, max])
    }
    pub fn reset(&mut self) {
        self.0 = Camera::default();
    }
    #[wasm_bindgen(js_name = fitScale)]
    pub fn fit_scale(w: f64, h: f64, width: f64, height: f64, px: f64, py: f64) -> f64 {
        Camera::fit_scale([w, h], [width, height], [px, py])
    }
    pub fn fit(
        &mut self,
        bounds: &[f64],
        width: f64,
        height: f64,
        px: f64,
        py: f64,
    ) -> Result<(), JsError> {
        let [x, y, w, h, min, max]: [f64; 6] = bounds.try_into()?;
        self.0
            .fit([x, y, w, h], [width, height], [px, py], [min, max]);
        Ok(())
    }
}

#[wasm_bindgen(js_name = snapAngle)]
pub fn snap(x: f64, y: f64, tx: f64, ty: f64, w: f64, h: f64, step: f64) -> Vec<f64> {
    snap_angle([x, y], [tx, ty], [w, h], step).to_vec()
}

#[wasm_bindgen(js_name = splitCubic)]
pub fn split(input: &[f64], t: f64) -> Result<Vec<f64>, JsError> {
    let [a, b, c, d, e, f, g, h]: [f64; 8] = input.try_into()?;
    Ok(split_cubic([[a, b], [c, d], [e, f], [g, h]], t)
        .into_iter()
        .flatten()
        .collect())
}

#[wasm_bindgen(js_name = dragCoordinate)]
pub fn drag_coordinate(origin: f64, dx: f64, dy: f64, scale: f64, a: f64, b: f64) -> f64 {
    crate::scene::drag_coordinate(origin, [dx, dy], scale, [a, b])
}

#[wasm_bindgen]
pub struct CanvasSelection(pub(super) Selection);

#[wasm_bindgen]
impl CanvasSelection {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self(Selection::default())
    }

    pub fn ids(&self) -> Vec<String> {
        self.0.ids().to_vec()
    }
    pub fn nodes(&self) -> Vec<u32> {
        self.0.nodes().to_vec()
    }
    pub fn widths(&self) -> Vec<String> {
        self.0.widths().to_vec()
    }

    #[wasm_bindgen(getter)]
    pub fn contour(&self) -> u32 {
        self.0.contour
    }
    #[wasm_bindgen(setter)]
    pub fn set_contour(&mut self, index: u32) {
        self.0.contour = index;
    }
    #[wasm_bindgen(getter)]
    pub fn node(&self) -> u32 {
        self.0.node
    }

    pub fn set(&mut self, ids: Vec<String>) {
        self.0.set(ids);
    }
    pub fn add(&mut self, id: String) {
        self.0.add(id);
    }
    pub fn toggle(&mut self, id: String) {
        self.0.toggle(id);
    }

    #[wasm_bindgen(js_name = selectNode)]
    pub fn select_node(&mut self, contour: u32, node: u32, additive: bool) {
        self.0.select_node(contour, node, additive);
    }
    #[wasm_bindgen(js_name = selectAllNodes)]
    pub fn select_all_nodes(&mut self, count: u32) -> Result<(), JsError> {
        if count > 1_000_000 {
            return Err(crate::Error::InvalidBatch.into());
        }
        self.0.select_all_nodes(count);
        Ok(())
    }
    #[wasm_bindgen(js_name = selectWidth)]
    pub fn select_width(&mut self, id: String, additive: bool) {
        self.0.select_width(id, additive);
    }
    #[wasm_bindgen(js_name = clearWidths)]
    pub fn clear_widths(&mut self) {
        self.0.clear_widths();
    }

    pub fn marquee(
        &mut self,
        frame: &[f64],
        points: &[f64],
        bounds: &[f64],
    ) -> Result<(), JsError> {
        let frame: [f64; 5] = frame.try_into()?;
        let (points, rest) = points.as_chunks::<2>();
        if !rest.is_empty() {
            return Err(crate::Error::InvalidBatch.into());
        }
        self.0
            .marquee(Frame::from(frame), points, bounds.try_into()?);
        Ok(())
    }
}
