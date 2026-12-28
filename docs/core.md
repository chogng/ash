# Ash Core

`ash-core` owns Thread state and coordinates work that changes it. The
[Agent Runtime](agent-runtime.md) describes how a Turn runs. The
[Rust architecture](rust-architecture.md#4-core-integration) describes how the
host connects Core to the rest of the backend.

## State ownership

A Thread is the unit of ordering, mutation and recovery. Each Thread has its
own event stream, sequence and logical writer. A Session groups Threads by
their explicit `session_id`. Core builds the Session view and Agent tree from
the same Thread reads. Membership and lineage need no separate Session log.

A branch can share history with a Thread in another Session. Core reads
`parent_thread_id` for tree topology and `forked_from_id` for history origin.
The [identity contract](protocol.md#2-身份) defines these relationships.
[Delegation](core-multi-agent.md) gives each child its own Thread. Messages,
waits and results enter the histories of the affected Threads.

## Components

| Component                                                                | Responsibility                                                                                                                      |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| [`Runtime`](../crates/core/src/runtime.rs)                               | Serves operations over the shared controller and the host's selected execution backend. Owns dispatch and command replay decisions. |
| [`ThreadController`](../crates/core/src/thread_controller.rs)            | Validates mutations, commits events and supplies current or restored snapshots.                                                     |
| [Thread reducer](../crates/core/src/thread_reducer.rs)                   | Applies one stored event to a projection, checking sequence and state transitions without I/O.                                      |
| [`TurnExecutor`](../crates/core/src/turn/executor.rs)                    | Drives model and tool work. Submits proposed changes through the controller.                                                        |
| [`MultiAgentCoordinator`](../crates/core/src/multi_agent/coordinator.rs) | Coordinates delegation, delivery, joins and cancellation across Threads.                                                            |
| [Context components](core-context.md)                                    | Select history, budget model input and prepare compaction checkpoints.                                                              |

## Atomic commits and replay

A [loaded Thread](../crates/core/src/thread_controller/loaded_thread.rs) holds
a replaceable projection. Readers can continue using its last committed
snapshot while a write is in progress.

1. The controller enters the Thread's mutation gate, acquires the configured
   writer lease and loads the snapshot if needed.
2. For a command, it checks the [command identity](protocol.md#3-commandevent-与-update),
   sequence expectation and current state. A matching receipt allows replay
   without another mutation.
3. The controller builds a batch and runs the reducer against a private
   candidate snapshot. A command receipt travels with its designated event
   in that batch.
4. The store appends the whole batch atomically at the expected sequence.
   A rejected append leaves the candidate invisible.
5. The controller installs the committed projection and wakes readers.
   Subscribers can now consume the committed updates.

Recovery applies the same reducer to stored events, including any bound
[history prefix](protocol.md#6-消息恢复点与共享历史). Restoring the projection
reconstructs receipts and pending work without executing side effects.
[Startup recovery](agent-runtime.md#failure-and-recovery) then resolves
unfinished work before publishing the restored Thread.

Changes to a durable transition need tests for rejected writes, replay and
restart at the commit boundary. The [controller tests](../crates/core/src/thread_controller_tests.rs)
and [reducer tests](../crates/core/src/thread_reducer_tests.rs) exercise these
paths. Shared event changes also follow the [protocol checks](protocol.md#7-修改检查).

## Turn inputs

A Thread supplies the execution target and defaults. The host resolves the
[environment, working directory and grants](environment-access.md). Listing a
directory tells the model where it can look. Access still depends on the grant
for the requested operation.

`TurnAccepted` records the choices needed to interpret that Turn, including its
kind, model selection, instructions, approval mode, policy revision, tool
profile and selected Skills where applicable. A later preference change cannot
rewrite those facts. The [context assembler](core-context.md#request-assembly)
combines them with the inputs available for each invocation.

## Host contracts

[AgentRuntime](../crates/core-api/src/runtime.rs) exposes complete operations.
Callers use [read views](../crates/core-api/src/view.rs) and receipts. The
controller retains private snapshots, command history and delivery markers.
Product navigation, editor workspaces and queue policy belong to the host.

Core keeps [`ToolService`](../crates/core/src/services.rs), execution facts
and restricted authorization constructors together. [TurnActionPolicy](../crates/core/src/turn_policy.rs)
combines host policy, isolated Code Mode controls and optional automatic
review. [Approval binding](../crates/core/src/approval_request.rs) connects
a decision to the action reviewed. A [user Hook](../crates/hooks/src/policy.rs)
uses the revision for its action source. An ordinary Turn checks the combined
revision at [authorization](agent-runtime.md#tool-execution-and-interactions).

Optional [diagnostics](../crates/rollout-trace/docs/trace.md) can observe
model attempts, Hook runs and committed usage receipts. A recording failure
leaves the business outcome unchanged. A required execution observer, such as
Changes capture, can block execution when it cannot prepare.
