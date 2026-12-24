use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;
use std::time::Instant;

use ash_config::McpCredentialBinding;
use ash_config::McpServerConfig;
use ash_config::McpServerEnablement;
use ash_config::McpServerId;
use ash_config::McpTransportConfig;
use ash_secrets::MemorySecretStore;
use ash_secrets::SecretStore;
use ash_secrets::SecretValue;
use url::Url;

use super::*;

#[derive(Default)]
struct TestProvider {
    verifier: Mutex<Option<String>>,
    refreshes: Mutex<usize>,
    revocations: Mutex<usize>,
    fail_revocation: Mutex<bool>,
    revoke_entered: Mutex<Option<std::sync::mpsc::SyncSender<()>>>,
    revoke_resume: Mutex<Option<std::sync::mpsc::Receiver<()>>>,
    exchange_entered: Mutex<Option<std::sync::mpsc::SyncSender<()>>>,
    exchange_resume: Mutex<Option<std::sync::mpsc::Receiver<()>>>,
}

#[async_trait::async_trait]
impl McpOAuthProvider for TestProvider {
    async fn authorization_url(
        &self,
        _: &McpOAuthTarget,
        challenge: McpOAuthChallenge<'_>,
    ) -> Result<String, McpOAuthError> {
        let mut url = Url::parse("https://accounts.example.test/authorize").unwrap();
        url.query_pairs_mut()
            .append_pair("state", challenge.state)
            .append_pair("code_challenge", challenge.code_challenge)
            .append_pair("code_challenge_method", "S256")
            .append_pair("redirect_uri", challenge.redirect_uri)
            .append_pair("resource", challenge.resource.as_str());
        Ok(url.to_string())
    }

    async fn exchange(
        &self,
        _: &McpOAuthTarget,
        request: McpOAuthExchangeRequest<'_>,
    ) -> Result<McpOAuthCredential, McpOAuthError> {
        assert_eq!(request.authorization_code.expose(), b"authorization-code");
        assert_eq!(request.redirect_uri, "http://127.0.0.1:49152/callback");
        assert_eq!(request.resource.as_str(), "https://mcp.example.test/rpc");
        if let Some(entered) = self.exchange_entered.lock().unwrap().as_ref() {
            entered.send(()).unwrap();
        }
        if let Some(resume) = self.exchange_resume.lock().unwrap().as_ref() {
            resume.recv().unwrap();
        }
        *self.verifier.lock().unwrap() = Some(request.pkce_verifier.to_string());
        Ok(McpOAuthCredential {
            runtime_secret: SecretValue::new(b"access-token".to_vec()),
            lifecycle_secret: SecretValue::new(b"refresh-token".to_vec()),
        })
    }

    async fn refresh(
        &self,
        _: &McpOAuthTarget,
        request: McpOAuthRefreshRequest<'_>,
    ) -> Result<McpOAuthCredentialReplacement, McpOAuthError> {
        assert_eq!(request.credential.expose(), b"refresh-token");
        assert_eq!(request.resource.as_str(), "https://mcp.example.test/rpc");
        *self.refreshes.lock().unwrap() += 1;
        Ok(McpOAuthCredentialReplacement {
            runtime_secret: SecretValue::new(b"refreshed-access-token".to_vec()),
            lifecycle_secret: SecretValue::new(b"refreshed-refresh-token".to_vec()),
        })
    }

    async fn revoke(
        &self,
        _: &McpOAuthTarget,
        request: McpOAuthRevokeRequest<'_>,
    ) -> Result<(), McpOAuthError> {
        assert!(matches!(
            request.credential.expose(),
            b"refresh-token" | b"refreshed-refresh-token"
        ));
        assert_eq!(request.resource.as_str(), "https://mcp.example.test/rpc");
        if let Some(entered) = self.revoke_entered.lock().unwrap().as_ref() {
            entered.send(()).unwrap();
        }
        if let Some(resume) = self.revoke_resume.lock().unwrap().as_ref() {
            resume.recv().unwrap();
        }
        *self.revocations.lock().unwrap() += 1;
        if *self.fail_revocation.lock().unwrap() {
            return Err(McpOAuthError::new(
                McpOAuthErrorKind::ProviderFailure,
                "redacted provider failure",
            ));
        }
        Ok(())
    }
}

fn config(endpoint: &str) -> McpServerConfig {
    McpServerConfig {
        id: McpServerId::new("user:mcp:calendar").unwrap(),
        display_name: "Calendar".into(),
        transport: McpTransportConfig::StreamableHttp {
            url: endpoint.into(),
        },
        credential: McpCredentialBinding::Reference {
            credential_ref: "user:credential:mcp-calendar".into(),
        },
        enablement: McpServerEnablement::Enabled,
    }
}

fn fixture() -> (
    McpOAuthService,
    McpOAuthTarget,
    Arc<MemorySecretStore>,
    Arc<TestProvider>,
) {
    let target = McpOAuthTarget::from_config(&config("https://mcp.example.test/rpc")).unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    let provider = Arc::new(TestProvider::default());
    let provider_port: Arc<dyn McpOAuthProvider> = provider.clone();
    let oauth = McpOAuthService::new(
        secrets.clone(),
        [(target.server_id().clone(), provider_port)],
    );
    (oauth, target, secrets, provider)
}

fn callback_state(authorization_url: &str) -> SecretValue {
    let url = Url::parse(authorization_url).unwrap();
    let state = url
        .query_pairs()
        .find_map(|(key, value)| (key == "state").then(|| value.into_owned()))
        .unwrap();
    SecretValue::new(state.into_bytes())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn oauth_pkce_callback_stores_an_envelope_but_projects_only_the_runtime_token() {
    let (oauth, target, secrets, provider) = fixture();
    let authorization = oauth
        .start(McpOAuthStartRequest {
            owner: 0,
            options: Default::default(),
            target: target.clone(),
            redirect_uri: "http://127.0.0.1:49152/callback".into(),
        })
        .await
        .unwrap();
    assert_eq!(
        oauth.pending_server_id(&authorization.flow_id),
        Some(target.server_id().clone())
    );
    let state = callback_state(&authorization.authorization_url);
    oauth
        .complete(McpOAuthCompleteRequest {
            owner: 0,
            issuer: None,
            flow_id: authorization.flow_id,
            state,
            authorization_code: SecretValue::new(b"authorization-code".to_vec()),
            current_target: target.clone(),
        })
        .await
        .unwrap();

    let stored = secrets.load(target.credential_key()).unwrap().unwrap();
    assert_ne!(stored.expose(), b"access-token");
    assert_eq!(
        project_runtime_credential(stored).unwrap().expose(),
        b"access-token"
    );
    assert_eq!(
        provider.verifier.lock().unwrap().as_ref().unwrap().len(),
        43
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn callback_rejects_a_target_changed_while_the_browser_flow_was_open() {
    let (oauth, target, secrets, _) = fixture();
    let authorization = oauth
        .start(McpOAuthStartRequest {
            owner: 0,
            options: Default::default(),
            target,
            redirect_uri: "http://127.0.0.1:49152/callback".into(),
        })
        .await
        .unwrap();
    let state = callback_state(&authorization.authorization_url);
    let changed = McpOAuthTarget::from_config(&config("https://mcp.example.test/changed")).unwrap();
    let error = oauth
        .complete(McpOAuthCompleteRequest {
            owner: 0,
            issuer: None,
            flow_id: authorization.flow_id,
            state,
            authorization_code: SecretValue::new(b"authorization-code".to_vec()),
            current_target: changed.clone(),
        })
        .await
        .unwrap_err();

    assert_eq!(error.kind(), McpOAuthErrorKind::InvalidRequest);
    assert!(secrets.load(changed.credential_key()).unwrap().is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn refresh_rotates_both_credential_parts_and_revoke_deletes_the_envelope() {
    let (oauth, target, secrets, provider) = fixture();
    let authorization = oauth
        .start(McpOAuthStartRequest {
            owner: 0,
            options: Default::default(),
            target: target.clone(),
            redirect_uri: "http://127.0.0.1:49152/callback".into(),
        })
        .await
        .unwrap();
    let state = callback_state(&authorization.authorization_url);
    oauth
        .complete(McpOAuthCompleteRequest {
            owner: 0,
            issuer: None,
            flow_id: authorization.flow_id,
            state,
            authorization_code: SecretValue::new(b"authorization-code".to_vec()),
            current_target: target.clone(),
        })
        .await
        .unwrap();

    oauth.refresh(&target).await.unwrap();
    let stored = secrets.load(target.credential_key()).unwrap().unwrap();
    assert_eq!(
        project_runtime_credential(stored).unwrap().expose(),
        b"refreshed-access-token"
    );
    assert_eq!(*provider.refreshes.lock().unwrap(), 1);

    assert_eq!(
        oauth.revoke(&target).await.unwrap(),
        DeleteSecretOutcome::Deleted
    );
    assert!(secrets.load(target.credential_key()).unwrap().is_none());
    assert_eq!(*provider.revocations.lock().unwrap(), 1);
}

#[test]
fn raw_bearer_credentials_remain_backward_compatible() {
    let credential = SecretValue::new(b"existing-bearer".to_vec());
    assert_eq!(
        project_runtime_credential(credential).unwrap().expose(),
        b"existing-bearer"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn failed_remote_revoke_keeps_the_local_lifecycle_credential_for_retry() {
    let (oauth, target, secrets, provider) = fixture();
    let authorization = oauth
        .start(McpOAuthStartRequest {
            owner: 0,
            options: Default::default(),
            target: target.clone(),
            redirect_uri: "http://127.0.0.1:49152/callback".into(),
        })
        .await
        .unwrap();
    let state = callback_state(&authorization.authorization_url);
    oauth
        .complete(McpOAuthCompleteRequest {
            owner: 0,
            issuer: None,
            flow_id: authorization.flow_id,
            state,
            authorization_code: SecretValue::new(b"authorization-code".to_vec()),
            current_target: target.clone(),
        })
        .await
        .unwrap();
    *provider.fail_revocation.lock().unwrap() = true;

    let error = oauth.revoke(&target).await.unwrap_err();
    assert_eq!(error.kind(), McpOAuthErrorKind::ProviderFailure);
    assert!(secrets.load(target.credential_key()).unwrap().is_some());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn expired_flow_keeps_its_target_available_for_typed_callback_expiry() {
    let (oauth, target, _, _) = fixture();
    let authorization = oauth
        .start(McpOAuthStartRequest {
            owner: 0,
            options: Default::default(),
            target: target.clone(),
            redirect_uri: "http://127.0.0.1:49152/callback".into(),
        })
        .await
        .unwrap();
    let state = callback_state(&authorization.authorization_url);
    oauth
        .pending
        .lock()
        .unwrap()
        .get_mut(&authorization.flow_id)
        .unwrap()
        .started_at = Instant::now() - FLOW_LIFETIME - Duration::from_secs(1);

    assert_eq!(
        oauth.pending_server_id(&authorization.flow_id),
        Some(target.server_id().clone())
    );
    let error = oauth
        .complete(McpOAuthCompleteRequest {
            owner: 0,
            issuer: None,
            flow_id: authorization.flow_id,
            state,
            authorization_code: SecretValue::new(b"authorization-code".to_vec()),
            current_target: target,
        })
        .await
        .unwrap_err();
    assert_eq!(error.kind(), McpOAuthErrorKind::Expired);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pending_oauth_flows_are_bounded() {
    let (oauth, target, _, _) = fixture();
    for _ in 0..MAX_PENDING_OAUTH_FLOWS {
        oauth
            .start(McpOAuthStartRequest {
                owner: 0,
                options: Default::default(),
                target: target.clone(),
                redirect_uri: "http://127.0.0.1:49152/callback".into(),
            })
            .await
            .unwrap();
    }

    let error = oauth
        .start(McpOAuthStartRequest {
            owner: 0,
            options: Default::default(),
            target,
            redirect_uri: "http://127.0.0.1:49152/callback".into(),
        })
        .await
        .unwrap_err();
    assert_eq!(error.kind(), McpOAuthErrorKind::ProviderFailure);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn logout_invalidates_pending_callbacks_and_old_transports_and_is_idempotent() {
    let (oauth, target, secrets, _) = fixture();
    let oauth = Arc::new(oauth);
    let first = oauth
        .start(McpOAuthStartRequest {
            owner: 0,
            options: Default::default(),
            target: target.clone(),
            redirect_uri: "http://127.0.0.1:49152/callback".into(),
        })
        .await
        .unwrap();
    let state = callback_state(&first.authorization_url);
    oauth
        .complete(McpOAuthCompleteRequest {
            owner: 0,
            issuer: None,
            flow_id: first.flow_id,
            state,
            authorization_code: SecretValue::new(b"authorization-code".to_vec()),
            current_target: target.clone(),
        })
        .await
        .unwrap();
    let transport = oauth.authorization(target.clone()).await.unwrap();
    assert_eq!(transport.bearer(None).await.unwrap(), "access-token");
    let pending = oauth
        .start(McpOAuthStartRequest {
            owner: 0,
            options: Default::default(),
            target: target.clone(),
            redirect_uri: "http://127.0.0.1:49152/callback".into(),
        })
        .await
        .unwrap();
    let state = callback_state(&pending.authorization_url);
    oauth.logout(&target).await.unwrap();
    oauth.logout(&target).await.unwrap();
    assert!(transport.bearer(None).await.is_err());
    assert!(
        oauth
            .complete(McpOAuthCompleteRequest {
                owner: 0,
                issuer: None,
                flow_id: pending.flow_id,
                state,
                authorization_code: SecretValue::new(b"authorization-code".to_vec()),
                current_target: target.clone()
            })
            .await
            .is_err()
    );
    assert!(secrets.load(target.credential_key()).unwrap().is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rejected_bearer_refreshes_once_and_other_requests_adopt_the_winner() {
    let (oauth, target, _, provider) = fixture();
    let oauth = Arc::new(oauth);
    let started = oauth
        .start(McpOAuthStartRequest {
            owner: 0,
            options: Default::default(),
            target: target.clone(),
            redirect_uri: "http://127.0.0.1:49152/callback".into(),
        })
        .await
        .unwrap();
    let state = callback_state(&started.authorization_url);
    oauth
        .complete(McpOAuthCompleteRequest {
            owner: 0,
            issuer: None,
            flow_id: started.flow_id,
            state,
            authorization_code: SecretValue::new(b"authorization-code".to_vec()),
            current_target: target.clone(),
        })
        .await
        .unwrap();
    let transport = oauth.authorization(target).await.unwrap();
    {
        let mut refreshes = tokio::task::JoinSet::new();
        for _ in 0..8 {
            let transport = Arc::clone(&transport);
            refreshes.spawn(async move {
                assert_eq!(
                    transport.bearer(Some("access-token")).await.unwrap(),
                    "refreshed-access-token"
                )
            });
        }
        while let Some(result) = refreshes.join_next().await {
            result.unwrap();
        }
    }
    assert_eq!(*provider.refreshes.lock().unwrap(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn another_runtime_logout_invalidates_a_callback_even_when_its_pending_map_is_separate() {
    let (oauth, target, secrets, provider) = fixture();
    let second = McpOAuthService::new(
        secrets.clone(),
        [(
            target.server_id().clone(),
            provider as Arc<dyn McpOAuthProvider>,
        )],
    );
    let started = oauth
        .start(McpOAuthStartRequest {
            owner: 0,
            options: Default::default(),
            target: target.clone(),
            redirect_uri: "http://127.0.0.1:49152/callback".into(),
        })
        .await
        .unwrap();
    let state = callback_state(&started.authorization_url);
    second.logout(&target).await.unwrap();
    assert!(
        oauth
            .complete(McpOAuthCompleteRequest {
                owner: 0,
                issuer: None,
                flow_id: started.flow_id,
                state,
                authorization_code: SecretValue::new(b"authorization-code".to_vec()),
                current_target: target.clone()
            })
            .await
            .is_err()
    );
    assert!(secrets.load(target.credential_key()).unwrap().is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn logout_waits_for_refresh_persistence_then_removes_the_rotated_token() {
    struct BlockingProvider {
        inner: TestProvider,
        entered: std::sync::mpsc::SyncSender<()>,
        resume: Mutex<std::sync::mpsc::Receiver<()>>,
    }
    #[async_trait::async_trait]
    impl McpOAuthProvider for BlockingProvider {
        async fn authorization_url(
            &self,
            target: &McpOAuthTarget,
            challenge: McpOAuthChallenge<'_>,
        ) -> Result<String, McpOAuthError> {
            self.inner.authorization_url(target, challenge).await
        }
        async fn exchange(
            &self,
            target: &McpOAuthTarget,
            request: McpOAuthExchangeRequest<'_>,
        ) -> Result<McpOAuthCredential, McpOAuthError> {
            self.inner.exchange(target, request).await
        }
        async fn refresh(
            &self,
            target: &McpOAuthTarget,
            request: McpOAuthRefreshRequest<'_>,
        ) -> Result<McpOAuthCredentialReplacement, McpOAuthError> {
            self.entered.send(()).unwrap();
            self.resume.lock().unwrap().recv().unwrap();
            self.inner.refresh(target, request).await
        }
        async fn revoke(
            &self,
            target: &McpOAuthTarget,
            request: McpOAuthRevokeRequest<'_>,
        ) -> Result<(), McpOAuthError> {
            self.inner.revoke(target, request).await
        }
    }
    let (_, target, secrets, _) = fixture();
    let (entered, entered_receiver) = std::sync::mpsc::sync_channel(1);
    let (resume, resume_receiver) = std::sync::mpsc::sync_channel(1);
    let provider = Arc::new(BlockingProvider {
        inner: TestProvider::default(),
        entered,
        resume: Mutex::new(resume_receiver),
    });
    let oauth = Arc::new(McpOAuthService::new(
        secrets.clone(),
        [(
            target.server_id().clone(),
            provider as Arc<dyn McpOAuthProvider>,
        )],
    ));
    let started = oauth
        .start(McpOAuthStartRequest {
            owner: 0,
            options: Default::default(),
            target: target.clone(),
            redirect_uri: "http://127.0.0.1:49152/callback".into(),
        })
        .await
        .unwrap();
    let state = callback_state(&started.authorization_url);
    oauth
        .complete(McpOAuthCompleteRequest {
            owner: 0,
            issuer: None,
            flow_id: started.flow_id,
            state,
            authorization_code: SecretValue::new(b"authorization-code".to_vec()),
            current_target: target.clone(),
        })
        .await
        .unwrap();
    {
        let refreshing = oauth.clone();
        let next = target.clone();
        let refresh = tokio::spawn(async move { refreshing.refresh(&next).await.unwrap() });
        entered_receiver
            .recv_timeout(Duration::from_secs(2))
            .unwrap();
        let next = target.clone();
        let logout = tokio::spawn(async move { oauth.logout(&next).await.unwrap() });
        resume.send(()).unwrap();
        refresh.await.unwrap();
        logout.await.unwrap();
    }
    assert!(secrets.load(target.credential_key()).unwrap().is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelling_during_code_exchange_prevents_the_late_credential_commit() {
    let (oauth, target, secrets, provider) = fixture();
    let (entered, entered_receiver) = std::sync::mpsc::sync_channel(1);
    let (resume, resume_receiver) = std::sync::mpsc::sync_channel(1);
    *provider.exchange_entered.lock().unwrap() = Some(entered);
    *provider.exchange_resume.lock().unwrap() = Some(resume_receiver);
    let started = oauth
        .start(McpOAuthStartRequest {
            owner: 7,
            options: Default::default(),
            target: target.clone(),
            redirect_uri: "http://127.0.0.1:49152/callback".into(),
        })
        .await
        .unwrap();
    let state = callback_state(&started.authorization_url);
    {
        let oauth = Arc::new(oauth);
        let worker = oauth.clone();
        let current_target = target.clone();
        let flow = started.flow_id.clone();
        let completing = tokio::spawn(async move {
            worker
                .complete(McpOAuthCompleteRequest {
                    owner: 7,
                    issuer: None,
                    flow_id: started.flow_id,
                    state,
                    authorization_code: SecretValue::new(b"authorization-code".to_vec()),
                    current_target,
                })
                .await
        });
        entered_receiver
            .recv_timeout(Duration::from_secs(2))
            .unwrap();
        oauth.cancel(&flow, 7);
        resume.send(()).unwrap();
        assert!(completing.await.unwrap().is_err());
    }
    assert!(secrets.load(target.credential_key()).unwrap().is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_local_delete_keeps_the_credential_closed_after_runtime_restart() {
    struct DeleteFails(Arc<MemorySecretStore>);
    impl SecretStore for DeleteFails {
        fn load(
            &self,
            key: &ash_secrets::SecretKey,
        ) -> Result<Option<SecretValue>, ash_secrets::SecretStoreError> {
            self.0.load(key)
        }
        fn store(
            &self,
            key: &ash_secrets::SecretKey,
            value: &SecretValue,
        ) -> Result<(), ash_secrets::SecretStoreError> {
            self.0.store(key, value)
        }
        fn delete(
            &self,
            _: &ash_secrets::SecretKey,
        ) -> Result<ash_secrets::DeleteSecretOutcome, ash_secrets::SecretStoreError> {
            Err(ash_secrets::SecretStoreError::new(
                ash_secrets::SecretStoreErrorKind::BackendUnavailable,
                "fixture deletion unavailable",
            ))
        }
    }
    let (_, target, secrets, provider) = fixture();
    secrets
        .store(
            target.credential_key(),
            &encode_oauth_credential(
                SecretValue::new(b"access".to_vec()),
                SecretValue::new(b"refresh".to_vec()),
            )
            .unwrap(),
        )
        .unwrap();
    let store: Arc<dyn SecretStore> = Arc::new(DeleteFails(secrets.clone()));
    let provider: Arc<dyn McpOAuthProvider> = provider;
    let oauth = Arc::new(McpOAuthService::new(
        store.clone(),
        [(target.server_id().clone(), provider.clone())],
    ));
    assert!(oauth.logout(&target).await.is_err());
    assert!(secrets.load(target.credential_key()).unwrap().is_some());
    let restarted = Arc::new(McpOAuthService::new(
        store,
        [(target.server_id().clone(), provider)],
    ));
    assert!(restarted.authorization(target).await.is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn failed_login_persistence_does_not_reactivate_an_old_credential_after_restart() {
    struct CredentialWriteFails {
        inner: Arc<MemorySecretStore>,
        credential_key: ash_secrets::SecretKey,
    }
    impl SecretStore for CredentialWriteFails {
        fn load(
            &self,
            key: &ash_secrets::SecretKey,
        ) -> Result<Option<SecretValue>, ash_secrets::SecretStoreError> {
            self.inner.load(key)
        }
        fn store(
            &self,
            key: &ash_secrets::SecretKey,
            value: &SecretValue,
        ) -> Result<(), ash_secrets::SecretStoreError> {
            if key == &self.credential_key {
                return Err(ash_secrets::SecretStoreError::new(
                    ash_secrets::SecretStoreErrorKind::BackendUnavailable,
                    "fixture write unavailable",
                ));
            }
            self.inner.store(key, value)
        }
        fn delete(
            &self,
            key: &ash_secrets::SecretKey,
        ) -> Result<ash_secrets::DeleteSecretOutcome, ash_secrets::SecretStoreError> {
            self.inner.delete(key)
        }
    }
    let (_, target, secrets, provider) = fixture();
    secrets
        .store(
            target.credential_key(),
            &encode_oauth_credential(
                SecretValue::new(b"old-access".to_vec()),
                SecretValue::new(b"old-refresh".to_vec()),
            )
            .unwrap(),
        )
        .unwrap();
    let store: Arc<dyn SecretStore> = Arc::new(CredentialWriteFails {
        inner: secrets.clone(),
        credential_key: target.credential_key().clone(),
    });
    let provider: Arc<dyn McpOAuthProvider> = provider;
    let oauth = McpOAuthService::new(
        store.clone(),
        [(target.server_id().clone(), provider.clone())],
    );
    let started = oauth
        .start(McpOAuthStartRequest {
            owner: 0,
            options: Default::default(),
            target: target.clone(),
            redirect_uri: "http://127.0.0.1:49152/callback".into(),
        })
        .await
        .unwrap();
    assert!(
        oauth
            .complete(McpOAuthCompleteRequest {
                owner: 0,
                issuer: None,
                state: callback_state(&started.authorization_url),
                flow_id: started.flow_id,
                authorization_code: SecretValue::new(b"authorization-code".to_vec()),
                current_target: target.clone()
            })
            .await
            .is_err()
    );
    assert_eq!(
        project_runtime_credential(secrets.load(target.credential_key()).unwrap().unwrap())
            .unwrap()
            .expose(),
        b"old-access"
    );
    let restarted = Arc::new(McpOAuthService::new(
        store,
        [(target.server_id().clone(), provider)],
    ));
    assert!(restarted.authorization(target).await.is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn logout_drains_other_directory_transports_without_retiring_a_concurrent_new_login() {
    let (oauth, target, secrets, provider) = fixture();
    let transports = Arc::new(McpOAuthTransports::default());
    let oauth = Arc::new(oauth.with_transports(transports.clone()));
    let other = Arc::new(
        McpOAuthService::new(
            secrets.clone(),
            [(
                target.server_id().clone(),
                provider as Arc<dyn McpOAuthProvider>,
            )],
        )
        .with_transports(transports),
    );
    let sign_in = async || {
        let started = oauth
            .start(McpOAuthStartRequest {
                owner: 7,
                options: Default::default(),
                target: target.clone(),
                redirect_uri: "http://127.0.0.1:49152/callback".into(),
            })
            .await
            .unwrap();
        oauth
            .complete(McpOAuthCompleteRequest {
                owner: 7,
                issuer: None,
                state: callback_state(&started.authorization_url),
                flow_id: started.flow_id,
                authorization_code: SecretValue::new(b"authorization-code".to_vec()),
                current_target: target.clone(),
            })
            .await
            .unwrap();
    };
    sign_in().await;
    let credential = other.authorization(target.clone()).await.unwrap();
    let old = credential.scope().unwrap();
    let lease = old.acquire().unwrap();
    let worker = oauth.clone();
    let logout_target = target.clone();
    let logout = tokio::spawn(async move { worker.logout(&logout_target).await });
    let deadline = Instant::now() + Duration::from_secs(3);
    while !old.is_closed() {
        assert!(
            Instant::now() < deadline,
            "logout did not close old transport"
        );
        tokio::task::yield_now().await;
    }
    assert!(
        !logout.is_finished(),
        "logout returned before the old invocation drained"
    );
    assert!(credential.bearer(None).await.is_err());
    sign_in().await;
    let fresh = oauth.authorization(target.clone()).await.unwrap();
    let fresh_scope = fresh.scope().unwrap();
    assert!(!fresh_scope.is_closed());
    drop(lease);
    tokio::time::timeout(Duration::from_secs(3), logout)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(!fresh_scope.is_closed());
    assert_eq!(fresh.bearer(None).await.unwrap(), "access-token");
    assert!(credential.bearer(Some("access-token")).await.is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_revoke_does_not_delete_a_login_completed_while_the_provider_was_waiting() {
    let (oauth, target, _, provider) = fixture();
    let oauth = Arc::new(oauth);
    let sign_in = async || {
        let started = oauth
            .start(McpOAuthStartRequest {
                owner: 7,
                options: Default::default(),
                target: target.clone(),
                redirect_uri: "http://127.0.0.1:49152/callback".into(),
            })
            .await
            .unwrap();
        oauth
            .complete(McpOAuthCompleteRequest {
                owner: 7,
                issuer: None,
                state: callback_state(&started.authorization_url),
                flow_id: started.flow_id,
                authorization_code: SecretValue::new(b"authorization-code".to_vec()),
                current_target: target.clone(),
            })
            .await
            .unwrap();
    };
    sign_in().await;
    let old = oauth.authorization(target.clone()).await.unwrap();
    let (entered, waiting) = std::sync::mpsc::sync_channel(1);
    let (release, resume) = std::sync::mpsc::sync_channel(1);
    *provider.revoke_entered.lock().unwrap() = Some(entered);
    *provider.revoke_resume.lock().unwrap() = Some(resume);
    {
        let worker = oauth.clone();
        let revoked_target = target.clone();
        let revoked = tokio::spawn(async move { worker.revoke(&revoked_target).await.unwrap() });
        waiting.recv_timeout(Duration::from_secs(3)).unwrap();
        assert!(old.scope().unwrap().is_closed());
        sign_in().await;
        let fresh = oauth.authorization(target.clone()).await.unwrap();
        release.send(()).unwrap();
        assert_eq!(revoked.await.unwrap(), DeleteSecretOutcome::NotFound);
        assert_eq!(fresh.bearer(None).await.unwrap(), "access-token");
        assert!(!fresh.scope().unwrap().is_closed());
        assert!(old.bearer(None).await.is_err());
    }
}
