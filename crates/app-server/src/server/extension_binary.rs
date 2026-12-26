//! Trusted one-shot extension programs. Each version owns its lease and any
//! derived data until its last in-flight request finishes.
use super::development_publication::DevelopmentStore;
use super::development_publication::binary_digest;
use super::development_publication::directory;
use super::development_publication::invalid;
use ash_install_context::InstallContext;
use ash_install_context::InstallMethod;
use ash_utils_process::background_command;
use std::fs::File;
use std::io;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::sync::Mutex;
use tokio::io::AsyncReadExt;
use tokio::io::AsyncWriteExt;

pub(super) struct Program<T> {
    pub(super) cache: tokio::sync::OnceCell<T>,
    path: PathBuf,
    _lease: Option<File>,
}

struct Installed<T> {
    current: Arc<Program<T>>,
    development: Option<DevelopmentStore>,
}

impl<T> Installed<T> {
    fn installed(name: &str) -> io::Result<Self> {
        let install = InstallContext::current();
        let (bin, development) = match install.package_layout() {
            Some(layout) => {
                let store = if install.method() == InstallMethod::Development {
                    DevelopmentStore::new(layout.package_directory(), name)
                } else {
                    None
                };
                (layout.binary_directory().to_owned(), store)
            }
            None => (
                std::env::current_exe()?
                    .parent()
                    .ok_or_else(invalid)?
                    .to_owned(),
                None,
            ),
        };
        let path = bin.join(format!("{name}{}", std::env::consts::EXE_SUFFIX));
        #[cfg(test)]
        let path = std::env::var_os(format!(
            "{}_BIN",
            name.to_ascii_uppercase().replace('-', "_")
        ))
        .map(std::path::absolute)
        .transpose()?
        .unwrap_or(path);
        Ok(Self {
            current: Arc::new(Program {
                cache: tokio::sync::OnceCell::new(),
                path,
                _lease: None,
            }),
            development,
        })
    }

    fn refresh(&mut self, name: &str) -> io::Result<()> {
        let Some(store) = &mut self.development else {
            return Ok(());
        };
        let Some(generation) = store.poll(4096)? else {
            return Ok(());
        };
        let bin = generation.root.join("bin");
        directory(&bin)?;
        let name = format!("{name}{}", std::env::consts::EXE_SUFFIX);
        let path = bin.join(&name);
        if generation.files.len() != 1
            || generation.files.get(&format!("bin/{name}")) != Some(&binary_digest(&path)?)
        {
            return Err(invalid());
        }
        self.current = Arc::new(Program {
            cache: tokio::sync::OnceCell::new(),
            path,
            _lease: Some(generation.lease),
        });
        Ok(())
    }
}

pub(super) struct ExtensionBinary<T = ()> {
    name: &'static str,
    installed: Mutex<Option<Installed<T>>>,
}

impl<T: Send + Sync + 'static> ExtensionBinary<T> {
    pub(super) const fn new(name: &'static str) -> Self {
        Self {
            name,
            installed: Mutex::new(None),
        }
    }

    pub(super) async fn selected(&'static self) -> io::Result<Arc<Program<T>>> {
        tokio::task::spawn_blocking(move || {
            let mut slot = self.installed.lock().map_err(|_| invalid())?;
            let installed = match slot.as_mut() {
                Some(installed) => installed,
                None => slot.insert(Installed::installed(self.name)?),
            };
            if let Err(error) = installed.refresh(self.name) {
                log::warn!("Ignoring {} update: {error}", self.name);
            }
            Ok(installed.current.clone())
        })
        .await
        .map_err(io::Error::other)?
    }
}

impl<T: Send + Sync + 'static> ExtensionBinary<Arc<T>> {
    /// A pure export has no request input. Cache only a fully validated result,
    /// and never share it across independently published versions.
    pub(super) async fn export(
        &'static self,
        parse: fn(&[u8]) -> io::Result<T>,
    ) -> io::Result<Arc<T>> {
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            let program = self.selected().await?;
            program
                .cache
                .get_or_try_init(|| async {
                    let bytes = program.run(&[], 32 * 1024).await?;
                    parse(&bytes).map(Arc::new)
                })
                .await
                .cloned()
        })
        .await?
    }
}

impl<T> Program<T> {
    pub(super) async fn run(&self, input: &[u8], limit: u64) -> io::Result<Vec<u8>> {
        let mut command = background_command(&self.path);
        command
            .env_clear()
            .current_dir(self.path.parent().ok_or_else(invalid)?)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = tokio::process::Command::from(command)
            .kill_on_drop(true)
            .spawn()?;
        let mut stdin = child.stdin.take().ok_or_else(invalid)?;
        stdin.write_all(input).await?;
        drop(stdin);
        let mut output = Vec::new();
        child
            .stdout
            .take()
            .ok_or_else(invalid)?
            .take(limit + 1)
            .read_to_end(&mut output)
            .await?;
        if output.len() as u64 > limit || !child.wait().await?.success() {
            return Err(invalid());
        }

        Ok(output)
    }
}
