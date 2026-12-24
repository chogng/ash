use ash_app_server_client::AppServerClient;
use ash_app_server_client::ClientError;
use ash_app_server_client::JsonRpcTransport;
use ash_app_server_protocol::protocol::connectors::ConnectorDeviceOAuthPollParams;
use ash_app_server_protocol::protocol::connectors::ConnectorDeviceOAuthPollResult;
use ash_app_server_protocol::protocol::connectors::ConnectorDeviceOAuthStartParams;
use ash_app_server_protocol::protocol::connectors::ConnectorDisconnectParams;
use ash_app_server_protocol::protocol::connectors::ConnectorOAuthCancelParams;
use ash_app_server_protocol::protocol::connectors::ConnectorSetEnabledParams;

use super::Command;
use super::ConnectorChoices;
use super::Event;
use super::connector_choices;
use crate::client::new_command_id;

impl Command {
    pub(crate) const fn request_name(&self) -> &'static str {
        match self {
            Self::ConnectDeviceOAuth { .. } => "ash-tui-connect-device-oauth",
            Self::SetEnabled { .. } => "ash-tui-connector-enablement",
            Self::Disconnect { .. } => "ash-tui-disconnect-connector",
        }
    }
}

pub(crate) async fn execute<T>(
    client: &mut AppServerClient<T>,
    command: Command,
) -> Result<Event, String>
where
    T: JsonRpcTransport,
{
    match command {
        Command::ConnectDeviceOAuth {
            connector_id,
            connection_generation,
        } => connect_device_oauth(client, connector_id, connection_generation).await,
        Command::SetEnabled {
            connector_id,
            enabled,
        } => {
            let catalog = client
                .list_connectors()
                .await
                .map_err(|error| error.to_string())?;
            client
                .set_connector_enabled(ConnectorSetEnabledParams {
                    command_id: new_command_id("connector-enablement").to_string(),
                    expected_generation: catalog.generation,
                    connector_id,
                    enabled,
                })
                .await
                .map_err(|error| error.to_string())?;
            load_selection(client).await
        }
        Command::Disconnect { connector_id } => disconnect(client, connector_id).await,
    }
    .map(Event::PickerUpdated)
    .map_err(|error| error.to_string())
}

pub(crate) async fn load_selection<T>(
    client: &mut AppServerClient<T>,
) -> Result<ConnectorChoices, ClientError>
where
    T: JsonRpcTransport,
{
    client
        .list_connectors()
        .await
        .map(|catalog| connector_choices(&catalog))
}

pub(crate) async fn connect_device_oauth<T>(
    client: &mut AppServerClient<T>,
    connector_id: String,
    connection_generation: u64,
) -> Result<ConnectorChoices, ClientError>
where
    T: JsonRpcTransport,
{
    let catalog = client.list_connectors().await?;
    let started = client
        .start_connector_device_oauth(ConnectorDeviceOAuthStartParams {
            command_id: new_command_id("connector-device-oauth").to_string(),
            expected_generation: catalog.generation,
            connector_id,
            connection_generation,
        })
        .await?;
    let authorization = (async || {
        crate::host::clipboard::write_text(&started.user_code).map_err(ClientError::Transport)?;
        crate::host::browser::open_url(&started.verification_uri)
            .map_err(ClientError::Transport)?;
        let deadline =
            std::time::Instant::now() + std::time::Duration::from_secs(started.expires_in_seconds);
        let mut retry_after = started.poll_interval_seconds;
        loop {
            if std::time::Instant::now() >= deadline {
                return Err(ClientError::Transport(
                    "Connector device authorization expired".into(),
                ));
            }
            std::thread::sleep(std::time::Duration::from_secs(retry_after.min(30)));
            match client
                .poll_connector_device_oauth(ConnectorDeviceOAuthPollParams {
                    flow_id: started.flow_id.clone(),
                })
                .await?
            {
                ConnectorDeviceOAuthPollResult::Pending {
                    retry_after_seconds,
                } => retry_after = retry_after_seconds,
                ConnectorDeviceOAuthPollResult::Connected { .. } => return Ok(()),
            }
        }
    })()
    .await;
    if authorization.is_err() {
        let _ = client
            .cancel_connector_device_oauth(ConnectorOAuthCancelParams {
                flow_id: started.flow_id,
            })
            .await;
    }
    authorization?;
    load_selection(client).await
}

pub(crate) async fn disconnect<T>(
    client: &mut AppServerClient<T>,
    connector_id: String,
) -> Result<ConnectorChoices, ClientError>
where
    T: JsonRpcTransport,
{
    let catalog = client.list_connectors().await?;
    client
        .disconnect_connector(ConnectorDisconnectParams {
            command_id: new_command_id("connector-disconnect").to_string(),
            expected_generation: catalog.generation,
            connector_id,
        })
        .await?;
    load_selection(client).await
}
