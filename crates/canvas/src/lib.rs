//! Ash canvas document transactions shared by native callers and browser working copies.

mod codec;
mod edit;
mod model;
pub mod scene;
pub mod store;

#[cfg(test)]
mod tests;
#[cfg(all(target_arch = "wasm32", feature = "wasm"))]
mod wasm;

use std::sync::Arc;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;

use thiserror::Error;

pub use edit::Bounds;
pub use edit::Edit;
pub use edit::EditError;
pub use edit::Fields;
pub use edit::NewShape;
pub use model::Id;
use model::Manifest;
use model::Parents;
pub use model::Shape;
pub use model::ShapeKind;

#[derive(Debug, Eq, Error, PartialEq)]
pub enum Error {
    #[error(transparent)]
    Tool(#[from] store::ToolError),
    #[error("invalidId")]
    InvalidId,
    #[error("invalidDocument")]
    InvalidDocument,
    #[error("invalidOwnership")]
    InvalidOwnership,
    #[error("staleVersion")]
    StaleVersion,
    #[error("invalidBatch")]
    InvalidBatch,
    #[error("edit[{index}].{reason}")]
    InvalidEdit { index: usize, reason: EditError },
}

#[derive(Clone)]
struct Snapshot {
    manifest: Manifest,
    parents: Arc<Parents>,
}

/// One committed root per working copy. Views retain a version, never a mutable shape.
pub struct Document {
    current: Snapshot,
    undo: Vec<Snapshot>,
    redo: Vec<Snapshot>,
    epoch: usize,
    revision: u64,
}

impl Document {
    pub fn open(input: &str) -> Result<Self, Error> {
        static NEXT_EPOCH: AtomicUsize = AtomicUsize::new(1);
        let mut manifest: Manifest =
            serde_json::from_str(input).map_err(|_| Error::InvalidDocument)?;
        let parents = Arc::new(manifest.validate()?);
        Ok(Self {
            current: Snapshot { manifest, parents },
            undo: Vec::new(),
            redo: Vec::new(),
            epoch: NEXT_EPOCH.fetch_add(1, Ordering::Relaxed),
            revision: 0,
        })
    }

    /// Opaque within this runtime. A reopen, undo or redo invalidates earlier bases.
    pub fn version(&self) -> String {
        format!(
            "{}:{}:{}",
            self.current.manifest.document_id.as_str(),
            self.epoch,
            self.revision
        )
    }

    pub fn serialized(&self) -> String {
        codec::encode(&self.current.manifest)
    }

    pub fn shape(&self, id: &Id) -> Option<&Shape> {
        self.current
            .manifest
            .composition()
            .objects
            .get(id)
            .map(AsRef::as_ref)
    }

    pub fn can_undo(&self) -> bool {
        !self.undo.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }

    fn check(&self, base: &str) -> Result<(), Error> {
        if base != self.version() {
            return Err(Error::StaleVersion);
        }
        Ok(())
    }

    /// Validate and publish a batch once. An unchanged draft retains the redo branch.
    pub fn apply(
        &mut self,
        base: &str,
        edits: impl IntoIterator<Item = Edit>,
    ) -> Result<bool, Error> {
        self.check(base)?;
        let mut draft = self.current.clone();
        for (index, edit) in edits.into_iter().enumerate() {
            draft
                .manifest
                .composition_mut()
                .apply(&mut draft.parents, edit)
                .map_err(|reason| Error::InvalidEdit { index, reason })?;
        }
        if draft.manifest == self.current.manifest {
            return Ok(false);
        }
        self.undo.push(std::mem::replace(&mut self.current, draft));
        self.redo.clear();
        self.revision += 1;
        Ok(true)
    }

    /// Decode the basic add, update and remove vocabulary accepted by the artifact host.
    pub fn apply_json(&mut self, base: &str, input: &str) -> Result<bool, Error> {
        self.check(base)?;
        let batch: Vec<&serde_json::value::RawValue> =
            serde_json::from_str(input).map_err(|_| Error::InvalidBatch)?;
        let edits = batch
            .into_iter()
            .enumerate()
            .map(|(index, item)| {
                serde_json::from_str(item.get()).map_err(|_| Error::InvalidEdit {
                    index,
                    reason: EditError::UnsupportedEdit,
                })
            })
            .collect::<Result<Vec<Edit>, Error>>()?;
        self.apply(base, edits)
    }

    pub fn undo(&mut self, base: &str) -> Result<bool, Error> {
        self.check(base)?;
        let Some(previous) = self.undo.pop() else {
            return Ok(false);
        };
        self.redo
            .push(std::mem::replace(&mut self.current, previous));
        self.revision += 1;
        Ok(true)
    }

    pub fn redo(&mut self, base: &str) -> Result<bool, Error> {
        self.check(base)?;
        let Some(next) = self.redo.pop() else {
            return Ok(false);
        };
        self.undo.push(std::mem::replace(&mut self.current, next));
        self.revision += 1;
        Ok(true)
    }
}
