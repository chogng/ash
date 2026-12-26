use crate::GlobQuery;
use crate::GlobResult;
use crate::Service;
use crate::glob_match::Newest;
use crate::glob_match::overrides;
use crate::glob_match::relative;
use ash_async_utils::CancellationToken;
use ash_file_access::Dir;
use ash_file_access::DirPathError;
use ignore::DirEntry;
use ignore::WalkBuilder;
use std::fmt;
use std::path::Path;
use std::path::PathBuf;
use std::sync::LazyLock;
use std::sync::Mutex;
use std::sync::mpsc;
use std::time::Duration;
use std::time::Instant;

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
        let scope = checked_scope(dir, query, cancellation)?;
        let root = dir.canonical_path();
        let (overrides, required) = query.filters(root).map_err(Error::InvalidInput)?;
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
        Ok(newest.finish())
    }
}

/// Canonicalizes the authorized scope before any indexed or live enumeration.
pub fn checked_scope(
    dir: &Dir,
    query: &GlobQuery,
    cancellation: &CancellationToken,
) -> Result<PathBuf, Error> {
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
    Ok(scope)
}

/// Applies the same required filter and bounded ordering to an external
/// ripgrep --files stream as to an in-process walk.
pub struct GlobCollector {
    dir: Dir,
    scope: PathBuf,
    required: Option<ignore::overrides::Override>,
    limit: usize,
    newest: Newest,
}

impl GlobCollector {
    pub fn new(
        dir: &Dir,
        query: &GlobQuery,
        cancellation: &CancellationToken,
    ) -> Result<Self, Error> {
        let scope = checked_scope(dir, query, cancellation)?;
        let (_, required) = query
            .filters(dir.canonical_path())
            .map_err(Error::InvalidInput)?;
        Ok(Self {
            dir: dir.clone(),
            scope: scope
                .strip_prefix(dir.canonical_path())
                .map_err(failed)?
                .to_owned(),
            required,
            limit: query.max_results,
            newest: Newest::default(),
        })
    }

    pub fn scope(&self) -> &Path {
        &self.scope
    }

    pub fn push(&mut self, path: &Path) -> Result<(), Error> {
        let path = path.strip_prefix(".").unwrap_or(path);
        if !relative(path) || !path.starts_with(&self.scope) || path.as_os_str().is_empty() {
            return Err(Error::Failed("rg returned an out-of-scope file".into()));
        }
        let absolute = self.dir.canonical_path().join(path);
        if self
            .required
            .as_ref()
            .is_some_and(|rule| !rule.matched(&absolute, false).is_whitelist())
        {
            return Ok(());
        }
        let resolved = self.dir.resolve_existing(path).map_err(failed)?;
        if resolved != absolute {
            return Err(Error::Failed("rg returned a path through a link".into()));
        }
        let metadata = std::fs::symlink_metadata(absolute).map_err(failed)?;
        if metadata.is_file() {
            self.newest.push(path, metadata.modified().ok(), self.limit);
        }
        Ok(())
    }

    pub fn finish(self) -> GlobResult {
        self.newest.finish()
    }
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
            newest.push(
                path,
                entry.metadata().map_err(failed)?.modified().ok(),
                self.limit,
            );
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
    overrides(root, includes, excludes).map_err(Error::InvalidInput)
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
