use super::catalog;
use super::connector_dto;
use serde_json::json;

#[test]
fn provider_accounts_do_not_offer_api_tokens() {
    let provider = connector_dto(false, false, false, false);
    assert_eq!(provider["disconnected"], json!([]));
    for state in [
        "connecting",
        "connected",
        "unavailable",
        "reauthorizationRequired",
    ] {
        assert_eq!(provider[state], json!(["disconnect"]));
    }
    let token = connector_dto(true, false, false, false);
    assert_eq!(token["disconnected"], json!(["connectApiToken"]));
    assert_eq!(
        token["unavailable"],
        json!(["connectApiToken", "disconnect"])
    );
    assert_eq!(
        token["reauthorizationRequired"],
        json!(["reauthorizeApiToken", "disconnect"])
    );
}

#[test]
fn oauth_takes_precedence_and_exposes_only_supported_lifecycle_actions() {
    for mcp in [false, true] {
        let device = connector_dto(mcp, false, true, false);
        assert_eq!(device["oauthMethods"], json!(["device"]));
        assert_eq!(device["connected"], json!(["disconnect"]));
        assert_eq!(
            connector_dto(mcp, false, true, true)["connected"],
            json!(["revokeOAuth"])
        );
        let both = connector_dto(mcp, true, true, false);
        assert_eq!(both["oauthMethods"], json!(["browser", "device"]));
        assert_eq!(both["disconnected"], json!(["connectOAuth"]));
        assert_eq!(
            both["reauthorizationRequired"],
            json!(["reauthorizeOAuth", "disconnect"])
        );
        assert_eq!(both["connected"], json!(["refreshOAuth", "revokeOAuth"]));
        assert_eq!(
            connector_dto(mcp, true, false, false)["oauthMethods"],
            json!(["browser"])
        );
    }
}

#[test]
fn all_capability_combinations_are_exported_once() {
    let table = catalog();
    assert_eq!(table["version"], 1);
    let rows = table["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 16);
    for (index, row) in rows.iter().enumerate() {
        assert!(
            rows[..index]
                .iter()
                .all(|other| other["capabilities"] != row["capabilities"])
        );
    }
}
