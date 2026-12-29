use crate::NetworkDomainPermission;
use crate::NetworkDomainPermissionEntry;
use crate::NetworkDomainPermissions;
use crate::NetworkMode;
use crate::NetworkProtocol;
use crate::NetworkProxyConfig;
use crate::NetworkRequest;
use crate::canonical_allow_pattern;
use crate::canonical_deny_pattern;
use crate::canonical_review_pattern;
use crate::config::Admission;
use crate::config::Policy;
use crate::decision::BlockReason;
use crate::domain_matcher::DomainRules;
use crate::is_non_public_ip;
use std::io;
use std::net::SocketAddr;

fn domain_config(allow: &[&str], deny: &[&str], review: &[&str]) -> NetworkProxyConfig {
    let entries = [
        (allow, NetworkDomainPermission::Allow),
        (deny, NetworkDomainPermission::Deny),
    ]
    .into_iter()
    .flat_map(|(names, permission)| {
        names.iter().map(move |name| NetworkDomainPermissionEntry {
            pattern: name.to_string(),
            permission,
        })
    })
    .collect();
    NetworkProxyConfig {
        domains: Some(NetworkDomainPermissions { entries }),
        review_domains: review.iter().map(|s| s.to_string()).collect(),
        ..NetworkProxyConfig::default()
    }
}

fn request(host: &str) -> NetworkRequest {
    NetworkRequest::new(NetworkProtocol::Http, host, 80)
        .unwrap()
        .with_method("GET")
}

#[test]
fn domain_globs_distinguish_apex_children_and_single_bytes() {
    let config = domain_config(
        &[
            "*.Children.Example.",
            "**.Includes.Example",
            "a?b.example",
            "node-*.example",
            "x??.example",
        ],
        &["**.internal.children.example", "node-?.example"],
        &["*.manual.includes.example"],
    );
    let rules = DomainRules::new(config.domains.as_ref(), &config.review_domains).unwrap();
    for name in [
        "a.b.children.example",
        "A.Children.Example",
        "includes.example",
        "nested.includes.example",
        "a.b.example",
        "node-.example",
        "node-23.example",
        "xé.example",
    ] {
        assert!(rules.allows(name), "{name}");
    }
    for name in [
        "children.example",
        ".children.example",
        "includes.example.evil",
        "notincludes.example",
        "ab.example",
        "aé b.example",
        "aéb.example",
        "a12b.example",
        "x1.example",
    ] {
        assert!(!rules.allows(name), "{name}");
    }
    assert!(rules.denies("internal.children.example"));
    assert!(rules.denies("deep.internal.children.example"));
    assert!(rules.denies("node-7.example"));
    assert!(!rules.denies("node-42.example"));
    assert!(!rules.reviews("manual.includes.example"));
    assert!(rules.reviews("db.manual.includes.example"));
}

#[test]
fn canonical_selectors_reject_unsupported_glob_syntax() {
    assert_eq!(
        canonical_allow_pattern(" ?*.MiX.eXaMple.:443 ").unwrap(),
        "*.mix.example"
    );
    assert_eq!(
        canonical_deny_pattern("[2001:DB8:0::01]:80").unwrap(),
        "2001:db8::1"
    );
    assert_eq!(canonical_review_pattern("**.ORG.").unwrap(), "**.org");
    assert_eq!(
        canonical_allow_pattern("LOCALHOST:*").unwrap(),
        "localhost:*"
    );
    assert_eq!(canonical_allow_pattern("[::1]:?").unwrap(), "[::1]:*");
    for pattern in ["*", "[*]", "**.*", "*:443", "**.[*]:80"] {
        assert!(canonical_deny_pattern(pattern).is_err(), "{pattern}");
    }
    for pattern in [
        "",
        "  ",
        "*.",
        "**.",
        "ok.**.org",
        "api[123].example",
        "{api,www}.example",
        "bad .example",
        "http://example",
        "bad\\example",
        "example:bad",
        "example:443:80",
        "[127.0.0.1]",
        "a.example/path",
    ] {
        assert!(canonical_allow_pattern(pattern).is_err(), "{pattern}");
        assert!(canonical_review_pattern(pattern).is_err(), "{pattern}");
    }
}

#[test]
fn deny_then_mandatory_review_then_static_grant_then_miss() {
    let mut config = domain_config(
        &["**.forge.example", "private.forge.example"],
        &["private.forge.example", "*.banned.forge.example"],
        &["private.forge.example", "review.forge.example"],
    );
    let policy = Policy::compile(&config).unwrap();
    for name in ["private.forge.example", "odd.banned.forge.example"] {
        assert!(matches!(
            policy.check_target(&request(name), 123),
            Err(BlockReason::Denied)
        ));
    }
    assert!(matches!(
        policy.check_target(&request("forge.example"), 123),
        Ok(Admission::Allow)
    ));
    for name in ["review.forge.example", "unknown.example"] {
        assert!(matches!(
            policy.check_target(&request(name), 123),
            Ok(Admission::Review)
        ));
    }
    config.managed_allowed_domains_only = true;
    let fixed = Policy::compile(&config).unwrap();
    assert!(matches!(
        fixed.check_target(&request("unknown.example"), 123),
        Err(BlockReason::NotAllowed)
    ));
    assert!(matches!(
        fixed.check_target(&request("review.forge.example"), 123),
        Ok(Admission::Review)
    ));
}

#[test]
fn local_and_reserved_addresses_need_explicit_grants() {
    let config = domain_config(&["*", "localhost:*", "127.*", "[::1]:*"], &[], &[]);
    let policy = Policy::compile(&config).unwrap();
    assert!(matches!(
        policy.check_target(&request("public.example"), 123),
        Ok(Admission::Allow)
    ));
    for host in [
        "localhost",
        "127.0.0.1",
        "127.1",
        "10.50.10.1",
        "100.64.0.1",
        "169.254.1.2",
        "192.168.1.1",
        "224.1.2.3",
        "::",
        "::1",
        "::ffff:127.0.0.1",
        "64:ff9b::a00:1",
        "fe80::1",
    ] {
        assert!(
            matches!(
                policy.check_target(&request(host), 123),
                Err(BlockReason::NotAllowedLocal)
            ),
            "{host}"
        );
    }
    let explicit = Policy::compile(&domain_config(
        &["127.0.0.1", "localhost", "[::1]"],
        &[],
        &[],
    ))
    .unwrap();
    for host in ["127.0.0.1", "localhost", "[::1]"] {
        assert!(matches!(
            explicit.check_target(&request(host), 123),
            Ok(Admission::Allow)
        ));
        assert!(matches!(
            explicit.check_target(&request(host), 80),
            Err(BlockReason::NotAllowedLocal)
        ));
    }
    assert!(!is_non_public_ip("1.1.1.1".parse().unwrap()));
    assert!(!is_non_public_ip("2606:4700:4700::1111".parse().unwrap()));
}

#[test]
fn every_resolved_ip_is_checked_without_live_dns() {
    let policy = Policy::compile(&domain_config(
        &["release.example"],
        &["8.8.?.8"],
        &["9.9.9.9"],
    ))
    .unwrap();
    let target = request("release.example");
    let check = |other: &str| {
        let addresses: [SocketAddr; 2] = ["1.1.1.1:80".parse().unwrap(), other.parse().unwrap()];
        policy.check_addresses(&target, 123, &addresses)
    };
    for address in ["8.8.8.8:80", "[::ffff:8.8.8.8]:80"] {
        assert!(matches!(check(address), Err(BlockReason::Denied)));
    }
    for address in [
        "10.0.0.1:80",
        "127.0.0.1:80",
        "[::1]:80",
        "[::ffff:127.0.0.1]:80",
    ] {
        assert!(matches!(check(address), Err(BlockReason::NotAllowedLocal)));
    }
    assert_eq!(check("9.9.9.9:80"), Err(BlockReason::NotAllowed));
    assert_eq!(check("1.0.0.1:80"), Ok(()));
    let reviewed = Policy::compile(&domain_config(
        &["release.example"],
        &[],
        &["release.example", "9.9.9.9"],
    ))
    .unwrap();
    assert!(matches!(
        reviewed.check_target(&target, 123),
        Ok(Admission::Review)
    ));
    assert!(
        reviewed
            .check_addresses(&target, 123, &["9.9.9.9:80".parse().unwrap()])
            .is_ok()
    );
    assert!(matches!(
        policy.check_target(&request("64:ff9b::808:808"), 123),
        Err(BlockReason::Denied)
    ));
}

#[test]
fn importing_environment_policy_never_ignores_an_unsupported_route() {
    let mut policy: crate::EnvironmentNetworkPolicy = serde_json::from_value(serde_json::json!({
        "domains": {"pinned.example": "allow"},
        "reviewDomains": ["pinned.example"],
        "allowUpstreamProxy": false,
        "dangerouslyAllowAllUnixSockets": false,
        "managedAllowedDomainsOnly": true
    }))
    .unwrap();
    let config = NetworkProxyConfig::try_from(policy.clone()).unwrap();
    assert_eq!(config.mode, NetworkMode::Full);
    assert!(config.managed_allowed_domains_only);
    assert_eq!(config.review_domains, ["pinned.example"]);
    assert_eq!(config.domains.unwrap().entries[0].pattern, "pinned.example");
    policy.transparent_tcp = true;
    assert_eq!(
        NetworkProxyConfig::try_from(policy).unwrap_err().kind(),
        io::ErrorKind::Unsupported
    );
}

#[test]
fn literal_restrictions_cover_aliases_but_grants_stay_specific() {
    let config = domain_config(&["8.8.8.8"], &[], &[]);
    let grant = DomainRules::new(config.domains.as_ref(), &[]).unwrap();
    assert!(grant.allows("8.8.8.8"));
    assert!(!grant.allows("::ffff:8.8.8.8"));
    assert!(!grant.allows("64:ff9b::808:808"));
    for selector in [
        "8.8.8.8",
        "0x08080808",
        "134744072",
        "[::ffff:8.8.8.8]",
        "64:ff9b::808:808",
    ] {
        let config = domain_config(&[], &[selector], &[selector]);
        let rules = DomainRules::new(config.domains.as_ref(), &config.review_domains).unwrap();
        for name in ["8.8.8.8", "::ffff:8.8.8.8", "64:ff9b::808:808"] {
            assert!(
                rules.denies(name) && rules.reviews(name),
                "{selector} -> {name}"
            );
        }
    }
    let config = domain_config(&[], &["::ffff:8.8.*"], &[]);
    let rules = DomainRules::new(config.domains.as_ref(), &config.review_domains).unwrap();
    assert!(rules.denies("8.8.8.8"));
    assert!(!rules.denies("8.18.8.8"));
}

#[test]
fn self_dials_are_rejected_before_approval_even_through_address_aliases() {
    let policy = Policy::compile(&NetworkProxyConfig::default()).unwrap();
    for name in [
        "0.0.0.0",
        "127.1",
        "::",
        "::1",
        "::ffff:127.0.0.1",
        "64:ff9b::7f00:1",
    ] {
        assert!(matches!(
            policy.check_target(&request(name), 80),
            Err(BlockReason::NotAllowedLocal)
        ));
    }
}
