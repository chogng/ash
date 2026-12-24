use crate::RoomSnapshot;
use crate::RoomSubmitResult;
use crate::RoomUpdate;
use getrandom::getrandom;
use serde_json::Value;

pub(crate) const MAX_DOCUMENT_BYTES: usize = 4 * 1024 * 1024;
pub(crate) const MAX_TRANSACTION_BYTES: usize = 1_048_576;
pub(crate) const MAX_ROOM_HISTORY: usize = 512;
pub(crate) const MAX_JAVASCRIPT_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

/// Match the clients' UTF-16 length unit so persisted channel members also work in notes.
pub(crate) fn valid_display_name(value: &str, max_length: usize) -> bool {
    !value.is_empty()
        && value.encode_utf16().count() <= max_length
        && !value.chars().any(char::is_control)
}

/// Recoverable ordered history returned by a durable collaboration authority.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RoomReplay {
    Updates(Vec<RoomUpdate>),
    Resync(RoomSnapshot),
}

pub(crate) fn validate_identifier(value: &str, name: &str) -> Result<(), String> {
    if value.is_empty() || value.len() > 128 {
        return Err(format!("{name} must contain between 1 and 128 characters"));
    }
    if !value
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err(format!(
            "{name} may contain only letters, numbers, '-' and '_'"
        ));
    }
    Ok(())
}

pub(crate) fn validate_javascript_safe_integer(
    value: u64,
    name: &str,
    minimum: u64,
) -> Result<(), String> {
    if value < minimum || value > MAX_JAVASCRIPT_SAFE_INTEGER {
        return Err(format!(
            "{name} must be between {minimum} and {MAX_JAVASCRIPT_SAFE_INTEGER}"
        ));
    }
    Ok(())
}

pub(crate) fn validate_presence_selection(value: &str) -> Result<(), String> {
    let selection = parse_json_object(value, 64 * 1024, "presence selection")?;
    validate_selection(&Value::Object(selection))
}

pub(crate) fn snapshot(room_id: &str, version: u64, document: String) -> RoomSnapshot {
    RoomSnapshot {
        epoch: None,
        room_id: room_id.into(),
        version,
        document,
    }
}

pub(crate) fn replay(
    room_id: &str,
    version: u64,
    document: String,
    updates: Vec<RoomUpdate>,
    base_version: u64,
) -> RoomReplay {
    let history_start = updates
        .first()
        .map(|update| update.base_version)
        .unwrap_or(version);
    if base_version < history_start {
        return RoomReplay::Resync(snapshot(room_id, version, document));
    }
    RoomReplay::Updates(
        updates
            .into_iter()
            .filter(|update| update.version > base_version)
            .collect(),
    )
}

pub(crate) fn replay_submit_result(replay: RoomReplay) -> RoomSubmitResult {
    match replay {
        RoomReplay::Updates(updates) => RoomSubmitResult::Conflict { updates },
        RoomReplay::Resync(snapshot) => RoomSubmitResult::Resync { snapshot },
    }
}

pub(crate) fn random_room_id() -> Result<String, String> {
    random_identifier("document-", 16)
}

pub(crate) fn random_access_token() -> Result<String, String> {
    random_identifier("document-access-", 32)
}

pub(crate) fn random_principal_id() -> Result<String, String> {
    random_identifier("document-member-", 16)
}

fn random_identifier(prefix: &str, bytes: usize) -> Result<String, String> {
    let mut random = vec![0_u8; bytes];
    getrandom(&mut random)
        .map_err(|error| format!("Could not create a collaboration room ID: {error}"))?;
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut room_id = String::from(prefix);
    for byte in random {
        room_id.push(HEX[(byte >> 4) as usize] as char);
        room_id.push(HEX[(byte & 0x0f) as usize] as char);
    }
    Ok(room_id)
}

fn parse_json_object(
    value: &str,
    maximum_bytes: usize,
    name: &str,
) -> Result<serde_json::Map<String, Value>, String> {
    if value.is_empty() || value.len() > maximum_bytes {
        return Err(format!(
            "{name} must contain between 1 and {maximum_bytes} bytes"
        ));
    }
    let json: Value =
        serde_json::from_str(value).map_err(|_| format!("{name} must contain valid JSON"))?;
    json.as_object()
        .cloned()
        .ok_or_else(|| format!("{name} must contain a JSON object"))
}

fn validate_selection(value: &Value) -> Result<(), String> {
    let Some(selection) = value.as_object() else {
        return Err("transaction selection must be an object".into());
    };
    match selection.get("kind").and_then(Value::as_str) {
        Some("all") => Ok(()),
        Some("node") => validate_non_empty_string(selection.get("nodeId"), "node selection nodeId"),
        Some("text") => {
            validate_point(selection.get("anchor"), "text selection anchor")?;
            validate_point(selection.get("head"), "text selection head")
        }
        _ => Err("transaction selection has an unknown kind".into()),
    }
}

fn validate_point(value: Option<&Value>, name: &str) -> Result<(), String> {
    let Some(point) = value.and_then(Value::as_object) else {
        return Err(format!("{name} must be an object"));
    };
    validate_non_empty_string(point.get("nodeId"), &format!("{name} nodeId"))?;
    validate_safe_integer(point.get("offset"), &format!("{name} offset"))
}

fn validate_non_empty_string(value: Option<&Value>, name: &str) -> Result<(), String> {
    if !value.is_some_and(|value| {
        value
            .as_str()
            .is_some_and(|value| !value.is_empty() && value.len() <= 128)
    }) {
        return Err(format!("{name} must be a non-empty string up to 128 bytes"));
    }
    Ok(())
}

fn validate_safe_integer(value: Option<&Value>, name: &str) -> Result<(), String> {
    if !value.is_some_and(|value| {
        value
            .as_i64()
            .is_some_and(|value| value >= 0 && value <= MAX_JAVASCRIPT_SAFE_INTEGER as i64)
    }) {
        return Err(format!(
            "{name} must be a non-negative JavaScript-safe integer"
        ));
    }
    Ok(())
}

pub(crate) const LEASE_MILLIS: u64 = 86_400_000;
pub(crate) const RECEIPTS_PER_CLIENT: u64 = 512;

pub(crate) fn now_millis() -> Result<u64, String> {
    use std::time::SystemTime;
    use std::time::UNIX_EPOCH;
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis() as u64)
}

/// Length-delimited JSON prevents ambiguous concatenations; only a digest is retained.
pub(crate) fn request_digest(params: &crate::RoomSubmitParams) -> String {
    use sha2::Digest;
    format!(
        "{:x}",
        sha2::Sha256::digest(
            serde_json::to_vec(&(params.base_version, &params.transaction, &params.document))
                .expect("strings serialize")
        )
    )
}
