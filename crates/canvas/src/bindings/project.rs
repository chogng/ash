//! Project only a layer's subscribed values. Opaque paints and text styles
//! stay with the host. The result identifies which source fields to copy.
use serde_json::Value;
use serde_json::json;

use super::normalize;

pub fn supports(kind: &str, layout: bool, key: &str) -> bool {
    match key {
        "text" | "fontFamily" | "fontSize" | "fontWeight" | "lineHeight" | "letterSpacing" => {
            kind == "text"
        }
        "strokeWidth" => kind == "path",
        "gap" | "crossGap" | "paddingTop" | "paddingRight" | "paddingBottom" | "paddingLeft" => {
            kind == "frame" && layout
        }
        "width" | "height" | "minWidth" | "maxWidth" | "minHeight" | "maxHeight" => kind != "group",
        "fill" | "opacity" | "visible" => true,
        _ => false,
    }
}

fn changed(values: &Value) -> bool {
    values
        .as_object()
        .is_some_and(|pairs| pairs.values().any(|v| v[0] != v[1]))
}

fn pinned(style: &Value, key: &str) -> bool {
    style["overrides"]
        .as_array()
        .is_some_and(|keys| keys.iter().any(|k| k == key))
}

fn assignments(input: &Value, style: &Value, direct: bool, limits: &mut Value) -> Value {
    let mut set = json!({});
    if let Some(pairs) = style["bindings"].as_object() {
        for (key, pair) in pairs {
            let run = style["run"].is_number();
            if pair[0].is_null()
                || pinned(style, key)
                || !run
                    && !supports(
                        input["kind"].as_str().unwrap_or_default(),
                        input["layout"] == true,
                        key,
                    )
            {
                continue;
            }
            // An unchanged bound dimension may already be sized by a parent.
            if direct
                && input["compare"] == true
                && matches!(key.as_str(), "width" | "height")
                && pair[0] == pair[1]
            {
                continue;
            }
            let value = match pair[0].as_f64() {
                Some(n) => Value::from(normalize(key, n)),
                None => pair[0].clone(),
            };
            if !run
                && matches!(
                    key.as_str(),
                    "minWidth" | "minHeight" | "maxWidth" | "maxHeight"
                )
            {
                limits[key] = value.clone();
            }
            set[key] = value;
        }
    }
    set
}

/// Apply named styles first, explicit property bindings second and text
/// overrides last. Mode changes skip subscribers with equal resolved inputs.
pub fn project(input: &Value) -> Value {
    let styles = input["styles"].as_array().map_or(&[][..], Vec::as_slice);
    if input["compare"] == true
        && !changed(&input["bindings"])
        && !styles
            .iter()
            .any(|s| s["mode"] != s["previous"] || changed(&s["bindings"]))
    {
        return Value::Null;
    }
    let mut limits = input["limits"].clone();
    let mut output = Vec::with_capacity(styles.len());
    for (index, style) in styles.iter().enumerate() {
        if style["kind"] != style["expected"] {
            continue;
        }
        let fields: Vec<_> = style["fields"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|key| !pinned(style, key))
            .collect();
        let mut item = json!({"index":index,"copy":fields});
        let mode = style["mode"]
            .as_str()
            .or_else(|| style["fallback"].as_str());
        if let Some(mode) = mode
            && style["modes"]
                .as_array()
                .is_some_and(|a| a.iter().any(|v| v == mode))
        {
            item["mode"] = Value::from(mode);
        }
        item["set"] = assignments(input, style, false, &mut limits);
        output.push(item);
    }
    let mut set = assignments(input, input, true, &mut limits);
    for (low, high) in [("minWidth", "maxWidth"), ("minHeight", "maxHeight")] {
        if let (Some(min), Some(max)) = (limits[low].as_f64(), limits[high].as_f64())
            && max < min
        {
            set[high] = Value::from(min);
        }
    }
    json!({"styles":output,"set":set})
}
