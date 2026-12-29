use crate::NetworkProtocol;
use crate::NetworkRequest;
use crate::ProxyEnvironment;
use crate::is_managed_proxy_env_var;
use std::collections::BTreeMap;
use std::process::Command;

fn endpoint() -> ProxyEnvironment {
    ProxyEnvironment::new(52421.try_into().unwrap())
}

#[test]
fn variables_set_one_route_per_client_without_bypass() {
    let variables = endpoint().variables();
    let values = variables.iter().cloned().collect::<BTreeMap<_, _>>();
    assert_eq!(values.len(), variables.len());
    assert!(values.keys().all(|name| is_managed_proxy_env_var(name)));
    for key in [
        "HTTP_PROXY",
        "https_proxy",
        "ws_proxy",
        "WSS_PROXY",
        "YARN_HTTP_PROXY",
        "npm_config_proxy",
        "NPM_CONFIG_HTTPS_PROXY",
        "PIP_PROXY",
        "DOCKER_HTTP_PROXY",
        "BUNDLE_HTTPS_PROXY",
    ] {
        assert_eq!(values[key], "http://127.0.0.1:52421");
    }
    for key in ["ALL_PROXY", "all_proxy", "FTP_PROXY", "ftp_proxy"] {
        assert_eq!(values[key], "socks5h://127.0.0.1:52421");
    }
    for key in [
        "no_proxy",
        "NO_PROXY",
        "npm_config_noproxy",
        "YARN_NO_PROXY",
        "BUNDLE_NO_PROXY",
    ] {
        assert_eq!(values[key], "");
    }
    assert_eq!(values["NODE_USE_ENV_PROXY"], "1");
    assert_eq!(values["ELECTRON_GET_USE_PROXY"], "true");
    for key in ["ASH_PROXY", "GIT_SSH_COMMAND", "npm_config_registry"] {
        assert!(!is_managed_proxy_env_var(key));
    }
}

#[test]
fn sandbox_application_replaces_ambiguous_entries_and_is_idempotent() {
    let mut env = vec![
        ("No_Proxy".into(), "*".into()),
        ("npm_config_NoProxy".into(), "*".into()),
        ("HTTP_PROXY".into(), "old".into()),
        ("HTTP_PROXY".into(), "older".into()),
        ("Http_Proxy".into(), "old".into()),
        ("pIp_PrOxY".into(), "old".into()),
        ("KEEP".into(), "original".into()),
    ];
    endpoint().apply_to_sandbox(&mut env);
    let once = env.clone();
    endpoint().apply_to_sandbox(&mut env);
    assert_eq!(once, env);
    assert_eq!(env[0], ("KEEP".into(), "original".into()));
    assert!(
        !env.iter()
            .any(|(_, value)| value.contains("old") || value == "*")
    );
    let vars = env.into_iter().collect::<BTreeMap<_, _>>();
    assert_eq!(vars["HTTP_PROXY"], "http://127.0.0.1:52421");
    assert_eq!(vars["npm_config_noproxy"], "");
    assert_eq!(vars.contains_key("PIP_PROXY"), cfg!(target_os = "macos"));
}

#[test]
fn command_environment_removes_mixed_case_aliases_locally() {
    let mut command = Command::new("unused");
    command
        .env("No_Proxy", "*")
        .env("Http_Proxy", "stale")
        .env("KEEP", "yes");
    endpoint().apply_to_command(&mut command);
    let vars = command
        .get_envs()
        .filter_map(|(key, value)| Some((key.to_str()?.to_ascii_uppercase(), value?.to_str()?)))
        .collect::<BTreeMap<_, _>>();
    assert_eq!(vars["KEEP"], "yes");
    assert_eq!(vars["HTTP_PROXY"], "http://127.0.0.1:52421");
    assert_eq!(vars["NO_PROXY"], "");
    assert!(
        !vars
            .values()
            .any(|value| *value == "stale" || *value == "*")
    );
}

#[test]
fn the_exec_protocol_round_trips_canonical_destination_hosts() {
    for (input, host) in [
        ("EXAMPLE.Org.", "example.org"),
        ("bücher.example", "xn--bcher-kva.example"),
        ("127.1", "127.0.0.1"),
        ("0x7f000001", "127.0.0.1"),
        ("[2001:db8::01]", "2001:db8::1"),
        ("::1", "::1"),
    ] {
        let request = NetworkRequest::new(NetworkProtocol::HttpsConnect, input, 443).unwrap();
        assert_eq!(request.host(), host);
        assert_eq!(
            NetworkRequest::new(request.protocol(), host, request.port()).unwrap(),
            request
        );
    }
    for host in [
        "bad..host",
        "a,b",
        "ex%61mple.org",
        "a:80",
        "x\0y",
        "a\\b",
        "fe80::1%en0",
    ] {
        assert!(
            NetworkRequest::new(NetworkProtocol::Http, host, 80).is_err(),
            "{host}"
        );
    }
}
