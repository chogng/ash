use crate::CallDocumentChange;
use crate::CallError;
use crate::CallMember;
use crate::CallRole;
use crate::CallSnapshot;
use crate::MemberCredential;
use ash_http_client::HttpClient;
use ash_http_client::HttpHeader;
use ash_http_client::HttpMethod;
use ash_http_client::HttpRequest;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use serde_json::json;
use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::Mutex;

/// Member-scoped authority client. Media credentials never enter the product UI.
#[derive(Clone)]
pub struct CallClient {
    url: String,
    credential: Arc<MemberCredential>,
    invitations: Arc<Mutex<BTreeMap<String, Invitation>>>,
    transport: Arc<dyn HttpClient>,
}

struct Invitation {
    role: CallRole,
    revision: u64,
    credential: Arc<MemberCredential>,
}

#[derive(Debug, thiserror::Error)]
pub enum InvitationError {
    #[error("invitation operation already used with different parameters")]
    OperationConflict,
    #[error(transparent)]
    Authority(#[from] CallError),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaJoin {
    pub call: CallSnapshot,
    pub member: CallMember,
    pub microphone: bool,
    pub participant_id: String,
    pub server_url: String,
    pub participant_token: String,
    pub expires_at: u64,
}

impl CallClient {
    pub fn new(
        url: &str,
        credential: MemberCredential,
        transport: Arc<dyn HttpClient>,
    ) -> Result<Self, CallError> {
        let parsed = url::Url::parse(url).map_err(|_| CallError::Invalid)?;
        let loopback = match parsed.host() {
            Some(url::Host::Domain("localhost")) => true,
            Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
            Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
            _ => false,
        };
        if parsed.host().is_none()
            || !matches!(parsed.scheme(), "http" | "https")
            || (parsed.scheme() == "http" && !loopback)
            || !parsed.username().is_empty()
            || parsed.password().is_some()
            || parsed.query().is_some()
            || parsed.fragment().is_some()
            || parsed.path() != "/"
        {
            return Err(CallError::Invalid);
        }
        Ok(Self {
            url: url.to_owned(),
            invitations: Arc::default(),
            credential: Arc::new(credential),
            transport,
        })
    }

    pub fn url(&self) -> &str {
        &self.url
    }

    pub async fn create(
        &self,
        administrator: &str,
        operation: &str,
    ) -> Result<CallSnapshot, CallError> {
        self.request(
            HttpMethod::Post,
            "/v1/calls/create",
            administrator,
            json!({"operationId": operation, "ownerCredential": self.credential.expose()}),
        )
        .await
    }

    pub async fn read(&self) -> Result<CallSnapshot, CallError> {
        self.request(
            HttpMethod::Get,
            "/v1/calls/read",
            self.credential.expose(),
            Value::Null,
        )
        .await
    }

    pub async fn watch(&self, revision: u64) -> Result<CallSnapshot, CallError> {
        self.request(
            HttpMethod::Get,
            &format!("/v1/calls/watch?afterRevision={revision}"),
            self.credential.expose(),
            Value::Null,
        )
        .await
    }

    pub async fn join(&self, device: &str) -> Result<MediaJoin, CallError> {
        self.member_request("join", json!({"deviceId": device}))
            .await
    }

    pub async fn invite(
        &self,
        operation: &str,
        revision: u64,
        credential: &MemberCredential,
        role: CallRole,
    ) -> Result<CallSnapshot, CallError> {
        self.member_request("invite", json!({"operationId":operation, "revision":revision, "memberCredential":credential.expose(), "role":role})).await
    }

    /// Reserves the credential before contacting the authority. A retry after a lost
    /// response must submit the same credential, including through a cloned client.
    pub async fn invite_member(
        &self,
        operation: &str,
        revision: u64,
        role: CallRole,
    ) -> Result<Arc<MemberCredential>, InvitationError> {
        let credential = {
            let mut invitations = self
                .invitations
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let invitation =
                invitations
                    .entry(operation.to_owned())
                    .or_insert_with(|| Invitation {
                        role,
                        revision,
                        credential: Arc::new(MemberCredential::generate()),
                    });
            if invitation.role != role || invitation.revision != revision {
                return Err(InvitationError::OperationConflict);
            }
            Arc::clone(&invitation.credential)
        };
        self.invite(operation, revision, &credential, role).await?;
        Ok(credential)
    }

    pub async fn update_document(
        &self,
        operation: &str,
        revision: u64,
        change: &CallDocumentChange,
    ) -> Result<CallSnapshot, CallError> {
        self.member_request(
            "documents",
            json!({"operationId":operation, "revision":revision, "change":change}),
        )
        .await
    }

    pub async fn remove(
        &self,
        operation: &str,
        revision: u64,
        member: &str,
    ) -> Result<CallSnapshot, CallError> {
        self.member_request(
            "remove",
            json!({"operationId":operation, "revision":revision, "memberId":member}),
        )
        .await
    }

    pub async fn set_role(
        &self,
        operation: &str,
        revision: u64,
        member: &str,
        role: CallRole,
    ) -> Result<CallSnapshot, CallError> {
        self.member_request(
            "role",
            json!({"operationId":operation, "revision":revision, "memberId":member,"role":role}),
        )
        .await
    }

    pub async fn select_device(
        &self,
        operation: &str,
        revision: u64,
        device: &str,
    ) -> Result<CallSnapshot, CallError> {
        self.member_request(
            "device",
            json!({"operationId":operation, "revision":revision, "deviceId":device}),
        )
        .await
    }

    pub async fn end(&self, operation: &str, revision: u64) -> Result<CallSnapshot, CallError> {
        self.member_request("end", json!({"operationId":operation, "revision":revision}))
            .await
    }

    /// Only the meeting host's App Server handles the private recorder lease and media ticket.
    pub async fn meeting<T: DeserializeOwned>(&self, body: Value) -> Result<T, CallError> {
        self.member_request("meeting", body).await
    }

    async fn member_request<T: DeserializeOwned>(
        &self,
        operation: &str,
        body: Value,
    ) -> Result<T, CallError> {
        self.request(
            HttpMethod::Post,
            &format!("/v1/calls/{operation}"),
            self.credential.expose(),
            body,
        )
        .await
    }

    async fn request<T: DeserializeOwned>(
        &self,
        method: HttpMethod,
        path: &str,
        token: &str,
        body: Value,
    ) -> Result<T, CallError> {
        let request = HttpRequest::new(
            method,
            format!("{}{path}", self.url.trim_end_matches('/')),
            vec![
                HttpHeader::new("Authorization", format!("Bearer {token}")),
                HttpHeader::new("Content-Type", "application/json"),
            ],
            if body.is_null() {
                Vec::new()
            } else {
                serde_json::to_vec(&body).map_err(|_| CallError::Invalid)?
            },
        )
        .map_err(|_| CallError::Invalid)?;
        let response = self
            .transport
            .execute(&request)
            .await
            .map_err(|_| CallError::Transport)?;
        match response.status() {
            200 => serde_json::from_slice(response.body()).map_err(|_| CallError::Transport),
            401 | 403 => Err(CallError::Denied),
            409 => {
                let body: Value =
                    serde_json::from_slice(response.body()).map_err(|_| CallError::Transport)?;
                if body["error"]["code"] == "mediaNotReady" {
                    Err(CallError::NotReady)
                } else {
                    Err(CallError::Conflict)
                }
            }
            400 => Err(CallError::Invalid),
            _ => Err(CallError::Transport),
        }
    }
}

#[cfg(test)]
#[path = "client_tests.rs"]
mod tests;
