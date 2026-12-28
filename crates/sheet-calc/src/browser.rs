use crate::Area;
use crate::Functions;
use crate::LIMIT;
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

fn scalar(v: &JsValue) -> Result<Value> {
    if let Some(n) = v.as_f64() {
        return Ok(Value::Number(n));
    }
    if let Some(b) = v.as_bool() {
        return Ok(Value::Bool(b));
    }
    if let Some(s) = v.as_string() {
        return Ok(Value::Text(s.into()));
    }
    if v.is_null() {
        return Ok(Value::Empty);
    }
    Err("#VALUE!".into())
}

struct BrowserFunctions {
    host: Catalog,
    arities: HashMap<String, (usize, usize)>,
}

impl BrowserFunctions {
    fn new(host: Catalog, signatures: &str) -> Result<Self> {
        let mut arities = HashMap::new();
        for line in signatures.lines() {
            let (name, bounds) = line.split_once(',').ok_or("Missing function signature")?;
            let (min, max) = bounds.split_once(',').ok_or("Missing function bounds")?;
            let lower = min.parse().map_err(|_| "Invalid lower bound")?;
            let upper = if max.is_empty() {
                usize::MAX
            } else {
                max.parse().map_err(|_| "Invalid upper bound")?
            };
            arities.insert(name.to_owned(), (lower, upper));
        }
        Ok(Self { host, arities })
    }
}

impl Functions for BrowserFunctions {
    fn validate(&self, name: &str, count: usize) -> Result<()> {
        let &(min, max) = self.arities.get(name).ok_or("#NAME?")?;
        if !(min..=max).contains(&count) {
            return Err("#VALUE!".into());
        }
        Ok(())
    }
    fn call(&self, name: &str, args: &[Value]) -> Result<Value> {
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
        if !Array::is_array(&value) {
            return scalar(&value);
        }
        let rows = Array::from(&value);
        let mut data = Vec::new();
        let mut width = None;
        for row in rows.iter() {
            if !Array::is_array(&row) {
                return Err("#VALUE!".into());
            }
            let cells = Array::from(&row);
            let n = cells.length() as usize;
            if n == 0
                || n.saturating_mul(rows.length() as usize) > LIMIT
                || *width.get_or_insert(n) != n
            {
                return Err("#VALUE!".into());
            }
            data.push(
                cells
                    .iter()
                    .map(|v| scalar(&v))
                    .collect::<Result<Vec<_>>>()?,
            );
        }
        if data.is_empty() {
            return Err("#VALUE!".into());
        }
        Ok(Value::Array(Rc::new(data)))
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
