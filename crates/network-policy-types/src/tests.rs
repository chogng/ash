use super::*;
use serde_json::json;

#[test]
fn environment_distinguishes_inherited_and_explicit_limits() {
    let mut frame = json!({
        "allowUpstreamProxy": false,
        "dangerouslyAllowAllUnixSockets": false,
        "managedAllowedDomainsOnly": true
    });
    let policy: EnvironmentNetworkPolicy = serde_json::from_value(frame.clone()).unwrap();
    assert!(!policy.requires_proxy);
    assert!(!policy.transparent_tcp);
    assert!(policy.review_domains.is_empty());
    assert_eq!(policy.allow_local_binding, None);
    frame["domains"] = json!(null);
    frame["unixSockets"] = json!(null);
    frame["allowLocalBinding"] = json!(null);
    assert_eq!(serde_json::to_value(policy).unwrap(), frame);

    frame["requiresProxy"] = json!(true);
    frame["transparentTcp"] = json!(true);
    frame["domains"] = json!({"**.test": "allow", "dev.test": "deny"});
    frame["reviewDomains"] = json!(["billing.test"]);
    frame["unixSockets"] = json!({});
    frame["allowLocalBinding"] = json!(false);
    let restricted: EnvironmentNetworkPolicy = serde_json::from_value(frame.clone()).unwrap();
    assert_eq!(restricted.allow_local_binding, Some(false));
    assert_eq!(restricted.unix_sockets, Some(Default::default()));
    assert_eq!(serde_json::to_value(restricted).unwrap(), frame);
}

#[test]
fn effective_domains_resolve_conflicts_without_reordering_the_rules() {
    use NetworkDomainPermission::Allow;
    use NetworkDomainPermission::Deny;
    use NetworkDomainPermission::None;

    let rule = |name: &str, permission| NetworkDomainPermissionEntry {
        pattern: name.to_owned(),
        permission,
    };
    let domains = NetworkDomainPermissions {
        entries: vec![
            rule("z.test", None),
            rule("*.a.test", Allow),
            rule("b.test", None),
            rule("z.test", Allow),
            rule("*.a.test", Deny),
            rule("*.a.test", Allow),
            rule("z.test", None),
        ],
    };
    assert_eq!(
        domains.effective_entries(),
        [
            rule("z.test", Allow),
            rule("*.a.test", Deny),
            rule("b.test", None)
        ]
    );
    assert_eq!(
        serde_json::to_string(&domains).unwrap(),
        r#"{"*.a.test":"deny","b.test":"none","z.test":"allow"}"#
    );
}

#[test]
fn duplicate_domain_keys_cannot_relax_a_denial() {
    let domains: NetworkDomainPermissions =
        serde_json::from_str(r#"{"api.test":"deny","api.test":"allow","api.test":"none"}"#)
            .unwrap();
    assert_eq!(
        serde_json::to_value(domains).unwrap(),
        json!({"api.test":"deny"})
    );
    for invalid in [json!({"api.test":"ask"}), json!({"entries":[]}), json!([])] {
        assert!(serde_json::from_value::<NetworkDomainPermissions>(invalid).is_err());
    }
}

#[test]
fn socket_paths_retain_executor_spelling_and_denied_keys() {
    let paths = json!({r"C:\runtime\agent.sock":"allow", "relative/../socket":"deny"});
    let sockets: NetworkUnixSocketPermissions = serde_json::from_value(paths.clone()).unwrap();
    assert_eq!(
        sockets.entries[r"C:\runtime\agent.sock"],
        NetworkUnixSocketPermission::Allow
    );
    assert_eq!(serde_json::to_value(sockets).unwrap(), paths);
    assert!(
        serde_json::from_value::<NetworkUnixSocketPermissions>(json!({"sock":"none"})).is_err()
    );
}

#[test]
fn credential_declarations_default_fields_and_reject_misspellings() {
    let empty: CredentialProviderConfig = serde_json::from_value(json!({})).unwrap();
    assert_eq!(
        serde_json::to_value(empty).unwrap(),
        json!({"env":[], "patterns":[], "url_prefixes":[], "auth":[]})
    );
    let value = json!({
        "env": ["SERVICE_TOKEN"],
        "patterns": ["SERVICE_*"],
        "url_prefixes": ["https://api.test/v1/"],
        "url_prefix_from_env": "SERVICE_ENDPOINT",
        "auth": ["bearer", "token", "basic", "header"],
        "header": "X-Service-Key",
        "prefix": "Key "
    });
    let provider: CredentialProviderConfig = serde_json::from_value(value.clone()).unwrap();
    assert_eq!(serde_json::to_value(provider).unwrap(), value);
    for invalid in [json!({"urlPrefixes":[]}), json!({"auth":["other"]})] {
        assert!(serde_json::from_value::<CredentialProviderConfig>(invalid).is_err());
    }
}

#[cfg(feature = "schema")]
#[test]
fn credential_schema_matches_the_configuration_fields() {
    let schema = serde_json::to_value(schemars::schema_for!(CredentialProviderConfig)).unwrap();
    let properties = schema["properties"].as_object().unwrap();
    assert!(properties.contains_key("url_prefix_from_env"));
    assert_eq!(properties["url_prefixes"]["type"], "array");
    assert_eq!(schema["additionalProperties"], false);
    assert_eq!(
        schema["$defs"]["CredentialAuthMethod"]["enum"],
        json!(["bearer", "token", "basic", "header"])
    );
}

#[test]
fn blocked_decisions_and_sources_use_their_wire_names() {
    for (value, expected) in [
        (NetworkPolicyDecision::Ask, "ask"),
        (NetworkPolicyDecision::Deny, "deny"),
    ] {
        assert_eq!(value.as_str(), expected);
        assert_eq!(serde_json::to_value(value).unwrap(), expected);
    }
    for (value, expected) in [
        (NetworkDecisionSource::BaselinePolicy, "baseline_policy"),
        (NetworkDecisionSource::ModeGuard, "mode_guard"),
        (NetworkDecisionSource::ProxyState, "proxy_state"),
        (NetworkDecisionSource::Decider, "decider"),
    ] {
        assert_eq!(value.as_str(), expected);
        assert_eq!(serde_json::to_value(value).unwrap(), expected);
    }
    assert!(serde_json::from_str::<NetworkPolicyDecision>(r#""allow""#).is_err());
}
