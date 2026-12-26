//! Export the complete presentation policy. No connector, profile or credentials
//! are required to compute the actions for every supported combination.
use serde_json::Value;
use serde_json::json;
use std::process::ExitCode;

fn main() -> ExitCode {
    if process_hardening::initialize().is_err() {
        return ExitCode::FAILURE;
    }
    println!("{}", catalog());
    ExitCode::SUCCESS
}

fn catalog() -> Value {
    let mut rows = Vec::new();
    for mcp in [false, true] {
        for browser in [false, true] {
            for device in [false, true] {
                for device_revoke in [false, true] {
                    rows.push(connector_dto(mcp, browser, device, device_revoke));
                }
            }
        }
    }
    json!({"version":1, "rows":rows})
}

fn connector_dto(mcp: bool, browser: bool, device: bool, device_revoke: bool) -> Value {
    let (connect, reauthorize) = if browser || device {
        (Some("connectOAuth"), Some("reauthorizeOAuth"))
    } else if mcp {
        (Some("connectApiToken"), Some("reauthorizeApiToken"))
    } else {
        (None, None)
    };
    let with_disconnect =
        |action: Option<&'static str>| action.into_iter().chain(["disconnect"]).collect::<Vec<_>>();
    let methods: Vec<_> = [browser.then_some("browser"), device.then_some("device")]
        .into_iter()
        .flatten()
        .collect();
    json!({
        "capabilities": {"mcp":mcp, "browser":browser, "device":device, "deviceRevoke":device_revoke},
        "oauthMethods": methods,
        "disconnected": connect.into_iter().collect::<Vec<_>>(),
        "connecting": ["disconnect"],
        "connected": oauth_connected_actions(browser, browser || device_revoke),
        "unavailable": with_disconnect(connect),
        "reauthorizationRequired": with_disconnect(reauthorize),
    })
}

fn oauth_connected_actions(refresh: bool, remote_revoke: bool) -> Vec<&'static str> {
    let mut actions = Vec::new();
    if refresh {
        actions.push("refreshOAuth");
    }
    if remote_revoke {
        actions.push("revokeOAuth");
    } else {
        actions.push("disconnect");
    }
    actions
}

#[cfg(test)]
mod tests;
