# Symphony inside Ash

`ash-symphony` ports the scheduling responsibilities described in
[Symphony specification](https://github.com/openai/symphony/blob/main/SPEC.md) into the shared Rust App Server.
It does not start an Elixir service or another coding-agent process.

The profile owns one scheduler and one SQLite store. This crate owns the bundled
workflow, tracker issue snapshots, dispatch reservations, controls and retries.
Core remains the owner of Sessions, Threads, Turns, messages, usage and timing.
The App Server supplies tracker IO and Core execution. Each renderer
uses its existing connection and keeps only a disposable presentation cache.

When idle, the scheduler wakes on a local commit, the next scheduled deadline,
or a two-second check for other SQLite writers. In-flight workers keep their
250 ms reconciliation interval. Shutdown cancels either wait immediately.

## Built-in workflow

[WORKFLOW.md](WORKFLOW.md) contains the instructions for maintenance, development,
continuation, review and merge. Ash embeds it at build time. No workflow file is
read from or written to the project. Opening a profile refreshes instructions for
future attempts while preserving connected sources, label filters and schedules.
A reserved turn keeps its original prompt and settings.

**New issue** selects a mode. Project maintenance starts implementation directly.
Feature development starts with a read-only Core Plan turn. **Pull issues** uses
maintenance mode for GitHub issues. The scheduler supplies the following Liquid
values to the same workflow for each mode.

- `issue` holds the current issue. `attempt` is null on the first attempt and
  contains the retry count on subsequent attempts.
- `plan_first` identifies feature development. `planning` is true only during
  the Plan turn. Planning returns a proposed breakdown in the session without
  creating cards or GitHub issues. Core enforces read-only tools for the agent
  and its delegates. Separately authorized workspace hooks may still run.
- `turn` counts from one within a batch. Later turns receive only continuation
  guidance. `max_turns` bounds the batch.
- `independent_review`, `merge_after_tests` and `confirm_before_merge` select
  instructions for implementation. The workflow grants no tool permissions.

A finished plan pauses in Human review and releases its slot. **Revise plan**
runs another Plan turn. **Approve plan and start** continues in the same session
with the original team. Implementation requires separate acceptance.

### Continuing work

On a successful implementation turn, Symphony reads Core's durable `update_plan`
record for that turn. A step that is still in progress continues in the same
session, thread, workspace and team, up to `agent.max_turns` (three turns in a
batch). Pending steps without an active step or an exhausted batch move to Needs
attention. A finished plan or a turn without a plan hands off for review. The
scheduler never infers completion from assistant prose or keeps executing solely
because an issue is open. Execution failures have a separate `agent.max_retries`
budget of three retries. Manual resume starts a fresh retry budget.

### Pull request follow-up

When both scheduled sync and automatic assignment are enabled, the scheduler
checks linked GitHub PRs after handoff and on the configured interval. Local
issues use profile settings. GitHub issues use the owning source and only follow
PRs in that repository. An enabled GitHub checks automation in the same session
takes precedence for its PR. Review polling consumes no agent slot. Removing
the last link or closing all linked PRs stops polling. Adding a link after
handoff wakes the review check.

Failed CI, unresolved current review threads and outstanding change requests
can send the issue back to its existing team and session. The workflow receives
the evidence as `feedback`. The scheduler deduplicates observations across restarts
and checks the account, link, head and feedback again before starting a repair.
The shared setting `issueSettings.maxReworkRounds` limits automatic revisions per
issue to 0–10 rounds (default 3). Zero disables review polling for rework. The
scheduler checks the current limit before queuing and starting a revision.
Further feedback at a positive limit requires attention. Pending checks, approvals and an open issue alone
never start work. No review poll writes to GitHub or grants merge permissions.

## Issue inputs

Projects owns project records, revisions, repository URLs, folders and Bot rosters.
Symphony stores the IDs selected for scheduling. Existing workflows and issues
include their owning projects by default. Projects can add or remove a project
from Symphony without deleting its issues or changing its automation settings.
Removal suspends new dispatch and polling. In-flight work can finish.

The first durable profile open imports the retired Symphony catalog and its
command receipts. An ID collision assigns the imported record a fresh ID and
updates scheduler references in the same transaction. The original file stays
untouched.

An issue submitted or pulled by a project keeps its project ID, even if two
projects share a working directory. A GitHub source accepts refreshes from
its owning project. Another project must use a separate source directory.
Older issues without a project ID still appear by matching workflow.

A project board shows its connected repositories and local work from its
source folders. The local workflow uses the issue's chosen execution folder.
Archiving a project hides it until restored from **Archived → Projects** in
Settings. Deleting a project permanently removes its local issues and GitHub
board records, cancels queued work and stops sync. The scheduler retains active
invocations until Core confirms interruption. Other projects sharing the same
directory keep their work. GitHub issues and working files are left intact.

### Issue teams

At first dispatch the App Server uses the project's selected issue team,
falling back to the project's own Bot roster if present. When neither is
assigned, Symphony uses the execution team from Symphony settings.
The initial choice is the software development team. Selecting Default agent
leaves the work with the individual agent. An archived team blocks a new run until
it is restored or the project selects a different team.

The coordinator opens the issue's Session and receives the workflow prompt
and the team's member list. The coordinator can delegate to individual members
as needed. Retries and follow-up turns use the same Team run and member snapshot.
Editing the project or team affects future runs. Symphony still controls the
working directory, hooks, approvals, scheduling and issue lifecycle.

### Local and GitHub issues

**New issue** creates a local issue when the project has no GitHub repository.
With one linked repository, the form defaults to GitHub. With several, it
requires an explicit destination. **Local only** keeps the issue in the project
even if repositories change later. Both creation actions publish immediately
when GitHub is selected. The returned number and URL identify the issue on the
board. Publishing alone only syncs issues created from this board. Adding one
to the backlog keeps it paused even when automatic dispatch is enabled.

Projects can also publish existing local issues individually or in a batch.
The server verifies ownership and the destination repository for each issue.
It reserves the local job ID before posting, then replaces the tracker data
on that job. Subsequent pulls match the GitHub issue to the original job.
A rejected post leaves the local issue available for retry. An uncertain
result blocks another post for that ID, including after a restart.

Opening the actions menu for a project-owned GitHub issue refreshes that issue
and reads the current account's permissions. The App Server checks the project,
repository, grant, issue revision and permissions again before saving changes.
A confirmed GitHub response updates the original job using the same rules as
a poll. An older in-flight poll cannot undo the edit or retire unrelated jobs.
Local task controls never write issue state to GitHub.

**Pull issues** uses a linked GitHub repository or asks for one.
Both actions use the project's working directory, prompting
when it is missing or ambiguous. Neither requires a workflow file. Direct
GitHub pulls are coalesced by repository and canonical directory. A project's
first pull connects the source. **Fetch labels automatically** loads the repository
label catalog before selecting issues. With it off, **Fetch labels** loads the same
catalog on demand. **Pull issues** saves the selected labels for this source.
Imported issues must carry all selected labels. Explicitly published issues
stay tracked independently of this filter. **All open issues** explicitly removes the
filter. Manual pulls and scheduled syncs share the selection. By default, the
scheduler syncs every 30 minutes and automatically dispatches matching issues.
The shortest interval is 10 minutes. Turning off automatic sync retains the
selection and stops idle polling. A running task on a manual
source still receives a check every 30 minutes and before dispatch or continuation.
Individually paused issues stay paused.

Local and tracked issues share three execution slots by default. Changes to this limit
affect future reservations. **Customize for this source** gives an individual
source its own schedule, dispatch choice and pool of slots.
**Use Symphony settings** restores inheritance.

The workflow requests independent review, passing tests for the current revision
and explicit human confirmation by default. Disabling merge permission leaves
the merge to the user. The scheduler never submits a merge by itself. Tracker issues
reach Done after closure and a successful sync. Local results wait for acceptance.

A manual pull can refresh a repository even while dispatch is paused.
Pausing dispatch prevents queued issues from starting.
The managed profile host remains alive while enabled trackers or runnable tasks
need it. Closing the monitor does not stop execution. Explicit host shutdown
cancels tracker and hook IO and joins scheduler workers.

GitHub issues are synchronized by repository. Public GitHub.com repositories
support signed-out label and issue pulls, scheduled syncs and individual issue
refreshes. The tracker prefers the profile's GitHub account. If GitHub rejects
its credentials or denies access, the tracker restarts the entire GitHub.com
read anonymously. Private repositories and all writes require an authorized
account. The requesting window shows one notification when a manual pull
fails. Scheduled sync errors stay on the board without sending notifications.

The first pull reads matching open issues. Subsequent pulls use GitHub's
`state=all` and `since` to catch closures, reopenings and label changes.
The scheduler checks labels locally so that removing a required label is visible.
It saves the cursor and issue changes in one SQLite transaction after all pages
succeed. A two-minute overlap from the first response's server time covers
updates during pagination. An empty single-page delta can reuse its exact query
and ETag. A 304 leaves all jobs unchanged.

Changing accounts or label filters rebuilds the open list. At the first sync
after 24 hours, the scheduler checks the open list again. After a long absence
it skips the historical change feed and checks tracked jobs missing from the
open list individually. Absence from a page never stops a job. A verified
closure, loss of a required label or confirmed removal can stop it.

At 10% remaining quota or lower, the profile defers Issue polling until reset.
A rate limit also honors GitHub's retry delay. A failed page leaves the last
successful cursor intact. The 2,000-issue and 100-page limits protect large
imports. An oversized pull retries automatically after a day, or the user can
narrow the selection and pull again immediately.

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

Local and tracked tasks wait for review after successful implementation.
Failures retry with 10-second exponential backoff up to the template limit.
A retry without a slot advances the same counter and backoff. Progress timeout observes
Core sequence receipts. Waiting for approval/input/capability does not count as a
stall. Nonpositive `stall_timeout_ms` disables detection. A stalled Turn is
interrupted before retrying.

Pausing a repository prevents new reservations. Pausing an individual task
interrupts its active Turn. Both actions preserve the session and working directory.

## Upstream behavior and the Ash host

The reference is the checked-out upstream commit
`be10a1b79df723d6d7612b5651c8522704dafb2e`. Local and GitHub fixtures exercise
workflow settings and first-attempt and retry prompts.
Strict Liquid rendering supports upstream filters, interpolation and control flow.

Built-in GitHub and local issues use **Create a worktree for each issue**.
By default, first dispatch creates a separate Git worktree or an isolated copy
of a non-Git folder. Turning it off lets new issues edit the project folder
directly. Concurrent edits in that folder are visible to other tasks, so Ash
skips per-Turn change tracking and file restoration there. Retries and resumed
issues keep their original directory.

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
template refresh on restart, state/concurrency limits, blockers, normalized ordering,
strict Liquid errors, workflow rendering, continuation prompts, retry counters,
slot retention and cancellation. Worktree tests cover
empty creation, reuse, ownership, recovery, cleanup, escape and symlink rejection.
App Server tests cover shared profile access, durable Turn replay and GitHub
issue polling and refresh. Web and
Electron smoke scenarios exercise the actual Core execution, pause/resume,
cumulative tokens, retained session history and task completion.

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
