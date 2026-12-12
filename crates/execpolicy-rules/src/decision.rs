use crate::Error;
use crate::Result;
use serde::Serialize;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Decision {
    Allow,
    Prompt,
    PromptUser,
    Forbidden,
}

impl Decision {
    /// A reviewer can escalate to PromptUser at runtime. Rule authors cannot.
    pub fn parse(value: &str) -> Result<Self> {
        match value {
            "allow" => Ok(Self::Allow),
            "prompt" => Ok(Self::Prompt),
            "forbidden" => Ok(Self::Forbidden),
            _ => Err(Error::InvalidDecision(value.into())),
        }
    }
}
