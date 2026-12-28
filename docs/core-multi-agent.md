# Agent Delegation

A delegation assigns work from one parent Turn to a child Thread in the
same Session. The parent records the assignment and receives a result.
The child runs its own Turns. The parent can wait for several children,
send a follow-up or cancel a subtree without taking ownership of the
children's transcripts.

## Delegation and execution trees

The [coordinator](../crates/core/src/multi_agent/coordinator.rs) reads
[Thread state](core.md#state-ownership) and coordinates separate writes
to each affected Thread. The [tree projection](../crates/core/src/multi_agent/projection.rs)
derives relationships and progress from those records.

| Operation | Relationship                                   | Starting history                    |
| --------- | ---------------------------------------------- | ----------------------------------- |
| Create    | Independent root                               | New history                         |
| Fork      | Branch of the same Agent                       | History up to the selected boundary |
| Spawn     | Child bound to a parent Turn by `DelegationId` | History allowed by the context seed |

A child normally has a new Agent identity. A caller can also select an
existing `AgentId`, including one used in another Session. The child still
gets a separate `ThreadId`. Reusing an identity grants no access to other
Threads, inboxes or approvals. The [identity contract](protocol.md#2-身份)
distinguishes history origin from execution parentage.

[Agent definitions](agents.md) determine which roles may launch.
[Teams](teams.md) retain membership across tasks. The [`/team` workflow](workflows.md#team-workflow)
uses delegations for one assignment. Decisions about task scope, review and
acceptance stay with the caller.

## Creating a child Agent

For a new delegation, the coordinator checks the task, base instructions,
optional role and requested Agent identity. The title can use up to 256
bytes, task instructions up to 256 KiB and role instructions up to 64 KiB.
The parent must belong to the requested Session. Its Turn must be `Created`
or `Running` with the requested policy revision.

A per-Session gate serializes the capacity check and reservation. The
coordinator resolves the selected sources and fixes the parent sequence,
task, Agent configuration, inheritance mode and policy ceiling in an
immutable, digest-protected [context seed](../crates/protocol/src/multi_agent.rs).
The parent commits `DelegationRequested` with that seed before the gate
opens for another spawn.

```mermaid
sequenceDiagram
    participant P as Parent Thread
    participant M as Coordinator
    participant C as Child Thread
    M->>P: Commit DelegationRequested with seed
    Note over M: Release the Session spawn gate
    M->>C: Commit ThreadCreated and AgentContextSeedCommitted
    Note over C: Include HistoryPrefixBound in the same batch for Full
    M->>P: Commit DelegationStarted with child ID
    M->>C: Submit the initial Turn with its stable command ID
    C-->>M: Return the new or replayed Turn receipt
```

The [controller](../crates/core/src/thread_controller/agent.rs) provisions
the worktree binding with `ThreadOrigin::AgentSpawn`. The child inherits
the parent's Session access and execution target. Its creation batch makes
the Thread and seed visible together. Each later step has its own
[commit boundary](core.md#atomic-commits-and-replay).

The initial Coding Turn takes the task instructions as input. A role model
overrides the parent model. The child uses the recorded base instructions,
delegated execution approach, parent compaction policy, approval mode, tool
mode and tool profile within its capability limits. The parent's Advisor
does not carry over. Older seeds without base instructions require the
recorded parent Turn instructions.

The delegation ID determines both the child Thread ID and initial command
ID. A repeated request must match the recorded parent and Turn, Agent,
task, role, base instructions, inheritance, capabilities and policy. A
mismatch returns `CommandConflict`. A match verifies the seed and finishes
the remaining steps. Replaying the initial Turn skips `SubagentStart`.

## Context inheritance

The seed fixes the source boundary at spawn. A later edit to a source
Thread cannot change an assignment already recorded by the parent.
[`spawn_agent`](../crates/ext/agent/src/tool.rs) defaults to `Fresh` and
requires at least one source for `Selected`.

| Mode                                    | What the child receives                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------------------------ |
| `Fresh`                                 | The assignment and Agent configuration without inherited history                           |
| `Selected`                              | Specified Items or checkpoint summaries from Threads in the same Session                   |
| `ForkedPrefix` with `Full`              | An immutable shared prefix of the parent's original events through the recorded sequence   |
| `ForkedPrefix` with `LastTurns`         | Materialized Items from the requested number of most recent parent Turns                   |
| `ForkedPrefix` with `CheckpointAndTail` | The latest checkpoint summary and subsequent Items, or all Items if there is no checkpoint |

Each `Selected` reference identifies a source Thread, its current sequence
and an Item or checkpoint ID. Duplicate, missing, stale and cross-Session
references fail before reservation. `LastTurns` requires a positive count.
Each materialized entry retains its source and content digest. The encoded
list has a 2 MiB limit.

New `Full` delegations leave the materialized list empty. The controller
binds the [shared history](protocol.md#6-消息恢复点与共享历史) to the child.
Unfinished parent work ends at the inherited boundary in the child's view.
The parent retains control of its live execution. The child cannot resume a
parent tool call or use an old approval.

[Model context](core-context.md#history-selection-and-isolation) describes how
the selected material, role and incoming messages appear in a request.
Every child plans and compacts its own history.

## Capability and resource limits

A child has separate lists of tools it may use and tools it may delegate.
Both must fit the parent Turn's tool profile where present. If the parent
has an Agent configuration, both lists must also fit its `delegation_tools`.
A Skill must match the parent's allowed identity and content digest. Later
child Turns cannot expand the recorded ceiling.

[Tool filtering](../crates/core/src/multi_agent/context.rs) keeps the `exec`
and `wait` controls for Code Mode when the child has a nonempty tool scope.
Nested calls remain subject to that scope and to the ordinary
[authorization checks](agent-runtime.md#tool-execution-and-interactions).

The default [tree limits](../crates/core/src/multi_agent/budget.rs) allow a
depth of four, four live children per parent and sixteen descendants per
root. A recorded request reserves capacity even before child creation.
The child replaces that reservation when created. Once all its Turns end,
the child releases a live slot and still counts toward total descendants.
These limits are independent of each Thread's [token budget](core-context.md#token-budget-and-measurement).

## Message delivery

A direct message stays within one Session. If either endpoint is a delegated
child, the message must name the exact delegation connecting the two Threads.
The route works in both directions. Siblings cannot use each other's
delegation IDs. The [shared discussion board](../crates/docs/extensions.md#agent-共享讨论板)
provides a separate channel for group discussion.

1. The sender commits `AgentMessageSent` with a stable message ID, destination,
   provenance and payload. Instruction text must be nonempty and at most
   256 KiB.
2. The receiver commits `AgentMessageReceived` once for that message.
   A retry can complete delivery after a stop between the two commits.
3. Reusing an ID with different content, provenance or routing fails. A
   parent can replay an earlier delivery after the child finishes. It cannot
   send a new instruction to that completed delegation.

Delivery proves that the receiver recorded the message. It neither creates
a user Turn nor proves that the model read or acted on the message.

## Results and joins

Once all child Turns are terminal, the child can commit one
`DelegationResultProduced`. The result binds the delegation and child to
a status, a nonempty summary of up to 256 KiB, artifact references, a
source sequence range and a digest. A later attempt with different status,
summary or artifacts conflicts with that record.

The coordinator sends the result under a stable message ID derived from the
delegation. After the parent records the message, it commits
`DelegationResultReceived` and reevaluates waiting joins. The parent gets
the result and its references. The full transcript stays with the child.

### Waiting for results

`AgentJoinRequested` freezes an ordered set of unique delegations known to
the parent. The set must contain at least one target. Unless the policy or
caller specifies targets, the join includes every delegation then known to
the parent. Spawning another child later cannot extend the wait.

| Policy     | Receipts required                                                                         |
| ---------- | ----------------------------------------------------------------------------------------- |
| `All`      | Every target                                                                              |
| `Any`      | One target                                                                                |
| `Quorum`   | The requested count, from one through the target count                                    |
| `Explicit` | Every delegation listed in the policy. A separate selection must match that list exactly. |

The [reducer](../crates/core/src/thread_reducer.rs) counts terminal receipts
of every status. If several qualify at evaluation time, it takes the
required number in frozen target order. `AgentJoinSatisfied` records those
IDs in `satisfied_by` so replay returns the same results.

For example, a quorum of two over A, B and C can be satisfied by a failure
from A and a completion from C. B keeps running. The caller must inspect
both statuses before deciding whether the assignment succeeded.

The [`wait_agent` tool](agent-tools-spec.md#wait_agent) exposes `All`, `Any`
and `Quorum`. A timeout returns the waiting join and leaves the children
running. A child waiting for approval or user input can cause an early
`needs_input` response. Neither condition satisfies a join.

## Cancellation and failure propagation

Interrupting a parent Turn targets only delegations created by that Turn
and their descendants. Cancelling one delegation leaves its parent and
siblings running. The coordinator records each step so cancellation can resume
after a restart.

1. If the parent has received a result, it returns that result. Otherwise
   it commits `DelegationCancellationRequested`. An undelivered result
   already produced by the child takes precedence over cancellation.
2. The child records `AgentCancellationReceived`. The coordinator recursively
   cancels live descendants, then interrupts remaining child Turns using
   stable command IDs.
3. The child returns a `Cancelled` result through normal delivery.

When reconciling a terminal child without a result, the coordinator uses
the last Turn. Completion maps to `Completed` and failure to `Failed`.
An interruption caused by a policy stop maps to `PolicyDenied`. Other
interruptions map to `Cancelled`. The policy stop or failure message takes
priority over the last nonempty answer from that Turn. If none exists,
the summary reports the absence of an answer. A reply from an earlier
Turn cannot stand in for the final outcome.

## Recovery and reconciliation

`recover_session` reads the Session's committed Threads. It verifies seeds
and finishes recorded spawns before reconciling messages, terminal children,
pending cancellations and waiting joins. A digest mismatch fails recovery.
The coordinator never needs to reconstruct the assignment from current
preferences or rerun a child to learn a result already on disk.

| Last durable fact                            | Work left after restart                                                                 |
| -------------------------------------------- | --------------------------------------------------------------------------------------- |
| Parent requested the delegation              | Create or reuse the matching child, record its ID and submit or replay its initial Turn |
| Sender recorded a message                    | Apply the matching receiver receipt if missing                                          |
| Child ended without producing a result       | Derive the outcome from its last Turn                                                   |
| Child produced a result                      | Finish delivery and record the parent result if missing                                 |
| Parent requested cancellation                | Finish the subtree cancellation or deliver the existing result                          |
| Parent has enough results for a waiting join | Record the satisfying delegation IDs                                                    |

The [runtime](../crates/core/src/runtime.rs) dispatches a recovered initial
Turn only when it is still running and has no resumable tool continuation.
[Startup recovery](agent-runtime.md#failure-and-recovery) handles pending
tool work separately. The [coordinator tests](../crates/core/src/multi_agent/coordinator_tests.rs)
exercise interrupted spawns, duplicate delivery, concurrent reservations,
terminal failures, cancellation and replay.
