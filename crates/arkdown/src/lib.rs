//! Arkdown owns document source and editing semantics. Hosts own views and IO.
//!
//! Public edit coordinates use UTF-16 code units. Parser source ranges additionally
//! expose UTF-8 byte offsets. A Markdown source range is not a rendered DOM range:
//! escaping, entities and hidden syntax still require host-side selection mapping.

mod document;
mod incremental;
mod markdown;
mod operations;
mod table;
mod table_cell;

#[cfg(any(test, all(feature = "wasm", target_arch = "wasm32")))]
mod embedded_editor;
#[cfg(all(feature = "wasm", target_arch = "wasm32"))]
mod wasm;

pub use ash_collab_text::ByteRange;
pub use ash_collab_text::Change;
pub use ash_collab_text::ChangeKind;
pub use ash_collab_text::Error;
pub use ash_collab_text::MAX_SOURCE_BYTES;
pub use ash_collab_text::SourceIndex;
pub use ash_collab_text::SourceSpan;
pub use ash_collab_text::TextEdit;
pub use ash_collab_text::Transaction;
pub use ash_collab_text::Utf16Range;
use ash_collab_text::check_source_size;
pub use document::Document;
pub use document::Snapshot;
pub use markdown::ColumnAlignment;
pub use markdown::Node;
pub use markdown::NodeKind;
pub use markdown::TextColor;
pub use markdown::parse;
pub use markdown::render_html;
pub use operations::IndentDirection;
pub use operations::ListKind;
pub use operations::Operation;
pub use operations::operation_edits;
pub use table::SortDirection;
pub use table::TableAction;
pub use table::TableCellLayout;
pub use table::TableColor;
pub use table::TableLayout;
pub use table_cell::CellBlock;

#[cfg(test)]
mod tests;
