use crate::credential::TokenCredential;
use crate::credential::TokenResponse;
use crate::maintenance::credential_io;
use crate::oauth::ChatGptError;
use serde::Deserialize;
use serde::Serialize;
use sha2::Digest;
use std::fs;
use std::io::Read;
use std::io::Write;
use std::path::Path;
use std::path::PathBuf;
use zeroize::Zeroize;
use zeroize::Zeroizing;

const MAX_AUTH_BYTES: u64 = 1024 * 1024;

/// Uses CODEX_HOME when configured, otherwise the user's ~/.codex directory.
pub fn codex_home() -> Result<PathBuf, ChatGptError> {
    if let Some(value) = std::env::var("CODEX_HOME")
        .ok()
        .filter(|value| !value.is_empty())
    {
        return configured_home(Path::new(&value));
    }
    dirs::home_dir()
        .map(|home| home.join(".codex"))
        .ok_or_else(|| ChatGptError::new("the user's Codex home is unavailable"))
}

fn configured_home(path: &Path) -> Result<PathBuf, ChatGptError> {
    // Codex requires an explicitly configured home to exist, and canonicalizes it.
    // Its default ~/.codex directory may be absent until the first login.
    if !fs::metadata(path)
        .map_err(|_| ChatGptError::new("CODEX_HOME must point to an existing directory"))?
        .is_dir()
    {
        return Err(ChatGptError::new("CODEX_HOME must point to a directory"));
    }
    path.canonicalize()
        .map_err(|_| ChatGptError::new("CODEX_HOME could not be resolved"))
}

/// Owns Codex-compatible storage and guarded credential updates.
#[derive(Clone)]
pub(crate) struct CodexAuthStore {
    home: PathBuf,
}

#[derive(Clone, Eq, PartialEq)]
enum CredentialLocation {
    File,
    Keyring(String),
}

pub(crate) struct AuthWriteGuard {
    _file: fs::File,
}

pub(crate) struct AuthSnapshot {
    pub(crate) credential: TokenCredential,
    location: CredentialLocation,
    document: serde_json::Value,
}

impl Drop for AuthSnapshot {
    fn drop(&mut self) {
        clear_json(&mut self.document);
    }
}

fn clear_json(value: &mut serde_json::Value) {
    match value {
        serde_json::Value::String(text) => text.zeroize(),
        serde_json::Value::Array(values) => values.iter_mut().for_each(clear_json),
        serde_json::Value::Object(values) => values.values_mut().for_each(clear_json),
        _ => {}
    }
}

impl AuthSnapshot {
    pub(crate) fn refresh_token(&self) -> Option<&str> {
        self.document
            .get("tokens")?
            .get("refresh_token")?
            .as_str()
            .filter(|token| !token.trim().is_empty())
    }
}

#[derive(Clone, Copy)]
pub(crate) enum LoginWrite {
    Create,
    Replace { revision: [u8; 32] },
}

struct AuthRead {
    config: AuthConfig,
    location: CredentialLocation,
    bytes: Option<Zeroizing<Vec<u8>>>,
}

#[derive(Default, Deserialize)]
struct AuthConfig {
    #[serde(default)]
    cli_auth_credentials_store: StoreMode,
    #[serde(default)]
    features: AuthFeatures,
    forced_login_method: Option<String>,
    forced_chatgpt_workspace_id: Option<String>,
}

#[derive(Deserialize)]
struct AuthFeatures {
    #[serde(default = "default_secret_storage")]
    secret_auth_storage: bool,
}

impl Default for AuthFeatures {
    fn default() -> Self {
        Self {
            secret_auth_storage: default_secret_storage(),
        }
    }
}

fn default_secret_storage() -> bool {
    cfg!(windows)
}

#[derive(Clone, Copy, Default, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum StoreMode {
    #[default]
    File,
    Keyring,
    Auto,
    Ephemeral,
}

// Compatibility contract: codex-rs/login/src/auth/storage.rs::AuthDotJson and
// login/src/token_data.rs::TokenData. Read only access/identity data; deliberately
// do not deserialize or retain the stored refresh token.
#[derive(Deserialize)]
struct AuthFile {
    auth_mode: Option<String>,
    last_refresh: Option<String>,
    #[serde(default, rename = "OPENAI_API_KEY", deserialize_with = "is_present")]
    has_api_key: bool,
    #[serde(
        default,
        rename = "personal_access_token",
        deserialize_with = "is_present"
    )]
    has_personal_token: bool,
    #[serde(default, rename = "bedrock_api_key", deserialize_with = "is_present")]
    has_bedrock_key: bool,
    #[serde(
        default,
        rename = "bedrock_access_keys",
        deserialize_with = "is_present"
    )]
    has_bedrock_access_keys: bool,
    tokens: Option<ReadTokens>,
}

fn is_present<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<bool, D::Error> {
    Option::<serde::de::IgnoredAny>::deserialize(deserializer).map(|value| value.is_some())
}

#[derive(Deserialize)]
struct ReadTokens {
    #[serde(default, rename = "refresh_token", deserialize_with = "is_present")]
    refresh_available: bool,
    id_token: String,
    access_token: String,
    account_id: Option<String>,
}

impl Drop for ReadTokens {
    fn drop(&mut self) {
        self.id_token.zeroize();
        self.access_token.zeroize();
        self.account_id.zeroize();
    }
}

#[derive(Serialize)]
struct NewAuth<'a> {
    auth_mode: &'static str,
    #[serde(rename = "OPENAI_API_KEY")]
    api_key: Option<&'static str>,
    tokens: NewTokens<'a>,
    last_refresh: String,
}

#[derive(Serialize)]
struct NewTokens<'a> {
    id_token: &'a str,
    access_token: &'a str,
    refresh_token: &'a str,
    account_id: Option<&'a str>,
}

impl CodexAuthStore {
    pub(crate) fn new(home: PathBuf) -> Self {
        Self { home }
    }

    pub(crate) fn codex_model_cache_path(&self) -> Option<PathBuf> {
        let config_path = self.home.join("config.toml");
        if config_path.is_file() {
            let config = std::fs::read_to_string(config_path).ok()?;
            let config: toml::Value = toml::from_str(&config).ok()?;
            // Codex may share this login while routing its model list to a custom provider.
            let provider = config.get("model_provider").and_then(toml::Value::as_str);
            if provider.is_some_and(|provider| provider != "openai")
                || config
                    .get("model_providers")
                    .and_then(|providers| providers.get("openai"))
                    .is_some()
            {
                return None;
            }
        }
        Some(self.home.join("models_cache.json"))
    }

    async fn config(&self) -> Result<AuthConfig, ChatGptError> {
        let store = self.clone();
        credential_io(move || store.read_config()).await
    }

    fn read_config(&self) -> Result<AuthConfig, ChatGptError> {
        let Some(bytes) = read_file_sync(&self.home.join("config.toml"))? else {
            return Ok(AuthConfig::default());
        };
        let text = std::str::from_utf8(&bytes)
            .map_err(|_| ChatGptError::new("Codex auth configuration is invalid"))?;
        toml::from_str(text).map_err(|_| ChatGptError::new("Codex auth configuration is invalid"))
    }

    fn read_location(
        &self,
        config: &AuthConfig,
    ) -> Result<(CredentialLocation, Option<Zeroizing<Vec<u8>>>), ChatGptError> {
        let path = self.home.join("auth.json");
        match config.cli_auth_credentials_store {
            StoreMode::File => Ok((CredentialLocation::File, read_auth_file(&path)?)),
            StoreMode::Ephemeral => Err(ChatGptError::new(
                "Codex uses process-only authentication; it has no reusable local credential",
            )),
            StoreMode::Keyring | StoreMode::Auto => {
                if config.features.secret_auth_storage {
                    return Err(ChatGptError::new(
                        "Codex encrypted auth storage is not supported for read-only reuse",
                    ));
                }
                let home = self.home.clone();
                let canonical = fs::canonicalize(&home).unwrap_or(home);
                let digest = sha2::Sha256::digest(canonical.to_string_lossy().as_bytes());
                let key = format!("cli|{}", &format!("{digest:x}")[..16]);
                let value = ash_keyring_store::read_credential("Codex Auth", &key)
                    .map_err(|_| ChatGptError::new("Codex keyring credentials could not be read; no other credential store was used"))?;
                match value {
                    Some(value) => Ok((
                        CredentialLocation::Keyring(key),
                        Some(Zeroizing::new(value.expose().to_vec())),
                    )),
                    None if config.cli_auth_credentials_store == StoreMode::Auto => {
                        Ok((CredentialLocation::File, read_auth_file(&path)?))
                    }
                    None => Ok((CredentialLocation::Keyring(key), None)),
                }
            }
        }
    }

    // Resolve the storage policy and take the entire bounded observation on
    // one blocking worker. Every call rechecks the selected source.
    fn observe(&self) -> Result<AuthRead, ChatGptError> {
        let config = self.read_config()?;
        let (location, bytes) = self.read_location(&config)?;
        Ok(AuthRead {
            config,
            location,
            bytes,
        })
    }

    async fn observe_async(&self) -> Result<AuthRead, ChatGptError> {
        let store = self.clone();
        credential_io(move || store.observe()).await
    }

    pub(crate) async fn load(&self) -> Result<Option<TokenCredential>, ChatGptError> {
        let store = self.clone();
        credential_io(move || store.load_blocking()).await
    }

    pub(crate) fn load_blocking(&self) -> Result<Option<TokenCredential>, ChatGptError> {
        let AuthRead { config, bytes, .. } = self.observe()?;
        let Some(bytes) = bytes else {
            return Ok(None);
        };
        parse_credential(&bytes, &config).map(Some)
    }

    fn open_update_lock(&self) -> Result<fs::File, ChatGptError> {
        let mut options = fs::OpenOptions::new();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        options
            .open(self.home.join("ash-auth.lock"))
            .map_err(|_| ChatGptError::new("ChatGPT credential update lock is unavailable"))
    }
    pub(crate) async fn lock_updates(&self) -> Result<AuthWriteGuard, ChatGptError> {
        let store = self.clone();
        let file = credential_io(move || store.open_update_lock()).await?;
        Self::wait_for_update_lock(file).await
    }
    async fn wait_for_update_lock(file: fs::File) -> Result<AuthWriteGuard, ChatGptError> {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        loop {
            match fs2::FileExt::try_lock_exclusive(&file) {
                Ok(()) => return Ok(AuthWriteGuard { _file: file }),
                Err(error)
                    if error.raw_os_error() == fs2::lock_contended_error().raw_os_error()
                        && std::time::Instant::now() < deadline =>
                {
                    async_io::Timer::after(std::time::Duration::from_millis(25)).await;
                }
                Err(_) => {
                    return Err(ChatGptError::new(
                        "another process is updating ChatGPT credentials; retry shortly",
                    ));
                }
            }
        }
    }

    pub(crate) async fn snapshot(&self) -> Result<Option<AuthSnapshot>, ChatGptError> {
        let AuthRead {
            config,
            location,
            bytes,
        } = self.observe_async().await?;
        let Some(bytes) = bytes else {
            return Ok(None);
        };
        let credential = parse_credential(&bytes, &config)?;
        let document = serde_json::from_slice(&bytes)
            .map_err(|_| ChatGptError::new("Codex credentials are invalid"))?;
        Ok(Some(AuthSnapshot {
            credential,
            location,
            document,
        }))
    }

    async fn replace_bytes(
        &self,
        guard: AuthWriteGuard,
        expected: &AuthSnapshot,
        bytes: &[u8],
    ) -> Result<(), ChatGptError> {
        let AuthRead {
            location,
            bytes: current,
            ..
        } = self.observe_async().await?;
        let current = current.ok_or_else(|| {
            ChatGptError::new("ChatGPT credentials were removed during the update")
        })?;
        if location != expected.location
            || <[u8; 32]>::from(sha2::Sha256::digest(&*current))
                != expected.credential.storage_revision
        {
            return Err(ChatGptError::new(
                "ChatGPT credentials changed during the update; the newer record was preserved",
            ));
        }
        match location {
            CredentialLocation::File => {
                use futures_lite::io::AsyncWriteExt;
                let home = self.home.clone();
                let temporary = credential_io(move || {
                    tempfile::NamedTempFile::new_in(home).map_err(|_| {
                        ChatGptError::new("ChatGPT credential update could not be prepared")
                    })
                })
                .await?;
                let (file, temporary) = temporary.into_parts();
                let mut file = async_fs::File::from(file);
                let write_error =
                    |_| ChatGptError::new("ChatGPT credential update could not be written");
                file.write_all(bytes).await.map_err(write_error)?;
                file.flush().await.map_err(write_error)?;
                file.sync_all().await.map_err(write_error)?;
                drop(file);
                // Recheck after preparing the file, then atomically publish. Codex does
                // not take our lock; preserve every external change already observable.
                let target = self.home.join("auth.json");
                let latest = read_file(&target).await?;
                if latest
                    .as_deref()
                    .map(|value| <[u8; 32]>::from(sha2::Sha256::digest(value)))
                    != Some(expected.credential.storage_revision)
                {
                    return Err(ChatGptError::new(
                        "ChatGPT credentials changed before commit; the newer record was preserved",
                    ));
                }
                credential_io(move || {
                    let _guard = guard;
                    temporary.persist(target).map_err(|_| {
                        ChatGptError::new("ChatGPT credential update could not be committed")
                    })
                })
                .await
            }
            CredentialLocation::Keyring(key) => {
                let secret = ash_secrets::SecretValue::new(bytes.to_vec());
                credential_io(move || {
                    let _guard = guard;
                    ash_keyring_store::write_credential("Codex Auth", &key, &secret).map_err(|_| {
                        ChatGptError::new("ChatGPT keyring credentials could not be updated")
                    })
                })
                .await
            }
        }
    }

    pub(crate) async fn save_refresh(
        &self,
        guard: AuthWriteGuard,
        snapshot: &mut AuthSnapshot,
        response: &mut crate::maintenance::RefreshResponse,
    ) -> Result<TokenCredential, ChatGptError> {
        if let Some(id_token) = &response.id_token {
            let identity = TokenCredential::from_parts(
                id_token,
                snapshot.credential.access_token.clone(),
                None,
            )?;
            if identity.identity()? != snapshot.credential.identity()? {
                return Err(ChatGptError::new(
                    "ChatGPT account changed in the refresh response",
                ));
            }
        }
        let tokens = snapshot
            .document
            .get_mut("tokens")
            .and_then(serde_json::Value::as_object_mut)
            .ok_or_else(|| ChatGptError::new("ChatGPT token record is missing"))?;
        for (field, value) in [
            ("id_token", &mut response.id_token),
            ("access_token", &mut response.access_token),
            ("refresh_token", &mut response.refresh_token),
        ] {
            if value
                .as_deref()
                .is_some_and(|value| value.trim().is_empty())
            {
                return Err(ChatGptError::new(
                    "OpenAI returned an empty refreshed token",
                ));
            }
            if let Some(value) = value.take() {
                if let Some(mut previous) = tokens.insert(field.into(), value.into()) {
                    clear_json(&mut previous);
                }
            }
        }
        snapshot.document["last_refresh"] = chrono::Utc::now()
            .to_rfc3339_opts(chrono::SecondsFormat::AutoSi, true)
            .into();
        let encoded = Zeroizing::new(
            serde_json::to_vec_pretty(&snapshot.document)
                .map_err(|_| ChatGptError::new("ChatGPT refresh could not be encoded"))?,
        );
        let credential = parse_credential(&encoded, &self.config().await?)?;
        if !credential.is_usable() {
            return Err(ChatGptError::new(
                "OpenAI returned an expired refreshed token",
            ));
        }
        self.replace_bytes(guard, snapshot, &encoded).await?;
        Ok(credential)
    }

    pub(crate) async fn write_login(
        &self,
        tokens: &TokenResponse,
        write: LoginWrite,
    ) -> Result<TokenCredential, ChatGptError> {
        let LoginWrite::Replace { revision } = write else {
            return self.create(tokens).await;
        };
        let guard = self.lock_updates().await?;
        let snapshot = self
            .snapshot()
            .await?
            .ok_or_else(|| ChatGptError::new("ChatGPT credentials were removed during login"))?;
        if snapshot.credential.storage_revision != revision {
            return Err(ChatGptError::new(
                "ChatGPT credentials changed during login; they were not overwritten",
            ));
        }
        let credential =
            TokenCredential::from_parts(&tokens.id_token, tokens.access_token.clone(), None)?;
        validate_account(&self.config().await?, &credential)?;
        if !credential.is_usable() || tokens.refresh_token.trim().is_empty() {
            return Err(ChatGptError::new(
                "OpenAI returned unusable ChatGPT credentials",
            ));
        }
        let encoded = encode_new_auth(tokens, &credential)?;
        self.replace_bytes(guard, &snapshot, &encoded).await?;
        parse_credential(&encoded, &self.config().await?)
    }

    pub(crate) async fn logout(
        &self,
        _guard: &AuthWriteGuard,
        account_id: &str,
    ) -> Result<(), ChatGptError> {
        let Some(snapshot) = self.snapshot().await? else {
            return Ok(());
        };
        if snapshot
            .credential
            .account_id
            .as_deref()
            .unwrap_or("current")
            != account_id
        {
            return Err(ChatGptError::new(
                "ChatGPT account changed; its credentials were not removed",
            ));
        }
        match &snapshot.location {
            CredentialLocation::File => {
                let current = read_file(&self.home.join("auth.json")).await?;
                if current
                    .as_deref()
                    .map(|value| <[u8; 32]>::from(sha2::Sha256::digest(value)))
                    != Some(snapshot.credential.storage_revision)
                {
                    return Err(ChatGptError::new(
                        "ChatGPT credentials changed before logout",
                    ));
                }
                fs::remove_file(self.home.join("auth.json"))
                    .map_err(|_| ChatGptError::new("ChatGPT credentials could not be removed"))?;
            }
            CredentialLocation::Keyring(key) => {
                ash_keyring_store::delete_credential("Codex Auth", key).map_err(|_| {
                    ChatGptError::new("ChatGPT keyring credentials could not be removed")
                })?;
                // Codex clears the file cache with keyring logout. Only remove a
                // compatible file for this same account, never another auth mode.
                if let Some(bytes) = read_file(&self.home.join("auth.json")).await? {
                    if let Ok(file_account) = parse_credential(&bytes, &self.config().await?) {
                        if file_account.account_id == snapshot.credential.account_id {
                            fs::remove_file(self.home.join("auth.json")).map_err(|_| {
                                ChatGptError::new("ChatGPT file cache could not be removed")
                            })?;
                        }
                    }
                }
            }
        }
        Ok(())
    }

    pub(crate) async fn ensure_creatable(&self) -> Result<(), ChatGptError> {
        let config = self.config().await?;
        if config
            .forced_login_method
            .as_deref()
            .is_some_and(|method| method != "chatgpt")
        {
            return Err(ChatGptError::new(
                "Codex configuration does not allow ChatGPT login",
            ));
        }
        if config.cli_auth_credentials_store == StoreMode::Keyring {
            return Err(ChatGptError::new(
                "Codex requires keyring storage; complete the first login in Codex",
            ));
        }
        let store = self.clone();
        if credential_io(move || {
            store
                .read_location(&config)
                .map(|(_, bytes)| bytes.is_some())
        })
        .await?
            || self.home.join("auth.json").symlink_metadata().is_ok()
        {
            return Err(ChatGptError::new(
                "Codex credentials already exist; Ash will not replace them",
            ));
        }
        Ok(())
    }

    pub(crate) async fn create(
        &self,
        tokens: &TokenResponse,
    ) -> Result<TokenCredential, ChatGptError> {
        let credential =
            TokenCredential::from_parts(&tokens.id_token, tokens.access_token.clone(), None)?;
        if !credential.is_usable() || tokens.refresh_token.trim().is_empty() {
            return Err(ChatGptError::new(
                "OpenAI returned unusable ChatGPT credentials",
            ));
        }
        validate_account(&self.config().await?, &credential)?;
        self.ensure_creatable().await?;
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder
            .create(&self.home)
            .map_err(|_| ChatGptError::new("Codex home could not be created"))?;
        let encoded = encode_new_auth(tokens, &credential)?;
        // tempfile creates a 0600 file. persist_noclobber atomically refuses a
        // competing Codex login; no existing auth.json or config is rewritten.
        let mut temporary = tempfile::NamedTempFile::new_in(&self.home)
            .map_err(|_| ChatGptError::new("Codex credential file could not be created"))?;
        temporary
            .write_all(&encoded)
            .and_then(|_| temporary.as_file().sync_all())
            .map_err(|_| ChatGptError::new("Codex credential file could not be written"))?;
        self.ensure_creatable().await?;
        temporary
            .persist_noclobber(self.home.join("auth.json"))
            .map_err(|_| {
                ChatGptError::new(
                    "Codex credentials could not be created without replacing an existing file",
                )
            })?;
        Ok(credential)
    }
}

fn validate_account(config: &AuthConfig, credential: &TokenCredential) -> Result<(), ChatGptError> {
    if config
        .forced_login_method
        .as_deref()
        .is_some_and(|method| method != "chatgpt")
    {
        return Err(ChatGptError::new(
            "Codex configuration does not allow ChatGPT authentication",
        ));
    }
    if config
        .forced_chatgpt_workspace_id
        .as_deref()
        .is_some_and(|workspace| credential.account_id.as_deref() != Some(workspace))
    {
        return Err(ChatGptError::new(
            "Codex credentials do not match its required ChatGPT workspace",
        ));
    }
    Ok(())
}

async fn read_file(path: &Path) -> Result<Option<Zeroizing<Vec<u8>>>, ChatGptError> {
    let path = path.to_owned();
    credential_io(move || read_file_sync(&path)).await
}

fn read_file_sync(path: &Path) -> Result<Option<Zeroizing<Vec<u8>>>, ChatGptError> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => {
            return Err(ChatGptError::new(
                "Codex authentication files could not be read",
            ));
        }
    };
    let mut bytes = Zeroizing::new(Vec::new());
    file.take(MAX_AUTH_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| ChatGptError::new("Codex authentication files could not be read"))?;
    if bytes.len() as u64 > MAX_AUTH_BYTES {
        return Err(ChatGptError::new(
            "Codex authentication file exceeds the size limit",
        ));
    }
    Ok(Some(bytes))
}

fn read_auth_file(path: &Path) -> Result<Option<Zeroizing<Vec<u8>>>, ChatGptError> {
    for attempt in 0..5 {
        let before = fs::metadata(path).ok();
        let bytes = read_file_sync(path)?;
        let after = fs::metadata(path).ok();
        let Some(bytes) = bytes else {
            return Ok(None);
        };
        let changed = before
            .as_ref()
            .map(|stat| (stat.len(), stat.modified().ok()))
            != after
                .as_ref()
                .map(|stat| (stat.len(), stat.modified().ok()));
        let recent = after
            .and_then(|stat| stat.modified().ok())
            .and_then(|time| std::time::SystemTime::now().duration_since(time).ok())
            .is_some_and(|age| age < std::time::Duration::from_secs(1));
        let complete = serde_json::from_slice::<serde::de::IgnoredAny>(&bytes).is_ok();
        if !changed && complete {
            return Ok(Some(bytes));
        }
        // Codex truncates auth.json before writing it. Read a complete snapshot
        // at the storage boundary, before any consumer can mistake it for logout.
        if attempt == 4 || (!changed && !recent) {
            return Err(ChatGptError::new(
                "Codex auth.json is invalid; it was left unchanged",
            ));
        }
        drop(bytes);
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    unreachable!("bounded credential read returns on the final attempt")
}

#[cfg(test)]
#[path = "storage_tests.rs"]
mod tests;

fn encode_new_auth(
    tokens: &TokenResponse,
    credential: &TokenCredential,
) -> Result<Zeroizing<Vec<u8>>, ChatGptError> {
    credential.identity()?;
    Ok(Zeroizing::new(
        serde_json::to_vec_pretty(&NewAuth {
            auth_mode: "chatgpt",
            api_key: None,
            tokens: NewTokens {
                id_token: &tokens.id_token,
                access_token: &tokens.access_token,
                refresh_token: &tokens.refresh_token,
                account_id: credential.account_id.as_deref(),
            },
            last_refresh: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::AutoSi, true),
        })
        .map_err(|_| ChatGptError::new("Codex credentials could not be encoded"))?,
    ))
}

fn parse_credential(bytes: &[u8], config: &AuthConfig) -> Result<TokenCredential, ChatGptError> {
    let file: AuthFile = serde_json::from_slice(&bytes)
        .map_err(|_| ChatGptError::new("Codex auth.json is invalid; it was left unchanged"))?;
    // Codex's resolved_mode gives explicit auth_mode precedence; legacy files
    // with other credential material must not silently select ChatGPT tokens.
    let legacy_other_mode = file.auth_mode.is_none()
        && (file.has_api_key
            || file.has_personal_token
            || file.has_bedrock_key
            || file.has_bedrock_access_keys);
    if legacy_other_mode
        || file
            .auth_mode
            .as_deref()
            .is_some_and(|mode| mode != "chatgpt")
    {
        return Err(ChatGptError::new(
            "Codex is not using ChatGPT subscription authentication; switch accounts in Codex",
        ));
    }
    let mut tokens = file.tokens.ok_or_else(|| {
        ChatGptError::new(
            "Codex has no ChatGPT subscription tokens; its credentials were left unchanged",
        )
    })?;
    let mut credential = TokenCredential::from_parts(
        &tokens.id_token,
        std::mem::take(&mut tokens.access_token),
        tokens.account_id.take(),
    )?;
    credential.refresh_available = tokens.refresh_available;
    credential.last_refresh = file
        .last_refresh
        .map(|value| {
            chrono::DateTime::parse_from_rfc3339(&value)
                .map(|date| date.timestamp())
                .map_err(|_| ChatGptError::new("Codex last_refresh is invalid"))
        })
        .transpose()?;
    credential.storage_revision = sha2::Sha256::digest(bytes).into();
    validate_account(config, &credential)?;
    Ok(credential)
}
