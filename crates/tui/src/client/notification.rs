use ash_app_server_client::AppServerEvent;
use ash_app_server_client::ConnectionCloseReason;
use ash_app_server_client::ServerNotification;
use ash_app_server_protocol::protocol::git::GitStatusResult;
use ash_app_server_protocol::protocol::session::AgentRequestWithdrawn;
use ash_app_server_protocol::protocol::session::SessionChanged;
use ash_app_server_protocol::protocol::transcript::ThreadTranscriptUpdateEnvelope;
use ash_protocol::AgentRequestEnvelope;
use ash_protocol::ThreadUpdateEnvelope;

/// A connection-layer fact understood by the TUI event loop.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum ClientEvent {
    DictationTranscript(ash_app_server_protocol::protocol::dictation::DictationTranscript),
    DictationEnded(ash_app_server_protocol::protocol::dictation::DictationEnded),
    DictationModelProgress(ash_app_server_protocol::protocol::dictation::DictationModelProgress),
    Subscription(crate::config::SubscriptionEvent),
    AgentRequest(Box<AgentRequestEnvelope>),
    AgentRequestWithdrawn(AgentRequestWithdrawn),
    ConfigChanged,
    QueueChanged,
    ConnectionClosed(ConnectionCloseReason),
    GitStatusChanged(GitStatusResult),
    ConnectorsChanged,
    PackageSourcesChanged,
    SkillsChanged,
    MemoriesChanged(ash_app_server_protocol::protocol::memory::MemoryChanged),
    SessionChanged(SessionChanged),
    ThreadUpdated(Box<ThreadUpdateEnvelope>),
    ThreadTranscriptUpdated(Box<ThreadTranscriptUpdateEnvelope>),
}

pub(crate) fn map_event(event: AppServerEvent) -> Option<ClientEvent> {
    match event {
        AppServerEvent::Notification(notification) => project_notification(notification),
        AppServerEvent::ConnectionClosed(reason) => Some(ClientEvent::ConnectionClosed(reason)),
    }
}

fn project_notification(notification: ServerNotification) -> Option<ClientEvent> {
    match notification {
        ServerNotification::DictationTranscript(transcript) => {
            Some(ClientEvent::DictationTranscript(transcript))
        }
        ServerNotification::DictationEnded(ended) => Some(ClientEvent::DictationEnded(ended)),
        ServerNotification::DictationModelProgress(progress) => {
            Some(ClientEvent::DictationModelProgress(progress))
        }
        ServerNotification::AccountUpdated(updated) => Some(ClientEvent::Subscription(
            crate::config::SubscriptionEvent::Updated(updated.account),
        )),
        ServerNotification::AccountLoginCompleted(completed) => Some(ClientEvent::Subscription(
            crate::config::SubscriptionEvent::Completed(completed),
        )),
        ServerNotification::ProviderModelsUpdated(updated) => Some(ClientEvent::Subscription(
            crate::config::SubscriptionEvent::ModelsUpdated(updated),
        )),
        ServerNotification::AgentRequest(request) => {
            Some(ClientEvent::AgentRequest(Box::new(request)))
        }
        ServerNotification::AgentRequestWithdrawn(request) => {
            Some(ClientEvent::AgentRequestWithdrawn(request))
        }
        ServerNotification::ConnectorsChanged(_) => Some(ClientEvent::ConnectorsChanged),
        ServerNotification::QueueChanged(_) => Some(ClientEvent::QueueChanged),
        ServerNotification::ConfigChanged(_) => Some(ClientEvent::ConfigChanged),
        ServerNotification::ExtensionsChanged(_) | ServerNotification::PluginsChanged(_) => {
            Some(ClientEvent::PackageSourcesChanged)
        }
        ServerNotification::MemoryChanged(changed) => Some(ClientEvent::MemoriesChanged(changed)),
        ServerNotification::SkillsChanged(_) => Some(ClientEvent::SkillsChanged),
        ServerNotification::GitStatusChanged(changed) => {
            Some(ClientEvent::GitStatusChanged(changed.status))
        }
        ServerNotification::SessionThreadUpdate(update) => Some(ClientEvent::ThreadUpdated(update)),
        ServerNotification::SessionChanged(changed) => Some(ClientEvent::SessionChanged(changed)),
        ServerNotification::SessionThreadTranscriptUpdate(update) => {
            Some(ClientEvent::ThreadTranscriptUpdated(Box::new(update)))
        }
        _ => None,
    }
}

#[cfg(test)]
#[path = "notification_tests.rs"]
mod tests;
