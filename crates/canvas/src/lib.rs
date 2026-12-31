//! Ash canvas document transactions shared by native callers and browser working copies.

pub mod bindings;
pub mod components;
pub mod layout;
pub mod motion;
pub mod prototype;
pub mod scene;
pub mod store;

#[cfg(all(target_arch = "wasm32", feature = "wasm"))]
mod wasm;

use thiserror::Error;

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
}
