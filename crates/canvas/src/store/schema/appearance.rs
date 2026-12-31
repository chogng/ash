//! Shared persistence rules for layers, reusable styles and mode overrides.
use std::collections::HashSet;

use serde_json::Value;

use super::{color, id, nonnegative, only, unit};

fn blend(v: &Value) -> bool {
    matches!(
        v.as_str(),
        Some(
            "normal"
                | "darken"
                | "multiply"
                | "plus-darker"
                | "color-burn"
                | "lighten"
                | "screen"
                | "plus-lighter"
                | "color-dodge"
                | "overlay"
                | "soft-light"
                | "hard-light"
                | "difference"
                | "exclusion"
                | "hue"
                | "saturation"
                | "color"
                | "luminosity"
        )
    )
}

fn stack(v: &Value, limit: usize, mut check: impl FnMut(&Value) -> bool) -> bool {
    let Some(items) = v.as_array() else {
        return false;
    };
    let mut ids = HashSet::new();
    items.len() <= limit
        && items.iter().all(|item| {
            id(&item["id"])
                && ids.insert(item["id"].as_str())
                && item.get("visible").is_none_or(Value::is_boolean)
                && item.get("blendMode").is_none_or(blend)
                && check(item)
        })
}

fn point(p: &Value) -> Option<[f64; 2]> {
    if !only(p, &["x", "y"]) {
        return None;
    }
    Some([p["x"].as_f64()?, p["y"].as_f64()?])
}

pub fn valid_gradient_handles([x, y, u, v, a, b]: [f64; 6]) -> bool {
    [x, y, u, v, a, b].into_iter().all(|n| n.abs() <= 10000.)
        && ((u - x) * (b - y) - (v - y) * (a - x)).abs() >= 1e-8
}

fn handles(v: &Value) -> Option<bool> {
    let [a, b, c] = v.as_array()?.as_slice() else {
        return None;
    };
    let [x, y] = point(a)?;
    let [u, v] = point(b)?;
    let [a, b] = point(c)?;
    Some(valid_gradient_handles([x, y, u, v, a, b]))
}

fn paint(p: &Value) -> bool {
    if p.get("opacity").is_some_and(|v| !unit(v)) {
        return false;
    }
    match p["type"].as_str() {
        Some("solid") => {
            only(
                p,
                &["id", "type", "visible", "opacity", "blendMode", "color"],
            ) && color(&p["color"])
        }
        Some("linear" | "radial" | "angular" | "diamond") => {
            let mut last = 0.;
            only(
                p,
                &[
                    "id",
                    "type",
                    "visible",
                    "opacity",
                    "blendMode",
                    "handles",
                    "stops",
                ],
            ) && handles(&p["handles"]) == Some(true)
                && p["stops"].as_array().is_some_and(|stops| stops.len() >= 2)
                && stack(&p["stops"], 256, |stop| {
                    if !only(stop, &["id", "position", "color"]) || !color(&stop["color"]) {
                        return false;
                    }
                    let Some(position) = stop["position"].as_f64() else {
                        return false;
                    };
                    if !(last..=1.).contains(&position) {
                        return false;
                    }
                    last = position;
                    true
                })
        }
        _ => false,
    }
}

fn shadow(v: &Value) -> bool {
    v["x"].is_number() && v["y"].is_number() && color(&v["color"])
}

pub(super) fn effects(v: &Value) -> bool {
    if v.is_object() {
        return only(v, &["x", "y", "blur", "color"]) && nonnegative(&v["blur"]) && shadow(v);
    }
    let mut counts = [0; 4];
    stack(v, 18, |e| {
        let index = match e["type"].as_str() {
            Some("drop-shadow") => 0,
            Some("inner-shadow") => 1,
            Some("layer-blur") => 2,
            Some("background-blur") => 3,
            _ => return false,
        };
        counts[index] += 1;
        if !nonnegative(&e["blur"]) {
            return false;
        }
        if index < 2 {
            counts[index] <= 8
                && only(
                    e,
                    &[
                        "id",
                        "type",
                        "visible",
                        "blur",
                        "x",
                        "y",
                        "color",
                        "spread",
                        "showBehind",
                        "blendMode",
                    ],
                )
                && shadow(e)
                && e.get("spread").is_none_or(Value::is_number)
                && e.get("showBehind")
                    .is_none_or(|b| index == 0 && b.is_boolean())
        } else {
            counts[index] == 1
                && only(e, &["id", "type", "visible", "blur", "progressive"])
                && e.get("progressive").is_none_or(|p| {
                    only(p, &["startBlur", "start", "end"])
                        && nonnegative(&p["startBlur"])
                        && point(&p["start"]).is_some()
                        && point(&p["end"]).is_some()
                })
        }
    })
}

pub(super) fn validate(v: &Value) -> Result<(), &'static str> {
    if v.get("blendMode")
        .is_some_and(|mode| mode != "pass-through" && !blend(mode))
        || v.get("fills").is_some_and(|fills| !stack(fills, 64, paint))
    {
        return Err("paint");
    }
    if v.get("effects").is_some_and(|e| !effects(e)) {
        return Err("effects");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validates_legacy_shadows_and_rejects_degenerate_gradients() {
        let id = "00000000-0000-4000-8000-000000000001";
        assert!(effects(&json!({"x":0,"y":-4,"blur":2,"color":"#00000080"})));
        let mut layer = json!({"fills":[{"type":"linear","id":id,"handles":[{"x":0,"y":0},{"x":1,"y":0},{"x":0,"y":1}],
            "stops":[{"id":id,"position":0,"color":"#ffffff"},{"id":"00000000-0000-4000-8000-000000000002","position":0,"color":"#000000"}]}]});
        assert!(validate(&layer).is_ok());
        layer["fills"][0]["handles"][2]["y"] = json!(0);
        assert_eq!(validate(&layer), Err("paint"));
        assert!(!effects(
            &json!([{"id":id,"type":"inner-shadow","x":0,"y":0,"blur":4,"color":"#000000","showBehind":false}])
        ));
    }
}
