use super::*;

#[test]
fn host_chooses_one_github_sign_in_route_and_reserves_only_its_package() {
    let root = tempfile::tempdir().unwrap();
    let policy = Arc::new(EditorExtensionPolicy::open(root.path().join("policy.json")).unwrap());
    let product = register(Some(SignIn::ProductAccount)).unwrap();
    let connector = github_extension::mcp_connector(policy.clone()).unwrap();
    let remote = register(Some(SignIn::RemoteMcp(connector))).unwrap();
    assert!(!product.same_hosts(&remote));
    let native = product.get(github_extension::ID).unwrap();
    assert!(native.remote().is_none());
    assert_eq!(native.tools(&policy, std::iter::empty()).unwrap().len(), 16);
    let hosted = remote.get(github_extension::ID).unwrap();
    assert!(
        hosted
            .tools(&policy, std::iter::empty())
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        hosted.remote().unwrap().id(),
        "builtin:ash.github:connector:github"
    );
    assert!(
        register(None)
            .unwrap()
            .accepts_package("marketplace.github@ash")
    );
    assert!(register(None).unwrap().accepts_package("ash.github@ash"));
    for apps in [&product, &remote] {
        assert!(!apps.accepts_package("ash.github@ash"));
        assert!(apps.accepts_package("ash.github@example"));
        assert!(apps.accepts_package("ash.docs@ash"));
        assert!(apps.accepts_package("ash.science@ash"));
        assert!(!apps.accepts_package("marketplace.github@ash"));
        assert!(apps.accepts_package("marketplace.github@example"));
        assert!(apps.accepts_package("marketplace.docs@ash"));
    }
}
