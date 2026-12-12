//! Canonical containment, constrained relative paths, and atomic writes on the host filesystem.

mod canonical_root;
mod persistence;
mod relative;

pub use canonical_root::CanonicalContainmentError;
pub use canonical_root::CanonicalPathRoot;
pub use canonical_root::NoSymlinkPathError;
pub use canonical_root::NoSymlinkPathStatus;
pub use canonical_root::paths_match_after_normalization;
pub use persistence::ensure_file_atomically;
pub use persistence::write_atomically;
pub use relative::join_descendant;
pub use relative::strip_native_prefix;

#[cfg(test)]
#[path = "path_utils_tests.rs"]
mod tests;
