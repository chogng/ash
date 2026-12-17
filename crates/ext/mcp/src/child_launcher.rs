//! Stage only the known host executable, never its parent directory or a
//! plugin-provided launcher. The lease keeps it immutable for this session.
use std::io;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::Weak;

pub(crate) struct Launcher {
    _directory: tempfile::TempDir,
    pub(crate) path: PathBuf,
}

impl Launcher {
    pub(crate) fn acquire() -> io::Result<Option<Arc<Self>>> {
        let host = arg0::registered_host();
        // A libtest harness has no product entrypoint. The opt-in process test
        // supplies a separately built host that actually dispatches this role.
        #[cfg(test)]
        let fixture = std::env::var_os("ASH_TEST_MCP_HOST").map(PathBuf::from);
        #[cfg(test)]
        let host = host.or(fixture.as_deref());
        let Some(host) = host else {
            return Ok(None);
        };
        static CURRENT: Mutex<Weak<Launcher>> = Mutex::new(Weak::new());
        let mut current = CURRENT
            .lock()
            .map_err(|_| io::Error::other("MCP launcher unavailable"))?;
        if let Some(launcher) = current.upgrade() {
            return Ok(Some(launcher));
        }
        let directory = tempfile::Builder::new()
            .prefix("ash-mcp-helper-")
            .tempdir()?;
        let path = directory
            .path()
            .canonicalize()?
            .join(format!("ash-mcp-child{}", std::env::consts::EXE_SUFFIX));
        // Don't hard-link on Windows, where the account backend edits ACLs.
        #[cfg(unix)]
        if std::fs::hard_link(host, &path).is_err() {
            std::fs::copy(host, &path)?;
        }
        #[cfg(windows)]
        std::fs::copy(host, &path)?;
        let launcher = Arc::new(Self {
            _directory: directory,
            path,
        });
        *current = Arc::downgrade(&launcher);
        Ok(Some(launcher))
    }
}
