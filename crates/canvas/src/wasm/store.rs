//! Keep the host's frozen projection with each Rust root. An undo restores the
//! same view objects even for materialized paths and intermediate import states.

use wasm_bindgen::prelude::*;

use super::CanvasFrames;
use crate::Error;
use crate::store;
use crate::store::Prepared;
use crate::store::Store;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(
        typescript_type = "{ text(shape: string, width: number, height: number, auto: boolean, wrap: boolean): Float64Array; project(input: string): unknown }"
    )]
    pub type ToolHost;

    #[wasm_bindgen(method, catch)]
    fn project(this: &ToolHost, input: &str) -> Result<JsValue, JsValue>;

    #[wasm_bindgen(method, catch)]
    fn text(
        this: &ToolHost,
        shape: &str,
        width: f64,
        height: f64,
        auto: bool,
        wrap: bool,
    ) -> Result<Box<[f64]>, JsValue>;
}

fn measure_text(
    host: &ToolHost,
) -> impl FnMut(&serde_json::Value, [f64; 2], bool, bool) -> Result<[f64; 2], Error> + '_ {
    |shape, [width, height], auto, wrap| {
        host.text(&shape.to_string(), width, height, auto, wrap)
            .map_err(|_| Error::InvalidDocument)?
            .as_ref()
            .try_into()
            .map_err(|_| Error::InvalidDocument)
    }
}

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
impl CanvasWrite {
    #[wasm_bindgen(getter)]
    pub fn projection(&self) -> Result<JsValue, JsError> {
        Ok(self
            .0
            .as_ref()
            .ok_or(Error::StaleVersion)?
            .projection()
            .clone())
    }
}

#[wasm_bindgen]
impl CanvasStore {
    #[wasm_bindgen(js_name = openDraft)]
    pub fn open_draft(manifest: &str) -> Result<Self, JsError> {
        Ok(Self(Store::open_manifest(
            serde_json::from_str(manifest)?,
            JsValue::UNDEFINED,
        )?))
    }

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

    #[wasm_bindgen(js_name = retainSelection)]
    pub fn retain_selection(&self, selection: &mut super::view::CanvasSelection) -> bool {
        self.0.retain_selection(&mut selection.0)
    }

    pub fn locked(&self, id: &str, include_self: bool) -> bool {
        self.0.locked(id, include_self)
    }

    #[wasm_bindgen(js_name = reconcileLinks)]
    pub fn reconcile_links(&self, input: &str) -> Result<String, JsError> {
        Ok(self.0.reconcile_links(input)?)
    }

    #[wasm_bindgen(js_name = independentPositions)]
    pub fn independent_positions(&self) -> bool {
        self.0.independent_positions()
    }

    #[wasm_bindgen(js_name = selectionCapabilities)]
    pub fn selection_capabilities(&self, selection: &super::view::CanvasSelection) -> String {
        self.0.selection_capabilities(&selection.0)
    }

    #[wasm_bindgen(js_name = selectionPlan)]
    pub fn selection_plan(&self, base: &str, slots: &[u32]) -> Result<String, JsError> {
        Ok(self.0.selection_plan(base, slots)?)
    }

    #[wasm_bindgen(js_name = modeLayout)]
    pub fn mode_layout(&self, base: &str, changed: &[u32]) -> Result<Vec<u32>, JsError> {
        Ok(self.0.mode_layout(base, changed)?)
    }

    #[wasm_bindgen(js_name = modeRoutes)]
    pub fn mode_routes(
        &self,
        base: &str,
        connectors: &[u32],
        changes: &[f64],
    ) -> Result<Vec<u32>, JsError> {
        Ok(self.0.mode_routes(base, connectors, changes)?)
    }

    #[wasm_bindgen(js_name = modePlan)]
    pub fn mode_plan(
        &self,
        base: &str,
        slots: &[u32],
        subscribers: &[u32],
        collection: &str,
        mode: &str,
    ) -> Result<String, JsError> {
        Ok(self
            .0
            .mode_plan(base, slots, subscribers, collection, mode)?)
    }

    #[wasm_bindgen(js_name = planEdit)]
    pub fn plan_edit(&self, base: &str, slots: &[u32], command: &str) -> Result<String, JsError> {
        Ok(self.0.plan_edit(base, slots, command)?)
    }

    /// Resolve a literal proposal before exposing its write handle to the pane.
    #[wasm_bindgen(js_name = prepareEditor)]
    pub fn prepare_editor(
        &self,
        base: &str,
        input: &str,
        layers: bool,
        projection: JsValue,
        host: &ToolHost,
    ) -> Result<CanvasWrite, JsValue> {
        let edit = if layers {
            self.0.prepare_layers(base, input, projection)
        } else {
            self.0.prepare(base, input, projection)
        }
        .map_err(JsError::from)?;
        let Some(plan) = self
            .0
            .resolve_editor(&edit, &mut measure_text(host))
            .map_err(JsError::from)?
        else {
            return Ok(CanvasWrite(Some(edit)));
        };
        let projection = host.project(plan.input())?;
        Ok(CanvasWrite(Some(plan.prepare(projection))))
    }

    /// Project a checked transaction once. The host never serializes the tree
    /// back into Rust and cannot publish a failed projection.
    #[wasm_bindgen(js_name = prepareTools)]
    pub fn prepare_tools(
        &self,
        base: &str,
        kind: &str,
        edits: &str,
        images: &str,
        resources: Option<String>,
        host: &ToolHost,
    ) -> Result<CanvasWrite, JsValue> {
        if resources.is_none()
            && !self.projection(0).is_undefined()
            && let Some(delta) = self
                .0
                .position_changes(base, kind, edits, images)
                .map_err(JsError::from)?
        {
            let input = delta.to_string();
            let projection = host.project(&input)?;
            return Ok(self.prepare_layers(base, &input, projection)?);
        }
        let resources = if let Some(input) = resources {
            let mut file = serde_json::json!({"resources":serde_json::from_str::<serde_json::Value>(&input).map_err(JsError::from)?});
            store::resolve_libraries(&mut file).map_err(JsError::from)?;
            Some(file["resources"].take())
        } else {
            None
        };
        let file = self
            .0
            .resolve_tools(
                base,
                kind,
                edits,
                images,
                resources,
                &mut measure_text(host),
            )
            .map_err(JsError::from)?;
        let projection = host.project(&file.to_string())?;
        Ok(CanvasWrite(Some(
            self.0
                .prepare_manifest(base, file, projection)
                .map_err(JsError::from)?,
        )))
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

#[wasm_bindgen(js_name = textReplacement)]
pub fn text_replacement(previous: &str, text: &str) -> Vec<u32> {
    store::text::replacement(previous, text)
        .map(|n| n as u32)
        .to_vec()
}

#[wasm_bindgen(js_name = textSegments)]
pub fn text_segments(input: &[u32], start: u32, end: u32) -> Result<Vec<u32>, JsError> {
    let (rows, rest) = input.as_chunks::<2>();
    if !rest.is_empty() {
        return Err(crate::Error::InvalidBatch.into());
    }
    Ok(store::text::segments(rows, start, end))
}

#[wasm_bindgen(js_name = textLayer)]
pub fn text_layer(input: &str) -> Result<String, JsError> {
    Ok(store::text::layer(&serde_json::from_str(input)?)?.to_string())
}

#[wasm_bindgen(js_name = textActive)]
pub fn text_active(
    format: &str,
    weight: f64,
    style: &str,
    decoration: Option<String>,
    linked: bool,
) -> bool {
    store::text::active(format, weight, style, decoration.as_deref(), linked)
}

#[wasm_bindgen(js_name = textToggle)]
pub fn text_toggle(base: &str, format: &str, enable: bool) -> Result<String, JsError> {
    Ok(store::text::toggle(
        &serde_json::Value::Null,
        &serde_json::from_str(base)?,
        format,
        enable,
    )
    .to_string())
}

#[wasm_bindgen(js_name = editTextRuns)]
pub fn edit_text_runs(
    length: usize,
    start: usize,
    end: usize,
    next_end: usize,
    input: &str,
) -> Result<String, JsError> {
    let data: serde_json::Value = serde_json::from_str(input)?;
    let runs = data["runs"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let result = if data.get("patch").is_some() || data.get("toggle").is_some() {
        store::text::format(length, start, end, runs, &data)?
    } else {
        store::text::splice(
            length,
            [start, end, next_end],
            runs,
            data["inserted"].as_array().map(Vec::as_slice),
            data.get("style"),
        )?
    };
    Ok(serde_json::to_string(&result)?)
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

#[wasm_bindgen(js_name = copyLinks)]
pub fn copy_links(input: &str, ids: &str) -> Result<String, JsError> {
    Ok(store::copy_links(input, ids)?)
}

#[wasm_bindgen(js_name = invalidLayerProperty)]
pub fn invalid_layer_property(input: &str) -> Option<String> {
    match serde_json::from_str(input) {
        Ok(value) => store::validate_properties(&value).err().map(str::to_owned),
        Err(_) => Some("shape".to_owned()),
    }
}

#[wasm_bindgen(js_name = documentMode)]
pub fn document_mode(input: &str) -> String {
    serde_json::from_str(input)
        .map_or("document", |v| store::mode(&v))
        .to_owned()
}

#[wasm_bindgen(js_name = canvasAssets)]
pub fn assets(input: &str) -> String {
    serde_json::from_str(input)
        .ok()
        .and_then(|v| store::assets(&v))
        .unwrap_or("asset")
        .to_owned()
}

#[wasm_bindgen(js_name = validCanvasRecord)]
pub fn valid_canvas_record(kind: &str, input: &str) -> bool {
    serde_json::from_str(input).is_ok_and(|record| store::valid_record(kind, &record))
}

#[wasm_bindgen(js_name = layerCommand)]
pub fn command(input: &str) -> Result<String, JsError> {
    Ok(store::command(&serde_json::from_str(input)?)?.to_string())
}

#[wasm_bindgen(js_name = transformLayers)]
pub fn transform(rows: &mut [f64], options: &[f64]) -> Result<(), JsError> {
    Ok(store::transform(rows, options)?)
}
