use super::Catalog;
use super::PROGRAM;
use serde_json::Value;
use serde_json::json;
use std::sync::Arc;

#[tokio::test]
async fn catalog_is_cached_per_program_and_rejects_invalid_exports() {
    let first = Catalog::current().await.unwrap();
    let second = Catalog::current().await.unwrap();
    assert!(Arc::ptr_eq(&first, &second));
    let program = PROGRAM.selected().await.unwrap();
    let bytes = program.run(&[], 32 * 1024).await.unwrap();
    let export: Value = serde_json::from_slice(&bytes).unwrap();
    for (field, invalid) in [
        ("/version", json!(2)),
        ("/rows", json!([])),
        (
            "/rows/1/capabilities",
            export["rows"][0]["capabilities"].clone(),
        ),
        ("/rows/0/oauthMethods", json!(["browser", "browser"])),
        ("/rows/0/connected", json!(["disconnect", "disconnect"])),
        ("/rows/0/disconnected", json!(["connectUnknown"])),
    ] {
        let mut changed = export.clone();
        *changed.pointer_mut(field).unwrap() = invalid;
        assert!(
            Catalog::parse(&serde_json::to_vec(&changed).unwrap()).is_err(),
            "{field}"
        );
    }
    for field in [
        "account",
        "connectionGeneration",
        "credentialCleanupPending",
    ] {
        let mut changed = export.clone();
        changed["rows"][0][field] = json!("forged");
        assert!(
            Catalog::parse(&serde_json::to_vec(&changed).unwrap()).is_err(),
            "{field}"
        );
    }
}
