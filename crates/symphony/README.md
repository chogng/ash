# Symphony inside Ash

`ash-symphony` ports the scheduling responsibilities described in
[Symphony specification](https://github.com/openai/symphony/blob/main/SPEC.md) into the shared Rust App Server.
It does not start an Elixir service or another coding-agent process.

The profile owns one scheduler and one SQLite store. This crate owns imported
workflows, tracker issue snapshots, dispatch reservations, controls and retries.
Core remains the owner of Sessions, Threads, Turns, messages, usage and timing.
The App Server supplies authenticated tracker IO and Core execution. Each renderer
uses its existing connection and keeps only a disposable presentation cache.

## Workflow templates

A project can mix [maintenance](workflows/maintenance.md), [development](workflows/development.md)
and Markdown files selected in **Settings → Symphony → Add workflow file**. Both bundled files use the
same parser, scheduler, project team, workspace, review and acceptance logic as imported
workflows. A built-in submission uses the selected directory. A file uses its parent
directory. Separate Markdown files in that directory have distinct workflow identities.
No file is created in the checkout automatically.

A workflow may accept both local requests and GitHub issues. Choose its file in **New issue**
to submit a local task to it. Use **Pull issues** to refresh its tracker. The source
determines how the issue is closed. The workflow determines how the team works.

- `agent.plan_first: true` starts with a Core Plan turn. The model can research, clarify
  requirements and propose tasks, dependencies and acceptance criteria. Its answer remains
  in the conversation. The breakdown does not create additional board cards or GitHub issues.
  The plan pauses in Human review and releases its slot. **Revise plan** runs another Plan
  turn. **Approve plan and start** resumes implementation in the same conversation, keeping
  the team snapshot. The implementation result still needs separate acceptance.
- The Liquid boolean `planning` selects instructions for the Plan turn. The read-only
  constraint applies to Agent tools and their delegates. Independently authorized
  workspace lifecycle hooks still run for the batch.
- `agent.run_once: true` lets an active tracked issue wait for review after a successful
  implementation turn. Other file trackers continue until a tracker change.
- `agent.max_retries` bounds failed worker retries before pausing for attention. Both
  bundled templates use three retries. Manual resume starts a fresh retry budget.

A file shared by both task sources can use the following structure. Configure workspace
preparation for the repository before enabling a file-backed GitHub tracker.

```markdown
---
tracker:
  kind: github
  provider:
    repo: owner/repository
  required_labels: [ready]
  auto_dispatch: false
polling:
  interval_ms: 300000
agent:
  max_concurrent_agents: 3
  max_retries: 3
  plan_first: true
  run_once: true
---
{{ issue.title }}
{{ issue.description }}
{% if planning %}
Propose an ordered plan and acceptance checks.
{% else %}
Implement the approved plan and report verification evidence.
{% endif %}
```

## Issue inputs

Symphony owns its project catalog in `symphony-catalog.sqlite3` and exposes it
through its own `symphony/project/*` records and commands. A new catalog starts
empty. Creating a project requires only a name. Its optional description,
repository URLs and source folders are saved with the project. Saving a URL
does not clone a repository. Creating a local issue or pulling GitHub issues
can add a source folder.

An issue submitted or pulled by a project keeps its project ID, even if two
projects share a working directory. A GitHub source accepts refreshes from
its owning project. Another project must use a separate source directory.
Older issues without a project ID still appear by matching workflow.

A project board shows workflows explicitly imported by that project.
Unassigned workflows are matched by canonical source directory. An imported workflow
uses its file's parent directory. The built-in local workflow uses the issue's
chosen execution folder. Removing a project in the desktop app archives its
catalog entry. Restore it from **Archived → Code → Projects** in Settings.
Its workflows and issues remain in the scheduler. A built-in GitHub source
must also match one of the project's GitHub repository URLs.

### Issue teams

At first dispatch the App Server uses the project's selected issue team,
falling back to the project's own Bot roster if present. When neither is
assigned, built-in workflows use the execution team from Symphony settings.
The initial choice is the software development team. Selecting Default agent
leaves the work with the individual agent. An archived team blocks a new run until
it is restored or the project selects a different team.

The coordinator opens the issue's Session and receives the workflow prompt
and the team's member list. The coordinator can delegate to individual members
as needed. Retries and follow-up turns use the same Team run and member snapshot.
Editing the project or team affects future runs. Symphony still controls the
working directory, hooks, approvals, scheduling and issue lifecycle.

### Local and GitHub issues

New issue uses the built-in local scheduler. Pull issues uses a linked GitHub
repository or asks for one. Both use the project's working directory, prompting
when it is missing or ambiguous. Neither requires a workflow file. Direct
GitHub pulls are coalesced by repository and canonical directory. A project's
first pull connects the source. **Fetch labels automatically** loads the repository
label catalog before selecting issues. With it off, **Fetch labels** loads the same
catalog on demand. **Pull issues** saves the selected labels for this source.
Issues must carry all selected labels. **All open issues** explicitly removes the
filter. Manual pulls and scheduled syncs share the selection. By default, the
scheduler syncs every five minutes and automatically dispatches matching issues.
Turning off automatic sync retains the selected interval. Pausing dispatch for
a source stops idle polling. Individually paused issues stay paused.

Built-in workflows share three execution slots by default. Changes to this limit
affect future reservations. **Customize for this source** gives an individual
source its own schedule, dispatch choice and pool of slots.
**Use Symphony settings** restores inheritance.

The built-in templates include the [review instructions](workflows/review.md)
on implementation turns. They request independent review, passing tests for the
current revision and explicit human confirmation by default. Disabling merge
permission leaves the merge to the user. These instructions provide no additional
tool permissions. The scheduler never submits a merge by itself. Tracker issues
reach Done after closure and a successful sync. Local results wait for acceptance.

File-backed sources configured through the scheduler API retain their execution
rules. GitHub sources of this kind poll periodically. Pull issues can refresh a
configured tracker even while its dispatch is paused.

File-backed workflows wait for dispatch by default. Set `tracker.auto_dispatch: true`
to enqueue eligible issues automatically. Pausing a workflow prevents its queued
issues from starting. An individually paused issue stays paused after a pull.
The managed profile host remains alive while enabled trackers or runnable tasks
need it. Closing the monitor does not stop execution. Explicit host shutdown
cancels tracker and hook IO and joins scheduler workers.

```markdown
---
tracker:
  kind: local
agent:
  max_concurrent_agents: 3
  max_concurrent_agents_by_state:
    Todo: 1
  max_turns: 20
  max_retry_backoff_ms: 300000
  approval_mode: manual
polling:
  interval_ms: 30000
codex:
  stall_timeout_ms: 300000
---
Work on {{ issue.identifier }}: {{ issue.title }}
{{ issue.description }}
{% if attempt %}Resume existing work; batch {{ attempt }}.{% endif %}
```

GitHub uses `tracker.kind: github` and `tracker.provider.repo: owner/repository`.
Authentication comes from the profile's GitHub account. States default to `open`;
`required_labels` restricts dispatch. GitHub issue reads are paginated and bounded
at 2000 issues. A failed page leaves the previous snapshot intact. Successful
full snapshots stop jobs outside the workflow's selected states or labels.
The board shows a tracked issue in review when it leaves dispatch in a configured
`tracker.review_states` state. The defaults are `In Review`, `Human Review`, and
`Ready for Review`. Terminal states come from `tracker.terminal_states`. Missing
issues and other states outside the dispatch, review, and terminal sets go to
Needs attention.

The board uses the issue's GitHub assignees, author, parent and milestone when
available. The milestone due date supplies **Due date**. If the tracker has no
numeric priority, labels such as `P0` through `P4` and `priority: P1` supply the
display priority. The lowest matching rank wins. These labels leave dispatch
priority unchanged.

**Time in status** starts when Symphony first sees the issue or when it enters
another board stage. Repeated polls and worker progress preserve that time.
**Order completed by recency** uses the GitHub closure time when available or
the time the issue entered Done. A run waiting for acceptance stays in review.

## Scheduling and recovery

Reservations count against workflow and state concurrency before IO starts.
Normalized priority (1–4, then unspecified), creation time and identifier order
eligible issues. Dispatch and continuation refresh the issue by ID. Each reservation freezes
its workflow and prompt. Stable durable Core command IDs identify a task's first
Thread and every Turn. A delivery with an unknown outcome retries the same
command; it cannot create a second attempt until reconciliation proves the first
Turn ended. Pause/complete intents saved during IO win over later observations.
Resume keeps the same Thread, messages and cumulative usage.

Manual tasks finish after a successful Turn. Active tracker tasks continue in
batches up to `max_turns`, then schedule a new batch after one second. Failed
Turns retry with 10-second exponential backoff, capped by
`max_retry_backoff_ms`. A clean batch exit schedules attempt 1 after one second;
a failure after that uses attempt 2 and a 20-second delay. A retry without a slot
advances the same counter and backoff. In-batch continuation retains its worker
slot and runs immediately. Progress timeout observes
Core sequence receipts. Waiting for approval/input/capability does not count as a
stall. Nonpositive `stall_timeout_ms` disables detection. A stalled Turn is
interrupted before retrying.

Workflow files reload every two seconds. Changes affect future reservations and hook executions;
accepted Turn commands retain their frozen prompt and execution settings. Invalid reloads pause new
dispatch and leave accepted work intact. Workflow dispatch pause prevents new
reservations; individual task pause interrupts its active Turn. Neither action
deletes a conversation or its working directory.

## Upstream behavior and the Ash host

The reference is the checked-out upstream commit
`be10a1b79df723d6d7612b5651c8522704dafb2e`. Local and GitHub fixtures exercise
workflow settings and first-attempt and retry prompts.
Strict Liquid rendering supports upstream filters, interpolation and control flow.
The first attempt receives `attempt: null`; retry batches receive the retry count.
Later Turns in a batch use the upstream continuation guidance.

Built-in pulls use the same isolated Thread worktree as local submissions.
For file-backed tracker workflows, `workspace.root` selects reusable issue directories
(default: the system temporary directory's `symphony_workspaces`). The worktree
crate owns creation, durable Thread bindings, recovery and removal. New directories
are empty when `after_create` runs, so upstream clone scripts can populate them.
Binding metadata is written afterwards. Existing directories skip `after_create`.
Manual workflows without a configured root keep Ash's ordinary isolated Thread
directory behavior. Changing the root applies to new work; a bound conversation
keeps its recorded root through retries and cleanup.

All four shell hooks use Ash's existing action policy and cancellable process
executor, with bounded output and a positive timeout (default 60 seconds).
The source project's directory must have Ash's existing execution authorization;
loading a workflow does not grant permission to execute commands.
User-hook provenance routes to the local process policy, using that owner's exact
revision. The default hook sandbox allows writes to its directory and denies
network access; scripts needing broader access require an explicit user-owned
`execPolicy` rule for their hook ID. Importing a workflow does not create such a
rule. Smoke fixtures explicitly authorize their four temporary logging scripts.
`before_run` and `after_run` bracket a worker batch, including a failed preparation.
An `after_create` failure removes the failed new directory; a `before_run` failure
retries the task. `after_run` and `before_remove` failures are logged and do not
change the worker result or prevent terminal cleanup. Terminal tracker states stop
accepted Turns before removal. Startup polling also cleans terminal directories
without an existing saved job. Nonterminal removal or loss of routing preserves
the directory. Containment and symlink checks run again after scripts.

Execution uses Ash Core, with the same owner of conversations, Turns, permissions
and tools as ordinary chats. `codex.command` model and reasoning-effort assignments
select an existing Ash model connection; ambiguous or unavailable model selection
fails visibly. Scalar approval policies map to Ash automatic/manual approval.
No external Codex process is launched. External executable arguments beyond model
and effort, Codex thread/turn sandbox objects, structured approval policies,
RPC read timeouts and SSH workers remain host-specific. Workflows use Ash's
permission configuration and GitHub account.

## Verification coverage

The scheduler tests cover durable reservations, controls winning over stale IO,
workflow reload failure, state/concurrency limits, blockers, normalized ordering,
strict Liquid errors, workflow rendering, continuation prompts, retry counters,
slot retention and cancellation. Worktree tests cover
empty creation, reuse, ownership, recovery, cleanup, escape and symlink rejection.
App Server tests cover shared profile access, durable Turn replay and GitHub
issue polling and refresh. Web and
Electron smoke scenarios exercise the actual Core execution, hooks, pause/resume,
cumulative tokens, retained conversation history and terminal directory removal.

The board reads cumulative token totals and active plus completed Turn duration
from Core. Paused time is excluded and incomplete provider usage is shown as a
lower bound. The task detail feed shows the latest 300 user and assistant
messages. Local tasks can wait in the backlog before their first run. A finished
local run enters review until its result is accepted with Complete.

Workflows without `agent.approval_mode` or an upstream scalar
`codex.approval_policy` inherit the profile's `[agent.execution].approvalMode`.
Explicit workflow policies override the default. Local agent commands use the
same command sandbox defaults as ordinary chats, with required directory grants
and managed network rules preserved. Hooks retain their own explicit user-scope
execution policy and never acquire authority from a workspace declaration.
