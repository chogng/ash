# Sessions list

> **Specification change gate:** Do not update this document for row rendering, styling, actions, picker flows, or bug fixes. Update it only when placement precedence, state ownership, or a cross-surface list contract changes.

## Scope

The editor history follows the window’s workspace folders, including multi-root workspaces. The Agent Window’s Explorer follows the active conversation, so only an explicit workspace pick narrows Chat and Code rows. Alerts continue to track other workspaces. The workspace pick belongs to the window and Reset Filters clears it. Filtering does not change project membership.

The sidebar uses the shared tree’s ancestor guides. Opening Global Search leaves the session list’s filters and expansion state intact. The Needs Attention popup uses [SessionsFlatList](../workbench/contrib/sessions/browser/views/sessionsFlatList.ts) to preserve the source order and focused session across updates.

The Sessions list is the primary navigation surface in the Agents Window. It aggregates provider-neutral sessions into a grouped, filterable tree and owns user presentation state such as pins, custom groups, ordering, and collapsed sections.

This specification defines stable placement and state-ownership rules. Row styling, labels, icons, action placement, animation, picker workflows, and implementation algorithms belong in code and focused tests.

## Ownership

Workbench [SessionsView](../workbench/contrib/sessions/browser/views/sessionsView.ts) manages list visibility, loading, sizing and focus restoration. The Agent Window registers navigation and supplies project commands and dialogs.

| Concern                                           | Owner                                                                                                                                                                    |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Placement, row identity, selection and reordering | Workbench [sessions list](../workbench/contrib/sessions/browser/views/sessionsListTree.ts) and [model](../workbench/contrib/sessions/browser/views/sessionsListModel.ts) |
| Session catalog and lifecycle                     | `ISessionsManagementService`                                                                                                                                             |
| Pins, manual row order, and automation filter     | Workbench [`ISessionsListModelService`](../workbench/contrib/sessions/browser/sessionsListModelService.ts)                                                               |
| Attention classification and ignored occurrences  | `BlockedSessions` classifies the catalog. `BlockedSessionsIndicatorModel` filters by window and stores ignored occurrences for the list and title bar.                   |
| Sidebar collapse state                            | `WorkbenchObjectTree` owns live state. [`SessionsListStateStorage`](../workbench/contrib/sessions/browser/views/sessionsListStateStorage.ts) persists user choices.      |
| Custom group tree, child order and membership     | Workbench [`ISessionGroupsService`](../workbench/contrib/sessions/browser/sessionGroupsService.ts)                                                                       |
| Top-level custom group order                      | `ISessionSectionOrderService`                                                                                                                                            |
| Tree interaction and drop targets                 | `SessionsListTree`                                                                                                                                                       |
| Desktop contributed projects and paging           | Conversation catalog sources and their projection                                                                                                                        |
| Row rendering, keyboard focus and scrolling       | Sidebar view and list controls                                                                                                                                           |
| Session status presentation                       | [SessionStatusIcon](../workbench/contrib/sessions/browser/sessionStatusIcon.ts) for Chat and Code rows, collapsed containers and project Recents                         |

Desktop Chat and Code each retain a Sessions tree with its own grouping, sorting, row order, and collapse state. Pins and custom-group membership remain attached to their conversation identities. Native Session rows retain their thread hierarchy. Workspace grouping uses the Agent's bound execution directory, which can be a worktree or container for the same Project.

### Catalog completeness

The management service owns independent active and archived pages for each provider. A ready catalog can contain only part of a host's history. Navigation resolves saved identities through the owner before discarding a reference. Project operations resolve their members, and bulk actions that require a complete scope read that scope before making changes.

Each session belongs to its creating mode. The sidebar filters sessions before assigning pins, projects and groups. History, search (including hits outside loaded pages), drafts and archives follow the same mode. Search hits enter the provider catalog only when explicitly resolved or opened.

### Conversation sources

Shared Ash code sees conversations through the Ash Chat catalog contract. Native Chat and installed extensions publish records and supported actions through the same catalog.

Ash Chat owns the conversation experience across response backends. The shared catalog supplies Fork relationships and navigation to the sidebar. Native Chat uses the parent Thread recorded by App Server. For contributed conversations, Ash stores the relationship under the account-scoped catalog identity, using the backend's confirmed Fork result or verifiable history evidence. Response backends supply those facts and implement conversation operations through the catalog contract.

| Layer                   | Works with                                                                           | Responsibility                                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Ash views and actions   | Ash catalog conversations with an opaque identity, state, and supported capabilities | Render conversations and invoke Ash capabilities. For example, `agentSession.archive` calls the selected conversation's Archive capability. |
| Extension source        | Registered sessions and read-only archives                                           | Publish project and conversation rows and handle supported actions.                                                                         |
| Ash profile preferences | Scoped catalog identity and Ash presentation settings                                | Read and save conversation icons and project appearance locally.                                                                            |

New Chat opens an Ash draft. Extensions can contribute separate actions to that menu.
When a source becomes unavailable, the sidebar removes its rows and the window returns to Ash Chat.

### Project catalog scope

Chat and Code list only local projects created in their own mode. Projects, Search and project pickers follow the active mode. Switching modes clears the previous project selection and leaves membership intact. Projects keep separate IDs even when they share a name or folder. Provider projects appear only in Chat.

Local project summaries carry membership identities and folder references. The sidebars use them to place conversations and label folders. Project details and materials load when a view or action needs them.

The Desktop Chat sidebar and Projects consume the conversation catalog contract owned by the Chat contribution. Sources supply opaque conversation and project identities, membership, paging state, and operations. Only pinned projects appear in the sidebar. They stay in Pinned across grouping changes. Unpinning a project returns its chats to their normal sections and keeps the project in Projects. A conversation belongs to at most one project. Linking a local session or external conversation to another project transfers ownership atomically. Duplicating a project leaves its conversations in the original project. A separately pinned conversation appears directly in Pinned, once. Project details and counts keep the member throughout. A conversation with a known project links back to that project from its header. The views keep only their presentation state.

The sidebar and `ProjectsView` use the Chat catalog in Chat and the Code project list in Code. Activating a sidebar project row toggles expansion and preserves the current conversation. The Group and sort menu includes project creation and bulk expansion controls when available. `ProjectsList` displays searchable, sortable project cards in the Custom View Grid. Selecting a card or a project result in Global Search opens project details and materials in `ProjectsEditor`.

### Catalog project ownership

Apply the same catalog contract to project operations. An adapter maps the provider's supported project operations to the capabilities of its Ash catalog records. For creation, the adapter creates the project in the target catalog and supplies the resulting record through that catalog.

Keep catalog project icons and colors in Ash profile preferences, keyed by account and project identity. Open and save appearance using the catalog record and local storage, independently of provider authentication and project-detail requests. Route each edit by data ownership, even when fields appear in the same form.

Ash stores project appearance, pins, the collapsed state and sort order in the profile.
The Projects page creates local projects through App Server. Extension archives
supply read-only project membership and conversation history.

The local project menus in both modes offer Archive and Delete. Archive first archives active member conversations across both modes. A partial failure leaves the project available for retry. Restoring a project keeps its conversations archived. Delete removes the project and its references, preserving conversations and source files. The legacy Code removal command retains its archive-before-removal behavior for existing keybindings.

List-owned state is local presentation state. It is not synchronized back to a provider and must not mutate provider timestamps or metadata.

## Inputs

The list consumes sessions from `ISessionsManagementService`. Providers expose workspace, quick-chat, and archived state through provider-neutral fields. The Session catalog exposes durable automation creation provenance. The sidebar uses that metadata for its automation filter, including after the automation plan has been deleted.

Code lists Code sessions from the provider catalogs. The regular IDE retains its own provider scope. An active conversation can be opened and continued in either surface with its existing execution context, including when it has no execution folder. Code's project and folder requirements apply to draft creation.

Features register observable Recents entries through `ISessionsListModelService` and can scope them to one mode.

Code shows one entry per discussion. An active, pinned or drafted Bot conversation uses a temporary row until the first send links it to the native Session. Other roles stay in Contacts. Agent replies belong to the discussion. Their run Sessions appear separately when active, pinned or in need of attention.

Scheduled contributes one entry per enabled task using its provider-scoped ID, even before its first run. Opening an entry shows task details. Disabling or deleting the task removes its entry independently of the visibility of its run conversations.

Sessions created by automation runs are hidden by default, with an exception for the active session. Chat and Code share the automation visibility preference and per-session overrides. The reply-based mode lists an automation session after the first accepted user submission. The profile remembers the Include Task Run Conversations filter independently of the default policy. The filter includes task runs unless the user explicitly hid the session. Runs that continue an existing conversation leave its classification intact. Automations groups runs by local start date, falling back to scheduled time for unstarted runs. The history starts with the latest 10 runs and expands by 20. Each date group uses a [flat list](../workbench/contrib/sessions/browser/views/sessionsFlatList.ts) keyed by run ID so repeated runs in one conversation remain distinct. Enter opens run details. Alt+Enter opens the linked conversation when available. Surfaces that need session-row presentation without sectioning use `SessionsFlatList`.

## Placement precedence

The experimental `sessions.drafts.enabled` setting defaults to off. When enabled and AI features are visible, parked inputs appear after Pinned and Needs Attention. Drafts starts collapsed and remembers each mode’s expansion state. Drafts appear only in their creating mode, including when the web client uses a single composer. A fork under its source keeps its nested row. Hiding Drafts preserves inputs and their availability in search and history.

Each conversation appears once in the sidebar. Its placement follows this order.

```text
Archived
    > Pinned
    > Needs Attention (when shown)
    > Custom group (Projects & groups)
    > Project (Projects & groups)
    > External (when dedicated sectioning is enabled)
    > Quick chat
    > Remaining conversations in the selected view
```

- Archived sessions appear only in the final archived section.
- Pinned sessions appear in the pinned section, retaining their project and custom-group membership. Unpinning derives placement from that membership again.
- Outside Status grouping, the optional Needs Attention section uses the same background Session, host, and occurrence rules as the title bar. Eligible unpinned rows temporarily move into the section within the existing tree and open the Thread associated with the alert. The profile preference and section collapse are presentation state. Resolving or ignoring an alert restores ordinary placement without modifying its memberships or manual order.
- In Projects & groups, filing a conversation in a custom group takes precedence over its project. The project still owns its materials, memory and conversation membership. Removing the custom grouping returns the conversation to its pinned project or the remaining list.
- When dedicated external sectioning is enabled, remaining external sessions appear together before the archived section. Pinning and custom-group membership retain their precedence; disabling sectioning returns external sessions to the ordinary grouping rules without changing that presentation state.
- Remaining unpinned quick chats appear in the dedicated chats section.
- Remaining sessions follow the grouping selected for their list.
- A regular session created by another regular session is initially placed
  immediately after its creator. While it has neither custom-group membership
  nor an explicit ungrouped preference, it inherits the creator's custom group
  when one becomes available. Subsequent user grouping, ungrouping, and
  reordering are ordinary persisted list state.

The active session remains visible even when a filter would otherwise exclude it.

A caller can acquire a disposable reveal of a session row or its archive action for onboarding. The list temporarily includes that session despite filters and presentation caps, expands its section, and exposes the requested spotlight target. An archive-action reveal also keeps the action visible without hover or focus. Releasing the reveal restores normal filtering and action visibility without changing the user's saved filters.

## Grouping

### Sidebar grouping

Chat and Code each remember the grouping and sorting choices in the Group and sort menu on the first regular heading. Pinned and Drafts stay above the ordinary headings. The optional Needs Attention section appears between them when grouping by another field.

- **Projects & groups** shows custom groups as a collapsible tree below Pinned. Subgroups precede the parent’s own conversations. Move to group lists full paths in sidebar order. New group creates a subgroup when the conversation already belongs to a custom group. Remaining conversations appear under Ungrouped. The heading reads Recents when there are no pinned projects or custom groups.
- **Status** places each remaining conversation in the first matching group below. Both modes omit empty groups. Alerts and actionable session states share one Needs Attention heading, even when the separate section is enabled for other groupings.
  1. **Needs Attention** includes requests for input or approval, failures and eligible background alerts such as failing checks. An alert opens the affected thread.
  2. **Working** includes queued and running work.
  3. **Ready** includes completed replies that have not been read. Code also includes sessions with an open, non-draft pull request.
  4. **Idle** includes read replies, stopped work and conversations with no reported activity.
- **Repository** and **Environment** regroup all ordinary conversations. Each value gets a top-level heading. Repository grouping reads metadata through the session's authorized host. Environment grouping uses the saved session execution authority and runtime workspace.
- **None** collects all ordinary conversations in Recents.

The same conversation state drives the sidebar indicator and Status grouping. Changing the grouping or pinning a conversation preserves its indicator and accessible activity label.

The focused window records activity seen in the visible conversation, including a detached conversation. This works with the sidebar closed. Reading a reply clears its unread marker. Once no unread reply or pending review remains, the conversation leaves Ready. System notification preferences do not change read state or group placement.

Sorting applies within headings. Switching views preserves memberships, pins and manual order. Hiding comparison groups displays their attempts as ordinary conversations and preserves the saved comparison membership.

### Collapsed status priority

Chat and Code use the same priority for collapsed sections, custom groups, projects and conversation branches in every grouping mode. Each row shows at most one summary. The [subtree reader](../workbench/contrib/sessions/browser/views/sessionsList.ts) considers conversations placed under that row, including nested groups and forks, regardless of their expansion state. A conversation branch also includes its own activity. A project member pinned separately contributes to Pinned at its new position.

[`getSessionsAggregateStatus`](../workbench/contrib/sessions/browser/views/sessionsListHelpers.ts) selects the highest score in `statusPriority`. The first candidate wins a tie.

| Score | Signal                                              | Status                    |
| ----- | --------------------------------------------------- | ------------------------- |
| 5     | Input or approval requested                         | `needsInput`              |
| 4     | Execution failed                                    | `failed`                  |
| 3     | Pull request checks failed                          | `failed` with `failingCI` |
| 2     | Unread reply marked `completed` or `readyForReview` | `ready`                   |
| 1     | Work queued or running                              | `working`                 |
| 0     | No activity to summarize                            | `idle`                    |

An unread reply outranks running work even though Working appears above Ready in Status grouping. An open pull request alone can place a Code conversation in Ready without contributing an unread reply to its parent. Idle and missing states contribute nothing. With no aggregate, a heading has no dot and a conversation branch falls back to its own row status.

Row templates observe the tree's collapse state. A collapsed row reacts to changes in its subtree and can stop reading siblings at the first request for input. Expanding it releases its aggregate subscriptions. Visible conversations show their own status, and any child that stays collapsed continues to summarize its subtree. The [sessions list tests](test/browser/sessions-list.test.ts) exercise priority in both traversal orders and updates to hidden descendants.

### Row presentation

In Chat and Code, the [tree](../workbench/contrib/sessions/browser/views/sessionsListTree.ts) paints selection and hover across the full row, including project indentation. The project guide spans gaps between adjacent member rows and ends at the bottom of the last conversation. The current conversation button exposes `aria-current` independently of keyboard focus.

Sections, projects and conversations share a [row layout](../workbench/contrib/sessions/browser/views/sessionsListRenderers.ts). The primary button contains `leading` and `content`. The separate `trailing` region holds persistent controls and the toolbar. Each template chooses a fixed slot for its status.

- Conversation rows place the dot in `leading`, before the title in `content`. A fork indents both together. A collapsed parent conversation keeps its aggregate in the same slot, including while More is visible.
- A parent conversation has a separate 24 × 24 px button anchored to the end of the visible title. It uses the section heading's 12 px compact chevron and 6 px gap. The title opens the conversation. The chevron toggles its children without changing selection. Only the text scrolls when a long title overflows.
- Project and section headings keep their icons or disclosure controls separate from the summary in `trailing`. On hover or keyboard focus, the toolbar covers the summary in place. Touch layouts show the actions and summary side by side.

The [status helpers](../workbench/contrib/sessions/browser/views/sessionsListHelpers.ts) derive individual and aggregate states. The layout renders the resolved state with `SessionStatusIcon` and resets it when releasing a row or binding a draft. The row's accessible status stays on the primary button even while the toolbar covers the indicator.

### Legacy Code projects

When the Code sidebar first loads the saved Session catalog for a profile, it creates or reuses local projects for legacy local workspace groups and links their active, unassigned conversations. Existing project and custom-group memberships take precedence. The migration runs once so that deleting a project or removing a conversation from it stays effective.

### Date grouping

User-created groups remain a contiguous user-managed block. Ungrouped sessions follow in fixed date sections.

### Quick chats

Quick chats are identified through `ISession.isQuickChat`, not by checking for an absent workspace. They remain session rows; the list never exposes `IChat` objects as top-level rows.

### Archived sessions

Archiving removes custom-group membership. Restoring a session does not restore its former membership, except when undoing a bulk archive from the list: that operation restores the captured membership if the group still exists. User-facing archive terminology may vary, but the underlying archived state and placement rule do not.

## Durable user intent

Pin, group, and ordering state survives temporary provider-catalog removal. Providers may transiently publish incomplete catalogs while reconnecting or hydrating, so `onDidChangeSessions.removed` is not proof of deletion.

List-owned state is removed only when:

- the management service reports definitive deletion;
- archiving invalidates group membership;
- the user explicitly changes or removes the state.

Stale entries that match no current session are inert and may be compacted by their owning service.

## Sorting and filtering

Chat and Code remember the sort field and direction separately in the profile. Manual row order is scoped to the sidebar mode, section, and sort selection. It applies to durable session rows and leaves nested chats in provider order. Unordered rows follow their default list order. Top-level group order is scoped to the sidebar mode. Each parent retains the order of its direct subgroups across modes. Groups default to newest first. Deleting a group removes its subtree and keeps the conversations. Undo restores available memberships.

Filters compose across session type, status, archive/read state, and provider. The archived filter governs both archived sessions and archived nested chats; there is no per-session archive-visibility override. The agent host filter scopes to every provider the selected host entry covers, which is more than one when that entry groups several hosts and none while such a group is empty. Global Search matches words across titles and descriptions, ignoring case and combining diacritics. It also matches linked pull request numbers against the Code session catalog.

## Drag and drop

Chat and Code share a `PointerDragAndDrop` controller for sessions, group headings and composers. Releasing the pointer or pressing Escape restores the lifted rows immediately.

Chat and Code supply row capabilities to the same list tree. The tree interprets the destination, and the row's source owns the mutation. Dropping a pinned conversation on Ungrouped or Recents unpins it and retains its memberships. Dropping a project conversation on Ungrouped removes its project membership. Dropping a conversation from a custom group onto a project clears the custom grouping after the project move succeeds.

- Sessions can move within reorderable sections.
- Moving a session into a user-created group unpins it and expands the destination path.
- Active sessions can move into the pinned section.
- Dragging a custom group heading lifts its visible contents together. Drop on another group’s heading or contents to nest the group. Drop at the top of a heading or the bottom of the last row to place it before or after that group. Escape cancels the move.
- An expanded empty group has one drop target spanning the heading and its hint. The hint is passive and has no separate focus or selection state.
- Dropping sessions on the Sessions grid opens them through `ISessionsService`.
- A session drag carries only the conversation URI. A composer on the same host can attach a reference to a different conversation. The attachment supports undo and redo.

Archived and fixed sections are not reorder targets. Multi-selection preserves relative order.

## Reactive presentation

Rows derive title, status, workspace, changes, capabilities, and quick-chat identity from session observables. Renderers must support tree virtualization: reusing a row template for another session must not retain stale state, animations, hovers, or disposables.

Row renderers use tree-supported row classes and APIs rather than traversing tree-owned DOM structure.

Session facades may expose catalog-backed peer-chat identities, titles, and interactivity before detailed chat state is loaded. Rendering a virtualized peer-chat row requests provider-neutral chat hydration through `ISessionsManagementService`; collapsed and offscreen sessions therefore do not require eager per-session state loading.

## Persistence

Workspace and environment picks belong to the window and filter both saved sessions and parked drafts. Folder windows also remember the provider-qualified IDs of chats they start without a workspace. Promoting a draft records its session, opening a side thread leaves ownership unchanged, and deleting the session removes the record.

Profile preferences include grouping, sorting, visibility filters, section and nested-session collapse, pins, custom groups, manual sort keys, and section order. A session with nested threads starts expanded, and the user's later collapse or expansion choice persists across list and window recreation. Folding all projects writes a single profile update through `SessionsListStateStorage`. Storage keys are private implementation details; other components change list state through the owning service API.

## Change policy

Update this specification only when placement precedence, state ownership, or a cross-surface list invariant changes. Express concrete row behavior, menu enablement, picker flows, and regressions in focused tests instead.

## Related specifications

- [Sessions architecture](SESSIONS.md)
- [Layout](LAYOUT.md)
