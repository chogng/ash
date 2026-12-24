//! Kimi Work and Kimi membership have independent credentials. Only an explicit
//! opt-in lets Ash rotate a membership session. The desktop files stay read-only.
use super::{DESKTOP_GATEWAY, DesktopProvider, KimiDesktop};
use crate::{KimiError, KimiErrorKind, QuotaWindow, kimi_request_error, now_epoch_seconds};
use ash_async_utils::CancellationToken;
use ash_client::{
    ClientRequest, OperationClient, RequestBinding, RequestIdentity, RequestPurpose,
    ResolvedApiTarget, RetryPolicy,
};
use ash_http_client::HttpHeader;
use ash_secrets::{SecretKey, SecretValue};
use backend_client::kimi::{Client, MonthlyBalance};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use zeroize::{Zeroize, Zeroizing};

const MEMBERSHIP: &str = "https://www.kimi.com/apiv2/kimi.gateway.membership.v2.MembershipService";
const REFRESH: &str = "https://auth.kimi.com/api/account.gateway.v1.AuthService/RefreshToken";
const RENEW_BEFORE_SECONDS: u64 = 60;

#[derive(Debug, Default)]
pub struct DesktopUsage {
    pub plan: Option<String>,
    pub monthly: Option<MonthlyBalance>,
    pub total: Option<QuotaWindow>,
    pub membership_error: Option<KimiErrorKind>,
    pub renewal: Option<MembershipRenewal>,
}

#[derive(Debug)]
pub struct MembershipRenewal {
    pub scope: String,
    pub enabled: bool,
}

#[derive(Deserialize)]
struct Config {
    credentials: Credentials,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Credentials {
    kimi_code: Work,
    kimi_web: Option<Web>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Work {
    base_url: String,
    api_key: String,
}

impl Drop for Work {
    fn drop(&mut self) {
        self.api_key.zeroize();
    }
}

#[derive(Deserialize)]
struct Web {
    #[serde(rename = "userId")]
    user_id: String,
    #[serde(flatten)]
    tokens: Tokens,
}

#[derive(Deserialize, Serialize)]
struct Tokens {
    #[serde(alias = "accessToken")]
    access_token: String,
    #[serde(default, alias = "refreshToken")]
    refresh_token: String,
}

impl Drop for Tokens {
    fn drop(&mut self) {
        self.access_token.zeroize();
        self.refresh_token.zeroize();
    }
}

#[derive(Deserialize, Serialize)]
struct Session {
    scope: String,
    tokens: Tokens,
}

#[derive(Deserialize)]
struct Claims {
    sub: String,
    exp: u64,
}

fn unavailable() -> KimiError {
    KimiError::new("Kimi membership is unavailable")
}

fn expired() -> KimiError {
    KimiError::with_kind(
        KimiErrorKind::Authentication,
        "Kimi membership sign-in expired",
    )
}

fn changed() -> KimiError {
    KimiError::with_kind(
        KimiErrorKind::AccountChanged,
        "Kimi Desktop connection changed",
    )
}

fn cancelled() -> KimiError {
    KimiError::with_kind(
        KimiErrorKind::Cancelled,
        "Kimi membership request cancelled",
    )
}

fn membership_key() -> SecretKey {
    SecretKey::new("provider/kimi-desktop/membership").expect("static membership key is valid")
}

impl Tokens {
    // Local checks only bind the subject and schedule rotation. The membership
    // service is the authority for authentication, plan and usage.
    fn claims(&self) -> Result<Claims, KimiError> {
        let payload = self.access_token.split('.').nth(1).ok_or_else(expired)?;
        let bytes = Zeroizing::new(URL_SAFE_NO_PAD.decode(payload).map_err(|_| expired())?);
        serde_json::from_slice(&bytes).map_err(|_| expired())
    }

    fn target(&self) -> ResolvedApiTarget {
        ResolvedApiTarget::new(
            MEMBERSHIP,
            vec![
                HttpHeader::new("Authorization", format!("Bearer {}", self.access_token)),
                HttpHeader::new("User-Agent", crate::user_agent()),
                HttpHeader::new("Accept", "application/json"),
                HttpHeader::new("Connect-Protocol-Version", "1"),
            ],
            RequestBinding::new(
                RequestPurpose::Account,
                RequestIdentity::connection("kimi-desktop", self.access_token.as_bytes()),
            ),
        )
    }

    async fn refresh(
        &self,
        client: &dyn OperationClient,
        cancellation: &CancellationToken,
    ) -> Result<Self, KimiError> {
        #[derive(Serialize)]
        struct Refresh<'a> {
            refresh_token: &'a str,
        }
        let body = serde_json::to_vec(&Refresh {
            refresh_token: &self.refresh_token,
        })
        .map_err(|_| unavailable())?;
        let request = ClientRequest::post(
            REFRESH,
            vec![
                HttpHeader::new("User-Agent", crate::user_agent()),
                HttpHeader::new("Content-Type", "application/json"),
                HttpHeader::new("Accept", "application/json"),
                HttpHeader::new("Connect-Protocol-Version", "1"),
            ],
            body,
            RetryPolicy::never(),
        )
        .map_err(|_| unavailable())?
        .without_redirects();
        let response = client
            .execute_async(&request, cancellation, None)
            .await
            .map_err(|_| {
                if cancellation.is_cancelled() {
                    cancelled()
                } else {
                    unavailable()
                }
            })?;
        if response.status() == 401 {
            return Err(expired());
        }
        if !response.is_success() {
            return Err(unavailable());
        }
        let tokens: Self = serde_json::from_slice(response.body()).map_err(|_| unavailable())?;
        let claims = tokens.claims()?;
        if tokens.refresh_token.trim().is_empty()
            || claims.sub != self.claims()?.sub
            || claims.exp <= now_epoch_seconds()
        {
            return Err(unavailable());
        }
        Ok(tokens)
    }
}

impl KimiDesktop {
    fn membership(&self, work: &DesktopProvider) -> Result<Option<Session>, KimiError> {
        if !self.config_path.ends_with("runtime/kimi-code/config.toml") {
            return Ok(None);
        }
        let Some(root) = self.config_path.ancestors().nth(3) else {
            return Ok(None);
        };
        let data = match fs::read(root.join("config.json")) {
            Ok(data) => Zeroizing::new(data),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(unavailable()),
        };
        let config: Config = serde_json::from_slice(&data).map_err(|_| unavailable())?;
        let Credentials {
            kimi_code,
            kimi_web,
        } = config.credentials;
        let Some(web) = kimi_web else { return Ok(None) };
        if kimi_code.api_key != work.api_key
            || kimi_code.base_url.trim_end_matches('/') != DESKTOP_GATEWAY
        {
            return Err(unavailable());
        }
        if web.user_id.is_empty() || web.tokens.claims()?.sub != web.user_id {
            return Err(expired());
        }
        // A new sign-in, even to the same user, must never inherit a prior opt-in.
        let scope = format!(
            "{:x}",
            Sha256::new()
                .chain_update(work.api_key.as_bytes())
                .chain_update([0])
                .chain_update(web.tokens.access_token.as_bytes())
                .chain_update([0])
                .chain_update(web.tokens.refresh_token.as_bytes())
                .finalize()
        );
        Ok(Some(Session {
            scope,
            tokens: web.tokens,
        }))
    }

    fn check_session(&self, scope: &str) -> Result<(), KimiError> {
        if self
            .membership(&self.credential()?)?
            .is_some_and(|session| session.scope == scope)
        {
            Ok(())
        } else {
            Err(changed())
        }
    }

    fn stored_membership(&self) -> Result<Option<Session>, KimiError> {
        self.secrets
            .load_confirmed(&membership_key())
            .map_err(|_| unavailable())?
            .map(|value| serde_json::from_slice(value.expose()).map_err(|_| unavailable()))
            .transpose()
    }

    fn save_membership(&self, session: &Session) -> Result<(), KimiError> {
        let value = SecretValue::new(serde_json::to_vec(session).map_err(|_| unavailable())?);
        self.secrets
            .store(&membership_key(), &value)
            .map_err(|_| unavailable())
    }

    pub(super) fn clear_membership(&self) -> Result<(), KimiError> {
        self.secrets
            .delete(&membership_key())
            .map(|_| ())
            .map_err(|_| unavailable())
    }

    pub async fn set_membership_renewal(
        &self,
        scope: &str,
        enabled: bool,
    ) -> Result<(), KimiError> {
        let _guard = self.renewal.lock().await;
        let session = self.membership(&self.credential()?)?.ok_or_else(changed)?;
        if session.scope != scope {
            return Err(changed());
        }
        if !enabled {
            return self.clear_membership();
        }
        if session.tokens.refresh_token.trim().is_empty() {
            return Err(expired());
        }
        if self
            .stored_membership()?
            .is_some_and(|stored| stored.scope == scope)
        {
            return Ok(());
        }
        self.save_membership(&session)
    }

    async fn membership_target(
        &self,
        client: &dyn OperationClient,
        cancellation: &CancellationToken,
        session: &Session,
        usage: &mut DesktopUsage,
    ) -> Result<ResolvedApiTarget, KimiError> {
        // Serialize rotations with opt-out and disconnect. Concurrent readers
        // reload the saved pair after the first refresh has committed.
        let _guard = self.renewal.lock().await;
        self.check_session(&session.scope)?;
        let mut stored = self.stored_membership()?;
        if stored
            .as_ref()
            .is_some_and(|pair| pair.scope != session.scope)
        {
            self.clear_membership()?;
            stored = None;
        }
        if stored.is_some() || !session.tokens.refresh_token.trim().is_empty() {
            usage.renewal = Some(MembershipRenewal {
                scope: session.scope.clone(),
                enabled: stored.is_some(),
            });
        }
        if cancellation.is_cancelled() {
            return Err(cancelled());
        }
        let Some(mut pair) = stored else {
            if session.tokens.claims()?.exp <= now_epoch_seconds() {
                return Err(expired());
            }
            return Ok(session.tokens.target());
        };
        let claims = pair.tokens.claims()?;
        if claims.sub != session.tokens.claims()?.sub {
            return Err(changed());
        }
        if claims.exp <= now_epoch_seconds().saturating_add(RENEW_BEFORE_SECONDS) {
            let next = pair.tokens.refresh(client, cancellation).await?;
            self.check_session(&session.scope)?;
            if !self.stored_membership()?.is_some_and(|current| {
                current.scope == pair.scope
                    && current.tokens.refresh_token == pair.tokens.refresh_token
            }) {
                return Err(changed());
            }
            pair.tokens = next;
            self.save_membership(&pair)?;
        }
        Ok(pair.tokens.target())
    }

    async fn read_membership(
        &self,
        client: &dyn OperationClient,
        cancellation: &CancellationToken,
        session: &Session,
        usage: &mut DesktopUsage,
    ) -> Result<(), KimiError> {
        let target = self
            .membership_target(client, cancellation, session, usage)
            .await?;
        let api = Client::new(client, &target).map_err(kimi_request_error)?;
        // A partial outage may still leave one independently useful answer.
        match api
            .read_subscription(cancellation)
            .await
            .map_err(kimi_request_error)
        {
            Ok(plan) => usage.plan = plan,
            Err(error) if error.kind() == KimiErrorKind::Unavailable => {
                usage.membership_error = Some(error.kind())
            }
            Err(error) => return Err(error),
        }
        usage.monthly = api
            .read_subscription_stats(cancellation)
            .await
            .map_err(kimi_request_error)?;
        Ok(())
    }

    pub async fn read_usage(
        &self,
        client: &dyn OperationClient,
        cancellation: &CancellationToken,
    ) -> Result<DesktopUsage, KimiError> {
        let work = self.credential()?;
        let mut usage = DesktopUsage::default();
        if cancellation.is_cancelled() {
            return Err(cancelled());
        }
        let session = self.membership(&work).unwrap_or_else(|error| {
            usage.membership_error = Some(error.kind());
            None
        });
        if let Some(session) = &session
            && let Err(error) = self
                .read_membership(client, cancellation, session, &mut usage)
                .await
        {
            match error.kind() {
                KimiErrorKind::Cancelled | KimiErrorKind::AccountChanged => return Err(error),
                kind => usage.membership_error = Some(kind),
            }
        }
        if usage.monthly.is_none() {
            let target = work.target(RequestPurpose::Account);
            match async {
                Client::new(client, &target)?
                    .read_desktop_usage(cancellation)
                    .await
            }
            .await
            .map_err(kimi_request_error)
            {
                Ok(total) => usage.total = total,
                Err(error)
                    if error.kind() == KimiErrorKind::Cancelled
                        || (usage.membership_error.is_none() && usage.plan.is_none()) =>
                {
                    return Err(error);
                }
                Err(_) => {
                    usage
                        .membership_error
                        .get_or_insert(KimiErrorKind::Unavailable);
                }
            }
        }
        // The membership scope includes the Work key. With no web sign-in,
        // only the gateway credential needs to match.
        if let Some(session) = session {
            self.check_session(&session.scope)?;
        } else if work.identity() != self.credential()?.identity() {
            return Err(changed());
        }
        Ok(usage)
    }
}

#[cfg(test)]
#[path = "desktop_membership_tests.rs"]
mod tests;
