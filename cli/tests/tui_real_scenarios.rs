#[path = "support/scenario_http.rs"]
mod scenario_http;
#[path = "support/tui_process.rs"]
mod tui_process;

#[cfg(target_os = "macos")]
#[path = "support/subscription_catalog.rs"]
mod subscription_catalog;

#[cfg(unix)]
#[path = "support/issue_server.rs"]
mod issue_server;

#[path = "tui/approvals.rs"]
mod approvals;
#[path = "tui/config.rs"]
mod config;
#[path = "tui/input_history.rs"]
mod input_history;
#[cfg(unix)]
#[path = "tui/issues.rs"]
mod issues;
#[path = "tui/terminal.rs"]
mod terminal;
#[path = "tui/turns.rs"]
mod turns;
#[path = "tui/workspace_changes.rs"]
mod workspace_changes;
