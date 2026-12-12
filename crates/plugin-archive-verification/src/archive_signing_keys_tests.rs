use super::*;
use crate::test_support::identity;
use crate::test_support::ink;
use crate::test_support::registry;
use crate::test_support::registry_cache;
use http_test_support::Server;
use http_test_support::response;
use serde_json::json;

async fn select(
    cache: &SigningKeyCache,
    url: &Url,
    id: &str,
    access: SigningKeyAccess,
) -> Result<(), Failure> {
    cache
        .lookup(url, id, |_| std::future::ready(Ok(access)))
        .await
        .map(drop)
}

#[tokio::test]
async fn fresh_publications_are_replaced_on_rotation_and_invalidated_on_refusal() {
    let mut sample = ink();
    let old = response(200, &sample.directory.to_string());
    sample.directory["keys"][0]["key_id"] = json!("new");
    let rotated = response(200, &sample.directory.to_string());
    let mut replies = [
        old,
        rotated.clone(),
        rotated,
        response(403, ""),
        response(503, ""),
    ]
    .into_iter();
    let server = Server::start(move |out| out.write_all(&replies.next().unwrap()).unwrap());
    let url = registry(&server);
    let cache = registry_cache();
    let get = |id| select(&cache, &url, id, SigningKeyAccess::Public);
    get("ink-stable").await.unwrap();
    get("new").await.unwrap();
    assert_eq!(get("ink-stable").await, Err(Failure::UnknownSigningKey));
    assert_eq!(get("absent").await, Err(Failure::SigningKeysUnavailable));
    assert_eq!(get("new").await, Err(Failure::SigningKeysUnavailable));
    for _ in 0..5 {
        server.request();
    }
    server.assert_no_more_requests();
}

#[tokio::test]
async fn headers_and_source_path_scope_an_authenticated_directory() {
    let cache = registry_cache();
    let server = ink().server();
    let url = registry(&server);
    let trailing = Url::parse(&format!("{url}/")).unwrap();
    let other = url.join("paper").unwrap();
    let get = |base, access| select(&cache, base, "ink-stable", access);
    let fields = |token: &str, proof: &str| {
        SigningKeyAccess::Authenticated(vec![
            HttpHeader::new("chatgpt-account-id", "anna"),
            HttpHeader::new("X-Proof", proof),
            HttpHeader::new("AUTHORIZATION", token),
        ])
    };
    for (base, access) in [
        (&url, identity("anna")),
        (&url, identity("ben")),
        (&other, identity("anna")),
        (&url, fields("Bearer ink-test", "x")),
        (&url, fields("Bearer ink-test", "y")),
        (&url, fields("Bearer other", "y")),
    ] {
        get(base, access).await.unwrap();
        server.request();
    }
    get(
        &trailing,
        SigningKeyAccess::Authenticated(vec![
            HttpHeader::new("chatgpt-account-id", "anna"),
            HttpHeader::new("AUTHORIZATION", "Bearer ink-test"),
        ]),
    )
    .await
    .unwrap();
    assert!(!format!("{cache:?}").contains("ink-test"));
    assert_eq!(
        get(&url, SigningKeyAccess::Authenticated(Vec::new())).await,
        Err(Failure::AuthenticationRequired)
    );
    assert_eq!(
        cache
            .lookup(&url, "ink-stable", |_| async {
                Err(Failure::AuthenticationRequired)
            })
            .await
            .err(),
        Some(Failure::AuthenticationRequired)
    );
    server.assert_no_more_requests();
    for _ in 0..2 {
        get(
            &url,
            SigningKeyAccess::Authenticated(vec![HttpHeader::new("X-Proof", "per-request")]),
        )
        .await
        .unwrap();
        server.request();
    }
    server.assert_no_more_requests();
}

#[tokio::test]
async fn eight_most_recent_accounts_keep_their_keys() {
    let server = ink().server();
    let url = registry(&server);
    let cache = registry_cache();
    let account = |i: u8| select(&cache, &url, "ink-stable", identity(&i.to_string()));
    for i in 0..8 {
        account(i).await.unwrap();
        server.request();
    }
    account(0).await.unwrap();
    account(8).await.unwrap();
    account(0).await.unwrap();
    assert_eq!(server.request().header("chatgpt-account-id"), "8");
    server.assert_no_more_requests();
    account(1).await.unwrap();
    assert_eq!(server.request().header("chatgpt-account-id"), "1");
    server.assert_no_more_requests();
}

#[tokio::test]
async fn only_overlapping_requests_share_zero_ttl_misses_or_errors() {
    for (code, id, expected) in [
        (200, "ink-stable", Ok(())),
        (200, "missing", Err(Failure::UnknownSigningKey)),
        (503, "ink-stable", Err(Failure::SigningKeysUnavailable)),
    ] {
        let mut sample = ink();
        sample.directory["cache_ttl_seconds"] = json!(0);
        let reply = response(code, &sample.directory.to_string());
        let (resume, gate) = std::sync::mpsc::channel();
        let mut gate = Some(gate);
        let server = Server::start(move |out| {
            if let Some(wait) = gate.take() {
                wait.recv_timeout(Duration::from_secs(5)).unwrap();
            }
            out.write_all(&reply).unwrap();
        });
        let url = registry(&server);
        let cache = registry_cache();
        let get = |name| select(&cache, &url, id, identity(name));
        // The last branch releases the HTTP server after all waiters have
        // entered the cache on this task, without sleeps or timing guesses.
        let (a, b, c, d, ()) = tokio::join!(biased;
            get("a"), get("b"), get("a"), get("b"), async { resume.send(()).unwrap() }
        );
        assert_eq!([a, b, c, d], [expected; 4]);
        let mut users =
            [server.request(), server.request()].map(|r| r.header("chatgpt-account-id").to_owned());
        users.sort();
        assert_eq!(users, ["a", "b"]);
        server.assert_no_more_requests();
        assert_eq!(get("a").await, expected);
        server.request();
        server.assert_no_more_requests();
    }
}

#[tokio::test]
async fn dropping_a_refresh_gives_the_waiter_a_new_attempt_without_restoring_old_keys() {
    let (resume, gate) = std::sync::mpsc::channel();
    let (started, ready) = tokio::sync::oneshot::channel();
    let mut started = Some(started);
    let ok = response(200, &ink().directory.to_string());
    let mut calls = 0;
    let server = Server::start(move |out| {
        calls += 1;
        if calls == 2 {
            started.take().unwrap().send(()).unwrap();
            gate.recv_timeout(Duration::from_secs(5)).unwrap();
        }
        if calls == 3 {
            out.write_all(&response(403, "")).unwrap();
        } else {
            out.write_all(&ok).unwrap();
        }
    });
    let url = registry(&server);
    let cache = registry_cache();
    let get = |id| select(&cache, &url, id, SigningKeyAccess::Public);
    get("ink-stable").await.unwrap();
    let mut pending = Box::pin(get("missing"));
    tokio::select! {
        _ = &mut pending => panic!("response should still be blocked"),
        result = tokio::time::timeout(Duration::from_secs(5),ready) => result.unwrap().unwrap(),
    }
    let (result, ()) = tokio::join!(biased; get("ink-stable"), async {
        drop(pending);
        resume.send(()).unwrap();
    });
    assert_eq!(result, Err(Failure::SigningKeysUnavailable));
    for _ in 0..3 {
        server.request();
    }
    server.assert_no_more_requests();
}
