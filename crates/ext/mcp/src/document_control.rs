//! Host-only document permissions. Each installed server generation owns one
//! instance. Window grant IDs and thread identities never enter the plugin.
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::sync::Mutex;

/// Window bindings are random opaque handles. No local paths, tool names or
/// application commands can be selected by the caller.
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum DocumentRequest {
    Authorize {
        id: String,
        application: String,
    },
    CheckAccess {
        id: String,
    },
    Revoke {
        id: String,
    },
    Describe {},
    Connect {},
    Disconnect {
        id: String,
    },
    #[serde(rename_all = "camelCase")]
    Bind {
        id: String,
        session_id: String,
        thread_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        grant: Option<String>,
    },
}

impl DocumentRequest {
    pub(super) fn valid(&self) -> bool {
        let token = |value: &str| value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit());
        match self {
            Self::Describe {} | Self::Connect {} => true,
            Self::Authorize { id, application } => {
                token(id) && (1..=256).contains(&application.len())
            }
            Self::CheckAccess { id } | Self::Revoke { id } | Self::Disconnect { id } => token(id),
            Self::Bind {
                id,
                session_id,
                thread_id,
                grant,
            } => {
                token(id)
                    && grant.as_deref().is_none_or(token)
                    && (1..=512).contains(&session_id.len())
                    && (1..=512).contains(&thread_id.len())
            }
        }
    }
}

#[derive(Default)]
struct Access {
    retired: bool,
    grants: BTreeSet<String>,
    threads: BTreeMap<(String, String), Binding>,
}

struct Binding {
    id: String,
    handle: String,
    grant: Option<String>,
}

#[derive(Default)]
pub(crate) struct DocumentBindings {
    application: Option<String>,
    access: Mutex<Access>,
}

impl DocumentBindings {
    pub(super) fn new(application: Option<&str>) -> Self {
        Self {
            application: application.map(str::to_owned),
            ..Self::default()
        }
    }

    pub(super) fn authorize(&self, application: &str, id: String) -> Option<()> {
        if self.application.as_deref() != Some(application) {
            return None;
        }
        let mut access = self.access.lock().ok()?;
        (!access.retired && access.grants.insert(id)).then_some(())
    }

    pub(super) fn retire(&self) {
        if let Ok(mut access) = self.access.lock() {
            access.retired = true;
            access.grants.clear();
            access.threads.clear();
        }
    }

    // Withdraw authority for all chats in the window in one critical section.
    // Disconnecting each worker can take time or fail independently.
    pub(super) fn revoke(&self, id: &str) -> Option<()> {
        self.application.as_ref()?;
        let mut access = self.access.lock().ok()?;
        access.grants.remove(id);
        access
            .threads
            .retain(|_, binding| binding.grant.as_deref() != Some(id));
        Some(())
    }

    fn permits(&self, access: &Access, grant: Option<&str>) -> bool {
        if access.retired {
            return false;
        }
        match (&self.application, grant) {
            (Some(_), Some(id)) => access.grants.contains(id),
            (None, None) => true,
            _ => false,
        }
    }

    pub(super) fn can_bind(&self, grant: Option<&str>) -> bool {
        self.access
            .lock()
            .is_ok_and(|access| self.permits(&access, grant))
    }

    pub(super) fn bind(
        &self,
        session: String,
        thread: String,
        handle: String,
        grant: Option<String>,
    ) -> Option<String> {
        let mut access = self.access.lock().ok()?;
        let key = (session, thread);
        // A revocation may have overtaken the provider's bind response.
        if !self.permits(&access, grant.as_deref())
            || access.threads.contains_key(&key)
            || access
                .threads
                .values()
                .any(|binding| binding.handle == handle)
        {
            return None;
        }
        let mut nonce = [0u8; 16];
        getrandom::getrandom(&mut nonce).ok()?;
        let id = format!("{:032x}", u128::from_be_bytes(nonce));
        access.threads.insert(
            key,
            Binding {
                id: id.clone(),
                handle,
                grant,
            },
        );
        Some(id)
    }

    pub(super) fn disconnect(&self, id: &str) {
        if let Ok(mut access) = self.access.lock() {
            access.threads.retain(|_, binding| binding.handle != id);
        }
    }

    pub(crate) fn visible(&self, session: &str) -> bool {
        self.access
            .lock()
            .is_ok_and(|access| access.threads.keys().any(|(s, _)| s == session))
    }

    #[cfg(test)]
    fn handle(&self, session: &str, thread: &str) -> Option<String> {
        self.handle_for(session, thread, None)
    }

    pub(crate) fn handle_for(
        &self,
        session: &str,
        thread: &str,
        id: Option<&str>,
    ) -> Option<String> {
        let access = self.access.lock().ok()?;
        let binding = access
            .threads
            .get(&(session.to_owned(), thread.to_owned()))?;
        id.is_none_or(|id| id == binding.id)
            .then(|| binding.handle.clone())
    }
}

#[cfg(test)]
#[path = "document_control_tests.rs"]
mod tests;
