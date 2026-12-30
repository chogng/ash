//! Property changes shared by the editor, chart resolution and bound tools.

use serde_json::Value;
use serde_json::json;

use super::invalid;
use crate::Error;

pub fn translate_motion(motion: &mut Value, from: [f64; 3], to: [f64; 3]) -> Result<(), Error> {
    if from == to {
        return Ok(());
    }
    for frame in motion["keyframes"].as_array_mut().ok_or_else(invalid)? {
        for (i, key) in ["x", "y", "rotation"].into_iter().enumerate() {
            let value = frame[key].as_f64().ok_or_else(invalid)? + to[i] - from[i];
            if !value.is_finite() {
                return Err(invalid());
            }
            frame[key] = json!(value);
        }
    }
    Ok(())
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
        && last["overrides"] == run["overrides"]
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
pub fn replace_text_runs(previous: &str, text: &str, runs: &[Value]) -> Result<Vec<Value>, Error> {
    if runs.is_empty() {
        return Ok(Vec::new());
    }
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
    let mut result = Vec::new();
    let mut boundaries = Vec::with_capacity(runs.len());
    for run in runs {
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
        boundaries.push((left, right));
        if left < start {
            append(&mut result, run.clone(), left, right.min(start));
        }
    }
    let offset = start.saturating_sub(1);
    if next_end > start
        && let Some(i) = boundaries
            .iter()
            .position(|&(left, right)| left <= offset && offset < right)
    {
        let mut run = runs[i].clone();
        // A new character just beyond a link belongs to plain text.
        if start == end
            && boundaries[i].1 == start
            && !runs.get(i + 1).is_some_and(|next| {
                next["start"] == start && next["style"]["textLink"] == run["style"]["textLink"]
            })
            && let Some(style) = run["style"].as_object_mut()
        {
            style.shift_remove("textLink");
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
