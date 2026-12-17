//! Session-scoped child-process settings. Only environment variables are persisted.
use crate::server::update_broker::UpdateBroker;
use ash_app_server_protocol::protocol::session::SessionResourceStop;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_secrets::SecretKey;
use ash_secrets::SecretStore;
use ash_secrets::SecretValue;
use core_api::CoreError;
use exec_server::execution::CommandEnvironment;
use exec_server::execution::SessionProtection;
use exec_server::execution::host_warn_only;
use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::OnceLock;
use std::sync::Weak;

/// Directory runtimes in one profile share live Session decisions, including
/// after the Session moves to another working directory.
pub(crate) type SessionProtections = Mutex<BTreeMap<SessionId, SessionMemory>>;

#[derive(Default)]
pub(crate) struct SessionMemory {
    protection: SessionProtection,
    stops: Vec<SessionResourceStop>,
}

impl UpdateBroker {
    pub(crate) fn record_resource_stop(
        &self,
        id: &SessionId,
        thread: &ThreadId,
        owner: &SessionProtection,
        used: u64,
        installed: u64,
    ) {
        let mut sessions = self
            .session_protections
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let Some(state) = sessions
            .get_mut(id)
            .filter(|state| &state.protection == owner)
        else {
            return;
        };
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        let timestamp = state
            .stops
            .last()
            .map_or(now, |last| now.max(last.stopped_at_unix_ms + 1));
        if state.stops.len() >= 32 {
            state.stops.remove(0);
        }
        state.stops.push(SessionResourceStop {
            thread_id: thread.clone(),
            stopped_at_unix_ms: timestamp,
            lifted: !state.protection.enabled(),
            used_gb: u32::try_from(used.div_ceil(1 << 30)).unwrap_or(u32::MAX),
            installed_gb: u32::try_from(installed.saturating_add(1 << 29) >> 30)
                .unwrap_or(u32::MAX),
        });
        let stops = state.stops.clone();
        drop(sessions);
        self.publish_resource_stops(id, stops);
    }
}

#[derive(Default)]
pub(crate) struct SessionEnvironments {
    pub(crate) tools_home: OnceLock<std::path::PathBuf>,
    store: OnceLock<Arc<dyn SecretStore>>,
    writes: Mutex<()>,
    protections: Arc<SessionProtections>,
    updates: Weak<UpdateBroker>,
}

impl SessionEnvironments {
    pub(crate) fn new(updates: &Arc<UpdateBroker>) -> Self {
        Self {
            protections: Arc::clone(&updates.session_protections),
            updates: Arc::downgrade(updates),
            ..Default::default()
        }
    }

    pub(crate) fn resource_stops(&self, id: &SessionId) -> Option<Vec<SessionResourceStop>> {
        let sessions = self.protections.lock().unwrap_or_else(|e| e.into_inner());
        let state = sessions.get(id)?;
        (!state.stops.is_empty()).then(|| state.stops.clone())
    }

    pub(crate) fn allow_high_memory(&self, id: &SessionId, thread: &ThreadId, at: u64) -> bool {
        if host_warn_only() {
            return false;
        }
        let mut sessions = self.protections.lock().unwrap_or_else(|e| e.into_inner());
        let Some(state) = sessions.get_mut(id) else {
            return false;
        };
        if !state
            .stops
            .iter()
            .any(|stop| &stop.thread_id == thread && stop.stopped_at_unix_ms == at)
        {
            return false;
        }
        if state.protection.enabled() {
            state.protection.allow_high_memory();
            for stop in &mut state.stops {
                stop.lifted = true;
            }
            let stops = state.stops.clone();
            drop(sessions);
            if let Some(updates) = self.updates.upgrade() {
                updates.publish_resource_stops(id, stops);
            }
        }
        true
    }

    pub(crate) fn command_environment(
        &self,
        session_id: Option<&SessionId>,
        thread_id: Option<&ThreadId>,
    ) -> Result<CommandEnvironment, CoreError> {
        let mut environment = self.load(session_id)?;
        if let (Some(id), Some(thread)) = (session_id, thread_id)
            && !host_warn_only()
        {
            let protection = self
                .protections
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .entry(id.clone())
                .or_default()
                .protection
                .clone();
            let owner = protection.clone();
            let updates = self.updates.clone();
            let id = id.clone();
            let thread = thread.clone();
            environment.protection = Some(protection.for_command(move |used, installed| {
                if let Some(updates) = updates.upgrade() {
                    updates.record_resource_stop(&id, &thread, &owner, used, installed);
                }
            }));
        }
        Ok(environment)
    }

    pub(crate) fn bind(&self, store: Arc<dyn SecretStore>) {
        assert!(
            self.store.set(store).is_ok(),
            "profile secret store bound twice"
        );
    }

    fn key(session_id: &SessionId) -> Result<SecretKey, CoreError> {
        SecretKey::new(format!("session.environment.v1:{}", session_id.as_str()))
            .map_err(|_| storage_error())
    }

    pub(crate) fn validate(&self, values: &BTreeMap<String, String>) -> Result<(), CoreError> {
        let mut names = std::collections::BTreeSet::new();
        let invalid = values.len() > 256
            || values
                .iter()
                .map(|(name, value)| name.len() + value.len())
                .sum::<usize>()
                > 128 * 1024
            || values.iter().any(|(name, value)| {
                let mut bytes = name.bytes();
                let upper = name.to_ascii_uppercase();
                !bytes
                    .next()
                    .is_some_and(|byte| byte.is_ascii_alphabetic() || byte == b'_')
                    || !bytes.all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
                    || name.len() > 256
                    || value.len() > 32 * 1024
                    || value.contains('\0')
                    || (cfg!(windows) && !names.insert(upper.clone()))
                    || upper == "AI_AGENT"
                    || upper.starts_with("ASH_")
                    || upper.starts_with("DYLD_")
                    || upper.starts_with("LD_")
                    || matches!(
                        upper.as_str(),
                        "TMPDIR"
                            | "TMP"
                            | "TEMP"
                            | "HTTP_PROXY"
                            | "HTTPS_PROXY"
                            | "ALL_PROXY"
                            | "NO_PROXY"
                    )
            });
        if invalid {
            return Err(CoreError::InvalidInput(
                "Session environment variables contain invalid or reserved entries".into(),
            ));
        }
        if !values.is_empty() {
            self.store
                .get()
                .ok_or_else(storage_error)?
                .check_availability()
                .map_err(|_| storage_error())?;
        }
        Ok(())
    }

    fn profile_key(id: &str) -> Result<SecretKey, CoreError> {
        let uuid = id
            .strip_prefix("sessions.environment.profile.")
            .filter(|uuid| {
                uuid.len() == 36
                    && uuid.bytes().enumerate().all(|(index, byte)| {
                        if matches!(index, 8 | 13 | 18 | 23) {
                            byte == b'-'
                        } else {
                            byte.is_ascii_hexdigit()
                        }
                    })
            })
            .ok_or_else(|| {
                CoreError::InvalidInput("Invalid Session environment profile ID".into())
            })?;
        SecretKey::new(format!("profile.session-environment.v1:{uuid}"))
            .map_err(|_| storage_error())
    }

    pub(crate) fn save_profile(
        &self,
        id: &str,
        values: &BTreeMap<String, String>,
    ) -> Result<(), CoreError> {
        let key = Self::profile_key(id)?;
        self.validate(values)?;
        let store = self.store.get().ok_or_else(storage_error)?;
        let encoded = serde_json::to_vec(values).map_err(|_| storage_error())?;
        store
            .store(&key, &SecretValue::new(encoded))
            .map_err(|_| storage_error())
    }

    pub(crate) fn read_profile(
        &self,
        id: &str,
    ) -> Result<Option<BTreeMap<String, String>>, CoreError> {
        let key = Self::profile_key(id)?;
        let store = self.store.get().ok_or_else(storage_error)?;
        store
            .load(&key)
            .map_err(|_| storage_error())?
            .map(|secret| serde_json::from_slice(secret.expose()).map_err(|_| storage_error()))
            .transpose()
    }

    pub(crate) fn install(
        &self,
        session_id: &SessionId,
        requested: Option<BTreeMap<String, String>>,
    ) -> Result<(), CoreError> {
        let Some(store) = self.store.get() else {
            return if requested.is_some() {
                Err(storage_error())
            } else {
                Ok(())
            };
        };
        let _guard = self.writes.lock().map_err(|_| storage_error())?;
        let key = Self::key(session_id)?;
        let requested = requested.filter(|values| !values.is_empty());
        if let Some(existing) = store.load(&key).map_err(|_| storage_error())? {
            let existing: BTreeMap<String, String> =
                serde_json::from_slice(existing.expose()).map_err(|_| storage_error())?;
            return if requested.as_ref() == Some(&existing) {
                Ok(())
            } else {
                Err(CoreError::CommandConflict)
            };
        }
        if let Some(values) = requested {
            let encoded = serde_json::to_vec(&values).map_err(|_| storage_error())?;
            store
                .store(&key, &SecretValue::new(encoded))
                .map_err(|_| storage_error())?;
        }
        Ok(())
    }

    pub(crate) fn load(
        &self,
        session_id: Option<&SessionId>,
    ) -> Result<CommandEnvironment, CoreError> {
        let Some(session_id) = session_id else {
            return Ok(CommandEnvironment::default());
        };
        let variables = if let Some(store) = self.store.get() {
            store
                .load(&Self::key(session_id)?)
                .map_err(|_| storage_error())?
                .map(|value| serde_json::from_slice(value.expose()).map_err(|_| storage_error()))
                .transpose()?
                .unwrap_or_default()
        } else {
            BTreeMap::new()
        };
        Ok(CommandEnvironment {
            variables,
            protection: None,
        })
    }

    pub(crate) fn delete(&self, session_id: &SessionId) -> Result<(), CoreError> {
        if let Some(state) = self
            .protections
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(session_id)
        {
            state.protection.session_deleted();
        }
        if let Some(store) = self.store.get() {
            store
                .delete(&Self::key(session_id)?)
                .map_err(|_| storage_error())?;
        }
        Ok(())
    }
}

fn storage_error() -> CoreError {
    CoreError::Execution("Session environment secret storage is unavailable".into())
}

#[cfg(test)]
#[path = "session_environment_tests.rs"]
mod tests;
