use crate::CoreError;
use crate::ToolService;
use crate::canonical_json::canonicalize_json;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolProfileSnapshot;
use sha2::Digest;
use sha2::Sha256;
use std::collections::BTreeSet;

pub(crate) const SELECTED_CODING_TOOL_PROFILE_ID: &str = "selected-coding";

pub(crate) const DEFAULT_CODING_TOOL_PROFILE_ID: &str = "coding";
pub(crate) const DEFAULT_CODING_TOOL_PROFILE_REVISION: &str = "coding-v1";

pub(crate) fn snapshot_tool_profile(
    definitions: &[ToolDefinition],
) -> Result<ToolProfileSnapshot, CoreError> {
    Ok(ToolProfileSnapshot {
        requested: None,
        id: DEFAULT_CODING_TOOL_PROFILE_ID.into(),
        revision: DEFAULT_CODING_TOOL_PROFILE_REVISION.into(),
        definition_digest: tool_definition_digest(definitions)?,
        tool_names: definitions
            .iter()
            .map(|definition| definition.name.clone())
            .collect(),
        parallel_tool_calls: true,
        disabled_tools: Vec::new(),
        allowed_tools: None,
    })
}

pub(crate) fn validate_tool_profile_snapshot(profile: &ToolProfileSnapshot) -> Result<(), String> {
    if profile.id.trim().is_empty() || profile.revision.trim().is_empty() {
        return Err("tool profile identity and revision must not be empty".into());
    }
    if !profile.definition_digest.starts_with("sha256:")
        || profile.definition_digest.len() != "sha256:".len() + 64
        || !profile.definition_digest["sha256:".len()..]
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err("tool profile definition digest must be a canonical SHA-256 digest".into());
    }
    let unique = profile.tool_names.iter().collect::<BTreeSet<_>>();
    if unique.len() != profile.tool_names.len() {
        return Err("tool profile names must be unique".into());
    }
    if profile.disabled_tools.len() > 4096
        || profile.disabled_tools.iter().collect::<BTreeSet<_>>().len()
            != profile.disabled_tools.len()
    {
        return Err("disabled tool names must be unique and contain at most 4096 entries".into());
    }
    if let Some(allowed) = &profile.allowed_tools
        && (allowed.len() > 4096 || allowed.iter().collect::<BTreeSet<_>>().len() != allowed.len())
    {
        return Err("allowed tool names must be unique and contain at most 4096 entries".into());
    }
    Ok(())
}

pub(crate) fn validate_tool_profile_definitions(
    profile: &ToolProfileSnapshot,
    definitions: &[ToolDefinition],
    tools: &dyn ToolService,
) -> Result<(), CoreError> {
    validate_tool_profile_snapshot(profile).map_err(CoreError::Context)?;
    let names = definitions
        .iter()
        .map(|definition| &definition.name)
        .collect::<Vec<_>>();
    if names.iter().copied().eq(&profile.tool_names) {
        if tool_definition_digest(definitions)? == profile.definition_digest {
            return Ok(());
        }
    } else {
        let conditional = tools.conditional_tool_definitions();
        let exposure_changed = conditional.iter().any(|definition| {
            profile.tool_names.contains(&definition.name) != names.contains(&&definition.name)
        });
        if exposure_changed {
            // Verify the old surface in its original order. Missing discovery helpers can be
            // reconstructed exactly, even when their catalog no longer has callable targets.
            let mut current = definitions
                .iter()
                .filter(|definition| profile.tool_names.contains(&definition.name))
                .peekable();
            let original = profile
                .tool_names
                .iter()
                .map(|name| {
                    if current
                        .peek()
                        .is_some_and(|definition| &definition.name == name)
                    {
                        current.next()
                    } else if !names.contains(&name) {
                        conditional
                            .iter()
                            .find(|definition| &definition.name == name)
                    } else {
                        None
                    }
                })
                .collect::<Option<Vec<_>>>();
            if let Some(original) = original
                && tool_definition_digest(&original)? == profile.definition_digest
            {
                return Ok(());
            }
        }
    }
    Err(CoreError::Context(format!(
        "frozen tool profile {}@{} no longer matches the current tool definitions",
        profile.id, profile.revision
    )))
}

fn tool_definition_digest(definitions: &[impl serde::Serialize]) -> Result<String, CoreError> {
    let mut value = serde_json::to_value(definitions).map_err(|error| {
        CoreError::Context(format!("failed to serialize tool profile: {error}"))
    })?;
    canonicalize_json(&mut value);
    let encoded = serde_json::to_vec(&value)
        .map_err(|error| CoreError::Context(format!("failed to encode tool profile: {error}")))?;
    Ok(format!("sha256:{:x}", Sha256::digest(encoded)))
}

#[cfg(test)]
#[path = "tool_profile_tests.rs"]
mod tests;
