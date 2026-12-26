//! Typed boundary for independent speech policies. Only the host can bind
//! credentials, authorized thread data, local preferences or task summaries.
use super::development_publication::invalid;
use super::extension_binary::ExtensionBinary;
use ash_app_server_protocol::protocol::dictation::DictationBackend;
use ash_app_server_protocol::protocol::dictation::DictationCloudProvider;
use ash_app_server_protocol::protocol::voice::VoiceTaskLabels;
use ash_protocol::ModelConnectionId;
use ash_protocol::TurnStatus;
use model_provider_info::LiveApiProfile;
use queue::QueueStatus;
use realtime_voice::CloudTranscriptionProvider;
use serde::Deserialize;
use std::io;
use std::sync::Arc;

static DICTATION: ExtensionBinary<Arc<Dictation>> = ExtensionBinary::new("ash-dictation-policy");
static VOICE: ExtensionBinary<Arc<Voice>> = ExtensionBinary::new("ash-voice-policy");

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Dictation {
    version: u32,
    codex_languages: Vec<String>,
    open_ai: Cloud,
    xai: Cloud,
    pub(super) cleanup: Cleanup,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Cloud {
    pub(super) protocol: CloudTranscriptionProvider,
    pub(super) model: String,
    languages: Vec<String>,
    pub(super) use_preferences: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Cleanup {
    pub(super) instructions: String,
    pub(super) max_output_tokens: u32,
}

fn valid_languages(languages: &[String]) -> bool {
    languages.len() <= 256
        && languages.iter().enumerate().all(|(i, language)| {
            !language.is_empty()
                && language.len() <= 32
                && language
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                && !languages[..i].contains(language)
        })
}

impl Dictation {
    fn parse(data: &[u8]) -> io::Result<Self> {
        let policy: Self = serde_json::from_slice(data)?;
        // A policy update must never route a selected account to another transport.
        if policy.version != 1
            || policy.open_ai.protocol != CloudTranscriptionProvider::OpenAi
            || policy.xai.protocol != CloudTranscriptionProvider::Xai
            || !valid_languages(&policy.codex_languages)
            || [&policy.open_ai, &policy.xai].iter().any(|rule| {
                rule.model.trim().is_empty()
                    || rule.model.len() > 256
                    || rule.model.chars().any(char::is_control)
                    || !valid_languages(&rule.languages)
            })
            || policy.cleanup.instructions.trim().is_empty()
            || !(1..=8192).contains(&policy.cleanup.max_output_tokens)
        {
            return Err(invalid());
        }
        Ok(policy)
    }

    pub(super) async fn current() -> Result<Arc<Self>, String> {
        DICTATION
            .export(Self::parse)
            .await
            .map_err(|_| "Dictation policy unavailable".into())
    }

    pub(super) fn cloud(&self, provider: DictationCloudProvider) -> &Cloud {
        match provider {
            DictationCloudProvider::OpenAi => &self.open_ai,
            DictationCloudProvider::Xai => &self.xai,
        }
    }

    pub(super) fn languages(&self, backend: &DictationBackend) -> &[String] {
        match backend {
            DictationBackend::Codex {} => &self.codex_languages,
            DictationBackend::Local { .. } => &[],
            DictationBackend::Cloud { provider, .. } => &self.cloud(*provider).languages,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Voice {
    version: u32,
    pub(super) implicit_connections: Vec<ModelConnectionId>,
    pub(super) profiles: Vec<LiveApiProfile>,
    pub(super) recent_speech: usize,
    pub(super) speech_bytes: usize,
    pub(super) recent_tasks: usize,
    assistant: String,
    context: String,
    preferences: String,
    use_completed_summary: bool,
    turns: TurnLabels,
    queue: QueueLabels,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TurnLabels {
    created: Label,
    running: Label,
    waiting_for_approval: Label,
    waiting_for_user_input: Label,
    waiting_for_capability: Label,
    completed: Label,
    failed: Label,
    cancelling: Label,
    interrupted: Label,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct QueueLabels {
    pending: Label,
    paused: Label,
    delivering: Label,
    rejected: Label,
    cancelled: Label,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Label {
    Queued,
    Running,
    Waiting,
    Completed,
    Failed,
    Stopped,
    Rejected,
}

impl Label {
    fn text(self, labels: &VoiceTaskLabels) -> String {
        match self {
            Self::Queued => &labels.queued,
            Self::Running => &labels.running,
            Self::Waiting => &labels.waiting,
            Self::Completed => &labels.completed,
            Self::Failed => &labels.failed,
            Self::Stopped => &labels.stopped,
            Self::Rejected => &labels.rejected,
        }
        .clone()
    }
}

impl Voice {
    fn parse(data: &[u8]) -> io::Result<Self> {
        let policy: Self = serde_json::from_slice(data)?;
        // Hard ceilings prevent a new policy from exporting more thread history.
        if policy.version != 1
            || policy.recent_speech > 16
            || policy.recent_tasks > 16
            || policy.speech_bytes > 16 * 1024
            || policy.assistant.trim().is_empty()
            || policy.context.trim().is_empty()
            || policy.implicit_connections.len() > 1
            || policy
                .implicit_connections
                .iter()
                .any(|id| id.as_str() != "openai")
            || policy.profiles.len() > 1
            || policy.profiles.contains(&LiveApiProfile::Unavailable)
        {
            return Err(invalid());
        }
        Ok(policy)
    }

    pub(super) async fn current() -> Result<Arc<Self>, String> {
        VOICE
            .export(Self::parse)
            .await
            .map_err(|_| "Voice policy unavailable".into())
    }

    pub(super) fn instructions(
        &self,
        locale: &str,
        context: &serde_json::Value,
        preferences: &str,
    ) -> String {
        let mut text = format!("{}{}{}{context}", self.assistant, locale, self.context);
        if !preferences.trim().is_empty() {
            text.push_str(&self.preferences);
            text.push_str(preferences);
        }
        text
    }

    pub(super) fn task_text(
        &self,
        status: TurnStatus,
        summary: Option<String>,
        labels: &VoiceTaskLabels,
    ) -> String {
        if status == TurnStatus::Completed && self.use_completed_summary {
            if let Some(summary) = summary.filter(|text| !text.is_empty()) {
                return summary;
            }
        }
        match status {
            TurnStatus::Created => self.turns.created,
            TurnStatus::Running => self.turns.running,
            TurnStatus::WaitingForApproval => self.turns.waiting_for_approval,
            TurnStatus::WaitingForUserInput => self.turns.waiting_for_user_input,
            TurnStatus::WaitingForCapability => self.turns.waiting_for_capability,
            TurnStatus::Completed => self.turns.completed,
            TurnStatus::Failed => self.turns.failed,
            TurnStatus::Cancelling => self.turns.cancelling,
            TurnStatus::Interrupted => self.turns.interrupted,
        }
        .text(labels)
    }

    pub(super) fn queue_text(
        &self,
        status: QueueStatus,
        labels: &VoiceTaskLabels,
    ) -> Option<String> {
        let label = match status {
            QueueStatus::Pending => self.queue.pending,
            QueueStatus::Paused => self.queue.paused,
            QueueStatus::Delivering => self.queue.delivering,
            QueueStatus::Rejected => self.queue.rejected,
            QueueStatus::Cancelled => self.queue.cancelled,
            // Once started only the corresponding Core turn may report progress.
            QueueStatus::Started => return None,
        };
        Some(label.text(labels))
    }
}

#[cfg(test)]
#[path = "speech_policy_tests.rs"]
mod tests;
