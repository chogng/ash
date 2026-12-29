use crate::LocalStateError;
use crate::lease::LeaseDirectory;
use ash_attachments::Attachments;
use ash_core::ThreadController;
use ash_core::ThreadStore;
use ash_state::SqliteThreadStore;
use ash_state::SqliteUsageStore;
use ash_state::StateRuntime;
use attachment_store::FileAttachmentStore;
use core_api::WriterLease;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// Opens and recovers local authoritative Thread state under one profile root.
///
/// A repository provides the typed store ports needed by consumers that must inspect durable
/// history. New controllers must be obtained through [`Self::recover_threads`] so resumable work
/// is restored before product services start while ordinary history stays lazy.
pub struct LocalStateRepository {
    database_path: PathBuf,
    thread_store: Arc<SqliteThreadStore>,
    usage_store: Arc<SqliteUsageStore>,
    writer_lease: Arc<LeaseDirectory>,
    attachments: Arc<Attachments>,
}

impl LocalStateRepository {
    pub async fn open(state: &StateRuntime) -> Result<Self, LocalStateError> {
        let thread_store = Arc::new(SqliteThreadStore::open(state.database_path()).await?);
        Self::open_with_thread_store(state, thread_store).await
    }

    /// Opens the repository reusing an already-opened [`SqliteThreadStore`] on the same database.
    pub async fn open_with_thread_store(
        state: &StateRuntime,
        thread_store: Arc<SqliteThreadStore>,
    ) -> Result<Self, LocalStateError> {
        let root = state.profile_root();
        let database_path = state.database_path().to_path_buf();
        let image_store = FileAttachmentStore::open(root.join("attachments"))
            .map_err(|error| core_api::CoreError::Journal(error.to_string()))?;
        Ok(Self {
            thread_store,
            usage_store: Arc::new(
                SqliteUsageStore::open(&database_path)
                    .await
                    .map_err(|error| core_api::CoreError::Journal(error.to_string()))?,
            ),
            writer_lease: Arc::new(LeaseDirectory::open(state.writer_leases_root())?),
            attachments: Arc::new(Attachments::new(Arc::new(image_store))),
            database_path,
        })
    }

    /// Returns the shared SQLite database used by the repository's local authorities.
    pub fn database_path(&self) -> &Path {
        &self.database_path
    }

    /// Returns the read/write Thread history port for this repository.
    pub fn thread_store(&self) -> Arc<SqliteThreadStore> {
        self.thread_store.clone()
    }

    /// Recovers the Core Thread authority from this repository's durable history.
    pub async fn recover_threads(&self) -> Result<Arc<ThreadController>, LocalStateError> {
        self.recover_threads_with_attachments(Arc::clone(&self.attachments))
            .await
    }

    /// Opens Thread state, upgrades missing catalog rows, and recovers only resumable work.
    pub async fn recover_threads_with_attachments(
        &self,
        attachments: Arc<Attachments>,
    ) -> Result<Arc<ThreadController>, LocalStateError> {
        self.recover_threads_with_attachments_and_diagnostics(attachments, None)
            .await
    }

    /// Recovers history with the composition root's optional local diagnostic owner.
    pub async fn recover_threads_with_attachments_and_diagnostics(
        &self,
        attachments: Arc<Attachments>,
        diagnostics: Option<Arc<dyn core_api::ExecutionDiagnostics>>,
    ) -> Result<Arc<ThreadController>, LocalStateError> {
        let thread_store: Arc<dyn ThreadStore> = self.thread_store.clone();
        let thread_lease: Arc<dyn WriterLease<ash_protocol::ThreadId>> = self.writer_lease.clone();
        let mut threads = ThreadController::with_stores(
            thread_store,
            self.usage_store.clone(),
            Some(thread_lease),
            attachments,
        );
        if let Some(diagnostics) = diagnostics {
            threads = threads.with_diagnostics(diagnostics);
        }
        let threads = Arc::new(threads);
        let mut recovered = BTreeSet::new();
        for thread_id in self.thread_store.missing_catalog_thread_ids().await? {
            threads.recover_thread(&thread_id).await?;
            let record = threads.thread_catalog_record(&thread_id).await?;
            self.thread_store.backfill_catalog(&record).await?;
            recovered.insert(thread_id);
        }
        for thread_id in self.thread_store.startup_recovery_thread_ids().await? {
            if recovered.insert(thread_id.clone()) {
                threads.recover_thread(&thread_id).await?;
            }
        }

        Ok(threads)
    }
}
