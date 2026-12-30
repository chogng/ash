# Sessions architecture

> **Specification change gate:** Do not update this document for bug fixes, implementation details, telemetry, or UI behavior. Update it only when the shared service ownership, domain contract, or lifecycle intentionally changes.

## Scope

The Sessions subsystem provides the provider-neutral model used by the Agents Window. Providers adapt backend-specific sessions and chats into shared domain objects. Each provider owns its live models. Management aggregates providers and routes commands. Window services own presentation.

This specification covers stable service ownership, domain contracts, and lifecycles. Layout, list presentation, and provider implementations have separate owning specifications in [README.md](README.md).

## Chat and Code model ownership

The target architecture gives Chat and Code a common Sessions foundation and
separate conversation models. Sessions owns the window shell, layout, focus,
and reusable navigation and conversation UI. Each surface supplies its own data
and actions through the UI contracts. Both surfaces can use the same model catalog
or execution service through requests scoped to the owning conversation.

Chat owns history, drafts, and replies through its conversation sources. Code owns its Session and Thread catalog, turns, execution context, approvals, and workspace changes. Desktop navigation aggregates the catalogs in one sidebar and dispatches row actions to the owner of the target record. Each conversation keeps its original identity when the shell or execution directory changes. A user-initiated handoff passes selected draft content or an owner-qualified reference.

Desktop aggregates installed chat sessions and read-only imports through the
shared chat list contract. Native Chat and Code share the Sessions management
service for App Server catalog reads, drafts, and Session creation. The Sessions
view service restores the compact Chat slot independently of the Code grid.
The two modes share local Sessions, project membership, and the Chat model
that binds Threads and submits turns. A Session's access policy is independent
of the window mode.

A saved local root conversation can bind or clear its execution directory while
idle. The directory command preserves its Session and Thread identities and
history, and uses the existing directory admission and grant checks.
Desktop restores the Session's private directory when the user clears a folder.
Sessions management keeps app-allocated directories and their managed
checkouts separate from user workspaces. These directories do not establish
project membership. The backend continues to own execution policy and approval defaults.
An active native Chat Thread can also be opened in Code without selecting a workspace.
Code uses the original Session and Thread, including their history and execution
policy. Opening the Thread keeps its default Chat link destination.

Bots and Code Chat resolve role identities from the target provider’s Agent Role catalog.
Contacts opens a role in the Code conversation area. The first send creates a
Session with its exact role source and name. Further messages use the same Thread.
The profile remembers the most recent conversation per role, provider and workspace.
Built-in roles may supply a display name, avatar or suggested prompts.
A group discussion shares one transcript and composer across its participants.
Each responding Agent runs independently. Explicit tasks keep their own Sessions.

A leading `@role` asks the current Agent to delegate. The original message,
attachments and selected role or Project member go to the current Thread. The
Agent uses the existing coordination tools and reports the result there. Team
members take precedence over unassigned entries with the same role. Qualified
handles distinguish ambiguous names. App Server resolves the exact role or
checks the Session’s Project membership and current roster. Normal delegation
tool, Skill and permission ceilings apply.

Ask Advisor consults the active Code Thread. Review Changes owns review turns,
comment drafts and saved comparison snapshots. A submitted comparison opens
its destination Thread in Code, where the review comments action reopens the
snapshot. A dedicated review Thread uses the review capability for follow-ups.

An inline follow-up uses a Side Chat Thread with persisted inline presentation.
Its source Turn anchors a collapsible transcript block, and the session list
excludes it from independently opened conversations. Each follow-up stays in
its own Thread. Referencing a reply adds it to the source composer as an
attachment for the next explicit send.

## Architecture

```text
Sessions UI and contributions
        |
        v
ISessionsService -------------------- visible and active state
        |
        v
ISessionsManagementService ---------- aggregation and routing
        |
        v
ISessionsProvidersService ----------- provider registry
        |
        +--> ISessionsProvider (Copilot Chat)
        +--> ISessionsProvider (Agent Host)
        +--> ISessionsProvider (Remote Agent Host)
```

The implementation follows [LAYERS.md](LAYERS.md). Workbench [SessionsService](../workbench/contrib/sessions/browser/sessionsService.ts) implements `ISessionsService` and owns selection, visible panes and navigation history per instance. The [Agent Window](services/sessions/browser/sessionsServices.registration.ts) binds that instance and its grid host to the window. The editor window uses its own Chat selection.

## Service ownership

### `ISessionsProvidersService`

The registry:

- registers and unregisters providers;
- exposes providers in stable order;
- resolves providers by identifier;
- publishes the final inventory change after a synchronous remote host update, without exposing transient registrations.

It does not aggregate sessions, choose a provider for an operation, or own UI state.

The [editor provider contribution](../workbench/contrib/sessions/providers/agentHost/browser/editorWindowAgentHost.contribution.ts)
owns the regular Workbench registration and unregisters the provider before
disposing it. Agent Window composition owns its own provider instance. Session
management resolves providers through the registry, including the default
provider for unqualified IDs. Registry registrations borrow providers. Optional
`ISessionsProvider.automations` implements the shared Chat automation contract.
[Workbench's provider automation service](../workbench/contrib/sessions/browser/automations/providerAutomationService.ts) aggregates those observable catalogues and routes
mutations by the owning provider. The shared contract lives in
`workbench/services/automation/common/automationService.ts`. Disconnection
never selects another execution authority.

### `ISessionsManagementService`

The management service

- aggregates sessions and session types;
- resolves workspaces and selects providers for new sessions;
- orders references to draft models and coordinates preparation, retry and promotion;
- routes model and lifecycle operations to the owning provider;
- exposes provider-neutral lookup and recency APIs;
- emits lifecycle notifications for operations initiated through the service.

Both window hosts use the [Workbench Sessions management service](../workbench/contrib/sessions/browser/sessionsManagementService.ts) and a window-scoped provider registry. In the regular Workbench, management also maintains the Chat pane's selection. In the Agents Window, the window service commits selection after management prepares the thread.

### `ISessionsService`

The view service:

- owns the active session and visible-session arrangement;
- opens sessions and chats;
- presents new-session and peer-chat composers;
- owns session navigation, focus, and visible-session restoration.

It delegates model lifecycle operations to `ISessionsManagementService`.
The window checks that its navigation intent is still current after thread
preparation, then commits the foreground choice. `VisibleSessions` owns slot
order and the active pane. `SessionsService.attachPart` sends the visible panes and active pane to
[`ISessionsPartService.updatePanes`](../workbench/services/sessions/browser/sessionsPartService.ts).
`SessionsGridContent` maps pane identities to mounted views and reports focus back to the window service. `sessionGridState.ts` validates and migrates
the saved arrangement, draft catalog, and split geometry.

Visible-session slots have stable identities independent of list position. The view service coordinates membership, activation, directional placement, cancellation, and persisted leaf bindings; the Sessions Part owns rendering and split geometry. Explicit batch opening resolves and prepares its sessions before committing a visibility change. Geometry and layout operations remain independent of providers and comparison membership. See [LAYOUT.md](LAYOUT.md#sessions-part) for the grid and restoration contract.

Explicit opens of durable conversations and custom pages update a workspace-local recent-visit history. The active draft's first materialization also records a visit. The history picker ranks available conversations, while window restoration places the Back and Forward cursor on the restored destination when it has a saved visit. Explicit opens move that destination to the front. Traversal preserves the recorded visit order.

### `ISessionsConversationService`

In the shared Session path, the Sessions Part selects the Code or native Chat
presentation. Both use the native Chat model for reads, submissions and
cancellation, the Workbench Chat renderer, and the same draft storage binding.
Each presentation keeps its layout and model preference policy. Switching the
retained panes transfers unsent drafts while the window Sessions service keeps
independent compact Chat and Code selections and a shared navigation history.

### Scoped session context

A surface supplies its own `ISessionContext`. Its host exposes the bound session, chat and chat URI. Editor commands use that context even when another pane has focus.

## Domain model

The Agents window and Workbench Chat share the [Session and Chat model](../workbench/services/sessions/common/session.ts).

### Public contract

The [provider](../workbench/contrib/sessions/common/sessionsProvider.ts) and
[management service](../workbench/contrib/sessions/common/sessionsManagement.ts)
use `ISession` and `IChat` for catalog queries, paging, search, lifecycle operations
and navigation. The same contract reaches Chat and Code. Backend records and
model construction data stay inside adapters. Consumers keep model references
and read their observables. Spreading a model into an object loses its behavior.

Each native Thread maps to one `IChat` within a Session. The provider catalog qualifies IDs
by provider. `ISession.resource` identifies the catalog entry. `IChat.resource`
identifies the conversation through `LocalChatSessionUri` with both qualified
IDs. History and detached windows keep their existing catalog links.

### Publishing changes

Each [provider catalog](../workbench/contrib/sessions/common/providerSessionCatalog.ts)
owns one index of published sessions, paging cursors, pending refreshes and
detail subscriptions. It projects backend identities, binds capabilities and
handles notifications for its own connection. Management caches the
ordered list only until the next provider event. Search results stay outside
the index. Partial pages cannot evict existing entries.

A new catalog generation retires pending work. Per-session reads check both
model identity and revision. Concurrent notifications queue a follow-up read.
A deletion blocks late replies for the rest of that generation. The
[model adapter](../workbench/contrib/sessions/common/sessionModel.ts) updates
accepted fields in a transaction and reconciles chats by Thread ID. Reordering
retains the chat object. Removing it retires the identity. Moving it changes
its chat URI. `onDidChangeSessions` carries added, changed and removed models.
`onDidChange` also covers composer and navigation state.

Reactive consumers use `.read(reader)` on the fields they display. Synchronous
commands use `.get()` at the point of use. Capture a revision before an
asynchronous operation that depends on a specific model version. Comparing
object references alone cannot detect an intervening update.

### Sessions and chats

The Session owns the ordered `chats` and `mainChat` observables. The main chat
matches the Session ID or falls back to the first root. It can be absent while
loading. Use `getChat(threadId)` to resolve an explicit target.

Commands in the Agent Window use `gridHost`, which follows `activePane`.
Window entries select a Chat source through `ISessionsService.setChatSource`.
Native Chat uses `compactPane`. Contributed sources use their own pane so
commands cannot target a hidden Code session. Returning to Code restores
`codePanes` and their active pane. Each pane holds a single selection from which its session and
chat are derived. A detached pane binds just its own chat. Each
[session host](../workbench/services/sessions/browser/sessionHost.ts)
binds its own `session`, `chat` and `chatResource`. The compact host and the
Code grid retain independent targets. Selecting a sibling or opening a detached
editor leaves the provider's main chat unchanged. An unresolved pane can have
no target. A draft has its own provisional session and chat.

Host content distinguishes `empty`, `loading`, `newSession` and `chat`.
The [window registry](../workbench/contrib/sessions/browser/sessionHostService.ts)
tracks the main window and mounted chat surfaces. The
[Chat area service](../workbench/contrib/sessions/browser/agentsView/agentsChatPart.ts)
registers the [editor window host](../workbench/contrib/sessions/browser/agentsView/editorWindowMainSessionHost.ts)
while the Chat view is mounted. The host follows the selected tab in the active
group of the [Chat editor part](../workbench/contrib/sessions/browser/agentsView/agentsChatPartEditors.ts)
whether the area has one group or several. Moving focus to a
file editor leaves that selection intact. A placeholder for a detached chat
has no command target in the main window. Each dedicated chat window registers
a host that follows its active tab until the window closes. Commands targeting
a window use `getHostOfWindow` independently of focus. Floating editor windows
share the main window's host. Focused commands prefer the innermost editor in the focused
document. A grid command checks its target against that editor. The
[backend host](browser/sessionHost.ts) starts the execution services separately.

[Pane tabs](../workbench/services/sessions/common/sessionPane.ts) keep closed
chats local to a pane. Reopening selects the same provider chat. Detached panes
expose one chat. The command palette can pin a pane so ordinary opens preserve
it and can close or reopen a chat tab. Pinning and closed tabs last for the
mounted pane. Workspace restoration saves thread bindings and split geometry.

Use `getSessionForChatResource(resource, reader?)` to resolve the exact pair.
The resolver checks both IDs, current membership and the canonical URI. It
also recognizes drafts and prepared conversations. Existing links and saved
layouts retain their provider-qualified identifiers.

`status` represents activity through `Untitled`, `InProgress`, `NeedsInput`,
`Completed` and `Error`. Use `isArchived` for membership and `isRead` for the
workspace's last-viewed state. The chat's `origin` records its relationship to
other threads. `interactivity` accounts for archive state on either owner.
Capabilities describe provider support. Commands also check current permissions,
activity and workspace constraints. A hydrated chat can supply its agent,
model and approval mode. [Model selection](../workbench/contrib/sessions/browser/chat/sessionModelSelection.ts)
reads the chat choice, coding history and inherited session model. The provider
retains the full model reference so equal model IDs from different providers
stay distinct. Durable chat panes share model, effort and approval choices.
The picker uses `IChat.isRead` for unread grouping and history for ranking.
A newer management status can mark a chat unread even without a new turn. An explicit Auto choice leaves routing to the
backend. A routed Turn records execution history and cannot establish a manual
model choice. Execution policy remains authoritative on the backend.

### Workspaces

`ISession.workspace` describes the Session execution directory.
`ISession.fileFolders` carries the independently authorized file roots.
`IChat.workspace` is the effective directory for that conversation. An
unresolved `ownWorkspace` inherits the Session directory. Explicit `null`
keeps the conversation folderless. Private execution directories remain
separate from user-selected workspace and project membership.

Use the selected chat for filesystem actions and the Session for lifecycle
actions. Code that decides whether to hydrate a chat checks its own directory
so an inherited workspace cannot mask an unloaded checkout.

A local Project can supply the default source folder when creating a Code Session. Chat membership alone grants no folder access. The Session retains its execution directory independently of later Project edits. Other Project folders are admitted as Session file roots. Files and file search include these grants alongside the focused conversation's actual checkout. The checkout supplies automatic repository instructions, model defaults, and skills.

`ISessionsRecentWorkspacesService` owns persistent workspace dismissals shared by the new-session pickers. Provider-derived workspaces require a non-archived, non-external session; dismissals also prevent automatic selection and survive provider refreshes and reloads. Only a successful send from the new-session composer clears a dismissal, using the selected workspace captured before session preparation; browsing or sessions created elsewhere do not clear it.

### Changes

Each chat projects its conversation's Turn captures through `changesets`.
An undefined catalogue means the conversation has not supplied it yet. An
empty array means it supplied no live captures. `changes` includes only files
already loaded at the matching revision. Resolving operations in the Changes
editor reads the capture through ChatService. Ash supplies before and after
content resources. Git checkpoint references stay undefined when unavailable.

Features may extend individual changeset operation descriptors through contribution-owned contracts, keeping feature-specific capabilities out of `ISessionChangeset`. The Changes contribution defines the Create PR operation's preparation and submission contract and owns its form; providers attach that capability only to supported operations and own generation, creation, and transport. Preparation is read-only and returns repository and branch identity for submission to revalidate before mutations. Submission uses confirmed values, saving any Agent Merge configuration as session-only overrides after creation.

The form also supports requesting creation in the chat whose changes it was opened from, through the normal send lifecycle, without invoking programmatic PR creation. The provider validates the same prepared identity without regenerating details before the message is sent. That message contains the PR details and GitHub merge instructions; submission choices travel separately as provider-owned request metadata. A host chat contribution applies Agent Merge choices only after the creation turn is admitted and while it is still active, so monitoring cannot capture the old branch during client-side request preparation. The Changes contribution remembers form options and the last-used submission method across sessions in profile storage; remembering choices does not itself change session configuration or retain PR content.

Turn-level comparisons use `IChatResponseFileChangesProvider`, queried by canonical Chat resource and request ID. The [response provider](../workbench/contrib/sessions/browser/chat/sessionTurnChanges.ts) resolves the live pair through `getSessionForChatResource` and observes the chat’s changesets. The Chat adapter shares the change subscription, revisions and pending detail reads across panes. A full list removes absent captures and replays notifications that arrived during the read. Incremental updates merge by capture ID and revision. Retiring the last observer invalidates pending reads. File rows consume the matching `IChat.changesets` entry. Comparisons carry frozen before/after resources and become empty when their model generation or capture revision is retired. The widget's separate presentation callbacks open the canonical Changes editor and retain its preview and navigation behavior.

The [Changes editor review service](../workbench/contrib/sessionChanges/browser/changesViewService.ts) stores exact-revision read markers in machine-local workspace state. Editor inputs serialize the selected changeset. The Editor Part restores comparison view state, and the shared Multi Diff widget owns the file list.

### Artifacts, references, and customizations

Generated files and media are accessible from their replies, and the Artifacts workspace lists published documents. A GitHub record's `isArtifact` field distinguishes a produced result from a reference. GitHub owns attaching and removing references, and removing a reference does not alter the remote resource. PR actions resolve through the window's artifact integration registry, prepare after explicit selection and use the existing GitHub mutation API. PR Autopilot configuration and run history remain with App Server.

`ISession.artifacts` exposes a provider-owned observable of `ISessionArtifact` references. A published session keeps one observable across refreshes. When the provider changes the source, existing listeners follow the new source. An empty list means no artifacts are available. Entries distinguish produced outputs from references with `isArtifact`, retain their owning chat and optional origin, and point to resources without owning editable content. Session identity projection qualifies chat identities while preserving opaque artifact IDs and resource URIs. Chat and Code use `getChatSessionArtifacts` to select the current thread’s published outputs. The catalog identity distinguishes files, and the response item ID associates each file with its source reply. The local provider projects the profile artifact catalog, while remote providers cannot inherit the window's local documents. File models and working copies retain content, save, backup and recovery ownership. `IArtifactCatalogService` owns the renderer metadata projection and active provider account scopes; `IDocsService` owns Markdown import and import-receipt recovery. Native Docs creation belongs to `ash-documents`; `ash-artifact-catalog` persists metadata. Catalog reads never materialize document content.

Agent Window replies can deliver files from any skill. Use a standalone Markdown link such as `[Reading list](reports/list.docx "purpose=output")`. A completed reply resolves the file against its recorded execution directory using the same checks as an inline file reference. The shared artifact card opens that resource. Ordinary references and `purpose=source` links stay inline. The renderer coalesces standalone download links, published files and native creation cards by normalized resource within the reply. A later delivery of a revision can show its own card. The link does not change catalog membership, grant access or publish a file.

Desktop chats present live Canvases opened through the originating Thread's Browser Host or an admitted SDK Canvas provider. Main owns native page membership; providers own their applications, and the Workbench Canvas service projects editor identities and presentation metadata. Session selection controls eligibility even when Code covers the chat widget. Session-shared layouts retain sibling Chat canvases; Chat-scoped layouts admit only the selected Thread. Working-set application defers explicit opens and restores retained inputs without revealing a hidden editor area or taking focus.

The Canvas context picker, composer controls and Add Tab menu consume one provider registry. Opening from Add context runs the Canvas action without attaching content or changing the draft. Closing an editor dismisses its presentation while preserving the native page. Close Canvas notifies the provider and ends the page; provider withdrawal and authoritative owner removal also retire it. Metadata and reconnect events preserve dismissal. Definitions retain the last authoritative listing while unsettled, and pending sources retain opaque identity without presenting the old URL. Working sets serialize a versioned nonce admitted by the live window, so cold restoration cannot create pages from persisted URLs. Model opens retain task network authority; explicit UI opens use isolated user pages. This presentation is independent of Artifacts's Design documents and spatial canvas. Remote providers without a Canvas capability do not borrow the local registry.

Workbench owns Canvas editor presentation, shared commands and the picker. Each desktop entry registers its own Canvas context, menu placement and editor-input restoration. The Editor Window resolves the active context from its visible chat widgets and places Canvas under New Chat. The Agent Window resolves it from Sessions selection and owns Add Tab, Activity Bar, sidebar pins and session working-set restoration. A menu choice to open a provider definition is bound to the conversation that offered it.

GitHub resolves recorded associations even without a workspace and combines them with pull requests discovered from repository branches for the dedicated GitHub controls.

## Provider contract

`ISessionsProvider` is defined in the [shared Sessions service contract](../workbench/contrib/sessions/common/sessionsProvider.ts). A provider represents one compute environment. A provider may advertise multiple session types, and multiple providers may advertise the same logical type.

### Discovery and catalog

The registry exposes provider ID, label and order. The provider reports
connection state and distinguishes a catalog invalidation from a single
session change or confirmed deletion. The [publication rules](#publishing-changes)
apply to full reloads, paged reads and detail refreshes.

### Drafts

[SessionDraftsService](../workbench/contrib/sessions/browser/sessionDraftsService.ts) supplies draft sections and restores their targets for search and history. The Agent Window includes parked inputs from Chat and Code, excluding the active composer. The IDE exposes its untitled editors. The service reads the existing workspace input keys without loading attachment payloads.

New conversations start as untitled drafts. Chat and Code use the same first-request path. App Server can prepare the root Thread and its workspace before sending. A prepared root stays out of the shared catalog until the first Turn is accepted and recorded. The composer retains its draft on rejection or cancellation before acceptance. Pin, rename, archive, add to project and move to group can explicitly publish the conversation without sending a request. The management service owns the presented draft and the provider owns its backend resources.

An editor-window draft handoff fills the existing New Session composer only when its input and attachments are empty. The handoff preserves occupied live or restored drafts, including their workspace, and yields to newer input or navigation while awaiting setup or workspace creation. It never sends a request or clears the source editor's draft.

The product protocol link `<product-protocol>://agents/new?prompt=<encoded text>&workspace=<optional encoded URI>` opens the Agents Window and applies its prompt and optional workspace through the same draft handoff. When `workspace` is omitted, the handoff explicitly selects No Workspace. Opening the link never submits the prompt, and an occupied composer remains unchanged.

### Operations

Management routes creation, subscription, interruption, rename, archive,
restore and deletion to the owning provider. It checks optional operations
such as moving a conversation or changing a directory before offering them.
The provider owns backend-specific validation and resource handling.

In the Code composer, `/clear` runs locally without sending a Turn.
Clearing the main chat archives its Session. Clearing
a nested chat archives only that Thread and leaves its siblings running.
The provider checks the Thread's Session before committing the archive.
The replacement draft occupies the same pane unless the user has navigated
away. A detached window opens the draft before closing its last chat.
An empty draft stays untitled. Reply-only inputs treat `/clear` as text.

### Provider ownership

Backend state, transport, URI formats, recovery, and authentication remain inside provider contributions. Providers adapt those details to the shared domain model and operations.

The [App Server adapter](../workbench/contrib/sessions/providers/agentHost/browser/appServerSessionsProvider.ts)
maps native Session and Thread data. The [remote provider](../workbench/contrib/sessions/providers/remoteAgentHost/browser/remoteAgentHostSessionsProvider.ts)
uses the same model contract.

## Principal lifecycle

### Registration

```text
provider contribution loads
    -> registerProvider(provider)
    -> management subscribes to provider state
    -> management publishes the accepted catalog
    -> consumers react through services and observables
```

Registration does not imply backend readiness. Providers publish usable types and capabilities as their backend becomes ready. Consumers that support partial state create the best available model and react to later capability changes.

### New session

`createNewSession` returns a provider-owned draft `ISession` with a provisional
`mainChat`. Its `ISessionComposerState` stores workspace, project, agent and
reasoning choices for persistence. Drafts stay outside the durable catalog.

The [first request](../workbench/contrib/sessions/browser/chat/sessionRequests.ts)
prepares the native Session and its root Thread together. Concurrent preparations
share the creation command. A retry checks the prepared Thread for an accepted
Turn before sending again. If a catalog notification published the same root
before the creation reply, preparation reuses that live pair. A missing Thread
invalidates the prepared identity.
`sendNewSessionRequest` sends the prepared pair through management and completes background sends without adopting the foreground composer.
Foreground adoption precedes catalog publication so the initiating pane can
keep its input. The provider emits `onDidReplaceSession` with the draft, the
published Session and the exact Chat, including a side Thread when applicable.
Layout listeners migrate working sets on that event. Late consumers resolve
a draft ID through `getSessionReplacement`. Navigation checks its revision
before moving focus.

### Existing session

`ISessionsService.openNewChatInSession` captures the pane, selected chat and navigation revision. A late result can only open if all three still match. Concurrent untitled creation commands for the same live session share one pending operation. Once completed, each new command allocates a durable root.

`createNewChatInSession(session, title?)` calls the owning provider’s
`createNewChat`. App Server uses `session/createThread` for an independent
root in the same Session. The command palette exposes **New Chat in Current Session** for supported
sessions. The existing main Chat and siblings retain their
identities. Branching from a specific Thread still uses the fork operation.

Both window entry points register [side chat submission](../workbench/contrib/sessions/browser/chat/sideChatProvider.contribution.ts).
After branch creation, [orchestration](../workbench/contrib/sessions/common/sessionsManagement.ts)
prepares the new thread, checks the source again and sends to the live pair
before navigation. A side thread's first turn belongs to its existing session.
Inline follow-ups use the atomic `askInline` operation.

The composer, GitHub, CI, code review, Bot and comparison flows call
`sendRequest(session, chat, options)`. Commands with stored IDs resolve the pair through
`getSessionForChatResource`. Management verifies that both objects are current and
checks interactivity. The owning provider resolves its routed Chat service.
The provider receives the Session ID and Chat URI. It validates ownership
and dispatches a start, queue or steer operation. Callers supply content and
delivery intent. A detached window link retains its layout fragment outside
the canonical Chat URI.

After an explicit background first send is accepted, management publishes the durable session and gives the retained untitled composer a fresh, persisted backend creation identity. The composer keeps its own draft identity, and the confirmation captures the sent Session and Thread for explicit navigation.

### Multiple chats

Creating or forking a Thread uses the owning provider. To open an existing
chat the view service prepares the target, checks its navigation revision
and selects the matching Thread. The [Session and Chat contract](#sessions-and-chats)
defines main and active selection.

### Remote delegation

The Remote Sessions contribution exposes `list_agent_hosts`, `create_remote_session`, `get_remote_session`, and `send_remote_message` as client tools in the Agents Window. The window owns connected-host selection and cross-host routing; hosts do not discover or authenticate to one another. Creation uses the management service's background lifecycle and does not replace the current composer or change focus.

The originating chat supplies creation provenance and a return address, not a workspace or permission grant. Omitting the workspace creates a workspace-less session. An explicit target directory must already exist and be trusted; requested worktree isolation must be supported rather than silently downgraded. Repository cloning and transfer of the source checkout are not part of this creation contract.

Remote creation provenance preserves host-qualified session and chat identity. Replies address the originating chat even if the active chat changes, retain agent authorship, and queue behind a busy destination. The coordinating window must remain connected; persisted provenance supports restoration, not offline delivery. Tool approval and AI/remote-host enablement apply independently of host selection.

The contribution retains background chat models while initial or queued requests are running, independently of which chat is visible. Before queueing a follow-up it explicitly prepares the destination's client tools; ordinary history browsing does not claim them. Model references are released when the chat and its queue become idle, or when the host disconnects. Programmatic creation awaits its preparation callback before applying configuration and sending the first request.

Inspection is a one-shot read of verified protocol state for the exact host-qualified session or chat, independent of whether its workbench chat model is loaded. It returns the chat state and bounded latest-turn response or error, not a full transcript or a delivery acknowledgement. It does not claim client tools, mark the chat read, approve input, reconnect, or send a turn. Unavailable targets are reported explicitly rather than returning stale content; temporary subscriptions are released after the read.

## State propagation

- Observables expose mutable Session and Chat state.
- Provider events invalidate catalog data.
- Management reports operation lifecycle changes.
- Service calls initiate operations.

Do not mirror observable state with events or use storage and provider internals as side channels between components.

## Provider checklist

1. Implement `ISessionsProvider` under `workbench/contrib/sessions/providers/<provider>/browser/`.
2. Follow the [public contract](#public-contract) and [publication lifecycle](#publishing-changes).
3. Advertise types and capabilities truthfully and reactively.
4. Register through the appropriate `sessions.*.main.ts` entry point.
5. Keep shared contracts provider-neutral.
6. Add focused lifecycle and failure tests.
7. Update this specification only when the shared contract or ownership model changes.

## Related specifications

- [Documentation index](README.md)
- [Layer rules](LAYERS.md)
- [Layout](LAYOUT.md)
- [Editor working sets](EDITOR_WORKING_SETS.md)
- [Sessions list](SESSIONS_LIST.md)
