use serde_json::Value;
use serde_json::json;

use super::evaluate;
use super::scalar;
use crate::store::valid_color;

/// The host owns resource snapshots. Re-read values on resume, after the
/// previous effect (including any mode switch) has been applied.
pub trait Environment {
    fn read(&self, id: &str) -> Option<Value>;
    fn variable_type(&self, id: &str) -> Option<String>;
    fn has_mode(&self, collection: &str, mode: &str) -> bool;
}

pub struct Actions(Vec<Value>);

impl Actions {
    pub fn new(mut actions: Vec<Value>) -> Self {
        actions.reverse();
        Self(actions)
    }

    pub fn resume(&mut self, host: &impl Environment) -> Option<Value> {
        let mut read = |id: &str| host.read(id);
        while let Some(mut action) = self.0.pop() {
            let result = match action["action"].as_str() {
                Some("conditional") => {
                    if let Some(branches) = action["branches"].as_array_mut() {
                        let selected = branches.iter_mut().find_map(|branch| {
                            let matches = branch
                                .get("condition")
                                .map_or(Some(Value::Bool(true)), |expr| evaluate(expr, &mut read));
                            match matches {
                                Some(Value::Bool(true)) => Some(branch["actions"].take()),
                                Some(_) => None,
                                None => Some(Value::Null),
                            }
                        });
                        match selected {
                            Some(Value::Array(children)) => {
                                self.0.extend(children.into_iter().rev());
                                continue;
                            }
                            None => continue,
                            _ => (),
                        }
                    }
                    None
                }
                Some("setVariable") => action["variableId"]
                    .as_str()
                    .and_then(|id| host.variable_type(id))
                    .and_then(|kind| {
                        evaluate(&action["value"], &mut read).filter(|v| match kind.as_str() {
                            "color" => v.as_str().is_some_and(valid_color),
                            kind => scalar(v) == Some(kind),
                        })
                    }),
                Some("setMode") => action["collectionId"]
                    .as_str()
                    .zip(action["modeId"].as_str())
                    .filter(|(collection, mode)| host.has_mode(collection, mode))
                    .map(|(_, mode)| Value::from(mode)),
                _ => return Some(json!({ "action": action })),
            };
            return Some(match result {
                Some(write) => json!({ "action": action, "write": write }),
                None => json!({ "action": action, "failed": true }),
            });
        }
        None
    }
}
