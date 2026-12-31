//! Author native Design rules on the private draft used by both create and edit.
use std::collections::HashMap;

use serde::Deserialize;
use serde::Serialize;
use serde_json::Value;
use serde_json::json;

use super::Draft;
use super::INVALID;
use super::Kind;
use super::Result;
use super::ToolError;
use super::remove_field;
use super::validate_id;

const ARTBOARD: &str = "invalidArtboard";
const RULE: &str = "invalidInteraction";
const TARGET: &str = "invalidInteractionTarget";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Trigger {
    Click,
    Hover,
    Press,
    Drag,
    Enter,
    Leave,
    Down,
    Up,
    Key,
    Delay,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Action {
    Navigate,
    Overlay,
    Swap,
    Back,
    Close,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Transition {
    Instant,
    Dissolve,
    Smart,
    MoveIn,
    MoveOut,
    Push,
    SlideIn,
    SlideOut,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Rule {
    pub id: String,
    pub rule: String,
    trigger: Trigger,
    key: Option<String>,
    delay: Option<u32>,
    action: Action,
    destination: Option<String>,
    transition: Option<Transition>,
    duration: Option<u32>,
}

fn visible(layer: &Value) -> bool {
    layer["visible"] != false && layer["opacity"].as_f64() != Some(0.)
}

fn playable(layer: &Value) -> bool {
    layer["kind"] == "frame" && layer["component"].is_null() && visible(layer)
}

impl Draft {
    pub(super) fn artboard(
        &mut self,
        id: &str,
        name: Option<String>,
        flow: Option<String>,
    ) -> Result<()> {
        if self.kind != Kind::Design
            || !self.roots.iter().any(|root| root == id)
            || name.is_none() && flow.is_none()
        {
            return Err(ARTBOARD);
        }
        let frame = self
            .objects
            .get_mut(id)
            .filter(|node| playable(node))
            .ok_or(ARTBOARD)?;
        for (field, value) in [("name", name), ("flowStart", flow)] {
            let Some(value) = value else { continue };
            let trimmed = value.trim();
            if trimmed.encode_utf16().count() > 1024 || field == "name" && trimmed.is_empty() {
                return Err(ARTBOARD);
            }
            if trimmed.is_empty() {
                remove_field(frame, field);
            } else {
                frame[field] = json!(trimmed);
            }
        }
        Ok(())
    }

    fn interaction_layer(&mut self, id: &str) -> Result<&mut Value> {
        if self.kind != Kind::Design {
            return Err("designRequired");
        }
        self.objects.get_mut(id).ok_or(INVALID)
    }

    pub(super) fn remove_interaction(&mut self, id: &str, rule: &str) -> Result<()> {
        let layer = self.interaction_layer(id)?;
        let rules = layer["interactions"].as_array_mut().ok_or(RULE)?;
        let index = rules
            .iter()
            .position(|entry| entry["id"] == rule)
            .ok_or(RULE)?;
        rules.remove(index);
        if rules.is_empty() {
            remove_field(layer, "interactions");
        }
        Ok(())
    }

    // Resolve against the final tree so a button can target a screen added later
    // in the same batch. Only check authored rules, leaving unrelated work alone.
    pub(super) fn validate_links(
        &self,
        links: &[(usize, String, String)],
    ) -> std::result::Result<(), ToolError> {
        if links.is_empty() {
            return Ok(());
        }
        let mut owners = HashMap::new();
        for root in self.roots.iter().filter_map(Value::as_str) {
            if !self.objects.get(root).is_some_and(playable) {
                continue;
            }
            let mut stack = vec![root];
            while let Some(id) = stack.pop() {
                let Some(layer) = self.objects.get(id).filter(|node| visible(node)) else {
                    continue;
                };
                if owners.insert(id, root).is_some() {
                    return Err(super::BAD_INPUT);
                }
                if let Some(children) = layer["children"].as_array() {
                    stack.extend(children.iter().filter_map(Value::as_str));
                }
            }
        }
        for (index, id, rule) in links {
            let Some(entry) = self
                .objects
                .get(id)
                .and_then(|node| node["interactions"].as_array())
                .and_then(|rules| rules.iter().find(|entry| entry["id"] == *rule))
            else {
                continue;
            };
            let error = ToolError {
                index: *index,
                reason: TARGET,
            };
            let Some(&owner) = owners.get(id.as_str()) else {
                return Err(error);
            };
            if let Some(target) = entry["actions"][0]["destination"].as_str()
                && (target == owner || owners.get(target).copied() != Some(target))
            {
                return Err(error);
            }
        }
        Ok(())
    }
}

impl Rule {
    pub(super) fn apply(self, draft: &mut Draft) -> Result<()> {
        let layer = draft.interaction_layer(&self.id)?;
        let duration = self.duration.unwrap_or(300);
        if validate_id(&self.rule).is_err()
            || !(1..=10000).contains(&duration)
            || matches!(self.trigger, Trigger::Key) != self.key.is_some()
            || matches!(self.trigger, Trigger::Delay) != self.delay.is_some()
            || self
                .key
                .as_ref()
                .is_some_and(|key| key.is_empty() || key.encode_utf16().count() > 64)
            || self.delay.is_some_and(|ms| !(1..=60000).contains(&ms))
        {
            return Err(RULE);
        }
        if matches!(
            self.action,
            Action::Navigate | Action::Overlay | Action::Swap
        ) != self.destination.is_some()
        {
            return Err(TARGET);
        }
        let mut step = json!({
            "action": self.action,
            "transition": {"type":self.transition.unwrap_or(Transition::Instant), "duration":duration, "direction":"left", "easing":"easeOut"}
        });
        if let Some(destination) = self.destination {
            step["destination"] = json!(destination);
        }
        let mut entry = json!({"id":self.rule,"trigger":self.trigger,"actions":[step]});
        if let Some(key) = &self.key {
            entry["key"] = json!(key);
        }
        if let Some(delay) = self.delay {
            entry["delay"] = json!(delay);
        }
        if layer.get("interactions").is_none() {
            layer["interactions"] = json!([]);
        }
        let rules = layer["interactions"].as_array_mut().ok_or(RULE)?;
        // Play dispatches the first matching trigger. A second one would be unreachable.
        if rules.iter().any(|other| {
            other["id"] != self.rule
                && other["trigger"] == entry["trigger"]
                && match self.trigger {
                    Trigger::Key => {
                        other["key"].as_str().map(str::to_lowercase)
                            == self.key.as_deref().map(str::to_lowercase)
                    }
                    Trigger::Delay => other["delay"] == entry["delay"],
                    _ => true,
                }
        }) {
            return Err("duplicateTrigger");
        }
        if let Some(current) = rules.iter_mut().find(|item| item["id"] == self.rule) {
            *current = entry;
        } else if rules.len() < 100 {
            rules.push(entry);
        } else {
            return Err(RULE);
        }
        Ok(())
    }
}
