//! An administrator may delegate a cgroup-v2 subtree to the MCP host. Move
//! the trusted bootstrap into it before Bubblewrap forks any workload task.
use ash_sandboxing::ServiceLimits;
use std::fs;
use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::path::PathBuf;

pub(super) struct Group {
    path: PathBuf,
    bootstrap: tempfile::TempDir,
}

impl Group {
    pub(super) fn prepare(
        limits: Option<ServiceLimits>,
        binary: Option<&Path>,
    ) -> io::Result<Option<Self>> {
        let Some(limits) = limits else {
            return Ok(None);
        };
        let root = std::env::var_os("ASH_MCP_CGROUP_ROOT")
            .ok_or_else(|| io::Error::other("missing service cgroup delegation"))?;
        let binary = binary.ok_or_else(|| io::Error::other("missing Bubblewrap"))?;
        let root = PathBuf::from(root);
        if !root.is_absolute()
            || root.canonicalize()? != root
            || !root.starts_with("/sys/fs/cgroup")
            || !root.join("cgroup.controllers").is_file()
            || !(1..=100).contains(&limits.cpu_percent)
            || limits.memory_bytes == 0
        {
            return Err(io::Error::other(
                "invalid service cgroup delegation or limits",
            ));
        }
        let bootstrap = tempfile::Builder::new()
            .prefix("ash-mcp-group-")
            .tempdir()?;
        let path = root.join(bootstrap.path().file_name().expect("private bootstrap"));
        fs::create_dir(&path)?;
        let group = Self { path, bootstrap };
        let cpus = std::thread::available_parallelism()?.get() as u64;
        let quota = cpus * u64::from(limits.cpu_percent) * 1000;
        fs::write(group.path.join("cpu.max"), format!("{quota} 100000"))?;
        fs::write(
            group.path.join("memory.max"),
            limits.memory_bytes.to_string(),
        )?;
        fs::write(group.path.join("memory.oom.group"), "1")?;
        let script = format!(
            "#!/bin/sh\nset -eu\nprintf '%s\\n' \"$$\" > {}\nexec {} \"$@\"\n",
            quote(&group.path.join("cgroup.procs"))?,
            quote(binary)?
        );
        fs::write(group.executable(), script)?;
        fs::set_permissions(group.executable(), fs::Permissions::from_mode(0o700))?;
        Ok(Some(group))
    }

    pub(super) fn executable(&self) -> PathBuf {
        self.bootstrap.path().join("bwrap")
    }
}

fn quote(path: &Path) -> io::Result<String> {
    let text = path
        .to_str()
        .ok_or_else(|| io::Error::other("non-Unicode cgroup or Bubblewrap path"))?;
    Ok(format!("'{}'", text.replace('\'', "'\\''")))
}

impl Drop for Group {
    fn drop(&mut self) {
        let _ = fs::write(self.path.join("cgroup.kill"), "1");
        for _ in 0..10 {
            if fs::remove_dir(&self.path).is_ok() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        log::warn!("could not release MCP cgroup");
    }
}
