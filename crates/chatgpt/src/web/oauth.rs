use super::*;

impl ChatGptOAuth {
    pub(crate) fn use_codex_web_source(&self) -> Result<(), LoginError> {
        let mut active = self.active.lock().map_err(login_lock_error)?;
        let retired = std::mem::take(&mut *active);
        let result = self
            .auth
            .select_web_source(crate::storage::WebCredentialSource::Codex)
            .map_err(login_driver_error);
        drop(active);
        for (_, login) in retired {
            login.retire();
        }
        result
    }

    pub(crate) fn disconnect_web(&self) -> Result<(), LoginError> {
        let mut active = self.active.lock().map_err(login_lock_error)?;
        // Retire the source and all tokens atomically, even if Codex currently
        // has no readable account. A later external login cannot reconnect Web.
        self.auth.disconnect_web().map_err(login_driver_error)?;
        let retired = std::mem::take(&mut *active);
        drop(active);
        for (_, login) in retired {
            login.retire();
        }
        Ok(())
    }

    pub(crate) fn web_reuse(&self) -> Arc<Self> {
        Self::new(
            self.auth.clone(),
            self.secrets.clone(),
            self.client.clone(),
            ChatGptAuthManagement::Codex,
            CredentialOwner::WebCodex,
        )
    }

    pub(crate) fn managed_web(
        profile_root: PathBuf,
        secrets: Arc<dyn SecretStore>,
        client: Arc<dyn OperationClient>,
    ) -> Arc<Self> {
        Self::new(
            CodexAuthStore::managed(profile_root.join("chatgpt-web"), secrets.clone()),
            secrets,
            client,
            ChatGptAuthManagement::Ash,
            CredentialOwner::Web,
        )
    }
}
