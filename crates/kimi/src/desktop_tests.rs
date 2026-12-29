use super::*;
use ash_async_utils::CancellationSource;
use ash_client::ClientResponse;
use ash_client::OperationClient;
use ash_secrets::MemorySecretStore;

pub(super) fn config(key: &str, base_url: &str) -> String {
    format!(
        r#"[providers.daimon-kimi-code]
type = "kimi"
base_url = "{base_url}"
api_key = "{key}"
"#
    )
}

#[test]
fn desktop_connection_reads_current_key_without_copying_or_rewriting_it() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("config.toml");
    let initial = config("first-key", DESKTOP_GATEWAY);
    fs::write(&path, &initial).unwrap();
    let desktop = KimiDesktop::at(path.clone(), Arc::new(MemorySecretStore::default()));

    assert!(desktop.is_ready());
    let first = desktop.api_target().unwrap();
    assert_eq!(first.base_url(), DESKTOP_GATEWAY);
    assert!(first.headers().iter().any(|header| {
        header.name() == "Authorization" && header.value() == "Bearer first-key"
    }));
    let first_identity = desktop.catalog_identity().unwrap();
    assert!(!first_identity.contains("first-key"));
    assert_eq!(fs::read_to_string(&path).unwrap(), initial);

    let rotated = config("second-key", DESKTOP_GATEWAY);
    fs::write(&path, &rotated).unwrap();
    let second = desktop.api_target().unwrap();
    assert!(second.headers().iter().any(|header| {
        header.name() == "Authorization" && header.value() == "Bearer second-key"
    }));
    assert_ne!(first_identity, desktop.catalog_identity().unwrap());
    assert_eq!(fs::read_to_string(&path).unwrap(), rotated);
}

#[test]
fn search_requires_desktops_explicit_service_and_does_not_fall_back_to_the_model_key() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("config.toml");
    let desktop = KimiDesktop::at(path.clone(), Arc::new(MemorySecretStore::default()));
    let model = config("chat-only", DESKTOP_GATEWAY);
    let service = format!(
        r#"
[services.moonshot_search]
base_url = "{DESKTOP_GATEWAY}/search"
api_key = "search-only"
"#
    );
    for invalid in [
        String::new(),
        service.replace("search-only", " "),
        service.replace("/search", "/other"),
        service.replace("agent-gw.kimi.com", "api.kimi.com"),
        service.replace("https:", "http:"),
        service.replace("/search", "/search?x=1"),
    ] {
        fs::write(&path, format!("{model}{invalid}")).unwrap();
        assert!(desktop.is_ready());
        assert!(desktop.search_target().is_err());
    }
    let initial = format!("{model}{service}");
    fs::write(&path, &initial).unwrap();
    let target = desktop.search_target().unwrap();
    assert_eq!(target.base_url(), DESKTOP_GATEWAY);
    assert_eq!(
        target
            .headers()
            .iter()
            .filter(|h| h.name() == "Authorization")
            .map(|h| h.value())
            .collect::<Vec<_>>(),
        ["Bearer search-only"]
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), initial);
}

#[test]
fn desktop_connection_rejects_other_endpoints_and_missing_credentials() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("config.toml");
    let desktop = KimiDesktop::at(path.clone(), Arc::new(MemorySecretStore::default()));
    assert!(!desktop.is_ready());

    fs::write(&path, config("key", "https://example.test/coding/v1")).unwrap();
    assert!(!desktop.is_ready());
    assert!(desktop.api_target().is_err());

    fs::write(&path, config("", DESKTOP_GATEWAY)).unwrap();
    assert!(!desktop.is_ready());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn desktop_quota_is_bound_to_the_gateway_and_the_current_credential() {
    struct Gateway {
        rotate: Option<PathBuf>,
    }

    impl OperationClient for Gateway {
        fn execute_async<'a>(
            &'a self,
            request: &'a ash_client::ClientRequest,
            _: &'a ash_client::CancellationToken,
            sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
        ) -> ash_client::OperationFuture<'a> {
            Box::pin(async move {
                if sink.is_some() {
                    return Err(ash_client::ClientError::InvalidRequest(
                        "streaming unavailable".into(),
                    ));
                }
                assert_eq!(request.url(), format!("{DESKTOP_GATEWAY}/usages"));
                assert_eq!(request.method(), ash_http_client::HttpMethod::Get);
                assert!(request.headers().iter().any(|header| {
                    header.name() == "Authorization" && header.value() == "Bearer first-key"
                }));
                if let Some(path) = &self.rotate {
                    fs::write(path, config("second-key", DESKTOP_GATEWAY)).unwrap();
                }
                Ok(ClientResponse::new(
                    200,
                    Vec::new(),
                    br#"{"totalQuota":{"limit":"400","used":"100"}}"#.to_vec(),
                ))
            })
        }
    }

    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("config.toml");
    let initial = config("first-key", DESKTOP_GATEWAY);
    fs::write(&path, &initial).unwrap();
    let desktop = KimiDesktop::at(path.clone(), Arc::new(MemorySecretStore::default()));
    let cancellation = CancellationSource::new().token();
    let quota = desktop
        .read_usage(&Gateway { rotate: None }, &cancellation)
        .await
        .unwrap()
        .total
        .unwrap();
    assert_eq!(quota.used_ratio, 0.25);
    assert_eq!(fs::read_to_string(&path).unwrap(), initial);

    let gateway = Gateway { rotate: Some(path) };
    assert_eq!(
        desktop
            .read_usage(&gateway, &cancellation)
            .await
            .unwrap_err()
            .kind(),
        KimiErrorKind::AccountChanged
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sign_out_only_stops_ash_reuse_and_survives_reopening_the_profile() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("config.toml");
    let original = config("first-key", DESKTOP_GATEWAY);
    fs::write(&path, &original).unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    let desktop = KimiDesktop::at(path.clone(), secrets.clone());
    desktop.set_reuse_enabled(false).await.unwrap();
    let reopened = KimiDesktop::at(path.clone(), secrets);
    assert!(reopened.can_reconnect());
    assert!(reopened.api_target().is_err());
    assert!(reopened.catalog_identity().is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), original);
    reopened.set_reuse_enabled(true).await.unwrap();
    assert!(desktop.is_ready());
    assert_eq!(fs::read_to_string(&path).unwrap(), original);
}
