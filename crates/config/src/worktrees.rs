use std::collections::HashMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::ConfigError;

const ROOT: &str = "git-worktree-root";
const FETCH: &str = "worktree-fetch-before-create";
const AUTO_CLEANUP: &str = "worktree-auto-cleanup-enabled";
const RETAIN: &str = "worktree-keep-count";
const CONFIRM: &str = "worktree-confirm-delete";

/// Device-local preferences stored in the existing desktop worktree keys.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorktreePreferences {
    pub root: Option<PathBuf>,
    pub fetch_before_create: bool,
    pub auto_cleanup_enabled: bool,
    pub keep_count: u32,
    pub confirm_delete: bool,
}

impl WorktreePreferences {
    pub fn from_desktop(desktop: &HashMap<String, Value>) -> Result<Self, ConfigError> {
        let boolean = |key, default| match desktop.get(key) {
            None => Ok(default),
            Some(value) => value
                .as_bool()
                .ok_or_else(|| ConfigError(format!("desktop.{key} must be a boolean"))),
        };
        let root = match desktop.get(ROOT) {
            None | Some(Value::Null) => None,
            Some(Value::String(value)) => {
                let path = value.trim();
                (!path.is_empty()).then(|| PathBuf::from(path))
            }
            _ => return Err(ConfigError(format!("desktop.{ROOT} must be a string"))),
        };
        let keep_count = match desktop.get(RETAIN) {
            None => 15,
            Some(value) => value
                .as_u64()
                .and_then(|count| u32::try_from(count).ok())
                .ok_or_else(|| {
                    ConfigError(format!("desktop.{RETAIN} must be a positive integer"))
                })?,
        };
        let settings = Self {
            root,
            fetch_before_create: boolean(FETCH, false)?,
            auto_cleanup_enabled: boolean(AUTO_CLEANUP, true)?,
            keep_count,
            confirm_delete: boolean(CONFIRM, true)?,
        };
        settings.validate()?;
        Ok(settings)
    }

    pub(crate) fn validate(&self) -> Result<(), ConfigError> {
        if self
            .root
            .as_ref()
            .is_some_and(|path| !path.is_absolute() || path.to_string_lossy().contains('\0'))
        {
            return Err(ConfigError(format!(
                "desktop.{ROOT} must be an absolute path"
            )));
        }
        if self.keep_count == 0 {
            return Err(ConfigError(format!(
                "desktop.{RETAIN} must be a positive integer"
            )));
        }
        Ok(())
    }

    pub(crate) fn write_to(&self, desktop: &mut HashMap<String, Value>) {
        if let Some(root) = &self.root {
            desktop.insert(
                ROOT.into(),
                Value::String(root.to_string_lossy().into_owned()),
            );
        } else {
            desktop.remove(ROOT);
        }
        desktop.insert(FETCH.into(), self.fetch_before_create.into());
        desktop.insert(AUTO_CLEANUP.into(), self.auto_cleanup_enabled.into());
        desktop.insert(RETAIN.into(), self.keep_count.into());
        desktop.insert(CONFIRM.into(), self.confirm_delete.into());
    }
}
