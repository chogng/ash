//! Incremental fuzzy directory-file search.

mod concurrency;
mod discovery;
mod ranking;

use ash_async_utils::CancellationToken;
use concurrency::WalkWorkers;
use ignore::WalkBuilder;
use nucleo::Config;
use nucleo::Injector;
use nucleo::Matcher;
use nucleo::Nucleo;
use nucleo::Utf32String;
use nucleo::pattern::CaseMatching;
use nucleo::pattern::Normalization;
use std::fmt;
use std::num::NonZeroUsize;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::sync::mpsc::Receiver;
use std::sync::mpsc::RecvTimeoutError;
use std::sync::mpsc::Sender;
use std::thread;
use std::time::Duration;
use std::time::Instant;

const MATCH_TICK: Duration = Duration::from_millis(10);

pub use ranking::PathMatch;

struct PathCandidate {
    // Nucleo's ASCII column is lossless. Its Unicode column drops combining characters.
    original: Option<Box<str>>,
    is_directory: bool,
}

/// An incremental snapshot produced for the most recently processed query.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct PathSearchSnapshot {
    /// Monotonic identity assigned when the search handle receives a query update.
    pub query_revision: u64,
    /// Query text used to produce this snapshot.
    pub query: String,
    /// Highest-scoring matches, bounded by [`PathSearchOptions`].
    pub matches: Vec<PathMatch>,
    /// Directory matches from an opt-in incremental search.
    pub directory_matches: Vec<PathMatch>,
    /// Number of candidates matching the query before the result limit.
    pub total_match_count: usize,
    /// Number of ordinary UTF-8 file paths injected by the walker.
    pub scanned_file_count: usize,
    /// Whether the directory walker has finished.
    pub scan_complete: bool,
    /// Whether both walking and matching are idle for this query revision.
    pub search_complete: bool,
}

/// Result and worker settings for an incremental path-search operation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PathSearchOptions {
    result_limit: NonZeroUsize,
    worker_threads: Option<NonZeroUsize>,
    include_directories: bool,
}

impl PathSearchOptions {
    /// Includes directory candidates in incremental snapshots.
    pub fn with_directories(mut self) -> Self {
        self.include_directories = true;
        self
    }

    /// Sets the maximum number of matches included in each snapshot.
    pub fn with_result_limit(mut self, result_limit: NonZeroUsize) -> Self {
        self.result_limit = result_limit;
        self
    }

    /// Sets both the directory-walker and Nucleo worker counts.
    pub fn with_worker_threads(mut self, worker_threads: NonZeroUsize) -> Self {
        self.worker_threads = Some(worker_threads);
        self
    }
}

impl Default for PathSearchOptions {
    fn default() -> Self {
        Self {
            result_limit: NonZeroUsize::new(50).expect("50 is non-zero"),
            worker_threads: None,
            include_directories: false,
        }
    }
}

/// Handle owning one background file walker and one incremental Nucleo matcher.
///
/// Callers keep the returned snapshot receiver, call [`Self::update_query`] as
/// the editable token changes, and drop the handle to stop both workers.
pub struct PathSearchHandle {
    inner: Arc<SearchInner>,
}

impl fmt::Debug for PathSearchHandle {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("PathSearchHandle")
            .field("root", &self.inner.root)
            .finish_non_exhaustive()
    }
}

/// Public current-disk path queries and incremental search handles.
#[derive(Debug, Default)]
pub struct Service;

/// Path constraints applied to discovery before candidates are scored or limited.
#[derive(Default)]
pub struct PathFilters {
    pub include_patterns: Vec<String>,
    pub exclude_patterns: Vec<String>,
}

impl Service {
    /// Discovers and ranks current disk paths within the caller's authorization lifetime.
    pub fn fuzzy(
        &self,
        root: PathBuf,
        query: &str,
        max_results: usize,
        cancellation: &CancellationToken,
    ) -> Result<PathSearchSnapshot, Error> {
        self.fuzzy_filtered(
            root,
            query,
            max_results,
            &PathFilters::default(),
            cancellation,
        )
    }

    /// Searches the complete eligible path set, retaining only the best bounded matches.
    pub fn fuzzy_filtered(
        &self,
        root: PathBuf,
        query: &str,
        max_results: usize,
        filters: &PathFilters,
        cancellation: &CancellationToken,
    ) -> Result<PathSearchSnapshot, Error> {
        if query.len() > 1024 || query.contains('\0') || !(1..=5000).contains(&max_results) {
            return Err(Error::InvalidInput(
                "invalid fuzzy file query or limit".into(),
            ));
        }
        let deadline = Instant::now() + Duration::from_secs(30);
        let check = || {
            cancellation
                .check()
                .map_err(|reason| Error::Cancelled(reason.reason().to_string()))?;
            if Instant::now() >= deadline {
                return Err(Error::Failed("file search exceeded 30 seconds".into()));
            }
            Ok(())
        };
        check()?;
        if !root
            .metadata()
            .map_err(|error| Error::Failed(error.to_string()))?
            .is_dir()
        {
            return Err(Error::Failed("path-search root must be a directory".into()));
        }
        let walker_cancellation = cancellation.clone();
        let mut builder = path_walker(&root, 1);
        builder.overrides(glob::path_overrides(
            &root,
            &filters.include_patterns,
            &filters.exclude_patterns,
        )?);
        // Observe cancellation on ignored entries too, before a filtered iterator can advance.
        builder.filter_entry(move |entry| {
            !walker_cancellation.is_cancelled()
                && Instant::now() < deadline
                && admitted_entry(entry)
        });
        let paths = builder.build().filter_map(|entry| {
            let entry = entry.ok()?;
            if !entry.file_type().is_some_and(|kind| kind.is_file()) {
                return None;
            }
            let relative = entry.path().strip_prefix(&root).ok()?;
            Some(Ok(relative.to_str()?.to_owned()))
        });
        let ranked = ranking::rank(paths, query, max_results, check)?;
        Ok(PathSearchSnapshot {
            query: query.to_owned(),
            matches: ranked.matches,
            total_match_count: ranked.total_match_count,
            scanned_file_count: ranked.scanned_file_count,
            scan_complete: true,
            search_complete: true,
            ..PathSearchSnapshot::default()
        })
    }

    /// Starts a background path search rooted at an existing directory.
    pub fn start(
        &self,
        root: PathBuf,
        options: PathSearchOptions,
    ) -> std::io::Result<(PathSearchHandle, Receiver<PathSearchSnapshot>)> {
        if !root.metadata()?.is_dir() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "path-search root must be a directory",
            ));
        }

        let (work_tx, work_rx) = mpsc::channel();
        let (snapshot_tx, snapshot_rx) = mpsc::channel();
        let inner = Arc::new(SearchInner {
            root,
            result_limit: options.result_limit.get(),
            worker_threads: options.worker_threads.map(NonZeroUsize::get),
            include_directories: options.include_directories,
            shutdown: AtomicBool::new(false),
            next_query_revision: AtomicU64::new(0),
            scanned_file_count: AtomicUsize::new(0),
            notification_pending: AtomicBool::new(false),
            work_tx,
        });
        let notifier = Arc::clone(&inner);
        let notify = Arc::new(move || {
            if !notifier.notification_pending.swap(true, Ordering::AcqRel) {
                let _ = notifier.work_tx.send(WorkSignal::NucleoChanged);
            }
        });
        let mut nucleo = Nucleo::new(
            Config::DEFAULT.match_paths(),
            notify,
            Some(inner.worker_threads.unwrap_or(1)),
            1,
        );
        // TopMatches owns both scoring order and path tie-breaking.
        nucleo.sort_results(false);
        let injector = nucleo.injector();

        let matcher_inner = Arc::clone(&inner);
        thread::spawn(move || matcher_worker(matcher_inner, work_rx, snapshot_tx, nucleo));
        let walker_inner = Arc::clone(&inner);
        thread::spawn(move || walker_worker(walker_inner, injector));

        Ok((PathSearchHandle { inner }, snapshot_rx))
    }
}

impl PathSearchHandle {
    /// Replaces the active fuzzy pattern without restarting the directory walk.
    ///
    /// The returned revision is copied into every snapshot produced for this
    /// update and lets consumers reject stale results even when query text is
    /// repeated.
    pub fn update_query(&self, query: &str) -> u64 {
        let query_revision = self
            .inner
            .next_query_revision
            .fetch_add(1, Ordering::Relaxed)
            .wrapping_add(1);
        let _ = self.inner.work_tx.send(WorkSignal::QueryChanged {
            query_revision,
            query: query.to_owned(),
        });
        query_revision
    }
}

impl Drop for PathSearchHandle {
    fn drop(&mut self) {
        // Workers retain the shared state until they observe shutdown; dropping a picker never blocks its UI.
        self.inner.shutdown.store(true, Ordering::Relaxed);
        let _ = self.inner.work_tx.send(WorkSignal::Shutdown);
    }
}

struct SearchInner {
    root: PathBuf,
    result_limit: usize,
    worker_threads: Option<usize>,
    include_directories: bool,
    shutdown: AtomicBool,
    next_query_revision: AtomicU64,
    scanned_file_count: AtomicUsize,
    notification_pending: AtomicBool,
    work_tx: Sender<WorkSignal>,
}

impl SearchInner {
    fn is_current(&self, revision: u64) -> bool {
        !self.shutdown.load(Ordering::Relaxed)
            && self.next_query_revision.load(Ordering::Relaxed) == revision
    }
}

enum WorkSignal {
    QueryChanged { query_revision: u64, query: String },
    NucleoChanged,
    WalkComplete,
    Shutdown,
}

fn admitted_entry(entry: &ignore::DirEntry) -> bool {
    entry.depth() == 0
        || !entry.file_type().is_some_and(|kind| kind.is_dir())
        || !entry
            .file_name()
            .to_str()
            .is_some_and(|name| discovery::EXCLUDED_DIRECTORIES.contains(&name))
}

fn path_walker(root: &Path, worker_threads: usize) -> WalkBuilder {
    let mut builder = WalkBuilder::new(root);
    builder
        .threads(worker_threads)
        .hidden(false)
        .follow_links(false)
        .require_git(false)
        .filter_entry(admitted_entry);
    builder
}

fn walker_worker(inner: Arc<SearchInner>, injector: Injector<PathCandidate>) {
    let workers;
    let count = match inner.worker_threads {
        Some(explicit) => explicit,
        None => {
            workers = WalkWorkers::acquire();
            workers.count()
        }
    };
    let builder = path_walker(&inner.root, count);
    let visit = |entry: Result<ignore::DirEntry, ignore::Error>| {
        if inner.shutdown.load(Ordering::Relaxed) {
            return ignore::WalkState::Quit;
        }
        let Ok(entry) = entry else {
            return ignore::WalkState::Continue;
        };
        let Some(kind) = entry.file_type() else {
            return ignore::WalkState::Continue;
        };
        let is_directory = kind.is_dir();
        if !kind.is_file() && !(inner.include_directories && is_directory && entry.depth() > 0) {
            return ignore::WalkState::Continue;
        }
        let Ok(relative) = entry.path().strip_prefix(&inner.root) else {
            return ignore::WalkState::Continue;
        };
        let Some(relative) = relative.to_str() else {
            return ignore::WalkState::Continue;
        };
        let relative = ranking::normalized_path(relative);
        let column = Utf32String::from(relative.as_ref());
        let original = matches!(column, Utf32String::Unicode(_))
            .then(|| relative.into_owned().into_boxed_str());
        injector.push(
            PathCandidate {
                original,
                is_directory,
            },
            |_, columns| {
                columns[0] = column;
            },
        );
        if !is_directory {
            inner.scanned_file_count.fetch_add(1, Ordering::Relaxed);
        }
        ignore::WalkState::Continue
    };
    if count == 1 {
        for entry in builder.build() {
            if visit(entry) == ignore::WalkState::Quit {
                break;
            }
        }
    } else {
        builder.build_parallel().run(|| Box::new(visit));
    }
    let _ = inner.work_tx.send(WorkSignal::WalkComplete);
}

fn matcher_worker(
    inner: Arc<SearchInner>,
    work_rx: Receiver<WorkSignal>,
    snapshot_tx: Sender<PathSearchSnapshot>,
    mut nucleo: Nucleo<PathCandidate>,
) {
    let config = Config::DEFAULT.match_paths();
    let mut indices_matcher = Matcher::new(config);
    let mut query_revision = 0;
    let mut query = String::new();
    let mut scan_complete = false;
    let mut tick_at: Option<Instant> = None;
    let mut next_preview = Instant::now();
    let mut force_snapshot = false;
    let mut completion_reported = false;

    loop {
        let signal = match tick_at {
            Some(deadline) => {
                work_rx.recv_timeout(deadline.saturating_duration_since(Instant::now()))
            }
            None => work_rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
        };
        match signal {
            Ok(WorkSignal::QueryChanged {
                query_revision: next_revision,
                query: next_query,
            }) => {
                // Concurrent callers can enqueue updates in a different order from revision allocation.
                if !inner.is_current(next_revision) {
                    continue;
                }
                let append = next_query.starts_with(&query);
                nucleo.pattern.reparse(
                    0,
                    &next_query,
                    CaseMatching::Ignore,
                    Normalization::Smart,
                    append,
                );
                query_revision = next_revision;
                query = next_query;
                force_snapshot = true;
                completion_reported = false;
            }
            Ok(WorkSignal::NucleoChanged) => {
                // Coalesce discoveries until the next preview. Input and completion bypass this wait.
                if !scan_complete && Instant::now() < next_preview {
                    tick_at = Some(next_preview);
                    continue;
                }
            }
            Ok(WorkSignal::WalkComplete) => {
                scan_complete = true;
                force_snapshot = true;
            }
            Ok(WorkSignal::Shutdown) | Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => {}
        }
        if inner.shutdown.load(Ordering::Relaxed) {
            break;
        }
        if !inner.is_current(query_revision) {
            tick_at = None;
            continue;
        }

        inner.notification_pending.store(false, Ordering::Release);
        let status = nucleo.tick(MATCH_TICK.as_millis() as u64);
        tick_at = status.running.then(|| Instant::now() + MATCH_TICK);
        let search_complete = scan_complete && !status.running;
        if status.changed || force_snapshot || (search_complete && !completion_reported) {
            let Some(snapshot) = build_snapshot(
                &inner,
                &nucleo,
                &mut indices_matcher,
                query_revision,
                &query,
                scan_complete,
                search_complete,
            ) else {
                continue;
            };
            // An empty query may yield directory-only previews before the first file is scored.
            if !snapshot.matches.is_empty()
                || (!query.is_empty() && snapshot.scanned_file_count > 0)
            {
                next_preview = Instant::now() + MATCH_TICK;
            }
            if inner.is_current(query_revision) && snapshot_tx.send(snapshot).is_err() {
                break;
            }
        }
        force_snapshot = false;
        completion_reported = search_complete;
    }
}

fn build_snapshot(
    inner: &SearchInner,
    nucleo: &Nucleo<PathCandidate>,
    indices_matcher: &mut Matcher,
    query_revision: u64,
    query: &str,
    scan_complete: bool,
    search_complete: bool,
) -> Option<PathSearchSnapshot> {
    let snapshot = nucleo.snapshot();
    let pattern = snapshot.pattern().column_pattern(0);
    // A tick can time out while Nucleo is still scoring the replacement
    // pattern. The last completed snapshot then belongs to the old query.
    if pattern.atoms != nucleo.pattern.column_pattern(0).atoms {
        return None;
    }
    let mut best = ranking::TopMatches::new(inner.result_limit);
    let mut directories = ranking::TopMatches::new(inner.result_limit);
    for matched in snapshot.matches() {
        if !inner.is_current(query_revision) {
            return None;
        }
        if let Some(item) = snapshot.get_item(matched.idx) {
            let list = if item.data.is_directory {
                &mut directories
            } else {
                &mut best
            };
            let path = match &item.matcher_columns[0] {
                Utf32String::Ascii(path) => path.as_ref(),
                Utf32String::Unicode(_) => item.data.original.as_deref().expect("original path"),
            };
            list.push(matched.score, Path::new(path));
        }
    }
    let check = || inner.is_current(query_revision).then_some(()).ok_or(());
    let matches = best.finish(pattern, indices_matcher, check).ok()?;
    let directory_matches = directories.finish(pattern, indices_matcher, check).ok()?;
    Some(PathSearchSnapshot {
        query_revision,
        query: query.to_owned(),
        matches,
        directory_matches,
        total_match_count: snapshot.matched_item_count() as usize,
        scanned_file_count: inner.scanned_file_count.load(Ordering::Relaxed),
        scan_complete,
        search_complete,
    })
}

#[cfg(test)]
#[path = "file_search_tests.rs"]
mod tests;

#[cfg(test)]
mod ranking_tests;

mod glob;
mod glob_match;
pub use glob::Error;
pub use glob::GlobCollector;
pub use glob::checked_scope;
pub use glob_match::GlobQuery;
pub use glob_match::GlobResult;
