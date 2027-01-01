//! Rules for optional layer records. File readers, tool writes and the
//! inspector use the same limits, including for sparse layer projections.
use serde_json::Value;

use super::validate_id;

mod appearance;
pub use appearance::valid_gradient_handles;
mod catalog;
pub(super) use catalog::{resource_catalog, style_fields};
mod manifest;
pub(super) use manifest::{OVERRIDE_FIELDS, check_layer, normalize_pins};
mod document;
mod vector;
pub(crate) use document::artifact_mode;
pub use document::{assets, mode};
mod interactions;
pub use interactions::{edit_link, link_slot, read as read_interactions};
mod typography;
use typography::valid_style;

fn color(v: &Value) -> bool {
    v.as_str().is_some_and(super::file::valid_color)
}
fn digest(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        s.len() == 64
            && s.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

pub fn valid_record(kind: &str, input: &Value) -> bool {
    match kind {
        "path" => vector::path(input).is_some(),
        "catalog" => catalog::catalog(input).is_some(),
        "style" => valid_style(input),
        "text" => typography::valid_text(input),
        _ => false,
    }
}

fn only(v: &Value, keys: &[&str]) -> bool {
    v.as_object()
        .is_some_and(|m| m.keys().all(|key| keys.contains(&key.as_str())))
}
fn positive(v: &Value) -> bool {
    v.as_f64().is_some_and(|n| n > 0.)
}
fn nonnegative(v: &Value) -> bool {
    v.as_f64().is_some_and(|n| n >= 0.)
}
fn unit(v: &Value) -> bool {
    v.as_f64().is_some_and(|n| (0. ..=1.).contains(&n))
}
fn id(v: &Value) -> bool {
    v.as_str().is_some_and(|s| validate_id(s).is_ok())
}
fn integer(v: &Value, min: f64, max: f64) -> bool {
    v.as_f64()
        .is_some_and(|n| n.fract() == 0. && (min..=max).contains(&n))
}
fn alignment(v: &Value) -> bool {
    matches!(v.as_str(), Some("start" | "center" | "end"))
}
fn tracks(v: &Value) -> bool {
    v.as_array().is_some_and(|a| {
        (1..=1000).contains(&a.len())
            && a.iter().all(|t| match t["sizing"].as_str() {
                Some("hug") => only(t, &["sizing"]),
                Some("fill" | "fixed") => only(t, &["sizing", "value"]) && positive(&t["value"]),
                _ => false,
            })
    })
}

fn layout(v: &Value) -> Result<(), &'static str> {
    let group = v["kind"] == "group";
    if let Some(s) = v.get("sizing")
        && !(only(s, &["width", "height"])
            && ["width", "height"]
                .iter()
                .all(|&k| s[k] == "fixed" || !group && s[k] == "fill"))
    {
        return Err("sizing");
    }
    if let Some(c) = v.get("constraints")
        && !(only(c, &["horizontal", "vertical"])
            && ["horizontal", "vertical"].iter().all(|&k| {
                alignment(&c[k]) || !group && matches!(c[k].as_str(), Some("stretch" | "scale"))
            }))
    {
        return Err("constraints");
    }
    if let Some(l) = v.get("sizeLimits") {
        if group || !only(l, &["minWidth", "minHeight", "maxWidth", "maxHeight"]) {
            return Err("limits");
        }
        for (lo, hi) in [("minWidth", "maxWidth"), ("minHeight", "maxHeight")] {
            let min = l.get(lo).map_or(Some(0.), Value::as_f64).ok_or("limits")?;
            let max = l
                .get(hi)
                .map_or(Some(f64::INFINITY), Value::as_f64)
                .ok_or("limits")?;
            if min < 0. || max < 0.001 || max < min {
                return Err("limits");
            }
        }
    }
    if let Some(cell) = v.get("gridCell")
        && !cell.as_object().is_some_and(|m| {
            m.iter().all(|(k, n)| match k.as_str() {
                "horizontal" | "vertical" => alignment(n),
                "column" | "row" | "columnSpan" | "rowSpan" => integer(n, 1., 1000.),
                _ => false,
            })
        })
    {
        return Err("cell");
    }
    let Some(a) = v.get("autoLayout") else {
        return Ok(());
    };
    let sides = ["left", "top", "right", "bottom"];
    if !only(
        a,
        &[
            "direction",
            "gap",
            "crossGap",
            "wrap",
            "grid",
            "padding",
            "align",
            "justify",
            "width",
            "height",
        ],
    ) || !matches!(
        a["direction"].as_str(),
        Some("horizontal" | "vertical" | "grid")
    ) || !nonnegative(&a["gap"])
        || !a.get("crossGap").is_none_or(nonnegative)
        || !a.get("wrap").is_none_or(Value::is_boolean)
        || a["direction"] == "grid" && (!a["grid"].is_object() || a["wrap"] == true)
        || !alignment(&a["align"])
        || !(alignment(&a["justify"]) || a["justify"] == "space-between")
        || !["width", "height"]
            .iter()
            .all(|&k| matches!(a[k].as_str(), Some("fixed" | "hug")))
        || !only(&a["padding"], &sides)
        || !sides.iter().all(|&s| nonnegative(&a["padding"][s]))
    {
        return Err("layout");
    }
    if let Some(g) = a.get("grid")
        && !(only(g, &["columns", "rows", "autoRows", "positioning"])
            && tracks(&g["columns"])
            && tracks(&g["rows"])
            && g["autoRows"].is_boolean()
            && matches!(g["positioning"].as_str(), Some("auto" | "manual")))
    {
        return Err("grid");
    }
    Ok(())
}

fn chart(c: &Value) -> bool {
    if !id(&c["link"]) || !id(&c["headline"]) {
        return false;
    }
    match c["kind"].as_str() {
        Some("dots") => {
            only(c, &["kind", "link", "headline", "markers"])
                && c["markers"]
                    .as_array()
                    .is_some_and(|items| !items.is_empty() && items.iter().all(id))
        }
        Some("columns") => {
            only(
                c,
                &[
                    "kind", "link", "headline", "columns", "primary", "height", "maximum",
                ],
            ) && positive(&c["height"])
                && positive(&c["maximum"])
                && c["columns"].as_array().is_some_and(|items| {
                    integer(&c["primary"], 0., items.len() as f64 - 1.)
                        && items.iter().all(|item| {
                            only(item, &["bar", "label"]) && id(&item["bar"]) && id(&item["label"])
                        })
                })
        }
        _ => false,
    }
}

fn scene(s: &Value) -> Result<(), &'static str> {
    const MAX: f64 = 600_000.;
    if !only(
        s,
        &[
            "duration",
            "sourceStart",
            "sourceDuration",
            "caption",
            "ratio",
            "chart",
            "portrait",
        ],
    ) || !integer(&s["duration"], 100., MAX)
        || !s.get("sourceStart").is_none_or(nonnegative)
        || !s.get("sourceDuration").is_none_or(positive)
        || s["sourceStart"].as_f64().unwrap_or_default()
            + s.get("sourceDuration")
                .unwrap_or(&s["duration"])
                .as_f64()
                .unwrap_or_default()
            > MAX + 1e-6
        || !s.get("caption").is_none_or(Value::is_string)
        || !s
            .get("ratio")
            .is_none_or(|r| matches!(r.as_str(), Some("16:9" | "9:16" | "1:1" | "4:5")))
        || !s.get("portrait").is_none_or(|p| {
            p.as_array().is_some_and(|points| {
                points.iter().all(|a| {
                    only(a, &["id", "x", "y", "at", "scale", "bleed"])
                        && id(&a["id"])
                        && a["x"].is_number()
                        && a["y"].is_number()
                        && unit(&a["at"])
                        && positive(&a["scale"])
                        && a.get("bleed").is_none_or(Value::is_boolean)
                })
            })
        })
    {
        return Err("scene");
    }
    if !s.get("chart").is_none_or(chart) {
        return Err("chart");
    }
    Ok(())
}

fn cue(c: &Value, out: bool) -> bool {
    only(
        c,
        &[
            "step", "index", "after", "delay", "easing", "effect", "exit", "scroll", "duration",
        ],
    ) && if out {
        positive(&c["duration"])
    } else {
        c.get("duration").is_none()
    } && ["step", "index"]
        .iter()
        .all(|&k| integer(&c[k], 0., 9_007_199_254_740_991.))
        && c["after"].is_boolean()
        && nonnegative(&c["delay"])
        && c.get("exit").is_none_or(Value::is_boolean)
        && c.get("scroll")
            .is_none_or(|n| n.as_f64().is_some_and(|n| (0. ..=100.).contains(&n)))
        && c.get("effect").is_none_or(|effect| {
            matches!(
                effect.as_str(),
                Some(
                    "fade"
                        | "rise"
                        | "drop"
                        | "left"
                        | "right"
                        | "grow"
                        | "pop"
                        | "move"
                        | "scroll"
                )
            )
        })
        && c.get("easing").is_none_or(|e| {
            matches!(
                e.as_str(),
                Some("linear" | "ease" | "ease-in" | "ease-out" | "ease-in-out")
            )
        })
}
fn transition(c: &Value) -> bool {
    positive(&c["step"])
        && c["effect"].is_string()
        && !matches!(c["effect"].as_str(), Some("move" | "scroll"))
}

fn motion(m: &Value) -> Result<(), &'static str> {
    let frames = m["keyframes"].as_array().ok_or("motion")?;
    if !only(m, &["duration", "loop", "keyframes", "cue", "out"])
        || frames.len() < 2
        || !positive(&m["duration"])
        || !m["loop"].is_boolean()
        || !m.get("cue").is_none_or(|c| cue(c, false))
    {
        return Err("motion");
    }
    let mut previous = -1.;
    for (i, k) in frames.iter().enumerate() {
        if !only(k, &["offset", "x", "y", "rotation", "opacity"])
            || !unit(&k["offset"])
            || !unit(&k["opacity"])
            || !["x", "y", "rotation"].iter().all(|&f| k[f].is_number())
        {
            return Err("keyframe");
        }
        let offset = k["offset"].as_f64().ok_or("keyframe")?;
        if i == 0 && offset != 0. || offset <= previous {
            return Err("order");
        }
        previous = offset;
    }
    if previous != 1. {
        return Err("order");
    }
    if let Some(out) = m.get("out") {
        let c = m.get("cue").ok_or("motion")?;
        if !cue(out, true)
            || m["loop"] == true
            || out["exit"] != true
            || !transition(out)
            || out.get("scroll").is_some()
            || if c["exit"] == true {
                !transition(c)
            } else {
                out["step"].as_f64() <= c["step"].as_f64()
            }
        {
            return Err("motion");
        }
    }
    Ok(())
}

pub fn validate_properties(v: &Value) -> Result<(), &'static str> {
    if !v.is_object() {
        return Err("shape");
    }
    if !catalog::valid_bindings(v)
        || v.get("opacity").is_some_and(|v| !unit(v))
        || v.get("visible").is_some_and(|v| !v.is_boolean())
        || v.get("locked").is_some_and(|v| !v.is_boolean())
        || v["kind"] != "text"
            && ["fontFamily", "fontWeight", "lineHeight", "letterSpacing"]
                .iter()
                .any(|k| v.get(k).is_some())
    {
        return Err("resources");
    }
    appearance::validate(v)?;
    layout(v)?;
    if let Some(m) = v.get("motion") {
        motion(m)?;
    }
    if let Some(s) = v.get("scene") {
        scene(s)?;
    }
    if let Some(c) = v.get("component")
        && !crate::components::valid_component(c)
    {
        return Err("component");
    }
    Ok(())
}
