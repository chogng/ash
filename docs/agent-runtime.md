# Agent Runtime

## Execution lifecycle

A Turn occupies its Thread from acceptance until completion, failure or
interruption. Waiting for a reply keeps the Turn active. The diagram follows
a local model-driven Turn. Interruption can occur at any active step.
[Core](core.md#atomic-commits-and-replay) defines how state changes become visible.

```mermaid
flowchart TD
    Submit[Submit command] --> Replay{Known command?}
    Replay -->|Yes| Prior[Check recorded result]
    Replay -->|No| Admit[Commit acceptance, input and start]
    Admit --> Dispatch[Publish updates and dispatch]
    Dispatch -->|Rejected| Fail[Failed]
    Dispatch -->|Accepted| Work{Next step}
    Work -->|Pending calls| Tool[Check policy and run tools]
    Work -->|No pending calls| Model[Build request and call model]
    Work -.->|Interrupt| Stop[Interrupted]
    Model --> Decision{Commit response decision}
    Decision -->|Continue or Superseded| Work
    Decision -->|ExecuteTools| Tool
    Decision -->|Complete| Done[Completed]
    Decision -->|Fail| Fail
    Tool -->|Interaction required| Wait[Wait for interaction]
    Wait -->|Resolved| Work
    Tool -->|Results committed| Work
```

[Runtime](../crates/core/src/runtime.rs) checks a submitted command against its
receipt before dispatch. A matching retry reuses the original Turn. A conflicting
payload fails. A retry after failure or interruption reports the unsuccessful
outcome without starting another execution. A receipt identifies accepted work.
The terminal event reports its outcome.

[Turn kind](../crates/protocol/src/turn/execution_kind.rs) determines the path.
`Coding` and `Review` use the model loop. `Shell` and `Tool` drain their bound
calls and can complete without an assistant message. `Advisor` runs a consultation.
`ContextCompaction` follows the [manual compaction path](core-context.md#manual-compaction).

## Scheduling and concurrency

The local executor binds the model and policy services for the admitted
[Turn inputs](core.md#turn-inputs). Wakeups reuse those services while the
Turn remains loaded. Each active Thread has a bounded [mailbox](../crates/core/src/thread_controller/mailbox.rs).
A Tokio task processes the queue in order. Different
Threads can make progress concurrently. Model and tool I/O run outside the
Thread mutation permit, so steering and interruption can still commit.

Each queued operation identifies the loaded Thread instance and the Turn.
A newer wakeup can replace pending work for the same Turn while preserving the
running operation and its cancellation token. A full or closed queue rejects
the new submission and preserves the previous registration. Idle eviction
retires the queue and its loaded instance. Stale work cannot acquire resources
for a replacement instance. [Mailbox tests](../crates/core/src/thread_controller/mailbox_tests.rs)
cover admission, ordering, wakeups and eviction.

## Turn loop

[TurnExecutor](../crates/core/src/turn/executor.rs) first checks cancellation
and drains outstanding tool calls. Each model step reads the latest committed
snapshot, prepares a [bounded request](core-context.md#token-budget-and-measurement) and streams
provisional updates. Core records the returned invocation's usage before checking
cancellation, empty output or newer input. Discarding a reply preserves that record.

After any [request retries](#model-retries-and-continuation-limits), the first
matching row determines the proposed action. The executor checks the tools
offered for this invocation and the [stop reason and message phases](../crates/protocol/README.md#message-phases-and-loop-decisions).
The last nonblank text or refusal supplies the phase. An unlabeled message
never inherits an earlier phase.

| Response                                                                                 | Action               | Reason                                      |
| ---------------------------------------------------------------------------------------- | -------------------- | ------------------------------------------- |
| A tool outside the request's tool set, `ToolUse` without a call, or `Refusal` with calls | `Fail`               | `InvalidToolRequest`                        |
| `MaxOutputTokens`, even with calls                                                       | `Fail`               | `TruncatedOutput`                           |
| Unknown stop reason                                                                      | `Fail`               | `UnknownStopReason`                         |
| `Refusal` with a reply                                                                   | `Complete`           | `Refusal`                                   |
| `Completed` or `ToolUse` with valid calls, even alongside `final_answer`                 | `ExecuteTools`       | `ToolRequests`                              |
| `Completed` without calls, ending in `commentary` or `partial_answer`                    | `Continue` or `Fail` | `NonterminalMessage` or `ContinuationLimit` |
| `Completed` without calls, ending in `final_answer`                                      | `Complete`           | `FinalAnswer`                               |
| `Completed` without calls, phase missing or unknown                                      | `Complete`           | `CompatibleCompletion`                      |

### Model response commit

[ThreadController](../crates/core/src/thread_controller/execution.rs) checks the
proposal against the current Turn under the Thread writer lock.

1. Only a running Turn can accept the response. An accepted cancellation
   prevents a late response from completing or failing the Turn.
2. A steer committed after the request's `sourceThreadSequence` replaces the
   proposal with `Superseded` and reason `NewInput`. Core discards the stale
   reasoning, text and calls, then replans from the latest snapshot.
3. Completion requires a nonblank assistant message, no pending interaction
   and no outstanding tool call.

One batch contains `ModelResponseEvaluated`, any accepted items and the
applicable `TurnCompleted` or `TurnFailed` event. A rejected response can
retain useful text without admitting its calls. If the write fails, the
executor cannot act on the proposal or announce completion. [Loop tests](../crates/core/src/turn/loop_decision_tests.rs)
cover conflicting signals, cancellation, message identity and replay.

## Model retries and continuation limits

A retry repeats a model request before accepting its output. Each attempt
uses a fresh stream identity. These limits apply in Core after the
[provider's transport policy](models/model-provider.md#8-重试分工).

| Result                                                | Core behavior                                                                                                               |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Transient failure, including rate limits and overload | Retry up to three times. Honor `Retry-After` up to 60 seconds. Otherwise double the delay from one second with ±25% jitter. |
| Invalid response                                      | Retry once.                                                                                                                 |
| No nonblank text, tool call or refusal item           | Retry the same request once. A second empty response fails the Turn.                                                        |
| Context overflow                                      | After [overflow recovery](core-context.md#provider-overflow), replan once. A second overflow fails the Turn.                |
| Authentication failure or invalid request             | Fail without retrying.                                                                                                      |

A `Continue` decision saves the nonterminal reply and starts a new model step.
If that reply is still the latest item, the next request asks for a tool call
or final answer. Each Turn allows one such continuation. A repeat saves the text
and fails with `ContinuationLimit`. The count survives tool execution, waits,
context recovery and replay. The loop has no fixed overall step limit.

A Thread goal can limit tokens across Turns. Only reported uncached input and
output tokens count. At the limit, `BudgetLimited` prevents the next automatic
Turn. The current Turn can still commit its final answer.

## Tool execution and interactions

A streamed call can inform a preliminary review. Only committed calls can
enter the [tool scheduler](../crates/core/src/turn/tool_scheduler.rs). In Auto
mode, review can overlap publication of the committed updates. Execution and
requests for interaction wait for publication.

[Turn policy](../crates/core/src/turn_policy.rs) checks the frozen policy
revision and approval mode before authorizing an action. A revision mismatch
blocks continuation. An approval must still match the prepared action when
execution resumes. Core records `ToolExecutionStarted` before side effects.
The [tool contract](tools/tools.md#91-执行是否有可信终态) defines when a sandbox
denial permits an approved retry and how to represent an uncertain outcome.

A Turn can wait for approval, user input or a capability. Core validates the
reply against the pending request, commits the resolution and wakes the
[live waiter](../crates/core/src/thread_controller/live_interaction.rs) if one
exists. Otherwise the runtime dispatches a resume. Replaying a resolution
does not wake the Turn twice. A failed resume leaves the answer in history.

## Steering and cancellation

[Steering](../crates/core/src/thread_controller/steering.rs) adds input to
Coding and Review Turns while running or waiting for approval or user input.
The Turn keeps its original tool and Skill selection. A steer leaves in-flight
I/O running. A running tool finishes before the next model step reads the
input. The [response commit](#model-response-commit) handles a concurrent model reply.

Core saves the input, `TurnSteered` and command receipt together. After the
backend accepts delivery, Core records `TurnSteerDelivered`. A retry needs that
marker to report success. It cannot append the input again.

`InterruptTurn` targets one Turn. Core cancels a pending interaction and commits
`TurnCancelling` and `TurnInterrupted` together for a new interrupt. It releases
the live wait and signals [cooperative cancellation](../crates/async-utils/README.md)
to the mailbox, model, backoff timer and tools. The runtime also cancels that
Turn's descendants. A retried interrupt cannot cancel a later Turn's children.
Cancelling an RPC wait or closing a connection has a separate lifetime.

## Failure and recovery

A [tool error](tools/tools.md#172-错误归属) can return to the model as a result.
A policy circuit breaker interrupts the Turn with a non-retryable reason.
If start, steer or resume dispatch fails while the Turn is active, the runtime
records a failure and publishes it. If the terminal write itself fails, the
error propagates. The executor checks for a failure already committed with a
response decision before recording another one.

After [history replay](core.md#atomic-commits-and-replay),
[`recover_thread`](../crates/core/src/thread_controller.rs) commits any required
terminal events before exposing the recovered Thread. The runtime can then
schedule remaining work. The first applicable rule wins.

| Durable state                                              | Recovery                                                                                             |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Cancellation in progress                                   | Finish interruption even if calls remain.                                                            |
| History requires a restart after a retired policy or event | Cancel any pending interaction and interrupt the Turn.                                               |
| Repeated tool failures reached the limit                   | Fail with `toolRepetition` before another attempt.                                                   |
| Waiting for an interaction                                 | Keep the wait and its request identity.                                                              |
| Running with a call lacking a terminal result              | Resume scheduling in the owning Session. Check start and escalation markers before execution.        |
| Other unfinished Turn                                      | Interrupt it. A previous model request or compaction checkpoint alone cannot authorize another call. |

An unfinished Hook run is recorded as cancelled. A started tool with an unknown
outcome must not run again automatically. [Agent recovery](core-multi-agent.md#recovery-and-reconciliation)
handles outstanding delegations separately. [Runtime tests](../crates/core/src/runtime_tests.rs)
cover command retries, dispatch failures and interruption across Turns.

## Completion and notifications

[Turn status](../crates/protocol/src/turn/status.rs) has three terminal outcomes.
`Completed` means execution ended normally, including a valid refusal. `Failed`
records an execution failure. `Interrupted` records cancellation or a policy
stop. Whether the work met the user's goal requires a separate assessment.

Clients use the committed terminal event for completion notifications. Streamed
text remains provisional. On reconnect or a change of stream identity, clients
resynchronize from the snapshot and [committed updates](app-server/api.md#8-更新流).

The [stream parser](../crates/utils/stream-parser/src/lib.rs) carries UTF-8 and
tag state across chunks. Calling `finish` preserves a literal tag prefix while
keeping open hidden spans hidden. Core strips `<oai-mem-citation>` from ordinary
deltas and final text. A standalone `<proposed_plan>` marks plan text.
Only `update_plan` changes the recorded plan.

[Turn resources](../crates/core/src/thread_controller/turn_resources.rs) stay
available while execution waits. Terminal cleanup removes the Turn's scope,
closes Code Mode cells and releases tool resources. A later extension
continuation starts a separate Turn.
