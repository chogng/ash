//! Private native-host credentials channel. These frames are never renderer JSON-RPC.

use serde::Deserialize;
use serde::Serialize;
use std::collections::BTreeMap;

pub(super) const WEB_CREDENTIAL_SERVICE: &str = "chatgpt-web-credentials";
pub(super) const CODEX_CREDENTIAL_SERVICE: &str = "chatgpt-web-codex-credentials";

#[cfg_attr(ash_export_chatgpt_web, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
#[cfg_attr(ash_export_chatgpt_web, ts(tag = "kind", rename_all = "camelCase"))]
pub enum HostCredentialRequest {
    Authorize { request_id: String, context: String },
    Recover { request_id: String },
    Release { request_id: String },
}

#[cfg_attr(ash_export_chatgpt_web, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
#[cfg_attr(ash_export_chatgpt_web, ts(tag = "kind", rename_all = "camelCase"))]
pub enum HostCredentialResponse {
    Ready {
        #[cfg_attr(ash_export_chatgpt_web, ts(type = "1"))]
        version: u32,
        context: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(ash_export_chatgpt_web, ts(optional))]
        cache_scope: Option<String>,
    },
    Changed {
        context: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[cfg_attr(ash_export_chatgpt_web, ts(optional))]
        cache_scope: Option<String>,
    },
    Authorized {
        headers: BTreeMap<String, String>,
    },
    Recovered {
        headers: Option<BTreeMap<String, String>>,
    },
    Released,
    Failure {
        reason: HostCredentialFailure,
    },
}

#[cfg_attr(ash_export_chatgpt_web, derive(ts_rs::TS))]
#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(ash_export_chatgpt_web, ts(rename_all = "camelCase"))]
pub enum HostCredentialFailure {
    Unavailable,
    AccountChanged,
    InvalidRequest,
}
