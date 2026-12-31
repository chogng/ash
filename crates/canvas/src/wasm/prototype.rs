use crate::scene::ScrollTree;
use wasm_bindgen::prelude::*;

use crate::prototype;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(typescript_type = "{ read(id: string): string | undefined }")]
    pub type Variables;
    #[wasm_bindgen(method)]
    fn read(this: &Variables, id: &str) -> Option<String>;
}

#[wasm_bindgen(js_name = invalidLinks)]
pub fn invalid_links(layers: &str, types: &str) -> bool {
    crate::store::invalid_links(layers, types)
}

#[wasm_bindgen(js_name = linkSlot)]
pub fn link_slot(input: &str) -> Option<usize> {
    let rows: serde_json::Value = serde_json::from_str(input).ok()?;
    crate::store::link_slot(rows.as_array()?)
}

#[wasm_bindgen(js_name = readInteractions)]
pub fn read_interactions(input: &str) -> Option<String> {
    crate::store::read_interactions(serde_json::from_str(input).ok()?).map(|v| v.to_string())
}

#[wasm_bindgen(js_name = validExpression)]
pub fn valid(input: &str) -> bool {
    serde_json::from_str(input).is_ok_and(|v| prototype::valid(&v))
}

#[wasm_bindgen(js_name = expressionType)]
pub fn infer(input: &str, variables: &str) -> Option<String> {
    let vars = serde_json::from_str(variables).ok()?;
    prototype::infer(&serde_json::from_str(input).ok()?, &vars).map(str::to_owned)
}

#[wasm_bindgen(js_name = parseExpression)]
pub fn parse(tokens: Vec<String>, variables: &str) -> Option<String> {
    let vars = serde_json::from_str::<Vec<_>>(variables).ok()?;
    Some(prototype::parse(&tokens, &vars)?.to_string())
}

#[wasm_bindgen(js_name = evaluateExpression)]
pub fn evaluate(input: &str, host: &Variables) -> Option<String> {
    let root = serde_json::from_str(input).ok()?;
    Some(
        prototype::evaluate(&root, &mut |id| serde_json::from_str(&host.read(id)?).ok())?
            .to_string(),
    )
}

#[wasm_bindgen(js_name = navigation)]
pub fn navigation(
    action: &str,
    frames: Vec<String>,
    target: Option<String>,
    history: bool,
    reset: bool,
) -> Option<String> {
    prototype::navigation(action, &frames, target.as_deref(), history, reset).map(str::to_owned)
}

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(
        typescript_type = "{ read(id: string): string | undefined; variableType(id: string): string | undefined; hasMode(collection: string, mode: string): boolean }"
    )]
    pub type Catalogue;
    #[wasm_bindgen(method, js_name = read)]
    fn read_value(this: &Catalogue, id: &str) -> Option<String>;
    #[wasm_bindgen(method, js_name = variableType)]
    fn kind(this: &Catalogue, id: &str) -> Option<String>;
    #[wasm_bindgen(method, js_name = hasMode)]
    fn contains(this: &Catalogue, collection: &str, mode: &str) -> bool;
}

impl prototype::Environment for Catalogue {
    fn read(&self, id: &str) -> Option<serde_json::Value> {
        serde_json::from_str(&self.read_value(id)?).ok()
    }

    fn variable_type(&self, id: &str) -> Option<String> {
        self.kind(id)
    }

    fn has_mode(&self, collection: &str, mode: &str) -> bool {
        self.contains(collection, mode)
    }
}

#[wasm_bindgen]
pub struct CanvasActions(prototype::Actions);

#[wasm_bindgen]
impl CanvasActions {
    #[wasm_bindgen(constructor)]
    pub fn new(input: &str) -> Result<Self, JsError> {
        Ok(Self(prototype::Actions::new(serde_json::from_str(input)?)))
    }

    pub fn resume(&mut self, host: &Catalogue) -> Option<String> {
        Some(self.0.resume(host)?.to_string())
    }
}

#[wasm_bindgen(js_name = scrollMetrics)]
pub fn metrics(rows: &[f64]) -> Result<Vec<f64>, JsError> {
    Ok(ScrollTree::new(rows)?.metrics().to_vec())
}

#[wasm_bindgen(js_name = scrollProjection)]
pub fn projection(rows: &[f64]) -> Result<Vec<f64>, JsError> {
    Ok(ScrollTree::new(rows)?.projection())
}

#[wasm_bindgen(js_name = visibleSlots)]
pub fn visible(rows: &[f64], clip: bool) -> Result<Vec<u32>, JsError> {
    Ok(ScrollTree::new(rows)?.visible(clip))
}

#[wasm_bindgen(js_name = scrollTargets)]
pub fn targets(rows: &[f64], source: usize, direct: bool) -> Result<Vec<u32>, JsError> {
    Ok(ScrollTree::new(rows)?.targets(source, direct))
}

#[wasm_bindgen(js_name = revealSlot)]
pub fn reveal(rows: &[f64], target: usize) -> Result<Vec<f64>, JsError> {
    Ok(ScrollTree::new(rows)?.reveal(target))
}

#[wasm_bindgen(js_name = scrollBy)]
pub fn scroll(
    rows: &[f64],
    target: usize,
    dx: f64,
    dy: f64,
    edge: Option<bool>,
) -> Result<Vec<f64>, JsError> {
    Ok(ScrollTree::new(rows)?.scroll(target, [dx, dy], edge))
}

#[wasm_bindgen(js_name = carryScroll)]
pub fn carry(from: &[f64], to: &[f64], names: &[u32], reset: bool) -> Result<Vec<f64>, JsError> {
    Ok(ScrollTree::new(from)?.carry(&ScrollTree::new(to)?, names, reset)?)
}
