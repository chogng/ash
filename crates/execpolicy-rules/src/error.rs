use std::path::PathBuf;

#[derive(Debug, Clone, Eq, PartialEq)]
pub struct TextPosition {
    pub line: usize,
    pub column: usize,
}

#[derive(Debug, Clone, Eq, PartialEq)]
pub struct TextRange {
    pub start: TextPosition,
    pub end: TextPosition,
}

#[derive(Debug, Clone, Eq, PartialEq)]
pub struct ErrorLocation {
    pub path: PathBuf,
    pub range: TextRange,
}

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("unknown execution decision {0:?}")]
    InvalidDecision(String),
    #[error("invalid rule: {0}")]
    InvalidRule(String),
    #[error("invalid command prefix: {0}")]
    InvalidPattern(String),
    #[error("expected a match for {examples:?}")]
    ExampleDidNotMatch { examples: Vec<String> },
    #[error("unexpected match for {examples:?}")]
    ExampleDidMatch { examples: Vec<String> },
    #[error("{}:{}:{}: {source}", location.path.display(), location.range.start.line, location.range.start.column)]
    Located {
        location: Box<ErrorLocation>,
        source: Box<Self>,
    },
}

impl Error {
    pub fn with_location(self, at: ErrorLocation) -> Self {
        if self.location().is_some() {
            return self;
        }
        Self::Located {
            source: Box::new(self),
            location: Box::new(at),
        }
    }

    pub fn location(&self) -> Option<&ErrorLocation> {
        if let Self::Located { location, .. } = self {
            Some(location)
        } else {
            None
        }
    }
}
