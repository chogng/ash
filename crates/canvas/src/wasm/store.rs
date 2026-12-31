//! Keep the host's frozen projection with each Rust root. An undo restores the
//! same view objects even for materialized paths and intermediate import states.

use wasm_bindgen::prelude::*;

use super::CanvasFrames;
use crate::Error;
use crate::store;
use crate::store::Prepared;
use crate::store::Store;

impl CanvasFrames {
    fn path_slots(&self) -> Vec<u32> {
        self.0.paths.iter().map(|(slot, _)| *slot as u32).collect()
    }
}

#[wasm_bindgen]
pub struct CanvasStore(Store<JsValue>);

#[wasm_bindgen]
pub struct CanvasCheckpoint(store::Checkpoint);

#[wasm_bindgen]
pub struct CanvasWrite(Option<Prepared<JsValue>>);

#[wasm_bindgen]
impl CanvasStore {
    #[wasm_bindgen(constructor)]
    pub fn new(input: &str, projection: JsValue) -> Result<Self, JsError> {
        Ok(Self(Store::open(input, projection)?))
    }

    #[wasm_bindgen(getter)]
    pub fn version(&self) -> String {
        self.0.version()
    }

    pub fn checkpoint(&self) -> CanvasCheckpoint {
        CanvasCheckpoint(self.0.checkpoint())
    }

    pub fn matches(&self, saved: &CanvasCheckpoint) -> bool {
        self.0.matches(&saved.0)
    }

    #[wasm_bindgen(getter)]
    pub fn serialized(&self) -> String {
        self.0.serialized()
    }

    #[wasm_bindgen(getter, js_name = canUndo)]
    pub fn can_undo(&self) -> bool {
        self.0.can_undo()
    }

    #[wasm_bindgen(getter, js_name = canRedo)]
    pub fn can_redo(&self) -> bool {
        self.0.can_redo()
    }

    pub fn projection(&self, index: usize) -> JsValue {
        self.0
            .projection(index)
            .cloned()
            .unwrap_or(JsValue::UNDEFINED)
    }

    pub fn locked(&self, id: &str, include_self: bool) -> bool {
        self.0.locked(id, include_self)
    }

    #[wasm_bindgen(js_name = planTools)]
    pub fn plan_tools(
        &self,
        base: &str,
        kind: &str,
        edits: &str,
        images: &str,
        resources: Option<String>,
    ) -> Result<String, JsError> {
        Ok(self
            .0
            .plan_tools(base, kind, edits, images, resources.as_deref())?)
    }

    pub fn prepare(
        &self,
        base: &str,
        input: &str,
        projection: JsValue,
    ) -> Result<CanvasWrite, JsError> {
        Ok(CanvasWrite(Some(self.0.prepare(base, input, projection)?)))
    }

    #[wasm_bindgen(js_name = prepareLayers)]
    pub fn prepare_layers(
        &self,
        base: &str,
        input: &str,
        projection: JsValue,
    ) -> Result<CanvasWrite, JsError> {
        Ok(CanvasWrite(Some(
            self.0.prepare_layers(base, input, projection)?,
        )))
    }

    pub fn commit(
        &mut self,
        edit: &mut CanvasWrite,
        group: Option<String>,
    ) -> Result<bool, JsError> {
        Ok(self
            .0
            .commit(edit.0.take().ok_or(Error::StaleVersion)?, group)?)
    }

    pub fn restore(
        &mut self,
        base: &str,
        saved: &CanvasCheckpoint,
        projection: JsValue,
    ) -> Result<(), JsError> {
        Ok(self.0.restore(base, &saved.0, projection)?)
    }

    pub fn reopen(
        &mut self,
        base: &str,
        saved: &CanvasCheckpoint,
        projection: JsValue,
        frames: &mut CanvasFrames,
    ) -> Result<Vec<u32>, JsError> {
        self.0.reopen(base, &saved.0, &mut frames.0, projection)?;
        Ok(frames.path_slots())
    }

    pub fn replace(
        &mut self,
        base: &str,
        input: &str,
        projection: JsValue,
        frames: &mut CanvasFrames,
        controls: &[f64],
    ) -> Result<Vec<u32>, JsError> {
        self.0
            .replace_geometry(base, input, &mut frames.0, controls, projection)?;
        Ok(frames.path_slots())
    }

    pub fn undo(&mut self, base: &str) -> Result<bool, JsError> {
        Ok(self.0.undo(base)?)
    }
    pub fn redo(&mut self, base: &str) -> Result<bool, JsError> {
        Ok(self.0.redo(base)?)
    }

    #[wasm_bindgen(js_name = pendingPages)]
    pub fn pending_pages(&self, history: bool) -> Vec<u32> {
        self.0.pending_pages(history)
    }

    pub fn expand(
        &mut self,
        base: &str,
        source: &CanvasCheckpoint,
        saved: &CanvasCheckpoint,
        order: &[u32],
        views: Vec<JsValue>,
    ) -> Result<(), JsError> {
        Ok(self.0.expand(base, &source.0, &saved.0, order, views)?)
    }

    pub fn rewrite(
        &mut self,
        base: &str,
        identity: Option<String>,
        slots: &[u32],
        inputs: Vec<String>,
        views: Vec<JsValue>,
    ) -> Result<bool, JsError> {
        if slots.len() != inputs.len() || inputs.len() != views.len() {
            return Err(Error::InvalidBatch.into());
        }
        let changes = slots
            .iter()
            .zip(inputs)
            .zip(views)
            .map(|((&index, input), view)| (index as usize, input, view))
            .collect();
        Ok(self.0.rewrite(base, identity, changes)?)
    }
}

#[wasm_bindgen(js_name = encodeCanvas)]
pub fn encode_canvas(input: &str) -> Result<String, JsError> {
    Ok(store::encode_projection(input)?)
}

#[wasm_bindgen(js_name = planCanvasTools)]
pub fn plan_canvas_tools(
    kind: &str,
    input: &str,
    edits: &str,
    images: &str,
) -> Result<String, JsError> {
    Ok(store::plan_tools(kind, input, edits, images)?)
}

#[wasm_bindgen(js_name = replaceTextRuns)]
pub fn replace_text_runs(previous: &str, text: &str, input: &str) -> Result<String, JsError> {
    let runs: Vec<serde_json::Value> = serde_json::from_str(input)?;
    Ok(serde_json::to_string(&store::replace_text_runs(
        previous, text, &runs,
    )?)?)
}

#[wasm_bindgen(js_name = translateMotion)]
pub fn translate_motion(input: &str, from: &[f64], to: &[f64]) -> Result<String, JsError> {
    let mut motion = serde_json::from_str(input)?;
    store::translate_motion(&mut motion, from.try_into()?, to.try_into()?)?;
    Ok(motion.to_string())
}

#[wasm_bindgen(js_name = validGroupSize)]
pub fn valid_group_size(w: f64, h: f64, width: f64, height: f64) -> bool {
    store::group_size([w, h], Some(width), Some(height)).is_some()
}

/// Transfer only layout settings, never a frame's children or text contents.
#[wasm_bindgen(js_name = manualSize)]
pub fn manual_size(
    input: &str,
    width: Option<f64>,
    height: Option<f64>,
) -> Result<String, JsError> {
    let mut settings: serde_json::Value = serde_json::from_str(input)?;
    let [width, height] = store::manual_size(&mut settings, width, height)?;
    for (key, next) in [("width", width), ("height", height)] {
        if let Some(value) = next {
            settings[key] = serde_json::json!(value);
        }
    }
    Ok(settings.to_string())
}

#[wasm_bindgen]
impl CanvasCheckpoint {
    #[wasm_bindgen(js_name = withLayers)]
    pub fn with_layers(&self, changes: &str) -> Result<Self, JsError> {
        Ok(Self(self.0.with_layers(changes)?))
    }

    #[wasm_bindgen(js_name = bindPaths)]
    pub fn bind_paths(&self, frames: &mut CanvasFrames) -> Vec<u32> {
        self.0.bind_paths(&mut frames.0);
        frames.path_slots()
    }

    pub fn scene(&self) -> Result<Option<super::CanvasScene>, JsError> {
        Ok(self.0.scene()?.map(super::CanvasScene))
    }

    #[wasm_bindgen(js_name = mixedScene)]
    pub fn mixed_scene(
        &self,
        extras: &str,
        data: &[f64],
    ) -> Result<Option<super::CanvasScene>, JsError> {
        Ok(self.0.mixed_scene(extras, data)?.map(super::CanvasScene))
    }

    pub fn duplicate(&self) -> Self {
        Self(self.0.clone())
    }

    pub fn binary(
        &self,
        start: usize,
        end: usize,
        document: Option<String>,
        deferred: &[u32],
    ) -> Result<Vec<u8>, JsError> {
        Ok(self.0.binary(start, end, document.as_deref(), deferred)?)
    }
    pub fn window(&self, incoming: &CanvasCheckpoint, order: &[u32]) -> Result<Self, JsError> {
        Ok(Self(self.0.window(&incoming.0, order)?))
    }

    #[wasm_bindgen(js_name = sameOrder)]
    pub fn same_order(&self, previous: &CanvasCheckpoint) -> bool {
        self.0.same_order(&previous.0)
    }

    #[wasm_bindgen(js_name = tileBounds)]
    pub fn tile_bounds(&self, start: usize, end: usize) -> Result<Vec<f64>, JsError> {
        Ok(self.0.tile_bounds(start, end)?.to_vec())
    }

    pub fn independent(&self, start: usize, end: usize) -> bool {
        self.0.independent(start, end)
    }

    pub fn ranges(&self) -> Result<Vec<f64>, JsError> {
        Ok(self.0.ranges()?)
    }

    #[wasm_bindgen(js_name = hasDirectory)]
    pub fn has_directory(&self) -> bool {
        self.0.has_directory()
    }

    pub fn extend(&self, bytes: &[u8], plan: &[u32]) -> Result<CanvasArchive, JsError> {
        Ok(CanvasArchive(store::Archive::sparse(
            bytes,
            plan,
            Some(&self.0),
        )?))
    }

    pub fn unchanged(&self, previous: &CanvasCheckpoint, start: usize, end: usize) -> bool {
        self.0.unchanged(&previous.0, start, end)
    }
}

#[wasm_bindgen]
pub struct CanvasArchive(store::Archive);

#[wasm_bindgen]
impl CanvasArchive {
    #[wasm_bindgen(constructor)]
    pub fn new(bytes: &[u8], partial: bool) -> Result<Self, JsError> {
        Ok(Self(store::Archive::read(bytes, partial)?))
    }

    pub fn visible(ranges: &[f64], x: f64, y: f64, right: f64, bottom: f64) -> Vec<u32> {
        store::Archive::visible(ranges, x, y, right, bottom)
    }

    pub fn predict(ranges: &[f64], motion: &[f64], sizes: &[u32]) -> Vec<u32> {
        store::Archive::predict(ranges, motion, sizes)
    }

    pub fn sparse(bytes: &[u8], plan: &[u32]) -> Result<Self, JsError> {
        Ok(Self(store::Archive::sparse(bytes, plan, None)?))
    }

    pub fn leaves(bytes: &[u8], saved: &CanvasCheckpoint) -> Result<Self, JsError> {
        Ok(Self(store::Archive::leaves(bytes, &saved.0)?))
    }

    pub fn strings(&mut self) -> String {
        std::mem::take(&mut self.0.strings)
    }

    pub fn parents(&self) -> Vec<u32> {
        self.0.checkpoint.parents()
    }

    pub fn projection(&mut self) -> Vec<u32> {
        std::mem::take(&mut self.0.projection)
    }

    pub fn checkpoint(self) -> CanvasCheckpoint {
        CanvasCheckpoint(self.0.checkpoint)
    }
}
