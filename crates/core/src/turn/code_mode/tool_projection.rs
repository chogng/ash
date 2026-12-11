use crate::CoreError;
use ash_code_mode_protocol::CodeModeToolKind;
use ash_code_mode_protocol::EnabledTool;
use ash_protocol::ToolDefinition;
use std::collections::BTreeSet;

pub(super) fn normalize_code_name(name: &str) -> Result<String, CoreError> {
    ash_tools::CodeModeToolName::from_tool_name(name)
        .map(|name| name.as_str().to_owned())
        .map_err(|error| CoreError::Policy(error.to_string()))
}

pub(super) fn projected_tools(
    definitions: &[ToolDefinition],
) -> Result<Vec<EnabledTool>, CoreError> {
    let mut projected = definitions
        .iter()
        .map(|definition| {
            Ok(EnabledTool {
                global_name: normalize_code_name(definition.name.as_str())?,
                tool_name: definition.name.to_string(),
                description: format!(
                    "{}\nCode mode: await tools.{}(<arguments>)",
                    definition.description,
                    normalize_code_name(definition.name.as_str())?
                ),
                kind: CodeModeToolKind::Function,
                input_schema: definition.parameters.clone(),
            })
        })
        .collect::<Result<Vec<_>, CoreError>>()?;
    projected.sort_by(|left, right| left.global_name.cmp(&right.global_name));
    let mut names = BTreeSet::new();
    for tool in &projected {
        if !names.insert(tool.global_name.clone()) {
            return Err(CoreError::Policy(format!(
                "Code Mode tool name collision: {}",
                tool.global_name
            )));
        }
    }
    Ok(projected)
}
