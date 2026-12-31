use crate::Area;
use crate::Functions;
use crate::Result;
use crate::Sheet;
use crate::Value;
use js_sys::Array;
use std::collections::HashMap;
use std::rc::Rc;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(typescript_type = "object")]
    pub type Catalog;
    #[wasm_bindgen(method, structural, catch)]
    fn invoke(this: &Catalog, name: &str, args: &Array) -> std::result::Result<JsValue, JsValue>;
}

#[wasm_bindgen(js_name = compiledModule)]
pub fn compiled_module() -> JsValue {
    wasm_bindgen::module()
}

fn js(v: &Value) -> JsValue {
    match v {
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
    host: Catalog,
    signatures: HashMap<String, Signature>,
}

struct Signature {
    min: usize,
    max: usize,
}

impl BrowserFunctions {
    fn new(host: Catalog, signatures: &str) -> Result<Self> {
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
            host,
            signatures: signatures_by_name,
        })
    }
}

impl Functions for BrowserFunctions {
    fn validate(&self, name: &str, count: usize) -> Result<()> {
        let signature = self.signatures.get(name).ok_or("#NAME?")?;
        if !(signature.min..=signature.max).contains(&count) {
            return Err("#VALUE!".into());
        }
        Ok(())
    }
    fn call(&self, name: &str, args: &[Value]) -> Result<Value> {
        // A conversion failure in a native function is a formula error. Only
        // explicitly supported platform services may cross the Wasm boundary.
        if !matches!(name, "TEXT" | "VALUE" | "parseDate") {
            return Err("#VALUE!".into());
        }
        let value = self
            .host
            .invoke(name, &args.iter().map(js).collect())
            .map_err(|error| {
                Rc::<str>::from(
                    error
                        .as_string()
                        .filter(|e| e.starts_with('#'))
                        .unwrap_or_else(|| "#ERROR!".to_owned()),
                )
            })?;
        if let Some(n) = value.as_f64() {
            return Ok(Value::Number(n));
        }
        value
            .as_string()
            .map(|s| Value::Text(s.into()))
            .ok_or_else(|| "#VALUE!".into())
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

#[wasm_bindgen]
impl Worksheet {
    #[wasm_bindgen(constructor)]
    pub fn new(host: Catalog, signatures: &str) -> std::result::Result<Self, JsValue> {
        Ok(Self {
            core: Sheet::default(),
            functions: BrowserFunctions::new(host, signatures).map_err(error)?,
        })
    }

    #[wasm_bindgen(js_name = onDemand)]
    pub fn on_demand(
        host: Catalog,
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
            functions: BrowserFunctions::new(host, signatures).map_err(error)?,
        })
    }

    pub fn supports(&self, expression: &str) -> bool {
        crate::formula::parse(expression, &self.core.names, &self.functions).is_ok()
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
