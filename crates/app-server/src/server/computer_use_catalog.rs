//! Model definitions for the optional Windows Computer Use provider.

use ash_protocol::ToolDefinition;
use ash_protocol::ToolName;

pub(super) const SELECT: &str = "computer_use_select_window";
pub(super) const OBSERVE: &str = "computer_use_observe";
pub(super) const ACT: &str = "computer_use_act";
pub(super) const RELEASE: &str = "computer_use_release";

const DEFINITIONS: [(&str, &str, &str); 4] = [
    (
        SELECT,
        crate::computer_use_tool_descriptions::COMPUTER_USE_SELECT_WINDOW,
        r#"{"type":"object","properties":{"query":{"type":["string","null"],"maxLength":128}},"required":["query"],"additionalProperties":false}"#,
    ),
    (
        OBSERVE,
        crate::computer_use_tool_descriptions::COMPUTER_USE_OBSERVE,
        r#"{"type":"object","properties":{"screenshot":{"type":"boolean"}},"required":["screenshot"],"additionalProperties":false}"#,
    ),
    (
        ACT,
        crate::computer_use_tool_descriptions::COMPUTER_USE_ACT,
        r#"{"type":"object","properties":{"observation":{"type":"integer","minimum":1},"element":{"type":"integer","minimum":0},"action":{"type":"string","enum":["invoke","select","scroll_into_view","set_value"]},"value":{"type":["string","null"],"maxLength":8192}},"required":["observation","element","action","value"],"additionalProperties":false}"#,
    ),
    (
        RELEASE,
        crate::computer_use_tool_descriptions::COMPUTER_USE_RELEASE,
        r#"{"type":"object","properties":{},"required":[],"additionalProperties":false}"#,
    ),
];

#[cfg(all(windows, target_arch = "x86_64"))]
pub(super) fn contains(name: &str) -> bool {
    DEFINITIONS
        .iter()
        .any(|(definition, ..)| *definition == name)
}

pub(super) fn definitions() -> Vec<ToolDefinition> {
    DEFINITIONS
        .iter()
        .map(|(name, description, parameters)| ToolDefinition {
            name: ToolName::new(*name).expect("static Computer Use name"),
            description: (*description).into(),
            parameters: serde_json::from_str(parameters).expect("static Computer Use schema"),
            strict: true,
        })
        .collect()
}
