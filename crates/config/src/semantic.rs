use ash_protocol::ModelRef;
use serde::Deserialize;
use serde::Serialize;

/// Device-local semantic models. A domain may override the shared selection.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SemanticModelSelection {
    pub embedding_model: ModelRef,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rerank_model: Option<ModelRef>,
}
