use super::*;
use ash_secrets::SecretKey;
use ash_secrets::SecretStore;
use ash_secrets::SecretValue;
use std::sync::Arc;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum WebCredentialSource {
    Codex,
    Ash,
}

#[derive(Deserialize)]
struct ManagedMetadata {
    #[serde(rename = "_ash_source")]
    source: WebCredentialSource,
    #[serde(rename = "_ash_generation")]
    generation: u64,
}

#[derive(Clone, Copy)]
enum ManagedRead {
    Confirmed,
    Session,
}

fn web_source(bytes: Option<&[u8]>) -> Result<(WebCredentialSource, u64), ChatGptError> {
    let Some(bytes) = bytes else {
        return Ok((WebCredentialSource::Codex, 0));
    };
    let state: ManagedMetadata = serde_json::from_slice(bytes)
        .map_err(|_| ChatGptError::new("ChatGPT Web credential state is invalid"))?;
    Ok((state.source, state.generation))
}

impl CodexAuthStore {
    pub(crate) fn managed(home: PathBuf, secrets: Arc<dyn SecretStore>) -> Self {
        Self {
            home,
            managed: Some(secrets),
        }
    }

    fn managed_key() -> SecretKey {
        SecretKey::new("provider/chatgpt-web/credentials-v1").expect("static secret key")
    }

    fn managed_bytes(&self, read: ManagedRead) -> Result<Option<Zeroizing<Vec<u8>>>, ChatGptError> {
        let store = self.managed.as_ref().expect("managed credential store");
        let key = Self::managed_key();
        match read {
            ManagedRead::Confirmed => store.load_confirmed(&key),
            ManagedRead::Session => store.load(&key),
        }
        .map_err(|_| ChatGptError::new("ChatGPT Web credentials could not be read"))?
        .map(|value| {
            if value.expose().len() as u64 > MAX_AUTH_BYTES {
                return Err(ChatGptError::new(
                    "ChatGPT Web credentials exceed the size limit",
                ));
            }
            Ok(Zeroizing::new(value.expose().to_vec()))
        })
        .transpose()
    }

    pub(crate) fn web_source(&self) -> Result<(WebCredentialSource, u64), ChatGptError> {
        // Only confirmed absence permits implicit reuse of the external login.
        let bytes = self.managed_bytes(ManagedRead::Confirmed)?;
        web_source(bytes.as_deref().map(Vec::as_slice))
    }

    /// Source selection and tokens share one guarded record. Its generation
    /// survives process restarts and fences callbacks from an older selection.
    pub(crate) fn select_web_source(
        &self,
        source: WebCredentialSource,
    ) -> Result<(), ChatGptError> {
        let _guard = self.lock_updates()?;
        // An explicit user choice can start a temporary session while the keyring is locked.
        let bytes = self.managed_bytes(ManagedRead::Session)?;
        let (_, generation) = web_source(bytes.as_deref().map(Vec::as_slice))?;
        let mut document = match bytes.as_deref() {
            Some(bytes) => serde_json::from_slice(bytes)
                .map_err(|_| ChatGptError::new("ChatGPT Web credential state is invalid"))?,
            None => serde_json::json!({"auth_mode":"chatgpt","tokens":null}),
        };
        let result = (|| {
            document["_ash_source"] = serde_json::to_value(source).expect("source enum");
            document["_ash_generation"] = generation
                .checked_add(1)
                .ok_or_else(|| ChatGptError::new("ChatGPT Web account generation exhausted"))?
                .into();
            self.save_managed(&document)
        })();
        clear_json(&mut document);
        result
    }

    pub(crate) fn disconnect_web(&self) -> Result<(), ChatGptError> {
        let _guard = self.lock_updates()?;
        let bytes = self.managed_bytes(ManagedRead::Session)?;
        let generation = web_source(bytes.as_deref().map(Vec::as_slice))?
            .1
            .checked_add(1)
            .ok_or_else(|| ChatGptError::new("ChatGPT Web account generation exhausted"))?;
        self.save_managed(&serde_json::json!({"auth_mode":"chatgpt","tokens":null,"_ash_source":"ash","_ash_generation":generation}))
    }

    pub(super) fn save_managed(&self, document: &serde_json::Value) -> Result<(), ChatGptError> {
        let bytes = serde_json::to_vec(document)
            .map_err(|_| ChatGptError::new("ChatGPT Web credentials could not be encoded"))?;
        self.managed
            .as_ref()
            .expect("managed credential store")
            .store(&Self::managed_key(), &SecretValue::new(bytes))
            .map_err(|_| ChatGptError::new("ChatGPT Web credentials could not be saved"))
    }

    pub(crate) fn managed_login_write(&self) -> Result<LoginWrite, ChatGptError> {
        let bytes = self
            .managed_bytes(ManagedRead::Confirmed)?
            .ok_or_else(|| ChatGptError::new("ChatGPT Web login source is missing"))?;
        Ok(LoginWrite::Managed {
            revision: sha2::Sha256::digest(&*bytes).into(),
        })
    }

    pub(super) fn read_managed_location(
        &self,
    ) -> Result<(CredentialLocation, Option<Zeroizing<Vec<u8>>>), ChatGptError> {
        let bytes = self.managed_bytes(ManagedRead::Confirmed)?;
        if let Some(bytes) = &bytes {
            #[derive(Deserialize)]
            struct Presence {
                tokens: Option<serde::de::IgnoredAny>,
                #[serde(flatten)]
                metadata: ManagedMetadata,
            }
            let presence: Presence = serde_json::from_slice(bytes)
                .map_err(|_| ChatGptError::new("ChatGPT Web credential state is invalid"))?;
            if presence.tokens.is_none() || presence.metadata.source != WebCredentialSource::Ash {
                return Ok((CredentialLocation::Managed, None));
            }
        }
        Ok((CredentialLocation::Managed, bytes))
    }

    pub(super) fn replace_managed_bytes(&self, bytes: &[u8]) -> Result<(), ChatGptError> {
        self.managed
            .as_ref()
            .expect("managed credential store")
            .store(&Self::managed_key(), &SecretValue::new(bytes.to_vec()))
            .map_err(|_| ChatGptError::new("ChatGPT Web credentials could not be committed"))
    }

    pub(super) fn write_managed_login(
        &self,
        tokens: &TokenResponse,
        revision: [u8; 32],
    ) -> Result<TokenCredential, ChatGptError> {
        let _guard = self.lock_updates()?;
        let bytes = self
            .managed_bytes(ManagedRead::Confirmed)?
            .ok_or_else(|| ChatGptError::new("ChatGPT Web login was retired"))?;
        if <[u8; 32]>::from(sha2::Sha256::digest(&*bytes)) != revision
            || self.web_source()?.0 != WebCredentialSource::Ash
        {
            return Err(ChatGptError::new(
                "ChatGPT Web account changed during login",
            ));
        }
        let credential =
            TokenCredential::from_parts(&tokens.id_token, tokens.access_token.clone(), None)?;
        if !credential.is_usable() || tokens.refresh_token.trim().is_empty() {
            return Err(ChatGptError::new(
                "OpenAI returned unusable ChatGPT credentials",
            ));
        }
        let encoded = encode_new_auth(tokens, &credential)?;
        let mut document: serde_json::Value = serde_json::from_slice(&encoded)
            .map_err(|_| ChatGptError::new("ChatGPT Web credentials are invalid"))?;
        let (source, generation) = self.web_source()?;
        document["_ash_source"] = serde_json::to_value(source).expect("source enum");
        document["_ash_generation"] = generation.into();
        let result = self.save_managed(&document);
        clear_json(&mut document);
        result?;
        self.load()?
            .ok_or_else(|| ChatGptError::new("ChatGPT Web credentials disappeared"))
    }

    pub(super) fn clear_managed(&self) -> Result<(), ChatGptError> {
        let mut document = serde_json::json!({"auth_mode":"chatgpt","tokens":null,"_ash_source":"ash","_ash_generation":self.web_source()?.1.checked_add(1).ok_or_else(|| ChatGptError::new("ChatGPT Web account generation exhausted"))?});
        let result = self.save_managed(&document);
        clear_json(&mut document);
        result
    }
}
