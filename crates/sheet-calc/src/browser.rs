use crate::Area;
use crate::Functions;
use crate::Result;
use crate::Sheet;
use crate::Value;
use crate::view;
use js_sys::Array;
use std::collections::HashMap;
use std::rc::Rc;
use wasm_bindgen::prelude::*;

#[wasm_bindgen(js_name = compiledModule)]
pub fn compiled_module() -> JsValue {
    wasm_bindgen::module()
}

fn js(v: &Value) -> JsValue {
    match v {
        Value::Error(e) => JsValue::from_str(e),
        Value::Empty => JsValue::NULL,
        Value::Number(n) => JsValue::from_f64(*n),
        Value::Bool(b) => JsValue::from_bool(*b),
        Value::Text(s) => JsValue::from_str(s),
        Value::Array(rows) => {
            let result = Array::new();
            for row in rows.iter() {
                result.push(&row.iter().map(js).collect::<Array>());
            }
            result.into()
        }
    }
}

struct BrowserFunctions {
    currency: Option<String>,
    signatures: HashMap<String, Signature>,
}

struct Signature {
    min: usize,
    max: usize,
}

impl BrowserFunctions {
    fn new(signatures: &str) -> Result<Self> {
        let mut signatures_by_name = HashMap::new();
        for line in signatures.lines() {
            let (name, bounds) = line.split_once(',').ok_or("Missing function signature")?;
            let (min, max) = bounds.split_once(',').ok_or("Missing function bounds")?;
            let lower = min.parse().map_err(|_| "Invalid lower bound")?;
            let upper = if max.is_empty() {
                usize::MAX
            } else {
                max.parse().map_err(|_| "Invalid upper bound")?
            };
            signatures_by_name.insert(
                name.to_owned(),
                Signature {
                    min: lower,
                    max: upper,
                },
            );
        }
        Ok(Self {
            signatures: signatures_by_name,
            currency: None,
        })
    }
}

impl Functions for BrowserFunctions {
    fn currency(&self) -> Option<&str> {
        self.currency.as_deref()
    }
    fn validate(&self, name: &str, count: usize) -> Result<()> {
        let signature = self.signatures.get(name).ok_or("#NAME?")?;
        if !(signature.min..=signature.max).contains(&count) {
            return Err("#VALUE!".into());
        }
        Ok(())
    }
}

#[wasm_bindgen]
pub struct Worksheet {
    core: Sheet,
    functions: BrowserFunctions,
}

fn error(message: Rc<str>) -> JsValue {
    JsValue::from_str(&message)
}

#[wasm_bindgen(js_name = numericBounds)]
pub fn numeric_bounds(values: &[f64]) -> Vec<f64> {
    view::numeric_bounds(values.iter().copied()).to_vec()
}

#[wasm_bindgen]
pub struct SheetPredicate(view::Predicate);

#[wasm_bindgen]
impl SheetPredicate {
    #[wasm_bindgen(constructor)]
    pub fn new(kind: &str, value: &str, upper: &str) -> std::result::Result<Self, JsValue> {
        view::Predicate::new(kind, value, upper)
            .map(Self)
            .map_err(error)
    }

    pub fn matches(&self, text: &str) -> bool {
        self.0.matches(text)
    }
}

#[wasm_bindgen(js_name = conditionMask)]
pub fn condition_mask(
    bytes: &[u8],
    kind: &str,
    value: &str,
    upper: &str,
) -> std::result::Result<Vec<u8>, JsValue> {
    view::condition_mask(bytes, kind, value, upper).map_err(error)
}

#[wasm_bindgen]
pub struct SheetView(view::RowOrder);

#[wasm_bindgen]
impl SheetView {
    #[wasm_bindgen(constructor)]
    pub fn new(height: usize) -> std::result::Result<Self, JsValue> {
        view::RowOrder::new(height).map(Self).map_err(error)
    }

    pub fn filter(
        &mut self,
        bytes: &[u8],
        kind: &str,
        value: &str,
        upper: &str,
    ) -> std::result::Result<(), JsValue> {
        self.0.filter(bytes, kind, value, upper).map_err(error)
    }

    pub fn sort(
        &mut self,
        bytes: &[u8],
        descending: bool,
    ) -> std::result::Result<Vec<u32>, JsValue> {
        let text = self.0.sort(bytes, descending).map_err(error)?;
        Ok(vec![text.start as u32, text.end as u32])
    }

    pub fn rows(&self) -> Vec<u32> {
        self.0.rows().to_vec()
    }
}

#[wasm_bindgen]
impl Worksheet {
    #[wasm_bindgen(constructor)]
    pub fn new(signatures: &str) -> std::result::Result<Self, JsValue> {
        Ok(Self {
            core: Sheet::default(),
            functions: BrowserFunctions::new(signatures).map_err(error)?,
        })
    }

    #[wasm_bindgen(js_name = onDemand)]
    pub fn on_demand(
        signatures: &str,
        input: Option<js_sys::Function>,
    ) -> std::result::Result<Self, JsValue> {
        let core = if let Some(read) = input {
            Sheet::on_demand(Some(Box::new(move |row, col, number| {
                read.call3(
                    &JsValue::UNDEFINED,
                    &JsValue::from(row as u32),
                    &JsValue::from(col as u32),
                    &JsValue::from(number),
                )
                .ok()
                .and_then(|v| v.as_f64())
                .ok_or_else(|| "#ERROR!".into())
            })))
        } else {
            Sheet::on_demand(None)
        };
        Ok(Self {
            core,
            functions: BrowserFunctions::new(signatures).map_err(error)?,
        })
    }

    pub fn supports(&self, expression: &str) -> bool {
        crate::formula::parse(expression, &self.core.names, &self.functions).is_ok()
    }

    pub fn currency(&mut self, pattern: String) {
        self.functions.currency = Some(pattern);
    }

    pub fn pending(&self) -> usize {
        self.core.pending()
    }

    pub fn value(&mut self, row: usize, column: usize) -> JsValue {
        self.core
            .value(row, column, &self.functions)
            .map_or_else(error, |v| js(&v))
    }

    pub fn height(&mut self) -> usize {
        self.core.prepare_arrays(&self.functions);
        self.core.dimensions().0
    }

    pub fn width(&mut self) -> usize {
        self.core.prepare_arrays(&self.functions);
        self.core.dimensions().1
    }

    #[wasm_bindgen(js_name = spilledColumns)]
    pub fn spilled_columns(&mut self, row: usize) -> Vec<u32> {
        self.core.prepare_arrays(&self.functions);
        self.core.spilled_columns(row).map(|v| v as u32).collect()
    }

    pub fn range(
        &mut self,
        name: &str,
        top: usize,
        left: usize,
        bottom: usize,
        right: usize,
    ) -> std::result::Result<(), JsValue> {
        if top > bottom || left > right || bottom >= 1_000_000 || right >= 1_000_000 {
            return Err(JsValue::from_str("Invalid sheet range"));
        }
        let area = Area {
            top,
            left,
            bottom,
            right,
        };
        if name.is_empty() {
            self.core.merges.push(area);
        } else {
            self.core.names.insert(name.to_uppercase(), area);
        }
        Ok(())
    }

    pub fn begin(&mut self, bytes: &[u8]) -> std::result::Result<(), JsValue> {
        self.core.begin(bytes, &self.functions).map_err(error)
    }

    pub fn step(&mut self, limit: usize) -> bool {
        self.core.step(&self.functions, limit)
    }

    pub fn finish(&mut self) -> std::result::Result<Vec<u8>, JsValue> {
        self.core.finish().map_err(error)
    }
}
