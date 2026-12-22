//! Native Artifacts edit schemas and limits.
use ash_app_server_protocol::protocol::app_tools::ArtifactInitialContent;
use ash_app_server_protocol::protocol::app_tools::ArtifactKind;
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
            "description": "The latest revision returned by creation, a read or a saved edit."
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
    validate_size(edits)
}

pub(super) fn validate_creation(
    kind: ArtifactKind,
    content: &ArtifactInitialContent,
) -> Result<(), CoreError> {
    use ArtifactInitialContent as Content;
    use ArtifactKind as Kind;
    let valid = match (kind, content) {
        (_, Content::Blank {}) => true,
        (Kind::Docs, Content::Document { text }) => !text.trim().is_empty(),
        (Kind::Sheet, Content::Sheet { rows }) | (Kind::Data, Content::Data { rows, .. }) => {
            rows.first()
                .is_some_and(|first| rows.iter().all(|row| row.len() == first.len()))
                && rows.iter().flatten().any(|cell| !cell.trim().is_empty())
        }
        (
            Kind::Slides | Kind::Design | Kind::Whiteboard | Kind::Motion,
            Content::Canvas { edits },
        ) => (1..=MAX_EDITS).contains(&edits.len()),
        _ => false,
    };
    if !valid {
        return Err(CoreError::InvalidInput(
            "expected nonempty initial content matching the artifact kind".into(),
        ));
    }
    validate_size(content)
}

fn validate_size(value: &(impl Serialize + ?Sized)) -> Result<(), CoreError> {
    let bytes =
        serde_json::to_vec(value).map_err(|error| CoreError::InvalidInput(error.to_string()))?;
    if bytes.len() > MAX_EDIT_BYTES {
        return Err(CoreError::InvalidInput(
            "artifact content exceeds 512 KiB".into(),
        ));
    }
    Ok(())
}
