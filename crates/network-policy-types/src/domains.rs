use serde::Deserialize;
use serde::Deserializer;
use serde::Serialize;
use serde::Serializer;
use serde::de::MapAccess;
use serde::de::Visitor;
use std::collections::BTreeMap;
use std::fmt;

/// Relative order determines the strongest permission for one pattern.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NetworkDomainPermission {
    None,
    Allow,
    Deny,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NetworkDomainPermissionEntry {
    pub pattern: String,
    pub permission: NetworkDomainPermission,
}

/// Layers can repeat a selector in memory. The wire format is a single map.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct NetworkDomainPermissions {
    pub entries: Vec<NetworkDomainPermissionEntry>,
}

fn record<K: Ord>(
    permissions: &mut BTreeMap<K, NetworkDomainPermission>,
    pattern: K,
    permission: NetworkDomainPermission,
) {
    permissions
        .entry(pattern)
        .and_modify(|current| *current = (*current).max(permission))
        .or_insert(permission);
}

impl NetworkDomainPermissions {
    fn by_pattern(&self) -> BTreeMap<&str, NetworkDomainPermission> {
        let mut permissions = BTreeMap::new();
        for entry in &self.entries {
            record(&mut permissions, entry.pattern.as_str(), entry.permission);
        }
        permissions
    }

    /// Retain the first position of each pattern even if a later layer tightens it.
    pub fn effective_entries(&self) -> Vec<NetworkDomainPermissionEntry> {
        let mut permissions = self.by_pattern();
        self.entries
            .iter()
            .filter_map(|entry| {
                let permission = permissions.remove(entry.pattern.as_str())?;
                Some(NetworkDomainPermissionEntry {
                    pattern: entry.pattern.clone(),
                    permission,
                })
            })
            .collect()
    }
}

impl Serialize for NetworkDomainPermissions {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.by_pattern().serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for NetworkDomainPermissions {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct DomainMap;

        impl<'de> Visitor<'de> for DomainMap {
            type Value = NetworkDomainPermissions;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a map from host patterns to network permissions")
            }

            fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Self::Value, M::Error> {
                // Resolve repeated wire keys before a map deserializer can discard a denial.
                let mut permissions = BTreeMap::new();
                while let Some((pattern, permission)) = map.next_entry::<String, _>()? {
                    record(&mut permissions, pattern, permission);
                }
                Ok(NetworkDomainPermissions {
                    entries: permissions
                        .into_iter()
                        .map(|(pattern, permission)| NetworkDomainPermissionEntry {
                            pattern,
                            permission,
                        })
                        .collect(),
                })
            }
        }

        deserializer.deserialize_map(DomainMap)
    }
}
