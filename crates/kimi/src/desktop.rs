//! Read-only access to the Kimi Desktop app's separate Kimi Code gateway connection.

use crate::KimiError;
use crate::KimiErrorKind;
use ash_client::RequestIdentity;
use ash_client::RequestPurpose;
use ash_client::ResolvedApiTarget;
use ash_http_client::HttpHeader;
use ash_secrets::{SecretKey, SecretStore, SecretValue};
use serde::Deserialize;
use sha2::Digest;
use sha2::Sha256;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::Mutex;
use zeroize::Zeroize;
use zeroize::Zeroizing;

#[path = "desktop_membership.rs"]
mod membership;
pub use membership::{DesktopUsage, MembershipRenewal};

const DESKTOP_GATEWAY: &str = "https://agent-gw.kimi.com/coding/v1";
const DESKTOP_CONFIG: &str = "kimi-desktop/daimon-share/daimon/runtime/kimi-code/config.toml";
const DISCONNECTED_KEY: &str = "provider/kimi-desktop/disconnected";

/// Reads the desktop-owned gateway credential afresh for each request.
/// Kimi Desktop remains responsible for rotating and deleting that credential.
pub struct KimiDesktop {
    config_path: PathBuf,
    secrets: Arc<dyn SecretStore>,
    renewal: Mutex<()>,
}

impl KimiDesktop {
    pub fn production(secrets: Arc<dyn SecretStore>) -> Option<Self> {
        dirs::data_dir().map(|data_dir| Self::at(data_dir.join(DESKTOP_CONFIG), secrets))
    }

    pub fn at(config_path: PathBuf, secrets: Arc<dyn SecretStore>) -> Self {
        Self {
            config_path,
            secrets,
            renewal: Mutex::new(()),
        }
    }

    pub fn is_ready(&self) -> bool {
        self.credential().is_ok()
    }

    pub fn can_reconnect(&self) -> bool {
        self.desktop_credential().is_ok() && self.disconnected().is_ok_and(|value| value)
    }

    pub async fn set_reuse_enabled(&self, enabled: bool) -> Result<(), KimiError> {
        let _guard = self.renewal.lock().await;
        let key = Self::disconnected_key();
        if enabled {
            self.desktop_credential()?;
            self.secrets.delete(&key).map(|_| ())
        } else {
            self.clear_membership()?;
            self.secrets.store(&key, &SecretValue::new(b"1".to_vec()))
        }
        .map_err(|_| KimiError::new("Kimi Desktop connection state is unavailable"))
    }

    fn disconnected_key() -> SecretKey {
        SecretKey::new(DISCONNECTED_KEY).expect("static Kimi Desktop connection key is valid")
    }

    fn disconnected(&self) -> Result<bool, KimiError> {
        self.secrets
            .load_confirmed(&Self::disconnected_key())
            .map(|value| value.is_some())
            .map_err(|_| KimiError::new("Kimi Desktop connection state is unavailable"))
    }

    pub fn api_target(&self) -> Result<ResolvedApiTarget, KimiError> {
        Ok(self.credential()?.target(RequestPurpose::Model))
    }

    /// Desktop publishes a separate search service. Never infer its key from the model.
    pub(crate) fn search_target(&self) -> Result<ResolvedApiTarget, KimiError> {
        let (model, source) = self.active_config()?;
        let unavailable = || KimiError::new("Kimi Desktop search service is unavailable");
        // Parse optional services separately so a missing or invalid service cannot break chat.
        let config: SearchConfig = toml::from_str(&source).map_err(|_| unavailable())?;
        let search = config.services.moonshot_search;
        if search.base_url.trim_end_matches('/') != format!("{DESKTOP_GATEWAY}/search")
            || search.api_key.trim().is_empty()
        {
            return Err(unavailable());
        }
        // A review is scoped to both credentials observed in this one read.
        let revision = Sha256::new()
            .chain_update(Sha256::digest(model.api_key.as_bytes()))
            .chain_update(search.api_key.as_bytes())
            .finalize();
        Ok(gateway_target(
            &search.api_key,
            RequestPurpose::Model,
            RequestIdentity::connection("kimi-desktop", &revision),
        ))
    }

    /// A digest separates model catalogs across credential rotations without storing the key.
    pub fn catalog_identity(&self) -> Result<String, KimiError> {
        let credential = self.credential()?;
        Ok(format!(
            "{:x}",
            Sha256::digest(credential.api_key.as_bytes())
        ))
    }

    fn credential(&self) -> Result<DesktopProvider, KimiError> {
        self.active_config().map(|(provider, _)| provider)
    }

    fn active_config(&self) -> Result<(DesktopProvider, Zeroizing<String>), KimiError> {
        let credential = self.desktop_credential()?;
        if self.disconnected()? {
            return Err(KimiError::with_kind(
                KimiErrorKind::Authentication,
                "Kimi Desktop is disconnected in Ash",
            ));
        }
        Ok(credential)
    }

    fn desktop_credential(&self) -> Result<(DesktopProvider, Zeroizing<String>), KimiError> {
        let source = Zeroizing::new(
            fs::read_to_string(&self.config_path)
                .map_err(|_| KimiError::new("Kimi Desktop connection is unavailable"))?,
        );
        let config: DesktopConfig = toml::from_str(&source)
            .map_err(|_| KimiError::new("Kimi Desktop connection is invalid"))?;
        let provider = config.providers.daimon_kimi_code;
        if provider.kind != "kimi"
            || provider.base_url.trim_end_matches('/') != DESKTOP_GATEWAY
            || provider.api_key.trim().is_empty()
        {
            return Err(KimiError::new("Kimi Desktop connection is invalid"));
        }
        Ok((provider, source))
    }
}

#[derive(Deserialize)]
struct DesktopConfig {
    providers: DesktopProviders,
}

#[derive(Deserialize)]
struct DesktopProviders {
    #[serde(rename = "daimon-kimi-code")]
    daimon_kimi_code: DesktopProvider,
}

#[derive(Deserialize)]
struct SearchConfig {
    services: DesktopServices,
}

#[derive(Deserialize)]
struct DesktopServices {
    moonshot_search: DesktopSearch,
}

#[derive(Deserialize)]
struct DesktopSearch {
    base_url: String,
    api_key: String,
}

impl Drop for DesktopSearch {
    fn drop(&mut self) {
        self.api_key.zeroize();
    }
}

#[derive(Deserialize)]
struct DesktopProvider {
    #[serde(rename = "type")]
    kind: String,
    base_url: String,
    api_key: String,
}

impl DesktopProvider {
    fn target(&self, purpose: RequestPurpose) -> ResolvedApiTarget {
        gateway_target(&self.api_key, purpose, self.identity())
    }

    fn identity(&self) -> RequestIdentity {
        RequestIdentity::connection("kimi-desktop", self.api_key.as_bytes())
    }
}

fn gateway_target(
    key: &str,
    purpose: RequestPurpose,
    identity: RequestIdentity,
) -> ResolvedApiTarget {
    ResolvedApiTarget::new(
        DESKTOP_GATEWAY,
        vec![
            HttpHeader::new("Authorization", format!("Bearer {key}")),
            HttpHeader::new("User-Agent", format!("Ash/{}", env!("CARGO_PKG_VERSION"))),
        ],
        ash_client::RequestBinding::new(purpose, identity),
    )
}

impl Drop for DesktopProvider {
    fn drop(&mut self) {
        self.api_key.zeroize();
    }
}

#[cfg(test)]
#[path = "desktop_tests.rs"]
mod tests;
