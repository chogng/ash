use std::fmt;

/// An externally supplied identifier contained no non-whitespace characters.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InvalidIdentifier {
    kind: &'static str,
}

impl fmt::Display for InvalidIdentifier {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{} must not be empty", self.kind)
    }
}

impl std::error::Error for InvalidIdentifier {}

/// Rejects blank identifiers while preserving the original spelling of opaque values.
pub fn validate_identifier(
    value: impl Into<String>,
    kind: &'static str,
) -> Result<String, InvalidIdentifier> {
    let value = value.into();
    if value.trim().is_empty() {
        return Err(InvalidIdentifier { kind });
    }
    Ok(value)
}
