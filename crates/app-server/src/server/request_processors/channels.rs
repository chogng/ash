use super::ConnectionState;
use super::RpcError;
use super::decode;
use super::result;
use ash_app_server_protocol::protocol::common::EmptyParams;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::registry::ClientMethod;
use ash_collab::channel_client::ChannelAccount;
use ash_collab::channels::ChannelError;
use serde_json::Value;

pub(super) async fn execute(
    account: &ChannelAccount,
    connection: &ConnectionState,
    method: ClientMethod,
    params: &Value,
) -> Result<Value, RpcError> {
    // Saved channel credentials belong to the local user, not remote directory grantees.
    if !matches!(
        connection.authority,
        super::ConnectionAuthority::ProductHost | super::ConnectionAuthority::Browser
    ) {
        return Err(RpcError::new(
            -32073,
            AppServerErrorName::PermissionRequired,
        ));
    }
    match method {
        ClientMethod::MeetingAssign => result(
            &account
                .assign_meeting(decode(params)?)
                .await
                .map_err(failure)?,
        ),
        ClientMethod::MeetingHistory => {
            result(&account.meetings(decode(params)?).await.map_err(failure)?)
        }
        ClientMethod::ChannelMessages => {
            result(&account.messages(decode(params)?).await.map_err(failure)?)
        }
        ClientMethod::ChannelNotes => result(
            &account
                .resource(
                    decode(params)?,
                    ash_collab::channels::ChannelResourceKind::Notes,
                )
                .await
                .map_err(failure)?,
        ),
        ClientMethod::ChannelCall => result(
            &account
                .resource(
                    decode(params)?,
                    ash_collab::channels::ChannelResourceKind::Call,
                )
                .await
                .map_err(failure)?,
        ),
        ClientMethod::ChannelConnect => {
            result(&account.connect(decode(params)?).await.map_err(failure)?)
        }
        ClientMethod::ChannelEdit => result(&account.edit(decode(params)?).await.map_err(failure)?),
        ClientMethod::ChannelInvite => {
            result(&account.invite(decode(params)?).await.map_err(failure)?)
        }
        ClientMethod::ChannelRead => {
            let _: EmptyParams = decode(params)?;
            result(&account.read().await.map_err(failure)?)
        }
        ClientMethod::ChannelSignInKey => {
            let _: EmptyParams = decode(params)?;
            result(&account.sign_in_key().await.map_err(failure)?)
        }
        ClientMethod::ChannelDisconnect => {
            let _: EmptyParams = decode(params)?;
            result(&account.disconnect().await.map_err(failure)?)
        }
        _ => Err(RpcError::new(-32601, AppServerErrorName::MethodNotFound)),
    }
}
pub(super) fn failure(error: ChannelError) -> RpcError {
    let name = match error {
        ChannelError::Invalid => AppServerErrorName::ChannelInvalid,
        ChannelError::Denied => AppServerErrorName::ChannelDenied,
        ChannelError::Conflict => AppServerErrorName::ChannelConflict,
        ChannelError::Storage => AppServerErrorName::ChannelStorage,
        ChannelError::Transport => AppServerErrorName::ChannelTransport,
    };
    RpcError::new(-32074, name)
}
