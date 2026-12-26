use super::*;
use ash_glm::GlmProvider;
use ash_secrets::MemorySecretStore;
use ash_secrets::SecretKey;
use ash_secrets::SecretStore;
use ash_secrets::SecretValue;
use serde_json::json;
use std::collections::BTreeMap;

#[test]
fn advisory_calls_do_not_disable_retries() {
    #[derive(Default)]
    struct Count(usize);
    impl ModelEventSink for Count {
        fn emit(&mut self, _: ModelStreamEvent) -> Result<(), ModelProviderError> {
            self.0 += 1;
            Ok(())
        }
    }
    let mut sink = Count::default();
    let mut attempt = AttemptEvents {
        sink: &mut sink,
        emitted: false,
    };
    attempt
        .emit(ModelStreamEvent::ToolCallCompleted(
            ash_protocol::ToolCall {
                id: ash_protocol::ToolCallId::new("call").unwrap(),
                name: ash_protocol::ToolName::new("weather").unwrap(),
                arguments: json!({}),
            },
        ))
        .unwrap();
    assert!(!attempt.emitted);
    attempt
        .emit(ModelStreamEvent::TextDelta("ok".into()))
        .unwrap();
    assert!(attempt.emitted);
    assert_eq!(sink.0, 2);
}

#[tokio::test]
async fn unavailable_keyring_does_not_block_credential_free_connections() {
    let root = tempfile::tempdir().unwrap();
    let secrets = Arc::new(ash_secrets::UnavailableSecretStore);
    let client = production_client().unwrap();
    let kimi = KimiOAuth::with_client(secrets.clone(), client.clone());
    let xai = supergrok::SuperGrokOAuth::with_client(
        secrets.clone(),
        client.clone(),
        root.path().join("xai.lock"),
    );
    let runtime = ModelProviderRuntime::with_client_and_secrets(
        ProviderConfigRegistry::builtin(),
        client,
        secrets,
    )
    .with_kimi_oauth(kimi)
    .with_supergrok_oauth(xai);

    let custom: ModelProviderConfig = serde_json::from_value(json!({
        "connection":"custom-optional", "provider":"custom-optional",
        "baseUrl":"https://optional.example.test/v1",
        "custom":{"name":"Optional key", "protocol":"responses", "model":"fixture", "contextWindow":272000}
    })).unwrap();
    let selected = runtime
        .preferred_connections(&BTreeMap::from([(
            custom.connection.clone(),
            custom.clone(),
        )]))
        .await
        .unwrap();
    assert_eq!(
        selected[&ProviderId::new("ollama").unwrap()]
            .connection
            .as_str(),
        "ollama"
    );
    assert!(!selected.contains_key(&ProviderId::new("openai").unwrap()));
    assert!(!selected.contains_key(&ProviderId::new("kimi").unwrap()));
    assert!(!selected.contains_key(&ProviderId::new("xai").unwrap()));
    assert!(!selected.contains_key(&custom.provider));
    assert!(matches!(
        runtime
            .build_model(
                &custom,
                &ModelRef::new(custom.provider.clone(), ModelId::new("fixture").unwrap()),
            )
            .await,
        Err(ModelProviderError::Credential(_))
    ));
    // Discovery may skip an unreadable account; selecting it still reports the error.
    for (connection, provider, model) in [
        ("openai", "openai", "gpt-5.6"),
        ("kimi-subscription", "kimi", "kimi-k2.6"),
        ("xai-subscription", "xai", "grok-4.5"),
    ] {
        let config = ModelProviderConfig::for_connection(
            ash_protocol::ModelConnectionId::new(connection).unwrap(),
        );
        let model = ModelRef::new(
            ProviderId::new(provider).unwrap(),
            ModelId::new(model).unwrap(),
        );
        assert!(matches!(
            match runtime.build_model(&config, &model).await {
                Ok(model) =>
                    model
                        .execute_async(
                            &ModelRequest::text("hello"),
                            &ash_async_utils::CancellationSource::new().token(),
                            None
                        )
                        .await,
                Err(error) => Err(error),
            },
            Err(ModelProviderError::Credential(_))
        ));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unreadable_subscription_does_not_block_its_ready_api_connection() {
    let root = tempfile::tempdir().unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    let client = production_client().unwrap();
    let runtime = ModelProviderRuntime::with_client_and_secrets(
        ProviderConfigRegistry::builtin(),
        client.clone(),
        secrets.clone(),
    )
    .with_kimi_oauth(KimiOAuth::with_client(secrets.clone(), client.clone()))
    .with_supergrok_oauth(supergrok::SuperGrokOAuth::with_client(
        secrets.clone(),
        client,
        root.path().join("xai.lock"),
    ));
    let credentials =
        ProviderCredentialService::new(ProviderConfigRegistry::builtin(), secrets.clone());
    for provider in ["kimi", "xai"] {
        credentials
            .set_api_key(
                &ash_protocol::ModelConnectionId::new(provider).unwrap(),
                b"api-key".to_vec(),
            )
            .unwrap();
        secrets
            .store(
                &SecretKey::new(format!("provider/{provider}/current/oauth")).unwrap(),
                &SecretValue::new(b"invalid credential".to_vec()),
            )
            .unwrap();
    }
    let selected = runtime
        .preferred_connections(&BTreeMap::new())
        .await
        .unwrap();
    for provider in ["kimi", "xai"] {
        assert_eq!(
            selected[&ProviderId::new(provider).unwrap()]
                .connection
                .as_str(),
            provider
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unreadable_api_key_does_not_block_another_ready_connection() {
    struct PartlyUnavailable(MemorySecretStore);
    impl SecretStore for PartlyUnavailable {
        fn load(
            &self,
            key: &SecretKey,
        ) -> Result<Option<SecretValue>, ash_secrets::SecretStoreError> {
            if key
                == &crate::provider_api_key_secret_key(
                    &ash_protocol::ModelConnectionId::new("openai").unwrap(),
                )
            {
                return Err(ash_secrets::SecretStoreError::new(
                    ash_secrets::SecretStoreErrorKind::BackendFailure,
                    "unreadable fixture credential",
                ));
            }
            self.0.load(key)
        }

        fn store(
            &self,
            key: &SecretKey,
            value: &SecretValue,
        ) -> Result<(), ash_secrets::SecretStoreError> {
            self.0.store(key, value)
        }

        fn delete(
            &self,
            key: &SecretKey,
        ) -> Result<ash_secrets::DeleteSecretOutcome, ash_secrets::SecretStoreError> {
            self.0.delete(key)
        }
    }
    let secrets = Arc::new(PartlyUnavailable(MemorySecretStore::default()));
    let credentials =
        ProviderCredentialService::new(ProviderConfigRegistry::builtin(), secrets.clone());
    credentials
        .set_api_key(
            &ash_protocol::ModelConnectionId::new("anthropic").unwrap(),
            b"api-key".to_vec(),
        )
        .unwrap();
    let runtime = ModelProviderRuntime::with_secrets(ProviderConfigRegistry::builtin(), secrets);
    let selected = runtime
        .preferred_connections(&BTreeMap::new())
        .await
        .unwrap();
    assert!(selected.contains_key(&ProviderId::new("anthropic").unwrap()));
    assert!(!selected.contains_key(&ProviderId::new("openai").unwrap()));
    assert!(credentials.catalog().is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn glm_connection_priority_follows_ready_credentials() {
    let secrets = Arc::new(MemorySecretStore::default());
    let client = production_client().unwrap();
    let runtime = ModelProviderRuntime::with_client_and_secrets(
        ProviderConfigRegistry::builtin(),
        client.clone(),
        secrets.clone(),
    )
    .with_glm_accounts([
        GlmOAuth::with_client(GlmProvider::BigModel, secrets.clone(), client.clone()),
        GlmOAuth::with_client(GlmProvider::Zai, secrets.clone(), client),
    ]);
    let credentials =
        ProviderCredentialService::new(ProviderConfigRegistry::builtin(), secrets.clone());
    for id in ["bigmodel", "zai"] {
        credentials
            .set_api_key(
                &ash_protocol::ModelConnectionId::new(id).unwrap(),
                b"api-key".to_vec(),
            )
            .unwrap();
    }
    let resolution = runtime
        .resolve_connection_selection(&BTreeMap::new())
        .await
        .unwrap();
    for id in ["bigmodel", "zai"] {
        let connection = ash_protocol::ModelConnectionId::new(id).unwrap();
        assert_eq!(
            resolution.preferred[&ProviderId::new(id).unwrap()].connection,
            connection
        );
        assert_eq!(
            resolution.reasons[&connection],
            ProviderConnectionSelection::Selected
        );
    }
    for (id, expected) in [
        ("openai", ProviderConnectionSelection::CredentialsNotReady),
        (
            "openai-compatible",
            ProviderConnectionSelection::ConfigurationRequired,
        ),
        ("ollama", ProviderConnectionSelection::Selected),
    ] {
        assert_eq!(
            resolution.reasons[&ash_protocol::ModelConnectionId::new(id).unwrap()],
            expected
        );
    }
    let selected = async |provider: &str| {
        let selected = runtime
            .preferred_connections(&BTreeMap::new())
            .await
            .unwrap();
        selected[&ProviderId::new(provider).unwrap()]
            .connection
            .to_string()
    };
    assert_eq!(selected("bigmodel").await, "bigmodel");
    let store_plan = |provider: &str| {
        secrets
            .store(
                &SecretKey::new(format!("provider/{provider}/current/oauth")).unwrap(),
                &SecretValue::new(
                    serde_json::to_vec(&json!({
                        "account_id": provider,
                        "email": null,
                        "display_name": null,
                        "model_key": "plan-key",
                        "revision": 1,
                    }))
                    .unwrap(),
                ),
            )
            .unwrap();
    };
    store_plan("zai");
    assert_eq!(selected("zai").await, "zai-coding-plan");
    assert_eq!(selected("bigmodel").await, "bigmodel");
    store_plan("bigmodel");
    assert_eq!(selected("bigmodel").await, "bigmodel-coding-plan");
    secrets
        .delete(&SecretKey::new("provider/bigmodel/current/oauth").unwrap())
        .unwrap();
    assert_eq!(selected("zai").await, "zai-coding-plan");
    assert_eq!(selected("bigmodel").await, "bigmodel");
    secrets
        .delete(&SecretKey::new("provider/zai/current/oauth").unwrap())
        .unwrap();
    assert_eq!(selected("bigmodel").await, "bigmodel");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unreadable_glm_login_does_not_block_other_connections() {
    let secrets = Arc::new(MemorySecretStore::default());
    let client = production_client().unwrap();
    let bigmodel = GlmOAuth::with_client(GlmProvider::BigModel, secrets.clone(), client.clone());
    let runtime = ModelProviderRuntime::with_client_and_secrets(
        ProviderConfigRegistry::builtin(),
        client.clone(),
        secrets.clone(),
    )
    .with_glm_accounts([
        bigmodel.clone(),
        GlmOAuth::with_client(GlmProvider::Zai, secrets.clone(), client),
    ]);
    secrets
        .store(
            &SecretKey::new("provider/bigmodel/current/oauth").unwrap(),
            &SecretValue::new(b"invalid credential".to_vec()),
        )
        .unwrap();
    assert!(bigmodel.api_target().is_err());
    assert!(
        !runtime
            .preferred_connections(&BTreeMap::new())
            .await
            .unwrap()
            .contains_key(&ProviderId::new("bigmodel").unwrap())
    );

    ProviderCredentialService::new(ProviderConfigRegistry::builtin(), secrets)
        .set_api_key(
            &ash_protocol::ModelConnectionId::new("bigmodel").unwrap(),
            b"api-key".to_vec(),
        )
        .unwrap();
    let selected = runtime
        .preferred_connections(&BTreeMap::new())
        .await
        .unwrap();
    assert_eq!(
        selected[&ProviderId::new("bigmodel").unwrap()]
            .connection
            .as_str(),
        "bigmodel"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn glm_request_rejects_an_account_switch_between_identity_and_target_reads() {
    let secrets = Arc::new(MemorySecretStore::default());
    let key = SecretKey::new("provider/zai/current/oauth").unwrap();
    let save = |account: &str, model_key: &str| {
        secrets
            .store(
                &key,
                &SecretValue::new(
                    serde_json::to_vec(&json!({
                        "account_id": account,
                        "email": null,
                        "display_name": null,
                        "model_key": model_key,
                        "revision": 1,
                    }))
                    .unwrap(),
                ),
            )
            .unwrap();
    };
    save("account-a", "key-a");
    let auth = GlmOAuth::with_client(
        GlmProvider::Zai,
        secrets.clone(),
        production_client().unwrap(),
    );
    let target = ProviderTarget::Glm(auth);
    let bound = target.identity().await.unwrap();
    save("account-b", "key-b");
    let resolved = target.resolve().await.unwrap();
    assert!(resolved.ensure_account(&bound).is_err());
    assert_eq!(resolved.api_target().headers()[0].value(), "Bearer key-b");
}
