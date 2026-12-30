use serde::Deserialize;
use serde_json::Value;
use serde_json::json;

use super::Draft;
use super::INVALID;
use super::Kind;
use super::Result;
use super::remove_field;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Action {
    Add,
    Update,
    Remove,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Exit {
    pub id: String,
    action: Action,
    effect: Option<String>,
    duration: Option<u32>,
    delay: Option<u32>,
    easing: Option<String>,
    step: Option<u32>,
    after: Option<bool>,
}

impl Exit {
    pub fn apply(&self, shape: &mut Value, slides: bool) -> Result<()> {
        let motion = &mut shape["motion"];
        let cue = &motion["cue"];
        let entrance = cue["step"].as_u64();
        if matches!(self.action, Action::Add) {
            if !slides
                || cue["exit"] == true
                || motion["loop"] == true
                || !motion["out"].is_null()
                || self.effect.is_none()
            {
                return Err("slideExitAdd");
            }
            motion["out"] = json!({"effect":self.effect,"exit":true,"step":entrance.ok_or("slideExitAdd")? + 1,"index":0,"after":false,"duration":380,"delay":0});
        } else if !slides || entrance.is_none() || motion["out"].is_null() {
            return Err("slideExitRequired");
        }
        let patch = json!({"effect":self.effect,"duration":self.duration,"delay":self.delay,"easing":self.easing,"step":self.step,"after":self.after});
        let fields = patch.as_object().unwrap();
        if matches!(self.action, Action::Remove) {
            if fields.values().any(|v| !v.is_null()) {
                return Err("slideExitRemoveFields");
            }
            remove_field(motion, "out");
            return Ok(());
        }
        let out = &mut motion["out"];
        if let Some(step) = self.step
            && out["step"] != step
            && u64::from(step) <= entrance.unwrap_or(0)
        {
            return Err("slideExitStep");
        }
        for (key, value) in fields {
            if key == "easing" && value == "default" {
                remove_field(out, key);
            } else if !value.is_null() {
                out[key] = value.clone();
            }
        }
        Ok(())
    }
}

impl Draft {
    pub(super) fn scene(
        &mut self,
        id: String,
        name: Option<String>,
        duration: Option<u32>,
        position: Option<usize>,
        caption: Option<String>,
    ) -> Result<()> {
        let frame = self.objects.get_mut(&id).ok_or(INVALID)?;
        if self.kind != Kind::Motion
            || frame["kind"] != "frame"
            || !self.roots.iter().any(|v| *v == id)
        {
            return Err("sceneFrameRequired");
        }
        let scene = &mut frame["scene"];
        let duration = duration
            .map(u64::from)
            .or_else(|| scene["duration"].as_u64())
            .ok_or("missingDuration")?;
        if !(100..=600_000).contains(&duration) {
            return Err("invalidDuration");
        }
        let source = scene["sourceDuration"]
            .as_u64()
            .or_else(|| scene["duration"].as_u64())
            .unwrap_or(duration);
        scene["duration"] = json!(duration);
        if source == duration {
            remove_field(scene, "sourceDuration");
        } else {
            scene["sourceDuration"] = json!(source);
        }
        if let Some(value) = caption {
            if value.is_empty() {
                remove_field(scene, "caption");
            } else {
                scene["caption"] = Value::String(value);
            }
        }
        if let Some(value) = name {
            frame["name"] = Value::String(value);
        }
        if let Some(position) = position {
            let mut scenes = self
                .roots
                .iter()
                .filter(|v| self.objects[v.as_str().unwrap()].get("scene").is_some())
                .cloned()
                .collect::<Vec<_>>();
            if position == 0 || position > scenes.len() {
                return Err(INVALID);
            }
            scenes.retain(|v| *v != id);
            scenes.insert(position - 1, Value::String(id));
            let mut ordered = scenes.into_iter();
            for slot in &mut self.roots {
                if self.objects[slot.as_str().unwrap()].get("scene").is_some() {
                    *slot = ordered.next().ok_or(INVALID)?;
                }
            }
        }
        Ok(())
    }
}
