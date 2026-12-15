use super::suite::ResolvedFilePath;
use super::suite::limit_matches;
use ash_async_utils::CancellationToken;
use ash_core::ToolExecutionOutput;
use core_api::CoreError;

/// Model-facing formatting only. The search service owns engine selection and indexes.
pub(super) fn execute(
    search: &search::Service,
    documents: Option<&[search::DocumentContent]>,
    pattern: String,
    path: &ResolvedFilePath,
    glob: Option<String>,
    case_insensitive: bool,
    cancellation: &CancellationToken,
) -> Result<ToolExecutionOutput, CoreError> {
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
    let searched = search.text(
        &path.root,
        &query,
        documents.unwrap_or_default(),
        cancellation,
    );
    let mut result = match searched {
        Ok(result) => result,
        Err(search::Error::Cancelled(reason)) => return Err(CoreError::Cancelled(reason)),
        Err(error) => return Ok(ToolExecutionOutput::Failure(error.to_string())),
    };
    result.matches.retain(|found| {
        let policy = path.authorization.path_policy();
        policy.allows(&found.path, ash_file_access::PathOperation::Read)
            && path
                .root
                .resolve_existing(&found.path)
                .ok()
                .is_some_and(|resolved| {
                    path.root
                        .strip_canonical_prefix(&resolved)
                        .ok()
                        .is_some_and(|relative| {
                            policy.allows(relative, ash_file_access::PathOperation::Read)
                        })
                })
    });
    if result.matches.is_empty() {
        return Ok(ToolExecutionOutput::Success(
            match result.freshness {
                search::Freshness::Indexed => {
                    "no matches in indexed files (filesystem updates are applied asynchronously)"
                }
                search::Freshness::Current => "no matches",
            }
            .into(),
        ));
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
    Ok(ToolExecutionOutput::Success(output))
}
