use crate::client::validate_argument;
use crate::error::invalid_command as invalid;
use std::path::Path;
use std::path::PathBuf;

use crate::GitClient;
use crate::GitError;
use crate::GitResult;

/// Physical layout of an opened Git working tree.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GitRepositoryKind {
    Standard,
    LinkedWorktree,
}

/// Validated paths identifying one Git working tree and its metadata.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GitRepository {
    worktree_root: PathBuf,
    git_dir: PathBuf,
    common_dir: PathBuf,
    kind: GitRepositoryKind,
}

impl GitRepository {
    pub fn worktree_root(&self) -> &Path {
        &self.worktree_root
    }

    pub fn git_dir(&self) -> &Path {
        &self.git_dir
    }

    pub fn common_dir(&self) -> &Path {
        &self.common_dir
    }

    pub fn kind(&self) -> GitRepositoryKind {
        self.kind
    }
}

impl GitClient {
    /// Opens the working tree containing `start` and resolves its Git metadata paths.
    pub async fn open_repository(&self, start: &Path) -> GitResult<GitRepository> {
        let cwd = existing_directory(start)?;
        #[cfg(windows)]
        let cwd = discovery_directory(&cwd)?;
        let output = self.discover_repository(cwd).await?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            if stderr.contains("not a git repository")
                || stderr.contains("this operation must be run in a work tree")
            {
                return Err(GitError::NotAWorkingTree {
                    path: start.to_path_buf(),
                });
            }
            return Err(GitError::CommandFailed {
                command: output.command,
                exit_code: output.status.code(),
                stderr: stderr.trim().to_string(),
            });
        }

        let stdout = String::from_utf8(output.stdout).map_err(|_| {
            GitError::invalid_output(&output.command, "repository paths are not UTF-8")
        })?;
        let mut lines = stdout.lines();
        let worktree_root = required_path(lines.next(), &output.command, "working tree root")?;
        let git_dir = required_path(lines.next(), &output.command, "git directory")?;
        let common_dir = required_path(lines.next(), &output.command, "common Git directory")?;
        if lines.next().is_some() {
            return Err(GitError::invalid_output(
                output.command,
                "repository discovery returned more than three paths",
            ));
        }
        let kind = if git_dir == common_dir {
            GitRepositoryKind::Standard
        } else {
            GitRepositoryKind::LinkedWorktree
        };
        Ok(GitRepository {
            worktree_root,
            git_dir,
            common_dir,
            kind,
        })
    }
}

// CreateProcessW rejects a working directory of MAX_PATH or more, even
// with a verbatim prefix. Git for Windows also rejects such paths with -C.
// Only discovery can start higher up, and only across non-repository folders.
#[cfg(windows)]
fn discovery_directory(directory: &Path) -> GitResult<PathBuf> {
    use std::os::windows::ffi::OsStrExt;

    for candidate in directory.ancestors() {
        let cwd = dunce::simplified(candidate);
        if cwd.as_os_str().encode_wide().count() < 260 {
            return Ok(cwd.to_owned());
        }
        let exists = |name: &str| {
            candidate
                .join(name)
                .try_exists()
                .map_err(|error| GitError::io("inspect Git discovery boundary", error))
        };
        // A .git file can point at a linked worktree. Never select an outer
        // repository when the inner checkout itself cannot be launched.
        if exists(".git")? || (exists("HEAD")? && exists("objects")? && exists("refs")?) {
            break;
        }
    }
    Err(GitError::io(
        "Git working directory exceeds the Windows process path limit",
        std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            directory.display().to_string(),
        ),
    ))
}

fn existing_directory(start: &Path) -> GitResult<PathBuf> {
    let metadata = std::fs::metadata(start).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            GitError::InvalidStartPath {
                path: start.to_path_buf(),
            }
        } else {
            GitError::io("inspect Git start path", error)
        }
    })?;
    let directory = if metadata.is_dir() {
        start
    } else {
        start.parent().ok_or_else(|| GitError::InvalidStartPath {
            path: start.to_path_buf(),
        })?
    };
    dunce::canonicalize(directory)
        .map_err(|source| GitError::io("resolve Git start directory", source))
}

fn required_path(value: Option<&str>, command: &str, label: &str) -> GitResult<PathBuf> {
    let value = value
        .filter(|value| !value.is_empty())
        .ok_or_else(|| GitError::invalid_output(command, format!("missing {label}")))?;
    let path = PathBuf::from(value);
    if !path.is_absolute() {
        return Err(GitError::invalid_output(
            command,
            format!("{label} was not absolute"),
        ));
    }
    Ok(normalize_native_path(path))
}

fn normalize_native_path(path: PathBuf) -> PathBuf {
    if cfg!(windows) {
        dunce::simplified(&path).to_path_buf()
    } else {
        path
    }
}

#[cfg(test)]
#[path = "repository_tests.rs"]
mod tests;

impl GitClient {
    pub async fn initialize_repository(
        &self,
        path: &std::path::Path,
        branch: &str,
    ) -> GitResult<()> {
        validate_argument(branch)?;
        // Initializing inside an existing checkout would create an unintended nested repository.
        if self
            .run_query_unchecked(path, ["rev-parse", "--git-dir"])
            .await?
            .status
            .success()
        {
            return Err(invalid("directory already belongs to a repository"));
        }
        self.run_mutation(path, ["init", "--initial-branch", branch])
            .await?
            .require_success()?;
        Ok(())
    }
}

impl GitClient {
    pub async fn submodule_paths(&self, repository: &GitRepository) -> GitResult<Vec<PathBuf>> {
        let output = self
            .run_query_unchecked(
                repository.worktree_root(),
                [
                    "config",
                    "--null",
                    "--file",
                    ".gitmodules",
                    "--get-regexp",
                    "^submodule\\..*\\.path$",
                ],
            )
            .await?;
        if output.status.code() == Some(1) {
            return Ok(vec![]);
        }
        let output = output.require_success()?;
        output
            .stdout
            .split(|byte| *byte == 0)
            .filter(|record| !record.is_empty())
            .map(|record| {
                let start = record
                    .iter()
                    .position(|byte| *byte == b'\n')
                    .ok_or_else(|| {
                        crate::GitError::invalid_output(
                            &output.command,
                            "invalid submodule configuration",
                        )
                    })?;
                let path = std::str::from_utf8(&record[start + 1..]).map_err(|_| {
                    crate::GitError::invalid_output(&output.command, "invalid submodule path")
                })?;
                let paths = crate::GitPathspecSet::new(vec![PathBuf::from(path)])?;
                Ok(paths.paths()[0].clone())
            })
            .collect()
    }

    pub async fn is_submodule(&self, repository: &GitRepository) -> GitResult<bool> {
        Ok(!self
            .run_query(
                repository.worktree_root(),
                ["rev-parse", "--show-superproject-working-tree"],
            )
            .await?
            .stdout
            .iter()
            .all(u8::is_ascii_whitespace))
    }
}
