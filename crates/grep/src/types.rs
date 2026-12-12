use crate::Freshness;
use crate::IndexStats;
use crate::Match;
use std::fmt;
use std::path::PathBuf;

/// Ranked file names from the directory registration, with counts before truncation.
#[derive(Debug)]
pub struct FuzzyFileMatches {
    pub matches: Vec<FuzzyFileMatch>,
    pub total_match_count: usize,
    pub scanned_file_count: usize,
}

/// One root-relative file name with its relevance score and character highlights.
#[derive(Debug)]
pub struct FuzzyFileMatch {
    pub score: u32,
    pub path: PathBuf,
    pub indices: Vec<u32>,
}

/// Selects indexed search at application composition time. Ripgrep disables indexes;
/// Current and explicit-file queries always scan the filesystem regardless of this preference.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Backend {
    Ripgrep,
    Tgrep,
}

/// Current editor text replacing the corresponding file during one search only.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DocumentContent {
    pub path: PathBuf,
    pub text: String,
}

/// Index readiness describes corpus coverage, never a filesystem freshness guarantee.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct IndexStatus {
    pub enabled: bool,
    pub active: bool,
    pub indexing: bool,
    pub ready: bool,
    pub indexed_file_count: usize,
    pub watcher_active: bool,
}

/// Opaque caller identity used only to isolate paged jobs.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct Owner(u64);
impl Owner {
    pub const fn new(value: u64) -> Self {
        Self(value)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Page {
    pub matches: Vec<Match>,
    pub next_match: usize,
    pub completed: bool,
    pub limit_hit: bool,
    pub error: Option<String>,
    pub freshness: Option<Freshness>,
    pub index_stats: Option<IndexStats>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum JobError {
    InvalidInput,
    NotFound,
    NotOwner,
    Busy,
    Unavailable,
}
impl fmt::Display for JobError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "grep job: {self:?}")
    }
}
impl std::error::Error for JobError {}
