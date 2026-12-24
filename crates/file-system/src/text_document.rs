use crate::FileMutation;
use crate::TextFileFormat;
use crate::commit_file_mutations;
use crate::file_revision;
use crate::local::ScopedFiles;
use ash_async_utils::CancellationToken;
use ash_file_access::Dir;
use ash_file_access::PathAccessPolicy;
use ash_file_access::PathOperation;
use std::collections::BTreeMap;
use std::fmt;
use std::io::Read;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Mutex;

/// A lease for the exact logical document read by a tool. Its owner retains the file format
/// and revision; the token must not be interpreted as a filesystem revision by callers.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TextDocumentSnapshot {
    pub id: String,
    pub text: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TextDocumentContent {
    pub path: PathBuf,
    pub text: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum TextDocumentChange {
    Create {
        path: PathBuf,
        text: String,
    },
    Update {
        snapshot: String,
        text: String,
    },
    Delete {
        snapshot: String,
    },
    Move {
        snapshot: String,
        target: PathBuf,
        text: String,
    },
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum TextDocumentError {
    Unavailable,
    Conflict,
    Cancelled,
    Failed(String),
    OutcomeUnknown(String),
}

impl fmt::Display for TextDocumentError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unavailable => formatter.write_str("the selected document source is unavailable"),
            Self::Conflict => formatter
                .write_str("the document changed after it was read; read it again before editing"),
            Self::Cancelled => formatter.write_str("document editing was cancelled"),
            Self::Failed(message) | Self::OutcomeUnknown(message) => formatter.write_str(message),
        }
    }
}
impl std::error::Error for TextDocumentError {}
pub type DocumentFuture<'a, T> =
    std::pin::Pin<Box<dyn Future<Output = Result<T, TextDocumentError>> + Send + 'a>>;

/// One task's document source. Editor implementations own models and undo; filesystem
/// implementations own byte revisions. Successful application includes persistence.
pub trait TextDocumentEditor: Send + Sync {
    /// The exact root retained by a disk owner or authorized view. Logical editor
    /// documents have no local filesystem root. Policies cannot be rebound to another root.
    fn file_directory(&self) -> Option<&Dir> {
        None
    }
    /// Uses the owner's policy, or the whole directory for a standalone disk owner.
    fn read<'a>(
        &'a self,
        path: &'a Path,
        cancellation: &'a CancellationToken,
    ) -> DocumentFuture<'a, Option<TextDocumentSnapshot>> {
        Box::pin(async move {
            self.read_with_policy(path, &PathAccessPolicy::default(), cancellation)
                .await
        })
    }
    fn apply<'a>(
        &'a self,
        changes: Vec<TextDocumentChange>,
        cancellation: &'a CancellationToken,
    ) -> DocumentFuture<'a, ()> {
        Box::pin(async move {
            self.apply_with_policy(changes, &PathAccessPolicy::default(), cancellation)
                .await
        })
    }
    /// Retains the directory identity and revocable proof across an editor callback.
    /// Owners that perform deferred filesystem IO must enforce this proof on that IO.
    fn read_authorized<'a>(
        &'a self,
        path: &'a Path,
        authorization: &'a ash_file_access::Authorization,
        cancellation: &'a CancellationToken,
    ) -> DocumentFuture<'a, Option<TextDocumentSnapshot>> {
        Box::pin(async move {
            authorization
                .execute_async(|| {
                    self.read_with_policy(path, authorization.path_policy(), cancellation)
                })
                .await
                .map_err(|error| TextDocumentError::Failed(error.to_string()))?
        })
    }
    /// Carries the current operation's policy to the owner's final IO.
    fn read_with_policy<'a>(
        &'a self,
        path: &'a Path,
        policy: &'a PathAccessPolicy,
        cancellation: &'a CancellationToken,
    ) -> DocumentFuture<'a, Option<TextDocumentSnapshot>>;
    /// Applies the current policy even when snapshots were acquired under an older grant.
    fn apply_with_policy<'a>(
        &'a self,
        changes: Vec<TextDocumentChange>,
        policy: &'a PathAccessPolicy,
        cancellation: &'a CancellationToken,
    ) -> DocumentFuture<'a, ()>;
    /// Unsaved documents that replace disk contents during a scoped search.
    fn open_documents<'a>(
        &'a self,
        root: &'a Path,
        cancellation: &'a CancellationToken,
    ) -> DocumentFuture<'a, Vec<TextDocumentContent>>;

    fn release(&self, snapshots: Vec<String>);
}

/// Agent view of either disk or editor documents. The document owner retains revisions and
/// undo; this boundary retains the exact directory lease and checks paths before every IO.
pub struct AuthorizedTextDocuments {
    authorization: ash_file_access::Authorization,
    editor: std::sync::Arc<dyn TextDocumentEditor>,
    paths: Mutex<BTreeMap<String, PathBuf>>,
}

impl AuthorizedTextDocuments {
    pub fn new(
        authorization: ash_file_access::Authorization,
        editor: std::sync::Arc<dyn TextDocumentEditor>,
        snapshots: impl IntoIterator<Item = (String, PathBuf)>,
    ) -> Self {
        Self {
            authorization,
            editor,
            paths: Mutex::new(snapshots.into_iter().collect()),
        }
    }

    fn path(
        &self,
        path: &Path,
        operation: ash_file_access::PathOperation,
        policy: &PathAccessPolicy,
    ) -> Result<PathBuf, TextDocumentError> {
        let dir = self.authorization.dir();
        let relative = dir
            .strip_canonical_prefix(path)
            .map_err(|error| TextDocumentError::Failed(error.to_string()))?;
        let canonical = dir
            .resolve_for_write(relative)
            .map_err(|error| TextDocumentError::Failed(error.to_string()))?;
        let resolved = dir
            .strip_canonical_prefix(&canonical)
            .map_err(|error| TextDocumentError::Failed(error.to_string()))?;
        if !policy.allows(relative, operation) || !policy.allows(resolved, operation) {
            return Err(TextDocumentError::Failed(
                "document path exceeds the permission profile".into(),
            ));
        }
        Ok(canonical)
    }

    fn check_directory(&self) -> Result<(), TextDocumentError> {
        if self
            .editor
            .file_directory()
            .is_some_and(|dir| dir != self.authorization.dir())
        {
            return Err(TextDocumentError::Conflict);
        }
        Ok(())
    }

    async fn read_scoped(
        &self,
        path: &Path,
        policy: &PathAccessPolicy,
        cancellation: &CancellationToken,
    ) -> Result<Option<TextDocumentSnapshot>, TextDocumentError> {
        let policy = self.authorization.path_policy().intersect(policy);
        self.check_directory()?;
        let path = self
            .authorization
            .execute_async(|| async {
                ash_async_utils::runtime::blocking(|| self.path(path, PathOperation::Read, &policy))
            })
            .await
            .map_err(|error| TextDocumentError::Failed(error.to_string()))??;
        #[cfg(test)]
        tests::after_authorized_path();
        // Deferred editor IO admits this same proof itself. Do not hold its read lock
        // across a callback: a queued revocation could deadlock the returning reader.
        let snapshot = self
            .editor
            .read_authorized(
                &path,
                &self.authorization.clone().constrained_by(&policy),
                cancellation,
            )
            .await?;
        if let Err(error) = self.authorization.ensure_active() {
            if let Some(snapshot) = &snapshot {
                self.editor.release(vec![snapshot.id.clone()]);
            }
            return Err(TextDocumentError::Failed(error.to_string()));
        }
        if let Some(snapshot) = &snapshot {
            self.paths
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .insert(snapshot.id.clone(), path);
        }
        Ok(snapshot)
    }

    fn checked_changes(
        &self,
        changes: Vec<TextDocumentChange>,
        policy: &PathAccessPolicy,
    ) -> Result<Vec<TextDocumentChange>, TextDocumentError> {
        if self.authorization.permission() != ash_file_access::Permission::WriteFiles {
            return Err(TextDocumentError::Failed(
                "document mutation requires WriteFiles".into(),
            ));
        }

        let paths = self
            .paths
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let changes = changes
            .into_iter()
            .map(|change| {
                match &change {
                    TextDocumentChange::Create { path, .. } => {
                        self.path(path, PathOperation::Write, policy)?;
                    }
                    TextDocumentChange::Update { snapshot, .. }
                    | TextDocumentChange::Delete { snapshot }
                    | TextDocumentChange::Move { snapshot, .. } => {
                        self.path(
                            paths.get(snapshot).ok_or(TextDocumentError::Conflict)?,
                            PathOperation::Write,
                            &policy,
                        )?;
                    }
                }
                match change {
                    TextDocumentChange::Create { path, text } => Ok(TextDocumentChange::Create {
                        path: self.path(&path, PathOperation::Write, policy)?,
                        text,
                    }),
                    TextDocumentChange::Move {
                        snapshot,
                        target,
                        text,
                    } => Ok(TextDocumentChange::Move {
                        snapshot,
                        target: self.path(&target, PathOperation::Write, policy)?,
                        text,
                    }),
                    other => Ok(other),
                }
            })
            .collect::<Result<Vec<_>, TextDocumentError>>()?;
        #[cfg(test)]
        tests::after_authorized_path();
        Ok(changes)
    }
}

impl TextDocumentEditor for AuthorizedTextDocuments {
    fn file_directory(&self) -> Option<&Dir> {
        Some(self.authorization.dir())
    }

    fn read_with_policy<'a>(
        &'a self,
        path: &'a Path,
        policy: &'a PathAccessPolicy,
        cancellation: &'a CancellationToken,
    ) -> DocumentFuture<'a, Option<TextDocumentSnapshot>> {
        Box::pin(async move { self.read_scoped(path, policy, cancellation).await })
    }

    fn apply_with_policy<'a>(
        &'a self,
        changes: Vec<TextDocumentChange>,
        policy: &'a PathAccessPolicy,
        cancellation: &'a CancellationToken,
    ) -> DocumentFuture<'a, ()> {
        Box::pin(async move {
            self.check_directory()?;
            let policy = self.authorization.path_policy().intersect(policy);
            self.authorization
                .execute_async(|| async {
                    let changes = self.checked_changes(changes, &policy)?;
                    self.editor
                        .apply_with_policy(changes, &policy, cancellation)
                        .await
                })
                .await
                .map_err(|error| TextDocumentError::Failed(error.to_string()))?
        })
    }

    fn open_documents<'a>(
        &'a self,
        root: &'a Path,
        cancellation: &'a CancellationToken,
    ) -> DocumentFuture<'a, Vec<TextDocumentContent>> {
        Box::pin(async move {
            self.check_directory()?;
            self.authorization
                .execute_async(|| async {
                    Ok(self
                        .editor
                        .open_documents(root, cancellation)
                        .await?
                        .into_iter()
                        .filter(|document| {
                            self.path(
                                &document.path,
                                PathOperation::Read,
                                self.authorization.path_policy(),
                            )
                            .is_ok()
                        })
                        .collect())
                })
                .await
                .map_err(|error| TextDocumentError::Failed(error.to_string()))?
        })
    }

    fn release(&self, snapshots: Vec<String>) {
        let mut paths = self
            .paths
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for snapshot in &snapshots {
            paths.remove(snapshot);
        }
        drop(paths);
        self.editor.release(snapshots);
    }
}

struct FileSnapshot {
    path: PathBuf,
    revision: String,
    bom: bool,
}

/// Directory-confined implementation for CLI, isolated and background environments.
pub struct FileTextDocuments {
    dir: Dir,
    snapshots: Mutex<BTreeMap<String, FileSnapshot>>,
}

impl FileTextDocuments {
    pub fn new(dir: Dir) -> Self {
        Self {
            dir,
            snapshots: Mutex::new(BTreeMap::new()),
        }
    }

    /// Reads bytes through the policy-checked handle, for an editor's deferred resolution.
    /// The caller must keep its directory authorization admitted for the entire operation.
    pub fn read_content_with_policy(
        &self,
        path: &Path,
        policy: &PathAccessPolicy,
        maximum_bytes: usize,
    ) -> Result<crate::FileContent, crate::FileSystemError> {
        let relative = self.dir.strip_canonical_prefix(path).map_err(|_| {
            crate::FileSystemError::PermissionDenied("document is outside its directory".into())
        })?;
        let files = ScopedFiles::with_policy(self.dir.clone(), policy, PathOperation::Read);
        let file = files.open_file(relative)?;
        let mut bytes = Vec::new();
        file.take((maximum_bytes as u64).saturating_add(1))
            .read_to_end(&mut bytes)
            .map_err(|error| crate::FileSystemError::Io(error.to_string()))?;
        if bytes.len() > maximum_bytes {
            return Err(crate::FileSystemError::ReadLimitExceeded { maximum_bytes });
        }
        Ok(crate::FileContent {
            revision: file_revision(&bytes),
            bytes,
        })
    }

    fn relative(&self, path: &Path) -> Result<PathBuf, TextDocumentError> {
        let relative = self
            .dir
            .strip_canonical_prefix(path)
            .map_err(|e| TextDocumentError::Failed(e.to_string()))?;
        Ok(relative.to_path_buf())
    }
}

impl TextDocumentEditor for FileTextDocuments {
    fn file_directory(&self) -> Option<&Dir> {
        Some(&self.dir)
    }

    fn read_with_policy<'a>(
        &'a self,
        path: &'a Path,
        policy: &'a PathAccessPolicy,
        cancellation: &'a CancellationToken,
    ) -> DocumentFuture<'a, Option<TextDocumentSnapshot>> {
        Box::pin(async move {
            // Keep the native file operation and its revision check inside the
            // caller's authorization lease, including during cancellation.
            ash_async_utils::runtime::blocking(|| {
                if cancellation.is_cancelled() {
                    return Err(TextDocumentError::Cancelled);
                }
                let relative = self.relative(path)?;
                let content = match self.read_content_with_policy(path, policy, 10 * 1024 * 1024) {
                    Ok(content) => content,
                    Err(crate::FileSystemError::NotFound(_)) => return Ok(None),
                    Err(error) => return Err(TextDocumentError::Failed(error.to_string())),
                };
                let revision = content.revision;
                let bytes = content.bytes;
                let text = String::from_utf8(bytes)
                    .map_err(|e| TextDocumentError::Failed(e.to_string()))?;
                if text.contains('\0') {
                    return Err(TextDocumentError::Failed(
                        "binary document cannot be edited as text".into(),
                    ));
                }
                let bom = text.starts_with('\u{feff}');
                let id = format!("{}:{revision}", relative.display());
                self.snapshots
                    .lock()
                    .map_err(|e| TextDocumentError::Failed(e.to_string()))?
                    .insert(
                        id.clone(),
                        FileSnapshot {
                            path: relative,
                            revision,
                            bom,
                        },
                    );
                Ok(Some(TextDocumentSnapshot {
                    id,
                    text: text.strip_prefix('\u{feff}').unwrap_or(&text).to_owned(),
                }))
            })
        })
    }

    fn apply_with_policy<'a>(
        &'a self,
        changes: Vec<TextDocumentChange>,
        policy: &'a PathAccessPolicy,
        cancellation: &'a CancellationToken,
    ) -> DocumentFuture<'a, ()> {
        Box::pin(async move {
            // Keep the native file operation and its revision check inside the
            // caller's authorization lease, including during cancellation.
            ash_async_utils::runtime::blocking(|| {
                if cancellation.is_cancelled() {
                    return Err(TextDocumentError::Cancelled);
                }
                let mut snapshots = self
                    .snapshots
                    .lock()
                    .map_err(|e| TextDocumentError::Failed(e.to_string()))?;
                let mutations = changes
                    .into_iter()
                    .map(|change| {
                        let (id, text, target) = match change {
                            TextDocumentChange::Create { path, text } => {
                                let path = self.relative(&path)?;
                                let text = TextFileFormat::for_new_file(&self.dir, &path, policy)
                                    .map_err(|e| TextDocumentError::Failed(e.to_string()))?
                                    .normalize(&text);
                                return Ok(FileMutation::Create {
                                    path,
                                    content: text.into_bytes(),
                                });
                            }
                            TextDocumentChange::Update { snapshot, text } => {
                                (snapshot, Some(text), None)
                            }
                            TextDocumentChange::Delete { snapshot } => (snapshot, None, None),
                            TextDocumentChange::Move {
                                snapshot,
                                target,
                                text,
                            } => (snapshot, Some(text), Some(target)),
                        };
                        let snapshot = snapshots.remove(&id).ok_or(TextDocumentError::Conflict)?;
                        let content = text.map(|text| {
                            // Text tools never see the encoding marker; unchanged encoding belongs to this owner.
                            let mut bytes = if snapshot.bom {
                                vec![0xef, 0xbb, 0xbf]
                            } else {
                                Vec::new()
                            };
                            bytes.extend_from_slice(text.as_bytes());
                            bytes
                        });
                        match (content, target) {
                            (Some(content), Some(target)) => Ok(FileMutation::MoveAndReplace {
                                path: snapshot.path,
                                target: self.relative(&target)?,
                                content,
                                expected_revision: snapshot.revision,
                            }),
                            (Some(content), None) => Ok(FileMutation::Replace {
                                path: snapshot.path,
                                content,
                                expected_revision: snapshot.revision,
                            }),
                            (None, None) => Ok(FileMutation::Remove {
                                path: snapshot.path,
                                expected_revision: snapshot.revision,
                            }),
                            (None, Some(_)) => unreachable!("a move always has text"),
                        }
                    })
                    .collect::<Result<Vec<_>, TextDocumentError>>()?;
                if cancellation.is_cancelled() {
                    return Err(TextDocumentError::Cancelled);
                }
                commit_file_mutations(&self.dir, &mutations, policy).map_err(|error| {
                    if error.publication_started {
                        TextDocumentError::OutcomeUnknown(error.to_string())
                    } else if matches!(error.source, crate::FileSystemError::RevisionConflict(_)) {
                        TextDocumentError::Conflict
                    } else {
                        TextDocumentError::Failed(error.to_string())
                    }
                })
            })
        })
    }

    fn open_documents<'a>(
        &'a self,
        _: &'a Path,
        _: &'a CancellationToken,
    ) -> DocumentFuture<'a, Vec<TextDocumentContent>> {
        Box::pin(async move { Ok(Vec::new()) })
    }

    fn release(&self, ids: Vec<String>) {
        let mut snapshots = self
            .snapshots
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for id in ids {
            snapshots.remove(&id);
        }
    }
}

#[cfg(test)]
#[path = "text_document_tests.rs"]
mod tests;
