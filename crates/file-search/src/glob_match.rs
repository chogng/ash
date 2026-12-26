//! Glob contract shared by the ripgrep walk and tgrep's file catalog.

use ignore::overrides::Override;
use ignore::overrides::OverrideBuilder;
use serde::Deserialize;
use serde::Serialize;
use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::path::Component;
use std::path::Path;
use std::path::PathBuf;
use std::time::SystemTime;

/// Patterns are relative to the authorized root, even for a narrower scope.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct GlobQuery {
    pub scope: PathBuf,
    pub include_patterns: Vec<String>,
    pub exclude_patterns: Vec<String>,
    pub required_pattern: Option<String>,
    pub max_results: usize,
}

/// Newest files first, with ascending relative paths breaking ties.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct GlobResult {
    pub paths: Vec<PathBuf>,
    pub total_matches: usize,
}

pub(crate) fn relative(path: &Path) -> bool {
    path.components()
        .all(|part| matches!(part, Component::Normal(_) | Component::CurDir))
}

pub(crate) fn overrides(
    root: &Path,
    includes: &[String],
    excludes: &[String],
) -> Result<Override, String> {
    if includes.len() > 64 || excludes.len() > 64 {
        return Err("too many file search patterns".into());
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
                return Err("glob must be a relative include or exclude".into());
            }
            overrides
                .add(&format!("{prefix}{pattern}"))
                .map_err(|error| error.to_string())?;
        }
    }
    overrides.build().map_err(|error| error.to_string())
}

impl GlobQuery {
    pub(crate) fn filters(&self, root: &Path) -> Result<(Override, Option<Override>), String> {
        if !(1..=5000).contains(&self.max_results) || !relative(&self.scope) {
            return Err("invalid file-search scope or limits".into());
        }
        let filter = overrides(root, &self.include_patterns, &self.exclude_patterns)?;
        let required = self
            .required_pattern
            .as_ref()
            .map(|pattern| overrides(root, std::slice::from_ref(pattern), &[]))
            .transpose()?;
        Ok((filter, required))
    }
}

#[derive(Default)]
pub(crate) struct Newest {
    pub(crate) paths: BinaryHeap<(Reverse<Option<SystemTime>>, PathBuf)>,
    pub(crate) total: usize,
}

impl Newest {
    pub(crate) fn push(&mut self, path: &Path, modified: Option<SystemTime>, limit: usize) {
        let modified = Reverse(modified);
        self.total += 1;
        if self.paths.len() < limit {
            self.paths.push((modified, path.to_path_buf()));
        } else if let Some(mut worst) = self.paths.peek_mut()
            && (modified, path) < (worst.0, worst.1.as_path())
        {
            *worst = (modified, path.to_path_buf());
        }
    }

    pub(crate) fn finish(self) -> GlobResult {
        GlobResult {
            paths: self
                .paths
                .into_sorted_vec()
                .into_iter()
                .map(|(_, path)| path)
                .collect(),
            total_matches: self.total,
        }
    }
}
