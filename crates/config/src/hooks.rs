use crate::ConfigError;
use ash_file_access::Dir;
use ash_protocol::BuiltinHook;
use serde::Deserialize;
use serde::Serialize;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::fs;
use std::path::Path;
use std::path::PathBuf;

/// Stable namespaced identity for one declarative Hook.
#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(transparent)]
pub struct HookId(String);

impl HookId {
    pub fn new(value: impl Into<String>) -> Result<Self, ConfigError> {
        let value = value.into();
        let Some((namespace, local_id)) = value.split_once(":hook:") else {
            return Err(ConfigError(
                "Hook id must use '<namespace>:hook:<local-id>' form".into(),
            ));
        };
        if namespace.trim().is_empty()
            || local_id.trim().is_empty()
            || namespace.contains(char::is_whitespace)
            || local_id.contains(':')
            || local_id.contains(char::is_whitespace)
            || value.contains('\0')
        {
            return Err(ConfigError(
                "Hook id must use '<namespace>:hook:<local-id>' form".into(),
            ));
        }
        Ok(Self(value))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn builtin(&self) -> Option<BuiltinHook> {
        BuiltinHook::ALL
            .into_iter()
            .find(|hook| hook.hook_id() == self.as_str())
    }

    pub(crate) fn belongs_to_namespace(&self, namespace: &str) -> bool {
        self.0
            .strip_prefix(namespace)
            .is_some_and(|suffix| suffix.starts_with(":hook:"))
    }
}

impl std::fmt::Display for HookId {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl<'de> Deserialize<'de> for HookId {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        Self::new(String::deserialize(deserializer)?).map_err(serde::de::Error::custom)
    }
}

pub use ash_protocol::HookEvent;

/// Desired enablement of one Hook declaration.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase")]
pub enum HookEnablement {
    #[default]
    Disabled,
    Enabled,
}

/// Optional exact tool-name filter for tool-related Hook events.
///
/// An empty set matches every tool for `beforeTool` and `afterTool`. `turnCompleted` requires an
/// empty set because it has no tool subject.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HookMatcher {
    #[serde(default)]
    pub tool_names: BTreeSet<String>,
}

/// Declarative Hook action. Runtime execution still requires policy and sandbox approval.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", tag = "type", deny_unknown_fields)]
pub enum HookAction {
    Recipe {
        recipe: ash_protocol::HookRecipe,
        #[serde(default)]
        message: String,
    },
    Runtime {
        runtime: ash_protocol::ToolRuntime,
        args: Vec<String>,
    },
    Process {
        program: String,
        #[serde(default)]
        args: Vec<String>,
    },
}

/// Runtime-free Hook declaration stored in User or Directory TOML.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HookConfig {
    pub id: HookId,
    pub event: HookEvent,
    #[serde(default)]
    pub matcher: HookMatcher,
    pub action: HookAction,
    #[serde(default)]
    pub enablement: HookEnablement,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub claude_pre_tool_use: Option<ash_protocol::ClaudePreToolUseHook>,
}

impl HookConfig {
    fn validate(&self) -> Result<(), ConfigError> {
        if let Some(compatibility) = self.claude_pre_tool_use {
            if !matches!(self.action, HookAction::Process { .. })
                || self.event != HookEvent::PreToolUse
                || !(1..=600).contains(&compatibility.timeout_seconds)
            {
                return Err(ConfigError(
                    "Claude Hook compatibility requires preToolUse and a timeout of 1–600 seconds"
                        .into(),
                ));
            }
        }
        if !self.event.accepts_tool_matcher() && !self.matcher.tool_names.is_empty() {
            return Err(ConfigError(
                "this Hook event cannot match tool names".into(),
            ));
        }
        for tool_name in &self.matcher.tool_names {
            validate_text(tool_name, "Hook tool name")?;
        }
        match &self.action {
            HookAction::Recipe { recipe, message } => {
                if self.event != recipe.event() {
                    return Err(ConfigError("Hook recipe does not match its event".into()));
                }
                if matches!(
                    recipe,
                    ash_protocol::HookRecipe::Lint | ash_protocol::HookRecipe::Notify
                ) {
                    validate_text(message, "Hook message")?;
                } else if !message.is_empty() {
                    return Err(ConfigError(
                        "This Hook recipe does not accept a message".into(),
                    ));
                }
                if message.len() > 1024 {
                    return Err(ConfigError("Hook message exceeds 1024 bytes".into()));
                }
            }
            HookAction::Process { args, .. } | HookAction::Runtime { args, .. } => {
                if let HookAction::Process { program, .. } = &self.action {
                    validate_text(program, "Hook process program")?;
                } else if args.is_empty() {
                    return Err(ConfigError(
                        "Managed Hook runtime requires arguments".into(),
                    ));
                }
                for argument in args {
                    validate_text(argument, "Hook process argument")?;
                }
            }
        }
        Ok(())
    }
}

/// Hook declarations keyed by namespaced identity.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HooksConfig {
    #[serde(default)]
    pub hooks: BTreeMap<HookId, HookConfig>,
    /// Events paused in this source. Individual Hook enablement is retained.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub paused_events: BTreeSet<HookEvent>,
    /// Opt-in choices for product-owned global Hooks. Their declarations are supplied by Ash.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub enabled_builtins: BTreeSet<BuiltinHook>,
}

impl HooksConfig {
    /// Includes disabled built-ins for discovery. These declarations are never written to TOML.
    pub fn builtin_declarations(&self) -> impl Iterator<Item = HookConfig> + '_ {
        BuiltinHook::ALL.into_iter().map(|builtin| HookConfig {
            id: HookId(builtin.hook_id().to_owned()),
            event: builtin.event(),
            matcher: HookMatcher::default(),
            action: builtin_action(builtin),
            enablement: if self.enabled_builtins.contains(&builtin) {
                HookEnablement::Enabled
            } else {
                HookEnablement::Disabled
            },
            claude_pre_tool_use: None,
        })
    }

    pub(crate) fn set_global_hook_enablement(
        &mut self,
        hook_id: &HookId,
        enablement: HookEnablement,
    ) -> Result<(), ConfigError> {
        if let Some(builtin) = hook_id.builtin() {
            match enablement {
                HookEnablement::Enabled => self.enabled_builtins.insert(builtin),
                HookEnablement::Disabled => self.enabled_builtins.remove(&builtin),
            };
        } else {
            let hook = self
                .hooks
                .get_mut(hook_id)
                .ok_or_else(|| ConfigError(format!("Hook '{hook_id}' is not configured")))?;
            hook.enablement = enablement;
        }
        Ok(())
    }

    pub(crate) fn set_event_enablement(
        &mut self,
        event: HookEvent,
        enablement: HookEnablement,
    ) -> Result<(), ConfigError> {
        if !BuiltinHook::ALL
            .iter()
            .any(|builtin| builtin.event() == event)
        {
            self.require_event(event)?;
        }
        match enablement {
            HookEnablement::Enabled => self.paused_events.remove(&event),
            HookEnablement::Disabled => self.paused_events.insert(event),
        };
        Ok(())
    }

    fn require_event(&self, event: HookEvent) -> Result<(), ConfigError> {
        if !self.hooks.values().any(|hook| hook.event == event) {
            return Err(ConfigError(format!(
                "No Hooks are configured for {event:?}"
            )));
        }
        Ok(())
    }

    pub(crate) fn validate_for_namespace(&self, namespace: &str) -> Result<(), ConfigError> {
        if namespace != "user" && !self.enabled_builtins.is_empty() {
            return Err(ConfigError(
                "Only the global Hook configuration can enable built-in Hooks".into(),
            ));
        }
        for (hook_id, hook) in &self.hooks {
            if &hook.id != hook_id {
                return Err(ConfigError(format!(
                    "Hook entry '{}' contains declaration for '{}'",
                    hook_id, hook.id
                )));
            }
            if !hook_id.belongs_to_namespace(namespace) {
                return Err(ConfigError(format!(
                    "Hook '{}' is outside the '{namespace}' namespace",
                    hook_id
                )));
            }
            hook.validate()?;
        }
        Ok(())
    }
}

fn builtin_action(builtin: BuiltinHook) -> HookAction {
    let mut args = vec!["--no-optional-locks", "-c", "core.fsmonitor=false"];
    match builtin {
        BuiltinHook::GitStatusOnSessionStart => {
            args.extend(["status", "--short", "--branch", "--untracked-files=no"]);
        }
        BuiltinHook::GitWorktreeCheckOnStop | BuiltinHook::GitIndexCheckOnStop => {
            args.extend(["diff", "--no-ext-diff", "--no-textconv", "--check"]);
            if builtin == BuiltinHook::GitIndexCheckOnStop {
                args.push("--cached");
            }
        }
    }
    HookAction::Process {
        program: "git".to_owned(),
        args: args.into_iter().map(str::to_owned).collect(),
    }
}

pub(crate) fn document_path(config_path: &Path) -> PathBuf {
    if config_path
        .file_name()
        .is_some_and(|name| name == "config.toml")
    {
        config_path.with_file_name("hooks.toml")
    } else {
        // Embedders can keep several independent ConfigStores in one directory.
        config_path.with_extension("hooks.toml")
    }
}

pub const PROJECT_HOOKS_PATH: &str = ".ash/hooks.toml";

/// An editable project Hook snapshot, with its original bytes for conflict detection.
#[derive(Debug)]
pub struct ProjectHookDocument {
    pub path: PathBuf,
    pub hooks: HooksConfig,
    source: String,
}

impl ProjectHookDocument {
    pub fn source(&self) -> &str {
        &self.source
    }

    /// Pauses or resumes the event while retaining all declaration fields.
    pub fn edit_event_enablement(
        &self,
        event: HookEvent,
        enablement: HookEnablement,
    ) -> Result<Option<String>, ConfigError> {
        self.hooks.require_event(event)?;
        let mut paused_events = self.hooks.paused_events.clone();
        let changed = match enablement {
            HookEnablement::Enabled => paused_events.remove(&event),
            HookEnablement::Disabled => paused_events.insert(event),
        };
        if !changed {
            return Ok(None);
        }
        let mut document = self
            .source
            .parse::<toml_edit::DocumentMut>()
            .map_err(|error| ConfigError(error.to_string()))?;
        if paused_events.is_empty() {
            document.remove("pausedEvents");
        } else {
            let events = toml::Value::try_from(&paused_events)
                .map_err(|error| ConfigError(error.to_string()))?;
            let mut value = events
                .to_string()
                .parse::<toml_edit::Value>()
                .map_err(|error| ConfigError(error.to_string()))?;
            if let Some(previous) = document
                .get("pausedEvents")
                .and_then(toml_edit::Item::as_value)
            {
                *value.decor_mut() = previous.decor().clone();
            }
            document.insert("pausedEvents", toml_edit::Item::Value(value));
        }
        Ok(Some(document.to_string()))
    }

    /// Changes only the target declaration's enablement, preserving the rest of the TOML.
    pub fn edit_enablement(
        &self,
        hook_id: &HookId,
        enablement: HookEnablement,
    ) -> Result<Option<String>, ConfigError> {
        let hook = self
            .hooks
            .hooks
            .get(hook_id)
            .ok_or_else(|| ConfigError(format!("Hook '{hook_id}' is no longer configured")))?;
        if hook.enablement == enablement {
            return Ok(None);
        }
        let mut document = self
            .source
            .parse::<toml_edit::DocumentMut>()
            .map_err(|error| ConfigError(error.to_string()))?;
        let table = document
            .get_mut(hook_id.as_str())
            .and_then(toml_edit::Item::as_table_like_mut)
            .ok_or_else(|| ConfigError(format!("Hook '{hook_id}' has no editable table")))?;
        let mut value = toml_edit::Value::from(match enablement {
            HookEnablement::Enabled => "enabled",
            HookEnablement::Disabled => "disabled",
        });
        if let Some(previous) = table
            .get_mut("enablement")
            .and_then(toml_edit::Item::as_value_mut)
        {
            *value.decor_mut() = previous.decor().clone();
            *previous = value;
        } else {
            table.insert("enablement", toml_edit::Item::Value(value));
        }
        Ok(Some(document.to_string()))
    }
}

/// Reads the project Hook document through the caller's directory handle after discovery is authorized.
pub fn read_project_hooks(dir: &Dir) -> Result<ProjectHookDocument, ConfigError> {
    let path = dir.canonical_path().join(PROJECT_HOOKS_PATH);
    let source = read_source(
        dir.directory().handle().read_to_string(PROJECT_HOOKS_PATH),
        &path,
    )?;
    let hooks = decode_source(&source, &path, &format!("dir:{}", dir.id()))?;
    Ok(ProjectHookDocument {
        path,
        hooks,
        source,
    })
}

pub(crate) fn read_document(path: &Path, namespace: &str) -> Result<HooksConfig, ConfigError> {
    let source = read_source(fs::read_to_string(path), path)?;
    decode_source(&source, path, namespace)
}

fn read_source(source: std::io::Result<String>, path: &Path) -> Result<String, ConfigError> {
    match source {
        Ok(source) => Ok(source),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(error) => Err(ConfigError(format!(
            "could not read '{}': {error}",
            path.display()
        ))),
    }
}

fn decode_source(source: &str, path: &Path, namespace: &str) -> Result<HooksConfig, ConfigError> {
    decode_document(source, namespace).map_err(|error| {
        ConfigError(format!(
            "invalid Hook configuration '{}': {error}",
            path.display()
        ))
    })
}

pub(crate) fn decode_document(source: &str, namespace: &str) -> Result<HooksConfig, ConfigError> {
    let mut table: toml::Table =
        toml::from_str(source).map_err(|error| ConfigError(error.to_string()))?;
    let paused_events = table
        .remove("pausedEvents")
        .map(toml::Value::try_into)
        .transpose()
        .map_err(|error| ConfigError(error.to_string()))?
        .unwrap_or_default();
    let enabled_builtins = table
        .remove("enabledBuiltins")
        .map(toml::Value::try_into)
        .transpose()
        .map_err(|error| ConfigError(error.to_string()))?
        .unwrap_or_default();
    let hooks = HooksConfig {
        hooks: table
            .try_into()
            .map_err(|error| ConfigError(error.to_string()))?,
        paused_events,
        enabled_builtins,
    };
    hooks.validate_for_namespace(namespace)?;
    Ok(hooks)
}

pub(crate) fn encode_document(hooks: &HooksConfig) -> Result<String, ConfigError> {
    let mut table =
        toml::Table::try_from(&hooks.hooks).map_err(|error| ConfigError(error.to_string()))?;
    if !hooks.paused_events.is_empty() {
        let events = toml::Value::try_from(&hooks.paused_events)
            .map_err(|error| ConfigError(error.to_string()))?;
        table.insert("pausedEvents".into(), events);
    }
    if !hooks.enabled_builtins.is_empty() {
        let enabled = toml::Value::try_from(&hooks.enabled_builtins)
            .map_err(|error| ConfigError(error.to_string()))?;
        table.insert("enabledBuiltins".into(), enabled);
    }
    toml::to_string_pretty(&table).map_err(|error| ConfigError(error.to_string()))
}

fn validate_text(value: &str, label: &str) -> Result<(), ConfigError> {
    if value.trim().is_empty() || value.contains('\0') || value.contains(['\n', '\r']) {
        return Err(ConfigError(format!("{label} must be non-empty plain text")));
    }
    Ok(())
}
