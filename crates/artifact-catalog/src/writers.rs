//! A resource has one live window or native task owner in the entire profile.
use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::sync::Arc;
use std::sync::Mutex;

use super::ArtifactCatalogError;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ArtifactWriter {
    Connection(u64),
    Native,
}

/// A native lease always releases its own generation, including on future cancellation.
pub struct NativeLease {
    writers: Arc<ArtifactWriters>,
    resource: String,
    generation: String,
}

impl NativeLease {
    pub fn generation(&self) -> &str {
        &self.generation
    }

    /// Retire before notifying the next window. A delayed Drop cannot retire a
    /// newer writer because the generation is part of the comparison.
    pub fn release(&self) {
        self.writers
            .retire(ArtifactWriter::Native, &self.resource, &self.generation);
    }

    pub fn is_current(&self) -> bool {
        self.writers
            .active
            .lock()
            .unwrap()
            .get(&self.resource)
            .is_some_and(|(owner, generation)| {
                *owner == ArtifactWriter::Native && generation == &self.generation
            })
    }
}

impl Drop for NativeLease {
    fn drop(&mut self) {
        self.release();
    }
}

#[derive(Default)]
pub struct ArtifactWriters {
    active: Mutex<HashMap<String, (ArtifactWriter, String)>>,
}

impl ArtifactWriters {
    pub fn claim(
        &self,
        owner: u64,
        resource: String,
    ) -> Result<Option<String>, ArtifactCatalogError> {
        self.acquire(ArtifactWriter::Connection(owner), resource)
    }

    pub fn owner(&self, resource: &str) -> Option<ArtifactWriter> {
        self.active.lock().unwrap().get(resource).map(|(id, _)| *id)
    }

    pub fn claim_native(
        self: &Arc<Self>,
        resource: &str,
    ) -> Result<Option<NativeLease>, ArtifactCatalogError> {
        Ok(self
            .acquire(ArtifactWriter::Native, resource.into())?
            .map(|generation| NativeLease {
                writers: self.clone(),
                resource: resource.into(),
                generation,
            }))
    }

    fn acquire(
        &self,
        owner: ArtifactWriter,
        resource: String,
    ) -> Result<Option<String>, ArtifactCatalogError> {
        if resource.is_empty() || resource.len() > 8192 || resource.chars().any(char::is_control) {
            return Err(ArtifactCatalogError::Invalid);
        }
        let mut active = self.active.lock().unwrap();
        let Entry::Vacant(entry) = active.entry(resource) else {
            return Ok(None);
        };
        let generation = uuid::Uuid::new_v4().to_string();
        entry.insert((owner, generation.clone()));
        Ok(Some(generation))
    }

    pub fn release(&self, owner: u64, resource: &str, generation: &str) {
        self.retire(ArtifactWriter::Connection(owner), resource, generation);
    }

    fn retire(&self, owner: ArtifactWriter, resource: &str, generation: &str) {
        let mut active = self.active.lock().unwrap();
        if active
            .get(resource)
            .is_some_and(|(id, value)| *id == owner && value == generation)
        {
            active.remove(resource);
        }
    }

    pub fn disconnect(&self, owner: u64) {
        self.active
            .lock()
            .unwrap()
            .retain(|_, (id, _)| *id != ArtifactWriter::Connection(owner));
    }
}

#[cfg(test)]
mod tests {
    use super::ArtifactWriters;

    #[test]
    fn native_and_window_writers_cannot_overtake_each_other() {
        let writers = super::Arc::new(ArtifactWriters::default());
        let key = "profile/canvas";
        let generation = writers.claim(9, key.into()).unwrap().unwrap();
        assert!(writers.claim_native(key).unwrap().is_none());
        writers.disconnect(9);
        let lease = writers.claim_native(key).unwrap().unwrap();
        writers.release(9, key, lease.generation());
        writers.disconnect(9);
        assert!(lease.is_current());
        assert!(writers.claim(9, key.into()).unwrap().is_none());
        assert!(writers.claim_native(key).unwrap().is_none());
        lease.release();
        assert!(!lease.is_current());
        let next = writers.claim(9, key.into()).unwrap().unwrap();
        drop(lease);
        writers.release(9, key, &generation);
        assert_eq!(
            writers.owner(key),
            Some(super::ArtifactWriter::Connection(9))
        );
        writers.release(9, key, &next);
        assert_eq!(writers.owner(key), None);
    }

    #[test]
    fn stale_releases_and_other_connections_cannot_retire_a_new_writer() {
        let claims = ArtifactWriters::default();
        let key = "profile-a/board";
        let claim = |id| claims.claim(id, key.into()).unwrap();
        let first = claim(1).unwrap();
        assert!(claim(1).is_none());
        assert!(claim(2).is_none());
        assert!(claims.claim(2, "profile-b/board".into()).unwrap().is_some());
        claims.release(2, key, &first);
        assert!(claim(2).is_none());
        claims.release(1, key, &first);
        let second = claim(1).unwrap();
        assert_ne!(first, second);
        claims.release(1, key, &first);
        assert!(claim(2).is_none());
        claims.disconnect(1);
        assert!(claim(2).is_some());
        assert!(claims.claim(1, "profile-b/board".into()).unwrap().is_none());
        assert!(claims.claim(1, String::new()).is_err());
    }
}
