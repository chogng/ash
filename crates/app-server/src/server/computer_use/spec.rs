//! The export catalog and the desktop broker share the same tool identities and schemas.

use ash_protocol::ToolDefinition;
use ash_protocol::ToolName;

use crate::computer_use_tool_descriptions as descriptions;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Tool {
    SelectWindow,
    Observe,
    Act,
    Release,
}

impl Tool {
    pub(super) const ALL: [Self; 4] = [Self::SelectWindow, Self::Observe, Self::Act, Self::Release];

    fn name(self) -> &'static str {
        match self {
            Self::SelectWindow => "computer_use_select_window",
            Self::Observe => "computer_use_observe",
            Self::Act => "computer_use_act",
            Self::Release => "computer_use_release",
        }
    }

    #[cfg(any(test, all(windows, target_arch = "x86_64")))]
    pub(super) fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|tool| tool.name() == name)
    }

    pub(super) fn definition(self) -> ToolDefinition {
        let (description, parameters) = match self {
            Self::SelectWindow => (
                descriptions::COMPUTER_USE_SELECT_WINDOW,
                r#"{"type":"object","properties":{"query":{"type":["string","null"],"maxLength":128}},"required":["query"],"additionalProperties":false}"#,
            ),
            Self::Observe => (
                descriptions::COMPUTER_USE_OBSERVE,
                r#"{"type":"object","properties":{"screenshot":{"type":"boolean"}},"required":["screenshot"],"additionalProperties":false}"#,
            ),
            Self::Act => (
                descriptions::COMPUTER_USE_ACT,
                r#"{"type":"object","properties":{"observation":{"type":"integer","minimum":1},"element":{"type":"integer","minimum":0},"action":{"type":"string","enum":["invoke","select","scroll_into_view","set_value"]},"value":{"type":["string","null"],"maxLength":8192}},"required":["observation","element","action","value"],"additionalProperties":false}"#,
            ),
            Self::Release => (
                descriptions::COMPUTER_USE_RELEASE,
                r#"{"type":"object","properties":{},"required":[],"additionalProperties":false}"#,
            ),
        };
        ToolDefinition {
            name: ToolName::new(self.name()).expect("static Computer Use name"),
            description: description.into(),
            parameters: serde_json::from_str(parameters).expect("static Computer Use schema"),
            strict: true,
        }
    }
}
