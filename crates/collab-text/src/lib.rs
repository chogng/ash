//! Shared UTF-16 transactions and Yrs replicas. Hosts choose the wire root and transport.

mod buffer;
mod error;
mod source;
mod transaction;

pub use buffer::Buffer;
pub use buffer::BufferAction;
pub use buffer::BufferSizes;
pub use error::Error;
pub use source::ByteRange;
pub use source::SourceIndex;
pub use source::SourceSpan;
pub use source::Utf16Range;
pub use transaction::Change;
pub use transaction::ChangeKind;
pub use transaction::PreparedEdit;
pub use transaction::TextEdit;
pub use transaction::Transaction;
pub use transaction::prepare_edits;

#[cfg(test)]
mod tests;

/// A bound on both native and browser input, checked before parsing or mutation.
pub const MAX_SOURCE_BYTES: usize = 16 * 1024 * 1024;

pub fn check_source_size(bytes: usize) -> Result<(), Error> {
    if bytes > MAX_SOURCE_BYTES {
        Err(Error::SourceTooLarge {
            bytes,
            limit: MAX_SOURCE_BYTES,
        })
    } else {
        Ok(())
    }
}
