//! Wire contract for one bounded, credential-free usage conversion. The host
//! binds the result to the authorized account and owns all network operations.
use serde::Deserialize;
use serde::Serialize;
use serde::de::DeserializeOwned;
use std::io;
use std::io::Read;
use std::process::ExitCode;

pub const MAX_BYTES: u64 = 512 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Message<T> {
    version: u32,
    data: T,
}

const VERSION: u32 = 1;

pub fn encode(data: impl Serialize) -> io::Result<Vec<u8>> {
    let bytes = serde_json::to_vec(&Message {
        version: VERSION,
        data,
    })?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(bytes)
}

pub fn decode<T: DeserializeOwned>(bytes: &[u8]) -> io::Result<T> {
    let message: Message<T> = serde_json::from_slice(bytes)?;
    if message.version != VERSION {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(message.data)
}

/// A process handles one request, with no diagnostics containing usage data.
pub fn run<I: DeserializeOwned, O: Serialize>(convert: fn(I) -> Option<O>) -> ExitCode {
    use std::io::Write;
    if process_hardening::initialize().is_err() {
        return ExitCode::FAILURE;
    }
    let mut bytes = Vec::new();
    if io::stdin()
        .lock()
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .is_err()
        || bytes.len() as u64 > MAX_BYTES
    {
        return ExitCode::FAILURE;
    }
    let Some(output) = decode(&bytes).ok().and_then(convert) else {
        return ExitCode::FAILURE;
    };
    match encode(output).and_then(|bytes| io::stdout().lock().write_all(&bytes)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(_) => ExitCode::FAILURE,
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Window {
    pub used_percent: u32,
    pub window_seconds: u32,
    pub resets_at: Option<u64>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Limit<W = Window> {
    pub id: String,
    pub name: Option<String>,
    pub model: Option<String>,
    pub allowed: Option<bool>,
    pub limit_reached: Option<bool>,
    pub primary: Option<W>,
    pub secondary: Option<W>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Credits {
    pub has_credits: bool,
    pub unlimited: bool,
    pub balance: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Xai {
    pub allowed: Option<bool>,
    pub message: Option<String>,
    pub used_percent: Option<f64>,
    pub period_type: Option<String>,
    pub period_start: Option<String>,
    pub period_end: Option<String>,
    pub prepaid_cents: Option<String>,
    pub on_demand_enabled: Option<bool>,
    pub on_demand_used_cents: Option<String>,
    pub on_demand_cap_cents: Option<String>,
    pub unified_billing: Option<bool>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Monthly {
    pub used_percent: f64,
    pub code_used_percent: Option<f64>,
    pub expires_at: Option<u64>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub enum Usage {
    ChatGpt {
        plan: String,
        limits: Vec<Limit>,
        credits: Option<Credits>,
    },
    Kimi {
        plan: Option<String>,
        limits: Vec<Limit>,
    },
    KimiDesktop {
        monthly: Option<Monthly>,
        limits: Vec<Limit>,
    },
    Glm {
        plan: Option<String>,
        limits: Vec<Limit>,
    },
    SuperGrok {
        plan: Option<String>,
        xai: Xai,
    },
}

#[cfg(test)]
mod tests;
