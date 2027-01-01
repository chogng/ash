//! Native execution of a saved canvas. The desktop mount owns publication.
//! A document can only stage immutable files until its lease, binding and
//! expected manifest revision have all been checked by that owner.
mod archive;
mod disk;
mod package;
mod render;
mod systems;
mod view;
pub use systems::validate_library;

#[cfg(test)]
mod tests;

use ash_canvas::store::Store;
use serde_json::Value;
use serde_json::json;
use sha2::Digest;
use sha2::Sha256;
use thiserror::Error;

pub use archive::Source;
pub use disk::{Mount, Staging};
pub use package::Plan;
pub use view::Inspection;

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Error)]
pub enum Error {
    #[error("Invalid or incomplete canvas package")]
    Invalid,
    #[error("The canvas is not saved or has been removed")]
    Unavailable,
    #[error("The canvas changed. Read it again before editing")]
    Conflict,
    #[error("The artifact content exceeds the tool size limit")]
    TooLarge,
    #[error("The requested canvas layer is unavailable")]
    MissingLayer,
    #[error("Invalid or missing canvas media")]
    Media,
    #[error("Unable to render the canvas")]
    Render,
    #[error("The native canvas operation was cancelled")]
    Cancelled,
    #[error("Canvas storage operation failed")]
    Storage(#[from] std::io::Error),
    #[error(transparent)]
    Transaction(#[from] ash_canvas::Error),
}

impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        Self::Invalid
    }
}

pub fn digest(bytes: impl AsRef<[u8]>) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn valid_digest(key: &str) -> bool {
    key.len() == 64
        && key
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn valid_id(key: &str) -> bool {
    key.len() == 36 && uuid::Uuid::try_parse(key).is_ok()
}

fn valid_kind(kind: &str) -> bool {
    matches!(kind, "design" | "slides" | "whiteboard" | "motion")
}

/// One validated, fully resident document. Store versions stay local to a
/// transaction. Tool revisions use the exact same UTF-8 bytes as the editor.
pub struct Document {
    store: Store<()>,
    resource: String,
    kind: String,
    name: String,
    previous: Option<package::Directory>,
    disk_revision: String,
}

impl Document {
    pub fn revision(&self) -> String {
        digest(json!([self.resource, null, self.store.serialized()]).to_string())
    }

    pub fn disk_revision(&self) -> &str {
        &self.disk_revision
    }

    pub fn content(&self) -> String {
        self.store.serialized()
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn check_revision(&self, revision: &str) -> Result<()> {
        if revision != self.revision() {
            return Err(Error::Conflict);
        }
        Ok(())
    }

    /// Only host-authorized images and publications can be supplied here.
    pub fn edit(
        &mut self,
        revision: &str,
        edits: &Value,
        images: &Value,
        resources: Option<Value>,
    ) -> Result<bool> {
        self.check_revision(revision)?;
        let base = self.store.version();
        let file = self.store.resolve_tools(
            &base,
            &self.kind,
            &edits.to_string(),
            &images.to_string(),
            resources,
            &mut render::measure,
        )?;
        let next = self.store.prepare_manifest(&base, file, ())?;
        Ok(self.store.commit(next, None)?)
    }

    pub fn plan(&self) -> Result<Plan> {
        package::encode(
            &self.store.checkpoint(),
            &self.kind,
            &self.name,
            self.previous.as_ref(),
        )
    }
}
