use crate::SecretKey;
use crate::SecretStoreError;
use crate::SecretStoreErrorKind;
use crate::SecretValue;

/// Result of deleting an exact secret key.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DeleteSecretOutcome {
    Deleted,
    NotFound,
}

/// Profile persistence chosen by the host default or an explicit user selection, never as an error fallback.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SecretStorageMode {
    Encrypted,
    File,
}

/// The facility currently serving credentials; a fallback retains its redacted cause.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SecretPersistence {
    Persisted,
    InMemory {
        reason: Option<SecretStoreErrorKind>,
    },
}

/// Persists opaque secret values for domain runtimes.
///
/// Implementations are expected to provide complete load/store/delete behavior, isolate Ash's
/// namespace from other products, sanitize all errors, and never copy secret values into ordinary
/// configuration, logs, telemetry, command arguments, or durable product events.
pub trait SecretStore: Send + Sync {
    fn load_confirmed_async(
        self: std::sync::Arc<Self>,
        key: SecretKey,
    ) -> std::pin::Pin<Box<dyn Future<Output = Result<Option<SecretValue>, SecretStoreError>> + Send>>
    where
        Self: 'static,
    {
        Box::pin(async move { blocking::unblock(move || self.load_confirmed(&key)).await })
    }
    fn store_async(
        self: std::sync::Arc<Self>,
        key: SecretKey,
        value: SecretValue,
    ) -> std::pin::Pin<Box<dyn Future<Output = Result<(), SecretStoreError>> + Send>>
    where
        Self: 'static,
    {
        Box::pin(async move { blocking::unblock(move || self.store(&key, &value)).await })
    }
    fn delete_async(
        self: std::sync::Arc<Self>,
        key: SecretKey,
    ) -> std::pin::Pin<Box<dyn Future<Output = Result<DeleteSecretOutcome, SecretStoreError>> + Send>>
    where
        Self: 'static,
    {
        Box::pin(async move { blocking::unblock(move || self.delete(&key)).await })
    }
    fn persistence(&self) -> Result<SecretPersistence, SecretStoreError> {
        Ok(SecretPersistence::Persisted)
    }

    /// Retries durable storage after an explicit user recovery action.
    fn restore_persistence(&self) -> Result<(), SecretStoreError> {
        self.check_availability()
    }

    /// Reports configurable profile persistence; injected stores need not expose a choice.
    fn storage_mode(&self) -> Result<Option<SecretStorageMode>, SecretStoreError> {
        Ok(None)
    }

    /// Migrates existing values before applying an explicitly requested persistence change.
    fn set_storage_mode(&self, _: SecretStorageMode) -> Result<(), SecretStoreError> {
        Err(unavailable())
    }

    /// Checks the backing facility without exposing keys or secret values.
    ///
    /// Durable backends may initialize encryption and resume a pending migration. Availability
    /// is an observation, not a guarantee that a subsequent operation will succeed.
    fn check_availability(&self) -> Result<(), SecretStoreError> {
        Ok(())
    }

    fn load(&self, key: &SecretKey) -> Result<Option<SecretValue>, SecretStoreError>;

    /// Checks keys in input order without returning secret values. A failed batch
    /// gives no information about individual keys.
    fn presence(&self, keys: &[SecretKey]) -> Result<Vec<bool>, SecretStoreError> {
        keys.iter()
            .map(|key| self.load(key).map(|value| value.is_some()))
            .collect()
    }

    /// Reads a secret when its presence or absence can be determined. A fallback store must
    /// return an error if the backing value is unreadable and no session change supersedes it.
    fn load_confirmed(&self, key: &SecretKey) -> Result<Option<SecretValue>, SecretStoreError> {
        self.load(key)
    }

    fn store(&self, key: &SecretKey, value: &SecretValue) -> Result<(), SecretStoreError>;

    fn delete(&self, key: &SecretKey) -> Result<DeleteSecretOutcome, SecretStoreError>;
}

/// Explicitly rejects secret access when a host has no configured secure facility.
#[derive(Default)]
pub struct UnavailableSecretStore;

impl SecretStore for UnavailableSecretStore {
    fn check_availability(&self) -> Result<(), SecretStoreError> {
        Err(unavailable())
    }

    fn load(&self, _: &SecretKey) -> Result<Option<SecretValue>, SecretStoreError> {
        Err(unavailable())
    }

    fn store(&self, _: &SecretKey, _: &SecretValue) -> Result<(), SecretStoreError> {
        Err(unavailable())
    }

    fn delete(&self, _: &SecretKey) -> Result<DeleteSecretOutcome, SecretStoreError> {
        Err(unavailable())
    }
}

fn unavailable() -> SecretStoreError {
    SecretStoreError::new(
        SecretStoreErrorKind::BackendUnavailable,
        "secret store unavailable",
    )
}
