# Model Context

Core prepares a new input for each model invocation. A long Turn may use
several different windows over the same Thread history. A checkpoint can
replace earlier Items in a request while the original Items remain available
for replay, inspection and branching.

## Context preparation

The [controller](../crates/core/src/thread_controller/context.rs) combines the
committed Thread snapshot, [accepted Turn inputs](core.md#turn-inputs) and
sources available for this invocation. The [ContextManager](../crates/core/src/context_manager.rs)
for the loaded Thread rejects a sequence older than the last one it prepared.
It delegates selection to the deterministic [planner](../crates/core/src/context/planner.rs).

```mermaid
flowchart TD
    A[Thread snapshot and Turn inputs] --> B[Collect current sources and limits]
    B --> C{Prepare context}
    C -->|Ready| D[Assemble the planned request]
    D --> E{Preflight if supported and needed}
    E -->|Fits or skipped| F[Invoke model]
    E -->|Correctable underestimate| G[Reduce available capacity]
    G --> B
    C -->|NeedsCompaction| H[Generate and verify a checkpoint]
    H -->|Commit succeeded| A
    C -->|Invalid or cannot fit| I[Return a context error]
    E -->|Cannot adjust| I
```

A ready [plan](../crates/core/src/context/plan.rs) fixes the selected Items,
checkpoint, instructions, tool definitions, evidence and budget report.
The [invocation snapshot](../crates/core/src/context/invocation.rs) binds the
plan to the model. The [executor](../crates/core/src/turn/executor.rs) performs
I/O and checks whether the [response can still commit](agent-runtime.md#model-response-commit).

## Input sources and instruction precedence

Three decisions govern a fragment. Its source determines authority and scope,
its placement determines where it appears, and its retention determines what
happens under budget pressure. A required fragment can still contain
untrusted data.

Core reads the [base instructions](../crates/prompts/docs/agent-instructions.md#组合契约)
recorded for the Turn. Missing instructions block execution. A Review Turn
uses the reviewer instructions and skips [active Goal input](../crates/ext/goal/src/lib.rs).
The host supplies current permission facts with the policy revision.

The [instruction priority rules](../crates/core/src/context/instructions.rs)
apply within the system and product safety rules and the granted tool permissions.

- The current user's explicit request takes precedence over persistent
  instructions. Personal instructions take precedence over directory rules.
- Directory instructions apply within their declared roots. Nested rules and
  `ASH.md` can refine a convention while preserving explicit parent constraints.
  A blocking conflict at the same scope requires clarification. Filename order
  gives neither file priority.
- Selecting, reading or placing a file later in a request cannot raise its
  authority. A recorded read proves availability. Tool authorization and
  write preconditions still apply at execution.

The host refreshes [authorized instruction files](../crates/instructions/README.md)
for each invocation. It uses [successful reads](../crates/core/src/tool_execution_facts.rs)
by `read_file` and `read_instruction` in this Turn to resolve additional
rules. Each file keeps its source identity, body digest, scope, root and
activation reason. Two files with identical text remain distinct.
Historical copies and attachments cannot reactivate a removed rule.

[Skills](skills.md) supply procedures within those rules. The executor
records a Skill load only when the plan includes a Skill fragment matching
the identity and digest recorded for the Turn.

The host also determines which sources may contribute automatically. Chat
defaults to personal sources. Code can include workspace instructions, Skills,
environment and [memory](app-server/api.md#memory) for the execution target.
Explicitly attached context travels with the user's input. The assembler
escapes its contents and labels it as untrusted data.

[Extensions](../crates/docs/extensions.md) contribute [fragments](../crates/context-fragments/src/lib.rs)
with source, placement and retention metadata. When the Turn has a query,
the executor collects evidence for the first query from extensions, then
from host sources sorted by name. Replanning refreshes the
sources so a revoked result drops out. Cancellation or a source error stops
collection. The planner budgets the conversation before selecting evidence.
The request labels escaped evidence as untrusted data.

## History selection and isolation

The planner starts with the latest verified checkpoint and excludes the
Items it references. It keeps all current Turn user text, attached context,
images and audio visible, even when a checkpoint covers their original
positions. The remaining Items stay in Thread order.

A [Side Chat](protocol.md#6-消息恢复点与共享历史) treats the bound source history
as reference material. Core marks the boundary before the first local Item
and identifies reference Turns and summaries during compaction. Earlier user
requests, approvals and goals supply evidence without authorizing new work.
The boundary survives replay and an ordinary fork.

[Delegation](core-multi-agent.md#context-inheritance) determines what reaches
a child Thread. The [Agent context adapter](../crates/core/src/multi_agent/context.rs)
maps the available facts into the same planner used by other Threads.

| Source                                                       | Placement | Retention   |
| ------------------------------------------------------------ | --------- | ----------- |
| Agent role instructions                                      | Product   | Required    |
| Delegation identity and assignment guidance                  | Turn      | Required    |
| Materialized context with source Thread, sequence and digest | Directory | Required    |
| Received instructions and result summaries                   | Directory | Best effort |

The adapter escapes inherited material and messages. It orders received
messages by sender sequence, then message ID. A durable receipt can therefore
exist even when the next request has no room for its text.

## Request assembly

The [assembler](../crates/core/src/context/assembler.rs) produces a
provider-independent `ModelRequest`. It joins System and Product fragments in
`instructions` and builds the message input in this order.

1. User, Directory and Skill fragments form a scoped user-role message,
   followed by the rendered checkpoint when present.
2. Historical Items retain their roles and Turn endings. Core inserts the
   reference boundary where local history begins.
3. Before the first current Turn Item, Core inserts the Thread hint, Turn
   instructions and selected evidence. The hint uses a synthetic call and
   result pair that never enters tool execution.
4. The current Turn follows. Consecutive user content in the same Turn can
   share one message. Assistant messages preserve their phase. Reasoning
   contributes only its replayable state. Plan Items stay out of the request.
5. The current [environment](environment-access.md#2-路径目录与-cwd) follows
   the conversation as user-role context. Any `AgentMessage` instruction
   fragments follow in reverse order as assistant messages.

Tool results require a visible call. Structured parts take precedence over
fallback text. The assembler orders a completed batch of results by call
order. If a stopped historical Turn left a call unresolved, the request
closes the pair with an unknown outcome. This creates no durable result
and gives no reason to rerun the action.

The planner and the invocation share a [tool catalog snapshot](../crates/core/src/model_tool_catalog.rs).
Definitions and execution bindings come from the same generation. Filtering or changing
descriptions uses copy-on-write so another invocation keeps its own view.
The final request owns its tool definitions.

The [planning benchmark](../crates/core/src/context/benchmarks.rs) measures
allocations during preparation. In the October 2026 Windows x64 run with
128 tools and 8 KiB schemas, sharing cut cumulative allocations from 38.7
to 19.8 MB for ordinary requests and from 45.0 to 19.9 MB for handoff.
Serialized request digests matched across all six cases. The figures
exclude serialization and network I/O.

### Prompt caching

For ordinary Core requests the Session supplies the cache key. With a
checkpoint or earlier Turns, `prompt_cache_prefix_end` marks the last input
before the current Turn additions. Otherwise it marks the last input before
the environment and trailing assistant fragments. A same-Session fork can
reuse the key. A changed role, tool catalog or instruction can still change
the prefix. [Provider adapters](models/model-api.md#9-prompt上下文缓存) translate the
cache hints for their endpoints.

The [assembly tests](../crates/core/src/context/assembler_tests.rs) cover
message boundaries and call pairing.

## Token budget and measurement

The host resolves the selected model's [declared window](../crates/model-provider-info/docs/model-provider-info.md#7-静态模型元数据),
connection metadata and user configuration before admitting the Turn. The
first declared window option is the default. An unresolved capacity on the
configured product path produces a model configuration error. An embedded
caller can explicitly choose `ProviderManaged` to delegate budgeting.

For a Core-managed request the [budget engine](../crates/context-engine/README.md)
subtracts reserved output and the safety margin from the window to obtain
the hard input limit. Ordinary requests use a pressure threshold at or below
that limit. The reserved output also bounds the requested model output.

1. The planner validates Item structure and applies [per-result limits](#input-limits-and-overflow).
   It accounts for required instructions, the Thread hint, tool definitions,
   checkpoint, history, current input and environment.
2. If this input exceeds the pressure threshold, the planner tries
   [automatic compaction](#automatic-compaction) or returns a specific error.
3. It admits best-effort fragments that fit in the remaining space and records
   the source of each omission. Query evidence can use at most the remaining
   space or one eighth of the ordinary input limit, whichever is smaller.

### Reusing reported usage

An accepted response with usable input and output counts can save a
[usage baseline](../crates/core/src/context/incremental.rs) in
`ModelResponseEvaluated`. The baseline includes the output just accepted.
Core checks the revision, covered Item count and digest against the effective
model, reasoning effort, checkpoint, tools, required instructions, Turn
endings and visible history prefix.

On a match, the planner starts with reported input plus output, replaces
the previous request's transient costs and estimates only new Items. Cached
input and reasoning already counted in usage contribute once. A changed
prefix, including a rewritten read result, requires a full estimate.

For full estimates, [calibration](../crates/core/src/context/calibration.rs)
uses recorded estimates and reported usage for the same Thread, model and
estimator revision. Underestimation reduces available capacity immediately.
The correction decays as estimates improve. Incremental estimates skip this
adjustment.

### Remote preflight

The [measurement policy](../crates/core/src/context/measurement_policy.rs)
requests a count when the provider supports it and the estimate comes within
the larger of 4,096 tokens or 10% of the ordinary limit. Compaction and
measurement-driven replanning also trigger a fresh count when supported.

The budget check uses the provider's conservative accounted count. When the
request exceeds the limit, Core reduces the next plan's capacity by the
underestimate and measures again. A nonpositive adjustment or a request
still too large after three replans ends the attempt. This adjustment lasts
for one invocation. Preflight counts never enter the usage ledger.

## Input limits and overflow

The [input limiter](../crates/core/src/context/input_limits.rs) works on a
copy for planning, measurement and compaction. It leaves persisted results
and attachment objects intact. A truncation notice identifies omitted output
and suggests how to narrow or continue the read.

| Result                            | Text retained for the model                                                  |
| --------------------------------- | ---------------------------------------------------------------------------- |
| `shell-command`                   | Head and tail within 30 KiB                                                  |
| Tool with MCP provenance          | Head and tail within 25 KiB                                                  |
| `read_file` or `file-system` read | 2,000 lines, 2,000 characters per line, 256 KiB total                        |
| `grep` or `glob`                  | 100 lines, 64 KiB total, 500 characters per grep line or 2,000 per glob line |

If required instructions, tools or pinned input cannot fit, the planner
reports the offending category and capacity. It also distinguishes invalid
budgets or history, insufficient checkpoint space, oversized compaction
sources and a lack of safe cuts. Dropping a user request or half a tool
exchange would change the task.

### Image and audio attachments

The [attachment service](../crates/attachments/src/lib.rs) accepts local
bytes, chunked uploads and tool media. Remote imports accept images only.
The service checks resolved destinations on every redirect and rejects
private addresses, embedded credentials and HTTPS downgrades. It verifies
and normalizes images before storage. [Audio validation](../crates/utils/audio/src/lib.rs)
accepts WAV, MP3, M4A, WebM and Ogg with one nonempty, measurable track of
at most one hour. Planning estimates ten tokens per second, rounded up.

The [store](../crates/attachment-store/src/lib.rs) publishes immutable
objects of up to 16 MiB before the referring event commits. It reuses
identical SHA-256 content, rejects symlinks on read and verifies the digest,
size, format and dimensions or duration. Sessions keep references. Orphan
collection is pending and must account for references across Sessions.

Preflight and invocation resolve references on request copies. Images can
be resized to the selected model's detail policy. Audio retains its original
encoding. These temporary data URLs create no new stored object. The
[upload protocol](../crates/app-server-protocol/README.md#图片与音频附件)
defines the client-facing operations.

### Provider overflow

An ordinary request can still return `ContextOverflow`. Recovery can summarize
only a completed history prefix before the current Turn, including the
previous checkpoint where applicable. The target must shrink the material
and cannot exceed 1,024 estimated tokens. The recovery request excludes
task tools and current Turn input.

`ContextOverflowRecoveryCommitted` records the verified checkpoint and its
Turn recovery marker in one commit. The [runtime retry policy](agent-runtime.md#model-retries-and-continuation-limits)
applies after that commit. Missing eligible history or an overflow during
recovery ends the Turn with `contextOverflow`.

## Compaction and checkpoints

A [context checkpoint](../crates/core/src/context/compaction.rs) summarizes
a contiguous prefix of Thread Items. It records the source range, referenced
Items, digest, generator, prompt revision and policy revision. Item references
identify exactly what the checkpoint covers, including shared history.
[Message restore points](protocol.md#6-消息恢复点与共享历史) serve a separate
purpose and retain their original file recovery evidence.

Automatic compaction can cut after a terminal Turn or a completed tool
exchange in the current Turn. All calls in the group must be resolved.
For example, if a Turn reads two files in parallel, a checkpoint can cover
both reads once both results arrive. The user's request stays visible while
the next call sees the summary in place of the reads.

The executor generates the summary outside the Thread writer with task tools
disabled. The controller verifies the source and summary before the
[atomic commit](core.md#atomic-commits-and-replay). Only then can the next
plan use the checkpoint. Cancellation, generation failure or a rejected
write leaves the last committed history available.

### Automatic compaction

The [configured policy](config.md#上下文压缩) follows the accepted Turn.
Both policies can produce several checkpoints during one Turn.

- **Summary** is the default. Under pressure the planner first replaces old
  successful plain-text read, grep and glob output with Item references and
  reread hints. It preserves arguments, errors, structured results and recent
  output. If the input still exceeds the threshold, the summarizer reads the
  bounded originals. It works from the oldest eligible prefix in batches
  that fit the compaction window. `recentTokens` is a retention target.
  Available capacity and reserved output constrain `summaryTokens`.
- **Handoff** lowers the ordinary threshold to at most the hard input limit
  minus `bufferTokens`. Existing headroom counts toward the buffer. The
  current model receives its working instructions, checkpoint, history and
  a dedicated prompt to save goals, corrections, completed actions, evidence
  and next steps. `stateTokens` caps the record. The handoff request has its
  own hard capacity check and uses preflight where available. Insufficient
  room fails the request.

### Manual compaction

`/compact [retention prompt]` starts a separate `CompactContext` command
on an idle Thread. The command receipt fixes the model and optional prompt.
The prompt guides summarization separately from the untrusted source and
creates no user Item. The Turn cannot accept steering.

Core selects the oldest complete terminal history after the latest
checkpoint. Each batch records usage, commits its checkpoint and replans.
An empty selection completes the Turn. A failed batch contributes no
checkpoint. The subscription backend delegates to upstream
`thread/compact/start` and rejects retention prompts it cannot transmit.

## Recovery and invalidation

The [reducer](../crates/core/src/thread_reducer.rs) checks the source Thread,
checkpoint identity, referenced Items, digest and required revisions during
commit and replay. Coverage may stay the same when a summary shrinks, but
it cannot move backward. A branch restored at an earlier boundary excludes
checkpoints created later. A damaged checkpoint stops replay.

A new model, provider or policy requires a fresh plan against its limits and
capabilities. A verified checkpoint can remain usable across that change.
Recovery depends on durable inputs and validated revisions. It needs no
provider response ID, live connection or cache hit.

The [planner tests](../crates/core/src/context/planner_tests.rs) exercise
selection and pressure boundaries. [Measurement tests](../crates/core/src/context/measurement_policy_tests.rs)
cover bounded replanning. [Compaction tests](../crates/core/src/turn/context_compaction_tests.rs)
exercise generation and checkpoint commits across Turns.
