//! Character edits use the same run rules for typing, paste, rich formatting
//! and full-string changes made by tools or resource bindings.
use serde_json::Value;
use serde_json::json;

use super::invalid;
use crate::Error;

fn same_overrides(a: &Value, b: &Value) -> bool {
    let keys = |value: &Value| value.as_array().map_or(0, Vec::len);
    if keys(a) != keys(b) {
        return false;
    }
    a.as_array().is_none_or(|items| {
        items
            .iter()
            .all(|key| b.as_array().is_some_and(|other| other.contains(key)))
    })
}

fn append(output: &mut Vec<Value>, mut run: Value, start: usize, end: usize) {
    if start >= end
        || (run["styleId"].is_null() && run["style"].as_object().is_none_or(|s| s.is_empty()))
    {
        return;
    }
    if let Some(last) = output.last_mut()
        && last["end"] == start
        && last["style"] == run["style"]
        && last["styleId"] == run["styleId"]
        && same_overrides(&last["overrides"], &run["overrides"])
    {
        last["end"] = json!(end);
        return;
    }
    run["start"] = json!(start);
    run["end"] = json!(end);
    output.push(run);
}

/// Preserve rich runs outside a full-string edit. Compare Unicode scalars but
/// keep offsets in UTF-16 code units to match DOM selection and saved ranges.
pub fn replacement(previous: &str, text: &str) -> [usize; 3] {
    let prefix = previous
        .chars()
        .zip(text.chars())
        .take_while(|(a, b)| a == b)
        .map(|(a, _)| a.len_utf8())
        .sum::<usize>();
    let start = previous[..prefix].encode_utf16().count();
    let suffix = previous[prefix..]
        .chars()
        .rev()
        .zip(text[prefix..].chars().rev())
        .take_while(|(a, b)| a == b)
        .map(|(a, _)| a.len_utf16())
        .sum::<usize>();
    let length = previous.encode_utf16().count();
    let end = length - suffix;
    let next_end = text.encode_utf16().count() - suffix;
    [start, end, next_end]
}

pub fn replace_text_runs(previous: &str, text: &str, runs: &[Value]) -> Result<Vec<Value>, Error> {
    if runs.is_empty() {
        return Ok(Vec::new());
    }
    splice(
        previous.encode_utf16().count(),
        replacement(previous, text),
        runs,
        None,
        None,
    )
}

fn bounds(run: &Value, length: usize) -> Result<(usize, usize), Error> {
    let offset = |key: &str| {
        run[key]
            .as_u64()
            .and_then(|v| usize::try_from(v).ok())
            .ok_or_else(invalid)
    };
    let (left, right) = (offset("start")?, offset("end")?);
    if right > length || left >= right || !run["style"].is_object() {
        return Err(invalid());
    }
    Ok((left, right))
}

/// Inserted runs have local UTF-16 offsets. An explicit empty list means
/// paste as plain text. Ordinary typing inherits the preceding run instead.
pub fn splice(
    length: usize,
    [start, end, next_end]: [usize; 3],
    runs: &[Value],
    inserted: Option<&[Value]>,
    style: Option<&Value>,
) -> Result<Vec<Value>, Error> {
    if start > end
        || end > length
        || next_end < start
        || next_end.checked_add(length - end).is_none()
    {
        return Err(invalid());
    }
    let mut result = Vec::new();
    let mut boundaries = Vec::with_capacity(runs.len());
    for run in runs {
        let (left, right) = bounds(run, length)?;
        if boundaries.last().is_some_and(|&(_, last)| last > left) {
            return Err(invalid());
        }
        boundaries.push((left, right));
        if left < start {
            append(&mut result, run.clone(), left, right.min(start));
        }
    }
    let offset = start.saturating_sub(1);
    if let Some(pasted) = inserted {
        let mut cursor = 0;
        for run in pasted {
            let (left, right) = bounds(run, next_end - start)?;
            if left < cursor {
                return Err(invalid());
            }
            cursor = right;
            append(&mut result, run.clone(), start + left, start + right);
        }
    } else if next_end > start {
        let mut run = json!({"style": {}});
        if let Some(i) = boundaries
            .iter()
            .position(|&(a, b)| a <= offset && offset < b)
        {
            run = runs[i].clone();
            if start == end
                && boundaries[i].1 == start
                && !runs.get(i + 1).is_some_and(|next| {
                    next["start"] == start && next["style"]["textLink"] == run["style"]["textLink"]
                })
                && let Some(style) = run["style"].as_object_mut()
            {
                style.shift_remove("textLink");
            }
        }
        if let Some(patch) = style {
            apply_patch(&mut run, patch, None)?;
        }
        append(&mut result, run, start, next_end);
    }
    for (run, (left, right)) in runs.iter().zip(boundaries) {
        if right > end {
            append(
                &mut result,
                run.clone(),
                next_end + left.saturating_sub(end),
                next_end + (right - end),
            );
        }
    }
    Ok(result)
}

fn apply_patch(run: &mut Value, patch: &Value, style_id: Option<&str>) -> Result<(), Error> {
    let patch = patch.as_object().ok_or_else(invalid)?;
    let style = run["style"].as_object_mut().ok_or_else(invalid)?;
    for (name, value) in patch {
        if value.is_null() {
            style.shift_remove(name);
        } else {
            style.insert(name.clone(), value.clone());
        }
    }
    if let Some(id) = style_id {
        run["styleId"] = json!(id);
        run["overrides"] = json!([]);
    } else if !run["styleId"].is_null() {
        if run["overrides"].is_null() {
            run["overrides"] = json!([]);
        }
        let overrides = run["overrides"].as_array_mut().ok_or_else(invalid)?;
        for name in patch.keys() {
            if !overrides.iter().any(|key| key.as_str() == Some(name)) {
                overrides.push(json!(name));
            }
        }
    }
    Ok(())
}

/// The zero slot marks a gap styled by the layer. Other slots are one-based.
pub fn segments(rows: &[[u32; 2]], start: u32, end: u32) -> Vec<u32> {
    let mut result = Vec::new();
    let mut cursor = start;
    let first = rows.partition_point(|row| row[1] <= start);
    for (i, &[left, right]) in rows.iter().enumerate().skip(first) {
        if left >= end {
            break;
        }
        if left > cursor {
            result.extend([cursor, left, 0]);
        }
        cursor = end.min(right);
        result.extend([start.max(left), cursor, i as u32 + 1]);
    }
    if cursor < end {
        result.extend([cursor, end, 0]);
    }
    result
}

fn field<'a>(style: &'a Value, base: &'a Value, key: &str) -> &'a Value {
    style.get(key).unwrap_or(&base[key])
}

/// Preserve distances when switching units. An explicit numeric patch wins.
fn converted(base: &Value, style: &Value, patch: &Value) -> Value {
    let mut result = json!({});
    for (key, unit) in [
        ("lineHeight", "lineHeightUnit"),
        ("letterSpacing", "letterSpacingUnit"),
    ] {
        if let Some(target) = patch[unit].as_str()
            && patch[key].is_null()
            && let Some(value) = field(style, base, key).as_f64()
            && field(style, base, unit).as_str().unwrap_or("px") != target
        {
            let size = field(style, base, "fontSize").as_f64().unwrap_or(24.);
            result[key] = Value::from(if target == "percent" {
                value * 100. / size
            } else {
                value * size / 100.
            });
        }
    }
    result
}

fn scaled(style: &Value, scale: f64) -> Value {
    let mut patch = json!({});
    for (key, unit) in [
        ("fontSize", None),
        ("lineHeight", Some("lineHeightUnit")),
        ("letterSpacing", Some("letterSpacingUnit")),
        ("paragraphSpacing", None),
        ("paragraphIndent", None),
    ] {
        if let Some(v) = style[key].as_f64()
            && !unit.is_some_and(|name| style[name] == "percent")
            && v * scale != v
        {
            patch[key] = Value::from(v * scale);
        }
    }
    patch
}

/// Update distances and linked-style overrides in one pass over the runs.
/// The layer itself stays in the host, including its potentially large string.
pub fn layer(input: &Value) -> Result<Value, Error> {
    let base = &input["base"];
    let patch = &input["patch"];
    let scale = input["scale"].as_f64();
    let mut result =
        scale.map_or_else(|| converted(base, &Value::Null, patch), |n| scaled(base, n));
    if let Some(runs) = input["runs"].as_array() {
        let mut next = runs.clone();
        for run in &mut next {
            if let Some(n) = scale {
                let delta = scaled(&run["style"], n);
                apply_patch(run, &delta, None)?;
            } else {
                let extra = converted(base, &run["style"], patch);
                apply_patch(run, patch, None)?;
                run["style"]
                    .as_object_mut()
                    .ok_or_else(invalid)?
                    .extend(extra.as_object().unwrap().clone());
            }
        }
        result["textRuns"] = Value::Array(next);
    }
    Ok(result)
}

pub fn active(
    format: &str,
    weight: f64,
    style: &str,
    decoration: Option<&str>,
    linked: bool,
) -> bool {
    match format {
        "bold" => weight >= 600.,
        "italic" => style == "italic",
        "underline" => decoration.map_or(linked, |d| d.contains("underline")),
        "strikethrough" => decoration.is_some_and(|d| d.contains("line-through")),
        _ => false,
    }
}

fn matches(style: &Value, base: &Value, format: &str) -> bool {
    let get = |key| field(style, base, key);
    active(
        format,
        get("fontWeight").as_f64().unwrap_or(400.),
        get("fontStyle").as_str().unwrap_or_default(),
        get("textDecoration").as_str(),
        get("textLink").as_str().is_some_and(|s| !s.is_empty()),
    )
}

pub fn toggle(style: &Value, base: &Value, format: &str, enable: bool) -> Value {
    match format {
        "bold" => json!({"fontWeight":if enable{700}else{400}}),
        "italic" => json!({"fontStyle":if enable{"italic"}else{"normal"}}),
        _ => {
            let on = |key| {
                if key == format {
                    enable
                } else {
                    matches(style, base, key)
                }
            };
            let value = match (on("underline"), on("strikethrough")) {
                (true, true) => "underline line-through",
                (true, false) => "underline",
                (false, true) => "line-through",
                _ => "none",
            };
            json!({"textDecoration":value})
        }
    }
}

/// Toggle mixed selections as a unit while retaining unrelated decorations.
pub fn format(
    length: usize,
    start: usize,
    end: usize,
    runs: &[Value],
    input: &Value,
) -> Result<Vec<Value>, Error> {
    if start > end || end > length || length > u32::MAX as usize {
        return Err(invalid());
    }
    let rows: Vec<_> = runs
        .iter()
        .map(|run| bounds(run, length).map(|(a, b)| [a as u32, b as u32]))
        .collect::<Result<_, _>>()?;
    let segments = segments(&rows, start as u32, end as u32);
    let (spans, _) = segments.as_chunks::<3>();
    let base = &input["base"];
    let shortcut = input["toggle"].as_str().map(|key| {
        let enabled = spans.iter().all(|&[_, _, slot]| {
            let style = if slot == 0 {
                &Value::Null
            } else {
                &runs[(slot - 1) as usize]["style"]
            };
            matches(style, base, key)
        });
        (key, !enabled)
    });
    let mut inserted = Vec::new();
    for &[a, b, slot] in spans {
        let mut run = if slot == 0 {
            json!({"style": {}})
        } else {
            runs[(slot - 1) as usize].clone()
        };
        let patch = if let Some((key, enable)) = shortcut {
            toggle(&run["style"], base, key, enable)
        } else {
            let mut patch = input["patch"].clone();
            let extra = converted(base, &run["style"], &patch);
            patch
                .as_object_mut()
                .ok_or_else(invalid)?
                .extend(extra.as_object().unwrap().clone());
            patch
        };
        apply_patch(&mut run, &patch, input["styleId"].as_str())?;
        append(&mut inserted, run, a as usize - start, b as usize - start);
    }
    splice(length, [start, end, end], runs, Some(&inserted), None)
}
