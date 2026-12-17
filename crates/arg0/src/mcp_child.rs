//! A convenience for children of an already isolated MCP service. This role
//! never creates authority, reads a profile, or asks the host to run commands.
use std::ffi::OsStr;
use std::ffi::OsString;
use std::path::Path;
use std::path::PathBuf;
use std::sync::OnceLock;

static HOST: OnceLock<PathBuf> = OnceLock::new();

/// Only binaries that entered the MCP-aware early dispatch can act as launchers.
pub fn registered_host() -> Option<&'static Path> {
    HOST.get().map(PathBuf::as_path)
}

pub(super) fn dispatch() -> Option<Result<(), String>> {
    let executable = std::env::current_exe().ok()?;
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(OsStr::new("--ash-mcp-child")) {
        if executable.file_stem() == Some(OsStr::new("ash-mcp-child")) {
            return Some(Err("Missing MCP child invocation".into()));
        }
        let _ = HOST.set(executable);
        return None;
    }
    Some(run(args))
}

fn run(mut args: impl Iterator<Item = OsString>) -> Result<(), String> {
    let session = std::env::var("ASH_MCP_SESSION").map_err(|_| "Missing MCP session")?;
    let root = std::env::var_os("PLUGIN_ROOT").ok_or("Missing MCP package")?;
    let path = entry(&mut args, &session, Path::new(&root))?;
    let mut command = std::process::Command::new(path);
    command.args(args);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        Err(command.exec().to_string())
    }
    #[cfg(not(unix))]
    {
        let status = command.status().map_err(|error| error.to_string())?;
        std::process::exit(status.code().unwrap_or(1))
    }
}

fn entry(
    args: &mut impl Iterator<Item = OsString>,
    session: &str,
    root: &Path,
) -> Result<PathBuf, String> {
    if session.len() != 32
        || !session.bytes().all(|b| b.is_ascii_hexdigit())
        || args.next().as_deref() != Some(OsStr::new(session))
        || args.next().as_deref() != Some(OsStr::new("--"))
    {
        return Err("Stale or invalid MCP session".into());
    }
    let path = PathBuf::from(args.next().ok_or("Missing package executable")?);
    if !root.is_absolute()
        || path.as_os_str().is_empty()
        || !path
            .components()
            .all(|c| matches!(c, std::path::Component::Normal(_)))
    {
        return Err("Expected a package-relative MCP executable".into());
    }
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let path = root.join(path).canonicalize().map_err(|e| e.to_string())?;
    if !path.starts_with(&root) || !path.is_file() {
        return Err("Invalid MCP child path".into());
    }
    #[cfg(windows)]
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
    {
        return Err("MCP child requires an executable".into());
    }
    Ok(path)
}

#[cfg(test)]
#[path = "mcp_child_tests.rs"]
mod tests;
