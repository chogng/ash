//! Active write generations belong to the host connection, never to a persisted catalogue row.
use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::sync::Mutex;

use super::ArtifactCatalogError;

#[derive(Default)]
pub struct ArtifactWriters {
    active: Mutex<HashMap<String, (u64, String)>>,
}

impl ArtifactWriters {
    pub fn claim(
        &self,
        owner: u64,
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
            .retain(|_, (id, _)| *id != owner);
    }
}

#[cfg(test)]
mod tests {
    use super::ArtifactWriters;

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
