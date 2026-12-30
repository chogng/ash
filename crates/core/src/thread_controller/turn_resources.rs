use super::ThreadController;
use crate::ActionPolicyService;
use crate::CoreError;
use crate::ModelService;
use crate::ThreadExecutionContext;
use crate::ToolService;
use crate::TurnExecutionTerminalState;
use crate::TurnSnapshot;
use ash_action_policy::ToolCallScope;
use ash_protocol::ModelRef;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_protocol::TurnId;
use ash_protocol::TurnKind;
use ash_turn_milestones::MilestoneWatches;
use ash_turn_milestones::TurnMilestones;
use ash_utils_critical_path::Snapshot;
use std::collections::btree_map::Entry;
use std::sync::Arc;
use std::sync::Weak;

pub(crate) struct TurnModelServices {
    pub(crate) model: Arc<dyn ModelService>,
    pub(crate) image_input: ash_protocol::CapabilitySupport,
    pub(crate) web_search: core_api::ModelWebSearch,
    pub(crate) policy: Arc<dyn ActionPolicyService>,
    pub(crate) advisor: Option<(ModelRef, Arc<dyn ModelService>)>,
}

pub(crate) enum TurnStart {
    New,
    Recovered,
}

/// One report per released turn. Recovery cannot reconstruct a monotonic start.
pub struct TurnProfile {
    pub thread_id: ThreadId,
    pub turn_id: TurnId,
    pub kind: TurnKind,
    pub terminal_state: TurnExecutionTerminalState,
    pub snapshot: Option<Snapshot>,
}

pub(super) struct TurnObservers {
    watches: Arc<MilestoneWatches>,
    report: Arc<dyn Fn(TurnProfile) + Send + Sync>,
}

pub(crate) struct TurnRuntime {
    /// Retained across tool calls and approval waits, released with the turn.
    pub(crate) answer_retries: Arc<std::sync::atomic::AtomicUsize>,
    pub(crate) tool_gate: Arc<ash_direct_tool_timing::ToolGateTiming>,
    pub(crate) models: Option<TurnModelServices>,
    pub(crate) milestones: Option<Arc<TurnMilestones>>,
}

/// Process-local resources retained while an admitted Turn is waiting or running.
pub(super) struct TurnResources {
    // Renewals belong to this live Turn, including any approval waits.
    budget_start_ms: Option<u64>,
    session_id: SessionId,
    runtime: Arc<TurnRuntime>,
    kind: TurnKind,
    report: Option<Arc<dyn Fn(TurnProfile) + Send + Sync>>,
    // Host tool services can hold the controller. Their host owns the strong reference.
    tools: Option<Weak<dyn ToolService>>,
    close_cells: Box<dyn FnOnce() + Send>,
}

impl TurnResources {
    fn finish(
        self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        terminal_state: TurnExecutionTerminalState,
    ) {
        if let Some(report) = self.report {
            report(TurnProfile {
                thread_id: thread_id.clone(),
                turn_id: turn_id.clone(),
                kind: self.kind,
                terminal_state,
                snapshot: self
                    .runtime
                    .milestones
                    .as_ref()
                    .and_then(|turn| turn.finish()),
            });
        }
        (self.close_cells)();
        if let Some(tools) = self.tools.and_then(|tools| tools.upgrade()) {
            tools.finish_turn(thread_id, turn_id);
        }
    }
}

impl ThreadController {
    /// Inspections may preview the next deadline but only a model step advances the window.
    pub(crate) fn persistent_budget_start(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        started_ms: u64,
        now_ms: u64,
        interval_seconds: Option<u32>,
        advance: bool,
    ) -> u64 {
        let mut resources = self
            .turn_resources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let entry = resources.get_mut(&(thread_id.clone(), turn_id.clone()));
        let mut preview = None;
        let renewal = entry.map_or(&mut preview, |entry| &mut entry.budget_start_ms);
        budget_window_start(renewal, started_ms, now_ms, interval_seconds, advance)
    }

    /// Connections sharing this controller share one host policy, with fresh watches per Turn.
    pub fn bind_turn_milestones(
        &self,
        watches: MilestoneWatches,
        report: impl Fn(TurnProfile) + Send + Sync + 'static,
    ) {
        self.turn_observers.get_or_init(|| TurnObservers {
            watches: Arc::new(watches),
            report: Arc::new(report),
        });
    }

    // Acquire before mutating the thread. Admission takes the resource lock first.
    pub(super) fn turn_milestones(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
    ) -> Option<Arc<TurnMilestones>> {
        self.turn_observers.get()?;
        self.turn_resources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(&(thread_id.clone(), turn_id.clone()))?
            .runtime
            .milestones
            .clone()
    }

    pub(crate) async fn enqueue_runtime_turn<F: Future<Output = ()> + Send + 'static>(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        start: TurnStart,
        freeze_models: impl AsyncFnOnce(&TurnSnapshot) -> Result<TurnModelServices, CoreError>,
        close_cells: impl FnOnce(&SessionId) -> Box<dyn FnOnce() + Send>,
        run: impl FnOnce(ThreadExecutionContext) -> F + Send + 'static,
    ) -> Result<(), CoreError> {
        let slot = self.loaded_threads.slot(thread_id)?;
        let _permit = slot.enter_mutation().await;
        self.require_execution_target(thread_id).await?;
        let incarnation = self
            .loaded_threads
            .ensure_loaded_incarnation(thread_id)
            .await?;
        let (session_id, turn) = {
            let state = slot.state()?;
            let loaded = state
                .as_ref()
                .ok_or_else(|| CoreError::NotFound(thread_id.to_string()))?;
            (
                loaded.snapshot.session_id.clone(),
                loaded.snapshot.find_turn(turn_id)?.clone(),
            )
        };
        let key = (thread_id.clone(), turn_id.clone());
        // Reuse the admitted snapshot for a wakeup. Serialize this enqueue with release.
        {
            let resources = self
                .turn_resources
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if resources.contains_key(&key) {
                return self.execution_mailboxes.enqueue_loaded(
                    thread_id,
                    turn_id,
                    incarnation,
                    run,
                );
            }
        }
        if !turn.is_active() {
            return Ok(());
        }
        // The per-thread mutation permit keeps this turn stable while account resolution
        // yields. Other threads can still finish or acquire their own resources.
        let models = match turn.kind {
            TurnKind::Tool | TurnKind::Shell => None,
            TurnKind::Coding
            | TurnKind::Review
            | TurnKind::Advisor
            | TurnKind::ContextCompaction => Some(freeze_models(&turn).await?),
        };
        let mut resources = self
            .turn_resources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let created = match resources.entry(key.clone()) {
            Entry::Occupied(_) => false,
            Entry::Vacant(entry) => {
                let kind = turn.kind;
                let observers = self.turn_observers.get();
                let milestones = match start {
                    TurnStart::New => {
                        observers.map(|host| Arc::new(host.watches.start(thread_id, turn_id, kind)))
                    }
                    TurnStart::Recovered => None,
                };
                entry.insert(TurnResources {
                    budget_start_ms: None,
                    close_cells: close_cells(&session_id),
                    session_id,
                    kind,
                    report: observers.map(|host| Arc::clone(&host.report)),
                    runtime: Arc::new(TurnRuntime {
                        answer_retries: Default::default(),
                        models,
                        milestones,
                        tool_gate: Arc::default(),
                    }),
                    tools: None,
                });
                true
            }
        };
        let result = self
            .execution_mailboxes
            .enqueue_loaded(thread_id, turn_id, incarnation, run);
        if let Err(error) = result {
            if created {
                resources.remove(&key);
            }
            return Err(error);
        }
        Ok(())
    }

    pub(crate) fn scope_turn_execution(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        tools: &Arc<dyn ToolService>,
        execution: &ThreadExecutionContext,
    ) -> Option<(Arc<TurnRuntime>, Arc<dyn ToolService>)> {
        let mut resources = self
            .turn_resources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        // A superseded mailbox entry must not acquire resources or recreate a released scope.
        execution.check_current().ok()?;
        let resources = resources.get_mut(&(thread_id.clone(), turn_id.clone()))?;
        let owner = resources
            .tools
            .as_ref()
            .and_then(Weak::upgrade)
            .unwrap_or_else(|| {
                resources.tools = Some(Arc::downgrade(tools));
                Arc::clone(tools)
            });
        let tools = owner.scoped_to_turn(thread_id, turn_id).unwrap_or(owner);
        Some((Arc::clone(&resources.runtime), tools))
    }

    /// Read the frozen model capability even for nested or resumed tool calls.
    pub(crate) fn turn_image_input(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
    ) -> ash_protocol::CapabilitySupport {
        self.turn_resources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(&(thread_id.clone(), turn_id.clone()))
            .and_then(|turn| turn.runtime.models.as_ref())
            .map_or(ash_protocol::CapabilitySupport::Unknown, |models| {
                models.image_input
            })
    }

    /// The same immutable search backend is used at review, authorization and dispatch.
    pub fn turn_web_search_backend(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
    ) -> Option<Arc<dyn core_api::WebSearchBackend>> {
        let resources = self.turn_resources.lock().ok()?;
        let turn = resources.get(&(thread_id.clone(), turn_id.clone()))?;
        match &turn.runtime.models.as_ref()?.web_search {
            core_api::ModelWebSearch::Backend(backend) => Some(Arc::clone(backend)),
            core_api::ModelWebSearch::Hosted | core_api::ModelWebSearch::Unavailable => None,
        }
    }

    pub(crate) fn turn_advisor_model(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        model: &ModelRef,
    ) -> Option<Arc<dyn ModelService>> {
        let resources = self.turn_resources.lock().ok()?;
        let services = resources
            .get(&(thread_id.clone(), turn_id.clone()))?
            .runtime
            .models
            .as_ref()?;
        let (selected, service) = services.advisor.as_ref()?;
        (selected == model).then(|| Arc::clone(service))
    }

    pub(super) fn finish_tool_call(&self, scope: &ToolCallScope) {
        let tools = self
            .turn_resources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(&(scope.thread_id.clone(), scope.turn_id.clone()))
            .and_then(|resources| resources.tools.as_ref())
            .and_then(Weak::upgrade);
        if let Some(tools) = tools {
            tools.finish_call(scope);
        }
    }

    pub(crate) fn finish_turn_execution(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        state: TurnExecutionTerminalState,
    ) {
        let resources = {
            let mut resources = self
                .turn_resources
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            self.execution_mailboxes.cancel(thread_id, turn_id);
            resources.remove(&(thread_id.clone(), turn_id.clone()))
        };
        if let Some(resources) = resources {
            resources.finish(thread_id, turn_id, state);
        }
    }

    pub(super) fn release_turn_resources(&self, thread_id: &ThreadId, turn_id: &TurnId) {
        let resources = self
            .turn_resources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&(thread_id.clone(), turn_id.clone()));
        if let Some(resources) = resources {
            resources.finish(thread_id, turn_id, TurnExecutionTerminalState::Failed);
        }
    }

    pub(crate) fn release_failed_execution(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        execution: &ThreadExecutionContext,
    ) {
        let resources = {
            let mut resources = self
                .turn_resources
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            // A wakeup admitted before this operation failed still owns the frozen services.
            if !execution.is_latest() {
                return;
            }
            resources.remove(&(thread_id.clone(), turn_id.clone()))
        };
        if let Some(resources) = resources {
            resources.finish(thread_id, turn_id, TurnExecutionTerminalState::Failed);
        }
    }

    pub(crate) fn finish_session_turns(&self, session_id: &SessionId) {
        let finished = {
            let mut resources = self
                .turn_resources
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            resources
                .extract_if(.., |(thread_id, turn_id), resources| {
                    if &resources.session_id != session_id {
                        return false;
                    }
                    self.execution_mailboxes.cancel(thread_id, turn_id);
                    true
                })
                .collect::<Vec<_>>()
        };
        for ((thread_id, turn_id), resources) in finished {
            resources.finish(
                &thread_id,
                &turn_id,
                TurnExecutionTerminalState::Interrupted,
            );
        }
    }
}

/// The first model step after a long sleep starts one new window from that step's clock.
fn budget_window_start(
    renewal: &mut Option<u64>,
    started_ms: u64,
    now_ms: u64,
    interval_seconds: Option<u32>,
    advance: bool,
) -> u64 {
    let Some(seconds) = interval_seconds.filter(|interval| *interval > 0) else {
        return started_ms;
    };
    let anchor = renewal.unwrap_or(started_ms);
    if now_ms.saturating_sub(anchor) < u64::from(seconds) * 1000 {
        return anchor;
    }
    if advance {
        *renewal = Some(now_ms);
    }
    now_ms
}

#[cfg(test)]
#[path = "turn_resources_tests.rs"]
mod tests;
