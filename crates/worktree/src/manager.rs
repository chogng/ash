use std::io::Read;
use std::io::Write;
use std::path::Component;
use std::path::Path;
use std::path::PathBuf;

use anyhow::Context;
use anyhow::Result;
use anyhow::bail;
use ash_file_access::Dir;
use ash_git::GitClient;
use ash_git::GitDetachedWorktreeRequest;
use ash_git::GitError;
use ash_git::GitHead;
use ash_git::GitNamedWorktreeRequest;
use ash_git::GitPrivateRef;
use ash_git::GitRepository;
use ash_git::GitTreeId;
use ash_git::GitWorktreeRemovalMode;
use ash_protocol::ContentDigest;
use ignore::WalkBuilder;
use serde::Deserialize;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

use crate::binding;
use crate::metadata;
use crate::settings::WorktreeSettings;

#[path = "session_cleanup.rs"]
mod session_cleanup;
pub use session_cleanup::SessionSlotInspection;

pub use ash_git::GitWorktreeAvailability as WorktreeAvailability;

/// Physical role of one checkout in a repository's worktree inventory.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WorktreeKind {
    Primary,
    Linked,
}

/// Explicit selector used to resolve one worktree switch target.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum WorktreeSelector {
    Branch(String),
    CheckoutRoot(PathBuf),
}

/// State of Codex thread ownership metadata attached to one worktree.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum WorktreeOwner {
    Unbound,
    Thread(String),
    Invalid,
}

/// One Git worktree and the selected directory corresponding to the caller's source directory.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Worktree {
    checkout_root: PathBuf,
    dir: PathBuf,
    head: String,
    branch: Option<String>,
    kind: WorktreeKind,
    availability: WorktreeAvailability,
    current: bool,
    owner: WorktreeOwner,
}

/// Durable owner of one directory binding.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum ManagedDirOwner {
    Thread { thread_id: String },
}

impl ManagedDirOwner {
    pub(crate) fn validate(&self, source_dir_id: &str) -> Result<()> {
        let _ = source_dir_id;
        let Self::Thread { thread_id } = self;
        let valid = !thread_id.trim().is_empty();
        if valid {
            Ok(())
        } else {
            bail!("managed directory owner is invalid")
        }
    }

    pub(crate) fn metadata_owner_id(&self) -> String {
        let Self::Thread { thread_id } = self;
        thread_id.clone()
    }

    fn managed_dir_id(&self) -> String {
        let Self::Thread { thread_id } = self;
        hex_digest(thread_id)
    }
}

/// Inputs that must be durably bound before an execution owner may use a managed directory.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ManagedDirProvisionRequest {
    pub source: ManagedDirSource,
    pub target: ManagedDirTarget,
    pub repository_targets: BTreeMap<PathBuf, ManagedDirTarget>,
    pub source_dir_id: String,
    pub owner: ManagedDirOwner,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ManagedDirSource {
    CurrentDirectory {
        source_directory: PathBuf,
    },
    ImmutableTree {
        source_directory: PathBuf,
        tree_id: String,
        repository_trees: BTreeMap<PathBuf, String>,
    },
    DirectoryCheckpoint {
        source_directory: PathBuf,
        digest: ContentDigest,
    },
}

impl ManagedDirSource {
    fn source_directory(&self) -> &Path {
        match self {
            Self::CurrentDirectory { source_directory }
            | Self::ImmutableTree {
                source_directory, ..
            }
            | Self::DirectoryCheckpoint {
                source_directory, ..
            } => source_directory,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ManagedDirTarget {
    SourceHead,
    NewBranch {
        name: String,
        /// A frozen target for a fork. Root Sessions use the source checkout's HEAD.
        base_object_id: Option<String>,
    },
    Branch {
        name: String,
        object_id: String,
    },
    UnbornBranch {
        name: String,
        anchor_object_id: String,
    },
    Detached {
        object_id: String,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ManagedDirKind {
    Git,
    Directory,
    /// The project directory is shared. Only the binding metadata belongs to the Thread.
    Source,
}

/// Durable directory binding assigned to one execution owner.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ManagedDirBinding {
    owner: ManagedDirOwner,
    managed_worktree_id: String,
    checkout_root: PathBuf,
    dir: PathBuf,
    source_dir_id: String,
    source_repository_root: PathBuf,
    target_branch: Option<String>,
    target_head: String,
    target_unborn: bool,
    baseline_tree: String,
    baseline_ref: String,
    kind: ManagedDirKind,
    repositories: Vec<ManagedRepositoryBinding>,
    prepared_root: Option<PathBuf>,
}

/// One repository mapped into a Thread dir.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ManagedRepositoryBinding {
    repository_id: String,
    relative_path: PathBuf,
    worktree_root: PathBuf,
    source_repository_root: PathBuf,
    target_branch: Option<String>,
    target_head: String,
    target_unborn: bool,
    baseline_tree: String,
    baseline_ref: String,
}

impl ManagedDirBinding {
    pub fn owner(&self) -> &ManagedDirOwner {
        &self.owner
    }
    pub fn managed_worktree_id(&self) -> &str {
        &self.managed_worktree_id
    }

    pub fn checkout_root(&self) -> &Path {
        &self.checkout_root
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn source_dir_id(&self) -> &str {
        &self.source_dir_id
    }

    pub fn source_repository_root(&self) -> &Path {
        &self.source_repository_root
    }

    pub fn source_directory(&self) -> PathBuf {
        match self.kind {
            ManagedDirKind::Git => self
                .dir
                .strip_prefix(&self.checkout_root)
                .map(|relative| self.source_repository_root.join(relative))
                .unwrap_or_else(|_| self.source_repository_root.clone()),
            ManagedDirKind::Directory | ManagedDirKind::Source => {
                self.source_repository_root.clone()
            }
        }
    }

    pub fn target_branch(&self) -> Option<&str> {
        self.target_branch.as_deref()
    }

    pub fn target_head(&self) -> &str {
        &self.target_head
    }

    pub const fn target_unborn(&self) -> bool {
        self.target_unborn
    }

    pub fn baseline_tree(&self) -> &str {
        &self.baseline_tree
    }

    pub fn baseline_ref(&self) -> &str {
        &self.baseline_ref
    }

    pub const fn kind(&self) -> ManagedDirKind {
        self.kind
    }

    pub fn repositories(&self) -> &[ManagedRepositoryBinding] {
        &self.repositories
    }

    /// Returns the canonical identity of the durable binding without exposing host paths.
    pub fn manifest_digest(&self) -> Result<ContentDigest> {
        let managed_dir_id = Dir::open_local(&self.dir)?.id();
        let repositories = self
            .repositories
            .iter()
            .map(|repository| {
                (
                    repository.repository_id.as_str(),
                    &repository.relative_path,
                    repository.target_branch.as_deref(),
                    repository.target_head.as_str(),
                    repository.target_unborn,
                    repository.baseline_tree.as_str(),
                    repository.baseline_ref.as_str(),
                )
            })
            .collect::<Vec<_>>();
        let encoded = serde_json::to_vec(&(
            1_u32,
            &self.owner,
            self.managed_worktree_id.as_str(),
            self.source_dir_id.as_str(),
            managed_dir_id,
            self.kind,
            repositories,
        ))?;
        Ok(ContentDigest::sha256(&encoded))
    }
}

impl ManagedRepositoryBinding {
    pub fn repository_id(&self) -> &str {
        &self.repository_id
    }
    pub fn relative_path(&self) -> &Path {
        &self.relative_path
    }
    pub fn worktree_root(&self) -> &Path {
        &self.worktree_root
    }
    pub fn source_repository_root(&self) -> &Path {
        &self.source_repository_root
    }
    pub fn target_branch(&self) -> Option<&str> {
        self.target_branch.as_deref()
    }
    pub fn target_head(&self) -> &str {
        &self.target_head
    }
    pub const fn target_unborn(&self) -> bool {
        self.target_unborn
    }
    pub fn baseline_tree(&self) -> &str {
        &self.baseline_tree
    }
    pub fn baseline_ref(&self) -> &str {
        &self.baseline_ref
    }
}

/// Proof supplied by the ledger owner or explicit Session deletion before cleanup.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ManagedDirCleanupEligibility {
    AllChangeSetsSettled,
    AutomaticArchivedGitCheckout,
    ArchivedGitCheckoutSelectedByUser,
    SessionDeletedByUser,
    WorkflowTerminal,
}

impl Worktree {
    pub fn checkout_root(&self) -> &Path {
        &self.checkout_root
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn head(&self) -> &str {
        &self.head
    }

    pub fn branch(&self) -> Option<&str> {
        self.branch.as_deref()
    }

    pub const fn kind(&self) -> WorktreeKind {
        self.kind
    }

    pub const fn availability(&self) -> &WorktreeAvailability {
        &self.availability
    }

    pub const fn is_current(&self) -> bool {
        self.current
    }

    pub fn owner_thread_id(&self) -> Option<&str> {
        match &self.owner {
            WorktreeOwner::Thread(thread_id) => Some(thread_id),
            WorktreeOwner::Unbound | WorktreeOwner::Invalid => None,
        }
    }

    pub const fn owner(&self) -> &WorktreeOwner {
        &self.owner
    }
}

/// Discovers switch targets and manages Codex-compatible ownership for managed worktrees.
#[derive(Clone, Debug)]
pub struct WorktreeManager {
    settings: WorktreeSettings,
    git: GitClient,
    directory_namespace: Option<String>,
}

impl WorktreeManager {
    /// Prepares a repository-owned workflow directory before its population hook runs. The
    /// directory stays empty until populated; binding metadata is written only when adopted.
    pub fn prepare_directory(&self, root: &Path, key: &str) -> Result<(PathBuf, bool)> {
        if !root.is_absolute()
            || key.is_empty()
            || key == "."
            || key == ".."
            || !key
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
        {
            bail!("workflow directory root or key is invalid");
        }
        std::fs::create_dir_all(root)?;
        let root = dunce::canonicalize(root)?;
        let directory = root.join(key);
        let created = match std::fs::symlink_metadata(&directory) {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                bail!("workflow directory cannot be a symlink")
            }
            Ok(metadata) if metadata.is_dir() => false,
            Ok(_) => bail!("workflow directory is not a directory"),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                std::fs::create_dir(&directory)?;
                true
            }
            Err(error) => return Err(error.into()),
        };
        validate_prepared_directory(&root, &directory)?;
        Ok((directory, created))
    }

    /// Record an explicit choice to work in the project itself. Keep the receipt in the
    /// owner slot so restarts and retries recover the same choice without touching the project.
    pub async fn bind_source_directory(
        &self,
        source: &Dir,
        owner: &ManagedDirOwner,
    ) -> Result<ManagedDirBinding> {
        let source_id = source.id();
        owner.validate(source_id.as_str())?;
        let id = self.managed_dir_id(owner);
        let root = resolve_directory_destination(&self.settings.root)?;
        let bucket = root.join(&id[..4]);
        let slot = bucket.join(&id);
        if slot.starts_with(source.canonical_path()) {
            bail!("source directory binding requires a separate managed root");
        }
        if !slot.exists() {
            std::fs::create_dir_all(&bucket)?;
            if dunce::canonicalize(&bucket)? != bucket {
                bail!("source directory binding bucket changed");
            }
            let staging = tempfile::Builder::new()
                .prefix(".source-")
                .tempdir_in(&bucket)?;
            binding::write(
                staging.path(),
                &binding::BindingRecord::new(
                    id,
                    owner.clone(),
                    source_id.to_string(),
                    source.canonical_path().into(),
                    PathBuf::from("."),
                    None,
                    String::new(),
                    false,
                    String::new(),
                    String::new(),
                    binding::BindingKind::Source,
                ),
            )?;
            if let Err(error) = std::fs::rename(staging.path(), &slot)
                && !slot.exists()
            {
                return Err(error.into());
            }
        }
        let binding = self.recover(&slot, owner).await?;
        if binding.source_dir_id() != source_id.as_str() {
            bail!("existing binding belongs to a different source directory");
        }
        Ok(binding)
    }

    /// Adopts a populated, isolated directory without creating a second copy. Worktree remains
    /// the physical resource owner; Core receives the same durable binding as other Threads.
    pub async fn adopt_directory(
        &self,
        root: &Path,
        directory: &Path,
        source: &Path,
        source_dir_id: &str,
        owner: &ManagedDirOwner,
    ) -> Result<ManagedDirBinding> {
        let directory = validate_prepared_directory(root, directory)?;
        if let Some(record) = binding::try_read(&directory)? {
            if record.prepared_root.as_deref() != Some(dunce::canonicalize(root)?.as_path())
                || record.relative_dir != Path::new(".")
            {
                bail!("workflow directory binding does not match its root");
            }
            return self.recover(&directory, owner).await;
        }
        owner.validate(source_dir_id)?;
        let baseline = hex_digest(directory.to_string_lossy().as_ref());
        let mut record = binding::BindingRecord::new(
            self.managed_dir_id(owner),
            owner.clone(),
            source_dir_id.into(),
            source.into(),
            PathBuf::from("."),
            None,
            baseline.clone(),
            false,
            baseline,
            String::new(),
            binding::BindingKind::Directory,
        );
        record.prepared_root = Some(dunce::canonicalize(root)?);
        binding::write(&directory, &record)?;
        self.recover(&directory, owner).await
    }

    /// Removes a failed, not-yet-bound preparation or a terminal workflow directory. Containment
    /// and symlink checks are repeated after hooks because scripts may replace filesystem entries.
    pub fn remove_prepared_directory(&self, root: &Path, directory: &Path) -> Result<()> {
        if !directory.exists() && std::fs::symlink_metadata(directory).is_err() {
            return Ok(());
        }
        let directory = validate_prepared_directory(root, directory)?;
        if let Some(record) = binding::try_read(&directory)?
            && (record.prepared_root.as_deref() != Some(dunce::canonicalize(root)?.as_path())
                || record.relative_dir != Path::new("."))
        {
            bail!("workflow cleanup cannot remove another directory binding");
        }
        std::fs::remove_dir_all(directory)?;
        Ok(())
    }

    pub fn new(mut settings: WorktreeSettings) -> Self {
        settings.root = dunce::simplified(&settings.root).to_path_buf();
        Self {
            settings,
            git: GitClient::system(),
            directory_namespace: None,
        }
    }

    /// Isolates alternate working copies and Git refs while retaining their logical Thread owner.
    pub fn for_session_directory(&self, directory_id: &str) -> Self {
        let namespace = hex_digest(directory_id);
        let mut settings = self.settings.clone();
        settings.root = settings.root.join("session-directories").join(&namespace);
        Self {
            settings,
            git: self.git.clone(),
            directory_namespace: Some(namespace),
        }
    }

    fn managed_dir_id(&self, owner: &ManagedDirOwner) -> String {
        match &self.directory_namespace {
            Some(namespace) => hex_digest(&format!("{namespace}:{}", owner.metadata_owner_id())),
            None => owner.managed_dir_id(),
        }
    }

    pub fn settings(&self) -> &WorktreeSettings {
        &self.settings
    }

    /// Finds a deterministic Git checkout for display. Cleanup still verifies its Git binding.
    pub fn existing_git_checkout(&self, owner: &ManagedDirOwner) -> Option<PathBuf> {
        let digest = self.managed_dir_id(owner);
        let root = dunce::canonicalize(&self.settings.root).ok()?;
        let checkout = root.join(&digest[..4]).join(&digest);
        if dunce::canonicalize(&checkout).ok()? != checkout
            || !std::fs::symlink_metadata(checkout.join(".git"))
                .ok()?
                .is_file()
        {
            return None;
        }
        Some(checkout)
    }

    /// Updates remote-tracking refs without changing the source checkout or its selected base.
    pub async fn fetch_before_create(&self, source: &Path) -> Result<()> {
        let repository = match self.git.open_repository(source).await {
            Ok(repository) => repository,
            Err(ash_git::GitError::NotAWorkingTree { .. }) => return Ok(()),
            Err(error) => return Err(error.into()),
        };
        if !self.git.remotes(&repository).await?.is_empty() {
            self.git.fetch_default(&repository).await?;
        }
        Ok(())
    }

    /// Creates a user-owned checkout without binding it to a Thread.
    pub async fn create_unbound(&self, source_directory: &Path, name: &str) -> Result<PathBuf> {
        self.create_unbound_with_options(
            source_directory,
            name,
            &crate::WorktreePopulationOptions::default(),
        )
        .await
    }

    pub async fn create_unbound_with_options(
        &self,
        source_directory: &Path,
        name: &str,
        options: &crate::WorktreePopulationOptions,
    ) -> Result<PathBuf> {
        if name.is_empty()
            || name.len() > 64
            || !name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
        {
            bail!("worktree name must use 1–64 letters, numbers, '-' or '_'");
        }
        let source = self.git.open_repository(source_directory).await?;
        let population = if options.include_files.is_empty() && options.symlink_folders.is_empty() {
            None
        } else {
            let ignored = self.git.ignored_worktree_paths(&source).await?;
            Some(crate::population::Population::prepare(
                source.worktree_root(),
                &ignored,
                options,
            )?)
        };
        let head = self.git.resolve_commit(&source, "HEAD").await?;
        let checkout = self.settings.root.join("manual").join(name);
        if std::fs::symlink_metadata(&checkout).is_ok() {
            bail!("worktree already exists at {}", checkout.display());
        }
        std::fs::create_dir_all(
            checkout
                .parent()
                .context("worktree checkout omitted its parent")?,
        )?;
        let request = GitDetachedWorktreeRequest::new(checkout.clone(), head)?;
        self.git.create_detached_checkout(&source, &request).await?;
        if let Some(population) = population
            && let Err(error) = population.apply(&checkout)
        {
            self.git
                .remove_linked_worktree(
                    &source,
                    &checkout,
                    GitWorktreeRemovalMode::DiscardVerifiedContents,
                )
                .await
                .context("cannot roll back failed worktree setup")?;
            return Err(error);
        }
        Ok(checkout)
    }

    /// Removes one listed, unbound linked checkout; Git rejects dirty or locked targets.
    pub async fn remove_unbound(
        &self,
        source_directory: &Path,
        checkout_root: &Path,
    ) -> Result<()> {
        if !checkout_root.is_absolute() {
            bail!("worktree checkout selector must be an absolute path");
        }
        let target = dunce::canonicalize(checkout_root).with_context(|| {
            format!(
                "cannot resolve worktree checkout {}",
                checkout_root.display()
            )
        })?;
        let worktree = self
            .list(source_directory)
            .await?
            .into_iter()
            .find(|worktree| worktree.checkout_root() == target)
            .context("worktree selector did not match a checkout")?;
        if worktree.kind() != WorktreeKind::Linked
            || worktree.is_current()
            || !matches!(worktree.availability(), WorktreeAvailability::Ready)
            || !matches!(worktree.owner(), WorktreeOwner::Unbound)
        {
            bail!("worktree is not an unbound linked checkout");
        }
        let source = self.git.open_repository(source_directory).await?;
        self.git
            .remove_clean_linked_worktree(&source, worktree.checkout_root())
            .await?;
        Ok(())
    }

    /// Lists the repository's worktrees while preserving the source directory's relative cwd.
    pub async fn list(&self, source_directory: &Path) -> Result<Vec<Worktree>> {
        Self::list_with_git(&self.git, source_directory).await
    }

    /// Reads existing checkouts without configuring or creating managed Thread directories.
    pub async fn list_existing(source_directory: &Path) -> Result<Vec<Worktree>> {
        Self::list_with_git(&GitClient::system(), source_directory).await
    }

    async fn list_with_git(git: &GitClient, source_directory: &Path) -> Result<Vec<Worktree>> {
        let source_directory = dunce::canonicalize(source_directory).with_context(|| {
            format!(
                "cannot resolve source directory {}",
                source_directory.display()
            )
        })?;
        let source_repository = git.open_repository(&source_directory).await?;
        let relative_directory = source_directory
            .strip_prefix(source_repository.worktree_root())
            .context("source directory is outside its repository root")?;
        let entries = git.worktrees(&source_repository).await?;
        let mut worktrees = Vec::with_capacity(entries.len());
        for (index, entry) in entries.into_iter().enumerate() {
            let current = if entry.checkout_root() == source_repository.worktree_root() {
                true
            } else if entry.checkout_root().exists() {
                existing_paths_match(entry.checkout_root(), source_repository.worktree_root())?
            } else {
                false
            };
            let owner = if entry.availability().is_available() && entry.checkout_root().exists() {
                match git.open_repository(entry.checkout_root()).await {
                    Ok(repository) => match metadata::owner(repository.git_dir()) {
                        Ok(Some(thread_id)) => WorktreeOwner::Thread(thread_id),
                        Ok(None) => WorktreeOwner::Unbound,
                        Err(_) => WorktreeOwner::Invalid,
                    },
                    Err(GitError::NotAWorkingTree { .. }) => WorktreeOwner::Invalid,
                    Err(error) => return Err(error.into()),
                }
            } else {
                WorktreeOwner::Unbound
            };
            worktrees.push(Worktree {
                dir: entry.checkout_root().join(relative_directory),
                checkout_root: entry.checkout_root().to_path_buf(),
                head: entry.head().to_string(),
                branch: entry.branch().map(ToOwned::to_owned),
                kind: if index == 0 {
                    WorktreeKind::Primary
                } else {
                    WorktreeKind::Linked
                },
                availability: entry.availability().clone(),
                current,
                owner,
            });
        }
        Ok(worktrees)
    }

    /// Resolves one available worktree without changing process or product state.
    pub async fn resolve(
        &self,
        source_directory: &Path,
        selector: &WorktreeSelector,
    ) -> Result<Worktree> {
        let checkout_root = match selector {
            WorktreeSelector::Branch(branch) => {
                if branch.trim().is_empty() {
                    bail!("worktree branch selector cannot be empty");
                }
                None
            }
            WorktreeSelector::CheckoutRoot(root) => {
                if !root.is_absolute() {
                    bail!("worktree checkout selector must be an absolute path");
                }
                Some(dunce::canonicalize(root).with_context(|| {
                    format!("cannot resolve worktree checkout {}", root.display())
                })?)
            }
        };
        let worktrees = self.list(source_directory).await?;
        let mut matching = Vec::new();
        for worktree in worktrees {
            let matches = match selector {
                WorktreeSelector::Branch(branch) => worktree.branch() == Some(branch.as_str()),
                WorktreeSelector::CheckoutRoot(_) if !worktree.checkout_root().exists() => false,
                WorktreeSelector::CheckoutRoot(_) => existing_paths_match(
                    worktree.checkout_root(),
                    checkout_root
                        .as_deref()
                        .expect("checkout selector was canonicalized"),
                )?,
            };
            if matches {
                matching.push(worktree);
            }
        }
        if matching.len() > 1 {
            bail!("worktree selector matched more than one checkout");
        }
        let worktree = matching
            .pop()
            .context("worktree selector did not match a checkout")?;
        if !worktree.availability().is_available() {
            bail!(
                "worktree {} is not available",
                worktree.checkout_root().display()
            );
        }
        if !worktree.dir().is_dir() {
            bail!(
                "worktree directory does not exist: {}",
                worktree.dir().display()
            );
        }
        Ok(worktree)
    }

    pub async fn bind_thread(&self, checkout: &Path, thread_id: &str) -> Result<()> {
        let repository = self.managed_checkout(checkout).await?;
        metadata::bind_thread(repository.git_dir(), thread_id)
    }

    pub async fn owner(&self, checkout: &Path) -> Result<Option<String>> {
        let repository = self.managed_checkout(checkout).await?;
        metadata::owner(repository.git_dir())
    }

    /// Freezes a committed source before provisioning. Registered submodules use
    /// the parent tree's gitlink; independent repositories use their committed HEAD.
    pub async fn resolve_commit_source(
        &self,
        source_directory: &Path,
        tree: GitTreeId,
    ) -> Result<(ManagedDirSource, BTreeMap<PathBuf, ManagedDirTarget>)> {
        let source_directory = dunce::canonicalize(source_directory)?;
        let primary = self.git.open_repository(&source_directory).await?;
        let roots = discover_nested_repository_roots(&source_directory, primary.worktree_root());
        let tree_id = tree.as_str().to_owned();
        let mut repositories = vec![(primary, tree)];
        let mut repository_trees = BTreeMap::new();
        let mut targets = BTreeMap::new();
        for root in roots {
            let relative_path = root.strip_prefix(&source_directory)?.to_path_buf();
            let (parent, parent_tree) = repositories
                .iter()
                .rev()
                .find(|(repository, _)| root.starts_with(repository.worktree_root()))
                .context("nested repository has no containing repository")?;
            let gitlink = self
                .git
                .read_gitlink(
                    parent,
                    root.strip_prefix(parent.worktree_root())?,
                    parent_tree.as_str(),
                )
                .await?;
            let repository = self.git.open_repository(&root).await?;
            let (branch, object_id) = match gitlink {
                Some(object_id) => (None, object_id),
                None => match self.git.snapshot(&repository).await?.head() {
                    GitHead::Branch {
                        name, object_id, ..
                    } => (Some(name.clone()), object_id.clone()),
                    GitHead::Detached { object_id } => (None, object_id.clone()),
                    GitHead::Unborn { .. } => bail!(
                        "nested repository {} has no commit",
                        relative_path.display()
                    ),
                },
            };
            let tree = self
                .git
                .resolve_tree(&repository, &object_id)
                .await
                .with_context(|| {
                    format!(
                        "cannot resolve commit {object_id} in nested repository {}",
                        relative_path.display()
                    )
                })?;
            repository_trees.insert(relative_path.clone(), tree.as_str().to_owned());
            let target = match branch {
                Some(name) => ManagedDirTarget::Branch { name, object_id },
                None => ManagedDirTarget::Detached { object_id },
            };
            targets.insert(relative_path, target);
            repositories.push((repository, tree));
        }
        Ok((
            ManagedDirSource::ImmutableTree {
                source_directory,
                tree_id,
                repository_trees,
            },
            targets,
        ))
    }

    /// Creates and durably binds one isolated checkout for an exact execution owner.
    pub async fn provision(
        &self,
        request: &ManagedDirProvisionRequest,
    ) -> Result<ManagedDirBinding> {
        if request.source_dir_id.trim().is_empty() {
            bail!("managed directory source identity cannot be empty");
        }
        request.owner.validate(&request.source_dir_id)?;
        if matches!(request.source, ManagedDirSource::DirectoryCheckpoint { .. }) {
            return self
                .provision_directory(request, request.source.source_directory())
                .await;
        }
        let source_directory = dunce::canonicalize(request.source.source_directory())
            .with_context(|| {
                format!(
                    "cannot resolve source directory {}",
                    request.source.source_directory().display()
                )
            })?;
        let source_repository = match self.git.open_repository(&source_directory).await {
            Ok(repository) => repository,
            Err(ash_git::GitError::NotAWorkingTree { .. }) => {
                if matches!(&request.target, ManagedDirTarget::NewBranch { .. }) {
                    bail!("a named worktree requires a Git repository");
                }
                return self.provision_directory(request, &source_directory).await;
            }
            Err(error) => return Err(error.into()),
        };
        let relative_dir = source_directory
            .strip_prefix(source_repository.worktree_root())
            .context("source directory is outside its repository root")?
            .to_path_buf();
        let baseline_tree = match &request.source {
            ManagedDirSource::CurrentDirectory { .. } => {
                self.git.capture_worktree_tree(&source_repository).await?
            }
            ManagedDirSource::ImmutableTree { tree_id, .. } => {
                ash_git::GitTreeId::new(tree_id.clone())?
            }
            ManagedDirSource::DirectoryCheckpoint { .. } => {
                bail!("directory checkpoint cannot initialize a Git worktree")
            }
        };
        let (target_branch, target_head, target_unborn) = match &request.target {
            ManagedDirTarget::SourceHead => {
                let snapshot = self.git.snapshot(&source_repository).await?;
                match snapshot.head() {
                    GitHead::Branch {
                        name, object_id, ..
                    } => (Some(name.clone()), object_id.clone(), false),
                    GitHead::Detached { object_id } => (None, object_id.clone(), false),
                    GitHead::Unborn { name } => (
                        Some(name.clone()),
                        self.git
                            .create_worktree_anchor(&source_repository, &baseline_tree)
                            .await?,
                        true,
                    ),
                }
            }
            ManagedDirTarget::NewBranch {
                name,
                base_object_id,
            } => {
                if name.trim().is_empty() {
                    bail!("managed worktree branch name cannot be empty");
                }
                let head = if let Some(object_id) = base_object_id {
                    object_id.clone()
                } else {
                    let snapshot = self.git.snapshot(&source_repository).await?;
                    match snapshot.head() {
                        GitHead::Branch { object_id, .. } | GitHead::Detached { object_id } => {
                            object_id.clone()
                        }
                        GitHead::Unborn { .. } => {
                            self.git
                                .create_worktree_anchor(&source_repository, &baseline_tree)
                                .await?
                        }
                    }
                };
                (Some(name.clone()), head, false)
            }
            ManagedDirTarget::Branch { name, object_id } => {
                if name.trim().is_empty() {
                    bail!("managed directory target branch cannot be empty");
                }
                (Some(name.clone()), object_id.clone(), false)
            }
            ManagedDirTarget::UnbornBranch {
                name,
                anchor_object_id,
            } => {
                if name.trim().is_empty() {
                    bail!("managed directory target branch cannot be empty");
                }
                (Some(name.clone()), anchor_object_id.clone(), true)
            }
            ManagedDirTarget::Detached { object_id } => (None, object_id.clone(), false),
        };
        let digest = self.managed_dir_id(&request.owner);
        let checkout_parent = self.settings.root.join(&digest[..4]);
        std::fs::create_dir_all(&checkout_parent)?;
        let checkout_parent = dunce::canonicalize(&checkout_parent)?;
        let checkout_root = checkout_parent.join(&digest);
        // The private refs and checkout paths belong to one provisioning attempt at a time.
        // Keep the lock file at a stable path so another process cannot lock a different inode.
        let lease = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(checkout_parent.join(format!("{digest}.provision.lock")))?;
        fs2::FileExt::try_lock_exclusive(&lease)
            .context("cannot acquire the managed worktree provisioning lock")?;
        if checkout_root.exists() {
            let binding = self.recover_provision(&checkout_root, request).await?;
            if let ManagedDirTarget::NewBranch {
                name,
                base_object_id,
            } = &request.target
                && (binding.target_branch() != Some(name.as_str())
                    || base_object_id
                        .as_deref()
                        .is_some_and(|base| binding.target_head() != base))
            {
                bail!("existing managed worktree uses a different branch or starting commit");
            }
            return Ok(binding);
        }
        let baseline_ref = GitPrivateRef::new(format!("refs/ash/managed-dirs/{digest}/baseline"))?;
        let dir = checkout_root.join(&relative_dir);
        let mut repositories = Vec::new();
        let mut created_branch = None;
        let result = async {
            let primary = ManagedRepositoryBinding {
                repository_id: local_repository_id(&source_repository)?,
                relative_path: PathBuf::from("."),
                worktree_root: checkout_root.clone(),
                source_repository_root: source_repository.worktree_root().to_path_buf(),
                target_branch: target_branch.clone(),
                target_head: target_head.clone(),
                target_unborn,
                baseline_tree: baseline_tree.as_str().to_owned(),
                baseline_ref: baseline_ref.as_str().to_owned(),
            };
            self.git
                .pin_private_ref(&source_repository, &baseline_ref, &baseline_tree)
                .await?;
            repositories.push(primary);
            let linked = match &request.target {
                ManagedDirTarget::NewBranch { name, .. } => {
                    let creation = GitNamedWorktreeRequest::new(
                        checkout_root.clone(),
                        target_head.clone(),
                        name.clone(),
                    )?;
                    let creation = self
                        .git
                        .create_named_worktree(&source_repository, &creation)
                        .await;
                    // Git may register the checkout before opening its metadata fails.
                    if creation.is_ok()
                        || self
                            .git
                            .worktrees(&source_repository)
                            .await
                            .is_ok_and(|worktrees| {
                                worktrees.iter().any(|worktree| {
                                    worktree.checkout_root() == checkout_root
                                        && worktree.branch() == Some(name.as_str())
                                })
                            })
                    {
                        created_branch = Some(name.as_str());
                    }
                    creation?
                }
                _ => {
                    let creation = GitDetachedWorktreeRequest::new(
                        checkout_root.clone(),
                        target_head.clone(),
                    )?;
                    self.git
                        .create_detached_worktree(&source_repository, &creation)
                        .await?
                }
            };
            self.git
                .install_worktree_tree(&linked, &baseline_tree)
                .await?;
            let metadata_owner_id = request.owner.metadata_owner_id();
            self.git
                .lock_worktree(
                    &source_repository,
                    &checkout_root,
                    &format!("Ash managed directory for {metadata_owner_id}"),
                )
                .await?;
            self.provision_nested_repositories(
                request,
                &source_directory,
                source_repository.worktree_root(),
                &dir,
                &digest,
                &mut repositories,
            )
            .await?;
            let record = binding::BindingRecord::new(
                digest.clone(),
                request.owner.clone(),
                request.source_dir_id.clone(),
                source_repository.worktree_root().to_path_buf(),
                relative_dir.clone(),
                target_branch.clone(),
                target_head.clone(),
                target_unborn,
                baseline_tree.as_str().to_owned(),
                baseline_ref.as_str().to_owned(),
                binding::BindingKind::Git,
            )
            .with_repositories(repositories.iter().map(repository_record).collect());
            metadata::bind_thread(linked.git_dir(), &metadata_owner_id)?;
            // Recovery can only admit the root after every nested binding succeeds.
            binding::write(linked.git_dir(), &record)
        }
        .await;
        if let Err(error) = result {
            return Err(self
                .rollback_provision(error, &repositories, created_branch)
                .await);
        }
        Ok(ManagedDirBinding {
            owner: request.owner.clone(),
            managed_worktree_id: digest,
            checkout_root: checkout_root.clone(),
            dir,
            source_dir_id: request.source_dir_id.clone(),
            source_repository_root: source_repository.worktree_root().to_path_buf(),
            target_branch,
            target_head,
            target_unborn,
            baseline_tree: baseline_tree.as_str().to_string(),
            baseline_ref: baseline_ref.as_str().to_string(),
            kind: ManagedDirKind::Git,
            repositories,
            prepared_root: None,
        })
    }

    async fn provision_nested_repositories(
        &self,
        request: &ManagedDirProvisionRequest,
        source_directory: &Path,
        primary_repository_root: &Path,
        dir: &Path,
        digest: &str,
        repositories: &mut Vec<ManagedRepositoryBinding>,
    ) -> Result<()> {
        let roots = discover_nested_repository_roots(source_directory, primary_repository_root);
        let relative_paths = roots
            .iter()
            .map(|root| {
                root.strip_prefix(source_directory)
                    .map(Path::to_path_buf)
                    .context("nested repository is outside the source dir")
            })
            .collect::<Result<std::collections::BTreeSet<_>>>()?;
        if !request.repository_targets.is_empty()
            && request
                .repository_targets
                .keys()
                .collect::<std::collections::BTreeSet<_>>()
                != relative_paths
                    .iter()
                    .collect::<std::collections::BTreeSet<_>>()
        {
            bail!("managed directory repository targets do not match its nested repositories");
        }
        for source_root in roots {
            let relative_path = source_root
                .strip_prefix(source_directory)
                .context("nested repository is outside the source dir")?
                .to_path_buf();
            let source_repository = self.git.open_repository(&source_root).await?;
            let baseline_tree = match &request.source {
                ManagedDirSource::CurrentDirectory { .. } => {
                    self.git.capture_worktree_tree(&source_repository).await?
                }
                ManagedDirSource::ImmutableTree {
                    repository_trees, ..
                } => ash_git::GitTreeId::new(
                    repository_trees
                        .get(&relative_path)
                        .cloned()
                        .ok_or_else(|| {
                            anyhow::anyhow!(
                                "nested repository {} has no immutable checkpoint",
                                relative_path.display()
                            )
                        })?,
                )?,
                ManagedDirSource::DirectoryCheckpoint { .. } => {
                    bail!("directory checkpoint cannot initialize nested Git worktrees")
                }
            };
            let target = request.repository_targets.get(&relative_path);
            let inherited = binding::try_read(source_repository.git_dir())?;
            let (target_branch, target_head, target_unborn) = match target {
                Some(ManagedDirTarget::Branch { name, object_id }) => {
                    (Some(name.clone()), object_id.clone(), false)
                }
                Some(ManagedDirTarget::UnbornBranch {
                    name,
                    anchor_object_id,
                }) => (Some(name.clone()), anchor_object_id.clone(), true),
                Some(ManagedDirTarget::Detached { object_id }) => (None, object_id.clone(), false),
                Some(ManagedDirTarget::NewBranch { .. }) => {
                    bail!("nested managed repositories cannot create a new branch")
                }
                Some(ManagedDirTarget::SourceHead) | None => match inherited {
                    Some(record) if record.kind == binding::BindingKind::Git => (
                        record.target_branch,
                        record.target_head,
                        record.target_unborn,
                    ),
                    _ => match self.git.snapshot(&source_repository).await?.head() {
                        GitHead::Branch {
                            name, object_id, ..
                        } => (Some(name.clone()), object_id.clone(), false),
                        GitHead::Detached { object_id } => (None, object_id.clone(), false),
                        GitHead::Unborn { name } => (
                            Some(name.clone()),
                            self.git
                                .create_worktree_anchor(&source_repository, &baseline_tree)
                                .await?,
                            true,
                        ),
                    },
                },
            };
            let path_digest = hex_digest(&relative_path.to_string_lossy());
            let baseline_ref = GitPrivateRef::new(format!(
                "refs/ash/managed-dirs/{digest}/repositories/{path_digest}/baseline"
            ))?;
            let destination = dir.join(&relative_path);
            let repository = ManagedRepositoryBinding {
                repository_id: local_repository_id(&source_repository)?,
                relative_path,
                worktree_root: destination.clone(),
                source_repository_root: source_root.clone(),
                target_branch: target_branch.clone(),
                target_head: target_head.clone(),
                target_unborn,
                baseline_tree: baseline_tree.as_str().to_owned(),
                baseline_ref: baseline_ref.as_str().to_owned(),
            };
            self.git
                .pin_private_ref(&source_repository, &baseline_ref, &baseline_tree)
                .await?;
            repositories.push(repository);
            if destination.exists() {
                if destination.is_dir() {
                    std::fs::remove_dir_all(&destination)?;
                } else {
                    bail!(
                        "nested repository destination is not a directory: {}",
                        destination.display()
                    );
                }
            }
            let creation =
                GitDetachedWorktreeRequest::new(destination.clone(), target_head.clone())?;
            let linked = self
                .git
                .create_detached_worktree(&source_repository, &creation)
                .await?;
            self.git
                .install_worktree_tree(&linked, &baseline_tree)
                .await?;
            let metadata_owner_id = request.owner.metadata_owner_id();
            metadata::bind_thread(linked.git_dir(), &metadata_owner_id)?;
            binding::write(
                linked.git_dir(),
                &binding::BindingRecord::new(
                    digest.to_string(),
                    request.owner.clone(),
                    request.source_dir_id.clone(),
                    source_root.clone(),
                    PathBuf::from("."),
                    target_branch,
                    target_head,
                    target_unborn,
                    baseline_tree.as_str().to_string(),
                    baseline_ref.as_str().to_string(),
                    binding::BindingKind::Git,
                ),
            )?;
            self.git
                .lock_worktree(
                    &source_repository,
                    &destination,
                    &format!("Ash managed nested repository for {}", metadata_owner_id),
                )
                .await?;
        }
        Ok(())
    }

    async fn rollback_provision(
        &self,
        error: anyhow::Error,
        repositories: &[ManagedRepositoryBinding],
        created_branch: Option<&str>,
    ) -> anyhow::Error {
        let mut failures = Vec::new();
        for repository in repositories.iter().rev() {
            if let Err(error) = self.cleanup_repository(repository).await {
                failures.push(format!(
                    "{}: {error:#}",
                    repository.worktree_root().display()
                ));
            }
        }
        if let (Some(name), Some(primary)) = (created_branch, repositories.first()) {
            let deleted = async {
                let source = self
                    .git
                    .open_repository(primary.source_repository_root())
                    .await?;
                self.git
                    .delete_branch_at(&source, name, primary.target_head())
                    .await
            }
            .await;
            if let Err(error) = deleted {
                failures.push(format!("{name}: {error:#}"));
            }
        }
        if failures.is_empty() {
            error
        } else {
            let message = format!(
                "{error:#}. Worktree rollback also failed ({})",
                failures.join(", ")
            );
            error.context(message)
        }
    }

    async fn cleanup_repository(&self, binding: &ManagedRepositoryBinding) -> Result<()> {
        let source = self
            .git
            .open_repository(binding.source_repository_root())
            .await?;
        if let Some(worktree) = self
            .git
            .worktrees(&source)
            .await?
            .into_iter()
            .find(|worktree| worktree.checkout_root() == binding.worktree_root())
        {
            if matches!(worktree.availability(), WorktreeAvailability::Locked { .. }) {
                self.git
                    .unlock_worktree(&source, binding.worktree_root())
                    .await?;
            }
            self.git
                .remove_linked_worktree(
                    &source,
                    binding.worktree_root(),
                    GitWorktreeRemovalMode::DiscardVerifiedContents,
                )
                .await?;
        }
        self.git
            .delete_private_ref(
                &source,
                &GitPrivateRef::new(binding.baseline_ref().to_string())?,
            )
            .await?;
        Ok(())
    }

    async fn provision_directory(
        &self,
        request: &ManagedDirProvisionRequest,
        source_directory: &Path,
    ) -> Result<ManagedDirBinding> {
        if request.source_dir_id.trim().is_empty() {
            bail!("managed directory source identity cannot be empty");
        }
        request.owner.validate(&request.source_dir_id)?;
        let digest = self.managed_dir_id(&request.owner);
        let managed_root = resolve_directory_destination(&self.settings.root)?;
        if managed_root.starts_with(source_directory) {
            bail!("managed directory root cannot be inside the source directory");
        }
        let checkout_root = managed_root.join(&digest[..4]).join(&digest);
        if checkout_root.exists() {
            return self.recover_provision(&checkout_root, request).await;
        }
        if matches!(request.source, ManagedDirSource::ImmutableTree { .. }) {
            bail!("non-Git managed directories cannot be provisioned from a Git tree");
        }
        let parent = checkout_root
            .parent()
            .context("managed directory has no parent")?;
        std::fs::create_dir_all(parent)?;
        // Publish only a complete copy and binding. The staging owner removes every failed copy,
        // and competing provisions cannot mistake a partial checkout for a recovered binding.
        let staging = tempfile::Builder::new()
            .prefix(".copy-")
            .tempdir_in(parent)?;
        let dir = staging.path().join("dir");
        std::fs::create_dir(&dir)?;
        let baseline_tree =
            if let ManagedDirSource::DirectoryCheckpoint { digest, .. } = &request.source {
                self.copy_directory_checkpoint(digest, &dir)?;
                digest
                    .as_str()
                    .strip_prefix("sha256:")
                    .expect("ContentDigest validates its prefix")
                    .to_string()
            } else {
                copy_directory(source_directory, &dir)?
            };
        binding::write(
            staging.path(),
            &binding::BindingRecord::new(
                digest.clone(),
                request.owner.clone(),
                request.source_dir_id.clone(),
                source_directory.to_path_buf(),
                PathBuf::from("dir"),
                None,
                baseline_tree.clone(),
                false,
                baseline_tree.clone(),
                String::new(),
                binding::BindingKind::Directory,
            )
            .with_repositories(Vec::new()),
        )?;
        if let Err(error) = std::fs::rename(staging.path(), &checkout_root) {
            if checkout_root.exists() {
                return self.recover_provision(&checkout_root, request).await;
            }
            return Err(error.into());
        }
        let checkout_root = dunce::canonicalize(&checkout_root)?;
        let dir = checkout_root.join("dir");
        Ok(ManagedDirBinding {
            owner: request.owner.clone(),
            managed_worktree_id: digest,
            checkout_root,
            dir,
            source_dir_id: request.source_dir_id.clone(),
            source_repository_root: source_directory.to_path_buf(),
            target_branch: None,
            target_head: baseline_tree.clone(),
            target_unborn: false,
            baseline_tree,
            baseline_ref: String::new(),
            kind: ManagedDirKind::Directory,
            repositories: Vec::new(),
            prepared_root: None,
        })
    }

    /// Recovers the durable binding stored in a managed checkout or directory slot.
    pub async fn recover(
        &self,
        checkout_root: &Path,
        owner: &ManagedDirOwner,
    ) -> Result<ManagedDirBinding> {
        if let Some(mut record) = binding::try_read(checkout_root)? {
            if record.kind == binding::BindingKind::Git {
                bail!("managed directory binding has an invalid dir kind");
            }
            if !record.matches_owner(owner)
                || record.managed_worktree_id != self.managed_dir_id(owner)
            {
                bail!("managed directory binding owner does not match its durable owner");
            }
            if record.needs_upgrade() {
                let upgraded = record.clone().upgrade(owner.clone());
                binding::replace(checkout_root, &upgraded)?;
                record = upgraded;
            }
            let checkout_root = dunce::canonicalize(checkout_root)?;
            let valid = if let Some(root) = &record.prepared_root {
                record.relative_dir == Path::new(".")
                    && validate_prepared_directory(root, &checkout_root).is_ok()
            } else {
                has_managed_layout(&dunce::canonicalize(&self.settings.root)?, &checkout_root)
            };
            if !valid {
                bail!(
                    "{} is not a managed Thread directory",
                    checkout_root.display()
                );
            }
            let (kind, dir) = if record.kind == binding::BindingKind::Source {
                let source = Dir::open_local(&record.source_repository_root)?;
                if record.prepared_root.is_some()
                    || !record.repositories.is_empty()
                    || source.id().as_str() != record.source_dir_id
                    || source.canonical_path() != record.source_repository_root
                    || checkout_root
                        != dunce::canonicalize(&self.settings.root)?
                            .join(&record.managed_worktree_id[..4])
                            .join(&record.managed_worktree_id)
                    || checkout_root.starts_with(source.canonical_path())
                {
                    bail!("invalid source directory binding");
                }
                (
                    ManagedDirKind::Source,
                    record.source_repository_root.clone(),
                )
            } else {
                (
                    ManagedDirKind::Directory,
                    checkout_root.join(&record.relative_dir),
                )
            };
            let repositories = repositories_from_record(&record, &dir, &dir, true);
            return Ok(ManagedDirBinding {
                owner: owner.clone(),
                managed_worktree_id: record.managed_worktree_id,
                dir,
                checkout_root,
                source_dir_id: record.source_dir_id,
                source_repository_root: record.source_repository_root,
                target_branch: None,
                target_head: record.target_head,
                target_unborn: record.target_unborn,
                baseline_tree: record.baseline_tree,
                baseline_ref: record.baseline_ref,
                kind,
                repositories,
                prepared_root: record.prepared_root,
            });
        }
        let repository = self.managed_checkout(checkout_root).await?;
        if metadata::owner(repository.git_dir())?.as_deref()
            != Some(owner.metadata_owner_id().as_str())
        {
            bail!("managed worktree belongs to another execution owner");
        }
        let record = binding::read(repository.git_dir())?;
        if !record.matches_owner(owner) || record.managed_worktree_id != self.managed_dir_id(owner)
        {
            bail!("managed worktree binding owner does not match its durable owner");
        }
        let dir = repository.worktree_root().join(&record.relative_dir);
        let repositories =
            repositories_from_record(&record, &dir, repository.worktree_root(), false);
        Ok(ManagedDirBinding {
            owner: owner.clone(),
            managed_worktree_id: record.managed_worktree_id,
            checkout_root: repository.worktree_root().to_path_buf(),
            dir,
            source_dir_id: record.source_dir_id,
            source_repository_root: record.source_repository_root,
            target_branch: record.target_branch,
            target_head: record.target_head,
            target_unborn: record.target_unborn,
            baseline_tree: record.baseline_tree,
            baseline_ref: record.baseline_ref,
            kind: match record.kind {
                binding::BindingKind::Git => ManagedDirKind::Git,
                binding::BindingKind::Directory => ManagedDirKind::Directory,
                binding::BindingKind::Source => bail!("invalid Git worktree binding"),
            },
            repositories,
            prepared_root: record.prepared_root,
        })
    }

    async fn recover_provision(
        &self,
        checkout_root: &Path,
        request: &ManagedDirProvisionRequest,
    ) -> Result<ManagedDirBinding> {
        let binding = self.recover(checkout_root, &request.owner).await?;
        if binding.source_dir_id() != request.source_dir_id {
            bail!("existing managed directory belongs to a different source directory");
        }
        Ok(binding)
    }

    /// Recovers the deterministic managed directory assigned to one exact owner.
    pub async fn recover_owner(&self, owner: &ManagedDirOwner) -> Result<ManagedDirBinding> {
        let digest = self.managed_dir_id(owner);
        self.recover(&self.settings.root.join(&digest[..4]).join(&digest), owner)
            .await
    }

    /// Recovers every valid Thread binding reachable from one source repository.
    pub async fn recover_threads(
        &self,
        source_directory: &Path,
        source_dir_id: &str,
    ) -> Result<Vec<(String, ManagedDirBinding)>> {
        let mut bindings = self.recover_directory_threads(source_dir_id).await?;
        // Without a managed root, no linked Thread worktrees can exist. Opening the source Git
        // repository here would delay directory activation even though there is nothing to recover.
        let managed_root = match dunce::canonicalize(&self.settings.root) {
            Ok(root) => root,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(bindings),
            Err(error) => return Err(error.into()),
        };
        let source_repository = match self.git.open_repository(source_directory).await {
            Ok(repository) => repository,
            Err(GitError::NotAWorkingTree { .. }) => return Ok(bindings),
            Err(error) => return Err(error.into()),
        };
        self.repair_managed_worktrees(&source_repository).await?;
        let worktrees = self.list(source_directory).await?;
        for worktree in worktrees {
            let Some(thread_id) = worktree.owner_thread_id() else {
                continue;
            };
            if worktree.kind() != WorktreeKind::Linked || !worktree.availability().is_available() {
                continue;
            }
            // A repository may also have managed checkouts owned by other profiles.
            if !has_managed_layout(&managed_root, worktree.checkout_root()) {
                continue;
            }
            let owner = ManagedDirOwner::Thread {
                thread_id: thread_id.to_string(),
            };
            if worktree
                .checkout_root()
                .file_name()
                .and_then(|name| name.to_str())
                != Some(self.managed_dir_id(&owner).as_str())
            {
                continue;
            }
            if !self
                .relocate_thread_binding(
                    worktree.checkout_root(),
                    &owner,
                    source_directory,
                    source_dir_id,
                    &source_repository,
                )
                .await?
            {
                continue;
            }
            bindings.push((
                thread_id.to_string(),
                self.recover(worktree.checkout_root(), &owner).await?,
            ));
        }
        Ok(bindings)
    }

    async fn repair_managed_worktrees(&self, source_repository: &GitRepository) -> Result<()> {
        let managed_root = match dunce::canonicalize(&self.settings.root) {
            Ok(root) => root,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error.into()),
        };
        for worktree in self.git.worktrees(source_repository).await? {
            if worktree.checkout_root() == source_repository.worktree_root()
                || !worktree.availability().is_available()
                || !worktree.checkout_root().exists()
                || !has_managed_owner_layout(&managed_root, worktree.checkout_root())
            {
                continue;
            }
            match self.git.open_repository(worktree.checkout_root()).await {
                Ok(_) => {}
                Err(GitError::NotAWorkingTree { .. }) => {
                    self.git
                        .repair_linked_worktree(source_repository, worktree.checkout_root())
                        .await?;
                }
                Err(error) => return Err(error.into()),
            }
        }
        Ok(())
    }

    async fn relocate_thread_binding(
        &self,
        checkout_root: &Path,
        owner: &ManagedDirOwner,
        source_directory: &Path,
        source_dir_id: &str,
        source_repository: &GitRepository,
    ) -> Result<bool> {
        let linked_repository = self.managed_checkout(checkout_root).await?;
        let mut record = binding::read(linked_repository.git_dir())?;
        if record.kind != binding::BindingKind::Git
            || !record.matches_owner(owner)
            || record.managed_worktree_id != self.managed_dir_id(owner)
        {
            bail!("managed worktree binding does not match its durable owner");
        }
        let relative_dir = source_directory
            .strip_prefix(source_repository.worktree_root())
            .context("source directory is outside its repository root")?;
        if record.relative_dir != relative_dir {
            return Ok(false);
        }

        let current_source_root = source_repository.worktree_root();
        // Directory identity follows the current path. Repository identities stay unchanged so
        // existing ChangeSets continue to address the same entries after the path migration.
        let mut changed = record.source_dir_id != source_dir_id
            || record.source_repository_root != current_source_root;
        record.source_dir_id = source_dir_id.to_string();
        record.source_repository_root = current_source_root.to_path_buf();
        let managed_dir = checkout_root.join(relative_dir);
        for repository in &mut record.repositories {
            let source_root = if repository.relative_path == Path::new(".") {
                current_source_root.to_path_buf()
            } else {
                source_directory.join(&repository.relative_path)
            };
            let opened_source = self.git.open_repository(&source_root).await?;
            if repository.source_repository_root != opened_source.worktree_root() {
                repository.source_repository_root = opened_source.worktree_root().to_path_buf();
                changed = true;
            }
            if repository.relative_path == Path::new(".") {
                continue;
            }
            let managed_repository = managed_dir.join(&repository.relative_path);
            let opened_managed = match self.git.open_repository(&managed_repository).await {
                Ok(repository) => repository,
                Err(GitError::NotAWorkingTree { .. }) => {
                    self.git
                        .repair_linked_worktree(&opened_source, &managed_repository)
                        .await?;
                    self.git.open_repository(&managed_repository).await?
                }
                Err(error) => return Err(error.into()),
            };
            let mut nested_record = binding::read(opened_managed.git_dir())?;
            if nested_record.kind != binding::BindingKind::Git
                || !nested_record.matches_owner(owner)
                || nested_record.managed_worktree_id != self.managed_dir_id(owner)
            {
                bail!("managed nested worktree binding does not match its durable owner");
            }
            let nested_changed = nested_record.source_dir_id != source_dir_id
                || nested_record.source_repository_root != opened_source.worktree_root();
            if nested_changed {
                nested_record.source_dir_id = source_dir_id.to_string();
                nested_record.source_repository_root = opened_source.worktree_root().to_path_buf();
                binding::replace(opened_managed.git_dir(), &nested_record)?;
            }
        }
        if changed {
            binding::replace(linked_repository.git_dir(), &record)?;
        }
        Ok(true)
    }

    async fn recover_directory_threads(
        &self,
        source_dir_id: &str,
    ) -> Result<Vec<(String, ManagedDirBinding)>> {
        let mut recovered = Vec::new();
        let Ok(buckets) = std::fs::read_dir(&self.settings.root) else {
            return Ok(recovered);
        };
        for bucket in buckets {
            let bucket = bucket?;
            if !bucket.file_type()?.is_dir() {
                continue;
            }
            let name = bucket.file_name();
            let Some(name) = name.to_str() else { continue };
            if name.len() != 4 || !name.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                continue;
            }
            for checkout in std::fs::read_dir(bucket.path())? {
                let checkout = checkout?;
                if !checkout.file_type()?.is_dir() {
                    continue;
                }
                let Some(record) = binding::try_read(&checkout.path())? else {
                    continue;
                };
                if record.kind == binding::BindingKind::Git || record.source_dir_id != source_dir_id
                {
                    continue;
                }
                let thread_id = record.owner_thread_id.clone();
                let owner = ManagedDirOwner::Thread {
                    thread_id: thread_id.clone(),
                };
                if record.managed_worktree_id != self.managed_dir_id(&owner) {
                    continue;
                }
                recovered.push((
                    thread_id.clone(),
                    self.recover(&checkout.path(), &owner).await?,
                ));
            }
        }
        Ok(recovered)
    }

    /// Removes a managed checkout after the ledger settles its changes or its Session is deleted.
    pub async fn cleanup(
        &self,
        binding: &ManagedDirBinding,
        eligibility: ManagedDirCleanupEligibility,
    ) -> Result<()> {
        if matches!(
            eligibility,
            ManagedDirCleanupEligibility::ArchivedGitCheckoutSelectedByUser
                | ManagedDirCleanupEligibility::AutomaticArchivedGitCheckout
        ) {
            return self
                .cleanup_selected_git_checkout(
                    binding,
                    eligibility == ManagedDirCleanupEligibility::AutomaticArchivedGitCheckout,
                )
                .await;
        }
        if binding.kind == ManagedDirKind::Source {
            let slot = dunce::canonicalize(&binding.checkout_root)?;
            let root = dunce::canonicalize(&self.settings.root)?;
            if slot != binding.checkout_root || !has_managed_owner_layout(&root, &slot) {
                bail!("invalid source binding location");
            }
            return binding::remove_source_binding(&slot, &binding.owner);
        }
        if binding.kind == ManagedDirKind::Directory {
            let checkout_root = dunce::canonicalize(&binding.checkout_root)?;
            let valid = if let Some(root) = &binding.prepared_root {
                validate_prepared_directory(root, &checkout_root).is_ok()
                    && binding::read(&checkout_root)?.matches_owner(&binding.owner)
            } else {
                has_managed_layout(&dunce::canonicalize(&self.settings.root)?, &checkout_root)
            };
            if !valid {
                bail!(
                    "{} is not a managed Thread directory",
                    checkout_root.display()
                );
            }
            std::fs::remove_dir_all(checkout_root)?;
            return Ok(());
        }
        for repository in binding.repositories.iter().skip(1).rev() {
            self.cleanup_repository(repository).await?;
        }
        self.cleanup_repository(
            binding
                .repositories
                .first()
                .context("managed Git directory omitted its source repository")?,
        )
        .await?;
        Ok(())
    }

    async fn cleanup_selected_git_checkout(
        &self,
        binding: &ManagedDirBinding,
        preserve_ignored: bool,
    ) -> Result<()> {
        let current = self
            .recover(binding.checkout_root(), binding.owner())
            .await?;
        if &current != binding || current.kind() != ManagedDirKind::Git {
            bail!("managed worktree ownership changed");
        }
        let [entry] = current.repositories() else {
            bail!("manual cleanup requires a single-repository worktree");
        };
        // A fork can outlive the linked checkout it was provisioned from. Resolve
        // the shared Git repository through this checkout's verified binding.
        let checkout = self.git.open_repository(entry.worktree_root()).await?;
        if entry.repository_id().starts_with("git:")
            && local_repository_id(&checkout)? != entry.repository_id()
        {
            bail!("managed worktree repository identity changed");
        }
        if preserve_ignored && !self.git.ignored_worktree_paths(&checkout).await?.is_empty() {
            bail!("managed worktree contains ignored files");
        }
        let baseline_ref = GitPrivateRef::new(entry.baseline_ref().to_string())?;
        let worktree = self
            .git
            .worktrees(&checkout)
            .await?
            .into_iter()
            .find(|worktree| worktree.checkout_root() == entry.worktree_root())
            .context("managed worktree is no longer registered")?;
        // Removing a detached checkout drops its HEAD reference. Preserve new commits
        // until the user gives them a branch or returns the checkout to its starting point.
        if worktree.branch().is_none() && worktree.head() != entry.target_head() {
            bail!("managed worktree has moved from its original detached HEAD");
        }
        let lock_reason = match worktree.availability() {
            WorktreeAvailability::Locked { reason } => {
                self.git
                    .unlock_worktree(&checkout, entry.worktree_root())
                    .await?;
                Some(reason.as_deref().unwrap_or("Ash managed worktree"))
            }
            WorktreeAvailability::Ready => None,
            WorktreeAvailability::Prunable { .. } => bail!("managed worktree is missing"),
        };
        if let Err(error) = self
            .git
            .remove_clean_linked_worktree(&checkout, entry.worktree_root())
            .await
        {
            if let Some(reason) = lock_reason {
                self.git
                    .lock_worktree(&checkout, entry.worktree_root(), reason)
                    .await?;
            }
            return Err(error.into());
        }
        self.git
            .delete_private_ref_at_git_dir(checkout.common_dir(), &baseline_ref)
            .await?;
        Ok(())
    }

    async fn managed_checkout(&self, checkout: &Path) -> Result<GitRepository> {
        let managed_root = dunce::canonicalize(&self.settings.root).with_context(|| {
            format!(
                "cannot resolve managed worktree root {}",
                self.settings.root.display()
            )
        })?;
        let checkout = dunce::canonicalize(checkout)
            .with_context(|| format!("cannot resolve worktree {}", checkout.display()))?;
        if !has_managed_layout(&managed_root, &checkout) {
            bail!("{} is not a managed worktree", checkout.display());
        }
        let repository = self.git.open_repository(&checkout).await?;
        if repository.worktree_root() != checkout {
            bail!("{} is not a worktree root", checkout.display());
        }
        if repository.git_dir() == repository.common_dir() {
            bail!("{} is not a linked worktree", checkout.display());
        }
        Ok(repository)
    }
}

fn discover_nested_repository_roots(
    source_directory: &Path,
    primary_repository_root: &Path,
) -> Vec<PathBuf> {
    const MAX_REPOSITORIES: usize = 128;
    let mut roots = Vec::new();
    let mut builder = WalkBuilder::new(source_directory);
    builder
        .hidden(false)
        .follow_links(false)
        .git_ignore(false)
        .git_global(false)
        .git_exclude(false)
        .parents(false)
        .max_depth(Some(16))
        .filter_entry(|entry| {
            let name = entry.file_name().to_string_lossy();
            entry.depth() == 0
                || !matches!(
                    name.as_ref(),
                    ".git" | "node_modules" | "target" | ".build" | "out" | "dist" | ".cache"
                )
        });
    for entry in builder.build().filter_map(Result::ok) {
        if !entry.file_type().is_some_and(|kind| kind.is_dir())
            || !entry.path().join(".git").exists()
        {
            continue;
        }
        let Ok(root) = dunce::canonicalize(entry.path()) else {
            continue;
        };
        if root != primary_repository_root && !roots.contains(&root) {
            roots.push(root);
            if roots.len() >= MAX_REPOSITORIES {
                break;
            }
        }
    }
    roots.sort();
    roots
}

pub(crate) fn copy_directory(source: &Path, destination: &Path) -> Result<String> {
    let mut digest = Sha256::new();
    visit_directory_entries(
        source,
        source,
        Some(destination),
        &mut digest,
        &mut |_, _| {},
    )?;
    Ok(format!("{:x}", digest.finalize()))
}

// Resolve aliases before making a destination that does not exist yet. Parent components
// must apply after resolving symlinks, just as they do when the filesystem opens the path.
fn resolve_directory_destination(path: &Path) -> Result<PathBuf> {
    let path = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()?.join(path)
    };
    let mut resolved = PathBuf::new();
    for component in path.components() {
        if component == Component::ParentDir {
            resolved.pop();
            continue;
        }
        resolved.push(component);
        match dunce::canonicalize(&resolved) {
            Ok(path) => resolved = path,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    Ok(resolved)
}

fn visit_directory_entries(
    root: &Path,
    source: &Path,
    destination: Option<&Path>,
    digest: &mut Sha256,
    visit: &mut impl FnMut(&str, u64),
) -> Result<()> {
    let mut entries = std::fs::read_dir(source)?.collect::<Result<Vec<_>, _>>()?;
    entries.sort_by_key(std::fs::DirEntry::file_name);
    for entry in entries {
        let source_path = entry.path();
        let relative = source_path
            .strip_prefix(root)
            .context("managed directory copy escaped its source root")?;
        let relative_text = relative
            .to_str()
            .context("managed directory path is not UTF-8")?;
        let destination_path = destination.map(|root| root.join(relative));
        let metadata = std::fs::symlink_metadata(&source_path)?;
        #[cfg(windows)]
        if destination.is_none() {
            use std::os::windows::fs::MetadataExt;
            // Junctions can redirect a directory walk outside the managed slot.
            if metadata.file_attributes() & 0x400 != 0 {
                bail!("cannot verify a directory containing a reparse point");
            }
        }
        digest.update((relative_text.len() as u64).to_le_bytes());
        digest.update(relative_text.as_bytes());
        digest.update([0]);
        if !metadata.file_type().is_symlink() {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                digest.update(metadata.permissions().mode().to_le_bytes());
            }
            #[cfg(not(unix))]
            digest.update([u8::from(metadata.permissions().readonly())]);
        }
        if metadata.is_dir() && !metadata.file_type().is_symlink() {
            digest.update(b"directory");
            if let Some(path) = &destination_path {
                std::fs::create_dir_all(path)?;
            }
            visit_directory_entries(root, &source_path, destination, digest, visit)?;
            if let Some(path) = destination_path {
                std::fs::set_permissions(path, metadata.permissions())?;
            }
        } else if metadata.file_type().is_symlink() {
            visit(relative_text, metadata.len());
            digest.update(b"symlink");
            let target = std::fs::read_link(&source_path)?;
            let target_bytes = target.as_os_str().as_encoded_bytes();
            digest.update((target_bytes.len() as u64).to_le_bytes());
            digest.update(target_bytes);
            if let Some(path) = destination_path {
                copy_symlink(&source_path, &target, &path)?;
            }
        } else if metadata.is_file() {
            visit(relative_text, metadata.len());
            digest.update(b"file");
            digest.update(metadata.len().to_le_bytes());
            let mut source_file = std::fs::File::open(&source_path)?;
            let mut destination_file = destination_path
                .as_ref()
                .map(std::fs::File::create)
                .transpose()?;
            let mut buffer = [0u8; 64 * 1024];
            let mut copied = 0u64;
            loop {
                let read = match source_file.read(&mut buffer) {
                    Ok(read) => read,
                    Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(error) => return Err(error.into()),
                };
                if read == 0 {
                    break;
                }
                digest.update(&buffer[..read]);
                copied += read as u64;
                if let Some(file) = &mut destination_file {
                    file.write_all(&buffer[..read])?;
                }
            }
            if let Some(file) = destination_file {
                file.set_permissions(metadata.permissions())?;
                file.sync_all()?;
            }
            if copied != metadata.len()
                || source_file.metadata()?.modified()? != metadata.modified()?
            {
                bail!(
                    "file changed while capturing directory checkpoint: {}",
                    source_path.display()
                );
            }
        } else {
            bail!(
                "unsupported managed directory entry: {}",
                source_path.display()
            );
        }
        digest.update([0]);
    }
    Ok(())
}

#[cfg(unix)]
pub(crate) fn copy_symlink(_: &Path, target: &Path, destination: &Path) -> Result<()> {
    std::os::unix::fs::symlink(target, destination)?;
    Ok(())
}

#[cfg(windows)]
pub(crate) fn copy_symlink(source: &Path, target: &Path, destination: &Path) -> Result<()> {
    if source.is_dir() {
        std::os::windows::fs::symlink_dir(target, destination)?;
    } else {
        std::os::windows::fs::symlink_file(target, destination)?;
    }
    Ok(())
}

fn validate_prepared_directory(root: &Path, directory: &Path) -> Result<PathBuf> {
    let root = dunce::canonicalize(root)?;
    if std::fs::symlink_metadata(directory)?
        .file_type()
        .is_symlink()
    {
        bail!("workflow directory cannot be a symlink");
    }
    let directory = dunce::canonicalize(directory)?;
    if directory.parent() != Some(root.as_path()) || !directory.is_dir() {
        bail!("workflow directory must be directly inside its configured root");
    }
    Ok(directory)
}

fn repository_record(repository: &ManagedRepositoryBinding) -> binding::RepositoryBindingRecord {
    binding::RepositoryBindingRecord {
        repository_id: repository.repository_id.clone(),
        relative_path: repository.relative_path.clone(),
        source_repository_root: repository.source_repository_root.clone(),
        target_branch: repository.target_branch.clone(),
        target_head: repository.target_head.clone(),
        target_unborn: repository.target_unborn,
        baseline_tree: repository.baseline_tree.clone(),
        baseline_ref: repository.baseline_ref.clone(),
    }
}

fn repositories_from_record(
    record: &binding::BindingRecord,
    dir: &Path,
    primary_worktree_root: &Path,
    directory: bool,
) -> Vec<ManagedRepositoryBinding> {
    if directory {
        return Vec::new();
    }
    if record.repositories.is_empty() {
        return vec![ManagedRepositoryBinding {
            repository_id: format!("{}:repository", record.managed_worktree_id),
            relative_path: PathBuf::from("."),
            worktree_root: primary_worktree_root.to_path_buf(),
            source_repository_root: record.source_repository_root.clone(),
            target_branch: record.target_branch.clone(),
            target_head: record.target_head.clone(),
            target_unborn: record.target_unborn,
            baseline_tree: record.baseline_tree.clone(),
            baseline_ref: record.baseline_ref.clone(),
        }];
    }
    record
        .repositories
        .iter()
        .map(|repository| ManagedRepositoryBinding {
            repository_id: repository.repository_id.clone(),
            relative_path: repository.relative_path.clone(),
            worktree_root: if repository.relative_path == Path::new(".") {
                primary_worktree_root.to_path_buf()
            } else {
                dir.join(&repository.relative_path)
            },
            source_repository_root: repository.source_repository_root.clone(),
            target_branch: repository.target_branch.clone(),
            target_head: repository.target_head.clone(),
            target_unborn: repository.target_unborn,
            baseline_tree: repository.baseline_tree.clone(),
            baseline_ref: repository.baseline_ref.clone(),
        })
        .collect()
}

fn hex_digest(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

fn local_repository_id(repository: &GitRepository) -> Result<String> {
    let common_dir = Dir::open_local(repository.common_dir())?;
    Ok(format!("git:{}", common_dir.id()))
}

fn has_managed_layout(root: &Path, checkout: &Path) -> bool {
    let Ok(relative) = checkout.strip_prefix(root) else {
        return false;
    };
    let mut components = relative.components();
    let Some(Component::Normal(bucket)) = components.next() else {
        return false;
    };
    let Some(bucket) = bucket.to_str() else {
        return false;
    };
    bucket.len() == 4
        && bucket.bytes().all(|byte| byte.is_ascii_hexdigit())
        && matches!(components.next(), Some(Component::Normal(_)))
        && components.next().is_none()
}

fn has_managed_owner_layout(root: &Path, checkout: &Path) -> bool {
    let Ok(relative) = checkout.strip_prefix(root) else {
        return false;
    };
    let mut components = relative.components();
    let (Some(Component::Normal(bucket)), Some(Component::Normal(owner))) =
        (components.next(), components.next())
    else {
        return false;
    };
    let (Some(bucket), Some(owner)) = (bucket.to_str(), owner.to_str()) else {
        return false;
    };
    components.next().is_none()
        && bucket.len() == 4
        && owner.len() == 64
        && owner.starts_with(bucket)
        && owner.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn existing_paths_match(left: &Path, right: &Path) -> Result<bool> {
    Ok(dunce::canonicalize(left)? == dunce::canonicalize(right)?)
}
