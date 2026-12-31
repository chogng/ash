# Sessions

`sessions/` owns the Agent Window Workbench beside the regular
`workbench/`. Its product and build boundary is canonical in
[`docs/workbench.md`](../../../docs/workbench.md); this README
is canonical for the renderer implementation and extension points.

[Agent Window design](../../../.agents/skills/agent-window-design/SKILL.md) covers visual hierarchy and interaction across Chat and Code.

## Chat providers and catalogs

The [native Sessions lifecycle](SESSIONS.md#principal-lifecycle) covers provider registration, draft promotion, additional chats and request routing.

The [desktop Chat contribution](contrib/chat/electron-browser/chatWorkspace.contribution.ts)
registers Ash Chat, its native conversation catalog, shared navigation, and
draft creation. Installed Node extensions can [register a native chat provider](../../../sdk/typescript/README.md#native-session-providers).
The [extension bridge](../workbench/api/browser/mainThreadChatSessions.ts) checks
the manifest and activation before registering a list controller and a content
provider with the [Workbench chat sessions service](../workbench/contrib/chat/common/chatSessionsService.ts).
The service shares pending reads and active conversations by URI. The
[catalog source](contrib/chat/electron-browser/extensionChatListSource.ts) owns
navigation, the composer and commands. Switching conversations detaches the
composer while an active reply continues on its original resource. Retiring the
registration cancels requests and releases its sessions and UI.

A local plugin can [bind sessions to a connector](../../../sdk/typescript/README.md#connector-backed-sessions).
[Connected Echo](../../../examples/extensions/connected-chat) declares an Agent
Window target, a single connector and an MCP server named `chat-session`.
The manifest and server are sufficient for native chat. An editor extension
is optional for providers that need custom callbacks.
The [connection](../workbench/contrib/chat/browser/chatSessions/chatSessionConnection.ts) tracks the
authorized account and prompts on explicit user action. Changing that account
invalidates active calls and clears the catalog, draft and transcript. App Server
checks the package and connection generation before dispatching the current
operation to the connector's app-only MCP tool.

[MCP chat sessions](../workbench/contrib/chat/browser/chatSessions/mcpChatSessions.ts)
use the same session registry and response validation. A signed plugin with an
explicit Agent Window target can provide an app-only `chat_session` tool from
its `chat-session` capability. Ash binds either the installed stdio process or
the matching authorized connector. See the [marketplace contract](../../../sdk/typescript/README.md#native-chat-from-a-signed-marketplace-plugin).

[Read-only imports](../workbench/contrib/chat/browser/chatSessions/mcpChatArchive.ts) use the same
native sidebar and renderer. The standalone `chat-archive` process receives
only the selected bytes on confirmation. Ash owns profile storage, the browser,
cancellation and the [commands](contrib/chat/electron-browser/chatArchiveActions.ts).
Effective local packages also contribute archives, including in F5 development
windows. Package metadata supplies the display name and built-in icon. See the
[archive protocol](../../../sdk/typescript/README.md#read-only-chat-archives).

The [ChatGPT Web marketplace plugin](https://github.com/chogng/extensions/tree/main/src/plugins/chatgpt-web)
registers independent live and archive providers. Choose **Start syncing ChatGPT Web**
in the New Chat menu and approve the site to open a temporary Ash tab for sign-in. Visible
projects and recent chats populate the sidebar. Sending in Ash submits a text
message on the page and follows the rendered reply. Closing the tab or
choosing **Stop syncing ChatGPT Web** clears the live source. Imported copies
remain read-only. Uninstalling hides both sources and their menu commands.
The [marketplace smoke test](../../../test/smoke/areas/sessions/chatgpt-web-marketplace.spec.ts)
uses a signed test distribution and a local export. An isolated Electron profile serves local pages to exercise live sync without an account.

## Chat and Code sessions

New Chat opens an Ash draft. The [Sessions view](contrib/sessions/browser/views/sessionsView.ts)
presents the native and extension catalogs in a shared sidebar. The list model
combines records and supplies ordered sections and row operations. The view
owns rendering, keyboard focus and scrolling. The
[catalog project ownership contract](SESSIONS_LIST.md#catalog-project-ownership)
defines which actions reach a provider.

Ash Chat owns the draft project picker and updates membership independently
of the draft's execution workspace. The Workbench message editor supports
editing and resubmission in Ash Chat and Code. App Server owns Thread rewrites.

Shared Agent execution, Thread records, approval metadata and profile execution
defaults belong to `platform/agentHost/common/`; model catalogs belong to
`platform/models/common/`. Each domain's browser adapters own App Server DTO
conversion; Workbench and Sessions consume the shared domain contracts. The
Sessions provider owns the mapping into the [Session and Chat model](SESSIONS.md#public-contract), while
`languageModels` owns model picker state for both windows.

Regular Code Chat requests 20-Turn `latest` windows for read and subscribe.
`ChatWidgetModel` retains explicitly loaded pages and uses `before` cursors to
load earlier messages. Tail refreshes preserve that prefix; reconnect fills any
missing windows before joining it. Historical reads do not advance the live
transcript revision or overwrite execution state. Interaction offers retain their
connection owner independently of visible history. `ChatWidget` owns pagination,
focus and reading-position presentation. Consumers that omit the history option,
including native Chat, retain full-history behavior.

### Workbench and Code views

The editor window creates [AgentsChatPartFrame](../workbench/contrib/sessions/browser/agentsView/agentsChatPartFrame.ts)
before restoring the grid. It mounts the Chat pane composite in `ChatHostPart`.
The [editor window contribution](../workbench/contrib/sessions/browser/editorWindow/editorWindowSessions.contribution.ts)
registers [AgentsChatPartService](../workbench/contrib/sessions/browser/agentsView/agentsChatPart.ts).
The [Chat area contribution](../workbench/contrib/sessions/browser/agentsView/agentsChatPartContribution.ts)
registers the view and its [commands](../workbench/contrib/sessions/browser/agentsView/agentsChatPartActions.ts).
The [presenter service](../workbench/contrib/sessions/browser/editorWindow/editorWindowSessionsPresenter.ts)
opens conversations and composers and binds the selected Chat tab to the window's
main session host. Reading the selection or capturing a draft leaves an unopened
view unloaded. The Chat area service controls its local tabs and split groups.

[AgentsChatPartEditors](../workbench/contrib/sessions/browser/agentsView/agentsChatPartEditors.ts)
owns one embedded `EditorPart` for the lifetime of the mounted Chat view. Its first
group lends its tab strip to the Chat title. Split Chat Right and Split Chat Down
open a new composer alongside the current chat. The tab menu can move an existing
conversation into a split. Each group then displays its own tabs. When one group
remains, its tab strip returns to the title. The editor part and retained widgets
survive these changes. File editors keep their own layout.

Workbench `ChatViewPane` owns the active-widget projection, draft
capture on close, session-list layout and editor mount. Closing the last local
tab hides the area and keeps the draft for the next reveal. Closing all local
tabs leaves chats in editors, Quick Chat and separate windows open.
The editor window's [SessionChatViewPane](../workbench/contrib/sessions/browser/agentsView/sessionChatViewPane.ts)
supplies retained conversation models, selection revision, draft persistence and
auxiliary-window composition. The [list provider](../workbench/contrib/sessions/browser/agentsView/chatViewSessionsList.ts)
resolves row actions against the selected menu target. [ChatHistoryModel](../workbench/contrib/sessions/browser/chatView/chatHistoryModel.ts)
projects one window catalog through `IAgentSessionsService.model`; the list reads
Session roots and history reads their child Threads. Both reopen captured resources
through `getSession`, while the original Session owner retains all mutable state.
Actions use `IChatViewPane` and `IChatSessionNavigationService`. The
[editor window navigation host](../workbench/contrib/sessions/browser/agentsView/editorWindowSessionsNavigationHost.ts)
validates the provider and asks the presenter to reveal a conversation only while its target is current.
IDE history commands and `AgentSessionsPicker` belong to Workbench;
Session-backed history enters through `IAgentSessionsService`; shared archive, restore, rename, delete and Changes commands use `IAgentSessionActionsService`. Workbench owns their prompts and editor presentation; Sessions owns target resolution, draft materialization and mutations.
The Sessions adapter owns no picker DOM, focus, popup lifetime, or additional catalog.

`../workbench/contrib/sessions/browser/chat/newChatView.ts` owns the retained Code `NewChatView`, its
provider scope, model binding and information rail. It creates `NewChatWidget`,
which specializes the shared `ChatWidget` and owns its `ChatInputPart`,
session toolbar, Tip above the input and footer project picker in Code. The view and
input survive draft materialization; the existing model remains the only owner
of the Session identity and first-send operation. `SharedChatInputComposer` supplies
editor and draft policy to the shared input. File selection, paste,
drop, attachment preparation and cancellation belong to the shared Workbench input.
The shared composer presents local staging and gates Send on attachment readiness.
Backends that upload ahead of Send own transfer, retries and remote confirmation.
Code uses the same permission provider for the desktop Add submenu and the
phone footer. The phone uses Workbench `PermissionPickerActionItem` for the
menu, keyboard interaction and popup lifetime.

### Projects and drafts

Chat and Code are work modes for the same Session. A Session owns one or more
Threads. Switching modes follows the selected native Thread. Artifacts and editor
working sets are keyed by Session and Thread, so sibling Threads keep their own
files. The server enforces profile and workspace access independently of the UI.

New local desktop Projects in Chat and Code use the first selected folder, or
create a fresh folder under the configured working directory. An empty name
uses the first folder name or `New project` with a numeric suffix as needed.
The saved primary folder is shared by default across the Project's Sessions
and stays in place after a rename or a change to the working directory setting.

Without a Project folder or an explicit execution target, desktop storage creates a private folder
under the configured working directory (by default, `Documents/Ash`). The creation
ID makes allocation stable across retries. Leaving a Project restores the saved
private folder.

The draft keeps the Project ID for conversation membership and the selected
workspace for execution. Sessions management links the durable conversation to
the Project through `IProjectService` before the first request can run. Worktrees
and Dev Containers change where the Agent runs while retaining the selected
Project. The picker owns folder history, cancellation and focus restoration.
For an independent remote Agent host, folder selection stays on that host.
The Workbench Welcome workspace picker has a separate delegate and presentation;
it does not own the Sessions execution environment.

The Workbench Sessions draft store owns workspace-scoped keys, draft validation
and migration. Each input record references an immutable attachment payload that
text and mode edits reuse. The store writes the payload before publishing input
state and releases the old payload on replacement or removal. The store migrates
combined drafts after validating them on read and preserves both records when a
legacy migration conflicts with an existing draft.

### Composer notices and voice onboarding

Shared notices, introductions and tips live under
`workbench/contrib/chat/browser/widget/input/`.
`ChatInputPart` owns one `ChatInputNoticeHost` per composer. Input errors,
feature introductions and tips claim that host in descending priority; model errors
remain model-owned. Visible composers register with the window's notice hub.
Hiding a composer releases its focus registration.
`ChatInputNotificationService` owns window-local notification ordering and dismissal,
with composer identities preventing messages in one input from hiding another's notices.
`ChatInputNotificationWidget` owns banner rendering and action lifetimes. Input state
only projects failures into the service; replacing a conversation or disposing its
composer retires those projections.

Only the IDE registers voice introduction hosts and exposes the introduction
command. In the Agent Window, Chat, Code and floating voice controls skip the
introduction without changing the profile's acknowledgement preference.

### Embedded Chat and Quick Chat

Workbench `AgentSessionsWelcomePage` and Quick Chat borrow independent retained
conversations through `IChatViewPane.createEmbeddedChat`. `SessionChatViewPane`
retains each model, draft and widget while its host owns placement and visibility.
The shared `ChatWidget` renders the same welcome and composer in the IDE sidebar
and the Welcome editor. Embedded widgets stay outside the sidebar's tab strip
until the host returns them.
The IDE new-chat composer shows `Agent` by default. Its picker offers Plan, Debug,
Multitask, Ask, available workspace roles, and Configure Custom Agents. A task
mode applies the existing task command to the first message. A typed task command
takes precedence, and a workspace handoff keeps the selected mode with the draft.
Releasing a host removes its workspace delegate and submission route before the
same widget returns to Chat. Welcome in an empty window owns the trusted recent
workspace selection; its `IWorkspacePickerDelegate` passes through `ChatWidget`
and `ChatInputPart` to the Workbench `WorkspacePickerActionItem`. A target submission
opens a new workspace window with a validated, expiring draft handoff addressed to
that workspace. The startup page runner selects Agent Welcome for a pending
handoff. The visible composer restores text, mode and captured context before the
handoff is cleared, without sending.
A failed open restores the source draft and cannot fall through to local execution.

Quick Chat borrows a distinct retained conversation from `SessionChatViewPane`.
Its background draft leaves foreground selection unchanged; hiding the overlay
retains the composer and live response. Opening in Chat View reparents that same
widget and selects its existing identity without replaying messages.

Chat More Actions switches between Tabs and List without replacing the Chat
editor groups. The file editor's `workbench.editor.showTabs` setting leaves Chat
unchanged. List hides the tab strips and uses the sessions list for navigation.
The Sessions adapter saves per-session Thread selection in `chat.viewState` version 2.
Its `groups` working set stores the layout, tab order and selection of every group
by Chat tab ID, including a single group. Restore skips
missing conversations and falls back to a single group if the layout is invalid.
Closing a tab captures its draft and releases its view without archiving or
interrupting the Session. The Chat area projects its title into `ChatHostPart`.

## Web embedding

Web embedders load `sessions.web.main.internal.ts` after initializing localization,
then call `create(container, profile)` and retain its disposable handle. The Web
entry loads shared and browser contributions; `browser/web.factory.ts` owns the
embedding lifetime and `browser/web.main.ts` owns browser services and the
Sessions Workbench. Disposing during startup shuts down the instance once it
finishes opening. The Vite host generates the Code product page at
`/browser/sessions/sessions.html`; no Sessions page bootstrap lives under
`code/browser/sessions`.

On iOS and Android below 640 CSS pixels, the Web entry selects the
[phone workbench](LAYOUT.md#mobile-boundary) at launch. [Ash Mobile](../../../docs/design/mobile.md)
covers conversation interactions, review and access from another device.

## Code tools and GitHub integration

Code's composer shows manually attached pull requests alongside those associated
with Git branches in the selected Session's execution directory.
`../workbench/contrib/sessions/browser/github/githubService.ts` consumes
the frontend Git and GitHub services and owns this derived state; it does not change
the shared Session model. `../workbench/contrib/sessions/browser/chat/sessionChatInputToolbar.ts`
and the sidebar consume the same result. The sidebar selects the highest-priority
icon across repositories; accessible names retain all attention reasons. Branch
changes remove automatic associations but retain manual attachments; ordinary PR
updates preserve link focus.
Account changes cancel reads and clear private data.

In an existing Code conversation, Add context (+) → Pull Request accepts a
GitHub.com or Enterprise URL and verifies access before saving its host, repository
and number. App Server stores these references
on the Session's root Thread in the profile SQLite database, through
`github/session/pullRequests`, `github/session/pullRequest/attach` and
`github/session/pullRequest/detach`. Changes notify subscribed windows through
`session/changed`. Titles, status and account credentials are never persisted with
the reference. Reopening a Session restores attachments, including Sessions without
a workspace; unreadable PRs retain an explicit unavailable status and a Remove
action. Remove detaches the saved reference without closing the PR or removing an
association still supplied by the current branch. Session deletion clears its
references, and history transfer carries them with the root Thread.

In Code’s composer, Attach issue verifies a GitHub.com or Enterprise Issue URL before saving its
identity through `github/session/issue/attach`. The input toolbar reads
`github/session/issues`, shows open, closed and unavailable counts, and expands
into links with complete status labels and individual Remove actions. Issue reads
refresh independently of PR discovery. Any open or unresolved Issue keeps the
summary active; collections of closed Issues distinguish completed from entirely
discarded results. Account changes cancel reads and clear private titles; saved
identities remain removable without a connected account. Removal uses
`github/session/issue/detach` and does not close the Issue. These references share
the root Thread's deletion, restoration, history-transfer and cross-window
notification rules, while live titles and status remain in the Sessions service.

### Changes and the editor area

Code's Changes editor reads immutable Turn changes from ChatService.
[Workbench Sessions](../workbench/services/sessions/common/sessionChangesService.ts)
owns the Changes editor contract. The Agent Window implementation resolves captures through ChatService
and supplies reconstructable tab counts. Saved Changes inputs retain the selected
capture ID alongside their Session and Thread identity. The shared Multi Diff
keeps the containing editor's menu identity and applies file reveal options through
its existing collapse and scroll state. Capture operations bind file paths and
expected revision before preparing a commit preview.
The editor can also show live working-tree changes from the Git provider.
Session information hosts repository status, branch actions and PR Checks under
Environment. The Git action service resolves the selected conversation’s
directory and passes the repository identity to the Git extension. Sync checks
the branch and remote again between pull and push. Checks owns cancellable,
paginated CI reads through the GitHub API. Account and Session changes invalidate
old data, and hiding the rail releases its model.

The Changes editor uses the shared Multi Diff file list. The profile stores the
list position and grouping preference. ChangesViewService persists review markers
for exact file revisions in workspace storage. Markers do not affect commit
eligibility. Checks collapse state follows the conversation.

Code opens Terminal, Files, Changes and Browser in the active group. Workbench
creates and arranges groups when users split the editor. BaseLayoutController
restores the selected Session's saved Grid. DesktopWorkbenchLayout owns the
surrounding Part sizes and visibility. BrowserView owns page models and native
Chromium content. Hiding a group retains its documents, terminals and pages.
See [Code tool composition](LAYOUT.md#editor-presentation) for host boundaries and
[layout state](EDITOR_WORKING_SETS.md#persistence) for persistence.

### Pull request creation and discovery

In Session information, Environment offers Create pull request for the current
Code conversation. It opens an editable form. Submission checks the captured repository, local commit, remote and
account again. Once sent, completion belongs to the initiating Session even when
the form closes; the resulting reference is attached through the existing GitHub
API. An uncertain response prevents repeating submission in the same form.
Attachment and auto-merge failures remain warnings on the created PR, and a
published head different from the local commit prevents automatic merging.

The profile remembers only draft, allowed merge method and the last form action,
never titles, descriptions, repository paths or credentials. Ask agent to create
submits the displayed values and captured repository context through ChatService
to the initiating Thread; an active Turn queues the request. Preparation rechecks
the same context as direct creation. Agent submission uses the ordinary permission
path and conservatively disables retries after an unconfirmed write. A submitted
agent request is an acknowledgement, not a created PR or a background merge policy.

Discovery and periodic refresh follow the selected Session. Other Sessions retain
their last result for the current window and refresh when selected again; Sessions
that have not been selected have no resolved association yet. PR artifacts produced
by agents are not automatically recorded by this service.

## Automations

Automations load through `sessions.common.main.ts` in Web and Electron.
`contrib/automations/browser/automations.contribution.ts` registers the provider
aggregate, editing-dialog service and manual-run coordinator. The UI contribution
in `contrib/sessions/browser/views/automationsView.ts` is registered by
`sessions.contribution.ts` at `BlockRestore`. The Activity Bar navigation
in Chat and Code invokes `sessionsView.manageScheduledTasks` to open Scheduled. Task type filters apply to plans and run history. The New task menu offers two paths.
Create with Ash opens a fresh, unsent draft in the current mode with the side pane closed.
Set up manually opens the task dialog in the current mode. Editing retains the reviewed revision.
Startup restores the covered entry and session without closing the Custom View
or stealing focus. Explicit navigation closes it; Back and Forward visit both.
The provider registry borrows the window's existing App Server Sessions provider.
Its automation store owns observable frontend snapshots. Product contracts live in
`workbench/contrib/chat/common/automations`; `platform/automations/common/automation.ts`
and `platform/automations/browser/appServerAutomationService.ts` own the host contract
and App Server adapter. Rust owns persistence,
scheduling and execution. Closing a view or window does not stop its runs.
See [Automation ownership and lifecycle](../../../crates/docs/automation.md).

## Ownership

| Area                                  | Owner                                                                                                                                                                                                                                     | Current implementation                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Window host                           | `browser/web.main.ts`, `electron-browser/sessions.ts`, `sessions.desktop.main.ts`, and `electron-browser/sessions.main.ts`                                                                                                                | start the browser or Electron Sessions renderer and register desktop actions                                                                                                                                                                                                                                                                                                                                               |
| Desktop window host                   | `platform/windows/electron-main/windowImpl.ts` and `windowsMainService.ts`                                                                                                                                                                | the first owns each Electron window and its resources; the second owns live Workbench and Sessions windows plus pending handoffs and acknowledgments, rejecting them on reload, crash or close; `code/electron-main/app.ts` supplies Sessions workspace context and connections                                                                                                                                            |
| Main-process close                    | `platform/lifecycle/electron-main/lifecycleMainService.ts`                                                                                                                                                                                | waits for either renderer to finish shutdown before closing its window                                                                                                                                                                                                                                                                                                                                                     |
| Workbench window selection            | `platform/windows/electron-main/windowsFinder.ts` and `platform/windows/electron-main/windowsMainService.ts`                                                                                                                              | match folder or workspace files to live windows, reuse a matching Workbench, and keep active-window order; Sessions owns the return action and its IPC contract                                                                                                                                                                                                                                                            |
| Browser window navigation             | `code/browser/workbench/workbench.ts` and `sessions/browser/web.main.ts`                                                                                                                                                                  | navigate to their sibling renderer page; the Sessions profile validates its return path                                                                                                                                                                                                                                                                                                                                    |
| Browser renderer lifecycle            | `workbench/services/lifecycle/browser/lifecycleService.ts`                                                                                                                                                                                | joins shutdown work when the browser page closes                                                                                                                                                                                                                                                                                                                                                                           |
| Electron renderer close               | `workbench/services/lifecycle/electron-browser/lifecycleService.ts`                                                                                                                                                                       | checks shutdown vetoes and joins save work before either Electron window closes                                                                                                                                                                                                                                                                                                                                            |
| Code profile                          | `code/common/codeSessionsProfile.ts`                                                                                                                                                                                                      | defines the Code window identity and page route used by both browser and Electron entries                                                                                                                                                                                                                                                                                                                                  |
| Product composition                   | `browser/workbench.ts`                                                                                                                                                                                                                    | uses shared window identity and lifecycle services and creates retained Parts; the concrete layout owns their topology and geometry                                                                                                                                                                                                                                                                                        |
| Workbench construction                | `browser/workbenchFactory.ts` and `browser/desktopWorkbench.ts`                                                                                                                                                                           | prepares window resources and creates the desktop Workbench; the abstract Workbench owns shared services and Parts                                                                                                                                                                                                                                                                                                         |
| Code Files and Changes                | `contrib/files/browser/`, `contrib/changes/browser/`, and `common/views.ts`                                                                                                                                                               | register only in the Sessions view catalog; Files reuses Explorer, Changes reads the selected conversation's Turn ledger, and both open the shared Workbench Editor Part. Changes IDs live in `workbench/contrib/sessions/common/changes.ts`. The shared view, editor and accessibility providers live in `workbench/contrib/sessionChanges/browser/`.                                                                     |
| Code editor commands                  | `contrib/editor/`, `contrib/files/`, `contrib/changes/` and `contrib/terminal/`                                                                                                                                                           | Feature-owned menus and commands use the active entry and editor groups.                                                                                                                                                                                                                                                                                                                                                   |
| Session file access                   | `../workbench/contrib/sessions/browser/workspaceFolderManagement.ts` and `contrib/providers/agentHost/browser/sessionFileService.ts`                                                                                                      | Explorer follows the selected Session directory; resource identities retain previously opened directories, while the transport adapter selects the Session directory protocol                                                                                                                                                                                                                                              |
| Agent Window entries                  | `../workbench/services/sessions/common/agentWindowService.ts` and `contrib/agentWindow/browser/`                                                                                                                                          | Open Chat and Code, apply feature entries and restore the selected page in the existing window                                                                                                                                                                                                                                                                                                                             |
| Layout                                | `browser/desktopWorkbench.ts`, `browser/layoutPolicy.ts` and `browser/parts/editorParts.ts`                                                                                                                                               | DesktopWorkbenchLayout owns window topology and Part geometry. DesktopMainEditorPart owns the shared editor group Grid.                                                                                                                                                                                                                                                                                                    |
| Editor working sets                   | `services/editorWorkingSet/`                                                                                                                                                                                                              | Session and Thread working-set capture, restore and persistence.                                                                                                                                                                                                                                                                                                                                                           |
| Appearance                            | `../workbench/services/sessions/common/configuration.ts`                                                                                                                                                                                  | owns the Activity Bar position and size preferences                                                                                                                                                                                                                                                                                                                                                                        |
| Accounts and settings                 | `contrib/accounts/browser/` and `contrib/preferences/browser/`                                                                                                                                                                            | The account menu opens the Sessions settings editor. The editor owns category navigation and reuses the Workbench settings tree and widgets.                                                                                                                                                                                                                                                                               |
| Window Sessions state                 | `../workbench/contrib/sessions/browser/sessionsService.ts`                                                                                                                                                                                | owns one active/visible selection model and Back/Forward history for the window                                                                                                                                                                                                                                                                                                                                            |
| Frontend Session model                | `../workbench/services/sessions/common/session.ts`                                                                                                                                                                                        | owns `ISession`, `IChat`, workspace summary, and untitled identity types                                                                                                                                                                                                                                                                                                                                                   |
| Shared Chat contract                  | `workbench/services/chat/common/chatService.ts`                                                                                                                                                                                           | owns Thread and Turn operations plus shared Session/Thread IDs, model references, and approval modes used by both renderers                                                                                                                                                                                                                                                                                                |
| Provider and management               | `../workbench/contrib/sessions/providers/agentHost/browser/editorWindowAgentHost.contribution.ts`, `../workbench/contrib/sessions/common/sessionsManagement.ts`, and `../workbench/contrib/sessions/browser/sessionsManagementService.ts` | the App Server provider adapts transport data; management owns catalog, drafts, and operations; the contribution registers and starts it in the regular Workbench                                                                                                                                                                                                                                                          |
| Regular Workbench Chat                | `../workbench/contrib/sessions/browser/editorWindow/editorWindowSessions.contribution.ts`, `../workbench/contrib/sessions/browser/agentsView/`, and `../workbench/contrib/sessions/browser/chat/chatWidgetModel.ts`                       | `AgentsChatPartService` manages the Chat area and its selection. `AgentsChatPartEditors` owns all Chat groups. `SessionChatViewPane` retains the widgets. Workbench `contrib/chat/browser/actions/chatNewActions.ts` routes New Chat through navigation. The lists share item commands and profile pin/group state. Each `ChatWidgetModel` owns draft materialization and Thread subscriptions for one widget.             |
| Main conversation                     | `../workbench/contrib/sessions/browser/parts/sessionsGridContent.ts`, `sessionView.ts`, and [Workbench SessionGridLayout](../workbench/browser/parts/sessions/sessionGridLayout.ts)                                                       | one shared conversation grid with a retained SessionView per slot; Chat/Code switch only the renderer inside each view                                                                                                                                                                                                                                                                                                     |
| Code composer                         | `../workbench/contrib/sessions/browser/chat/sharedChatInputComposer.ts` and `media/chatInput.css`                                                                                                                                         | retain the existing Code welcome input, attachments and permission menu                                                                                                                                                                                                                                                                                                                                                    |
| Native Chat                           | `contrib/chat/browser/nativeChatPaneFactory.ts`, `ashChatModel.ts` and `../workbench/contrib/sessions/browser/chat/replyChatInput.ts`                                                                                                     | compose Chat and Collaboration layouts and model preferences over the native Chat model, shared transcript renderer, input operations and draft binding                                                                                                                                                                                                                                                                    |
| Composer persistence                  | [Workbench Sessions draft store](../workbench/contrib/sessions/common/newChatDraftState.ts)                                                                                                                                               | Owns workspace-scoped drafts keyed by untitled identity or Thread and migrates older Chat and Code keys while preserving conflicts.                                                                                                                                                                                                                                                                                        |
| Welcome tips                          | Workbench `chatTipService.ts` and `widget/input/chatInputTipPresenter.ts`                                                                                                                                                                 | shared tip catalog, presenter and profile dismissal; Chat limits eligibility to attachment tips                                                                                                                                                                                                                                                                                                                            |
| Turn review                           | Workbench `contrib/sessions/browser/turnMultiDiffSource.ts`, `contrib/chat/browser/chatEditing/chatEditingActions.ts`, and `contrib/sessionChanges/browser/changesMultiDiffSource.contribution.ts`                                        | compose Turn changes and register their source resolver and commit action with `workbench/contrib/multiDiffEditor/browser/multiDiffSourceResolverService.ts`                                                                                                                                                                                                                                                               |
| Parts                                 | `browser/parts/`                                                                                                                                                                                                                          | hosts the shared Part modules and their owned media; navigation components remain in `sidebar/`, and product-specific Activity Bar components remain in `activitybar/`                                                                                                                                                                                                                                                     |
| Activity Bar                          | `browser/parts/activitybar/`                                                                                                                                                                                                              | renders menu commands, persists their order, and owns account entry, DOM, and presentation; uses shared controls, configuration, and menu services as a disposable navigation component, without registering a window Part or importing Workbench Activity Bar styles                                                                                                                                                      |
| View containers                       | `workbench/services/panecomposite/browser/panecomposite.ts` and `workbench/browser/parts/paneCompositePartService.ts`                                                                                                                     | both windows use the same service to open, hide and focus containers; Parts retain their instances                                                                                                                                                                                                                                                                                                                         |
| Projects and Library                  | `contrib/projects/browser/projects.contribution.ts` and `contrib/library/browser/library.contribution.ts`                                                                                                                                 | Projects and Library mount their catalogs in the Custom View Grid. `ProjectsViewService` tracks window-local state. The Project domain owns durable project metadata and material references.                                                                                                                                                                                                                              |
| Artifacts                             | [`contrib/artifact/`](contrib/artifact/README.md)                                                                                                                                                                                         | owns the catalog, workspace host, session binding and version dialog. `contrib/canvasEditor`, `contrib/sheets` and `contrib/docs` provide the editors and manage their documents. `sessions.common.main.ts` loads their registrations.                                                                                                                                                                                     |
| Application menu and titlebar actions | `../workbench/contrib/sessions/browser/menus.ts`, `browser/parts/menubar.contribution.ts`, and `browser/layoutActions.ts`                                                                                                                 | Sessions owns its menu root, File menu, and layout action menu; common sections are explicitly shared. The Workbench BrowserMenubarControl owns menu interaction; the layout and Sessions service own sidebar visibility and history                                                                                                                                                                                       |
| Regular Workbench Chat history        | Workbench `contrib/chat/browser/actions/chatActions.ts`, `contrib/chat/browser/agentSessions/agentSessionsPicker.ts`, and `contrib/sessions/browser/chatView/chatHistoryModel.ts`                                                         | Workbench owns the IDE command, picker UI, focus, menus and popup lifetime; the Sessions adapter implements the Workbench presentation contract by projecting existing Session and pin state and invoking existing operations                                                                                                                                                                                              |
| Session chat commands                 | `browser/actions/sessionsChatActions.ts` and `../workbench/contrib/sessions/browser/sessionsActions.ts`                                                                                                                                   | The chat action module owns composer commands. The Sessions action module owns session navigation and the history picker entry.                                                                                                                                                                                                                                                                                            |
| Open Agents Window                    | `code/browser/workbench/workbench.ts`, `workbench/contrib/chat/electron-browser/`, `../workbench/contrib/sessions/electron-browser/openAgentsWindow.contribution.ts`, and `workbench/browser/parts/titlebar/`                             | the browser product entry owns page navigation; the Chat desktop contribution owns the titlebar action, hover label, and window command; the Sessions desktop contribution owns system-wide shortcut synchronization; the Workbench titlebar owns the shared mark and motion. Shared shortcut selection lives in `workbench/contrib/keybindings/`, while `platform/globalKeybindings/` owns operating-system registrations |

Desktop invitation activity and its single cross-window claim belong to Main's
`platform/chat/common/agentsWindowInvitation.ts` state, assembled in
`code/electron-main/app.ts`. Only accepted renderer requests establish the originating
window document; catalog broadcasts do not. Window reload, crash and close retire that
activity. Desktop storage owns usage and impression persistence, while Rust continues
to own Session, Thread and execution state. The Workbench contribution reuses notification
Parts and the existing window handoff acknowledgment before clearing an unsent draft.

The [shared Parts contract](LAYOUT.md#shared-parts-and-mode-content) provides shared editor and optional sidebar/view-container hosts for desktop pages. [Activity Bar entry switching](LAYOUT.md#activity-bar-entry-switching) activates a sidebar ViewContainer and coordinates the central editor page and right-hand container through feature-owned entry commands. SessionsPart remains the conversation host; Projects and Artifacts use retained EditorPanes. The boundary between shared window assembly, concrete layout families and page compositions is defined in [Layout implementation boundary](LAYOUT.md#layout-implementation-boundary).

The shared Session pane uses the Workbench Chat renderer for Code and
[native Chat](contrib/chat/browser/nativeChatPaneFactory.ts). The Chat contribution
owns its model preferences, welcome layout and picker placement. The compact Ash Chat
editor and Session pane read the same `sessions.chat.defaultModel` setting and
remembered model. The native model and Workbench draft binding handle conversation
state and persistence.
The desktop Chat and Code composers use the shared Workbench slider popup for
model selection, reasoning effort and provider presets. Code adds search and
catalog management to the expandable model list. Each composer supplies its
catalog, supported options and selection operations.

`ISessionsService` owns the active pane, Code grid, compact Chat selection and Back/Forward
history. `SessionsPart` hosts `SessionsGridContent`, which retains one `SessionView`
per visible slot or detached chat and uses the Workbench `SessionGridLayout` for split geometry.
Each view hosts the Code or native Chat presentation through pane
factories, retaining its model instances, composer DOM and pending submissions. Switching
entries transfers unsent text, mode and resolved attachments into the active
renderer and clears the inactive composer; the grid and SessionView stay attached.
Code reveals editor tools; Agent Teams
selects the Teams sidebar. Artifacts aggregates independently contributed creation tools on its home page and retains their workspaces. `ProjectsView` shows project cards. `ProjectsEditor` opens the selected project’s conversations, details and materials. The Chat sidebar shows Pinned and Recent. Artifacts uses the shared EditorPane and side View hosts. `AgentWindowService` composes feature entry descriptors. `DesktopMainEditorPart` presents Code editor content and its docked Details.
See [input and conversation state ownership](../../../docs/input-state-ownership.md)
for the boundary with regular Workbench Chat and SCM.

Each contribution's `ChatAttachmentModel` owns its composer's attachment collection.
Sessions file acquisition resolves UTF-8 text or supported image data before
adding it. `ChatService` converts resolved images to image input items and omits
empty text when sending attachments alone. Approval choice remains in the Chat
model and is applied to a new Turn through the existing backend contract.
Changing it does not change the approval mode of a running Turn. New Code and
Chat composers inherit the connected profile's execution approval default until
a conversation choice overrides it. Settings → Execution and permissions keeps
only unsaved drafts in Sessions. App Server owns `[agent.execution]` persistence
and command sandbox reload; the existing trusted host directory permission API
owns grants and revocation. Ordinary chats and built-in Symphony share these
defaults. Saving applies to future Turns and newly prepared commands after reload,
without terminating running processes; managed network rules remain enforced.

Unsent composer content is window/workspace UI state. Each untitled identity and
Thread has its own `sessions.inputDraft` entry. All untitled identities and the
visible arrangement are restored from `sessions.viewState`; navigation history
starts from the restored selection. Legacy Chat/Code arrangements are merged,
and conflicting drafts become separate untitled Sessions. Renderer shutdown
joins pending attachment resolution before flushing storage.

### Input ownership and names

The Agent Window and IDE Chat use `workbench/contrib/chat/browser/widget/input/chatInputEditor.ts`, backed by
`editor/browser/widget/codeEditor/codeEditorWidget.ts`. IDE, Code and native Chat also
use `chatInputPart.ts` for input operations. Each product owns its composition,
model policy and draft lifecycle.

| Host              | Ash component and owner                                                                                   | VS Code relationship                                                                                     |
| ----------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Agent Window Code | `SharedChatInputComposer` in `../workbench/contrib/sessions/browser/chat/sharedChatInputComposer.ts`      | Composes Sessions input policy for new and existing Code conversations around Workbench `ChatInputPart`. |
| Native Ash Chat   | `ReplyChatInputFactory` in `../workbench/contrib/sessions/browser/chat/replyChatInput.ts`                 | Composes the shared input and draft binding for the Session pane.                                        |
| IDE Chat          | `ChatInputPart` in `workbench/contrib/chat/browser/widget/input/chatInputPart.ts`, hosted by `ChatWidget` | Same upstream owner, path and public class name. Sessions layout and product policy stay in Sessions.    |

`workbench/contrib/codeEditor/browser/simpleEditorOptions.ts` supplies the shared
editor defaults for Chat, question answers, SCM and the Debug Console. Each host
selects its contributions. Text focus enables editing without enabling document
commands. The hover and completion shortcuts follow their installed controllers.

`workbench/contrib/sessions/browser/chat/newChatComposerInput.ts` owns the session
input options, card layout, height and Tab behavior shared by Chat and Code.
`SharedChatInputComposer` delegates submission to its host and participates in the
normal Chat input command scope. Local Chat project pages share the Ash Chat model and
reply input. They pass the current project ID on the draft, and Sessions
management links the conversation before the first request
or voice session can start.

## Execution path

1. The browser or Electron entry calls `createSessionsWorkbench` to prepare
   window resources and create a `DesktopWorkbench` or `MobileWorkbench`.
   Both use `Workbench` for shared window assembly.
2. `sessions.common.main.ts` loads the service registrations for each Agent Window.
   The Workbench creates the window service container and owns startup order.
   The Agent Host contribution registers the primary provider before the Workbench
   creates the shared session management, window navigation and chat services.
   It binds host-specific files and routing after their dependencies are available.
   The Agent Window contribution installs the window's views, actions and conversation
   navigation before the regular Workbench contribution phases start.
3. The Sessions `Workbench` creates `BrowserLayoutService` and registers
   commands, context keys, menus, keybindings, overlays, quick input, settings,
   and hover services for its own window, using the same service implementations
   as the regular Workbench.
   Sessions creates the same `WorkbenchThemeService` as the regular Workbench
   against its own document. On desktop, both renderers read the shared
   `workbench.colorTheme` setting, so changes apply to both windows.
   Both windows use the same profile `settings.json` (JSONC). The Sessions
   configuration service resolves registered `agentsWindow.default` values;
   user values override them unless `agentsWindow.readOnly` is set. Read-only
   settings ignore shared-file and language values and reject setting updates,
   while raw file edits remain shared with the regular Workbench. Settings
   inspection and reset use the active window's default. Resource revisions
   still advance for ignored edits without announcing an effective setting change.
   `WorkbenchWindow` registers the renderer window and its document styles;
   Desktop initializes its window storage through the Main `storage` channel
   before creating Parts. Main commits key updates to the scoped SQLite databases
   and broadcasts revisions; the browser page uses its scoped `localStorage`
   adapter. Storage identity contains only scope and profile/workspace id;
   the product entry supplies no storage namespace. Main archives the original
   v1 document before writing v2; both adapters retire the old per-mode
   browser namespaces before opening scopes. Migration archives never participate
   in runtime reads. The old Desktop document is removed only after a validated,
   non-conflicting import has reached disk. Sessions retains its own profile
   and `sessions` workspace identity. The renderer lifecycle service joins
   storage and Desktop log flush before disposal; Main owns log retention.
   Pane membership and split widths are saved when their owners commit a
   change, so an immediate reload does not wait for the periodic flush.
   A hidden Sessions Part retains its saved split widths until it is visible and the
   surrounding Parts have completed their layout.
4. `DesktopWorkbenchLayout` deserializes the retained Part grid, including Code's user-arranged card tree. Titlebar,
   sidebar, sessions, editor, auxiliarybar, and panel Parts are registered; the sidebar and auxiliary Parts can be toggled,
   and navigation stays at the top of the sidebar. More opens [Customize Sidebar](LAYOUT.md#workbench-topology) for the current mode.
   The Discussions shortcut in the Activity Bar opens the Contacts tab in Code’s right editor pane. Discussion Space in Contacts hosts the channel tree, space membership controls and Calls. Channel actions open shared notes or start and join calls with inherited membership. Notes reuse the Workbench document model and collaboration owners. Channel media requires Desktop. Agent Teams opens the existing Teams sidebar. Projects opens `ProjectsView`, where `ProjectsList` provides search, sorting and project creation. Each project contains goals and file or folder references; the shared Project backend persists them. Materials open through the existing editor and file-picker services. The window composition owns navigation between these surfaces.
   [Artifacts](contrib/artifact/README.md) opens Docs, tables and canvases in the same workbench editor group as asset previews. Docs and tables register their own editor panes. Each spatial editor owns a [viewport](contrib/canvasEditor/common/canvasGeometry.ts) and a [pointer controller](contrib/canvasEditor/browser/controller/canvasEditorInputController.ts). In Design, SidebarPart keeps the Chat list and opens Layers on demand. Each artifact type registers a properties ViewContainer and ViewPane in the shared AuxiliaryBarPart. SessionsPart hosts the conversation when shown. `LibraryView` hosts the registered Library sections in the Custom View Grid. Each canvas document opens in a [CanvasEditor](contrib/canvasEditor/browser/canvasEditor.ts) in the active editor group. Each canvas tab retains its own workspace, viewport and selection. [CanvasWorkingCopyService](contrib/artifact/README.md#canvas-document-lifetime) resolves catalog entries and shares live working copies across panes and operations. `CanvasEditorService` tracks the active visible editor for the Layers and Properties panes. Design automatically saves untitled drafts in the UI profile and writes opened packages back with revision checks; reopening restores the last document. Window shutdown waits for pending canvas saves, including documents without a visible editor. Home keeps the Chat sidebar and hides properties. Canvas views borrow the active editor's document, selection and property controls through the window-scoped canvas editor service. Artifacts and Canvas own no Session state. Document, command, widget and file lifecycle responsibilities, geometry and persistence contracts, supported tools and validation entry points are documented in their owning directories.
   Chat hides the auxiliary bar. Code exposes Files and Changes; opening a file or comparison reveals the retained Workbench editor in the Files pane beside the conversation. Changing the composition hides and restores that editor without closing its files. Session details has been removed.
   IDE and Sessions chat items open through the window-scoped `IChatWindowService`. The Workbench owns the popup, its titlebar, and its editor groups for chats, documents and terminals. A Sessions provider resolves each tab to its retained view. Closing the popup reattaches the views and returns its document and terminal tabs through the editor-group coordinator. On desktop, the chat window restores open tabs, active chat, split layout and bounds after the host loads its session catalog.
   Mobile devices remains unavailable. The Activity Bar context menu changes its position.
   The Sessions titlebar composes the shared BrowserMenubarControl with Sessions menu IDs and visual tokens.
   `SessionsTitleBarContribution` tracks the active title across menu rebuilds. The conversation
   separator appears only for a visible, nonempty session title and stops at the sidebar edge.
   `SessionsTitleBarWidget` renders the title and its actions. Layout actions derive menu context
   keys from the layout and window Sessions service. Code centers the composer for a new session
   and keeps it below the conversation after the first message. The sidebar owns the new-session control.
   Sessions panes meet edge to edge regardless of the IDE layout. Sessions sizes, sidebar visibility, and auxiliary visibility remain
   in Sessions-owned layout storage.
   The account menu opens [Settings](contrib/preferences/browser/sessionsPreferences.ts)
   on the Profile page in a [modal editor](../workbench/browser/parts/editor/modalEditorPart.ts) over the active workspace.
   Close, Escape, and a click on the backdrop all check for unsaved changes before returning focus to the workspace.
   Sessions owns category metadata and search scope. The shared [settings tree](../workbench/contrib/preferences/browser/settingsTree.ts)
   renders the controls, and the configuration service persists changes.
   Workspace, folder and language targets open in the Workbench settings editor.
5. The window Sessions service initializes the catalog. If none is
   active, the Workbench opens one untitled Session shared by Chat and Code. Each draft becomes
   durable when the first message is sent or when the user pins, renames, archives,
   adds it to a project, or moves it to a group. Organization creates a Session
   record without submitting a request; the retained composer keeps its input,
   attachments and choices while the existing model adopts the durable identity.
   After the model catalog loads, a new Code draft captures its model and effort
   from the workspace override, the fixed profile pair, or the last explicit
   Code selection, in that order. Workspace overrides use the source directory
   and host identity. A picker change updates the conversation and the last
   selection for its host. Auto inherits the App Server's configured runtime
   model.
6. The Sessions workbench forwards the visible selections and the active selection to
   `SessionsGridContent`, which reconciles them with retained `SessionView` instances.
   `SessionGridLayout` hosts these views directly in a `SerializableGrid`, without
   document editor inputs, panes, groups or tab title controls. Ordinary opens
   replace the active slot and retain sibling views. The grid owns sash sizes and
   restores Session identities from its saved tree, including migration from the
   former editor-group layout. Focus updates the window's active selection;
   closing a view does not archive its durable Session, and draft materialization
   preserves its view and composer in place.

After `session/catalog/subscribe`, the provider handles `session/changed` by reading
the affected Session through `session/catalog/read`, which reads only its indexed
SQLite catalog rows. A `session/deleted` notification confirms permanent deletion.
Management reports it once to the window so SessionsService can retire its slots
and history even when the row was outside the loaded page. A partial catalog
alone never confirms deletion. The backend marks Agent tree changes in the
notification. Management loads full Session details when opened or when that
tree changes. It never compares a Session
sequence because no such sequence exists.
Durable sequence and gap handling belong to the Thread-backed Chat runtime and
`session/thread/update`.

Session and branch `management` values retain the catalog’s coarse status, activity,
and summary. The sidebar announces the Session status; history labels show each
branch status. Missing branch metadata stays unknown. These values do not change
precise execution status, subscribe to background histories, select a conversation,
or overwrite a draft’s model. Rows retain their DOM identity, focus, scroll position,
and pull-request annotation as management changes.

`session.ts` is the frontend Session product boundary and re-exports the shared
Chat identity and model-reference types. Transport DTO mapping stays private to
the App Server provider. Sessions views consume `ISessionsManagementService`
and the [provider-owned models and pane bindings](SESSIONS.md#domain-model).
Workbench Chat presentation consumes its model
through a view contract and never imports the Sessions product layer.

An untitled Session captures the frontend Workspace when it opens. A single
folder supplies its execution target; a multi-root Workspace asks the user to
choose a folder when the draft becomes durable. An empty Workspace sends no
target. `session/create` carries `executionTarget` (local, SSH or Provider), never the
editor Workspace. App Server stores the execution target with the root Thread
and Session catalog. Existing Sessions keep their own target when another
Workbench hands off a chat. Local targets select a directory runtime; SSH
targets select the configured remote App Server. The frontend workspace summary
displays the stored root and does not grant access.

The composer workspace picker stores the source folder and Dev Container choice
on its untitled Session. Choosing a container does not start it. Materialization
uses the owning provider's host-scoped Dev Container service to prepare the runtime
before creating the durable Session. Concurrent drafts share an in-flight
preparation; the last waiting caller's cancellation stops that preparation.
Failure or cancellation retains the draft and never substitutes its source host.
Container configuration, provisioning and admitted runtime targets remain owned
by the Rust Provider and App Server.

Additional SSH, WSL and self-hosted Tunnel hosts share the renderer's connection
registry. `RemoteAgentHostContribution` owns their child service scopes and
`RemoteAgentHostSessionsProvider` mounts directories from the canonical Sessions
model on the same host connection. Resource authorities retain both the source
host and runtime workspace, including when two containers use the same path.
Main acquires native carriers and relays bytes; each renderer scope owns its
protocol client. WSL uses a discovered WSL 2 distribution and its independently
installed `ash-remote-server`. Tunnel exchanges the authenticated launch URL in
Main and keeps its token only for that window lease. It uses the Web session's
existing directory authorization. Disconnect retires the provider and its file
routes without falling back to another host or stopping the shared daemon.

Desktop Code Chat uses the same provider registry and host-scoped Chat routing
as the Agents window. Opening a conversation link resolves its provider
authority against the current window's connected hosts. The retained composer
uses that provider's models and execution settings, and Session and Thread
identities keep follow-up messages on the originating host.

## Failure and lifecycle semantics

- The renderer never creates a durable Session merely because the window or a
  draft opens.
- A catalog load failure still permits a window-local draft; sending or
  organizing it reports any backend failure when a durable Session is needed.
- Session and Thread mutations remain App Server-owned; management routes
  operations to the provider; the window Sessions service owns only local
  visibility, active selection, focus, and navigation history.
- Chat loading failures expose a history or live-update recovery action through
  the shared Chat widget. Recovery reloads content without sending a Turn or
  consuming the draft; selection changes and disposal retire the old action.
- Archive actions interrupt the Session tree through the management service.
  Restore uses the backend's root-Thread operation and does not restart work or
  restore child branches. Bulk restoration leaves foreground selection and
  drafts with their existing UI owner.
- Session chat popups reuse `IAuxiliaryWindowService`. `SessionsGridContent` moves its retained
  `SessionView` into the popup, preserving the single composer and provider scope.
  Main-window navigation leaves detached chats open; closing a popup returns its
  view to the Agent window. Archive, deletion and parent disposal release the popup.
- Each runtime, Part, retained Chat pane, App Server event subscription, and
  interaction service is disposed with the Sessions window.
- An Electron process has one Sessions window. Opening it from another
  Workbench focuses the existing window and updates its workspace context
  before handing off a chat. Its profile App Server connection remains open;
  Session requests route to their stored local or SSH roots. Closing a Workbench
  leaves the Sessions window open with its most recently selected workspace.
- Returning to Workbench closes the Electron Sessions window and focuses or
  reopens the same workspace, or navigates the browser page to its sibling
  Workbench entry.

## Tests and modification impact

- `test/browser/desktopWorkbench.test.ts` protects fixed topology, required
  Parts, docked Details geometry, and independent editor/detail visibility.
- `contrib/layout/test/browser/desktopLayoutController.test.ts` covers editor restoration ordering, draft materialization and shutdown.
- `contrib/changes/test/browser/sessionChangesEditor.test.ts` verifies that hidden Changes editors ignore late results and reload content when shown.
- `test/browser/sessionFileService.test.ts` protects Session directory routing across
  selection changes, directory moves, and archive. `changesView.test.ts` covers cancellation,
  revision changes and binary files in comparisons.
- `test/browser/sessions-view-service.test.ts` protects selection ownership,
  multi-session visibility, history, stale references, close behavior, and
  draft materialization.
- `test/browser/sessions-part.test.ts` verifies the Sessions-owned primary Part
  passively renders multiple full Chat surfaces and reports focus/close intent.
- `test/browser/chatViewPane.test.ts` and `chatViewPane.startup.test.ts`
  protect the Session-backed regular Workbench Chat and its Agent Sessions list.
- `test/browser/workbenchSessions.contribution.test.ts` verifies the regular
  Workbench's separate Sessions service, Chat navigation, and Turn review registrations.
- `test/browser/sessions-list.test.ts` verifies that list refresh retains buttons,
  focus, and click behavior for unchanged Sessions.
- `test/browser/sessionsAccountMenu.test.ts` verifies account menu actions and
  focus state. [Settings tests](test/browser/sessionsPreferences.test.ts) cover
  category contents and search. [Settings controls](contrib/preferences/test/browser/sessionsSettings.test.ts),
  [sidebar navigation](test/browser/sidebarPart.test.ts) and [title bar controls](test/browser/titlebarLayout.test.ts)
  have dedicated browser tests. [Window layout tests](test/browser/sessionsLayout.test.ts)
  check how the parts fit together across Chat and Code.
  [Toggle tests](../base/test/browser/toggle.test.ts) cover shared input and motion behavior.
  The Sessions window smoke test opens Settings and exercises its controls.
- `services/sessions/test/browser/sessionsManagementService.test.ts` protects
  catalog refresh, provider invalidation, drafts, and operations without
  inventing Session sequence state.
- `test/browser/workspaceSelection.test.ts` protects the frontend mapping from
  empty, single-folder, and multi-root Workspaces to execution targets.
- `test/smoke/areas/sessions/sessions-window.spec.ts` verifies the dedicated
  Electron window, registered Parts, sidebar navigation actions, list search, multiple Grid leaves, close, return flow,
  and system-wide shortcut registration and release.
- `test/smoke/areas/sessions/sessions-code.spec.ts` verifies Files/Changes in Web and
  Electron, all four Editor/Details states, shared session Panel commands, protected managed tabs, file save through the real backend, and state restoration across layout changes and reload.
- `platform/windows/test/electron-main/` verifies reuse,
  close and reopen ordering, resource release, initialization failure, and IPC commands.
- `workbench/contrib/keybindings/test/electron-browser/` verifies shortcut
  selection; `platform/globalKeybindings/test/electron-main/` verifies
  active-window routing, conflict reporting, and release.

Changes to desktop topology belong in `browser/desktopWorkbench.ts`; default sizes
and frame metrics belong in `browser/layoutPolicy.ts`. Changes to window selection
belong in `../workbench/contrib/sessions/browser/sessionsService.ts`; changes to provider
adaptation belong in `../workbench/contrib/sessions/providers/`. Session catalog operations belong in `../workbench/contrib/sessions/browser/sessionsManagementService.ts`. Adding a second layout or
Session model inside a Part would be architectural drift.

## Current limitations and staged evolution

The Sessions Part opens visible conversations in a horizontal row of shared editor
groups; editor drag and drop can arrange them vertically. The complete split tree
and conversation bindings restore when the window reopens, using the shared
EditorPart's layout serialization. Provider grouping,
additional search/filtering and cross-window view-state persistence are
future work. They should extend the Sessions view/layout owners without moving
product policy into base modules or the regular Workbench layout.
