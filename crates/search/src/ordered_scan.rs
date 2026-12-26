use crate::Error;
use crate::Query;
use crate::SearchProgress;
use crate::SearchResult;
use crate::ripgrep;
use ash_async_utils::CancellationToken;
use ash_file_access::Dir;
use ash_shell_command::RipgrepExecutable;
use cap_std::fs::OpenOptions;
#[cfg(unix)]
use cap_std::fs::OpenOptionsExt;
use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use grep_regex::RegexMatcherBuilder;
use grep_searcher::BinaryDetection;
use grep_searcher::Searcher;
use grep_searcher::SearcherBuilder;
use grep_searcher::Sink;
use grep_searcher::SinkMatch;
use ignore::Walk;
use ignore::WalkBuilder;
use ignore::WalkState;
use ignore::overrides::OverrideBuilder;
use std::collections::VecDeque;
use std::io;
use std::io::Read;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::thread;
use std::time::Instant;

const MAX_WORKERS: usize = 8;
const FIRST_BATCH_FILES: usize = 4;
const FILES_PER_BATCH: usize = 32;
// A flat directory is already listed by the sorted walker. Splitting only
// pays off once there are enough directories to spread across the workers.
const PARALLEL_DIRECTORIES: usize = MAX_WORKERS;
const MAX_SPARSE_BYTES: usize = 8 * 1024 * 1024;
const OUTPUT_CHUNK: usize = 16 * 1024;
static EXTRA_WORKERS: AtomicUsize = AtomicUsize::new(0);

pub(super) fn search(
    executable: &RipgrepExecutable,
    dir: &Dir,
    query: &Query,
    pattern: &str,
    cancellation: &CancellationToken,
    progress: Option<SearchProgress>,
) -> Result<SearchResult, Error> {
    let max = thread::available_parallelism()
        .map_or(1, usize::from)
        .min(MAX_WORKERS);
    let Some(workers) = WorkerSlots::reserve(&EXTRA_WORKERS, max) else {
        // Under concurrent load, use the single-threaded engine instead of adding workers.
        return ripgrep::search_cli(executable, dir, query, pattern, cancellation, progress);
    };
    scan(dir, query, pattern, cancellation, workers, progress)
}

fn scan(
    dir: &Dir,
    query: &Query,
    pattern: &str,
    cancellation: &CancellationToken,
    mut workers: WorkerSlots<'_>,
    progress: Option<SearchProgress>,
) -> Result<SearchResult, Error> {
    let deadline = Instant::now() + ripgrep::TIMEOUT;
    let stop = AtomicBool::new(false);
    let control = Control {
        cancellation,
        deadline,
        stop: &stop,
    };
    control.check()?;
    dir.directory().ensure_current().map_err(failed)?;
    let mut overrides = OverrideBuilder::new(dir.canonical_path());
    for glob in ripgrep::globs(query) {
        overrides.add(&glob).map_err(failed)?;
    }
    let scope = dir.canonical_path().join(&query.scope);
    let mut walker = WalkBuilder::new(scope);
    walker
        .current_dir(dir.canonical_path())
        .require_git(false)
        .add_custom_ignore_filename(".rgignore")
        .overrides(overrides.build().map_err(failed)?)
        .sort_by_file_name(|a, b| a.cmp(b));
    // On macOS, stream the sorted walk directly to the readers. Asking the walker
    // for each length serializes a stat that the open file already supplies.
    #[cfg(not(target_os = "macos"))]
    walker.max_filesize(Some(ripgrep::MAX_FILE_BYTES));
    let walk = walker.build();
    let matcher = RegexMatcherBuilder::new()
        .multi_line(true)
        .ban_byte(Some(0))
        .build(pattern)
        .map_err(failed)?;
    let searcher = SearcherBuilder::new()
        .line_number(true)
        .multi_line(true)
        .max_bytes(Some(ripgrep::MAX_FILE_BYTES))
        .binary_detection(BinaryDetection::quit(0))
        .build();

    let result = thread::scope(|threads| {
        let new_scanner = || Scanner {
            dir,
            options: file_options(),
            #[cfg(windows)]
            parent: None,
            matcher: matcher.clone(),
            searcher: searcher.clone(),
            control,
        };
        let mut spawn_worker = || {
            let (send, receive) = mpsc::sync_channel::<Batch>(0);
            let mut scanner = new_scanner();
            thread::Builder::new()
                .name("grep-scan".into())
                .spawn_scoped(threads, move || {
                    while let Ok(batch) = receive.recv() {
                        if scanner.scan_batch(batch).is_err() {
                            break;
                        }
                    }
                })?;
            Ok(send)
        };
        let mut stream = OrderedOutput {
            walk,
            parallel_tail: Some(walker),
            split_after: None,
            directories: 0,
            control,
            workers: &mut workers,
            spawn_worker: &mut spawn_worker,
            senders: VecDeque::new(),
            pending: VecDeque::new(),
            exhausted: false,
        };
        // A small ordered prefix can satisfy the entire request. Expand to all
        // workers only after the collector has consumed that batch.
        stream.fill(FIRST_BATCH_FILES)?;
        stream.collect(query.max_results, &new_scanner, progress)
    });
    control.check()?;
    let result = result?;
    dir.directory().ensure_current().map_err(failed)?;
    ripgrep::validate_paths(dir, &query.scope, &result.matches)?;
    Ok(result)
}

// The first batch occupies one slot, so simultaneous short queries can share the
// in-process scanner. The reservation outlives the scope that joins the workers.
struct WorkerSlots<'a> {
    used: &'a AtomicUsize,
    max: usize,
    held: usize,
}

impl<'a> WorkerSlots<'a> {
    fn reserve(used: &'a AtomicUsize, max: usize) -> Option<Self> {
        if max <= 1 {
            return None;
        }
        used.try_update(Ordering::Relaxed, Ordering::Relaxed, |count| {
            (count < max).then_some(count + 1)
        })
        .ok()?;
        Some(Self { used, max, held: 1 })
    }

    fn expand(&mut self) {
        if self.held < self.max
            && let Ok(count) = self
                .used
                .try_update(Ordering::Relaxed, Ordering::Relaxed, |count| {
                    (count < self.max).then_some(self.max)
                })
        {
            self.held += self.max - count;
        }
    }
}

impl Drop for WorkerSlots<'_> {
    fn drop(&mut self) {
        self.used.fetch_sub(self.held, Ordering::Relaxed);
    }
}

#[derive(Clone, Copy)]
struct Control<'a> {
    cancellation: &'a CancellationToken,
    deadline: Instant,
    stop: &'a AtomicBool,
}

impl Control<'_> {
    fn check(self) -> Result<(), Error> {
        self.cancellation
            .check()
            .map_err(|signal| Error::Cancelled(signal.reason().to_string()))?;
        if Instant::now() >= self.deadline {
            return Err(Error::Failed("grep request timed out".into()));
        }
        Ok(())
    }

    fn check_io(self) -> io::Result<()> {
        if self.stop.load(Ordering::Relaxed) {
            return Err(io::Error::from(io::ErrorKind::BrokenPipe));
        }
        self.check().map_err(io::Error::other)
    }
}

fn failed(error: impl std::fmt::Display) -> Error {
    Error::Failed(error.to_string())
}

fn file_options() -> OpenOptions {
    let mut options = OpenOptions::new();
    options.read(true);
    // A file replaced by a FIFO after traversal must not trap a worker in open().
    #[cfg(unix)]
    options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    options
}

// This wrapper lets a worker stop while reading a large file as well as between files.
struct FileInput<'a> {
    control: Control<'a>,
    file: cap_std::fs::File,
}

impl Read for FileInput<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.control.check_io()?;
        self.file.read(buf)
    }
}

struct Scanner<'a> {
    dir: &'a Dir,
    options: OpenOptions,
    #[cfg(windows)]
    parent: Option<(PathBuf, cap_std::fs::Dir)>,
    matcher: RegexMatcher,
    searcher: Searcher,
    control: Control<'a>,
}

impl Scanner<'_> {
    #[cfg(windows)]
    fn open(&mut self, relative: &Path, output: &Output<'_, '_>) -> io::Result<cap_std::fs::File> {
        let root = self.dir.directory().handle();
        if matches!(output, Output::Ordered(_)) {
            return root.open_with(relative, &self.options);
        }
        let (Some(parent), Some(name)) = (relative.parent(), relative.file_name()) else {
            return Err(io::Error::from(io::ErrorKind::InvalidInput));
        };
        if parent.as_os_str().is_empty() {
            self.parent = None;
            return root.open_with(name, &self.options);
        }
        if self.parent.as_ref().is_none_or(|(path, _)| path != parent) {
            // Windows directory handles prevent renaming their directory while open.
            // Each parallel visitor keeps only the current parent.
            self.parent = Some((parent.to_owned(), root.open_dir(parent)?));
        }
        let (_, handle) = self.parent.as_ref().expect("search file parent");
        handle.open_with(name, &self.options)
    }

    #[cfg(target_os = "macos")]
    fn open(&self, relative: &Path) -> io::Result<cap_std::fs::File> {
        use rustix::fs::Mode;
        use rustix::fs::OFlags;
        use std::path::Component;

        let root = self.dir.directory().handle();
        // Resolve normal components in a single lookup under the directory handle.
        // NOFOLLOW_ANY alone would permit absolute paths and parent traversal.
        if !relative
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
        {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let flags = OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NONBLOCK | OFlags::NOFOLLOW_ANY;
        match rustix::fs::openat(root, relative, flags, Mode::empty()) {
            Ok(file) => Ok(cap_std::fs::File::from_std(file.into())),
            // Explicit scopes may contain links. Resolve those and paths too long
            // for a single openat component by component under the same root.
            Err(rustix::io::Errno::LOOP | rustix::io::Errno::NAMETOOLONG) => {
                root.open_with(relative, &self.options)
            }
            Err(error) => Err(error.into()),
        }
    }

    fn scan(&mut self, path: &Path, output: Output<'_, '_>) -> io::Result<()> {
        self.control.check_io()?;
        let relative = self
            .dir
            .strip_canonical_prefix(path)
            .map_err(io::Error::other)?;
        #[cfg(windows)]
        let file = self.open(relative, &output)?;
        #[cfg(not(any(windows, target_os = "macos")))]
        let file = self
            .dir
            .directory()
            .handle()
            .open_with(relative, &self.options)?;
        #[cfg(target_os = "macos")]
        let file = match self.open(relative) {
            Ok(file) => file,
            // An unreadable oversized file would have been filtered by the walker.
            Err(_)
                if self
                    .dir
                    .directory()
                    .handle()
                    .symlink_metadata(relative)
                    .is_ok_and(|meta| meta.is_file() && meta.len() > ripgrep::MAX_FILE_BYTES) =>
            {
                return Ok(());
            }
            Err(error) => return Err(error),
        };
        let metadata = file.metadata()?;
        if !metadata.is_file() || metadata.len() > ripgrep::MAX_FILE_BYTES {
            return Ok(());
        }
        let reader = FileInput {
            control: self.control,
            file,
        };
        let sink = MatchSink {
            path: relative,
            matcher: &self.matcher,
            output,
            control: self.control,
        };
        self.searcher.search_reader(&self.matcher, reader, sink)
    }

    fn scan_batch(&mut self, batch: Batch) -> io::Result<()> {
        let mut output = ChunkOutput {
            send: batch.output,
            control: self.control,
            buffer: Vec::new(),
            bytes: 0,
        };
        for path in batch.files {
            let outcome = path.and_then(|path| {
                self.scan(&path, Output::Ordered(&mut output))
                    .map_err(|error| {
                        io::Error::new(error.kind(), format!("{}: {error}", path.display()))
                    })
            });
            if let Err(error) = outcome {
                self.control.check_io()?;
                output.flush()?;
                output.send(Message::ScanError(error))?;
            }
        }
        output.flush()
    }
}

fn next_file(
    walk: &mut Walk,
    control: Control<'_>,
    directories: &mut usize,
) -> io::Result<Option<PathBuf>> {
    for entry in walk {
        control.check_io()?;
        let entry = entry.map_err(io::Error::other)?;
        if let Some(kind) = entry.file_type() {
            if kind.is_file() {
                return Ok(Some(entry.into_path()));
            }
            if kind.is_dir() {
                *directories += 1;
            }
        }
    }
    Ok(None)
}

// After a prefix without hits, walk and read in the same workers. Only matches
// need to be ordered. Keep the sorted iterator parked until the pass succeeds.
#[derive(Default)]
struct SparseMatches {
    blocks: Vec<Block>,
    bytes: usize,
    limit: usize,
}

fn scan_tail<'a>(
    walker: WalkBuilder,
    after: &Path,
    control: Control<'_>,
    new_scanner: &impl Fn() -> Scanner<'a>,
    limit: usize,
) -> Option<Vec<Block>> {
    // If the tail is dense, resume the ordered scan for early truncation.
    let matches = Mutex::new(SparseMatches {
        limit: limit + 1,
        ..Default::default()
    });
    let retry = AtomicBool::new(false);
    walker.build_parallel().run(|| {
        let mut scanner = new_scanner();
        let (matches, retry) = (&matches, &retry);
        Box::new(move |entry| {
            if control.check_io().is_err() || retry.load(Ordering::Relaxed) {
                return WalkState::Quit;
            }
            let result = entry.map_err(io::Error::other).and_then(|entry| {
                let path = entry.path();
                if entry.file_type().is_some_and(|kind| kind.is_dir()) {
                    if path < after && !after.starts_with(path) {
                        return Ok(WalkState::Skip);
                    }
                    if has_ignore_file_alias(path)? {
                        return Ok(WalkState::Quit);
                    }
                } else if path > after && entry.file_type().is_some_and(|kind| kind.is_file()) {
                    scanner.scan(path, Output::Sparse(matches))?;
                }
                Ok(WalkState::Continue)
            });
            match result {
                Ok(WalkState::Quit) | Err(_) => {
                    // Reproduce ordered error and truncation semantics on the original walk.
                    retry.store(true, Ordering::Relaxed);
                    WalkState::Quit
                }
                Ok(state) => state,
            }
        })
    });
    if retry.into_inner() || control.check_io().is_err() {
        return None;
    }
    let mut blocks = matches.into_inner().expect("grep matches").blocks;
    // Stable sorting preserves the order of all blocks read from each file.
    blocks.sort_by(|a, b| a.path.cmp(&b.path));
    Some(blocks)
}

fn has_ignore_file_alias(directory: &Path) -> io::Result<bool> {
    // The sorted walker probes ignore files by name. The parallel walker discovers
    // them by exact spelling in the directory listing. On a case-insensitive volume
    // a differently cased entry can be visible to the first walker only.
    for entry in std::fs::read_dir(directory)? {
        let name = entry?.file_name();
        let bytes = name.as_encoded_bytes();
        if bytes.first() != Some(&b'.') {
            continue;
        }
        for expected in [".git", ".gitignore", ".ignore", ".rgignore"] {
            if bytes != expected.as_bytes() && bytes.eq_ignore_ascii_case(expected.as_bytes()) {
                match std::fs::symlink_metadata(directory.join(expected)) {
                    Ok(_) => return Ok(true),
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                    Err(error) => return Err(error),
                }
            }
        }
    }
    Ok(false)
}

struct Batch {
    files: Vec<io::Result<PathBuf>>,
    output: mpsc::SyncSender<Message>,
}

// Keep grep-searcher's complete line blocks and byte offsets until path-ordered
// collection. No JSON encoding or parsing is needed between threads.
struct Block {
    path: PathBuf,
    number: usize,
    lines: Vec<u8>,
    spans: Vec<ripgrep::Span>,
}

impl Block {
    fn bytes(&self) -> usize {
        size_of::<Self>()
            + self.path.as_os_str().len()
            + self.lines.len()
            + self.spans.len() * size_of::<ripgrep::Span>()
    }
}

enum Message {
    Matches(Vec<Block>),
    ScanError(io::Error),
    TooLarge,
}

enum Output<'a, 'scan> {
    Ordered(&'a mut ChunkOutput<'scan>),
    Sparse(&'a Mutex<SparseMatches>),
}

struct MatchSink<'a, 'scan> {
    path: &'a Path,
    matcher: &'a RegexMatcher,
    output: Output<'a, 'scan>,
    control: Control<'a>,
}

impl Sink for MatchSink<'_, '_> {
    type Error = io::Error;

    fn matched(&mut self, searcher: &Searcher, found: &SinkMatch<'_>) -> io::Result<bool> {
        let range = found.bytes_range_in_buffer();
        // Preserve surrounding context for anchors and word boundaries. Match
        // rg's 128-byte lookahead in multiline mode and exclude LF otherwise.
        let buffer = found.buffer();
        let context = if searcher.multi_line_with_matcher(self.matcher) {
            &buffer[..buffer.len().min(range.end + 128)]
        } else {
            let line = &buffer[..range.end];
            line.strip_suffix(b"\n").unwrap_or(line)
        };
        let max_bytes = match self.output {
            Output::Ordered(_) => ripgrep::MAX_OUTPUT_BYTES,
            Output::Sparse(_) => MAX_SPARSE_BYTES,
        };
        let mut spans = Vec::new();
        let mut bytes = size_of::<Block>() + self.path.as_os_str().len() + found.bytes().len();
        self.matcher
            .try_find_iter_at(context, range.start, |m| -> io::Result<bool> {
                if m.start() >= range.end {
                    return Ok(false);
                }
                if !spans.is_empty() && spans.len().is_multiple_of(1024) {
                    self.control.check_io()?;
                }
                bytes += size_of::<ripgrep::Span>();
                if bytes > max_bytes {
                    return Ok(false);
                }
                spans.push(ripgrep::Span {
                    start: m.start() - range.start,
                    end: m.end() - range.start,
                });
                Ok(true)
            })
            .map_err(io::Error::other)??;
        if bytes > max_bytes {
            let Output::Ordered(output) = &mut self.output else {
                return Err(io::ErrorKind::FileTooLarge.into());
            };
            output.flush()?;
            output.send(Message::TooLarge)?;
            return Ok(false);
        }
        let block = Block {
            path: self.path.to_owned(),
            number: found.line_number().expect("line numbers enabled") as usize,
            lines: found.bytes().to_vec(),
            spans,
        };
        match &mut self.output {
            Output::Ordered(output) => output.push(block)?,
            Output::Sparse(matches) => {
                let mut matches = matches.lock().expect("grep matches");
                matches.bytes += block.bytes();
                if matches.blocks.len() >= matches.limit || matches.bytes > MAX_SPARSE_BYTES {
                    return Err(io::ErrorKind::FileTooLarge.into());
                }
                matches.blocks.push(block);
            }
        }
        Ok(true)
    }
}

// Each worker can queue one chunk. A single large block travels on its own.
struct ChunkOutput<'a> {
    send: mpsc::SyncSender<Message>,
    control: Control<'a>,
    buffer: Vec<Block>,
    bytes: usize,
}

impl ChunkOutput<'_> {
    fn send(&self, message: Message) -> io::Result<()> {
        self.control.check_io()?;
        self.send
            .send(message)
            .map_err(|_| io::ErrorKind::BrokenPipe.into())
    }

    fn push(&mut self, block: Block) -> io::Result<()> {
        let bytes = block.bytes();
        if self.bytes + bytes > OUTPUT_CHUNK {
            self.flush()?;
        }
        self.bytes += bytes;
        self.buffer.push(block);
        if self.bytes >= OUTPUT_CHUNK {
            self.flush()?;
        }
        Ok(())
    }

    fn flush(&mut self) -> io::Result<()> {
        if !self.buffer.is_empty() {
            let blocks = std::mem::take(&mut self.buffer);
            self.bytes = 0;
            self.send(Message::Matches(blocks))?;
        }
        Ok(())
    }
}

type PendingBatch = (mpsc::SyncSender<Batch>, mpsc::Receiver<Message>);

struct OrderedOutput<'a, 'pool> {
    walk: Walk,
    parallel_tail: Option<WalkBuilder>,
    split_after: Option<PathBuf>,
    directories: usize,
    control: Control<'a>,
    workers: &'a mut WorkerSlots<'pool>,
    spawn_worker: &'a mut dyn FnMut() -> io::Result<mpsc::SyncSender<Batch>>,
    senders: VecDeque<mpsc::SyncSender<Batch>>,
    pending: VecDeque<PendingBatch>,
    exhausted: bool,
}

impl OrderedOutput<'_, '_> {
    fn fill(&mut self, batch_size: usize) -> io::Result<()> {
        while !self.exhausted
            && self.pending.len() < self.workers.held
            && self.split_after.is_none()
        {
            let mut files = Vec::with_capacity(batch_size);
            for _ in 0..batch_size {
                match next_file(&mut self.walk, self.control, &mut self.directories) {
                    Ok(Some(path)) => {
                        if self.parallel_tail.is_some() && self.directories >= PARALLEL_DIRECTORIES
                        {
                            self.split_after = Some(path.clone());
                            files.push(Ok(path));
                            break;
                        }
                        files.push(Ok(path));
                    }
                    Ok(None) => {
                        self.exhausted = true;
                        break;
                    }
                    Err(error) => files.push(Err(error)),
                }
            }
            if !files.is_empty() {
                let worker = match self.senders.pop_front() {
                    Some(worker) => worker,
                    None => (self.spawn_worker)()?,
                };
                let (send, receive) = mpsc::sync_channel(1);
                worker
                    .send(Batch {
                        files,
                        output: send,
                    })
                    .map_err(io::Error::other)?;
                self.pending.push_back((worker, receive));
            }
        }
        Ok(())
    }

    // All earlier batches must finish before the tail can be committed or
    // retried. The saved iterator still points just beyond the last prefix file.
    fn try_sparse_tail<'a>(
        &mut self,
        limit: usize,
        new_scanner: &impl Fn() -> Scanner<'a>,
    ) -> Option<Vec<Block>> {
        if !self.pending.is_empty() {
            return None;
        }
        let after = self.split_after.take()?;
        let mut walker = self.parallel_tail.take()?;
        if self.workers.held == 1 {
            return None;
        }
        self.senders.clear();
        walker.threads(self.workers.held);
        scan_tail(walker, &after, self.control, new_scanner, limit)
    }

    fn collect<'a>(
        &mut self,
        limit: usize,
        new_scanner: &impl Fn() -> Scanner<'a>,
        progress: Option<SearchProgress>,
    ) -> Result<SearchResult, Error> {
        let mut matches = ripgrep::Matches::new(limit, progress);
        let mut consumed = 0;
        let mut error = None;
        let too_large = || Error::Failed("grep output exceeded 64 MiB".into());
        while let Some((_, receive)) = self.pending.front() {
            self.control.check()?;
            let blocks = match receive.recv_timeout(std::time::Duration::from_millis(10)) {
                Ok(Message::Matches(blocks)) => {
                    self.parallel_tail = None;
                    self.split_after = None;
                    blocks
                }
                Ok(Message::TooLarge) => return Err(too_large()),
                Ok(Message::ScanError(failure)) => {
                    self.parallel_tail = None;
                    self.split_after = None;
                    error.get_or_insert(failure);
                    continue;
                }
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    matches.flush_boundary()?;
                    let (worker, _) = self.pending.pop_front().expect("front batch");
                    self.senders.push_back(worker);
                    if self.exhausted {
                        continue;
                    }
                    self.workers.expand();
                    if let Some(blocks) = self.try_sparse_tail(limit, new_scanner) {
                        blocks
                    } else {
                        self.control.check()?;
                        self.fill(FILES_PER_BATCH)?;
                        continue;
                    }
                }
            };
            for block in blocks {
                consumed += block.bytes();
                if consumed > ripgrep::MAX_OUTPUT_BYTES {
                    return Err(too_large());
                }
                if matches.full() {
                    return Ok(matches.finish(true));
                }
                let text =
                    std::str::from_utf8(&block.lines).map_err(|_| ripgrep::invalid_match())?;
                if block.path.to_str().is_none() {
                    return Err(ripgrep::invalid_match());
                }
                if matches.append(&block.path, block.number, text, block.spans)? {
                    return Ok(matches.finish(true));
                }
            }
        }
        error.map_or_else(|| Ok(matches.finish(false)), |e| Err(e.into()))
    }
}

impl Drop for OrderedOutput<'_, '_> {
    fn drop(&mut self) {
        self.control.stop.store(true, Ordering::Relaxed);
        // Dropping both ends unblocks workers before thread::scope joins them.
    }
}

#[cfg(test)]
#[path = "ordered_scan_tests.rs"]
mod tests;
