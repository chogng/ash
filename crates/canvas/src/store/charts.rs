//! Derive scene-local chart updates in the same transaction as the text change.
use serde::Deserialize;
use serde_json::Value;
use serde_json::json;
use std::collections::HashMap;

use crate::Error;

#[derive(Deserialize)]
struct Scene {
    chart: Chart,
    layers: HashMap<String, Layer>,
}

#[derive(Deserialize)]
struct Layer {
    kind: String,
    text: Option<String>,
    changed: bool,
    y: f64,
    height: f64,
}

#[derive(Deserialize)]
struct Chart {
    headline: String,
    link: String,
    #[serde(flatten)]
    data: Data,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Data {
    Dots {
        markers: Vec<String>,
    },
    Columns {
        columns: Vec<Column>,
        primary: usize,
        maximum: f64,
        height: f64,
    },
}

#[derive(Deserialize)]
struct Column {
    bar: String,
    label: String,
}

fn percentage(text: &str) -> Option<f64> {
    let text = text.trim();
    let n = text.bytes().take_while(u8::is_ascii_digit).count();
    let tail = &text[n..];
    if n > 3
        || !(tail.is_empty() || tail.starts_with(char::is_whitespace) || matches!(tail, "%" | "％"))
    {
        return None;
    }
    text[..n].parse().ok().filter(|v: &f64| *v <= 100.)
}

fn replace_number(text: &str, value: f64) -> String {
    let Some(start) = text.find(|c: char| c.is_ascii_digit()) else {
        return text.to_owned();
    };
    let n = text[start..].bytes().take_while(u8::is_ascii_digit).count();
    format!("{}{value}{}", &text[..start], &text[start + n..])
}

pub fn chart_updates(input: &str) -> Result<String, Error> {
    let scenes: Vec<Scene> = serde_json::from_str(input).map_err(|_| Error::InvalidBatch)?;
    let mut links = HashMap::new();
    for Scene { chart, layers } in &scenes {
        let primary = match &chart.data {
            Data::Dots { .. } => None,
            Data::Columns {
                columns, primary, ..
            } => Some(&columns.get(*primary).ok_or(Error::InvalidBatch)?.label),
        };
        if let Some(value) = std::iter::once(&chart.headline)
            .chain(primary)
            .filter_map(|id| layers.get(id))
            .find(|l| l.changed)
            .and_then(|l| l.text.as_deref())
            .and_then(percentage)
        {
            links.insert(&chart.link, value);
        }
    }
    let mut updates = Vec::new();
    for Scene { chart, layers } in &scenes {
        let linked = links.get(&chart.link).copied();
        if let Some(value) = linked
            && let Some(layer) = layers.get(&chart.headline)
            && !layer.changed
            && let Some(text) = &layer.text
            && percentage(text).is_some()
        {
            updates.push((&chart.headline, json!({"text":replace_number(text,value)})));
        }
        match &chart.data {
            Data::Dots { markers } => {
                let Some(value) = linked else { continue };
                let count = (value * markers.len() as f64 / 100.).round() as usize;
                for (i, id) in markers.iter().enumerate() {
                    if layers.get(id).is_some_and(|l| l.kind == "ellipse") {
                        updates.push((id, json!({"opacity":usize::from(i<count)})));
                    }
                }
            }
            Data::Columns {
                columns,
                primary,
                maximum,
                height,
            } => {
                if linked.is_none()
                    && !columns
                        .iter()
                        .any(|col| layers.get(&col.label).is_some_and(|l| l.changed))
                {
                    continue;
                }
                let amounts: Vec<_> = columns
                    .iter()
                    .enumerate()
                    .map(|(i, col)| {
                        linked.filter(|_| i == *primary).or_else(|| {
                            layers.get(&col.label)?.text.as_deref().and_then(percentage)
                        })
                    })
                    .collect();
                let maximum = amounts.iter().flatten().copied().fold(*maximum, f64::max);
                for (i, (col, amount)) in columns.iter().zip(amounts).enumerate() {
                    let (Some(amount), Some(bar), Some(label)) =
                        (amount, layers.get(&col.bar), layers.get(&col.label))
                    else {
                        continue;
                    };
                    if bar.kind != "rectangle" || label.kind != "text" {
                        continue;
                    }
                    let h = (amount / maximum * height).max(0.01);
                    let delta = bar.height - h;
                    updates.push((&col.bar, json!({"y":bar.y+delta,"height":h})));
                    let mut patch = json!({"y":label.y+delta});
                    if i == *primary
                        && linked.is_some()
                        && !label.changed
                        && let Some(text) = &label.text
                    {
                        patch["text"] = Value::String(replace_number(text, amount));
                    }
                    updates.push((&col.label, patch));
                }
            }
        }
    }
    serde_json::to_string(&updates).map_err(|_| Error::InvalidBatch)
}
