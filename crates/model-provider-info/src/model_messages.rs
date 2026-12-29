//! Resolve shared JSON guidance before model selection or history capture.
use crate::ModelMessages;
use serde::Deserialize;
use serde::de::Error;
use std::collections::BTreeMap;

const SLOT: &str = "{{model_instructions}}";

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct MessageProfiles {
    #[serde(rename = "$schema")]
    schema: Option<String>,
    /// Shared guidance. Its instructions_template contains exactly one {{model_instructions}}.
    #[schemars(transform = shared_schema)]
    shared: ModelMessages,
    /// Text inserted into the shared template for each named profile.
    profiles: BTreeMap<String, String>,
}

fn shared_schema(schema: &mut schemars::Schema) {
    schema.insert(
        "required".into(),
        serde_json::json!(["instructions_template"]),
    );
    schema.insert("not".into(), serde_json::json!({"required": ["profile"]}));
}

pub fn model_message_profiles_schema() -> schemars::Schema {
    schemars::schema_for!(MessageProfiles)
}

pub(crate) type Profiles = BTreeMap<String, ModelMessages>;

pub(crate) fn profiles(json: &str) -> Result<Profiles, serde_json::Error> {
    let MessageProfiles {
        schema,
        shared,
        profiles,
    } = serde_json::from_str(json)?;
    if schema
        .as_deref()
        .is_some_and(|name| name != "./model-messages.schema.json")
    {
        return Err(serde_json::Error::custom("invalid model messages schema"));
    }
    if shared.profile.is_some() || shared.instructions_template.matches(SLOT).count() != 1 {
        return Err(serde_json::Error::custom(
            "shared instructions_template requires exactly one {{model_instructions}} and no profile",
        ));
    }
    shared.validate()?;
    profiles
        .into_iter()
        .map(|(name, body)| {
            if name.trim().is_empty() || body.trim().is_empty() {
                return Err(serde_json::Error::custom(
                    "empty model profile name or body",
                ));
            }
            let mut messages = shared.clone();
            messages.instructions_template = shared.instructions_template.replace(SLOT, &body);
            messages.validate()?;
            Ok((name, messages))
        })
        .collect()
}

impl ModelMessages {
    pub(crate) fn resolve(&mut self, profiles: &Profiles) -> Result<(), serde_json::Error> {
        if let Some(name) = self.profile.take() {
            let mut base = profiles.get(&name).cloned().ok_or_else(|| {
                serde_json::Error::custom(format!("unknown model message profile {name:?}"))
            })?;
            if !self.instructions_template.is_empty() {
                base.instructions_template = std::mem::take(&mut self.instructions_template);
            }
            base.persistent_turn_budget = self
                .persistent_turn_budget
                .take()
                .or(base.persistent_turn_budget);
            base.compact = self.compact.take().or(base.compact);
            base.review = self.review.take().or(base.review);
            base.tools.append(&mut self.tools);
            base.task_commands.append(&mut self.task_commands);
            base.multi_agent.root = self.multi_agent.root.take().or(base.multi_agent.root);
            base.multi_agent.subagent = self
                .multi_agent
                .subagent
                .take()
                .or(base.multi_agent.subagent);
            *self = base;
        }
        self.validate()
    }

    fn validate(&self) -> Result<(), serde_json::Error> {
        if self.persistent_turn_budget.as_ref().is_some_and(|budget| {
            budget.budget_seconds == 0 || !budget.deadline_template.contains("{{ deadline }}")
        }) {
            return Err(serde_json::Error::custom("invalid persistent turn budget"));
        }
        let texts = std::iter::once(&self.instructions_template)
            .chain(
                self.persistent_turn_budget
                    .iter()
                    .flat_map(|budget| [&budget.instructions, &budget.deadline_template]),
            )
            .chain(self.compact.iter())
            .chain(self.review.iter())
            .chain(self.tools.values().map(|tool| &tool.description))
            .chain(self.task_commands.values())
            .chain(self.multi_agent.root.iter())
            .chain(self.multi_agent.subagent.iter());
        let mut bytes = 0;
        for text in texts {
            if text.trim().is_empty() {
                return Err(serde_json::Error::custom("model instruction text is empty"));
            }
            bytes += text.len();
        }
        if bytes > 64 * 1024 {
            return Err(serde_json::Error::custom("model messages exceed 64 KiB"));
        }
        Ok(())
    }
}
