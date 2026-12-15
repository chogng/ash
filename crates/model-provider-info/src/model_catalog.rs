use crate::StaticModelSpec;
use crate::model_messages::Profiles;
use crate::model_messages::profiles;
use ash_protocol::ContextWindow;
use ash_protocol::ModelId;
use ash_protocol::ModelRef;
use ash_protocol::ProviderId;
use serde::Deserialize;
use serde::de::Error;
use std::collections::HashSet;
use std::sync::LazyLock;

/// Bundled metadata and offline defaults. Connected catalogs supply the model IDs and names.
/// Providers stay grouped and releases are ordered newest first; unknown metadata stays unknown.
pub static STATIC_MODEL_CATALOG: LazyLock<Vec<StaticModelSpec>> = LazyLock::new(|| {
    parse_catalogs(&BUNDLED_CATALOGS, include_str!("../model-messages.json"))
        .expect("bundled model catalog is valid")
});

// Keep presentation order explicit: filesystem enumeration must not reorder the product catalog.
const BUNDLED_CATALOGS: [(&str, &str); 9] = [
    ("openai", include_str!("../models/openai.json")),
    ("anthropic", include_str!("../models/anthropic.json")),
    ("google", include_str!("../models/google.json")),
    ("xai", include_str!("../models/xai.json")),
    ("kimi", include_str!("../models/kimi.json")),
    ("deepseek", include_str!("../models/deepseek.json")),
    ("bigmodel", include_str!("../models/bigmodel.json")),
    ("zai", include_str!("../models/zai.json")),
    ("meta", include_str!("../models/meta.json")),
];

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct ModelCatalog {
    #[serde(rename = "$schema")]
    schema: Option<String>,
    models: Vec<StaticModelSpec>,
}

/// Schema of the editable catalog, including its nullable capability declarations.
pub fn model_catalog_schema() -> schemars::Schema {
    schemars::schema_for!(ModelCatalog)
}

fn parse_catalogs(
    sources: &[(&str, &str)],
    messages: &str,
) -> Result<Vec<StaticModelSpec>, serde_json::Error> {
    let profiles = profiles(messages)
        .map_err(|error| serde_json::Error::custom(format!("model-messages.json: {error}")))?;
    let mut models = Vec::new();
    let mut identities = HashSet::new();
    for &(provider, json) in sources {
        let path = format!("models/{provider}.json");
        let catalog = parse_catalog(provider, json, &profiles)
            .map_err(|error| serde_json::Error::custom(format!("{path}: {error}")))?;
        for spec in catalog {
            if !identities.insert((spec.provider_id.clone(), spec.model_id.clone())) {
                return Err(serde_json::Error::custom(format!(
                    "{path}: duplicate model {}/{}",
                    spec.provider_id, spec.model_id
                )));
            }
            models.push(spec);
        }
    }
    Ok(models)
}

// Validate at the data boundary: a malformed registered model is an error, not an unknown model.
fn parse_catalog(
    provider: &str,
    json: &str,
    profiles: &Profiles,
) -> Result<Vec<StaticModelSpec>, serde_json::Error> {
    let mut catalog: ModelCatalog = serde_json::from_str(json)?;
    if catalog
        .schema
        .as_deref()
        .is_some_and(|schema| schema != "../models.schema.json")
    {
        return Err(serde_json::Error::custom(
            "model catalog schema must reference ../models.schema.json",
        ));
    }
    let mut identities = HashSet::new();
    for spec in &mut catalog.models {
        spec.provider_id = provider.to_owned();
        spec.model_messages
            .resolve(profiles)
            .and_then(|()| validate_model(spec))
            .map_err(|error| {
                serde_json::Error::custom(format!(
                    "model {}/{}: {error}",
                    spec.provider_id, spec.model_id
                ))
            })?;
        if !identities.insert((&spec.provider_id, &spec.model_id)) {
            return Err(serde_json::Error::custom(format!(
                "duplicate model {}/{}",
                spec.provider_id, spec.model_id
            )));
        }
    }
    Ok(catalog.models)
}

fn validate_model(spec: &StaticModelSpec) -> Result<(), serde_json::Error> {
    ProviderId::new(&spec.provider_id).map_err(serde_json::Error::custom)?;
    ModelId::new(&spec.model_id).map_err(serde_json::Error::custom)?;
    if spec.display_name.trim().is_empty() {
        return Err(serde_json::Error::custom("display name cannot be blank"));
    }
    spec.model().validate().map_err(serde_json::Error::custom)?;
    match (spec.context_window, spec.max_context_window) {
        (ContextWindow::Known(default), ContextWindow::Known(maximum)) if maximum < default => {
            return Err(serde_json::Error::custom(
                "maximum context window is below the default",
            ));
        }
        (ContextWindow::Unknown, ContextWindow::Known(_)) => {
            return Err(serde_json::Error::custom(
                "maximum context window requires a default",
            ));
        }
        _ => {}
    }
    if spec.auto_compact_token_limit == Some(0) {
        return Err(serde_json::Error::custom(
            "auto compact token limit must be positive",
        ));
    }
    Ok(())
}

/// Finds a model by its exact stable vendor and model identity.
pub fn find_static_model(model: &ModelRef) -> Option<&'static StaticModelSpec> {
    STATIC_MODEL_CATALOG.iter().find(|spec| {
        spec.provider_id == model.provider.as_str() && spec.model_id == model.model.as_str()
    })
}

pub(crate) fn attach_static_models(definitions: &mut [crate::ProviderDefinition]) {
    for definition in definitions {
        definition.models = static_models(definition.id.as_str());
    }
}

pub(crate) fn static_models(provider: &str) -> Vec<ash_protocol::Model> {
    STATIC_MODEL_CATALOG
        .iter()
        .filter(|spec| spec.provider_id == provider)
        .map(StaticModelSpec::model)
        .collect()
}

#[cfg(test)]
#[path = "model_catalog_tests.rs"]
mod tests;
