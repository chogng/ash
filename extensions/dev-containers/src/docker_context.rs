use super::ToolPurpose;
use super::executable;
use super::run_tool;
use serde::Deserialize;
use std::path::Path;
use std::path::PathBuf;
use std::process::Command;
use std::time::SystemTime;

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
pub(super) struct DockerContext {
    endpoints: Endpoints,
    storage: Storage,
    #[serde(rename = "TLSMaterial")]
    tls_material: Option<TlsMaterial>,
}

#[derive(Deserialize)]
struct Endpoints {
    docker: DockerEndpoint,
}

#[derive(Deserialize, Eq, PartialEq)]
#[serde(rename_all = "PascalCase")]
struct DockerEndpoint {
    host: String,
    #[serde(default, rename = "SkipTLSVerify")]
    skip_tls_verify: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Storage {
    metadata_path: PathBuf,
    #[serde(rename = "TLSPath")]
    tls_path: Option<PathBuf>,
}

#[derive(Deserialize)]
struct TlsMaterial {
    docker: Option<Vec<String>>,
}

impl DockerContext {
    pub(super) fn resolve(cancelled: &dyn Fn() -> bool) -> Option<Self> {
        // Docker resolves the effective context, including DOCKER_CONTEXT and DOCKER_HOST.
        let output = run_tool(
            Command::new(executable("ASH_DOCKER_PATH", "docker")).args([
                "context",
                "inspect",
                "--format",
                "{{json .}}",
            ]),
            cancelled,
            None,
            ToolPurpose::Availability,
        )
        .ok()?;
        serde_json::from_slice(&output).ok()
    }

    pub(super) fn same_endpoint(&self, other: &Self) -> bool {
        self.endpoints.docker == other.endpoints.docker
            && self.tls_directory() == other.tls_directory()
    }

    fn tls_directory(&self) -> Option<&Path> {
        let files = self.tls_material.as_ref()?.docker.as_ref()?;
        self.storage
            .tls_path
            .as_deref()
            .filter(|_| !files.is_empty())
    }

    #[cfg(unix)]
    pub(super) fn socket(&self) -> Option<&Path> {
        let path = Path::new(self.endpoints.docker.host.strip_prefix("unix://")?);
        path.is_absolute().then_some(path)
    }

    fn metadata_file(&self) -> Option<PathBuf> {
        // The built-in default context uses the literal <IN MEMORY>.
        let directory = &self.storage.metadata_path;
        directory.is_absolute().then(|| directory.join("meta.json"))
    }
}

pub(super) struct ContextFiles {
    config: Option<WatchedFile>,
    metadata: Option<WatchedFile>,
}

impl ContextFiles {
    pub(super) fn new() -> Self {
        Self {
            config: docker_config_file().map(WatchedFile::new),
            metadata: None,
        }
    }

    pub(super) fn track(&mut self, context: Option<&DockerContext>) {
        // Keep watching the last known metadata if an update temporarily removes it.
        if let Some(context) = context {
            self.metadata = context.metadata_file().map(WatchedFile::new);
        }
    }

    pub(super) fn rebaseline(&mut self) {
        for file in self.config.iter_mut().chain(&mut self.metadata) {
            file.stamp = FileStamp::read(&file.path);
        }
    }

    pub(super) fn paths(&self) -> impl Iterator<Item = &Path> {
        self.config
            .iter()
            .chain(&self.metadata)
            .map(|file| file.path.as_path())
    }

    pub(super) fn changed(&self) -> bool {
        self.config
            .iter()
            .chain(&self.metadata)
            .any(|file| FileStamp::read(&file.path) != file.stamp)
    }
}

struct WatchedFile {
    path: PathBuf,
    stamp: Option<FileStamp>,
}

impl WatchedFile {
    fn new(path: PathBuf) -> Self {
        let stamp = FileStamp::read(&path);
        Self { path, stamp }
    }
}

fn docker_config_file() -> Option<PathBuf> {
    let directory = std::env::var_os("DOCKER_CONFIG")
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::home_dir().map(|home| home.join(".docker")))?;
    let directory = std::path::absolute(directory).ok()?;
    Some(directory.join("config.json"))
}

#[derive(Eq, PartialEq)]
struct FileStamp {
    modified: Option<SystemTime>,
    len: u64,
    #[cfg(unix)]
    identity: (u64, u64, i64, i64),
}

impl FileStamp {
    fn read(path: &Path) -> Option<Self> {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        let metadata = std::fs::metadata(path).ok()?;
        Some(Self {
            modified: metadata.modified().ok(),
            len: metadata.len(),
            #[cfg(unix)]
            identity: (
                metadata.dev(),
                metadata.ino(),
                metadata.ctime(),
                metadata.ctime_nsec(),
            ),
        })
    }
}
