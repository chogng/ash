//! Directory-confined filesystem primitives shared by clients and tools.

mod elevated;
mod error;
mod exact_file;
mod find_up;
mod imports;
mod local;
mod path_case_sensitivity;
mod removal;
mod service;
mod system_clipboard;
mod text_document;
mod text_encoding;
mod text_file;
mod types;

pub use elevated::ELEVATED_FILE_WRITE_ARGUMENT;
pub use elevated::run_elevated_file_helper;
pub use error::FileSystemError;
pub use exact_file::ExactFileSystem;
pub use find_up::find_nearest_ancestor_with_markers_async;
pub use find_up::{FindUpErrorPolicy, find_nearest_ancestor_with_markers};
pub use imports::FileImportError;
pub use imports::FileImports;
pub use imports::MAX_FILE_IMPORT_CHUNK_BYTES;
pub use imports::MAX_FILE_TRANSFER_BYTES;
pub use imports::StagedFileImport;
pub use local::FileReadSnapshot;
pub use local::LocalFileSystem;
pub use local::SystemFileTransferOperation;
pub use local::TextPage;
pub use local::TextPageCursor;
pub use local::TextPageEnd;
pub use local::TextPageRequest;
pub use local::commit_file_mutations;
pub use service::FileDeleteOutcome;
pub use service::FileSystem;
pub use service::FileSystemFuture;
pub use text_document::DocumentFuture;
pub use text_document::{
    AuthorizedTextDocuments, FileTextDocuments, TextDocumentChange, TextDocumentContent,
    TextDocumentEditor, TextDocumentError, TextDocumentSnapshot,
};
pub use text_file::TextFileFormat;
pub use types::FileMutation;
pub use types::FileMutationError;
pub use types::FileWriteMode;
pub use types::PathCaseSensitivity;
pub use types::PathCaseSensitivityScope;
pub use types::file_revision;
pub use types::{
    DirectoryEntry, ExistingTargetBehavior, FileContent, FileDeleteMode, FileMetadata, FileType,
    FileWriteCondition, MissingTargetBehavior,
};

pub use text_encoding::DecodedText;
pub use text_encoding::TextDecodingOptions;
pub use text_encoding::TextEncodingError;
pub use text_encoding::decode_text;
pub use text_encoding::decode_text_with_options;
pub use text_encoding::encode_text;

pub use removal::FileRemoval;
pub use removal::FileRemovalMode;
pub use removal::remove_reviewed_files;
pub use removal::review_file_removals;
