//! Native Code Mode control schemas shared by the broker and catalog export.
use ash_protocol::ToolDefinition;
use ash_protocol::ToolName;

pub(crate) const EXEC_TOOL_NAME: &str = "exec";
pub(crate) const WAIT_TOOL_NAME: &str = "wait";

/// Returns the model definitions for the two Code Mode controls.
pub fn control_definitions() -> Vec<ToolDefinition> {
    // Strict providers require every object property. Nullable values retain optional
    // controls and the source/code alias without forcing callers to choose defaults.
    vec![
        ToolDefinition {
            name: tool_name(EXEC_TOOL_NAME),
            description: crate::tool_descriptions::EXEC.into(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "source": { "type": ["string", "null"], "description": "JavaScript source. Supply source or its code alias." },
                    "code": { "type": ["string", "null"], "description": "Alias for source; use null when supplying source." },
                    "yieldTimeMs": { "type": ["integer", "null"], "minimum": 0 },
                    "maxOutputTokens": { "type": ["integer", "null"], "minimum": 1 }
                },
                "required": ["source", "code", "yieldTimeMs", "maxOutputTokens"],
                "additionalProperties": false
            }),
            strict: true,
        },
        ToolDefinition {
            name: tool_name(WAIT_TOOL_NAME),
            description: crate::tool_descriptions::WAIT.into(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "cellId": { "type": "string" },
                    "yieldTimeMs": { "type": ["integer", "null"], "minimum": 0 },
                    "maxOutputTokens": { "type": ["integer", "null"], "minimum": 1 },
                    "terminate": { "type": ["boolean", "null"] }
                },
                "required": ["cellId", "yieldTimeMs", "maxOutputTokens", "terminate"],
                "additionalProperties": false
            }),
            strict: true,
        },
    ]
}

#[cfg(feature = "code-mode")]
pub(crate) fn control_definition(name: &ToolName) -> Option<ToolDefinition> {
    control_definitions()
        .into_iter()
        .find(|definition| &definition.name == name)
}

#[cfg(feature = "code-mode")]
pub(crate) fn is_control_name(name: &ToolName) -> bool {
    matches!(name.as_str(), EXEC_TOOL_NAME | WAIT_TOOL_NAME)
}

fn tool_name(value: &str) -> ToolName {
    ToolName::new(value).expect("Code Mode control tool names are valid")
}
