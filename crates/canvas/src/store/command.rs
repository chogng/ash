//! Layer construction and transforms. The caller supplies UUIDs, localized
//! labels and compact metadata. Retain controls and media in the projection.
use serde_json::Value;
use serde_json::json;

use super::invalid;
use crate::Error;
use crate::scene::Frame;

fn create(input: &Value) -> Result<Value, Error> {
    let [x, y]: [f64; 2] =
        serde_json::from_value(input["center"].clone()).map_err(|_| invalid())?;
    let kind = input["kind"].as_str().ok_or_else(invalid)?;
    let (w, h, fill) = match kind {
        "frame" => (640., 480., "#ffffff"),
        "text" => (240., 80., "#808080"),
        "path" | "ellipse" | "rectangle" => (120., 80., "#808080"),
        _ => return Err(Error::InvalidBatch),
    };
    let mut result = json!({"id":input["id"],"x":x-w/2.,"y":y-h/2.,"width":w,"height":h,"rotation":0,"fill":fill,"kind":kind});
    match kind {
        "frame" => {
            result["clip"] = json!(true);
            result["children"] = json!([]);
        }
        "text" => {
            result["text"] = input["text"].clone();
            result["fontSize"] = json!(24);
            result["textAutoResize"] = json!("width");
        }
        "path" => {
            result["closed"] = json!(false);
            result["strokeWidth"] = json!(2);
            result["nodes"] = json!([
                {"x":0,"y":0.5,"incoming":{"x":0,"y":0.5},"outgoing":{"x":0.25,"y":0}},
                {"x":1,"y":0.5,"incoming":{"x":0.75,"y":1},"outgoing":{"x":1,"y":0.5}}
            ]);
        }
        _ => {}
    }
    Ok(result)
}

fn container(input: &Value) -> Result<Value, Error> {
    let frames: Vec<[f64; 5]> =
        serde_json::from_value(input["frames"].clone()).map_err(|_| Error::InvalidBatch)?;
    if frames.is_empty() {
        return Err(Error::InvalidBatch);
    }
    let [x, y, w, h, _] = Frame::union(frames.iter().copied().map(Frame::from)).values();
    let op = input["type"].as_str().ok_or_else(invalid)?;
    let existing = frames.len() == 1 && input["first"]["kind"] == "frame";
    let mut fields = json!({});
    if !existing {
        fields = json!({"x":x,"y":y,"width":w,"height":h,"id":input["id"],"kind":"frame","rotation":0,"fill":"#ffffff00","clip":false});
    }
    let inset = if op == "componentSet" { 24. } else { 0. };
    match op {
        "componentSet" if frames.len() > 1 => {
            fields["width"] = Value::from(w + 2. * inset);
            fields["height"] = Value::from(h + 2. * inset);
            fields["component"] = json!({"kind":"set","properties":[input["property"]]});
            fields["name"] = input["label"].clone();
        }
        "component" => {
            if !existing {
                fields["name"] = input["first"]["name"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .map_or_else(|| input["label"].clone(), Value::from);
            }
            fields["component"] = json!({"kind":"main"});
        }
        "layout" => {
            if input["first"]["autoLayout"].is_null() || !existing {
                let size = if existing { "fixed" } else { "hug" };
                fields["autoLayout"] = json!({"direction":"horizontal","gap":12,"padding":{"top":12,"right":12,"bottom":12,"left":12},"align":"start","justify":"start","width":size,"height":size});
            }
        }
        "group" if frames.len() > 1 => {
            let operation = &input["operation"];
            let appearance = if operation == "subtract" {
                &input["first"]
            } else {
                &input["last"]
            };
            fields = json!({"x":x,"y":y,"width":w,"height":h,"id":input["id"],"kind":"group","rotation":0,"fill":appearance["fill"]});
            if !operation.is_null() {
                if !matches!(
                    operation.as_str(),
                    Some("subtract" | "union" | "intersect" | "exclude")
                ) {
                    return Err(Error::InvalidBatch);
                }
                fields["booleanOperation"] = operation.clone();
                for key in [
                    "fills",
                    "blendMode",
                    "opacity",
                    "effects",
                    "bindings",
                    "styleBindings",
                ] {
                    if let Some(value) = appearance.get(key) {
                        let mut value = value.clone();
                        if let Some(map) = value.as_object_mut() {
                            match key {
                                "bindings" => map.retain(|k, _| k == "fill" || k == "opacity"),
                                "styleBindings" => map.retain(|k, _| k == "fill" || k == "effect"),
                                _ => (),
                            }
                        }
                        fields[key] = value;
                    }
                }
            }
            fields["contentWidth"] = Value::from(w);
            fields["contentHeight"] = Value::from(h);
        }
        _ => return Err(Error::InvalidBatch),
    }
    Ok(
        json!({"existing":existing,"fields":fields,"positions":frames.iter().map(|f|[f[0]-x+inset,f[1]-y+inset]).collect::<Vec<_>>()}),
    )
}

/// Compute the selection transform once, including keyframe origins and the
/// nested content scale. A group already scales its subtree at render time.
pub fn transform(rows: &mut [f64], options: &[f64]) -> Result<(), Error> {
    let (&scale, args) = options.split_first().ok_or_else(invalid)?;
    if scale <= 0. || !options.iter().all(|v| v.is_finite()) {
        return Err(Error::InvalidBatch);
    }
    let (rows, tail) = rows.as_chunks_mut::<8>();
    if !tail.is_empty() {
        return Err(Error::InvalidBatch);
    }
    let (center, owner, relative) = match args {
        [] => {
            let [x, y, w, h, _] = Frame::union(
                rows.iter()
                    .filter(|row| row[5] == 0.)
                    .map(|&[x, y, w, h, r, ..]| Frame::from([x, y, w, h, r])),
            )
            .values();
            ([x + w / 2., y + h / 2.], None, false)
        }
        &[x, y] => ([x, y], None, false),
        &[x, y, w, h, r, relative] => ([0.; 2], Some(Frame::from([x, y, w, h, r])), relative != 0.),
        _ => return Err(Error::InvalidBatch),
    };
    let factor = if relative { 1. / scale } else { scale };
    // Bit zero marks local coordinates. Bit one excludes keyframes from the union.
    for row in rows {
        let [x, y, w, h, r, flags, stroke, _] = *row;
        let root = matches!(flags, 0. | 2.);
        let frame = Frame::from([x, y, w, h, r]);
        let next = match (root, owner) {
            (true, Some(p)) if relative => frame.relative_to(p, scale),
            (true, Some(p)) => frame.placed(p, scale),
            (true, None) => frame.scaled(center, factor),
            _ => frame.scaled([0., 0.], factor),
        };
        row[..5].copy_from_slice(&next.values());
        row[6] = if relative {
            stroke / scale
        } else {
            stroke * scale
        };
        row[7] = factor;
        if !row.iter().all(|v| v.is_finite()) {
            return Err(invalid());
        }
    }
    Ok(())
}

pub fn command(input: &Value) -> Result<Value, Error> {
    match input["type"].as_str() {
        Some("matchVariant") => Ok(json!(crate::components::match_variant(input))),
        Some("create") => create(input),
        Some("link") => super::schema::edit_link(input).ok_or(Error::InvalidBatch),
        Some("edit") => Ok(crate::components::literal_edit(input)),
        Some("layout" | "component" | "componentSet" | "group") => container(input),
        _ => Err(Error::InvalidBatch),
    }
}
