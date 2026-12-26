use crate::JobError;
use crate::Match;
use crate::Owner;
use crate::Page;
use crate::Query;
use crate::Search;
use ash_async_utils::CancellationSource;
use ash_file_access::Authorization;
use ash_file_access::Dir;
use ash_file_access::Permission;
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::Condvar;
use std::sync::Mutex;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::Ordering;
use std::thread;
use std::time::Duration;
use std::time::Instant;

const MAX_ACTIVE_SEARCHES: usize = 32;
const SEARCH_RETENTION: Duration = Duration::from_secs(300);

/// Runs bounded background content searches rooted at one dir.
///
/// The caller supplies a [`Owner`] for each operation. A job can only be read or cancelled
/// by the owner that started it, while the host remains free to map that identity to a connection,
/// session, or other caller boundary.
pub struct Jobs {
    dir: Dir,
    authorization: Option<Authorization>,
    search: Arc<dyn Search>,
    next_search_id: AtomicU64,
    jobs: Arc<JobStore>,
}

impl Jobs {
    /// Creates a search service with a host-selected directory and shared search capability.
    pub fn new(dir: Dir, search: Arc<dyn Search>) -> Self {
        Self {
            dir,
            authorization: None,
            search,
            next_search_id: AtomicU64::new(1),
            jobs: Arc::default(),
        }
    }

    /// Creates a search service whose running jobs stop when the host revokes the dir.
    pub fn new_authorized(dir: Authorization, search: Arc<dyn Search>) -> Result<Self, JobError> {
        dir.ensure_active().map_err(|_| JobError::Unavailable)?;
        if dir.permission() != Permission::SearchFiles {
            return Err(JobError::InvalidInput);
        }
        Ok(Self {
            dir: dir.dir().clone(),
            authorization: Some(dir),
            search,
            next_search_id: AtomicU64::new(1),
            jobs: Arc::default(),
        })
    }

    /// Starts a query and returns its opaque search ID.
    pub fn start(&self, owner: Owner, query: Query) -> Result<String, JobError> {
        crate::service::validate(&query).map_err(|_| JobError::InvalidInput)?;
        let authorization = self.authorization.clone();
        if authorization
            .as_ref()
            .is_some_and(|dir| dir.ensure_active().is_err())
        {
            return Err(JobError::Unavailable);
        }
        let mut jobs = self.jobs.entries.lock().map_err(|_| JobError::Busy)?;
        jobs.cleanup();
        if jobs.items.len() >= MAX_ACTIVE_SEARCHES {
            return Err(JobError::Busy);
        }

        let search_id = format!(
            "search-{:x}",
            self.next_search_id.fetch_add(1, Ordering::Relaxed)
        );
        let cancellation = CancellationSource::new();
        let state = Arc::new(Mutex::new(JobState::default()));
        jobs.items.insert(
            search_id.clone(),
            Job {
                owner,
                cancellation: cancellation.clone(),
                state: state.clone(),
                expires_at: Instant::now() + SEARCH_RETENTION,
            },
        );
        let dir = self.dir.clone();
        let search = Arc::clone(&self.search);
        let store = Arc::clone(&self.jobs);
        thread::spawn(move || {
            run_search(dir, authorization, search, query, cancellation, state);
            store.expire_completed();
        });
        Ok(search_id)
    }

    /// Reads at most `max_matches` entries after `after_match` for one owner-bound job.
    pub fn read(
        &self,
        owner: Owner,
        search_id: &str,
        after_match: usize,
        max_matches: usize,
    ) -> Result<Page, JobError> {
        if self
            .authorization
            .as_ref()
            .is_some_and(|a| a.ensure_active().is_err())
        {
            return Err(JobError::Unavailable);
        }
        if max_matches == 0 || max_matches > 200 {
            return Err(JobError::InvalidInput);
        }
        let mut jobs = self.jobs.entries.lock().map_err(|_| JobError::Busy)?;
        jobs.cleanup();
        let job = jobs.items.get(search_id).ok_or(JobError::NotFound)?;
        if job.owner != owner {
            return Err(JobError::NotOwner);
        }
        let state = job.state.lock().map_err(|_| JobError::Busy)?;
        if after_match > state.matches.len() {
            return Err(JobError::InvalidInput);
        }
        let end = after_match
            .saturating_add(max_matches)
            .min(state.matches.len());
        Ok(Page {
            matches: state.matches[after_match..end].to_vec(),
            next_match: end,
            completed: state.completed && end == state.matches.len(),
            limit_hit: state.limit_hit,
            error: state.error.clone(),
            freshness: state.freshness,
            index_stats: state.index_stats.clone(),
        })
    }

    /// Cancels and releases one owner-bound job.
    pub fn cancel(&self, owner: Owner, search_id: &str) -> Result<(), JobError> {
        let mut jobs = self.jobs.entries.lock().map_err(|_| JobError::Busy)?;
        jobs.cleanup();
        let job = jobs.items.get(search_id).ok_or(JobError::NotFound)?;
        if job.owner != owner {
            return Err(JobError::NotOwner);
        }
        let job = jobs
            .items
            .remove(search_id)
            .expect("search job existed immediately before removal");
        job.cancellation.cancel();
        self.jobs.changed.notify_one();
        Ok(())
    }

    /// Cancels and releases every active job, for example when its dir is retired.
    pub fn cancel_all(&self) {
        let Ok(mut jobs) = self.jobs.entries.lock() else {
            return;
        };
        for (_, job) in jobs.items.drain() {
            job.cancellation.cancel();
        }
        self.jobs.changed.notify_one();
    }
}

#[derive(Default)]
struct JobStore {
    entries: Mutex<Entries>,
    changed: Condvar,
}

#[derive(Default)]
struct Entries {
    items: HashMap<String, Job>,
    waiting: bool,
}

impl Entries {
    fn cleanup(&mut self) -> Option<Instant> {
        let now = Instant::now();
        let mut next = None;
        self.items.retain(|_, job| {
            if job.state.lock().is_ok_and(|state| !state.completed) {
                return true;
            }
            let deadline = job.expires_at;
            if deadline <= now {
                return false;
            }
            next = Some(deadline.min(next.unwrap_or(deadline)));
            true
        });
        next
    }
}

impl JobStore {
    // Reuse one finished supervisor until the last retained result expires.
    // The wait holds only the job table. run_search has released the engine and grant.
    fn expire_completed(&self) {
        let mut entries = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        if entries.waiting {
            // A newly completed job may expire earlier than the current deadline.
            self.changed.notify_one();
            return;
        }
        entries.waiting = true;
        while let Some(deadline) = entries.cleanup() {
            let delay = deadline.saturating_duration_since(Instant::now());
            entries = self
                .changed
                .wait_timeout(entries, delay)
                .unwrap_or_else(|e| e.into_inner())
                .0;
        }
        entries.waiting = false;
    }
}

struct Job {
    owner: Owner,
    cancellation: CancellationSource,
    state: Arc<Mutex<JobState>>,
    expires_at: Instant,
}

#[derive(Default)]
struct JobState {
    matches: Vec<Match>,
    completed: bool,
    limit_hit: bool,
    error: Option<String>,
    freshness: Option<crate::Freshness>,
    index_stats: Option<crate::IndexStats>,
}

impl Drop for Jobs {
    fn drop(&mut self) {
        self.cancel_all();
    }
}
fn run_search(
    dir: Dir,
    authorization: Option<Authorization>,
    search: Arc<dyn Search>,
    query: Query,
    cancellation: CancellationSource,
    state: Arc<Mutex<JobState>>,
) {
    let token = cancellation.token();
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    let progress = Arc::clone(&state);
    let worker = thread::spawn(move || {
        let batch_token = token.clone();
        let publish = Box::new(move |batch: Vec<Match>| {
            batch_token
                .check()
                .map_err(|signal| crate::Error::Cancelled(signal.reason().to_string()))?;
            let mut state = progress
                .lock()
                .map_err(|_| crate::Error::Failed("search job unavailable".into()))?;
            state.matches.extend(batch);
            Ok(())
        });
        let _ = sender.send(search.search_stream(&dir, &query, &token, publish));
    });
    let result = loop {
        if authorization
            .as_ref()
            .is_some_and(|a| a.ensure_active().is_err())
        {
            cancellation.cancel();
        }
        match receiver.recv_timeout(Duration::from_millis(10)) {
            Ok(result) => break result,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(_) => break Err(crate::Error::Failed("grep worker stopped".into())),
        }
    };
    let _ = worker.join();
    let result = if authorization
        .as_ref()
        .is_some_and(|a| a.ensure_active().is_err())
    {
        Err(crate::Error::Cancelled(
            "directory authorization was revoked".into(),
        ))
    } else {
        result
    };
    if let Ok(mut state) = state.lock() {
        match result {
            Ok(result) => {
                state.matches.extend(result.matches);
                state.limit_hit = result.limit_hit;
                state.freshness = Some(result.freshness);
                state.index_stats = result.index_stats;
            }
            Err(error) => state.error = Some(error.to_string()),
        }
        state.completed = true;
    }
}

#[cfg(test)]
#[path = "jobs_tests.rs"]
mod tests;
