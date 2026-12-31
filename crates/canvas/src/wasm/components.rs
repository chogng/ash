use std::cell::RefCell;

use wasm_bindgen::prelude::*;

use crate::components::Layer;
use crate::components::Patch;
use crate::components::Projection;
use crate::components::project;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(
        typescript_type = "{ read(slot: number): string; find(id: string): number | undefined; apply(slot: number, patch: string): number; equal(a: number, b: number, field: string): boolean; changes(a: number, b: number): string[]; }"
    )]
    pub type Layers;
    #[wasm_bindgen(method, catch)]
    fn read(this: &Layers, slot: u32) -> Result<String, JsValue>;
    #[wasm_bindgen(method)]
    fn find(this: &Layers, id: &str) -> Option<u32>;
    #[wasm_bindgen(method, catch)]
    fn apply(this: &Layers, slot: u32, patch: &str) -> Result<u32, JsValue>;
    #[wasm_bindgen(method)]
    fn changes(this: &Layers, first: u32, second: u32) -> Vec<String>;
    #[wasm_bindgen(method)]
    fn equal(this: &Layers, first: u32, second: u32, key: &str) -> bool;
}

// Slots are stable for one synchronous operation. Read each descriptor
// once even when several instances inherit the same definition.
struct ProjectionCache<'a> {
    host: &'a Layers,
    layers: RefCell<Vec<Option<Layer>>>,
}

impl Projection for ProjectionCache<'_> {
    type Failure = JsValue;
    fn read(&self, slot: u32) -> Result<Layer, JsValue> {
        let index = slot as usize;
        if let Some(Some(layer)) = self.layers.borrow().get(index) {
            return Ok(layer.clone());
        }
        let layer: Layer = serde_json::from_str(&self.host.read(slot)?).map_err(JsError::from)?;
        let mut cache = self.layers.borrow_mut();
        if index >= cache.len() {
            cache.resize_with(index + 1, || None);
        }
        cache[index] = Some(layer.clone());
        Ok(layer)
    }
    fn changes(&self, first: u32, second: u32) -> Vec<String> {
        self.host.changes(first, second)
    }
    fn find(&self, id: &str) -> Option<u32> {
        self.host.find(id)
    }
    fn apply(&self, slot: u32, patch: Patch) -> Result<u32, JsValue> {
        self.host
            .apply(slot, &serde_json::to_string(&patch).map_err(JsError::from)?)
    }
    fn equal(&self, first: u32, second: u32, key: &str) -> bool {
        self.host.equal(first, second, key)
    }
    fn cycle(&self) -> JsValue {
        JsError::new("componentCycle").into()
    }
}

#[wasm_bindgen(js_name = projectComponents)]
pub fn project_components(
    layers: &Layers,
    roots: &[u32],
    operation: &str,
) -> Result<Vec<u32>, JsValue> {
    project(
        &ProjectionCache {
            host: layers,
            layers: RefCell::default(),
        },
        roots,
        serde_json::from_str(operation).map_err(JsError::from)?,
    )
}

#[wasm_bindgen(js_name = componentLinkChecks)]
pub fn component_link_checks(
    layers: &Layers,
    roots: &[u32],
    forbidden: Option<String>,
) -> Result<Vec<u8>, JsValue> {
    let cache = ProjectionCache {
        host: layers,
        layers: RefCell::default(),
    };
    crate::components::link_checks(&cache, roots, forbidden.as_deref())
        .map(|result| result.map(u8::from))
        .collect()
}

#[wasm_bindgen(js_name = validComponents)]
pub fn valid_components(
    #[wasm_bindgen(
        unchecked_param_type = "{ read(slot: number): string; find(id: string): number | undefined; }"
    )]
    layers: &Layers,
    roots: &[u32],
) -> Result<bool, JsValue> {
    crate::components::validate(
        &ProjectionCache {
            host: layers,
            layers: RefCell::default(),
        },
        roots,
    )
}
