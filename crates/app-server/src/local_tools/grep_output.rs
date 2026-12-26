use super::suite::ResolvedFilePath;
use super::suite::limit_matches;
use ash_async_utils::CancellationToken;
use ash_core::ToolExecutionOutput;
use core_api::CoreError;

pub(super) enum OutputMode {
    Content,
    Summary(search::SummaryMode),
}

pub(super) struct Options {
    pub pattern: String,
    pub glob: Option<String>,
    pub case_insensitive: bool,
    pub mode: OutputMode,
}

/// Model-facing formatting only. The search service owns engine selection and indexes.
pub(super) fn execute(
    search: &search::Service,
    documents: Option<&[search::DocumentContent]>,
    path: &ResolvedFilePath,
    options: Options,
    cancellation: &CancellationToken,
) -> Result<ToolExecutionOutput, CoreError> {
    let Options {
        pattern,
        glob,
        case_insensitive,
        mode,
    } = options;
    let mut include_patterns = Vec::new();
    let mut exclude_patterns = super::LOCAL_DENIED_GLOBS
        .iter()
        .map(|s| (*s).to_owned())
        .collect::<Vec<_>>();
    exclude_patterns.extend(
        path.authorization
            .path_policy()
            .rules()
            .filter(|rule| rule.access == ash_file_access::PathAccess::Denied)
            .map(|rule| rule.pattern.clone()),
    );
    if let Some(glob) = glob {
        match glob.strip_prefix('!') {
            Some(exclude) => exclude_patterns.push(exclude.to_owned()),
            None => include_patterns.push(glob),
        }
    }
    let query = search::Query {
        query: pattern,
        pattern: search::Pattern::Regex,
        case_sensitivity: if case_insensitive {
            search::CaseSensitivity::Insensitive
        } else {
            search::CaseSensitivity::Sensitive
        },
        scope: path.relative.clone(),
        include_patterns,
        exclude_patterns,
        max_results: 100,
        mode: search::TextSearchMode::PreferIndexed,
    };
    let documents = documents.unwrap_or_default();
    let output = match mode {
        OutputMode::Content => search
            .text(&path.root, &query, documents, cancellation)
            .map(|result| content(path, result)),
        OutputMode::Summary(mode) => search
            .summaries(&path.root, &query, documents, mode, cancellation)
            .map(|(files, freshness)| summaries(path, files, freshness, mode)),
    };
    match output {
        Ok(text) => Ok(ToolExecutionOutput::Success(text)),
        Err(search::Error::Cancelled(reason)) => Err(CoreError::Cancelled(reason)),
        Err(error) => Ok(ToolExecutionOutput::Failure(error.to_string())),
    }
}

fn readable(path: &ResolvedFilePath, relative: &std::path::Path) -> bool {
    let policy = path.authorization.path_policy();
    let read = ash_file_access::PathOperation::Read;
    policy.allows(relative, read)
        && path
            .root
            .resolve_existing(relative)
            .ok()
            .is_some_and(|resolved| {
                path.root
                    .strip_canonical_prefix(&resolved)
                    .ok()
                    .is_some_and(|canonical| policy.allows(canonical, read))
            })
}

fn empty(freshness: search::Freshness) -> String {
    match freshness {
        search::Freshness::Indexed => {
            "no matches in indexed files (filesystem updates are applied asynchronously)"
        }
        search::Freshness::Current => "no matches",
    }
    .into()
}

fn summaries(
    path: &ResolvedFilePath,
    result: search::FileSummaries,
    freshness: search::Freshness,
    mode: search::SummaryMode,
) -> String {
    let mut rows = Vec::new();
    let mut total = 0usize;
    for file in result.files {
        if !readable(path, &file.path) {
            continue;
        }
        let absolute = path.root.canonical_path().join(file.path);
        rows.push(match file.lines {
            Some(count) => {
                total += count;
                format!("{}:{count}", absolute.display())
            }
            None => absolute.display().to_string(),
        });
    }
    if mode == search::SummaryMode::Count {
        let label = if result.limit_hit {
            "Subtotal"
        } else {
            "Total"
        };
        rows.push(format!(
            "{label}: {total} matching lines in {} files",
            rows.len()
        ));
    } else if rows.is_empty() {
        return empty(freshness);
    }
    if result.limit_hit {
        rows.push("[file limit reached, narrow the search to see more]".into());
    }
    rows.join("\n")
}

fn content(path: &ResolvedFilePath, mut result: search::SearchResult) -> String {
    // Search returns contiguous runs per file. Cache the policy decision only
    // within this response and only for the exact same path spelling.
    let mut previous = None;
    let mut allowed = false;
    result.matches.retain(|found| {
        if previous.as_deref() != Some(found.path.as_os_str()) {
            allowed = readable(path, &found.path);
            previous = Some(found.path.clone().into_os_string());
        }
        allowed
    });
    if result.matches.is_empty() {
        return empty(result.freshness);
    }
    let text = result
        .matches
        .into_iter()
        .map(|found| {
            format!(
                "{}:{}:{}",
                path.root.canonical_path().join(found.path).display(),
                found.line_number,
                found.content
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    let mut output = limit_matches(&text, 500);
    if result.limit_hit {
        output.push_str("\n[more than 100 matches, showing first 100]");
    }
    output
}
