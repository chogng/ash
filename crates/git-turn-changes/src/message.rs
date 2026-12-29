use crate::TurnChangeSet;
use ash_protocol::ModelRequest;
use ash_protocol::ThreadUpdateEnvelope;

#[derive(Debug, thiserror::Error)]
pub enum CommitMessageError {
    #[error("target Turn terminal boundary is unavailable")]
    MissingTurnBoundary,
    #[error("sealed ChangeSet omitted its after tree")]
    MissingAfterTree,
    #[error(transparent)]
    Git(#[from] ash_git::GitError),
    #[error(transparent)]
    Context(#[from] serde_json::Error),
}

impl TurnChangeSet {
    /// Build the model input from this thread's ordered updates through the captured turn
    /// and the diff between its immutable trees. The caller owns egress authorization.
    pub async fn commit_message_request(
        &self,
        updates: impl IntoIterator<Item = ThreadUpdateEnvelope>,
        instructions: &str,
    ) -> Result<ModelRequest, CommitMessageError> {
        const MAX_TOOL_RESULT_CHARS: usize = 2_000;
        const MAX_DIFF_BYTES: usize = 512 * 1024;
        let mut context = Vec::new();
        let mut goal = None;
        let mut reached_target = false;
        for update in updates {
            let ash_protocol::ThreadUpdate::Committed { event } = update.update else {
                continue;
            };
            match event {
                ash_protocol::ThreadEvent::GoalCreated { goal: next, .. }
                | ash_protocol::ThreadEvent::GoalUpdated { goal: next, .. } => goal = Some(next),
                ash_protocol::ThreadEvent::GoalCleared { .. } => goal = None,
                ash_protocol::ThreadEvent::ItemCompleted { item, .. } => match item {
                    ash_protocol::ThreadItem::UserMessage { text, .. } => {
                        context.push(format!("User: {}", redact_sensitive_text(&text)));
                    }
                    ash_protocol::ThreadItem::UserContext { name, content, .. } => {
                        context.push(format!(
                            "User context ({name}): {}",
                            redact_sensitive_text(&content)
                        ));
                    }
                    ash_protocol::ThreadItem::UserAudioAttachment { attachment, .. } => {
                        context.push(format!(
                            "User attached audio ({} ms).",
                            attachment.duration_ms
                        ));
                    }
                    ash_protocol::ThreadItem::UserImage { .. }
                    | ash_protocol::ThreadItem::UserImageAttachment { .. } => {
                        context.push("User attached an image.".into());
                    }
                    ash_protocol::ThreadItem::AgentMessage { text, .. } => {
                        context.push(format!("Agent: {}", redact_sensitive_text(&text)));
                    }
                    ash_protocol::ThreadItem::Plan { text, .. } => {
                        context.push(format!("Plan: {}", redact_sensitive_text(&text)));
                    }
                    ash_protocol::ThreadItem::ToolCall { name, .. } => {
                        context.push(format!("Tool called: {name}"));
                    }
                    ash_protocol::ThreadItem::ToolResult { text, is_error, .. } => {
                        context.push(format!(
                            "Tool result ({}): {}",
                            if is_error { "error" } else { "success" },
                            redact_sensitive_text(&truncate_chars(&text, MAX_TOOL_RESULT_CHARS))
                        ));
                    }
                    ash_protocol::ThreadItem::Reasoning { .. } => {}
                },
                ash_protocol::ThreadEvent::PlanUpdated { turn_id, plan, .. }
                    if turn_id == self.turn_id =>
                {
                    context.push(format!(
                        "Target Turn plan: {}",
                        serde_json::to_string(&plan)?
                    ));
                }
                ash_protocol::ThreadEvent::TurnCompleted { turn_id, .. }
                | ash_protocol::ThreadEvent::TurnFailed { turn_id, .. }
                | ash_protocol::ThreadEvent::TurnInterrupted { turn_id, .. }
                    if turn_id == self.turn_id =>
                {
                    reached_target = true;
                    break;
                }
                _ => {}
            }
        }
        if !reached_target {
            return Err(CommitMessageError::MissingTurnBoundary);
        }
        let after_tree = self
            .after_tree
            .as_ref()
            .ok_or(CommitMessageError::MissingAfterTree)?;
        let diff = ash_git::GitClient::system()
            .diff_tree_text_at_git_dir(
                &self.git_common_dir,
                &ash_git::GitTreeId::new(self.before_tree.clone())?,
                &ash_git::GitTreeId::new(after_tree.clone())?,
                MAX_DIFF_BYTES,
            )
            .await?;
        let goal = goal
            .map(|goal| serde_json::to_string(&goal))
            .transpose()?
            .map(|goal| redact_sensitive_text(&goal))
            .unwrap_or_else(|| "none".into());
        let diff_text = redact_sensitive_text(diff.text());
        let prompt = format!(
            "Goal at target Turn:\n{goal}\n\nCanonical visible context through target Turn:\n{}\n\nExact immutable diff{}:\n{}",
            context.join("\n"),
            if diff.truncated() {
                " (truncated at the configured input limit)"
            } else {
                ""
            },
            diff_text
        );
        Ok(ModelRequest {
            verbosity: None,
            reasoning_summary: None,
            service_tier: None,
            speed: None,
            instructions: Some(if instructions.trim().is_empty() {
                "Write a Git commit message for exactly the supplied Turn. Output only a Conventional Commit subject and, only when useful, a blank line followed by a concise body. Do not mention later work, hidden reasoning, Thread IDs, or trailers.".into()
            } else {
                format!(
                    "Write a Git commit message for exactly the supplied Turn. Output only the commit message. Do not mention later work, hidden reasoning, or Thread IDs. Follow these user instructions for its format and content:\n\n{instructions}"
                )
            }),
            input: vec![ash_protocol::InputItem::Message(
                ash_protocol::Message::text(ash_protocol::MessageRole::User, prompt),
            )],
            tools: Vec::new(),
            hosted_web_search: false,
            tool_choice: ash_protocol::ToolChoice::None,
            parallel_tool_calls: false,
            reasoning: None,
            max_output_tokens: Some(512),
            temperature: Some(0.2),
            prompt_cache_key: None,
            prompt_cache_prefix_end: None,
        })
    }
}

fn truncate_chars(value: &str, limit: usize) -> String {
    let mut chars = value.chars();
    let mut result = chars.by_ref().take(limit).collect::<String>();
    if chars.next().is_some() {
        result.push('…');
    }
    result
}

fn redact_sensitive_text(value: &str) -> String {
    const MARKERS: [&str; 11] = [
        "api_key",
        "apikey",
        "access_token",
        "refresh_token",
        "authorization:",
        "bearer ",
        "password",
        "client_secret",
        "private key",
        "aws_access_key_id",
        "aws_secret_access_key",
    ];
    value
        .split_inclusive('\n')
        .map(|line| {
            let lowercase = line.to_ascii_lowercase();
            if MARKERS.iter().any(|marker| lowercase.contains(marker)) {
                if line.ends_with('\n') {
                    "[redacted sensitive line]\n"
                } else {
                    "[redacted sensitive line]"
                }
            } else {
                line
            }
        })
        .collect()
}

#[cfg(test)]
#[path = "message_tests.rs"]
mod tests;
