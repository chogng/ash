# Agents Window layout

> **Specification change gate:** Do not update this document for layout bug fixes, styling, dimensions, or action placement. Update it only when part ownership, workbench topology, or a cross-part contract intentionally changes.

## Scope

The Agents Window uses a Sessions-owned workbench layout optimized for agent work. This specification defines stable part ownership, composition, and presentation modes. Per-session capture and restoration are owned by [EDITOR_WORKING_SETS.md](EDITOR_WORKING_SETS.md).

Exact dimensions, styling, action placement, and regression behavior belong in code, design tokens, component fixtures, and focused tests.

## Shared Parts and mode content

Desktop and browser each compose Chat and Code in one Agent Window Workbench. The shared Parts host each mode's sidebar, conversation and editors. Switching mode retains the other mode's conversation selection, drafts and editor groups. Feature pages without a dedicated sidebar use the active mode's conversation sidebar.

The title bar calls `IAgentWindowService.open(mode)` to reveal the mode in place. Electron Main opens or focuses the shared native window for requests from the IDE, the command line and system shortcuts. A handoff selects its destination in that renderer. The active entry supplies `sessions.agentWindowMode` to menus, keybindings and the Activity Bar. The renderer restores the last entry and mode. Navigation order and pins use profile preferences.

Features register views and editor panes, then call `openEntry(descriptor)` to compose them. Document entries select Code by default. Conversation and product editor entries select Chat unless they declare another mode. Shared pages can retain the current mode. The window decides whether to transfer focus during navigation. When it does, the entry can request a target. The default target is the conversation for conversation entries and the editor for other entries.

| Surface                           | Shared host        | Mode-owned content                                                                       |
| --------------------------------- | ------------------ | ---------------------------------------------------------------------------------------- |
| Workspace and connection status   | Title bar actions  | Sessions workspace contribution projects the existing permission and connection services |
| Left navigation and tools         | `SidebarPart`      | Registered `ViewContainer`, its `ViewPaneContainer` and `ViewPane` contributions         |
| Agent conversations               | `SessionsPart`     | Compact Chat view or Code conversation grid                                              |
| Editing and central product pages | `EditorPart`       | `EditorInput` and `EditorPane` opened through `IEditorService`                           |
| Right properties and detail views | `AuxiliaryBarPart` | Registered view containers and views for the current mode or editor                      |

The Agents Window has no Banner Part or reserved notice row. Restricted Mode and its Workspace Trust editor belong to the regular IDE. Agents restores a folder only if it has development permissions and otherwise starts with an empty workspace. Explicit folder selection can ask for development permissions. The Sessions workspace contribution shows authorization retries for explicit selections and connection recovery through title bar actions. These controls read the owning services and do not own another permission or connection model. A terminal connection failure offers a sticky global notification with the existing Reload Window action; startup failures retain the host's recovery surface. Status changes do not move the content or enter saved session layouts. The regular IDE retains its Banner Part and notice producers.

`ViewContainer` registers sidebar, auxiliary-bar and panel content. Central pages use editor inputs and panes for documents, canvases and browsing. Features own their documents and commands. Workbench Parts own placement, resizing, focus and the hosting lifecycle.

Compact Chat opens transcript web links in a retained browser editor group beside SessionsPart. Each Chat entry owns and restores its group independently of Code session working sets. Opening or focusing its browser keeps the Chat entry, source, selection and draft. Entry switches hide the group while retaining live pages; closing its last tab hides the editor area and returns focus to Chat. Main remains the owner of browser page state and storage.

The [window registration](browser/parts/sessionsPartContent.registration.ts) adds [SessionsGridContent](../workbench/contrib/sessions/browser/parts/sessionsGridContent.ts) to the [content registry](../workbench/browser/parts/sessions/sessionsPartContent.ts). [SessionsParts](browser/parts/sessionsParts.ts) implements `ISessionsPartService` for the window. It owns the main [SessionsPart](../workbench/browser/parts/sessions/sessionsPart.ts) and its child service scope, selects the grid by ID and checks the content type before attaching the session model. The frame supplies itself as the content host. Its scope injects the remaining dependencies, including the window's pane factories and navigation delegate. The frame renders the content once, forwards layout, visibility and focus, and disposes it before the scope closes. Removing a registration affects future parts only.

`SessionsGridContent` switches between Chat's compact source view and Code's retained session grid. The view factory binds each source to the shared `ChatWidget` with its composer and transcript capabilities. The window reads durable conversations from App Server. Installed chat sources supply their own records through the shared catalog.

Layout variants arrange these shared hosts differently. Desktop docking and phone navigation can use different layouts. Product pages use the shared editor and view hosts. Conversation-grid ownership remains governed by the Sessions model and its own composition contract, independently of document editing.

[CustomViewGridParts](browser/parts/customViewGridParts.ts) owns the window's [CustomViewGridPart](browser/parts/customViewGridPart.ts). The Part mounts one [CustomViewNode](browser/parts/customViewNode.ts) at a time. The node owns the header, toolbar and scrolling area. Switching views disposes the node and its controls. Projects, Customize and Library keep their browsing state in the window. Opening a catalog leaves the underlying editor group intact.

`ProjectsEditor` hosts project details. Assets and artifact documents open in the active editor group. Chat uses that group with the conversation in a separate SessionsPart. Switching document tabs preserves the current chat and maximized state. Library opens documents in the standalone working set. Opening a document’s conversation restores its [working set](EDITOR_WORKING_SETS.md). `ProjectsView` hosts the project list with sorting and project management controls. The title bar Global Search finds conversations and projects. In Chat, selecting a project replaces the list with its conversations, overview and sources. In Code, the editor keeps the project composer and contributes the project selection to the dock. Threads and Context each register one Auxiliary Bar view container per window. The docked `DesktopAuxiliaryBarPart` reuses both views across Code projects. The shared [working-set controller](EDITOR_WORKING_SETS.md#project-views) restores project tabs, dock visibility and the Threads layout by project ID. A project without saved preferences opens on Threads in List view with the dock expanded. Switching tabs preserves the editor and its draft. Returning to the catalog releases the dock without changing the Files preference. Back to projects restores focus to its list row. The Projects contribution registers the project title as a menu action view item. The window title bar owns its placement and lifetime, and the title reads the active editor’s project presentation. The window-scoped navigation service owns browsing state and the Project backend owns the durable catalog and material references. SessionsPart remains the permanent conversation host. A product page may show it alongside EditorPart when its contributed composition includes Agent work; a page without conversation content hides it.

### Artifacts entries and the project catalog

Artifacts aggregates independently contributed creation tools. Library hosts the gallery. Documents register as editor panes. Layers and properties register as views in their respective view containers. Artifacts owns workspace selection and retained workspace documents. A contribution entry registers capabilities rather than running a window-wide product-mode state machine.

Projects requests the catalog for the active mode through `IProjectService`. The backend owns durable project metadata and file or folder references. `ProjectsViewService` tracks the window's project selection, supplies the same working-set identity to the page and dock, and reads sorting preferences from the profile. The Chat sidebar, project list and project details share one window attachment to the conversation catalog providers. Material types remain inside a project and do not register separate product entries or view containers.

### Artifacts conversation and editor composition

Artifacts keeps the Chat sidebar in its home and editors. The gallery owns the type filter in the Sort and filter menu. Artifacts tool views such as Layers open on demand through the same SidebarPart. Each document opens as a pinned editor in the active group. The window title bar hosts the same tab strip and layout actions as Code, even for a single editor. Add Tab creates a separate document in the current working set. Only a thread-owned working set binds it to that thread. The active editor contributes its document toolbar below the tabs. Switching tabs updates the document title actions and details. AuxiliaryBarPart hosts properties and detail Views. SessionsPart hosts Agent conversations. The [Artifacts Part mapping](../../../docs/design/artifact-workspaces.md#workspace-layout) owns the canvas workspaces' content and task-specific display requirements. Single-purpose AI controls belong with the affected content; they do not introduce another conversation host or selection model.

Customize renders discovery, installed resources, connections and details inside a single Custom View. Its header holds category and collection controls. The workspace sidebar keeps its current navigation and expanded groups. General Docs are built into the Agent Window. IDE editor extension discovery and management open in the standalone IDE with the requested filters. The originating Sessions window stays open.

Artifact details use SidebarPart for Artifacts navigation, SessionsPart for conversation and EditorPart for the artifact. Each entry supplies a properties ViewContainer for the active artifact. The shared DesktopAuxiliaryBarPart follows the editor tab. Window layout owns the requested width and visibility. The editor hides details when they cannot fit. Ask Ash opens the conversation beside the Design editor. Handoff to Ash Code creates a Code draft with the artifact attached and keeps the artifact open in Chat.

Feature entry descriptors must express the retained product editor and conversation visibility independently. IAgentWindowService applies that composition without switches over Artifacts workspace names; the concrete desktop layout owns placement, resizing and focus geometry. Showing or focusing the conversation keeps Artifacts selected in the Activity Bar and keeps its EditorPane active. This is a composition of the existing Parts, not another window Grid or a new Part per workspace.

Maximizing an artifact temporarily hides SessionsPart and leaves the sidebar and editor's dock in place. Restoring the split uses the remembered conversation width. Closing the artifact area switches back to the workspace's conversation entry and keeps the product editor available to reopen.

Sessions services and SessionsPart retain conversation identity, selection, live widgets, drafts, attachments and execution state. Artifacts's editor and working copy retain document identity, edits, history and save state. Features associate document and conversation identities through their owning contracts; a side View borrows the same editor content and selection. Selecting a project file in the Chat sidebar shows EditorPart as the only central content. Selecting a conversation returns to SessionsPart and retains open file tabs. Explicitly showing Chat beside the file selects its associated conversation through the Chat source or opens an independent draft. The source owns draft and conversation restoration, account scoping, and migration of the document association when the first submission materializes the draft. Unrelated navigation does not rebind the document. Showing, hiding or switching these hosts does not duplicate either model, discard unsent work, cancel a running Turn, archive a conversation or close a dirty document. Actual close and shutdown retain the existing save/discard/cancel lifecycle.

Code hosts the shared Terminal view in a bottom PanelPart and uses TerminalEditor for terminal tabs. The terminal service owns both presentations. New terminals open at the location selected in General, which defaults to the bottom Panel. Presenter notes, bulk content tables, CMS editing and running previews remain content of the relevant EditorPane. ActivityBar owns the Artifacts product entry; Artifacts lists seven file types and opens each file in its editor; the canvas is their editor presentation area, not a workspace. TitlebarPart keeps window navigation and window-scoped actions.

Implementation must verify the composed entry path, independent host visibility, Artifacts selected state, retained editor and conversation state, focus and size restoration, and narrow-window behavior using Playwright in Browser, Electron UI and Electron. This specification records the target contract, not completed behavior tests.

### Activity Bar entry switching

Sessions uses the same view-container activation mechanism as the regular VS Code Activity Bar. VS Code's ordinary container icons select sidebar content while retaining the active editor. A Sessions feature command can also select its central editor and details container through a shared entry descriptor.

```text
Activity Bar icon
  -> feature entry command
  -> IAgentWindowService.openEntry(descriptor)
     -> IViewsService: open registered sidebar and details container IDs
     -> IEditorService: open the feature's EditorInput / EditorPane
     -> Workbench layout: apply shared host visibility
```

A Sessions sidebar destination opens one `ViewContainer` with one `ViewPane`. The sidebar merges the view's title and actions into the container title row. A feature supplies its container IDs and central content to `IAgentWindowService`, which opens the containers through `IViewsService` and central editors through `IEditorService`. Shared container activation stays feature-neutral. Features own Artifacts workspaces and project selection.

Activity Bar owns its icons, activation commands and selected-state display. It does not own editor inputs, documents, Part geometry or another selection store. The layout service publishes the feature's contributed context key after opening its entry. Ordinary View focus or Project selection changes do not select another window entry.

Entry switching reuses the existing Parts, container instances and editor lifecycle. Their existing owners preserve document edits, feature state, editor working sets and the active conversation. The layout service retains only the active host descriptor and layout preferences.

### Implementation decisions

SessionsGridContent owns one conversation grid. Each Session has one ordinary slot, and
explicit side opens can retain a second Thread of that Session in its own slot.
The visible slots and active Thread persist with the workspace. Code and native Chat
use the shared Chat widget with separate input layouts. Entry navigation selects
the presentation through `ISessionsConversationService` before revealing or
focusing the Part. The grid stays mounted while each mode attaches its own
conversation. Switching modes restores the selected conversation and its draft,
including unsent text and attachments.

Feature commands own entry selection. The shared layout service stores the active entry's layout descriptor and applies its contributed Activity Bar context key. It has no enum or switch over product names. Focusing SessionsPart keeps the composing entry selected, including Code and Artifacts; focusing a View or changing the selected project does not select a different window entry.

SessionsPart remains the shared Agent conversation host, including its multi-session grid. Code and Artifacts compositions can show SessionsPart beside EditorPart; chat surfaces do not become document editor groups. Artifacts and Projects enter the shared EditorPart lifecycle. Switching a mode activates retained content without closing other tabs, discarding edits, recreating chat widgets or replacing document models. Actual close and window shutdown continue to use the existing save/discard/cancel checks.

Feature commands supply central content and optional sidebar and auxiliary ViewContainers together. Pages without a dedicated sidebar use the active mode's chat or session list. Views consume the active document and selection from their owner. Scheduled shows Chat and Code task cards followed by run history in a single scrolling Custom View. Closing a Custom View restores the underlying page navigation. Projects uses the same retained editor for the list and the selected project.

Part widths, editor-group geometry and user visibility preferences belong to their layout owners and survive mode changes. Session working-set restoration applies only to session document groups; retained product-page tabs and SessionsPart must remain alive. Editor group capability stays available rather than being disabled to enforce the former window split.

The implementation uses the existing `browser/workbench.ts`, `browser/desktopWorkbench.ts`, `browser/parts/sidebarPart.ts`, the retained Parts under `browser/parts/`, Artifacts and Projects page modules, and the editor working-set service. Shared editor-group hosting changes belong to the existing Workbench editor and editor-service modules. Contribution registries own mode content; shared Parts must not import Sessions or product contributions. SessionsPart is a permanent base Part because Agent conversations have a distinct identity and lifecycle from document editors. Behavior tests cover mode commands, tab activation, retained drafts/documents, containers, default side widths and resizing in Web and Electron.

## Layout implementation boundary

Sessions supports multiple intended layout families over the shared Parts. Shared services, retained Parts and disposal belong to `Workbench`; each concrete layout owns their arrangement, grid topology, geometry, visibility mapping and size restoration. A concrete layout belongs in its own implementation file when those responsibilities differ. Desktop-specific rules stay in `desktopWorkbench.ts` rather than accumulating in the shared `workbench.ts`.

| Owner                             | Responsibility                                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `browser/workbench.ts`            | Shared window lifecycle, service assembly, Part creation and initialization order                      |
| `browser/workbenchFactory.ts`     | Prepare window resources and select a supported concrete workbench at startup                          |
| Concrete workbench and layout     | Own the selected layout's Part containment, grid geometry, visibility mapping and persisted dimensions |
| `browser/layoutPolicy.ts`         | Supply shared appearance metrics and initial sizes                                                     |
| `IAgentWindowService`             | Select product content, apply feature entries and restore the active entry                             |
| Layout controllers and strategies | Restore document working sets, project views and dock visibility                                       |
| Sessions services and Parts       | Own conversation identity, selection and content independently of the selected window layout           |

Code composes independent tool EditorParts through the Sessions EditorParts coordinator. The docking and layout ownership contract is described under [Editor presentation](#editor-presentation). Terminal and Browser services retain their runtime models; Sidebar, SessionsPart and product properties keep their existing window roles.

Layout family and runtime are separate choices. Browser and Electron windows can use the same desktop layout. Chat, Code, Collaboration, Projects and Artifacts are compositions within that layout; changing pages does not by itself require another Workbench subclass. A separate implementation is justified by different Part containment, geometry or lifecycle, not by a page name or file length. Common mechanisms remain shared, and layout variants consume the same Sessions services without creating another conversation or selection model.

VS Code's Sessions `DesktopWorkbench` and `MobileWorkbench` split provides a reference for this responsibility boundary. Its regular Workbench also separates layout into `layout.ts`. Ash should preserve clear ownership for its own layouts; matching the upstream class hierarchy is not itself a design requirement.

## Workbench topology

The window retains one instance of each Part. Mode commands select the content and visibility of those hosts.

The Sessions Web entry selects [MobileWorkbench](browser/mobileWorkbench.ts)
on iOS or Android below 640 CSS pixels. Electron and all other Web windows
use [DesktopWorkbench](browser/desktopWorkbench.ts). Both use the same
[Workbench](browser/workbench.ts) for service setup, restoration, Part
construction and shutdown. The desktop layout has the following structure.

```text
Window
├── Transparent title bar overlay
└── Full-height Grid
    └── Sidebar | Sessions Part | Custom View Grid | Editor | Auxiliary Bar
```

`DesktopWorkbenchLayout` places the title bar over the full-height columns. SessionsPart, the Editor Area and CustomViewGridPart paint to the window edges. Their nested views start below the window controls and receive the remaining height. The Grid owns horizontal resizing, including the boundary between the conversation and editor. The window uses those same column widths for its compact layout budget.

The window Auxiliary Bar shares a full-height divider with the primary column. Its view body starts below the window chrome. The Auxiliary Bar hosts the Entity details title and its projected close action at the same height as the window title bar. The main title bar and its actions follow the primary column width as the Auxiliary Bar opens, closes or resizes. Code tool headers dock within the primary column when the editor is split beside the conversation.

The workbench omits the standard Activity Bar, Status Bar and Banner. Its Sessions Activity Bar runs registered product commands. Part positions are fixed by the Agents Window rather than user settings.

Contributions register localized titles, icons and commands in `Menus.ActivityBar`.
`ActivityBar` owns profile-scoped command order and presentation. Selected
items follow the entry context published by the Sessions entry service. Focusing a conversation inside Code keeps Code selected.
`SidebarPart` places a `MenuWorkbenchToolBar` backed by `Menus.SidebarFooter`.
Feature owners register custom action views with the window's
`IActionViewItemService`. The Accounts button appears in the sidebar footer by default.
Chat and Code share the profile preference `workbench.activity.showAccounts`.
The navigation context menu can restore the button when the footer is empty.
Navigation is a single list at the top of the sidebar. New Chat or New Session
always comes first. More stays last and opens Customize Sidebar for the
remaining items. The profile stores their order
and pin overrides independently for Chat and Code. Opening an item in the
dialog activates it without changing its pin.

Both workbenches open, hide and focus view containers through
`IPaneCompositePartService`. Sidebar and Auxiliary Bar retain their
`PaneComposite` instances. Feature contributions supply entry composition to `AgentWindowService`. `BaseLayoutController` restores Code document groups and `DesktopMainEditorPart` owns docked Details.
`DesktopMainEditorPart` starts with one editor group. The same group hosts product pages, artifacts and document editors. `ISessionsService` owns the conversation selection, visible arrangement and navigation history. Changing the editor layout keeps the conversation in `SessionsPart`.

| Part             | Ownership                                                          |
| ---------------- | ------------------------------------------------------------------ |
| Title bar        | Window navigation and window-scoped actions                        |
| Sidebar          | Sessions list and Sessions-owned sidebar views                     |
| Sessions Part    | One or more visible session surfaces                               |
| Editor           | Code documents, project details, assets and artifact documents     |
| Auxiliary Bar    | Properties and detail Views for the active product editor          |
| Custom View Grid | Projects list, Customize, Library home and other contributed views |

Artifact detail entries use optional conversation visibility for standalone editing and visible conversation scope for Chat. They provide `detailsContainerId` when they have a details view. IAgentWindowService applies the [Artifacts composition](#artifacts-conversation-and-editor-composition) and DesktopWorkbenchLayout remembers the supporting conversation width. Projects keeps the Chat sidebar visible on both list and detail pages. Switching content keeps workspaces alive; the existing working-copy and shutdown services still check save/discard/cancel for hidden dirty documents. Session working sets exclude product-page inputs.

`SessionsPart` hosts `SessionsGridContent`, which retains the live conversation views. Workbench `SessionGridLayout` owns their split geometry. These views are independent of document editor groups and of the chats inside an individual session.

## Grid behavior

The main workbench grid is non-proportional. Its primary surface absorbs changes in available space. In Artifacts workspaces the editor is primary and the supporting conversation and side panels retain their requested widths.

In Chat and Code, `DesktopWorkbenchLayout` owns one split between the conversation and the side pane. The pane docks on any edge and starts on the right. Both modes share the edge and retain separate width and height proportions across tools, sessions and window reloads. Each split starts at half the available space below the title bar. Changes to navigation, window size and minimum sizes can temporarily constrain the split without replacing the user's preference. The editor group Grid and the file list keep their own layouts.

The shared EditorPart used by Sessions retains user-established proportions even when a narrower composition temporarily clamps leaves to their minimum widths. The preferred widths are restored when the available area grows again.

Files navigation is laid out inside its owning Editor Group. AuxiliaryBarPart remains an independent properties host for product editors; Code file navigation does not move or resize that Part.

## Sessions Part

Each visible session has one Sessions-owned view. The view presents the active chat for that session and scopes commands, menus, and context keys to the represented session.

The Code Auxiliary Bar shows one current conversation title and a history switcher instead of conversation tabs. History includes untitled drafts and active session threads. Switching retains their live widgets and composers; Session services own selection and lifetime. Document tabs continue to use WorkbenchTabsControl. Both surfaces consume the shared theme and Part geometry.

SessionsPart consistently hosts conversations in SessionView, including restored chats and chats opened through navigation or external entry points. The sidebar selects the session; the conversation has no document editor group, EditorInput, EditorPane or tab title control.

SessionsPart draws the conversation outline around its entire grid, including split conversations.

The Close Session command closes the active visible session through ISessionsService. Closing an untitled session also clears its saved input draft; closing a durable session does not archive it. The command is available from the Sessions window's Command Palette without a tab close control.

In the side-by-side presentation, ordinary opens replace the active group's conversation and retain its siblings. Explicit side-by-side opens add a group. Ash intentionally uses this policy instead of VS Code Agents' transient and pinned slot search.

`ISessionsService` owns:

- visible-session identity and order;
- the active visible session;
- which chat is active in each session;
- restoration of the visible arrangement.

`SessionsGridContent` renders that model. Stable slot identities belong to the visible-session model. Ordinary replacement transfers the slot to the new session. Retained sessions keep their views and live chat widgets across movement, reordering, and arrangement changes.

Opening and closing operate through `ISessionsService`. `SessionsGridContent` reconciles its visible selections into SessionViews. Workbench `SessionGridLayout` owns the SerializableGrid of those live views, split geometry and user sash sizes. This follows the VS Code Agents separation between session views and document editors. Ordinary opens replace the active slot; opening an already visible Session focuses its existing view. Ash retains its replacement policy rather than introducing VS Code's transient and pinned slot search. Structural edits preserve unaffected branches, live inputs and focus. Explicit reordering lays out the requested order horizontally. Document tabs and document drops remain owned by the separate EditorPart.

Ash persists Session bindings, all untitled identities and the active selection in
`sessions.viewState` version 2. `sessionGridState.ts` reads and writes geometry
under `sessions.gridState`. Version 4 stores the serialized Grid with Session
identities in the leaves. The reader migrates version 1 horizontal widths,
version 2 editor-group bindings and version 3 split trees.
Restoration reuses live views and keeps the complete saved tree while providers
resolve pending Sessions; explicit navigation can supersede that restoration.
Maximization remains an intended extension described by this specification;
current implementation limits are listed in the README.

DesktopWorkbenchLayout applies Part visibility. DesktopMainEditorPart applies the active editor’s Details layout.

## Editor presentation

Agents windows use the desktop detail layout on Electron and Web.

`DesktopWorkbenchLayout` composes the window's outer Parts. `DesktopMainEditorPart` owns one Workbench editor Grid for Files and Changes, Browser (Preview), Terminal, Side Chat, Search, product pages and artifacts. Each `EditorGroup` owns its toolbar, tabs and tool context. The Workbench group finder reuses an open resource or opens it in the active group. Explicit group destinations take precedence. Splitting a terminal opens a new shell beside its source group. A Side Chat tab renders a `SessionSideChatEditor`. Search uses the shared Search Editor pane.

When a single group spans the editor area's full top edge, the window title bar hosts that group's tab strip if space allows, including when other groups sit below it. Other groups show their tabs inside their panes. For a terminal, the editor actions follow the hosted tabs and the pane drops its header row. Other editors keep their commands and breadcrumbs in the pane. `DesktopWorkbenchLayout` reports the editor boundary to `TitlebarPart` so the conversation title and its actions stay alongside the conversation. Product pages can project their page-specific controls into the title bar.

In Code, Add Tab in an occupied tab strip opens Files, Changes, Terminal, Search, Side Chat, Browser and Contacts in that strip's editor group. The Discussions shortcut opens Contacts while keeping the session list and current conversation visible. Contacts hosts the discussion space, channel navigation and calls. An empty group opens its first tab in place. Each working set preserves the group membership of its tabs. In **Settings > Code**, turn on **Session Activity Bar** to show shortcuts for Changes, Files and, when the browser service is available, Browser. The same Code tools are available in drafts and saved sessions. The **Position** context menu switches between **Floating** and **Docked** (`sessions.sessionActivityBar.fixedColumn`). The floating strip starts beside the conversation grid. Drag its grip vertically or double-click to reset its position. It stays anchored to the nearer edge when the window resizes. The docked strip has no grip and reserves a column outside the editor below the title bar. An empty or hidden strip takes no space.

`BaseLayoutController.registerSidePaneToggleAction` registers Toggle Side Panel during the layout contribution’s BlockRestore phase. `AgentWindowService.runForCurrentEntry` queues the operation with navigation and skips it if the entry changes. The action calls `IAgentWorkbenchLayoutService.toggleSidePane` to update the split.

Opening the side pane without visible tools reveals an empty editor group without moving focus to its first Add Tab card. The Sessions editor contribution supplies its Add Tab menu to Workbench `EmptyEditorGroupAddTab`. The editor group mounts the cards and owns their lifecycle. The cards and tab strip resolve the same registered actions against their editor-group context. Chat window editor Parts inherit the empty-state factory from the main editor host and supply their own window and group context. The Files tab, Add Tab, Command Palette and keyboard shortcuts use the registered file actions. Show Files opens the Files tab and, in Code, the docked Explorer. Search Session Files captures the current session workspace, closes when that scope changes, and opens a document only after a result is accepted. Chat opens results in the conversation's active group.

The selected Changes tab exposes its scope and diff commands in the shared editor group.

The Changes header toggles the Workbench changed-files list in both layouts. The editor owns the split and reveals selected files in the current comparison. The independent Changes view in the Auxiliary Bar uses the same Workbench list and list or tree preference.

SessionsGridContent exposes the Session Rail toggle beside the active Code conversation title. The rail follows the conversation pane's lifecycle and hosts branch actions, pull requests, and checks.

### Editor group placement

Code supports Workbench split commands and tab drops at group edges. For example, splitting down can keep Changes and Browser in the upper group and Files and Terminal in the lower group. Each group keeps its own selected tab. Closing the last tab in a split follows the Workbench empty-group setting. The last group remains available for new tabs. Chat presents a single group.

Code and Artifacts share [EditorHeaderControl](../workbench/browser/parts/editor/editorHeaderControl.ts). The group supplies a slot before creating each pane. [EditorPane.createEditorHeader](../workbench/browser/parts/editor/editorPane.ts) creates one container per pane, manages its visibility and focus, and keeps an inline position for hosts without a header. Compact and modal hosts can borrow the pane’s title controls. Switching tabs preserves controls such as the formula input and browser address field.

The group activates one [EditorToolbar](../workbench/browser/parts/editor/editorToolbar.ts) for `Menus.SessionsEditorTitle`. Commands use the group ID by default. A pane can call `header.contribute` with a scoped context, command target, controls and live secondary actions. Switching panes releases the previous menu subscription. A detached window keeps its menu until it returns the controls. More Actions combines overflow and document actions, resolving current document state when it opens. A pane can reserve width for adjacent controls. Wrapping controls such as Search can grow the row.

The window and `DesktopMainEditorPart` share one `DesktopAuxiliaryBarPart` and one Sessions view registry. `DesktopDetailPanelCoordinator` docks the bar inside the main editor’s content bounds and selects Files, a project tab or the active artifact’s properties container. The Code workspace and each artifact entry retain their own visibility preferences. `DockedAuxiliaryBarController` sizes the editor and bar together. In floating mode, `FloatingDetails` overlays the same bar without shrinking the editor. Drag the header or use the arrow keys to move it. Home resets its position. Changes uses its own file list, docked on any edge or displayed in the same floating frame. Its position defaults to the right and is saved separately from Files.

Session working sets store the Workbench Grid, group membership, split proportions, tab selections and active group. Each restored group receives a window-wide numeric identity. Legacy `toolParts` snapshots discard empty placeholders. Chat combines legacy groups in one strip. Covering entries temporarily hide the document tabs and preserve the Code splits. BrowserView initializes before restoration, and the terminal service owns the terminal models.

The durable state and transition catalog lives in [DESKTOP.md](DESKTOP.md). Working-set restoration and Part behavior are covered by the tests linked in [Editor working sets](EDITOR_WORKING_SETS.md#tests).

Code documents must be opened through `IEditorService`. Sessions-specific presentation must not bypass editor service behavior by opening directly on an editor group.

Chat input status-pill composition is owned by the shared workbench `ChatInputPills` and `StandardChatInputPillSources` components. The Agents Window and Agent Host editor/panel surfaces supply observable data adapters and their allowed pill kinds only; ordering, per-kind presentation, visibility, context menus, keyboard behavior, compact layout, and lifecycle rendering must not be reimplemented per surface. Per-kind visibility preferences belong to `ISessionChatPillVisibilityService`; data adapters apply them before supplying pill data and option actions to the shared renderer.

Session providers register internal per-session directories as resource label homes. URI labels render as `<home label>/<relative path>`, and breadcrumbs render the same home label as their root segment. Without a matching home formatter, existing URI-label and breadcrumb behavior is unchanged.

## Custom views

`ICustomViewService` owns the active contributed full-surface view.
`CustomViewGridPart` is a passive retained Part; Workbench drives its descriptor,
visibility and explicit-open focus. The desktop Grid keeps a hidden `customview`
leaf alongside its normal content. Custom-view visibility is transient and does
not overwrite the underlying entry's desired visibility or saved dimensions.
`CustomViewNode` owns the mounted page, including its header, scrolling body,
focus and the lifetime of the contributed content.

A custom view temporarily covers the workspace's conversation, editor, Auxiliary Bar, and Panel. The title bar retains its normal navigation behavior. Ordinary custom views use the independent grid leaf and can supply a sidebar container.

Settings opens in the Workbench modal editor group. Its sidebar belongs to the dialog and moves above the content on narrow windows. The pane applies the requested category and search before the dialog opens. It creates controls for visited categories and for global search, then keeps their drafts until the editor closes. A preview can cover the pane without changing the workspace layout or closing Settings.

Explicit session and chat open actions dismiss the active custom view. Reactive fallback opens driven by session or chat lifecycle changes preserve the custom view while reconciling the hidden Sessions grid.

## Part lifecycle

The Workbench chat-window service registers each popup's chat, editor and terminal parts with the editor-group coordinator. A side pane can transfer its active editor group to a popup without moving the conversation. The popup gives its full area to the editors and terminals until a chat opens. The Sessions provider resolves tab resources against retained views. `SessionsGridContent` owns those views and their grid placeholders. `BaseLayoutController` restores the main window’s editor working set. EditorParts keeps popup groups independently. Returning a popup selects its active chat when present, waits for the destination working set, then moves its editors and live terminal tabs. Desktop startup restores chat resources and editor working sets from workspace storage after the session catalog is ready.

The workbench:

1. creates the fixed grid and part instances;
2. restores persisted workbench part sizes and visibility;
3. starts editor working-set restoration for Code and the embedded workbench;
4. reacts to visible-session, editor, and contributed-view state;
5. persists state through the owning services during shutdown.

Part instances and listeners are disposables. Repeatedly created per-session or per-view state is owned by a scoped disposable store.

## Editor working sets

BaseLayoutController restores editor state for the active Session or Thread. EditorParts owns live group bindings and tool geometry. DesktopWorkbenchLayout arranges the window Parts. See [Editor working sets](EDITOR_WORKING_SETS.md) for persistence and test coverage.

## Mobile boundary

The Web page makes one [layout choice](browser/layoutPolicy.ts) before
splash paint and passes it to the window factory. Rotation, resizing and the
soft keyboard keep the selected layout. An embedded window without a supplied
choice measures its container at startup, falling back to its owner window.

`MobileWorkbenchLayout` keeps the existing Parts and places one below
[MobileTitlebarPart](browser/parts/mobile/mobileTitlebarPart.ts). The header
opens the sidebar, switches Ash and Code using the shared mode control and
runs the existing New command. The full-width drawer covers the conversation.
Opening a conversation closes the drawer. The shared Sessions grid presents
one active view while retaining the other slots and drafts.

The drawer uses the shared session search and the title uses Quick Input
to switch between threads of the selected session. The window registers
[MobileOverlayPresentation](browser/parts/mobile/mobileOverlayPresentation.ts)
on its own root. It places menus, pickers and dialogs above the keyboard
without replacing their controllers or saving desktop picker coordinates.
A conversation change dismisses its transient pickers. Dialog cancellation
goes through the dialog owner, and inline approvals require a decision.

[MobileNavigationStack](browser/mobileNavigationStack.ts) handles drawer,
detail, menu, quick input and dialog dismissal. It adds a same-URL browser history
entry while a layer is open. At the conversation root the browser owns Back.
[MobileVisualViewport](browser/parts/mobile/mobileVisualViewport.ts) sizes the
window to the visible part of its host at normal scale. CSS applies safe areas.

Code review uses the existing editor Part. The phone header shows the active
thread's change count, then borrows the visible Changes pane's scope, file
picker and fold commands. The pane selects a read-only inline multi-diff and
releases hidden comparisons. The Sessions Part saves the reading position
while its transcript can still be measured.

Mobile uses workspace `sessions.mobile`. The hosted entry isolates workbench
storage in the paired tab and resets it for each new pairing. The phone
controller keeps working sets separate and skips desktop split persistence.
The drawer and other temporary layers are never saved as desktop geometry.
The [browser host](../workbench/browser/web.host.ts) binds phone lifecycle
events to the shared connection recovery controller. The title bar reflects
its state while the composer waits for the current thread to reconnect.
See [device access](../../../docs/design/mobile.md#access-from-another-device)
for pairing, expiry and revocation.

## Contributions and loading

Layout contributions register through the appropriate `sessions.*.main.ts` entry point. Shared workbench code should change only when the capability is useful outside the Agents Window; Sessions-specific policy stays under `vs/sessions`.

Shared Chat services and editor contributions load through `chat.shared.contribution.ts`; each renderer host registers its own window actions. Runtime Browser integration starts after the window's editor and view services are registered.

## Change policy

Update this specification only when part ownership, grid topology, presentation families, or a cross-part invariant changes. Do not update it for:

- pixel values, styling, icons, or action placement;
- individual view or editor behavior;
- bug narratives and rejected implementations;
- per-session restoration scenarios already owned by controller rules and tests.

## Related specifications

- [Documentation index](README.md)
- [Sessions architecture](SESSIONS.md)
- [Editor working sets](EDITOR_WORKING_SETS.md)
- [Desktop scenarios](DESKTOP.md)
