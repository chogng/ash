//! Persist the measured prefix with its accepted response. On replay, compare the
//! effective model input before reusing counts. The digest contains no transcript.

use super::ContextInput;
use super::ContextPlan;
use super::ContextTokenCount;
use super::InstructionFragment;
use super::InstructionRetention;
use super::estimate_environment;
use super::estimate_instruction;
use super::estimate_thread_hint;
use super::is_model_visible;
use ash_protocol::ContextCheckpointId;
use ash_protocol::ModelContextBaseline;
use ash_protocol::ModelRef;
use ash_protocol::ModelUsage;
use ash_protocol::ReasoningEffort;
use ash_protocol::ThreadItem;
use ash_protocol::ToolDefinition;
use sha2::Digest;
use sha2::Sha256;

pub(crate) const INCREMENTAL_REVISION: &str = "reported-prefix-bytes-v1";

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct UsageBaseline(pub(crate) ModelContextBaseline);

impl UsageBaseline {
    pub(crate) fn from_response(
        model: &ModelRef,
        effort: Option<ReasoningEffort>,
        plan: &ContextPlan,
        output: &[ThreadItem],
        usage: &ModelUsage,
    ) -> Option<Self> {
        let input = usage.input_tokens?;
        if input == 0 || input < usage.cached_input_tokens.unwrap_or_default() {
            return None;
        }
        let total = input.checked_add(usage.output_tokens?)?;
        let items = plan
            .selected_items()
            .iter()
            .chain(output)
            .filter(|item| is_model_visible(item));
        let (prefix_digest, covered_items) = Prefix {
            model,
            effort,
            checkpoint: plan.checkpoint().map(|c| &c.checkpoint_id),
            tools: plan.tools(),
            instructions: plan.instructions(),
            endings: plan.turn_endings(),
        }
        .digest(items)?;
        let mut transient = estimate_environment(plan.environment())
            .saturating_add(estimate_thread_hint(plan.thread_hint()));
        for fragment in plan
            .instructions()
            .iter()
            .filter(|f| f.retention() == InstructionRetention::BestEffort)
        {
            transient = transient.saturating_add(estimate_instruction(fragment));
        }
        if let Some(prompt) = plan.evidence_prompt() {
            transient = transient.saturating_add(super::estimate_text(prompt));
        }
        Some(Self(ModelContextBaseline {
            revision: INCREMENTAL_REVISION.into(),
            prefix_digest,
            covered_items,
            reported_tokens: u32::try_from(total).ok()?,
            transient_tokens: transient.get(),
        }))
    }

    /// The reported total already includes the previous model output, tool schemas
    /// and cached input. Reprice request-local additions and only count new items.
    pub(super) fn estimate(
        &self,
        input: &ContextInput,
        required: &[InstructionFragment],
        items: &[ThreadItem],
        hint_tokens: ContextTokenCount,
    ) -> Option<ContextTokenCount> {
        let saved = &self.0;
        if saved.revision != INCREMENTAL_REVISION || saved.reported_tokens == 0 {
            return None;
        }
        let mut visible = items.iter().filter(|item| is_model_visible(item));
        let (digest, count) = Prefix {
            model: input.model.as_ref()?,
            effort: input.effort,
            checkpoint: input.checkpoints().last().map(|c| &c.checkpoint_id),
            tools: input.tools(),
            instructions: required,
            endings: input.turn_endings(),
        }
        .digest(visible.by_ref().take(saved.covered_items as usize))?;
        if count != saved.covered_items || digest != saved.prefix_digest {
            return None;
        }
        let previous = ContextTokenCount::new(saved.transient_tokens);
        let reported = ContextTokenCount::new(saved.reported_tokens);
        let transient = estimate_environment(input.environment()).saturating_add(hint_tokens);
        let mut estimate = if transient >= previous {
            reported.saturating_add(transient.saturating_sub(previous))
        } else {
            let removed = previous.saturating_sub(transient);
            if removed >= reported {
                return None;
            }
            reported.saturating_sub(removed)
        };
        for item in visible {
            estimate = estimate.saturating_add(super::estimate_item(item));
        }
        Some(estimate)
    }
}

struct Prefix<'a> {
    model: &'a ModelRef,
    effort: Option<ReasoningEffort>,
    checkpoint: Option<&'a ContextCheckpointId>,
    tools: &'a [ToolDefinition],
    instructions: &'a [InstructionFragment],
    endings: &'a std::collections::BTreeMap<ash_protocol::TurnId, ash_prompts::PromptArtifact>,
}

impl Prefix<'_> {
    // JSON values are self-delimiting here (arrays, objects or strings). Never use
    // Rust's process-local Hash implementation as a durable versioned identity.
    fn digest<'a>(&self, items: impl Iterator<Item = &'a ThreadItem>) -> Option<(String, u32)> {
        let mut hash = Sha256::new();
        serde_json::to_writer(
            &mut hash,
            &(self.model, self.effort, self.checkpoint, self.tools),
        )
        .ok()?;
        for fragment in self
            .instructions
            .iter()
            .filter(|f| f.retention() == InstructionRetention::Required)
        {
            serde_json::to_writer(
                &mut hash,
                &("instruction", fragment.layer(), fragment.body()),
            )
            .ok()?;
        }
        for (turn, prompt) in self.endings {
            serde_json::to_writer(&mut hash, &("ending", turn, prompt.body())).ok()?;
        }
        let mut count = 0u32;
        for item in items {
            // Durable IDs identify immutable items. Time references and bounded read
            // results can change on replay without changing the original identity.
            let rendered = match item {
                ThreadItem::UserMessage { text, .. } | ThreadItem::ToolResult { text, .. } => {
                    Some(text.as_str())
                }
                ThreadItem::Reasoning { .. }
                | ThreadItem::AgentMessage { .. }
                | ThreadItem::ToolCall { .. }
                | ThreadItem::UserContext { .. }
                | ThreadItem::UserAudioAttachment { .. }
                | ThreadItem::UserImage { .. }
                | ThreadItem::UserImageAttachment { .. }
                | ThreadItem::Plan { .. } => None,
            };
            serde_json::to_writer(
                &mut hash,
                &("item", item.turn_id(), item.item_id(), rendered),
            )
            .ok()?;
            count = count.checked_add(1)?;
        }
        Some((format!("{:x}", hash.finalize()), count))
    }
}
