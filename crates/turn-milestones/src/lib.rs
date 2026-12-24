//! Host-selected, process-local observations of one Turn. Matching borrows the
//! source data. Only an accepted publication or dispatch spends its watch.

use ash_direct_tool_timing::DirectToolTimings;
pub use ash_direct_tool_timing::ToolTimingGuard;
use ash_protocol::ItemId;
use ash_protocol::StreamInstanceId;
use ash_protocol::ThreadId;
use ash_protocol::ToolCallBinding;
use ash_protocol::ToolCallCaller;
use ash_protocol::ToolCallId;
use ash_protocol::ToolName;
use ash_protocol::ToolSourceProvenance;
use ash_protocol::TurnId;
use ash_protocol::TurnKind;
use ash_utils_critical_path::CriticalPath;
use ash_utils_critical_path::Snapshot;
use ash_utils_critical_path::Work;
use ash_utils_critical_path::WorkGuard;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::time::Instant;

/// A visible delta or the complete message, with the same canonical item ID.
#[derive(Clone, Copy)]
pub struct AssistantTextCandidate<'a> {
    pub text: &'a str,
    pub item_id: &'a ItemId,
    pub stream_id: Option<&'a StreamInstanceId>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum MilestoneSource {
    AssistantText {
        item_id: ItemId,
        stream_id: Option<StreamInstanceId>,
    },
    DirectToolStart {
        call_id: ToolCallId,
        name: ToolName,
    },
}

/// An owned snapshot that retains neither message text nor tool arguments.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MilestoneObservation {
    pub thread_id: ThreadId,
    pub turn_id: TurnId,
    pub source: MilestoneSource,
    pub snapshot: Snapshot,
}

type TextPredicate = dyn Fn(AssistantTextCandidate<'_>) -> bool + Send + Sync;
type ToolPredicate = dyn Fn(&ToolName, &[ToolSourceProvenance]) -> bool + Send + Sync;

/// Reusable host policy. Predicates may race and should be side-effect free.
/// The observer runs synchronously after a successful claim, outside Core locks.
pub struct MilestoneWatches {
    assistant_text: Option<Box<TextPredicate>>,
    direct_tool_start: Option<Box<ToolPredicate>>,
    observer: Box<dyn Fn(MilestoneObservation) + Send + Sync>,
}

impl MilestoneWatches {
    pub fn new(observer: impl Fn(MilestoneObservation) + Send + Sync + 'static) -> Self {
        Self {
            observer: Box::new(observer),
            assistant_text: None,
            direct_tool_start: None,
        }
    }

    pub fn with_assistant_text(
        mut self,
        predicate: impl Fn(AssistantTextCandidate<'_>) -> bool + Send + Sync + 'static,
    ) -> Self {
        self.assistant_text = Some(Box::new(predicate));
        self
    }

    /// Selects a tool by its resolved name and immutable source chain.
    pub fn with_direct_tool_start(
        mut self,
        predicate: impl Fn(&ToolName, &[ToolSourceProvenance]) -> bool + Send + Sync + 'static,
    ) -> Self {
        self.direct_tool_start = Some(Box::new(predicate));
        self
    }

    /// Bind once at admission and retain this instance across retries and approval waits.
    pub fn start(
        self: &Arc<Self>,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        kind: TurnKind,
    ) -> TurnMilestones {
        let watch = matches!(kind, TurnKind::Coding | TurnKind::Review);
        let path = CriticalPath::new(Instant::now());
        TurnMilestones {
            watches: Arc::clone(self),
            tools: Arc::new(DirectToolTimings::new(path.clone())),
            path,
            thread_id: thread_id.clone(),
            turn_id: turn_id.clone(),
            text_pending: AtomicBool::new(watch),
            tool_pending: AtomicBool::new(watch),
            interaction: Mutex::new(None),
        }
    }
}

pub struct TurnMilestones {
    watches: Arc<MilestoneWatches>,
    path: CriticalPath,
    thread_id: ThreadId,
    turn_id: TurnId,
    text_pending: AtomicBool,
    tool_pending: AtomicBool,
    tools: Arc<DirectToolTimings>,
    interaction: Mutex<Option<Interaction>>,
}

struct Interaction {
    // End the interval before releasing the last owner of its branch.
    wait: WorkGuard,
    _owner: Option<Arc<ToolTimingGuard>>,
}

impl TurnMilestones {
    pub fn path(&self) -> &CriticalPath {
        &self.path
    }

    pub fn start_direct_call(&self) -> Arc<ToolTimingGuard> {
        self.tools.start_direct_call()
    }

    /// The durable turn has at most one pending interaction. Its guard can outlive
    /// a worker and is released by the committing resolver, before waking execution.
    pub fn interaction_started(
        &self,
        branch: Option<&CriticalPath>,
        request: &ash_protocol::AgentRequest,
    ) {
        let work = match request {
            ash_protocol::AgentRequest::DynamicTool { .. } => Work::Tools,
            ash_protocol::AgentRequest::Approval { .. }
            | ash_protocol::AgentRequest::Permissions { .. }
            | ash_protocol::AgentRequest::UserInput { .. }
            | ash_protocol::AgentRequest::ToolResultReview { .. } => Work::UserWait,
        };
        let path = branch.unwrap_or(&self.path);
        *self.interaction() = Some(Interaction {
            wait: path.measure(work),
            _owner: self.tools.owner(path),
        });
    }

    fn interaction(&self) -> std::sync::MutexGuard<'_, Option<Interaction>> {
        self.interaction
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn interaction_ended(&self) {
        self.interaction().take();
    }

    /// Seal before releasing tools. A late stream event cannot publish a new prefix.
    pub fn finish(&self) -> Option<Snapshot> {
        let pending = self.interaction().take();
        self.tools
            .finish(pending.as_ref().map(|interaction| &interaction.wait))
    }

    pub fn match_assistant_text(
        &self,
        candidate: AssistantTextCandidate<'_>,
    ) -> Option<MatchedMilestone<'_>> {
        let matches = self.watches.assistant_text.as_ref()?;
        if candidate.text.is_empty()
            || !self.text_pending.load(Ordering::Relaxed)
            || !matches(candidate)
        {
            return None;
        }
        Some(MatchedMilestone {
            turn: self,
            pending: &self.text_pending,
            source: MilestoneSource::AssistantText {
                item_id: candidate.item_id.clone(),
                stream_id: candidate.stream_id.cloned(),
            },
        })
    }

    pub fn match_direct_tool_start(
        &self,
        call_id: &ToolCallId,
        name: &ToolName,
        binding: &ToolCallBinding,
    ) -> Option<MatchedMilestone<'_>> {
        let matches = self.watches.direct_tool_start.as_ref()?;
        if !self.tool_pending.load(Ordering::Relaxed)
            || binding.caller != ToolCallCaller::Direct
            || !matches(name, &binding.source_chain)
        {
            return None;
        }
        Some(MatchedMilestone {
            turn: self,
            pending: &self.tool_pending,
            source: MilestoneSource::DirectToolStart {
                call_id: call_id.clone(),
                name: name.clone(),
            },
        })
    }
}

/// A match can be dropped if the response is superseded or the operation is cancelled.
#[must_use]
pub struct MatchedMilestone<'a> {
    turn: &'a TurnMilestones,
    pending: &'a AtomicBool,
    source: MilestoneSource,
}

impl MatchedMilestone<'_> {
    pub fn record(self) {
        let turn = self.turn;
        self.publish(|| turn.path.snapshot());
    }

    pub fn record_direct(self, call: &ToolTimingGuard) {
        self.publish(|| call.snapshot());
    }

    fn publish(self, snapshot: impl FnOnce() -> Option<Snapshot>) {
        // The latch elects a single publisher. No data is shared through it.
        if self.pending.swap(false, Ordering::Relaxed)
            && let Some(snapshot) = snapshot()
        {
            (self.turn.watches.observer)(MilestoneObservation {
                thread_id: self.turn.thread_id.clone(),
                turn_id: self.turn.turn_id.clone(),
                source: self.source,
                snapshot,
            });
        }
    }
}

#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;
