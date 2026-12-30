use wasm_bindgen::prelude::*;

use crate::Document;
use crate::Edit;
use crate::Id;

#[wasm_bindgen]
pub struct CanvasDocument(Document);

#[wasm_bindgen]
impl CanvasDocument {
    #[wasm_bindgen(constructor)]
    pub fn new(manifest: &str) -> Result<CanvasDocument, JsError> {
        Ok(Self(Document::open(manifest)?))
    }

    #[wasm_bindgen(getter)]
    pub fn version(&self) -> String {
        self.0.version()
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

    pub fn translate(&mut self, base: &str, id: String, dx: f64, dy: f64) -> Result<bool, JsError> {
        let id = Id::try_from(id)?;
        Ok(self.0.apply(base, [Edit::Translate { id, dx, dy }])?)
    }

    pub fn apply(&mut self, base: &str, edits: &str) -> Result<bool, JsError> {
        Ok(self.0.apply_json(base, edits)?)
    }

    pub fn undo(&mut self, base: &str) -> Result<bool, JsError> {
        Ok(self.0.undo(base)?)
    }

    pub fn redo(&mut self, base: &str) -> Result<bool, JsError> {
        Ok(self.0.redo(base)?)
    }
}
