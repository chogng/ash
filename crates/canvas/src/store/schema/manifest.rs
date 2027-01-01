//! Checks for the expanded public object table. Interactive changes use the
//! small property validators and packed controls keep their own fast reader.
use std::collections::HashSet;

use serde_json::{Value, json};

use super::{catalog, id, integer, only, positive, typography, unit, vector};
use crate::bindings::supports;
use crate::store::validate_id;

pub(in crate::store) const OVERRIDE_FIELDS: &[&str] = &[
    "name",
    "width",
    "height",
    "fill",
    "fills",
    "blendMode",
    "text",
    "fontSize",
    "strokeWidth",
    "nodes",
    "closed",
    "subpaths",
    "network",
    "fillRule",
    "strokeCap",
    "strokeAlignment",
    "cornerSmoothing",
    "strokeJoin",
    "stroke",
    "dashArray",
    "widthPoints",
    "booleanOperation",
    "crop",
    "assetId",
    "assetVersionId",
    "autoLayout",
    "sizeLimits",
    "motion",
    "interactions",
    "overflowDirection",
    "scrollPosition",
    "layoutPositioning",
    "instance",
    "visible",
    "opacity",
    "fontFamily",
    "fontWeight",
    "lineHeight",
    "letterSpacing",
    "fontStyle",
    "lineHeightUnit",
    "letterSpacingUnit",
    "textDecoration",
    "textLink",
    "textCase",
    "textAlign",
    "textDirection",
    "textWrap",
    "textTrim",
    "paragraphSpacing",
    "paragraphIndent",
    "listType",
    "fontFeatures",
    "fontVariations",
    "textRuns",
    "textAutoResize",
    "textVerticalAlign",
    "textTruncate",
    "maxLines",
    "effects",
    "layoutGuide",
];

fn author(v: &Value) -> bool {
    id(&v["authorId"])
        && v.get("authorName").is_none_or(|n| {
            n.as_str().is_some_and(|s| {
                !s.trim().is_empty()
                    && s.encode_utf16().count() <= 128
                    && !s.chars().any(char::is_control)
            })
        })
}

fn messages(v: &Value, required: bool) -> bool {
    let mut seen = HashSet::new();
    v.as_array().is_some_and(|rows| {
        (!required || !rows.is_empty())
            && rows.iter().all(|m| {
                only(m, &["id", "body", "createdAt", "authorId", "authorName"])
                    && id(&m["id"])
                    && seen.insert(m["id"].as_str().unwrap())
                    && m["body"]
                        .as_str()
                        .is_some_and(|s| !s.trim().is_empty() && s.encode_utf16().count() <= 8000)
                    && integer(&m["createdAt"], -8.64e15, 8.64e15)
                    && (m.get("authorId").is_none() && m.get("authorName").is_none() || author(m))
            })
    })
}

pub(in crate::store) fn normalize_pins(pins: &mut Value) -> Option<()> {
    let mut seen = HashSet::new();
    for pin in pins.as_array_mut()? {
        let thread = &pin["thread"];
        if !id(&pin["id"])
            || !seen.insert(pin["id"].as_str()?.to_owned())
            || !vector::point(&pin["point"])
            || !messages(&thread["messages"], true)
            || thread.get("resolved").is_some_and(|x| !x.is_boolean())
            || !thread["startedBy"].is_null() && !author(&thread["startedBy"])
        {
            return None;
        }
        *pin = json!({"id":pin["id"],"point":{"x":pin["point"]["x"],"y":pin["point"]["y"]},"thread":thread});
    }
    Some(())
}

fn overrides(v: &Value) -> bool {
    let mut seen = HashSet::new();
    v.as_array().is_some_and(|fields| {
        fields.iter().all(|field| {
            let Some(key) = field.as_str() else {
                return false;
            };
            seen.insert(key)
                && match key.split_once(':') {
                    Some(("bindings", name)) => ["frame", "text", "path"]
                        .iter()
                        .any(|kind| supports(kind, true, name)),
                    Some(("styleBindings", name)) => catalog::style_kind(name),
                    Some(("variableModes", name)) => validate_id(name).is_ok(),
                    Some(_) => false,
                    None => {
                        OVERRIDE_FIELDS.contains(&key)
                            || matches!(key, "bindings" | "styleBindings" | "variableModes")
                    }
                }
        })
    })
}

fn crop(v: &Value) -> bool {
    only(v, &["x", "y", "width", "height"])
        && [("x", "width"), ("y", "height")]
            .iter()
            .all(|&(offset, size)| {
                unit(&v[offset])
                    && positive(&v[size])
                    && v[offset].as_f64().unwrap() + v[size].as_f64().unwrap() <= 1.
            })
}

const INTERACTION_KEYS: &[&str] = &[
    "flowStart",
    "interactions",
    "overflowDirection",
    "scrollPosition",
    "layoutPositioning",
];

/// Normalize legacy single-action interactions in the same pass that checks
/// them. Leave the layer's original field order intact for rich records.
pub(in crate::store) fn check_layer(row: &mut Value) -> Option<()> {
    let kind = row["kind"].as_str()?;
    if kind == "path" {
        vector::path(row)?;
    }
    let mut interaction = json!({});
    let mut text_fields = Value::Null;
    for (field, v) in row.as_object()? {
        let valid = match field.as_str() {
            "id" | "kind" | "x" | "y" | "width" | "height" | "rotation" | "fill" | "fills"
            | "blendMode" | "motion" | "sizing" | "constraints" | "sizeLimits" | "gridCell"
            | "opacity" | "visible" | "locked" | "effects" | "layoutGuide" | "bindings"
            | "styleBindings" | "variableModes" => true,
            "name" => v.as_str()?.encode_utf16().count() <= 1024,
            "sourceId" => id(v),
            "overrides" => overrides(v),
            k if INTERACTION_KEYS.contains(&k) => {
                interaction[k] = v.clone();
                true
            }
            "comments" => messages(v, false),
            "commentsResolved" => *v == true && !row["comments"].as_array()?.is_empty(),
            "commentsStartedBy" => row.get("comments").is_some() && (v.is_null() || author(v)),
            "children" => matches!(kind, "group" | "frame"),
            "contentWidth" | "contentHeight" => kind == "group",
            "booleanOperation" => {
                kind == "group"
                    && matches!(
                        v.as_str(),
                        Some("union" | "subtract" | "intersect" | "exclude")
                    )
            }
            "clip" | "autoLayout" | "scene" | "component" => kind == "frame",
            "speakerNotes" => kind == "frame" && v.is_string(),
            "instance" => {
                kind == "frame"
                    && row.get("component").is_none()
                    && only(v, &["componentId"])
                    && id(&v["componentId"])
            }
            "imagePlaceholder" => kind == "rectangle" && *v == true,
            "assetId" | "assetVersionId" => kind == "image" && id(v),
            "crop" => kind == "image" && crop(v),
            "text" => kind == "text" && v.is_string(),
            "closed" | "nodes" | "subpaths" | "network" | "widthPoints" | "connector"
            | "strokeWidth" | "stroke" | "fillRule" | "cornerSmoothing" | "strokeAlignment"
            | "strokeJoin" | "strokeCap" | "dashArray" => kind == "path",
            k if kind == "text" => {
                if k == "textRuns" {
                    text_fields = super::style_fields()["text"].take();
                    text_fields.as_array_mut()?.extend(
                        ["fill", "textLink", "textAlign", "textDirection"]
                            .into_iter()
                            .map(Value::from),
                    );
                }
                typography::text_field(k, v, &row["text"], &text_fields)
            }
            _ => false,
        };
        if !valid {
            return None;
        }
    }
    let image = kind == "image";
    if !interaction.as_object()?.is_empty() {
        interaction["kind"] = Value::from(kind);
        let mut values = super::read_interactions(interaction)?;
        if let Some(steps) = values.get_mut("interactions") {
            row["interactions"] = steps.take();
        }
    }
    if image {
        let v = row.get_mut("crop")?;
        *v = json!({"x":v["x"],"y":v["y"],"width":v["width"],"height":v["height"]});
    }
    Some(())
}
