//! Prepare stdio components for local and marketplace plugins. The transport never
//! expands strings or inherits the App Server's developer credentials.
use ash_plugin::AgentStdioOptions;
use ash_rmcp_client::StdioServerCommand;
use std::ffi::OsString;
use std::path::Path;

use crate::ConnectorMcpRuntimeError;

const ROOT: &str = "${PLUGIN_ROOT}";
const DATA: &str = "${PLUGIN_DATA}";

const BOOTSTRAP_ENV: &[&str] = &[
    "PATH",
    "SystemRoot",
    // MXC requires this bootstrap path when default inheritance is disabled.
    #[cfg(windows)]
    "LOCALAPPDATA",
    "WINDIR",
    "PATHEXT",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "LC_CTYPE",
];

/// Remote workers reconstruct bootstrap variables on their own machine. Reject
/// extra settings or credential bindings instead of silently losing them.
pub(crate) fn portable_environment(command: &StdioServerCommand) -> bool {
    command.environment().iter().all(|(key, value)| {
        key.to_str().is_some_and(|name| {
            matches!(name, "PLUGIN_ROOT" | "PLUGIN_DATA")
                || (BOOTSTRAP_ENV.contains(&name) && std::env::var_os(key).as_ref() == Some(value))
        })
    })
}

fn expand(mut value: &str, root: &Path, data: &Path) -> OsString {
    let mut output = OsString::new();
    while let Some(index) = value.find('$') {
        output.push(&value[..index]);
        let rest = &value[index..];
        if let Some(tail) = rest.strip_prefix(ROOT) {
            output.push(root);
            value = tail;
        } else if let Some(tail) = rest.strip_prefix(DATA) {
            output.push(data);
            value = tail;
        } else {
            output.push("$");
            value = &rest[1..];
        }
    }
    output.push(value);
    output
}

fn prepare_data(data: &Path) -> std::io::Result<()> {
    let parent = data.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    for path in [parent, data] {
        let builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        let builder = {
            use std::os::unix::fs::DirBuilderExt;
            let mut builder = builder;
            builder.mode(0o700);
            builder
        };
        if let Err(error) = builder.create(path)
            && error.kind() != std::io::ErrorKind::AlreadyExists
        {
            return Err(error);
        }
        if !std::fs::symlink_metadata(path)?.is_dir() || path.canonicalize()? != path {
            return Err(std::io::ErrorKind::InvalidInput.into());
        }
    }
    Ok(())
}

pub(crate) fn configure(
    command: StdioServerCommand,
    root: &Path,
    data: &Path,
    args: &[String],
    options: &AgentStdioOptions,
) -> Result<StdioServerCommand, ConnectorMcpRuntimeError> {
    let invalid = || ConnectorMcpRuntimeError::new("Invalid plugin working or data directory");
    let root = root.canonicalize().map_err(|_| invalid())?;
    prepare_data(data).map_err(|_| invalid())?;
    let cwd = options.cwd.as_deref().unwrap_or(ROOT);
    let boundary = if cwd.starts_with(DATA) {
        data
    } else {
        root.as_path()
    };
    let cwd = root
        .join(expand(cwd, &root, data))
        .canonicalize()
        .map_err(|_| invalid())?;
    if !cwd.is_dir() || !cwd.starts_with(boundary) {
        return Err(invalid());
    }
    let mut command = command
        .with_clean_environment()
        .with_current_dir(cwd)
        .with_args(args.iter().map(|arg| expand(arg, &root, data)));
    // Executable search and platform bootstrap only. A plugin must explicitly
    // configure any other values its process needs.
    for &key in BOOTSTRAP_ENV {
        if let Some(value) = std::env::var_os(key) {
            command = command.with_env(key, value);
        }
    }
    for (key, value) in &options.env {
        // Keep host interpreter policy and reserved paths authoritative.
        let normalized = key.to_ascii_uppercase();
        if matches!(
            normalized.as_str(),
            "PLUGIN_ROOT" | "PLUGIN_DATA" | "NODE_OPTIONS" | "NODE_PATH" | "ELECTRON_RUN_AS_NODE"
        ) || normalized.starts_with("LD_")
            || normalized.starts_with("DYLD_")
        {
            return Err(ConnectorMcpRuntimeError::new(
                "Unavailable plugin environment variable",
            ));
        }
        command = command.with_env(key, expand(value, &root, data));
    }
    Ok(command
        .with_env("PLUGIN_ROOT", root)
        .with_env("PLUGIN_DATA", data))
}

#[cfg(test)]
#[path = "plugin_process_tests.rs"]
mod tests;
