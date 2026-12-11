//! Native Artifacts edit schemas and limits.
use core_api::CoreError;
use schemars::JsonSchema;
use schemars::generate::SchemaSettings;
use serde::Serialize;
use serde_json::Value;
use serde_json::json;

const MAX_EDITS: usize = 128;
const MAX_EDIT_BYTES: usize = 512 * 1024;

pub(super) fn edit_parameters<T: JsonSchema>() -> Value {
    let mut edits = serde_json::to_value(
        SchemaSettings::draft2020_12()
            .with(|settings| settings.inline_subschemas = true)
            .into_generator()
            .into_root_schema_for::<Vec<T>>(),
    )
    .expect("artifact edit schema serializes");
    edits["minItems"] = json!(1);
    edits["maxItems"] = json!(MAX_EDITS);
    edits["description"] = json!("Ordered batch of edits to validate and save together.");
    super::catalog::object_parameters(json!({
        "revision": {
            "type": "string",
            "pattern": "^[0-9a-f]{64}$",
            "description": "The exact revision returned by read_bound_artifact."
        },
        "edits": edits
    }))
}

pub(super) fn validate<T: Serialize>(revision: &str, edits: &[T]) -> Result<(), CoreError> {
    if revision.len() != 64
        || !revision
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err(CoreError::InvalidInput("invalid artifact revision".into()));
    }
    if !(1..=MAX_EDITS).contains(&edits.len()) {
        return Err(CoreError::InvalidInput(
            "expected 1 to 128 artifact edits".into(),
        ));
    }
    let bytes =
        serde_json::to_vec(edits).map_err(|error| CoreError::InvalidInput(error.to_string()))?;
    if bytes.len() > MAX_EDIT_BYTES {
        return Err(CoreError::InvalidInput(
            "artifact edit batch exceeds 512 KiB".into(),
        ));
    }
    Ok(())
}
