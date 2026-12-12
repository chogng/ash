use super::*;
use crate::test_support::Ink;
use crate::test_support::identity;
use crate::test_support::ink;
use crate::test_support::registry_cache;
use http_test_support::Server;
use http_test_support::response;
use serde_json::json;

#[test]
fn catalog_refresh_checks_the_record_but_discards_it_on_export() {
    let mut sample = ink();
    sample.release["bundle_download_url"] = json!("https://ink.invalid/signed-link");
    let selected = sample.metadata();
    assert_eq!(selected.id.as_deref(), Some("ash-ink_1"));
    assert_eq!(
        serde_json::to_value(&selected).unwrap(),
        json!({"bundle_download_url":"https://ink.invalid/signed-link"})
    );
    let debug = format!("{selected:?}");
    for private in [
        "ink.invalid",
        "ash-ink_1",
        "ink-stable",
        "signature",
        "sha256",
    ] {
        assert!(!debug.contains(private));
    }
    for invalid in [
        json!({"secret":true}),
        json!("x?y"),
        json!("z".repeat(129)),
        json!(""),
    ] {
        sample.release["id"] = invalid;
        let refreshed = sample.metadata();
        assert!(refreshed.id.is_none());
        assert!(selected.same_signing(&refreshed));
    }
    for field in ["algorithm", "sha256", "key_id", "signature"] {
        let mut changed = ink();
        changed.release["signing"][field] = json!("substitution");
        assert!(!selected.same_signing(&changed.metadata()));
    }
}

#[tokio::test]
async fn only_missing_and_null_signatures_can_bypass_verification() {
    let mut sample = ink();
    let server = sample.server();
    for record in [json!({}), json!({"signing":null})] {
        sample.release = record;
        assert_eq!(
            sample
                .download(&server, &registry_cache(), SigningKeyAccess::Public)
                .await,
            Ok(PluginArchiveVerification::NotRequired)
        );
        assert!(
            sample
                .metadata()
                .same_signing(&RemotePluginArchiveDownload::default())
        );
    }
    for invalid in [json!([]), json!(true), json!({}), json!("")] {
        sample.release = json!({"signing":invalid});
        assert_eq!(
            sample
                .download(&server, &registry_cache(), SigningKeyAccess::Public)
                .await,
            Err(Failure::MalformedMetadata)
        );
    }
    server.assert_no_more_requests();
}

#[tokio::test]
async fn reject_bad_records_and_altered_zip_before_resolving_identity() {
    let base = Url::parse("https://ink.invalid/").unwrap();
    let verify = async |sample: Ink| {
        sample
            .metadata()
            .verify(
                sample.bytes(),
                "marketplace",
                &base,
                &registry_cache(),
                |_| async { panic!("unexpected identity lookup") },
            )
            .await
            .unwrap_err()
    };
    for (field, invalid) in [
        ("key_id", json!("  ")),
        ("key_id", json!("q".repeat(513))),
        ("signature", json!("")),
        ("signature", json!("?")),
        ("signature", json!("A".repeat(2052))),
        ("sha256", json!("A".repeat(64))),
        ("sha256", json!("z".repeat(64))),
        ("sha256", json!("aa")),
        ("algorithm", json!(null)),
    ] {
        let mut sample = ink();
        sample.release["signing"][field] = invalid;
        assert_eq!(verify(sample).await, Failure::MalformedMetadata);
    }
    let mut unsupported = ink();
    unsupported.release["signing"]["algorithm"] = json!("ECDSA");
    assert_eq!(
        verify(unsupported).await,
        Failure::UnsupportedArchiveAlgorithm
    );
    let mut altered = ink();
    altered.zip = STANDARD.encode(b"changed");
    assert_eq!(verify(altered).await, Failure::DigestMismatch);
}

#[tokio::test]
async fn publisher_signature_binds_the_zip_even_if_the_digest_is_replaced() {
    let mut sample = ink();
    sample.release["bundle_download_url"] = json!("https://ink.invalid/file");
    sample.release["signing"]["url"] = json!("https://ink.invalid/keys");
    let server = sample.server();
    let cache = registry_cache();
    assert_eq!(
        sample
            .download(&server, &cache, SigningKeyAccess::Public)
            .await,
        Ok(PluginArchiveVerification::Verified)
    );
    let get = server.request();
    assert_eq!(
        get.line,
        "GET /catalog/ink/ps/plugins/signing-keys HTTP/1.1"
    );
    assert!(!get.has_header("authorization"));
    let mut bytes = sample.bytes();
    bytes.push(0);
    sample.zip = STANDARD.encode(&bytes);
    sample.release["signing"]["sha256"] = json!(hex::encode(digest(&SHA256, &bytes)));
    assert_eq!(
        sample
            .download(&server, &cache, SigningKeyAccess::Public)
            .await,
        Err(Failure::SignatureMismatch)
    );
    server.assert_no_more_requests();
}

#[tokio::test]
async fn evaluation_keys_need_both_the_account_collection_and_an_identity() {
    let mut sample = ink();
    let mut eval = sample.directory["keys"][0].clone();
    eval["purpose"] = json!("EVAL_PLUGIN_RELEASE_ARCHIVE_SIGNING");
    eval["key_id"] = json!("preview");
    sample.directory["eval_keys"] = json!([eval]);
    sample.directory["keys"][0]["purpose"] = eval["purpose"].clone();
    let server = sample.server();
    let cache = registry_cache();
    assert_eq!(
        sample.download(&server, &cache, identity("sam")).await,
        Err(Failure::UnsupportedKeyPurpose)
    );
    sample.release["signing"]["key_id"] = json!("preview");
    assert_eq!(
        sample.download(&server, &cache, identity("sam")).await,
        Ok(PluginArchiveVerification::Verified)
    );
    assert_eq!(
        sample
            .download(&server, &cache, SigningKeyAccess::Public)
            .await,
        Err(Failure::UnsupportedKeyPurpose)
    );
    let account = server.request();
    assert_eq!(account.header("authorization"), "Bearer ink-test");
    assert_eq!(account.header("chatgpt-account-id"), "sam");
    assert!(!server.request().has_header("authorization"));
    server.assert_no_more_requests();
}

#[tokio::test]
async fn key_policy_errors_are_local_to_the_selected_key() {
    for (field, value, failure) in [
        ("purpose", "RELEASE_NOTES", Failure::UnsupportedKeyPurpose),
        ("algorithm", "EC", Failure::UnsupportedKeyAlgorithm),
        (
            "public_key_spki_der_base64",
            "??",
            Failure::InvalidPublicKey,
        ),
        (
            "public_key_spki_der_base64",
            "YWJj",
            Failure::InvalidPublicKey,
        ),
    ] {
        let mut sample = ink();
        let mut other = sample.directory["keys"][0].clone();
        other["key_id"] = json!("other");
        other[field] = json!(value);
        sample.directory["keys"].as_array_mut().unwrap().push(other);
        let server = sample.server();
        let cache = registry_cache();
        assert_eq!(
            sample.download(&server, &cache, identity("larry")).await,
            Ok(PluginArchiveVerification::Verified)
        );
        sample.release["signing"]["key_id"] = json!("other");
        assert_eq!(
            sample.download(&server, &cache, identity("larry")).await,
            Err(failure)
        );
        server.request();
        server.assert_no_more_requests();
    }
}

#[tokio::test]
async fn reject_untrusted_endpoints_and_redirects_even_if_the_transport_follows_them() {
    let cache = registry_cache();
    for input in [
        "http://ink.invalid",
        "file:///ink",
        "https://u@ink.invalid",
        "https://:pw@ink.invalid",
        "https://ink.invalid?query",
        "https://ink.invalid#fragment",
    ] {
        let failure = cache
            .lookup(&Url::parse(input).unwrap(), "ink-stable", |_| async {
                panic!("unexpected credential resolution")
            })
            .await
            .err();
        assert_eq!(failure, Some(Failure::SigningKeysUnavailable));
    }
    let sample = ink();
    let destination = sample.server();
    let redirect = Server::reply(format!("HTTP/1.1 302 Found\r\nLocation: {}/keys\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        destination.url()).into_bytes());
    assert_eq!(
        sample.download(&redirect, &cache, identity("amy")).await,
        Err(Failure::SigningKeysUnavailable)
    );
    assert!(redirect.request().has_header("authorization"));
    redirect.assert_no_more_requests();
    destination.assert_no_more_requests();
}

#[tokio::test]
async fn invalid_or_ambiguous_directory_rejects_the_whole_publication() {
    let sample = ink();
    let key = &sample.directory["keys"][0];
    let mut huge = key.clone();
    huge["public_key_spki_der_base64"] = json!("x".repeat(16385));
    let many: Vec<_> = (0..65)
        .map(|i| {
            let mut entry = key.clone();
            entry["key_id"] = json!(i.to_string());
            entry
        })
        .collect();
    for changes in [
        json!({"keys":[]}),
        json!({"keys":[key, key]}),
        json!({"eval_keys":[key]}),
        json!({"cache_ttl_seconds":-1}),
        json!({"cache_ttl_seconds":u64::MAX}),
        json!({"keys":[key, huge]}),
        json!({"keys":many}),
        json!({"padding":"p".repeat(131072)}),
    ] {
        let mut directory = sample.directory.clone();
        directory
            .as_object_mut()
            .unwrap()
            .extend(changes.as_object().unwrap().clone());
        let server = Server::reply(response(200, &directory.to_string()));
        assert_eq!(
            sample
                .download(&server, &registry_cache(), SigningKeyAccess::Public)
                .await,
            Err(Failure::InvalidSigningKeysResponse)
        );
    }
}
