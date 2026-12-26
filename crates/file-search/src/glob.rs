use crate::Service;
use ash_async_utils::CancellationToken;
use ash_file_access::Dir;
use ash_file_access::DirPathError;
use ignore::DirEntry;
use ignore::WalkBuilder;
use ignore::overrides::OverrideBuilder;
use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::fmt;
use std::path::Component;
use std::path::Path;
use std::path::PathBuf;
use std::sync::LazyLock;
use std::sync::Mutex;
use std::sync::mpsc;
use std::time::Duration;
use std::time::Instant;
use std::time::SystemTime;

/// File enumeration and glob matching within an already-authorized directory.
/// Empty includes enumerate eligible files. Positive includes use rg override semantics.
#[derive(Debug, Eq, PartialEq)]
pub struct GlobQuery {
    pub scope: PathBuf,
    pub include_patterns: Vec<String>,
    pub exclude_patterns: Vec<String>,
    pub required_pattern: Option<String>,
    pub max_results: usize,
}

/// Root-relative files ordered by modification time (newest first), then path.
#[derive(Debug, Eq, PartialEq)]
pub struct GlobResult {
    pub paths: Vec<PathBuf>,
    pub total_matches: usize,
}

#[derive(Debug, Eq, PartialEq)]
pub enum Error {
    InvalidInput(String),
    Cancelled(String),
    Failed(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidInput(message) | Self::Cancelled(message) | Self::Failed(message) => {
                f.write_str(message)
            }
        }
    }
}
impl std::error::Error for Error {}

impl Service {
    /// Enumerates current disk paths without reading file contents or starting a process.
    pub fn glob(
        &self,
        dir: &Dir,
        query: &GlobQuery,
        cancellation: &CancellationToken,
    ) -> Result<GlobResult, Error> {
        check_cancelled(cancellation)?;
        if !(1..=5000).contains(&query.max_results)
            || query.include_patterns.len() > 64
            || query.exclude_patterns.len() > 64
            || !relative(&query.scope)
        {
            return Err(Error::InvalidInput(
                "invalid file-search scope or limits".into(),
            ));
        }
        let root = dir.canonical_path();
        // Resolve through the directory owner so containment uses the same canonical
        // spelling on Windows, including paths with a verbatim prefix.
        let scope = dir
            .resolve_existing(&query.scope)
            .map_err(|error| match error {
                DirPathError::OutsideDir(_) | DirPathError::InvalidRelativePath(_) => {
                    Error::InvalidInput(error.to_string())
                }
                DirPathError::RootUnavailable { .. } | DirPathError::RootNotDirectory(_) => {
                    failed(error)
                }
            })?;
        if !scope.is_dir() {
            return Err(Error::InvalidInput(
                "scope must be a directory inside its root".into(),
            ));
        }
        let overrides = path_overrides(root, &query.include_patterns, &query.exclude_patterns)?;
        let required = query
            .required_pattern
            .as_ref()
            .map(|pattern| path_overrides(root, std::slice::from_ref(pattern), &[]))
            .transpose()?;
        let mut builder = WalkBuilder::new(scope);
        builder
            .hidden(true)
            .follow_links(false)
            .require_git(true)
            .overrides(overrides);
        let scan = Scan {
            root,
            cancellation,
            started: Instant::now(),
            limit: query.max_results,
        };
        let mut entries = builder.build().filter_map(|entry| {
            if let Err(error) = scan.check() {
                return Some(Err(error));
            }
            match entry {
                Err(error) => Some(Err(failed(error))),
                Ok(entry)
                    if entry.file_type().is_some_and(|kind| kind.is_file())
                        && required.as_ref().is_none_or(|filter| {
                            filter.matched(entry.path(), false).is_whitelist()
                        }) =>
                {
                    Some(Ok(entry))
                }
                Ok(_) => None,
            }
        });
        let newest = scan.collect(&mut entries)?;
        check_cancelled(cancellation)?;
        Ok(GlobResult {
            paths: newest
                .paths
                .into_sorted_vec()
                .into_iter()
                .map(|(_, path)| path)
                .collect(),
            total_matches: newest.total,
        })
    }
}

#[derive(Default)]
struct Newest {
    paths: BinaryHeap<(Reverse<Option<SystemTime>>, PathBuf)>,
    total: usize,
}

struct Scan<'a> {
    root: &'a Path,
    cancellation: &'a CancellationToken,
    started: Instant,
    limit: usize,
}

impl Scan<'_> {
    fn check(&self) -> Result<(), Error> {
        check_cancelled(self.cancellation)?;
        if self.started.elapsed() >= Duration::from_secs(30) {
            return Err(Error::Failed("file search exceeded 30 seconds".into()));
        }
        Ok(())
    }

    fn rank(&self, newest: &mut Newest, batch: Vec<DirEntry>) -> Result<(), Error> {
        for entry in batch {
            self.check()?;
            let path = entry.path().strip_prefix(self.root).map_err(failed)?;
            if path.to_str().is_none() {
                continue;
            }
            let modified = Reverse(entry.metadata().map_err(failed)?.modified().ok());
            newest.total = newest.total.saturating_add(1);
            if newest.paths.len() < self.limit {
                newest.paths.push((modified, path.to_path_buf()));
            } else if let Some(mut worst) = newest.paths.peek_mut()
                && (modified, path) < (worst.0, worst.1.as_path())
            {
                *worst = (modified, path.to_path_buf());
            }
        }
        Ok(())
    }

    fn collect(
        &self,
        entries: &mut impl Iterator<Item = Result<DirEntry, Error>>,
    ) -> Result<Newest, Error> {
        // Leave the walker on its caller. Helpers are shared across all roots,
        // and a competing scan never queues behind another directory's I/O.
        const BATCH: usize = 32;
        static POOL: LazyLock<Option<rayon::ThreadPool>> = LazyLock::new(|| {
            let count = std::thread::available_parallelism()
                .ok()?
                .get()
                .saturating_sub(1)
                .min(2);
            if count == 0 {
                return None;
            }
            rayon::ThreadPoolBuilder::new()
                .num_threads(count)
                .thread_name(|i| format!("glob-metadata-{i}"))
                .build()
                .ok()
        });
        static TEAM: Mutex<()> = Mutex::new(());
        let mut next = || entries.by_ref().take(BATCH).collect::<Result<Vec<_>, _>>();
        let mut batch = next()?;
        let mut local = Newest::default();
        let team = (batch.len() == BATCH)
            .then(|| TEAM.try_lock().ok())
            .flatten();
        let Some(pool) = team.as_ref().and_then(|_| POOL.as_ref()) else {
            while !batch.is_empty() {
                self.rank(&mut local, batch)?;
                batch = next()?;
            }
            return Ok(local);
        };

        // Finish every borrowed read before the authorization guard is released,
        // including when the walk fails or the caller cancels.
        let (results, completed) = mpsc::channel();
        pool.in_place_scope(|scope| {
            let mut workers = Vec::new();
            for _ in 0..pool.current_num_threads() {
                let (sender, receiver) = mpsc::sync_channel(1);
                workers.push(sender);
                let results = results.clone();
                scope.spawn(move |_| {
                    let mut newest = Newest::default();
                    let ranked = receiver
                        .into_iter()
                        .try_for_each(|batch| self.rank(&mut newest, batch));
                    let _ = results.send(ranked.map(|()| newest));
                });
            }
            'walk: while !batch.is_empty() {
                for worker in &workers {
                    match worker.try_send(batch) {
                        Ok(()) => {
                            batch = next()?;
                            continue 'walk;
                        }
                        Err(mpsc::TrySendError::Full(returned)) => batch = returned,
                        Err(mpsc::TrySendError::Disconnected(_)) => break 'walk,
                    }
                }
                self.rank(&mut local, batch)?;
                batch = next()?;
            }
            Ok::<_, Error>(())
        })?;
        drop(results);
        for result in completed {
            let mut other = result?;
            local.total = local.total.saturating_add(other.total);
            local.paths.append(&mut other.paths);
            while local.paths.len() > self.limit {
                local.paths.pop();
            }
        }
        Ok(local)
    }
}

pub(crate) fn path_overrides(
    root: &Path,
    includes: &[String],
    excludes: &[String],
) -> Result<ignore::overrides::Override, Error> {
    if includes.len() > 64 || excludes.len() > 64 {
        return Err(Error::InvalidInput("too many file search patterns".into()));
    }
    let mut overrides = OverrideBuilder::new(root);
    for (patterns, prefix) in [(includes, ""), (excludes, "!")] {
        for pattern in patterns {
            if pattern.is_empty()
                || pattern.len() > 1024
                || pattern.starts_with('!')
                || pattern.contains('\0')
                || !relative(Path::new(pattern))
            {
                return Err(Error::InvalidInput(
                    "glob must be a relative include or exclude".into(),
                ));
            }
            overrides
                .add(&format!("{prefix}{pattern}"))
                .map_err(|error| Error::InvalidInput(error.to_string()))?;
        }
    }
    overrides
        .build()
        .map_err(|error| Error::InvalidInput(error.to_string()))
}

fn relative(path: &Path) -> bool {
    path.components()
        .all(|part| matches!(part, Component::Normal(_) | Component::CurDir))
}

fn failed(error: impl fmt::Display) -> Error {
    Error::Failed(error.to_string())
}

fn check_cancelled(cancellation: &CancellationToken) -> Result<(), Error> {
    cancellation
        .check()
        .map_err(|signal| Error::Cancelled(signal.reason().to_string()))
}

#[cfg(test)]
#[path = "glob_tests.rs"]
mod tests;
