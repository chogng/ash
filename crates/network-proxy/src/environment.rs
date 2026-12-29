use std::num::NonZeroU16;
use std::process::Command;

const HTTP: &[&str] = &[
    "HTTP_PROXY",
    "http_proxy",
    "HTTPS_PROXY",
    "https_proxy",
    "WS_PROXY",
    "ws_proxy",
    "WSS_PROXY",
    "wss_proxy",
];
const TOOLS: &[&str] = &[
    "YARN_HTTP_PROXY",
    "YARN_HTTPS_PROXY",
    "NPM_CONFIG_HTTP_PROXY",
    "npm_config_http_proxy",
    "NPM_CONFIG_HTTPS_PROXY",
    "npm_config_https_proxy",
    "NPM_CONFIG_PROXY",
    "npm_config_proxy",
    "BUNDLE_HTTP_PROXY",
    "BUNDLE_HTTPS_PROXY",
    "PIP_PROXY",
    "DOCKER_HTTP_PROXY",
    "DOCKER_HTTPS_PROXY",
];
const SOCKS: &[&str] = &["ALL_PROXY", "all_proxy", "FTP_PROXY", "ftp_proxy"];
const BYPASS: &[&str] = &[
    "NO_PROXY",
    "no_proxy",
    "NPM_CONFIG_NOPROXY",
    "npm_config_noproxy",
    "BUNDLE_NO_PROXY",
    "YARN_NO_PROXY",
];
const SWITCHES: &[(&str, &str)] = &[
    ("NODE_USE_ENV_PROXY", "1"),
    ("ELECTRON_GET_USE_PROXY", "true"),
];

/// Clients disagree on case sensitivity, so remove even noncanonical inherited spellings.
pub fn is_managed_proxy_env_var(name: &str) -> bool {
    HTTP.iter()
        .chain(TOOLS)
        .chain(SOCKS)
        .chain(BYPASS)
        .any(|key| key.eq_ignore_ascii_case(name))
        || SWITCHES
            .iter()
            .any(|(key, _)| key.eq_ignore_ascii_case(name))
}

/// Canonical child proxy environment shared by the host executor and platform launchers.
pub struct ProxyEnvironment {
    port: NonZeroU16,
}

impl ProxyEnvironment {
    pub fn new(port: NonZeroU16) -> Self {
        Self { port }
    }

    /// Variables for a client that can reach the listener directly.
    pub fn variables(&self) -> Vec<(&'static str, String)> {
        let http = format!("http://127.0.0.1:{}", self.port);
        let socks = format!("socks5h://127.0.0.1:{}", self.port);
        HTTP.iter()
            .chain(TOOLS)
            .map(|&key| (key, http.clone()))
            .chain(SOCKS.iter().map(|&key| (key, socks.clone())))
            .chain(BYPASS.iter().map(|&key| (key, String::new())))
            .chain(SWITCHES.iter().map(|&(key, value)| (key, value.to_owned())))
            .collect()
    }

    /// MXC can replace the endpoint with a gateway inside a separate network namespace.
    /// Only pass URL keys it can rewrite, except on Seatbelt where loopback is shared.
    /// The Windows account launcher installs tool-specific URLs at its own gateway.
    pub fn apply_to_sandbox(&self, environment: &mut Vec<(String, String)>) {
        environment.retain(|(name, _)| !is_managed_proxy_env_var(name));
        environment.extend(
            self.variables()
                .into_iter()
                .filter(|(key, _)| cfg!(target_os = "macos") || !TOOLS.contains(key))
                .map(|(key, value)| (key.to_owned(), value)),
        );
    }

    pub fn apply_to_command(&self, command: &mut Command) {
        let inherited = std::env::vars_os().map(|(key, _)| key);
        let explicit = command.get_envs().map(|(key, _)| key.to_owned());
        let managed = inherited
            .chain(explicit)
            .filter(|name| name.to_str().is_some_and(is_managed_proxy_env_var))
            .collect::<Vec<_>>();
        for name in managed {
            command.env_remove(name);
        }
        command.envs(self.variables());
    }
}
