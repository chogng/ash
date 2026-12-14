//! Shared bounded Nucleo ranking, compiled into the disk service and the indexed engine.

use nucleo_matcher::Config;
use nucleo_matcher::Matcher;
use nucleo_matcher::Utf32Str;
use nucleo_matcher::pattern::CaseMatching;
use nucleo_matcher::pattern::Normalization;
use nucleo_matcher::pattern::Pattern;
use std::borrow::Cow;
use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::path::Path;
use std::path::PathBuf;

/// One fuzzy file-path match relative to the searched directory root.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PathMatch {
    /// Relevance score produced by Nucleo.
    pub score: u32,
    /// UTF-8 path relative to the search root.
    pub path: PathBuf,
    /// Sorted, deduplicated character indices used to highlight the fuzzy match.
    pub indices: Vec<u32>,
}

/// A complete ranking with bounded paths and counts over all admitted candidates.
pub struct Ranking {
    pub matches: Vec<PathMatch>,
    pub total_match_count: usize,
    pub scanned_file_count: usize,
}

/// Selects by score and path before truncating, independently of discovery order.
pub(crate) struct TopMatches {
    limit: usize,
    matches: BinaryHeap<(Reverse<u32>, PathBuf)>,
}

impl TopMatches {
    pub(crate) fn new(limit: usize) -> Self {
        Self {
            limit,
            matches: BinaryHeap::new(),
        }
    }

    pub(crate) fn push(&mut self, score: u32, path: &Path) {
        if self.matches.len() < self.limit {
            self.matches.push((Reverse(score), path.to_path_buf()));
        } else if let Some(mut worst) = self.matches.peek_mut()
            && (Reverse(score), path) < (worst.0, worst.1.as_path())
        {
            worst.0 = Reverse(score);
            path.clone_into(&mut worst.1);
        }
    }

    pub(crate) fn finish<E>(
        self,
        pattern: &Pattern,
        matcher: &mut Matcher,
        mut check: impl FnMut() -> Result<(), E>,
    ) -> Result<Vec<PathMatch>, E> {
        let mut characters = Vec::new();
        let mut matches = self.matches.into_vec();
        matches.sort_unstable();
        matches
            .into_iter()
            .map(|(Reverse(score), path)| {
                check()?;
                let text = Utf32Str::new(
                    path.to_str().expect("validated UTF-8 path"),
                    &mut characters,
                );
                let mut indices = Vec::new();
                pattern.indices(text, matcher, &mut indices);
                indices.sort_unstable();
                indices.dedup();
                Ok(PathMatch {
                    score,
                    path,
                    indices,
                })
            })
            .collect()
    }
}

pub(crate) fn normalized_path(path: &str) -> Cow<'_, str> {
    if std::path::MAIN_SEPARATOR == '/' || !path.contains(std::path::MAIN_SEPARATOR) {
        Cow::Borrowed(path)
    } else {
        Cow::Owned(path.replace(std::path::MAIN_SEPARATOR, "/"))
    }
}

/// Callers validate input and retain their authorization while ranking runs.
/// `check` supplies cancellation and the deadline without coupling this module to a host.
pub fn rank<P: AsRef<str>, E>(
    paths: impl IntoIterator<Item = Result<P, E>>,
    query: &str,
    max_results: usize,
    mut check: impl FnMut() -> Result<(), E>,
) -> Result<Ranking, E> {
    let pattern = Pattern::parse(query, CaseMatching::Ignore, Normalization::Smart);
    let mut matcher = Matcher::new(Config::DEFAULT.match_paths());
    check()?;
    let mut matches = TopMatches::new(max_results);
    let mut characters = Vec::new();
    let mut total_match_count = 0;
    let mut scanned_file_count = 0;
    for path in paths {
        check()?;
        let path = path?;
        scanned_file_count += 1;
        let path_text = normalized_path(path.as_ref());
        let score = if pattern.atoms.is_empty() {
            0
        } else {
            let text = Utf32Str::new(&path_text, &mut characters);
            let Some(score) = pattern.score(text, &mut matcher) else {
                continue;
            };
            score
        };
        total_match_count += 1;
        // Retain only the best paths; highlighting is needed only for the bounded result set.
        matches.push(score, Path::new(path_text.as_ref()));
    }
    let matches = matches.finish(&pattern, &mut matcher, &mut check)?;
    check()?;
    Ok(Ranking {
        matches,
        total_match_count,
        scanned_file_count,
    })
}
