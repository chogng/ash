use ash_app_server_protocol::protocol::connectors::ConnectorAvailableActionDto;
use ash_app_server_protocol::protocol::connectors::ConnectorConnectionStateDto;
use ash_app_server_protocol::protocol::connectors::ConnectorDto;
use ash_app_server_protocol::protocol::connectors::ConnectorListResult;
use ash_app_server_protocol::protocol::connectors::ConnectorOAuthMethodDto;

use super::ConnectorSelectionAction;
use super::connector_choices;
use crate::widgets::list_selection::ListSelectionState;
use ash_app_server_protocol::protocol::connectors::ConnectorPackageIssueDto;

#[test]
fn connected_connector_is_actionable_while_disconnected_connector_is_read_only() {
    let catalog = ConnectorListResult {
        package_issues: Default::default(),
        generation: 3,
        connectors: vec![
            connector(
                "github",
                ConnectorConnectionStateDto::Connected {
                    account: ash_app_server_protocol::protocol::connectors::ConnectorAccountDto {
                        id: "octocat".into(),
                        display_name: "Octocat".into(),
                    },
                },
                vec![ConnectorAvailableActionDto::Disconnect],
            ),
            connector(
                "slack",
                ConnectorConnectionStateDto::Disconnected,
                vec![ConnectorAvailableActionDto::ConnectApiToken],
            ),
        ],
    };

    let view = connector_choices(&catalog);
    let state = ListSelectionState::new(view.model);

    assert_eq!(state.title(), "Connectors");
    assert_eq!(view.actions.len(), 2);
    assert!(matches!(
        view.actions.values().next(),
        Some(ConnectorSelectionAction::SetEnabled { connector_id, enabled: false }) if connector_id == "github"
    ));
}

#[test]
fn package_issues_are_localized_and_read_only_without_other_connectors() {
    let view = connector_choices(&ConnectorListResult {
        package_issues: [("docs@test".into(), ConnectorPackageIssueDto::MissingService)].into(),
        generation: 3,
        connectors: Vec::new(),
    });
    let mut state = ListSelectionState::new(view.model);
    state.localize(crate::nls::Language::Chinese);
    let item = state.selected_item().unwrap();
    assert_eq!(item.label(), "docs@test");
    assert_eq!(item.description(), Some("所需服务不可用"));
    assert_eq!(view.actions.len(), 1);
    assert!(matches!(
        view.actions.values().next(),
        Some(ConnectorSelectionAction::Extensions)
    ));
}

#[test]
fn disconnected_device_oauth_connector_is_actionable() {
    let mut github = connector(
        "github",
        ConnectorConnectionStateDto::Disconnected,
        vec![ConnectorAvailableActionDto::ConnectOAuth],
    );
    github.oauth_methods = vec![ConnectorOAuthMethodDto::Device];
    let view = connector_choices(&ConnectorListResult {
        package_issues: Default::default(),
        generation: 4,
        connectors: vec![github],
    });

    assert!(matches!(
        view.actions.values().next(),
        Some(ConnectorSelectionAction::ConnectDeviceOAuth {
            connector_id,
            connection_generation: 2,
        }) if connector_id == "github"
    ));
}

fn connector(
    id: &str,
    state: ConnectorConnectionStateDto,
    available_actions: Vec<ConnectorAvailableActionDto>,
) -> ConnectorDto {
    ConnectorDto {
        enabled: true,
        id: id.into(),
        display_name: id.into(),
        description: format!("Connect {id}."),
        runtime_server_id: Some(format!("plugin:acme/{id}:mcp:{id}")),
        mcp_server_id: Some(format!("acme/{id}:connector:account:mcp:{id}")),
        definition_digest: "sha256:definition".into(),
        connection_generation: 1,
        state,
        available_actions,
        oauth_methods: Vec::new(),
        credential_cleanup_pending: false,
    }
}

#[test]
fn retained_authorization_reconnects_without_a_new_oauth_flow() {
    let mut github = connector(
        "github",
        ConnectorConnectionStateDto::Connected {
            account: ash_app_server_protocol::protocol::connectors::ConnectorAccountDto {
                id: "octocat".into(),
                display_name: "Octocat".into(),
            },
        },
        vec![ConnectorAvailableActionDto::Disconnect],
    );
    github.enabled = false;
    let view = connector_choices(&ConnectorListResult {
        package_issues: Default::default(),
        generation: 4,
        connectors: vec![github],
    });
    assert!(
        matches!(view.actions.values().next(), Some(ConnectorSelectionAction::SetEnabled { connector_id, enabled: true }) if connector_id == "github")
    );
}
