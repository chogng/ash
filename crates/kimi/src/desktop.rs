//! Read-only access to the Kimi Desktop app's separate Kimi Code gateway connection.

use crate::KimiError;
use crate::KimiErrorKind;
use crate::kimi_request_error;
use ash_async_utils::CancellationToken;
use ash_client::OperationClient;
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
use zeroize::Zeroize;
use zeroize::Zeroizing;

const DESKTOP_GATEWAY: &str = "https://agent-gw.kimi.com/coding/v1";
const DESKTOP_CONFIG: &str = "kimi-desktop/daimon-share/daimon/runtime/kimi-code/config.toml";
const DISCONNECTED_KEY: &str = "provider/kimi-desktop/disconnected";

/// Reads the desktop-owned gateway credential afresh for each request.
/// Kimi Desktop remains responsible for rotating and deleting that credential.
pub struct KimiDesktop {
    config_path: PathBuf,
    secrets: Arc<dyn SecretStore>,
}

impl KimiDesktop {
    pub fn production(secrets: Arc<dyn SecretStore>) -> Option<Self> {
        dirs::data_dir().map(|data_dir| Self::at(data_dir.join(DESKTOP_CONFIG), secrets))
    }

    pub fn at(config_path: PathBuf, secrets: Arc<dyn SecretStore>) -> Self {
        Self {
            config_path,
            secrets,
        }
    }

    pub fn is_ready(&self) -> bool {
        self.credential().is_ok()
    }

    pub fn can_reconnect(&self) -> bool {
        self.desktop_credential().is_ok() && self.disconnected().is_ok_and(|value| value)
    }

    pub fn set_reuse_enabled(&self, enabled: bool) -> Result<(), KimiError> {
        let key = Self::disconnected_key();
        if enabled {
            self.desktop_credential()?;
            self.secrets.delete(&key).map(|_| ())
        } else {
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

    pub fn read_usage(
        &self,
        client: &dyn OperationClient,
        cancellation: &CancellationToken,
    ) -> Result<Option<crate::QuotaWindow>, KimiError> {
        let target = self.credential()?.target(RequestPurpose::Account);
        let usage = backend_client::kimi::Client::new(client, &target)
            .and_then(|client| client.read_desktop_usage(cancellation))
            .map_err(kimi_request_error)?;
        if target.binding().identity() != &self.credential()?.identity() {
            return Err(KimiError::with_kind(
                KimiErrorKind::AccountChanged,
                "Kimi Desktop connection changed",
            ));
        }
        Ok(usage)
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
        let credential = self.desktop_credential()?;
        if self.disconnected()? {
            return Err(KimiError::with_kind(
                KimiErrorKind::Authentication,
                "Kimi Desktop is disconnected in Ash",
            ));
        }
        Ok(credential)
    }

    fn desktop_credential(&self) -> Result<DesktopProvider, KimiError> {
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
        Ok(provider)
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
struct DesktopProvider {
    #[serde(rename = "type")]
    kind: String,
    base_url: String,
    api_key: String,
}

impl DesktopProvider {
    fn target(&self, purpose: RequestPurpose) -> ResolvedApiTarget {
        ResolvedApiTarget::new(
            DESKTOP_GATEWAY,
            vec![
                HttpHeader::new("Authorization", format!("Bearer {}", self.api_key)),
                HttpHeader::new("User-Agent", format!("Ash/{}", env!("CARGO_PKG_VERSION"))),
            ],
            ash_client::RequestBinding::new(purpose, self.identity()),
        )
    }

    fn identity(&self) -> RequestIdentity {
        RequestIdentity::connection("kimi-desktop", self.api_key.as_bytes())
    }
}

impl Drop for DesktopProvider {
    fn drop(&mut self) {
        self.api_key.zeroize();
    }
}

#[cfg(test)]
#[path = "desktop_tests.rs"]
mod tests;
