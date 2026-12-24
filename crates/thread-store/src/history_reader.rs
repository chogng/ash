use crate::ThreadCatalogRecord;
use crate::ThreadEventPage;
use crate::ThreadStore;
use crate::ThreadStoreError;
use ash_history::HistoryPrefix;
use ash_history::StoredEvent;
use ash_protocol::HistoryPrefixRef;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;

/// Read-only access to the canonical history, including retained immutable prefixes.
/// Consumers cannot mutate business state through this port or own a competing history copy.
#[async_trait::async_trait]
pub trait ThreadHistoryReader: Send + Sync {
    async fn session_catalog(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<ThreadCatalogRecord>, ThreadStoreError>;
    async fn load(&self, thread_id: &ThreadId) -> Result<Vec<StoredEvent>, ThreadStoreError>;
    async fn load_range(
        &self,
        thread_id: &ThreadId,
        after: u64,
        limit: usize,
    ) -> Result<ThreadEventPage, ThreadStoreError>;
    async fn load_history_prefix(
        &self,
        prefix: &HistoryPrefixRef,
    ) -> Result<HistoryPrefix, ThreadStoreError>;
}

#[async_trait::async_trait]
impl<T: ThreadStore + Send + Sync + ?Sized> ThreadHistoryReader for T {
    async fn session_catalog(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<ThreadCatalogRecord>, ThreadStoreError> {
        ThreadStore::session_catalog(self, session_id).await
    }
    async fn load(&self, thread_id: &ThreadId) -> Result<Vec<StoredEvent>, ThreadStoreError> {
        ThreadStore::load(self, thread_id).await
    }
    async fn load_range(
        &self,
        thread_id: &ThreadId,
        after: u64,
        limit: usize,
    ) -> Result<ThreadEventPage, ThreadStoreError> {
        ThreadStore::load_range(self, thread_id, after, limit).await
    }
    async fn load_history_prefix(
        &self,
        prefix: &HistoryPrefixRef,
    ) -> Result<HistoryPrefix, ThreadStoreError> {
        ThreadStore::load_history_prefix(self, prefix).await
    }
}
