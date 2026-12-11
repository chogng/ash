use crate::CoreError;

#[derive(Debug)]
pub(super) struct ParsedExecSource {
    pub(super) source: String,
    pub(super) yield_time_ms: Option<u64>,
    pub(super) max_output_tokens: Option<u32>,
}

pub(super) fn parse_exec_source(source: &str) -> Result<ParsedExecSource, CoreError> {
    let (first_line, body) = match source.split_once('\n') {
        Some((first_line, body)) => (first_line, body),
        None => (source, ""),
    };
    let Some(config_text) = first_line.trim().strip_prefix("// @exec:") else {
        return Ok(ParsedExecSource {
            source: source.to_owned(),
            yield_time_ms: None,
            max_output_tokens: None,
        });
    };
    let config =
        serde_json::from_str::<serde_json::Value>(config_text.trim()).map_err(|error| {
            CoreError::InvalidInput(format!("invalid Code Mode @exec configuration: {error}"))
        })?;
    let object = config.as_object().ok_or_else(|| {
        CoreError::InvalidInput("Code Mode @exec configuration must be a JSON object".into())
    })?;
    for key in object.keys() {
        if !matches!(
            key.as_str(),
            "yieldTimeMs" | "yield_time_ms" | "maxOutputTokens" | "max_output_tokens"
        ) {
            return Err(CoreError::InvalidInput(format!(
                "unsupported Code Mode @exec option: {key}"
            )));
        }
    }
    let yield_time_ms = directive_u64(object, &["yieldTimeMs", "yield_time_ms"])?;
    let max_output_tokens = directive_u64(object, &["maxOutputTokens", "max_output_tokens"])?
        .map(|value| {
            let value = u32::try_from(value).map_err(|_| {
                CoreError::InvalidInput("Code Mode @exec maxOutputTokens is too large".into())
            })?;
            if value == 0 {
                return Err(CoreError::InvalidInput(
                    "Code Mode @exec maxOutputTokens must be greater than zero".into(),
                ));
            }
            Ok(value)
        })
        .transpose()?;
    if body.trim().is_empty() {
        return Err(CoreError::InvalidInput(
            "Code Mode @exec configuration must be followed by JavaScript source".into(),
        ));
    }
    Ok(ParsedExecSource {
        source: body.to_owned(),
        yield_time_ms,
        max_output_tokens,
    })
}

fn directive_u64(
    object: &serde_json::Map<String, serde_json::Value>,
    keys: &[&str],
) -> Result<Option<u64>, CoreError> {
    let mut value = None;
    for key in keys {
        if let Some(candidate) = object.get(*key) {
            if value.is_some() {
                return Err(CoreError::InvalidInput(format!(
                    "Code Mode @exec options `{}` and `{}` are aliases; provide one",
                    keys[0], keys[1]
                )));
            }
            value = Some(candidate.as_u64().ok_or_else(|| {
                CoreError::InvalidInput(format!(
                    "Code Mode @exec option `{key}` must be an integer"
                ))
            })?);
        }
    }
    Ok(value)
}

pub(super) fn required_string(
    arguments: &serde_json::Value,
    keys: &[&str],
    label: &str,
) -> Result<String, CoreError> {
    let object = arguments.as_object().ok_or_else(|| {
        CoreError::InvalidInput("Code Mode control arguments must be an object".into())
    })?;
    keys.iter()
        .find_map(|key| object.get(*key).and_then(serde_json::Value::as_str))
        .filter(|value| !value.trim().is_empty())
        .map(str::to_owned)
        .ok_or_else(|| {
            CoreError::InvalidInput(format!("Code Mode control argument `{label}` is required"))
        })
}

pub(super) fn optional_u64(
    arguments: &serde_json::Value,
    keys: &[&str],
) -> Result<Option<u64>, CoreError> {
    let Some(object) = arguments.as_object() else {
        return Err(CoreError::InvalidInput(
            "Code Mode control arguments must be an object".into(),
        ));
    };
    for key in keys {
        if let Some(value) = object.get(*key).filter(|value| !value.is_null()) {
            return value.as_u64().map(Some).ok_or_else(|| {
                CoreError::InvalidInput(format!(
                    "Code Mode control argument `{key}` must be an integer"
                ))
            });
        }
    }
    Ok(None)
}
