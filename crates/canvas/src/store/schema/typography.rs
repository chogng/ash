//! Persisted character styles use UTF-16 offsets even in native tools.
use serde_json::Value;

use super::{color, id, integer, nonnegative, only, positive};

fn style_field(key: &str, v: &Value) -> bool {
    match key {
        "fontFamily" => v.as_str().is_some_and(|s| {
            !s.trim().is_empty() && s.encode_utf16().count() <= 256 && !s.bytes().any(|b| b < 32)
        }),
        "fontSize" => positive(v),
        "fontWeight" => positive(v) && v.as_f64().is_some_and(|n| n <= 1000.),
        "lineHeight" | "paragraphSpacing" => nonnegative(v),
        "paragraphIndent" | "letterSpacing" => v.is_number(),
        "fontFeatures" | "fontVariations" => v.as_object().is_some_and(|tags| {
            tags.len() <= 64
                && tags.iter().all(|(tag, n)| {
                    tag.len() == 4
                        && tag.bytes().all(|b| b.is_ascii_alphanumeric())
                        && if key == "fontFeatures" {
                            integer(n, 0., f64::MAX)
                        } else {
                            n.is_number()
                        }
                })
        }),
        "fill" => color(v),
        // URL resolution and allowed protocols belong to the host.
        "textLink" => v.is_string(),
        "textWrap" => matches!(v.as_str(), Some("auto" | "balance" | "pretty")),
        "textTrim" => matches!(v.as_str(), Some("none" | "cap-height")),
        "fontStyle" => matches!(v.as_str(), Some("normal" | "italic")),
        "lineHeightUnit" | "letterSpacingUnit" => matches!(v.as_str(), Some("px" | "percent")),
        "textDecoration" => matches!(
            v.as_str(),
            Some("none" | "underline" | "line-through" | "underline line-through")
        ),
        "textCase" => matches!(
            v.as_str(),
            Some("original" | "upper" | "lower" | "title" | "small-caps")
        ),
        "textAlign" => matches!(v.as_str(), Some("left" | "center" | "right" | "justify")),
        "textDirection" => matches!(v.as_str(), Some("auto" | "ltr" | "rtl")),
        "listType" => matches!(v.as_str(), Some("none" | "bullet" | "number")),
        _ => false,
    }
}

pub fn valid_style(v: &Value) -> bool {
    v.as_object()
        .is_some_and(|m| m.iter().all(|(k, v)| style_field(k, v)))
}

fn valid_runs(runs: &Value, text: &Value, fields: &Value) -> bool {
    let Some(rows) = runs.as_array() else {
        return false;
    };
    if rows.len() > 10_000 {
        return false;
    }
    // The browser can pass the length of BMP-only text, where every UTF-16
    // index is a scalar boundary. Astral runs require the actual string.
    let length = text.as_u64();
    let mut chars = text.as_str().unwrap_or_default().chars();
    if length.is_none() && !text.is_string() {
        return false;
    }
    let mut offset = 0;
    for run in rows {
        if !only(run, &["start", "end", "style", "styleId", "overrides"])
            || !valid_style(&run["style"])
            || run.get("styleId").is_some_and(|v| !id(v))
            || run.get("overrides").is_some_and(|v| {
                run.get("styleId").is_none()
                    || !v.as_array().is_some_and(|a| {
                        a.iter()
                            .all(|k| fields.as_array().is_some_and(|fields| fields.contains(k)))
                    })
            })
        {
            return false;
        }
        for key in ["start", "end"] {
            let Some(target) = run[key].as_u64() else {
                return false;
            };
            if key == "end" && offset == target {
                return false;
            }
            if let Some(len) = length {
                if target < offset || target > len {
                    return false;
                }
                offset = target;
                continue;
            }
            while offset < target {
                let Some(ch) = chars.next() else { return false };
                offset += ch.len_utf16() as u64;
            }
            if offset != target {
                return false;
            }
        }
    }
    true
}

pub(super) fn text_field(key: &str, value: &Value, text: &Value, fields: &Value) -> bool {
    match key {
        "textLink" => false,
        "textAutoResize" => matches!(value.as_str(), Some("width" | "height" | "none")),
        "textVerticalAlign" => matches!(value.as_str(), Some("top" | "center" | "bottom")),
        "textTruncate" => value.is_boolean(),
        "maxLines" => integer(value, 1., 10_000.),
        "textRuns" => valid_runs(value, text, fields),
        _ => style_field(key, value),
    }
}

/// Inspect the small style projection. Plain layers never send the text body.
pub fn valid_text(input: &Value) -> bool {
    let v = &input["properties"];
    v.as_object().is_some_and(|m| {
        m.iter()
            .all(|(key, value)| text_field(key, value, &input["text"], &input["fields"]))
    })
}
