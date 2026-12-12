use super::*;
use crate::test_support::auth_headers;
use crate::test_support::base_url;
use crate::test_support::cache;
use crate::test_support::fixture;
use crate::test_support::key_request;
use crate::test_support::serve_keys;
use http_test_support::Server;
use http_test_support::response;
use serde_json::Value;
use serde_json::json;
use std::task::Context as TaskContext;
use std::task::Waker;
use tokio::sync::oneshot;

fn keys() -> Value {
    fixture()["signing_keys_response"].take()
}

fn auth() -> Vec<HttpHeader> {
    auth_headers("token", "account")
}

const KEY: &str = "codex-test-rsa-2048-v1";

#[tokio::test]
async fn respects_server_ttl_and_refreshes_once_per_missing_key_lookup() {
    for (ttl, requests) in [(600, 1), (0, 2)] {
        let mut keys = keys();
        keys["cache_ttl_seconds"] = json!(ttl);
        let server = serve_keys(&keys);
        let url = base_url(&server);
        let cache = cache();
        for _ in 0..2 {
            let key = cache.key(&url, KEY, key_request(auth())).await.unwrap();
            assert_eq!(key.key_id, KEY);
            assert!(!format!("{key:?}").contains(&key.public_key_spki_der_base64));
        }
        for _ in 0..requests {
            server.request();
        }
        for _ in 0..2 {
            assert_eq!(
                cache.key(&url, "unknown", key_request(auth())).await,
                Err(ArchiveVerificationFailure::UnknownSigningKey)
            );
            server.request();
            server.assert_no_more_requests();
        }
    }
}

#[tokio::test]
async fn rotation_replaces_the_entire_published_key_set() {
    let mut next = keys();
    next["keys"][0]["key_id"] = json!("rotated");
    let mut responses = [
        response(200, &keys().to_string()),
        response(200, &next.to_string()),
        response(200, &next.to_string()),
    ]
    .into_iter();
    let server = Server::start(move |stream| stream.write_all(&responses.next().unwrap()).unwrap());
    let url = base_url(&server);
    let cache = cache();
    cache.key(&url, KEY, key_request(auth())).await.unwrap();
    let rotated = cache
        .key(&url, "rotated", key_request(auth()))
        .await
        .unwrap();
    assert_eq!(rotated.key_id, "rotated");
    assert_eq!(
        cache.key(&url, KEY, key_request(auth())).await,
        Err(ArchiveVerificationFailure::UnknownSigningKey)
    );
}

#[tokio::test]
async fn denied_refresh_invalidates_a_previously_known_key() {
    let mut responses = [
        response(200, &keys().to_string()),
        response(403, ""),
        response(403, ""),
    ]
    .into_iter();
    let server = Server::start(move |stream| stream.write_all(&responses.next().unwrap()).unwrap());
    let url = base_url(&server);
    let cache = cache();
    cache.key(&url, KEY, key_request(auth())).await.unwrap();
    for id in ["unknown", KEY] {
        assert_eq!(
            cache.key(&url, id, key_request(auth())).await,
            Err(ArchiveVerificationFailure::SigningKeysUnavailable)
        );
    }
}

#[tokio::test]
async fn endpoint_account_token_and_runtime_proofs_isolate_key_lists() {
    let server = serve_keys(&keys());
    let cache = cache();
    let base = base_url(&server);
    let other = Url::parse(&format!("{}/other", server.url())).unwrap();
    let mut proof = auth();
    proof.push(HttpHeader::new("X-Proof", "proof-1"));
    for (url, headers) in [
        (&base, auth()),
        (&base, auth_headers("new", "account")),
        (&base, auth_headers("token", "other")),
        (&base, proof),
        (&other, auth()),
    ] {
        cache.key(url, KEY, key_request(headers)).await.unwrap();
        server.request();
    }
    let mut reordered = auth();
    reordered.reverse();
    let trailing = Url::parse(&format!("{base}/")).unwrap();
    cache
        .key(&trailing, KEY, key_request(reordered))
        .await
        .unwrap();
    assert_eq!(
        cache
            .key(&base, KEY, |_| async {
                Err(ArchiveVerificationFailure::AuthenticationRequired)
            })
            .await,
        Err(ArchiveVerificationFailure::AuthenticationRequired)
    );
    assert_eq!(
        cache.key(&base, KEY, key_request(vec![])).await,
        Err(ArchiveVerificationFailure::AuthenticationRequired)
    );
    server.assert_no_more_requests();
    for _ in 0..2 {
        cache
            .key(
                &base,
                KEY,
                key_request(vec![HttpHeader::new("X-Proof", "custom")]),
            )
            .await
            .unwrap();
        server.request();
    }
}

#[test]
fn evicts_least_recently_used_scope_and_redacts_request_material() {
    let cache = cache();
    let request = |account: usize| {
        HttpRequest::new(
            HttpMethod::Get,
            "https://registry.test/ps/plugins/signing-keys",
            auth_headers("private-token", &account.to_string()),
            vec![],
        )
        .unwrap()
    };
    let first = cache.scope(&request(0));
    let second = cache.scope(&request(1));
    for n in 2..MAX_CACHED_SCOPES {
        cache.scope(&request(n));
    }
    assert!(Arc::ptr_eq(&first, &cache.scope(&request(0))));
    cache.scope(&request(MAX_CACHED_SCOPES));
    assert!(Arc::ptr_eq(&first, &cache.scope(&request(0))));
    assert!(!Arc::ptr_eq(&second, &cache.scope(&request(1))));
    assert_eq!(cache.scopes.lock().unwrap().len(), MAX_CACHED_SCOPES);
    assert!(!format!("{cache:?}").contains("private-token"));
}

#[tokio::test]
async fn concurrent_lookups_share_expired_missing_and_failed_results_only_within_a_scope() {
    for (status, id, expected) in [
        (200, KEY, Ok(KEY)),
        (
            200,
            "absent",
            Err(ArchiveVerificationFailure::UnknownSigningKey),
        ),
        (
            503,
            KEY,
            Err(ArchiveVerificationFailure::SigningKeysUnavailable),
        ),
    ] {
        let mut keys = keys();
        keys["cache_ttl_seconds"] = json!(0);
        let bytes = response(status, &keys.to_string());
        let (release, wait) = std::sync::mpsc::channel();
        let mut hold = Some(wait);
        let server = Server::start(move |stream| {
            if let Some(wait) = hold.take() {
                wait.recv_timeout(Duration::from_secs(5)).unwrap();
            }
            stream.write_all(&bytes).unwrap();
        });
        let base = base_url(&server);
        let cache = cache();
        // Poll each lookup through the generation read before the owner can publish.
        let mut pending = Vec::new();
        for token in ["first", "second", "first", "first", "second"] {
            let mut lookup =
                Box::pin(cache.key(&base, id, key_request(auth_headers(token, "account"))));
            assert!(
                lookup
                    .as_mut()
                    .poll(&mut TaskContext::from_waker(Waker::noop()))
                    .is_pending()
            );
            pending.push(lookup);
        }
        release.send(()).unwrap();
        for lookup in pending {
            let key = lookup.await;
            assert_eq!(
                key.as_ref().map(|k| k.key_id.as_str()).map_err(|e| *e),
                expected
            );
        }
        let mut sent =
            [server.request(), server.request()].map(|r| r.header("authorization").to_owned());
        sent.sort();
        assert_eq!(sent, ["Bearer first", "Bearer second"]);
        server.assert_no_more_requests();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn waiter_retries_a_cancelled_refresh_without_reading_stale_keys() {
    let (started, started_rx) = oneshot::channel();
    let (release, released) = std::sync::mpsc::channel();
    let mut started = Some(started);
    let mut count = 0;
    let server = Server::start(move |stream| {
        count += 1;
        if count == 2 {
            started.take().unwrap().send(()).unwrap();
            released.recv_timeout(Duration::from_secs(5)).unwrap();
        }
        stream
            .write_all(&response(200, &keys().to_string()))
            .unwrap();
    });
    let cache = Arc::new(cache());
    let url = base_url(&server);
    cache.key(&url, KEY, key_request(auth())).await.unwrap();
    let owner = tokio::spawn({
        let cache = Arc::clone(&cache);
        let url = url.clone();
        async move { cache.key(&url, "unknown", key_request(auth())).await }
    });
    tokio::time::timeout(Duration::from_secs(5), started_rx)
        .await
        .unwrap()
        .unwrap();
    let mut waiter = std::pin::pin!(cache.key(&url, KEY, key_request(auth())));
    assert!(
        waiter
            .as_mut()
            .poll(&mut TaskContext::from_waker(Waker::noop()))
            .is_pending()
    );
    owner.abort();
    assert!(owner.await.unwrap_err().is_cancelled());
    release.send(()).unwrap();
    assert_eq!(waiter.await.unwrap().key_id, KEY);
    for _ in 0..3 {
        server.request();
    }
    server.assert_no_more_requests();
}

#[tokio::test]
async fn rejects_invalid_oversized_or_duplicate_key_lists() {
    let valid = keys();
    let key = &valid["keys"][0];
    let mut oversized = key.clone();
    oversized["public_key_spki_der_base64"] = json!("a".repeat(MAX_PUBLIC_KEY_BASE64_BYTES + 1));
    let mut eval = key.clone();
    eval["purpose"] = json!(EVAL_ARCHIVE_PURPOSE);
    let excessive = (0..=MAX_SIGNING_KEYS)
        .map(|i| {
            let mut key = key.clone();
            key["key_id"] = json!(i.to_string());
            key
        })
        .collect::<Vec<_>>();
    for body in [
        json!({"keys": [], "cache_ttl_seconds": 30}),
        json!({"keys": [key, key], "cache_ttl_seconds": 30}),
        json!({"keys": [key], "eval_keys": [eval], "cache_ttl_seconds": 30}),
        json!({"keys": [key], "cache_ttl_seconds": -1}),
        json!({"keys": [oversized], "cache_ttl_seconds": 30}),
        json!({"keys": excessive, "cache_ttl_seconds": 30}),
        json!({"keys": [key], "cache_ttl_seconds": 30, "padding": "a".repeat(MAX_SIGNING_KEYS_RESPONSE_BYTES)}),
    ] {
        let server = serve_keys(&body);
        assert_eq!(
            cache()
                .key(&base_url(&server), KEY, key_request(auth()))
                .await,
            Err(ArchiveVerificationFailure::InvalidSigningKeysResponse)
        );
    }
}

#[tokio::test]
async fn invalid_service_urls_never_resolve_authentication() {
    for endpoint in [
        "file:///tmp/",
        "http://example.test",
        "https://user@example.test",
        "https://example.test/?query",
        "https://example.test/#fragment",
    ] {
        let url = Url::parse(endpoint).unwrap();
        assert_eq!(
            cache()
                .key(&url, KEY, |_| async { panic!("unexpected authentication") })
                .await,
            Err(ArchiveVerificationFailure::SigningKeysUnavailable)
        );
    }
}
