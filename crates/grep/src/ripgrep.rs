use crate::Error;
use crate::Freshness;
use crate::Match;
use crate::MatchRange;
use crate::Query;
use crate::SearchResult;
use ash_async_utils::CancellationToken;
use ash_file_access::Dir;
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

pub(super) const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;
pub(super) const MAX_OUTPUT_BYTES: usize = 64 * 1024 * 1024;
pub(super) const TIMEOUT: Duration = Duration::from_secs(30);

struct Process(Child);
impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

pub(super) fn search(
    executable: &RipgrepExecutable,
    dir: &Dir,
    query: &Query,
    pattern: &str,
    cancellation: &CancellationToken,
) -> Result<SearchResult, Error> {
    let mut command = Command::new(executable.path());
    command.current_dir(dir.canonical_path()).args([
        "--no-config",
        "--json",
        "--line-number",
        "--color=never",
        "--no-require-git",
        "--max-filesize=64M",
        "--sort=path",
        "--multiline",
    ]);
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
    let mut child = Process(
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()?,
    );
    let stdout = child.0.stdout.take().expect("piped stdout");
    let stderr = child.0.stderr.take().expect("piped stderr");
    let max_results = query.max_results;
    let (sender, receiver) = mpsc::sync_channel(1);
    let parser = thread::spawn(move || {
        let result = parse(stdout, max_results);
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
    let stopped = parsed.as_ref().map_or(true, |result| result.limit_hit);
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
    let result = parsed?;
    let status = status?;
    if !stopped && !matches!(status.code(), Some(0 | 1)) {
        return Err(Error::Failed(stderr.trim().to_owned()));
    }
    validate_paths(dir, query, &result)?;
    Ok(result)
}

pub(super) fn globs(query: &Query) -> impl Iterator<Item = std::borrow::Cow<'_, str>> {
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

pub(super) fn validate_paths(dir: &Dir, query: &Query, result: &SearchResult) -> Result<(), Error> {
    // Both scanners emit all rows for a file together. Scope validation is per
    // distinct spelling and lasts for this response only.
    let mut previous = None;
    for m in &result.matches {
        if previous == Some(m.path.as_os_str()) {
            continue;
        }
        previous = Some(m.path.as_os_str());
        if !m.path.starts_with(&query.scope)
            || !m
                .path
                .components()
                .all(|c| matches!(c, Component::Normal(_)))
            || dir.resolve_existing(&m.path).is_err()
        {
            return Err(Error::Failed("grep returned an out-of-scope path".into()));
        }
    }
    Ok(())
}

pub(super) fn parse(stdout: impl Read, max_results: usize) -> Result<SearchResult, Error> {
    parse_buffered(BufReader::new(stdout), max_results)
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
    start: usize,
    end: usize,
}

fn parse_buffered(mut reader: impl BufRead, max_results: usize) -> Result<SearchResult, Error> {
    let mut matches = Vec::new();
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
        if record.kind != "match" {
            continue;
        }
        if matches.len() == max_results {
            return Ok(SearchResult {
                matches,
                limit_hit: true,
                freshness: Freshness::Current,
                index_stats: None,
            });
        }
        let missing = || Error::Failed("grep returned an invalid UTF-8 match".into());
        let data: MatchData<'_> =
            serde_json::from_str(record.data.ok_or_else(missing)?.get()).map_err(|_| missing())?;
        let path = Path::new(data.path.text.as_ref());
        let path = path.strip_prefix(".").unwrap_or(path);
        let text = data.lines.text.as_ref();
        let mut number = data.line_number;
        if number == 0
            || data.submatches.iter().any(|range| {
                range.start > range.end
                    || !text.is_char_boundary(range.start)
                    || !text.is_char_boundary(range.end)
            })
        {
            return Err(missing());
        }
        // rg reports ranges in byte order. Advance to each starting line once.
        // A multiline preview can look ahead without consuming the next range's line.
        let mut start = 0;
        let mut breaks = text.match_indices('\n').map(|(i, _)| i + 1).peekable();
        for range in data.submatches {
            if range.start < start {
                return Err(missing());
            }
            while let Some(offset) = breaks.next_if(|&offset| offset <= range.start) {
                start = offset;
                number = number.checked_add(1).ok_or_else(missing)?;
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
            if let Some(previous) = matches.last_mut()
                && previous.path == path
                && previous.line_number == number
                && previous.content == content
            {
                previous.ranges.push(relative);
                continue;
            }
            if matches.len() == max_results {
                return Ok(SearchResult {
                    matches,
                    limit_hit: true,
                    freshness: Freshness::Current,
                    index_stats: None,
                });
            }
            matches.push(Match {
                path: path.to_owned(),
                line_number: number,
                content: content.to_owned(),
                ranges: vec![relative],
            });
        }
    }
    Ok(SearchResult {
        matches,
        limit_hit: false,
        freshness: Freshness::Current,
        index_stats: None,
    })
}

#[cfg(test)]
#[path = "ripgrep_tests.rs"]
mod tests;
