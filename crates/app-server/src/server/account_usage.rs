//! Each call pins one published program. Its answer only describes usage for
//! display. It cannot select the account, authorize a model or change renewal.
use super::RpcError;
use super::extension_binary::ExtensionBinary;
use ash_account_usage::Limit;
use ash_account_usage::Usage;
use ash_account_usage::Window;
use ash_app_server_protocol::protocol::account::AccountCreditBalanceDto;
use ash_app_server_protocol::protocol::account::AccountRateLimitDto;
use ash_app_server_protocol::protocol::account::AccountRateLimitWindowDto;
use ash_app_server_protocol::protocol::account::AccountRateLimitsReadParams;
use ash_app_server_protocol::protocol::account::AccountRateLimitsReadResult;
use ash_app_server_protocol::protocol::account::AccountXaiUsageDto;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::provider::ProviderMonthlyUsageDto;
use ash_async_utils::CancellationToken;
use serde_json::Value;
use serde_json::json;
use std::time::Duration;

static CHATGPT: ExtensionBinary = ExtensionBinary::new("ash-chatgpt-usage");
static KIMI: ExtensionBinary = ExtensionBinary::new("ash-kimi-usage");
static GLM: ExtensionBinary = ExtensionBinary::new("ash-glm-usage");
static SUPERGROK: ExtensionBinary = ExtensionBinary::new("ash-supergrok-usage");

enum Source {
    ChatGpt,
    Kimi,
    Glm,
    SuperGrok,
}

/// Construct requests from an allowlist. Account records, lookup keys,
/// billing history and membership renewal scopes must stay in the host.
pub(super) struct Request {
    source: Source,
    input: Value,
}

impl Request {
    pub(super) fn chatgpt(usage: ash_chatgpt::RateLimits) -> Self {
        Self {
            source: Source::ChatGpt,
            input: json!({"plan": usage.plan, "limits": usage.limits, "credits": usage.credits}),
        }
    }

    pub(super) fn kimi(account: ash_kimi::Account, usage: ash_kimi::Usage) -> Self {
        Self {
            source: Source::Kimi,
            input: json!({"Subscription": {"plan": account.user_level_name, "windows": usage.usages}}),
        }
    }

    pub(super) fn coding(limits: Vec<ash_glm::QuotaLimit>) -> Self {
        Self {
            source: Source::Glm,
            input: json!({"Coding": limits}),
        }
    }

    pub(super) fn start(usage: ash_glm::StartPlanUsage) -> Self {
        Self {
            source: Source::Glm,
            input: json!({"Start": usage}),
        }
    }

    pub(super) fn supergrok(subscription: supergrok::Subscription) -> Self {
        Self {
            source: Source::SuperGrok,
            input: json!({
                "plan": subscription.plan(),
                "settings": subscription.settings,
                "billing": subscription.billing,
            }),
        }
    }

    pub(super) async fn read(
        self,
        params: &AccountRateLimitsReadParams,
        cancellation: &CancellationToken,
    ) -> Result<AccountRateLimitsReadResult, RpcError> {
        let program = match self.source {
            Source::ChatGpt => &CHATGPT,
            Source::Kimi => &KIMI,
            Source::Glm => &GLM,
            Source::SuperGrok => &SUPERGROK,
        };
        let usage = run(program, self.input, cancellation).await?;
        self.source.project(params, usage)
    }
}

fn failed() -> RpcError {
    RpcError::new(-32030, AppServerErrorName::AccountOperationFailed)
}

async fn run(
    program: &'static ExtensionBinary,
    input: Value,
    cancellation: &CancellationToken,
) -> Result<Usage, RpcError> {
    let conversion = async {
        let bytes = ash_account_usage::encode(input)?;
        let program = program.selected().await?;
        let output = program.run(&bytes, ash_account_usage::MAX_BYTES).await?;
        ash_account_usage::decode(&output)
    };
    tokio::select! {
        biased;
        _ = cancellation.cancelled() => Err(RpcError::new(-32800, AppServerErrorName::RequestCancelled)),
        result = tokio::time::timeout(Duration::from_secs(5), conversion) => {
            result.map_err(|_| failed())?.map_err(|_| failed())
        }
    }
}

impl Source {
    fn project(
        self,
        params: &AccountRateLimitsReadParams,
        usage: Usage,
    ) -> Result<AccountRateLimitsReadResult, RpcError> {
        let (plan, limits, credits, xai) = match (self, usage) {
            (
                Self::ChatGpt,
                Usage::ChatGpt {
                    plan,
                    limits,
                    credits,
                },
            ) => (Some(plan), limits, credits, None),
            (Self::Kimi, Usage::Kimi { plan, limits })
            | (Self::Glm, Usage::Glm { plan, limits }) => (plan, limits, None, None),
            (Self::SuperGrok, Usage::SuperGrok { plan, xai }) => {
                (plan, Vec::new(), None, Some(xai))
            }
            _ => return Err(failed()),
        };
        Ok(AccountRateLimitsReadResult {
            provider: params.provider.clone(),
            account_id: params.account_id.clone(),
            plan,
            limits: limits.into_iter().map(limit_dto).collect(),
            credits: credits.map(|credits| AccountCreditBalanceDto {
                has_credits: credits.has_credits,
                unlimited: credits.unlimited,
                balance: credits.balance,
            }),
            xai: xai.map(|xai| AccountXaiUsageDto {
                allowed: xai.allowed,
                message: xai.message,
                used_percent: xai.used_percent,
                period_type: xai.period_type,
                period_start: xai.period_start,
                period_end: xai.period_end,
                prepaid_cents: xai.prepaid_cents,
                on_demand_enabled: xai.on_demand_enabled,
                on_demand_used_cents: xai.on_demand_used_cents,
                on_demand_cap_cents: xai.on_demand_cap_cents,
                unified_billing: xai.unified_billing,
            }),
        })
    }
}

pub(super) async fn kimi_desktop(
    quota: &ash_kimi::DesktopUsage,
    cancellation: &CancellationToken,
) -> Result<(Option<ProviderMonthlyUsageDto>, Vec<AccountRateLimitDto>), RpcError> {
    let input = serde_json::json!({"Desktop": {"total": quota.total, "monthly": quota.monthly}});
    let Usage::KimiDesktop { monthly, limits } = run(&KIMI, input, cancellation).await? else {
        return Err(failed());
    };
    Ok((
        monthly.map(|balance| ProviderMonthlyUsageDto {
            used_percent: balance.used_percent,
            code_used_percent: balance.code_used_percent,
            expires_at: balance.expires_at,
        }),
        limits.into_iter().map(limit_dto).collect(),
    ))
}

fn limit_dto(limit: Limit) -> AccountRateLimitDto {
    AccountRateLimitDto {
        id: limit.id,
        name: limit.name,
        model: limit.model,
        allowed: limit.allowed,
        limit_reached: limit.limit_reached,
        primary: limit.primary.map(window_dto),
        secondary: limit.secondary.map(window_dto),
    }
}

fn window_dto(window: Window) -> AccountRateLimitWindowDto {
    AccountRateLimitWindowDto {
        used_percent: window.used_percent,
        window_seconds: window.window_seconds,
        resets_at: window.resets_at,
    }
}

#[cfg(test)]
#[path = "account_usage_tests.rs"]
mod tests;
