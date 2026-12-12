use super::*;
use crate::test_support::auth_headers;
use crate::test_support::base_url;
use crate::test_support::cache;
use crate::test_support::fixture;
use crate::test_support::key_request;
use crate::test_support::serve_keys;
use http_test_support::Server;
use serde_json::json;

const SCOPE: &str = "marketplace";

fn signed_fixture() -> (Vec<u8>, Value) {
    let fixture = fixture();
    let archive = STANDARD
        .decode(fixture["archive_base64"].as_str().expect("archive base64"))
        .expect("valid archive base64");
    (archive, fixture)
}

fn download(signing: &Value) -> RemotePluginArchiveDownload {
    serde_json::from_value(json!({"signing": signing})).unwrap()
}

async fn unexpected_key_request(url: Url) -> Result<SigningKeyAccess, ArchiveVerificationFailure> {
    panic!("unexpected signing-key request to {url}");
}

#[tokio::test]
async fn verifies_production_compatible_archive_and_rejects_tampering() {
    let cache = cache();
    let (archive, fixture) = signed_fixture();
    // An eval key in the public list cannot be used, even by an authenticated caller.
    let mut keys = fixture["signing_keys_response"].clone();
    let mut eval_key = keys["keys"][0].clone();
    eval_key["key_id"] = json!("old-eval-key");
    eval_key["purpose"] = json!("EVAL_PLUGIN_RELEASE_ARCHIVE_SIGNING");
    keys["keys"].as_array_mut().unwrap().push(eval_key.clone());
    eval_key["key_id"] = json!("scoped-eval-key");
    keys["eval_keys"] = json!([eval_key]);
    let server = serve_keys(&keys);
    let base_url = base_url(&server);
    let auth = auth_headers("user-token", "account");
    let metadata = download(&fixture["signing"]);

    assert_eq!(
        metadata
            .verify(
                archive.clone(),
                SCOPE,
                &base_url,
                &cache,
                key_request(auth.clone())
            )
            .await,
        Ok((archive.clone(), PluginArchiveVerification::Verified))
    );
    let request = server.request();
    assert_eq!(
        request.line,
        "GET /backend-api/ps/plugins/signing-keys HTTP/1.1"
    );
    assert_eq!(request.header("authorization"), "Bearer user-token");
    assert_eq!(request.header("chatgpt-account-id"), "account");
    let mut eval_signing = fixture["signing"].clone();
    eval_signing["key_id"] = json!("old-eval-key");
    assert_eq!(
        download(&eval_signing)
            .verify(
                archive.clone(),
                SCOPE,
                &base_url,
                &cache,
                key_request(auth.clone())
            )
            .await,
        Err(ArchiveVerificationFailure::UnsupportedKeyPurpose)
    );
    eval_signing["key_id"] = json!("scoped-eval-key");
    assert_eq!(
        download(&eval_signing)
            .verify(
                archive.clone(),
                SCOPE,
                &base_url,
                &cache,
                key_request(auth.clone())
            )
            .await,
        Ok((archive.clone(), PluginArchiveVerification::Verified))
    );
    let mut altered_archive = archive.clone();
    altered_archive[0] ^= 1;
    assert_eq!(
        metadata
            .verify(
                altered_archive.clone(),
                SCOPE,
                &base_url,
                &cache,
                unexpected_key_request
            )
            .await,
        Err(ArchiveVerificationFailure::DigestMismatch)
    );
    let mut altered_signing = fixture["signing"].clone();
    altered_signing["sha256"] = json!(hex::encode(digest(&SHA256, &altered_archive)));
    assert_eq!(
        download(&altered_signing)
            .verify(
                altered_archive,
                SCOPE,
                &base_url,
                &cache,
                key_request(auth.clone())
            )
            .await,
        Err(ArchiveVerificationFailure::SignatureMismatch)
    );
    server.assert_no_more_requests();
}

#[tokio::test]
async fn rejects_malformed_and_unsupported_signing_metadata() {
    let cache = cache();
    let (archive, fixture) = signed_fixture();
    for (field, value, failure) in [
        (
            "sha256",
            json!("A".repeat(64)),
            ArchiveVerificationFailure::MalformedMetadata,
        ),
        (
            "signature",
            json!("not base64"),
            ArchiveVerificationFailure::MalformedMetadata,
        ),
        (
            "signature",
            json!(""),
            ArchiveVerificationFailure::MalformedMetadata,
        ),
        (
            "signature",
            json!("A".repeat(MAX_SIGNATURE_BASE64_BYTES + 4)),
            ArchiveVerificationFailure::MalformedMetadata,
        ),
        (
            "key_id",
            json!("x".repeat(MAX_KEY_ID_BYTES + 1)),
            ArchiveVerificationFailure::MalformedMetadata,
        ),
        (
            "key_id",
            json!(""),
            ArchiveVerificationFailure::MalformedMetadata,
        ),
        (
            "algorithm",
            json!("RSA_PSS_SHA256"),
            ArchiveVerificationFailure::UnsupportedArchiveAlgorithm,
        ),
    ] {
        let mut signing = fixture["signing"].clone();
        signing[field] = value;
        assert_eq!(
            download(&signing)
                .verify(
                    archive.clone(),
                    SCOPE,
                    &Url::parse("https://example.test").unwrap(),
                    &cache,
                    unexpected_key_request
                )
                .await,
            Err(failure)
        );
    }
}

#[tokio::test]
async fn applies_release_signing_presence_at_download() {
    let cache = cache();
    let (archive, _) = signed_fixture();
    for (raw, expected) in [
        (
            r#"{}"#,
            Ok((archive.clone(), PluginArchiveVerification::NotRequired)),
        ),
        (
            r#"{"signing":null}"#,
            Ok((archive.clone(), PluginArchiveVerification::NotRequired)),
        ),
        (
            r#"{"signing":{}}"#,
            Err(ArchiveVerificationFailure::MalformedMetadata),
        ),
        (
            r#"{"signing":true}"#,
            Err(ArchiveVerificationFailure::MalformedMetadata),
        ),
    ] {
        let download: RemotePluginArchiveDownload =
            serde_json::from_str(raw).expect("verification failures are deferred until download");
        assert_eq!(
            download
                .verify(
                    archive.clone(),
                    SCOPE,
                    &Url::parse("https://example.test").unwrap(),
                    &cache,
                    unexpected_key_request
                )
                .await,
            expected
        );
    }
}

#[tokio::test]
async fn rejects_keys_with_unsupported_purpose_algorithm_or_invalid_material() {
    let (archive, fixture) = signed_fixture();
    let auth = auth_headers("user-token", "account");
    for (field, value, failure) in [
        (
            "purpose",
            "OTHER_PURPOSE",
            ArchiveVerificationFailure::UnsupportedKeyPurpose,
        ),
        (
            "algorithm",
            "RSA_PSS_SHA256",
            ArchiveVerificationFailure::UnsupportedKeyAlgorithm,
        ),
        (
            "public_key_spki_der_base64",
            "invalid",
            ArchiveVerificationFailure::InvalidPublicKey,
        ),
    ] {
        let mut keys = fixture["signing_keys_response"].clone();
        keys["keys"][0][field] = json!(value);
        let server = serve_keys(&keys);
        let base_url = base_url(&server);
        let cache = cache();
        assert_eq!(
            download(&fixture["signing"])
                .verify(
                    archive.clone(),
                    SCOPE,
                    &base_url,
                    &cache,
                    key_request(auth.clone())
                )
                .await,
            Err(failure)
        );
    }
}

#[test]
fn retains_verification_metadata_only_for_download() {
    let url = "https://example.com/archive";
    let signing = json!({"sha256": "digest", "key_id": "key", "signature": "signature", "algorithm": "algorithm"});
    let release_id = "pluginrel_0123456789abcdef0123456789abcdef";
    let release = json!({"id": release_id, "bundle_download_url": url, "signing": signing});
    let download: RemotePluginArchiveDownload = serde_json::from_value(release).unwrap();
    assert_eq!(
        download.release_id.as_ref(),
        Some(&PluginReleaseId(release_id.to_owned()))
    );
    for sensitive in [url, "digest", "signature", "algorithm", "key_id"] {
        assert!(!format!("{download:?}").contains(sensitive));
    }
    assert!(matches!(download.signing, ArchiveVerification::Present(_)));
    assert_eq!(
        serde_json::to_value(&download).unwrap(),
        json!({"bundle_download_url": url})
    );
    let malformed: RemotePluginArchiveDownload =
        serde_json::from_value(json!({"id": {"unexpected": "object"}, "signing": {}})).unwrap();
    assert_eq!(malformed.release_id, None);
    assert_eq!(malformed.signing, ArchiveVerification::Malformed);
    let unsigned: RemotePluginArchiveDownload = serde_json::from_value(json!({})).unwrap();
    assert_eq!(unsigned.release_id, None);
    assert_eq!(unsigned.signing, ArchiveVerification::Absent);
}

#[tokio::test]
async fn redirected_key_fetch_never_forwards_credentials() {
    let (archive, fixture) = signed_fixture();
    let target = serve_keys(&fixture["signing_keys_response"]);
    let redirect = Server::reply(
        format!("HTTP/1.1 307 Temporary Redirect\r\nLocation: {}/ps/plugins/signing-keys\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", target.url()).into_bytes(),
    );
    assert_eq!(
        download(&fixture["signing"])
            .verify(
                archive,
                SCOPE,
                &base_url(&redirect),
                &cache(),
                key_request(auth_headers("test", "account")),
            )
            .await,
        Err(ArchiveVerificationFailure::SigningKeysUnavailable)
    );
    assert_eq!(
        redirect.request().line,
        "GET /backend-api/ps/plugins/signing-keys HTTP/1.1"
    );
    redirect.assert_no_more_requests();
    target.assert_no_more_requests();
}

#[tokio::test]
async fn public_download_cannot_use_an_eval_key_or_provide_a_key_url() {
    let (archive, fixture) = signed_fixture();
    let mut eval = fixture["signing_keys_response"]["keys"][0].clone();
    eval["purpose"] = json!("EVAL_PLUGIN_RELEASE_ARCHIVE_SIGNING");
    let server = serve_keys(&json!({"keys": [], "eval_keys": [eval], "cache_ttl_seconds": 600}));
    let cache = cache();
    let metadata: RemotePluginArchiveDownload = serde_json::from_value(json!({
        "id": "pluginrel_test",
        "bundle_download_url": "https://other.invalid/download",
        "signing": fixture["signing"]
    }))
    .unwrap();
    let url = base_url(&server);
    let (verified, outcome) = metadata
        .verify(
            archive.clone(),
            SCOPE,
            &url,
            &cache,
            key_request(auth_headers("token", "test")),
        )
        .await
        .unwrap();
    assert_eq!(verified, archive);
    assert_eq!(outcome, PluginArchiveVerification::Verified);
    assert_eq!(
        metadata
            .verify(archive, SCOPE, &url, &cache, |_| async {
                Ok(SigningKeyAccess::Public)
            })
            .await,
        Err(ArchiveVerificationFailure::UnsupportedKeyPurpose)
    );
    assert!(server.request().has_header("authorization"));
    let public = server.request();
    assert_eq!(
        public.line,
        "GET /backend-api/ps/plugins/signing-keys HTTP/1.1"
    );
    assert!(!public.has_header("authorization"));
    server.assert_no_more_requests();
}
