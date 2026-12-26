//! Load a complete, typed set of display choices once per program generation.
//! The exporter gets no input. Its output is never used to authorize commands.
use super::development_publication::invalid;
use super::extension_binary::ExtensionBinary;
use ash_app_server_protocol::protocol::connectors::ConnectorAvailableActionDto as Action;
use ash_app_server_protocol::protocol::connectors::ConnectorOAuthMethodDto as Method;
use serde::Deserialize;
use std::collections::BTreeMap;
use std::io;
use std::sync::Arc;

static PROGRAM: ExtensionBinary<Arc<Catalog>> = ExtensionBinary::new("ash-connectors-catalog");

#[derive(Clone, Copy, Deserialize, PartialOrd, Ord, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Capabilities {
    pub(super) mcp: bool,
    pub(super) browser: bool,
    pub(super) device: bool,
    pub(super) device_revoke: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Choices {
    capabilities: Capabilities,
    pub(super) oauth_methods: Vec<Method>,
    pub(super) disconnected: Vec<Action>,
    pub(super) connecting: Vec<Action>,
    pub(super) connected: Vec<Action>,
    pub(super) unavailable: Vec<Action>,
    pub(super) reauthorization_required: Vec<Action>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Export {
    version: u32,
    rows: Vec<Choices>,
}

pub(super) struct Catalog(BTreeMap<Capabilities, Choices>);

fn unique<T: PartialEq>(values: &[T]) -> bool {
    values
        .iter()
        .enumerate()
        .all(|(i, value)| !values[..i].contains(value))
}

impl Catalog {
    fn parse(data: &[u8]) -> io::Result<Self> {
        let export: Export = serde_json::from_slice(data)?;
        // Four booleans give exactly sixteen possible keys. Require each once.
        if export.version != 1 || export.rows.len() != 16 {
            return Err(invalid());
        }
        let mut rows = BTreeMap::new();
        for row in export.rows {
            if !unique(&row.oauth_methods)
                || ![
                    &row.disconnected,
                    &row.connecting,
                    &row.connected,
                    &row.unavailable,
                    &row.reauthorization_required,
                ]
                .into_iter()
                .all(|actions| unique(actions))
                || rows.insert(row.capabilities, row).is_some()
            {
                return Err(invalid());
            }
        }
        Ok(Self(rows))
    }

    pub(super) async fn current() -> io::Result<Arc<Self>> {
        PROGRAM.export(Self::parse).await
    }

    pub(super) fn choices(&self, capabilities: Capabilities) -> &Choices {
        &self.0[&capabilities]
    }
}

#[cfg(test)]
#[path = "connector_catalog_tests.rs"]
mod tests;
