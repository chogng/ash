use serde::Deserialize;
use serde_json::Value;

use super::Result;
use super::remove_field;

const INVALID: &str = "invalidBinding";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Binding {
    pub id: String,
    system: String,
    color: Option<String>,
    style: Option<String>,
    mode: Option<String>,
    effect: Option<String>,
    measurement: Option<Measurement>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Measurement {
    property: String,
    token: String,
}

fn named<'a>(items: &'a Value, key: &str, kind: &str, name: &str) -> Result<&'a Value> {
    let mut matches = items
        .as_array()
        .ok_or(INVALID)?
        .iter()
        .filter(|item| item[key] == kind && item["name"] == name);
    let result = matches.next().ok_or(INVALID)?;
    if matches.next().is_some() {
        return Err(INVALID);
    }
    Ok(result)
}

impl Binding {
    pub fn apply(&self, shape: &mut Value, resources: &Value) -> Result<()> {
        let library = resources["libraries"]
            .as_array()
            .ok_or(INVALID)?
            .iter()
            .find(|lib| lib["enabled"] == true && lib["id"] == self.system)
            .ok_or(INVALID)?;
        let system = &library["document"]["resources"];
        if self.color.is_none()
            && self.style.is_none()
            && self.mode.is_none()
            && self.effect.is_none()
            && self.measurement.is_none()
        {
            return Err(INVALID);
        }
        if let Some(name) = &self.color {
            if shape["kind"] == "image" {
                return Err(INVALID);
            }
            let color = named(&system["variables"], "type", "color", name)?;
            shape["bindings"]["fill"] = color["id"].clone();
            if let Some(styles) = shape.get_mut("styleBindings") {
                remove_field(styles, "fill");
            }
        }
        if let Some(name) = &self.style {
            if shape["kind"] != "text" {
                return Err(INVALID);
            }
            let style = named(&system["styles"], "kind", "text", name)?;
            shape["styleBindings"]["text"] = style["id"].clone();
            if let Some(bindings) = shape.get_mut("bindings") {
                for key in style["values"].as_object().ok_or(INVALID)?.keys() {
                    remove_field(bindings, key);
                }
            }
        }
        if let Some(name) = &self.mode {
            let mut found = false;
            for collection in system["collections"].as_array().ok_or(INVALID)? {
                for mode in collection["modes"]
                    .as_array()
                    .ok_or(INVALID)?
                    .iter()
                    .filter(|m| m["name"] == *name)
                {
                    shape["variableModes"][collection["id"].as_str().ok_or(INVALID)?] =
                        mode["id"].clone();
                    found = true;
                }
            }
            if !found {
                return Err(INVALID);
            }
        }
        if let Some(name) = &self.effect {
            let style = named(&system["styles"], "kind", "effect", name)?;
            shape["styleBindings"]["effect"] = style["id"].clone();
        }
        if let Some(Measurement { property, token }) = &self.measurement {
            let variable = named(&system["variables"], "type", "number", token)?;
            let supported = match property.as_str() {
                "width" | "height" | "minWidth" | "minHeight" | "maxWidth" | "maxHeight" => {
                    shape["kind"] != "group"
                }
                "lineHeight" | "fontSize" | "letterSpacing" => shape["kind"] == "text",
                "strokeWidth" => shape["kind"] == "path",
                "gap" | "crossGap" | "paddingTop" | "paddingRight" | "paddingBottom"
                | "paddingLeft" => shape["kind"] == "frame" && shape.get("autoLayout").is_some(),
                _ => return Err(INVALID),
            };
            if !supported {
                return Err("invalidMeasurement");
            }
            shape["bindings"][property] = variable["id"].clone();
        }
        Ok(())
    }
}
