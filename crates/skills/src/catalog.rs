mod entry;
mod managed;
mod scanner;
pub use managed::ManagedSkill;
mod snapshot;

pub use entry::{SkillAvailability, SkillCatalogEntry, SkillMetadata};
pub use snapshot::SkillCatalogSnapshot;

use crate::{SkillCatalogGeneration, SkillError, SkillErrorKind, SkillSourceId, SkillSourceRoot};
use scanner::scan_sources;
use std::collections::BTreeSet;
use std::sync::Arc;

/// Owner of controlled source handles and the latest immutable metadata-only projection.
#[derive(Debug)]
pub struct SkillCatalog {
    pub(crate) sources: Vec<SkillSourceRoot>,
    pub(crate) managed: Vec<ManagedSkill>,
    pub(crate) snapshot: Arc<SkillCatalogSnapshot>,
}

impl SkillCatalog {
    /// Performs the initial bounded scan of all supplied roots.
    pub fn discover(sources: Vec<SkillSourceRoot>) -> Result<Self, SkillError> {
        Self::discover_with_managed(sources, Vec::new())
    }

    /// A managed descriptor is valid only for the session snapshot provided by the host.
    pub fn discover_with_managed(
        mut sources: Vec<SkillSourceRoot>,
        managed: Vec<ManagedSkill>,
    ) -> Result<Self, SkillError> {
        let mut seen = BTreeSet::new();
        for skill in &managed {
            if !seen.insert(&skill.entry.id().source)
                || sources
                    .iter()
                    .any(|s| s.view().id() == &skill.entry.id().source)
            {
                return Err(SkillError::new(
                    SkillErrorKind::DuplicateSource,
                    "Duplicate managed Skill source",
                ));
            }
        }
        sources.sort_by(|left, right| left.view().id().cmp(right.view().id()));
        reject_duplicate_sources(&sources)?;
        let projection = scan(&sources, &managed);
        Ok(Self {
            sources,
            managed,
            snapshot: Arc::new(SkillCatalogSnapshot::new(
                SkillCatalogGeneration::INITIAL,
                projection.entries,
                projection.diagnostics,
            )),
        })
    }

    pub fn snapshot(&self) -> Arc<SkillCatalogSnapshot> {
        Arc::clone(&self.snapshot)
    }

    /// Rescans controlled roots and publishes a new generation only when visible metadata,
    /// content digests, availability, or diagnostics changed.
    pub fn refresh(&mut self) -> Arc<SkillCatalogSnapshot> {
        let projection = scan(&self.sources, &self.managed);
        if self
            .snapshot
            .same_projection(&projection.entries, &projection.diagnostics)
        {
            return Arc::clone(&self.snapshot);
        }
        self.snapshot = Arc::new(SkillCatalogSnapshot::new(
            self.snapshot.generation().next(),
            projection.entries,
            projection.diagnostics,
        ));
        Arc::clone(&self.snapshot)
    }
}

fn scan(sources: &[SkillSourceRoot], managed: &[ManagedSkill]) -> scanner::CatalogProjection {
    let mut projection = scan_sources(sources);
    if !managed.is_empty() {
        projection
            .entries
            .extend(managed.iter().map(|skill| skill.entry.clone()));
        projection.entries.sort_by(|a, b| a.id().cmp(b.id()));
    }
    projection
}

fn reject_duplicate_sources(sources: &[SkillSourceRoot]) -> Result<(), SkillError> {
    let mut ids = BTreeSet::<&SkillSourceId>::new();
    for source in sources {
        if !ids.insert(source.view().id()) {
            return Err(SkillError::new(
                SkillErrorKind::DuplicateSource,
                format!(
                    "skill source '{}' was registered more than once",
                    source.view().id()
                ),
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "catalog_tests.rs"]
mod tests;
