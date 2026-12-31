//! Read legacy single steps and current action trees at the same boundary.
//! Each trigger has its own budget, shared by all conditional branches.
use serde_json::{Value, json};
use std::collections::HashSet;

use super::{id, only};
use crate::prototype::valid;

fn range(v: &Value, lo: f64, hi: f64) -> bool {
    v.as_f64().is_some_and(|n| (lo..=hi).contains(&n))
}

fn transition(v: &Value, action: &str) -> bool {
    let spring = v["easing"] == "spring";
    only(v, &["type", "duration", "easing", "direction", "spring"])
        && (if action == "scrollTo" {
            matches!(v["type"].as_str(), Some("instant" | "scroll"))
        } else {
            matches!(
                v["type"].as_str(),
                Some(
                    "instant"
                        | "dissolve"
                        | "smart"
                        | "moveIn"
                        | "moveOut"
                        | "push"
                        | "slideIn"
                        | "slideOut"
                )
            )
        })
        && range(&v["duration"], 1., if spring { 60000. } else { 10000. })
        && matches!(
            v["easing"].as_str(),
            Some("linear" | "easeIn" | "easeOut" | "easeInOut" | "spring")
        )
        && matches!(
            v["direction"].as_str(),
            Some("left" | "right" | "top" | "bottom")
        )
        && v.get("spring").map_or(!spring, |s| {
            only(s, &["mass", "stiffness", "damping", "initialVelocity"])
                && range(&s["mass"], 0.1, 100.)
                && range(&s["stiffness"], 1., 10000.)
                && range(&s["damping"], 0.1, 1000.)
                && range(&s["initialVelocity"], -100., 100.)
        })
}

fn destination(v: &Value, action: &str) -> bool {
    if let Some(page) = v.get("relative") {
        return action == "navigate"
            && matches!(page.as_str(), Some("first" | "last" | "previous" | "next"))
            && v.get("destination").is_none()
            && v.get("url").is_none();
    }
    v.get("destination").map_or(
        !matches!(
            action,
            "navigate" | "overlay" | "swap" | "changeTo" | "scrollTo"
        ),
        id,
    )
}

fn step(v: &Value, depth: usize, remaining: &mut usize) -> Option<()> {
    let action = v["action"].as_str()?;
    if !only(
        v,
        &[
            "action",
            "destination",
            "relative",
            "url",
            "transition",
            "overlay",
            "variableId",
            "value",
            "collectionId",
            "modeId",
            "branches",
            "resetScroll",
        ],
    ) || !matches!(
        action,
        "navigate"
            | "back"
            | "overlay"
            | "swap"
            | "close"
            | "url"
            | "changeTo"
            | "setVariable"
            | "setMode"
            | "conditional"
            | "scrollTo"
    ) || !destination(v, action)
        || !transition(&v["transition"], action)
        || v.get("resetScroll")
            .is_some_and(|r| !r.is_boolean() || !matches!(action, "navigate" | "overlay" | "swap"))
        || v.get("url").map_or(action == "url", |u| {
            !u.as_str().is_some_and(|s| s.encode_utf16().count() <= 2048)
        })
        || v.get("overlay").is_some_and(|o| {
            !only(o, &["position", "closeOutside", "background"])
                || !matches!(
                    o["position"].as_str(),
                    Some("center" | "topLeft" | "topRight" | "bottomLeft" | "bottomRight")
                )
                || !o["background"].is_boolean()
                || !o["closeOutside"].is_boolean()
        })
        || v.get("variableId")
            .map_or(action == "setVariable", |s| !id(s))
        || v.get("value")
            .map_or(action == "setVariable", |s| !valid(s))
        || v.get("collectionId")
            .map_or(action == "setMode", |s| !id(s))
        || v.get("modeId").map_or(action == "setMode", |s| !id(s))
        || (action == "conditional") != v.get("branches").is_some()
    {
        return None;
    }
    if action == "conditional" {
        let branches = v["branches"].as_array()?;
        if !(1..=100).contains(&branches.len()) {
            return None;
        }
        for (index, branch) in branches.iter().enumerate() {
            if !only(branch, &["condition", "actions"])
                || branch
                    .get("condition")
                    .map_or(index == 0 || index + 1 != branches.len(), |s| !valid(s))
            {
                return None;
            }
            actions(&branch["actions"], depth + 1, remaining)?;
        }
    }
    Some(())
}

fn actions(v: &Value, depth: usize, remaining: &mut usize) -> Option<()> {
    let list = v.as_array()?;
    if depth > 16 || (depth == 0 && list.is_empty()) {
        return None;
    }
    *remaining = remaining.checked_sub(list.len())?;
    for action in list {
        step(action, depth, remaining)?;
    }
    Some(())
}

pub fn read(mut input: Value) -> Option<Value> {
    let frame = input["kind"] == "frame";
    if input.get("flowStart").is_some_and(|v| {
        !frame
            || !v
                .as_str()
                .is_some_and(|s| !s.trim().is_empty() && s.encode_utf16().count() <= 1024)
    }) || input.get("overflowDirection").is_some_and(|v| {
        !frame
            || !matches!(
                v.as_str(),
                Some("none" | "horizontal" | "vertical" | "both")
            )
    }) || input
        .get("scrollPosition")
        .is_some_and(|v| !matches!(v.as_str(), Some("scroll" | "fixed" | "sticky")))
        || input
            .get("layoutPositioning")
            .is_some_and(|v| !matches!(v.as_str(), Some("auto" | "absolute")))
    {
        return None;
    }
    input.as_object_mut()?.shift_remove("kind");
    if let Some(interactions) = input.get_mut("interactions") {
        let rows = interactions.as_array_mut()?;
        if rows.len() > MAX_INTERACTIONS {
            return None;
        }
        let mut ids = HashSet::new();
        for row in rows {
            if !only(
                row,
                &[
                    "id",
                    "trigger",
                    "actions",
                    "action",
                    "destination",
                    "delay",
                    "key",
                    "url",
                    "transition",
                    "overlay",
                ],
            ) || !id(&row["id"])
                || !ids.insert(row["id"].as_str()?.to_owned())
                || !matches!(
                    row["trigger"].as_str(),
                    Some(
                        "click"
                            | "hover"
                            | "press"
                            | "drag"
                            | "enter"
                            | "leave"
                            | "down"
                            | "up"
                            | "key"
                            | "delay"
                    )
                )
                || row
                    .get("delay")
                    .map_or(row["trigger"] == "delay", |d| !range(d, 1., 60000.))
                || row.get("key").map_or(row["trigger"] == "key", |k| {
                    !k.as_str()
                        .is_some_and(|s| (1..=64).contains(&s.encode_utf16().count()))
                })
            {
                return None;
            }
            if row.get("actions").is_none() {
                let mut legacy = row.take();
                *row = json!({});
                for key in ["id", "trigger", "delay", "key"] {
                    if let Some(value) = legacy.as_object_mut()?.shift_remove(key) {
                        row[key] = value;
                    }
                }
                row["actions"] = Value::Array(vec![legacy]);
            } else if !only(row, &["id", "trigger", "delay", "key", "actions"]) {
                return None;
            }
            actions(&row["actions"], 0, &mut 1000)?;
        }
    }
    Some(input)
}

const MAX_INTERACTIONS: usize = 100;

/// A simple link must never overwrite an animation, branch or multi-step trigger.
pub fn link_slot(rows: &[Value]) -> Option<usize> {
    let mut clicks = rows
        .iter()
        .enumerate()
        .filter(|(_, r)| r["trigger"] == "click");
    let Some((index, row)) = clicks.next() else {
        return (rows.len() < MAX_INTERACTIONS).then_some(rows.len());
    };
    let [step] = row["actions"].as_array()?.as_slice() else {
        return None;
    };
    (clicks.next().is_none()
        && step["transition"]["type"] == "instant"
        && [
            "resetScroll",
            "overlay",
            "variableId",
            "collectionId",
            "modeId",
            "value",
            "branches",
        ]
        .iter()
        .all(|key| step.get(key).is_none()))
    .then_some(index)
}

pub fn edit_link(input: &Value) -> Option<Value> {
    let mut rows = input["interactions"].as_array()?.clone();
    let index = link_slot(&rows)?;
    if let Some(mut action) = input.get("action").cloned() {
        let transition = rows
            .get(index)
            .map_or(&input["transition"], |row| &row["actions"][0]["transition"]);
        action["transition"] = transition.clone();
        if index == rows.len() {
            rows.push(json!({"id":input["id"],"trigger":"click"}));
        }
        rows[index]["actions"] = Value::Array(vec![action]);
    } else if index < rows.len() {
        rows.remove(index);
    }
    Some(Value::Array(rows))
}
