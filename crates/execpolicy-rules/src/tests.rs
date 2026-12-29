use super::*;
use ash_utils_absolute_path::AbsolutePathBuf;
use serde_json::json;

fn argv(words: &[&str]) -> Vec<String> {
    words.iter().map(|word| (*word).to_owned()).collect()
}

fn executable(directory: &str, name: &str) -> AbsolutePathBuf {
    let root = if cfg!(windows) { r"C:\" } else { "/" };
    AbsolutePathBuf::from_absolute(root)
        .unwrap()
        .join(directory)
        .join(name)
}

fn policy(rules: impl IntoIterator<Item = PrefixRule>) -> Policy {
    let mut policy = Policy::default();
    for rule in rules {
        policy.add_rule(rule).unwrap();
    }
    policy
}

fn folded(program: &str, arguments: Vec<PatternToken>, decision: Decision) -> PrefixRule {
    PrefixRule {
        program: program.to_string(),
        comparison: Comparison::Canonical,
        arguments,
        decision,
        justification: None,
    }
}

#[test]
fn textual_decisions_exclude_runtime_only_prompt_user() {
    for (raw, decision) in [
        ("allow", Decision::Allow),
        ("prompt", Decision::Prompt),
        ("forbidden", Decision::Forbidden),
    ] {
        assert_eq!(Decision::parse(raw).unwrap(), decision);
    }
    assert!(matches!(
        Decision::parse("prompt-user"),
        Err(Error::InvalidDecision(_))
    ));
    assert_eq!(
        serde_json::to_value(Decision::PromptUser).unwrap(),
        "prompt-user"
    );
}

#[test]
fn invalid_prefix_rules_leave_the_policy_unchanged() {
    let mut rules = Policy::default();
    let mut blank_reason = folded("git", vec![], Decision::Allow);
    blank_reason.justification = Some(" \t".into());
    assert!(matches!(
        rules.add_rule(blank_reason),
        Err(Error::InvalidRule(_))
    ));
    for invalid in [
        folded("", vec![], Decision::Allow),
        folded("git", vec![PatternToken::literal("")], Decision::Allow),
        folded("git", vec![PatternToken::one_of([])], Decision::Allow),
        folded(
            "git",
            vec![PatternToken::one_of(argv(&["show", ""]))],
            Decision::Allow,
        ),
    ] {
        assert!(matches!(
            rules.add_rule(invalid),
            Err(Error::InvalidPattern(_))
        ));
    }
    assert!(rules.get_allowed_prefixes().is_empty());
}

#[test]
fn checks_preserve_each_match_and_only_use_fallback_for_unmatched_commands() {
    let mut rules = Policy::default();
    assert!(matches!(
        rules.add_prefix_rule(&[], Decision::Allow),
        Err(Error::InvalidPattern(_))
    ));
    rules
        .add_prefix_rule(&argv(&["git"]), Decision::Allow)
        .unwrap();
    rules
        .add_prefix_rule(&argv(&["git", "push"]), Decision::Forbidden)
        .unwrap();
    let result = rules.evaluate(
        [argv(&["git", "push", "origin"]), argv(&["unknown"])],
        &|cmd| {
            assert_eq!(cmd, ["unknown"]);
            Decision::PromptUser
        },
        ExecutableMatch::AsWritten,
    );
    assert_eq!(result.decision, Decision::Forbidden);
    assert!(result.is_match());
    assert_eq!(
        serde_json::to_value(&result).unwrap(),
        json!({
            "decision": "forbidden",
            "matchedRules": [
                {"prefixRuleMatch": {"matchedPrefix": ["git"], "decision": "allow"}},
                {"prefixRuleMatch": {"matchedPrefix": ["git", "push"], "decision": "forbidden"}},
                {"heuristicsRuleMatch": {"command": ["unknown"], "decision": "prompt-user"}}
            ]
        })
    );
    assert!(!rules.check(&[], &|_| Decision::Prompt).is_match());
    assert!(
        rules
            .matches_for_command(&[], ExecutableMatch::AsWritten)
            .is_empty()
    );
    assert_eq!(
        rules
            .evaluate(
                Vec::<Vec<String>>::new(),
                &|_| Decision::Allow,
                ExecutableMatch::AsWritten
            )
            .decision,
        Decision::Forbidden
    );
}

#[test]
fn canonical_matching_folds_each_token_once_and_preserves_matched_spelling() {
    let mut rule = folded(
        "straße",
        vec![
            PatternToken::literal("café"),
            PatternToken::one_of(argv(&["set", "get"])),
        ],
        Decision::Prompt,
    );
    rule.justification = Some("review changes".into());
    let rules = policy([rule]);
    let actual = argv(&["STRASSE", "CAFE\u{301}", "ſet", "file"]);
    assert_eq!(
        rules.matches_for_command(&actual, ExecutableMatch::AsWritten),
        vec![RuleMatch::Prefix {
            matched_prefix: actual[..3].to_vec(),
            decision: Decision::Prompt,
            resolved_program: None,
            justification: Some("review changes".into()),
        }]
    );
    assert_eq!(
        rules
            .matches_for_command(
                &argv(&["straße", "café", "get"]),
                ExecutableMatch::AsWritten
            )
            .len(),
        1
    );
    for cmd in [
        argv(&["STRAS", "SE", "café", "get"]),
        argv(&["straße", "cafe", "get"]),
        argv(&["straße", "ｃafé", "get"]),
        argv(&["straße", "café"]),
    ] {
        assert!(
            rules
                .matches_for_command(&cmd, ExecutableMatch::AsWritten)
                .is_empty()
        );
    }
}

#[test]
fn overlay_preserves_canonical_matches_and_lists_sorted_unique_allowed_prefixes() {
    let rule = folded(
        "tool",
        vec![PatternToken::one_of(argv(&["show", "list"]))],
        Decision::Allow,
    );
    let mut base = Policy::default();
    base.add_prefix_rule(&argv(&["tool", "list"]), Decision::Prompt)
        .unwrap();
    base.add_prefix_rule(&argv(&["abc"]), Decision::Allow)
        .unwrap();
    let merged = base.merge_overlay(&policy([rule.clone(), rule]));
    assert_eq!(
        merged.get_allowed_prefixes(),
        [argv(&["abc"]), argv(&["tool", "[list|show]"])]
    );
    assert_eq!(
        merged
            .check(&argv(&["TOOL", "LIST"]), &|_| Decision::Forbidden)
            .decision,
        Decision::Allow
    );
    assert_eq!(
        merged
            .check(&argv(&["tool", "list"]), &|_| Decision::Forbidden)
            .decision,
        Decision::Prompt
    );
    assert_eq!(base.get_allowed_prefixes(), [argv(&["abc"])]);
}

#[test]
fn path_resolution_is_opt_in_and_exact_matches_take_priority() {
    let path = executable("bin", if cfg!(windows) { "GIT.EXE" } else { "git" });
    let git = path.to_str().unwrap();
    let cmd = argv(&[git, "status"]);
    let mut rules = Policy::default();
    rules
        .add_prefix_rule(&argv(&["git"]), Decision::Prompt)
        .unwrap();
    assert!(
        rules
            .matches_for_command(&cmd, ExecutableMatch::AsWritten)
            .is_empty()
    );
    let options = ExecutableMatch::HostPath;
    let check = |rules: &Policy| rules.evaluate([&cmd], &|_| Decision::Forbidden, options);
    assert_eq!(
        check(&rules).matched_rules,
        [RuleMatch::Prefix {
            matched_prefix: argv(&["git"]),
            decision: Decision::Prompt,
            resolved_program: Some(path.clone()),
            justification: None,
        }]
    );
    rules.set_host_executable_paths("git".into(), vec![]);
    assert!(!check(&rules).is_match());
    rules.set_host_executable_paths("git".into(), vec![executable("other", "git")]);
    assert!(!check(&rules).is_match());
    rules.set_host_executable_paths("git".into(), vec![path.clone()]);
    rules
        .add_prefix_rule(&argv(&[git, "log"]), Decision::Allow)
        .unwrap();
    assert_eq!(check(&rules).decision, Decision::Prompt);
    rules.add_prefix_rule(&cmd, Decision::Allow).unwrap();
    assert_eq!(check(&rules).decision, Decision::Allow);
    assert!(
        !rules
            .evaluate([argv(&["./git"])], &|_| Decision::Prompt, options)
            .is_match()
    );
}

#[test]
fn examples_respect_both_executable_declarations_and_report_source_locations() {
    let allowed = executable("bin", "bash");
    let other = executable("bin", "baſh");
    let bash = folded("bash", vec![], Decision::Forbidden);
    let mut policy = policy([bash.clone()]);
    policy.set_host_executable_paths("bash".into(), vec![allowed.clone()]);
    policy.set_host_executable_paths("baſh".into(), vec![other.clone()]);
    let good = [argv(&[allowed.to_str().unwrap()])];
    let bad = [argv(&[other.to_str().unwrap(), "two words"])];
    policy.validate_examples(&bash, &good, &[]).unwrap();
    policy.validate_examples(&bash, &[], &bad).unwrap();
    let location = ErrorLocation {
        path: "policy.rules".into(),
        range: TextRange {
            start: TextPosition { line: 3, column: 1 },
            end: TextPosition {
                line: 3,
                column: 24,
            },
        },
    };
    let err = policy
        .validate_examples(&bash, &bad, &[])
        .unwrap_err()
        .with_location(location.clone())
        .with_location(ErrorLocation {
            path: "another.rules".into(),
            ..location.clone()
        });
    assert_eq!(err.location(), Some(&location));
    assert!(err.to_string().starts_with("policy.rules:3:1:"));
    let Error::Located { source, .. } = err else {
        panic!("missing error context")
    };
    assert!(
        matches!(*source, Error::ExampleDidNotMatch { examples } if examples[0].contains("two words"))
    );
    assert!(matches!(
        policy.validate_examples(&bash, &[], &good),
        Err(Error::ExampleDidMatch { .. })
    ));
}

#[test]
fn managed_basename_restrictions_survive_only_when_exact_rules_cover_the_overlap() {
    let managed = policy([folded(
        "git",
        vec![PatternToken::one_of(argv(&["push", "send-pack"]))],
        Decision::Forbidden,
    )]);
    let path = executable("bin", "git");
    let name = path.to_str().unwrap();
    let requirements = RequirementsExecPolicy::new(managed.clone());
    for (args, expected) in [
        (vec!["status"], true),
        (vec!["PUſH"], false),
        (vec!["send-pack", "origin"], false),
        (vec![], false),
    ] {
        let mut snapshot = managed.clone();
        let mut prefix = vec![name.to_owned()];
        prefix.extend(argv(&args));
        snapshot.add_prefix_rule(&prefix, Decision::Allow).unwrap();
        assert_eq!(
            snapshot.preserves_managed_requirements(&requirements),
            expected,
            "{args:?}"
        );
    }
    let mut snapshot = managed.clone();
    snapshot
        .add_prefix_rule(&argv(&[name]), Decision::Allow)
        .unwrap();
    snapshot
        .add_prefix_rule(&argv(&[name, "push"]), Decision::Forbidden)
        .unwrap();
    assert!(!snapshot.preserves_managed_requirements(&requirements));
    let protected = snapshot.merge_overlay(&policy([folded(
        name,
        vec![PatternToken::one_of(argv(&["push", "send-pack"]))],
        Decision::Forbidden,
    )]));
    assert!(protected.preserves_managed_requirements(&requirements));
    let mut changed = managed;
    changed.set_host_executable_paths("git".into(), vec![]);
    assert!(!changed.preserves_managed_requirements(&requirements));
    assert!(!Policy::default().preserves_managed_requirements(&requirements));
}

#[test]
fn network_domains_use_the_last_explicit_decision_and_keep_managed_denials() {
    let mut managed = Policy::default();
    let https = NetworkRuleProtocol::Https;
    for alias in ["https", "https_connect", "http-connect"] {
        assert_eq!(NetworkRuleProtocol::parse(alias).unwrap(), https);
    }
    assert!(NetworkRuleProtocol::parse("ftp").is_err());
    managed
        .add_network_rule(
            " Example.TEST.:443 ",
            https,
            Decision::Forbidden,
            Some("blocked".into()),
        )
        .unwrap();
    managed
        .add_network_rule(
            "[2001:db8::1]:8080",
            NetworkRuleProtocol::Http,
            Decision::Allow,
            None,
        )
        .unwrap();
    let requirements = RequirementsExecPolicy::new(managed.clone());
    let mut overlay = Policy::default();
    overlay
        .add_network_rule("example.test", https, Decision::Prompt, None)
        .unwrap();
    let merged = managed.merge_overlay(&overlay);
    assert!(merged.preserves_managed_requirements(&requirements));
    assert_eq!(
        merged.compiled_network_domains(),
        (argv(&["2001:db8::1"]), argv(&["example.test"]))
    );
    overlay
        .add_network_rule("EXAMPLE.TEST", https, Decision::Allow, None)
        .unwrap();
    let merged = managed.merge_overlay(&overlay);
    assert!(!merged.preserves_managed_requirements(&requirements));
    assert_eq!(
        merged.compiled_network_domains(),
        (argv(&["2001:db8::1", "example.test"]), vec![])
    );
}

#[test]
fn invalid_network_inputs_cannot_mutate_the_policy() {
    let mut policy = Policy::default();
    for host in [
        "",
        ".",
        "*.test",
        "two words",
        "x/y",
        "https://example.test",
        "x#f",
        "x?q",
        "[::1",
        "[::1]x",
        "[]",
        "[::1]:70000",
        "host:bad",
    ] {
        assert!(
            policy
                .add_network_rule(host, NetworkRuleProtocol::Https, Decision::Allow, None)
                .is_err(),
            "{host}"
        );
    }
    assert!(
        policy
            .add_network_rule(
                "example.test",
                NetworkRuleProtocol::Https,
                Decision::Prompt,
                Some("  ".into())
            )
            .is_err()
    );
    assert!(policy.network_rules().is_empty());
}

#[test]
fn managed_prefix_identity_is_independent_of_declaration_order() {
    let mut first = Policy::default();
    let mut second = Policy::default();
    for (program, operation) in [("git", "status"), ("git", "diff"), ("tool", "show")] {
        first
            .add_prefix_rule(&argv(&[program, operation]), Decision::Prompt)
            .unwrap();
    }
    for (program, operation) in [("tool", "show"), ("git", "diff"), ("git", "status")] {
        second
            .add_prefix_rule(&argv(&[program, operation]), Decision::Prompt)
            .unwrap();
    }
    let managed = RequirementsExecPolicy::new(first);
    assert_eq!(managed, RequirementsExecPolicy::new(second.clone()));
    second
        .add_prefix_rule(&argv(&["git", "diff"]), Decision::Forbidden)
        .unwrap();
    assert_ne!(managed, RequirementsExecPolicy::new(second));
}

#[test]
fn managed_path_exceptions_are_distinct_from_new_canonical_overrides() {
    let path = executable("bin", "git");
    let git = path.to_str().unwrap();
    let mut managed = Policy::default();
    managed
        .add_prefix_rule(&argv(&["git"]), Decision::Forbidden)
        .unwrap();
    managed
        .add_prefix_rule(&argv(&[git, "version"]), Decision::Allow)
        .unwrap();
    managed.set_host_executable_paths("git".into(), vec![path.clone()]);
    let requirements = RequirementsExecPolicy::new(managed.clone());
    assert!(managed.preserves_managed_requirements(&requirements));

    let overlay = policy([folded(&git.to_ascii_uppercase(), vec![], Decision::Allow)]);
    assert!(
        !managed
            .merge_overlay(&overlay)
            .preserves_managed_requirements(&requirements)
    );
    let elsewhere = executable("elsewhere", "git");
    let unrelated = policy([folded(elsewhere.to_str().unwrap(), vec![], Decision::Allow)]);
    assert!(
        managed
            .merge_overlay(&unrelated)
            .preserves_managed_requirements(&requirements)
    );
}

#[test]
fn network_authorities_keep_ports_and_normalize_literal_addresses() {
    assert_eq!(
        parse_network_rule_host("[2001:0DB8:0::a]:443").unwrap(),
        ("2001:db8::a".into(), Some(443))
    );
    assert_eq!(
        parse_network_rule_host("::1").unwrap(),
        ("::1".into(), None)
    );
    for raw in [
        "[host]:80",
        "[::1]:0",
        "host:+1",
        "x..test",
        "host:80:90",
        "a@b.test",
    ] {
        assert!(parse_network_rule_host(raw).is_err(), "{raw}");
    }
    for canonical in ["http", "ws", "https", "socks5_tcp", "socks5_udp"] {
        assert_eq!(
            NetworkRuleProtocol::parse(canonical)
                .unwrap()
                .as_policy_string(),
            canonical
        );
    }
}
