use crate::ChangeFile;
use crate::change_file;
use ash_git::GitClient;
use ash_git::GitTreeId;
use sha2::Digest;
use sha2::Sha256;
use std::path::PathBuf;

/// Immutable endpoints selected by the Thread history owner, never by a client-supplied tree ID.
#[derive(Clone, Eq, Hash, PartialEq)]
pub struct CheckpointComparison {
    pub repository_id: String,
    pub git_directory: PathBuf,
    pub before: GitTreeId,
    pub after: GitTreeId,
}

/// Repository metadata and blobs share the same immutable comparison.
pub struct RepositoryChanges {
    pub comparison: CheckpointComparison,
    pub files: Vec<ChangeFile>,
}

/// Derived read result. History and captured objects remain the only durable owners.
pub struct CheckpointChanges {
    pub sequence: u64,
    pub revision: String,
    pub repositories: Vec<RepositoryChanges>,
}

/// Canonical comparison inputs and the revision clients can validate before opening Git objects.
#[derive(Eq, Hash, PartialEq)]
pub struct CheckpointComparisonSet {
    sequence: u64,
    revision: String,
    comparisons: Vec<CheckpointComparison>,
}

impl CheckpointComparisonSet {
    pub fn new(sequence: u64, mut comparisons: Vec<CheckpointComparison>) -> Self {
        comparisons.sort_by(|a, b| a.repository_id.cmp(&b.repository_id));
        // History sequence fences A-B-A navigation even when file contents are identical.
        let mut digest = Sha256::new();
        digest.update(sequence.to_le_bytes());
        for comparison in &comparisons {
            for value in [
                comparison.repository_id.as_str(),
                comparison.before.as_str(),
                comparison.after.as_str(),
            ] {
                digest.update((value.len() as u64).to_le_bytes());
                digest.update(value.as_bytes());
            }
        }
        Self {
            sequence,
            revision: format!("{:x}", digest.finalize()),
            comparisons,
        }
    }

    pub fn revision(&self) -> &str {
        &self.revision
    }

    /// Compares complete repository snapshots so Git nets repeated edits, renames and reversals.
    pub async fn summarize(&self) -> Result<CheckpointChanges, ash_git::GitError> {
        let git = GitClient::system();
        let mut repositories = Vec::with_capacity(self.comparisons.len());
        for comparison in &self.comparisons {
            let files = git
                .diff_trees_at_git_dir(
                    &comparison.git_directory,
                    &comparison.before,
                    &comparison.after,
                )
                .await?
                .into_iter()
                .map(change_file)
                .collect();
            repositories.push(RepositoryChanges {
                comparison: comparison.clone(),
                files,
            });
        }
        Ok(CheckpointChanges {
            sequence: self.sequence,
            revision: self.revision.clone(),
            repositories,
        })
    }
}
