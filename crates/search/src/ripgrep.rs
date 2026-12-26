#[path = "ordered_scan.rs"]
mod ordered_scan;

use crate::Error;
use crate::FileSummaries;
use crate::FileSummary;
use crate::Freshness;
use crate::GlobQuery;
use crate::GlobResult;
use crate::Match;
use crate::MatchRange;
use crate::Query;
use crate::SearchProgress;
use crate::SearchResult;
use crate::SummaryMode;
use crate::files::path_error;
use ash_async_utils::CancellationToken;
use ash_file_access::Dir;
use ash_install_context::ExecutableCandidates;
use ash_install_context::InstallContext;
use ash_install_context::ManagedExecutable;
use ash_shell_command::RipgrepExecutable;
use serde::Deserialize;
use serde_json::value::RawValue;
use std::borrow::Cow;
use std::io::BufRead;
use std::io::BufReader;
use std::io::Read;
use std::path::Component;
use std::path::Path;
use std::process::Child;
use std::process::Command;
use std::process::Stdio;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;
use std::time::Instant;

const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_OUTPUT_BYTES: usize = 64 * 1024 * 1024;
const STREAM_BATCH_ROWS: usize = 100;
const TIMEOUT: Duration = Duration::from_secs(30);

struct Process(Child);
impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

pub(super) enum Engine {
    Automatic(RipgrepExecutable),
    External(RipgrepExecutable),
}

impl Engine {
    pub(super) fn installed() -> Result<Self, Error> {
        match InstallContext::current().executable_candidates(ManagedExecutable::Ripgrep) {
            ExecutableCandidates::ExplicitOverride(value) => {
                RipgrepExecutable::from_override(value.variable(), value.path()).map(Self::External)
            }
            ExecutableCandidates::SearchPaths(paths) => {
                RipgrepExecutable::discover_candidates(paths).map(Self::Automatic)
            }
        }
        .map_err(|error| Error::Failed(error.to_string()))
    }

    pub(super) fn glob(
        &self,
        dir: &Dir,
        query: &GlobQuery,
        cancellation: &CancellationToken,
    ) -> Result<GlobResult, Error> {
        // The bundled fast path uses ripgrep's ignore walker directly. An
        // explicit executable override must be honored for both operations.
        let Self::External(rg) = self else {
            return ash_file_search::Service
                .glob(dir, query, cancellation)
                .map_err(path_error);
        };
        let mut collector =
            ash_file_search::GlobCollector::new(dir, query, cancellation).map_err(path_error)?;
        let mut command = Command::new(rg.path());
        command
            .current_dir(dir.canonical_path())
            .args(["--no-config", "--files", "--null"]);
        for pattern in &query.include_patterns {
            command.arg(format!("--glob={pattern}"));
        }
        for pattern in &query.exclude_patterns {
            command.arg(format!("--glob=!{pattern}"));
        }
        command
            .arg("--")
            .arg(if collector.scope().as_os_str().is_empty() {
                Path::new(".")
            } else {
                collector.scope()
            });
        let token = cancellation.clone();
        run(command, cancellation, move |stdout| {
            let mut reader = BufReader::new(stdout);
            let mut bytes = Vec::new();
            loop {
                bytes.clear();
                if reader.by_ref().take(65537).read_until(0, &mut bytes)? == 0 {
                    break;
                }
                if bytes.pop() != Some(0) {
                    return Err(Error::Failed("invalid ripgrep path record".into()));
                }
                token
                    .check()
                    .map_err(|signal| Error::Cancelled(signal.reason().to_string()))?;
                if let Ok(path) = std::str::from_utf8(&bytes) {
                    collector.push(Path::new(path)).map_err(path_error)?;
                }
            }
            Ok((collector.finish(), false))
        })
    }

    pub(super) fn search(
        &self,
        dir: &Dir,
        query: &Query,
        pattern: &str,
        cancellation: &CancellationToken,
        progress: Option<SearchProgress>,
    ) -> Result<SearchResult, Error> {
        // The prefix is observable before the final result. Check its root and
        // paths here too, including when the producer is an external rg.
        let progress = progress.map(|mut send| {
            let dir = dir.clone();
            let scope = query.scope.clone();
            Box::new(move |batch: Vec<Match>| {
                dir.directory()
                    .ensure_current()
                    .map_err(|e| Error::Failed(e.to_string()))?;
                validate_paths(&dir, &scope, &batch)?;
                send(batch)
            }) as SearchProgress
        });
        match self {
            Self::Automatic(rg)
                if std::fs::symlink_metadata(dir.canonical_path().join(&query.scope))
                    .is_ok_and(|meta| meta.is_dir()) =>
            {
                ordered_scan::search(rg, dir, query, pattern, cancellation, progress)
            }
            Self::Automatic(rg) | Self::External(rg) => {
                search_cli(rg, dir, query, pattern, cancellation, progress)
            }
        }
    }
    pub(super) fn summaries(
        &self,
        dir: &Dir,
        query: &Query,
        pattern: &str,
        mode: SummaryMode,
        cancellation: &CancellationToken,
    ) -> Result<FileSummaries, Error> {
        let (Self::Automatic(rg) | Self::External(rg)) = self;
        let command = search_command(rg, dir, query, pattern, Some(mode));
        let limit = query.max_results;
        let result = run(command, cancellation, move |stdout| {
            let result = parse_summaries(BufReader::new(stdout), limit, mode)?;
            let stop = result.limit_hit;
            Ok((result, stop))
        })?;
        for file in &result.files {
            validate_path(dir, &query.scope, &file.path)?;
        }
        Ok(result)
    }
}

// --null separates even paths containing colons and newlines from their counts.
fn parse_summaries(
    mut input: impl BufRead,
    limit: usize,
    mode: SummaryMode,
) -> Result<FileSummaries, Error> {
    let mut files = Vec::new();
    let mut bytes = Vec::new();
    loop {
        bytes.clear();
        if input.by_ref().take(65537).read_until(0, &mut bytes)? == 0 {
            break;
        }
        if bytes.pop() != Some(0) || bytes.is_empty() {
            return Err(invalid_match());
        }
        let path = Path::new(std::str::from_utf8(&bytes).map_err(|_| invalid_match())?);
        let path = path.strip_prefix(".").unwrap_or(path).to_owned();
        let lines = if mode == SummaryMode::Count {
            bytes.clear();
            input.by_ref().take(24).read_until(b'\n', &mut bytes)?;
            if bytes.pop() != Some(b'\n') {
                return Err(invalid_match());
            }
            let count = std::str::from_utf8(&bytes)
                .ok()
                .and_then(|s| s.trim_end_matches('\r').parse::<usize>().ok())
                .filter(|n| *n > 0)
                .ok_or_else(invalid_match)?;
            Some(count)
        } else {
            None
        };
        if files.len() == limit {
            return Ok(FileSummaries {
                files,
                limit_hit: true,
            });
        }
        files.push(FileSummary { path, lines });
    }
    Ok(FileSummaries {
        files,
        limit_hit: false,
    })
}

fn search_command(
    executable: &RipgrepExecutable,
    dir: &Dir,
    query: &Query,
    pattern: &str,
    mode: Option<SummaryMode>,
) -> Command {
    let mut command = Command::new(executable.path());
    command.current_dir(dir.canonical_path()).args([
        "--no-config",
        "--color=never",
        "--no-require-git",
        "--max-filesize=64M",
        "--sort=path",
        "--multiline",
    ]);
    match mode {
        None => command.args(["--json", "--line-number"]),
        Some(SummaryMode::Files) => command.args(["--files-with-matches", "--null"]),
        Some(SummaryMode::Count) => command.args(["--count", "--null", "--with-filename"]),
    };
    for glob in globs(query) {
        command.arg("--glob").arg(glob.as_ref());
    }
    command
        .arg("--")
        .arg(pattern)
        .arg(if query.scope.as_os_str().is_empty() {
            Path::new(".")
        } else {
            &query.scope
        });
    command
}

fn search_cli(
    executable: &RipgrepExecutable,
    dir: &Dir,
    query: &Query,
    pattern: &str,
    cancellation: &CancellationToken,
    progress: Option<SearchProgress>,
) -> Result<SearchResult, Error> {
    let command = search_command(executable, dir, query, pattern, None);
    let max_results = query.max_results;
    let result = run(command, cancellation, move |stdout| {
        let result = parse_buffered(BufReader::new(stdout), max_results, progress)?;
        let stop = result.limit_hit;
        Ok((result, stop))
    })?;
    validate_paths(dir, &query.scope, &result.matches)?;
    Ok(result)
}

fn run<T: Send + 'static>(
    mut command: Command,
    cancellation: &CancellationToken,
    read: impl FnOnce(std::process::ChildStdout) -> Result<(T, bool), Error> + Send + 'static,
) -> Result<T, Error> {
    let mut child = Process(
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?,
    );
    let stdout = child.0.stdout.take().expect("piped stdout");
    let stderr = child.0.stderr.take().expect("piped stderr");
    let (sender, receiver) = mpsc::sync_channel(1);
    let parser = thread::spawn(move || {
        let result = read(stdout);
        let _ = sender.send(result);
    });
    let errors = thread::spawn(move || {
        let mut bytes = Vec::new();
        let mut stderr = stderr;
        // Drain the pipe even after the retained error budget is exhausted.
        let _ = stderr.by_ref().take(65536).read_to_end(&mut bytes);
        let _ = std::io::copy(&mut stderr, &mut std::io::sink());
        String::from_utf8_lossy(&bytes).into_owned()
    });
    let deadline = Instant::now() + TIMEOUT;
    let parsed = loop {
        if let Err(signal) = cancellation.check() {
            break Err(Error::Cancelled(signal.reason().to_string()));
        }
        if Instant::now() >= deadline {
            break Err(Error::Failed("grep request timed out".into()));
        }
        match receiver.recv_timeout(Duration::from_millis(10)) {
            Ok(result) => break result,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(_) => break Err(Error::Failed("grep output reader stopped".into())),
        }
    };
    let stopped = parsed.as_ref().map_or(true, |(_, stop)| *stop);
    if stopped {
        let _ = child.0.kill();
    }
    // A process can close stdout before exiting; keep cancellation and timeout active.
    let status = loop {
        match child.0.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Err(error) => break Err(Error::from(error)),
            Ok(None) => {}
        }
        if let Err(signal) = cancellation.check() {
            let _ = child.0.kill();
            break Err(Error::Cancelled(signal.reason().to_string()));
        }
        if Instant::now() >= deadline {
            let _ = child.0.kill();
            break Err(Error::Failed("grep request timed out".into()));
        }
        thread::sleep(Duration::from_millis(10));
    };
    let _ = child.0.wait();
    let _ = parser.join();
    let stderr = errors.join().unwrap_or_default();
    let (result, _) = parsed?;
    let status = status?;
    if !stopped && !matches!(status.code(), Some(0 | 1)) {
        return Err(Error::Failed(stderr.trim().to_owned()));
    }
    Ok(result)
}

fn globs(query: &Query) -> impl Iterator<Item = std::borrow::Cow<'_, str>> {
    query
        .include_patterns
        .iter()
        .map(|g| g.as_str().into())
        .chain(
            query
                .exclude_patterns
                .iter()
                .map(|g| format!("!{g}").into()),
        )
}

fn validate_paths(dir: &Dir, scope: &Path, rows: &[Match]) -> Result<(), Error> {
    // Both scanners emit all rows for a file together. Scope validation is per
    // distinct spelling and lasts for this response only.
    let mut previous = None;
    for m in rows {
        if previous == Some(m.path.as_os_str()) {
            continue;
        }
        previous = Some(m.path.as_os_str());
        validate_path(dir, scope, &m.path)?;
    }
    Ok(())
}

fn validate_path(dir: &Dir, scope: &Path, path: &Path) -> Result<(), Error> {
    if !path.starts_with(scope)
        || !path.components().all(|c| matches!(c, Component::Normal(_)))
        || dir.resolve_existing(path).is_err()
    {
        return Err(Error::Failed("grep returned an out-of-scope path".into()));
    }
    Ok(())
}

#[cfg(test)]
fn parse(stdout: impl Read, max_results: usize) -> Result<SearchResult, Error> {
    parse_buffered(BufReader::new(stdout), max_results, None)
}

// Ignore auxiliary events and avoid decoding submatch text, offsets and statistics.
// Raw data also lets the extra match establish truncation without expanding its ranges.
#[derive(Deserialize)]
struct Event<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    #[serde(borrow)]
    data: Option<&'a RawValue>,
}

#[derive(Deserialize)]
struct MatchData<'a> {
    #[serde(borrow)]
    path: Text<'a>,
    #[serde(borrow)]
    lines: Text<'a>,
    line_number: usize,
    submatches: Vec<Span>,
}

#[derive(Deserialize)]
struct Text<'a> {
    #[serde(borrow)]
    text: Cow<'a, str>,
}

#[derive(Deserialize)]
struct Span {
    pub start: usize,
    pub end: usize,
}

fn parse_buffered(
    mut reader: impl BufRead,
    max_results: usize,
    progress: Option<SearchProgress>,
) -> Result<SearchResult, Error> {
    let mut matches = Matches::new(max_results, progress);
    let mut consumed = 0usize;
    let mut line = String::new();
    loop {
        line.clear();
        let bytes = reader
            .by_ref()
            .take((MAX_OUTPUT_BYTES - consumed + 1) as u64)
            .read_line(&mut line)?;
        if bytes == 0 {
            break;
        }
        consumed = consumed.saturating_add(bytes);
        if consumed > MAX_OUTPUT_BYTES {
            return Err(Error::Failed("grep output exceeded 64 MiB".into()));
        }
        let record: Event<'_> =
            serde_json::from_str(&line).map_err(|e| Error::Failed(e.to_string()))?;
        if record.kind == "end" {
            matches.flush_boundary()?;
        }
        if record.kind != "match" {
            continue;
        }
        if matches.full() {
            return Ok(matches.finish(true));
        }
        let data: MatchData<'_> =
            serde_json::from_str(record.data.ok_or_else(invalid_match)?.get())
                .map_err(|_| invalid_match())?;
        let path = Path::new(data.path.text.as_ref());
        let path = path.strip_prefix(".").unwrap_or(path);
        if matches.append(path, data.line_number, &data.lines.text, data.submatches)? {
            return Ok(matches.finish(true));
        }
    }
    Ok(matches.finish(false))
}

fn invalid_match() -> Error {
    Error::Failed("grep returned an invalid UTF-8 match".into())
}

// Both the CLI and the in-process searcher report blocks of complete lines.
// Only this collector translates their byte offsets and applies the row limit.
struct Matches {
    rows: Vec<Match>,
    limit: usize,
    progress: Option<SearchProgress>,
    published: bool,
}

impl Matches {
    pub fn new(limit: usize, progress: Option<SearchProgress>) -> Self {
        Self {
            rows: Vec::new(),
            limit,
            progress,
            published: false,
        }
    }

    // At a file or scan-batch boundary the last row can no longer acquire
    // more ranges. Send the first sparse result early, then amortize delivery.
    fn flush_boundary(&mut self) -> Result<(), Error> {
        if !self.published || self.rows.len() >= STREAM_BATCH_ROWS {
            self.publish()?;
        }
        Ok(())
    }

    fn publish(&mut self) -> Result<(), Error> {
        if !self.rows.is_empty()
            && let Some(send) = &mut self.progress
        {
            self.limit -= self.rows.len();
            send(std::mem::take(&mut self.rows))?;
            self.published = true;
        }
        Ok(())
    }

    pub fn full(&self) -> bool {
        self.rows.len() == self.limit
    }

    pub fn finish(self, limit_hit: bool) -> SearchResult {
        SearchResult {
            matches: self.rows,
            limit_hit,
            freshness: Freshness::Current,
            index_stats: None,
        }
    }

    /// Returns true once another distinct row proves the result was truncated.
    pub fn append(
        &mut self,
        path: &Path,
        mut number: usize,
        text: &str,
        spans: Vec<Span>,
    ) -> Result<bool, Error> {
        if number == 0
            || spans.iter().any(|range| {
                range.start > range.end
                    || !text.is_char_boundary(range.start)
                    || !text.is_char_boundary(range.end)
            })
        {
            return Err(invalid_match());
        }
        // rg reports ranges in byte order. Advance to each starting line once.
        // A multiline preview can look ahead without consuming the next range's line.
        let mut start = 0;
        let mut breaks = text.match_indices('\n').map(|(i, _)| i + 1).peekable();
        let mut previous_preview = None;
        for range in spans {
            if range.start < start {
                return Err(invalid_match());
            }
            while let Some(offset) = breaks.next_if(|&offset| offset <= range.start) {
                start = offset;
                number = number.checked_add(1).ok_or_else(invalid_match)?;
            }
            let end = breaks
                .clone()
                .find(|&offset| offset >= range.end)
                .unwrap_or(text.len());
            let full = &text[start..end];
            let preview = full.trim_end_matches(['\r', '\n']);
            let relative = MatchRange {
                start: range.start - start,
                end: range.end - start,
            };
            let content = if relative.end > preview.len() {
                full
            } else {
                preview
            };
            // Within a block, identical slices share the path and line. Avoid
            // comparing the entire line for every hit in a dense, long line.
            let preview = (start, content.len());
            let repeated = previous_preview.replace(preview) == Some(preview);
            if let Some(previous) = self.rows.last_mut()
                && (repeated
                    || (previous.line_number == number
                        && previous.path == path
                        && previous.content == content))
            {
                previous.ranges.push(relative);
                continue;
            }
            if self.full() {
                return Ok(true);
            }
            // A distinct row closes the previous one, even inside one multiline block.
            if self.rows.len() >= STREAM_BATCH_ROWS && self.progress.is_some() {
                self.publish()?;
            }
            self.rows.push(Match {
                path: path.to_owned(),
                line_number: number,
                content: content.to_owned(),
                ranges: vec![relative],
            });
        }
        Ok(false)
    }
}

#[cfg(test)]
#[path = "ripgrep_tests.rs"]
mod tests;
