use std::collections::BTreeMap;

use crate::ThreadSnapshot;
use ash_protocol::AgentTreeExecutionStatus;
use ash_protocol::AgentTreeNodeProjection;
use ash_protocol::AgentTreeProjection;
use ash_protocol::AgentTreeWaitingReason;
use ash_protocol::ModelUsageSummary;
use ash_protocol::ThreadId;
use ash_protocol::TurnStatus;
use ash_thread_store::ThreadAgentTreeFacts;

/// Derives the complete Agent observability tree from one consistent Thread read set.
pub fn project_agent_tree(threads: &[ThreadSnapshot]) -> AgentTreeProjection {
    assemble_agent_tree(threads.iter().map(thread_agent_tree_facts))
}

pub(crate) fn assemble_agent_tree(
    facts: impl IntoIterator<Item = ThreadAgentTreeFacts>,
) -> AgentTreeProjection {
    let mut by_id = BTreeMap::new();
    let mut results = BTreeMap::new();
    let mut order = Vec::new();
    for fact in facts {
        let id = fact.node.thread_id.clone();
        order.push(id.clone());
        by_id.insert(id, fact.node);
        for result in fact.delegation_results {
            results.insert(result.child_thread_id.clone(), result);
        }
    }
    let mut children = BTreeMap::<ThreadId, Vec<ThreadId>>::new();
    let mut roots = Vec::new();
    for id in &order {
        let node = &by_id[id];
        match node.parent_thread_id.as_ref() {
            Some(parent) if parent != id && by_id.contains_key(parent) => {
                children.entry(parent.clone()).or_default().push(id.clone());
            }
            _ => roots.push(id.clone()),
        }
    }
    for (id, node) in &mut by_id {
        node.result = results.remove(id);
    }
    AgentTreeProjection {
        roots: roots
            .into_iter()
            .chain(order)
            .filter_map(|id| build_node(&id, &mut by_id, &children))
            .collect(),
    }
}

fn build_node(
    thread_id: &ThreadId,
    threads: &mut BTreeMap<ThreadId, AgentTreeNodeProjection>,
    children: &BTreeMap<ThreadId, Vec<ThreadId>>,
) -> Option<AgentTreeNodeProjection> {
    let mut node = threads.remove(thread_id)?;
    node.children = children
        .get(thread_id)
        .into_iter()
        .flatten()
        .filter_map(|child| build_node(child, threads, children))
        .collect();
    Some(node)
}

pub(crate) fn thread_agent_tree_facts(thread: &ThreadSnapshot) -> ThreadAgentTreeFacts {
    let turn = thread.turns.last();
    let node = AgentTreeNodeProjection {
        thread_id: thread.thread_id.clone(),
        thread_sequence: thread.sequence,
        title: thread.title.clone(),
        origin: Some(thread.origin.clone()),
        parent_thread_id: thread.parent_thread_id.clone(),
        forked_from_id: thread.forked_from_id.clone(),
        execution_status: turn
            .map(|turn| execution_status(turn.status))
            .unwrap_or(AgentTreeExecutionStatus::Idle),
        current_turn_id: turn.map(|turn| turn.turn_id.clone()),
        waiting_reason: turn.and_then(|turn| waiting_reason(turn.status)),
        usage: turn
            .map(|turn| turn.usage.clone())
            .unwrap_or_else(ModelUsageSummary::default),
        goal: thread.goal.clone(),
        role: thread
            .agent_configuration()
            .and_then(|agent| agent.role.as_ref())
            .and_then(|role| role.definition.clone()),
        result: None,
        joins: thread.agent_joins.values().cloned().collect(),
        children: Vec::new(),
    };
    ThreadAgentTreeFacts {
        node,
        delegation_results: thread
            .received_delegation_results
            .values()
            .cloned()
            .collect(),
    }
}

fn execution_status(status: TurnStatus) -> AgentTreeExecutionStatus {
    match status {
        TurnStatus::Created => AgentTreeExecutionStatus::Queued,
        TurnStatus::Running | TurnStatus::Cancelling => AgentTreeExecutionStatus::Running,
        TurnStatus::WaitingForApproval
        | TurnStatus::WaitingForUserInput
        | TurnStatus::WaitingForCapability => AgentTreeExecutionStatus::Waiting,
        TurnStatus::Completed => AgentTreeExecutionStatus::Completed,
        TurnStatus::Failed => AgentTreeExecutionStatus::Failed,
        TurnStatus::Interrupted => AgentTreeExecutionStatus::Cancelled,
    }
}

fn waiting_reason(status: TurnStatus) -> Option<AgentTreeWaitingReason> {
    match status {
        TurnStatus::WaitingForApproval => Some(AgentTreeWaitingReason::Approval),
        TurnStatus::WaitingForUserInput => Some(AgentTreeWaitingReason::UserInput),
        TurnStatus::WaitingForCapability => Some(AgentTreeWaitingReason::Capability),
        TurnStatus::Created
        | TurnStatus::Running
        | TurnStatus::Cancelling
        | TurnStatus::Completed
        | TurnStatus::Failed
        | TurnStatus::Interrupted => None,
    }
}
