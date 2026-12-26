import { IAutomationService } from '../../../../services/automation/common/automationService.js';
import { scheduledMessages, SessionScheduledRequestsCard } from './sessionScheduledRequestsCard.js';
import { SessionsListNotification } from './sessionsListNotification.js';
import { updateSessionIndent } from './sessionsListIndentGuides.js';
import { SessionsListNotice } from './sessionsListNotice.js';
import { SessionsListStateStorage } from './sessionsListStateStorage.js';
import type { IPendingSessionSection } from './pendingSessions.js';
import { getActiveSessionById, ISessionsManagementService } from '../../common/sessionsManagement.js';
import { SessionRepositoryGroups } from './sessionRepositoryGroups.js';
import { artifactBindingKey, artifactSessionBindingKeyPrefix, getThreadArtifactBindings, onDidChangeDraftArtifactBindings } from '../../common/artifactSessionBinding.js';
import { getArtifactIcon, getArtifactTitle } from '../artifact/artifactKindPresentation.js';
import { assertDefined } from '../../../../../base/common/types.js';
import { IContextKeyService, type IScopedContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { AgentWindowModeContext, ChatNavigationSelectedContext, CodeConversationPageContext } from '../../common/sessionContextKeys.js';
import { ISessionsListModelService, type ISessionsListRecentItem, type ISessionsListTreeNode, type SessionListTarget, type SessionGrouping } from '../sessionsListModelService.js';
import { Action, Separator, SubmenuAction, type IAction } from '../../../../../base/common/actions.js';
import { ISessionSectionOrderService } from '../../../../services/sessions/browser/sessionSectionOrderService.js';
import { projectForFolder, readLocalProjects, unassignedCodeFolder, workspaceFolderKey } from '../chat/sessionWorkspaceProjects.js';
import { WorkbenchToolBar } from '../../../../../platform/actions/browser/toolbar.js';
import { getFlatContextMenuActions } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { getSessionGroupIdOfSection, getSessionGroupSectionId, ISessionGroupsService, type ISessionGroup } from '../sessionGroupsService.js';
import { CHANGE_SESSION_GROUP_APPEARANCE } from './sessionGroupAppearancePicker.js';
import { addDisposableListener, getWindow, h, isHTMLElement, isNode } from '../../../../../base/browser/dom.js';
import { setAriaAttribute, status } from '../../../../../base/browser/ui/aria/aria.js';
import { ButtonActionViewItem } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { ContextViewHideReason } from '../../../../../base/browser/ui/contextview/contextview.js';
import { observeResize } from '../../../../../base/browser/observer.js';
import { appendIcon, getRegisteredIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { onDidChangeLanguage, localize } from '../../../../../nls.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { Event } from '../../../../../base/common/event.js';
import { AbstractDisposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { captureAnimationTarget, triggerConfettiAnimation } from '../../../../../base/browser/ui/animations/animations.js';
import { createProjectContinuationAction, projectContinuationTarget } from '../projectContinuation.js';
import { getSessionsListEntries, sessionSortTime } from './sessionsListFilters.js';
import { startRowRename } from '../parts/titlebar/inlineRenameInput.js';
import { sessionListProjectActions, sessionProjectOrganization, type SessionListOrganization, type SessionListProjectOrganization } from './sessionProjectActions.js';
import { DomWidget } from '../../../../../platform/domWidget/browser/domWidget.js';
import { ISessionsService } from '../sessionsService.js';
import { OPEN_SESSION_COMPARISON_COMMAND_ID } from '../../../../common/sessionComparisonConstants.js';
import { IGitHubService } from '../github/githubService.js';
import { getPullRequestLabel } from '../github/pullRequestIconStatus.js';
import { getHighestPriorityPullRequestIcon } from '../../../../common/chatPullRequest.js';
import { sessionManagementLabel, getSessionListStatus, getSessionsAggregateStatus, reorderChildren, sessionBucket, sortSessions } from './sessionsListHelpers.js';
import { getMainChat, isInlineFollowUp, type IChat, type ISession, type SessionManagementInfo } from '../../../../services/sessions/common/session.js';
import { getSessionWorkspaceDisplayInfo } from '../../../../services/sessions/common/sessionWorkspaceDisplay.js';
import type { ThemeIcon } from '../../../../../base/common/themables.js';
import { colorCssVariable } from '../../../../../platform/theme/common/colorUtils.js';
import { autorun, derived, observableFromEvent, type IObservable } from '../../../../../base/common/observable.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { WebAppServerUnavailableError } from '../../../../../platform/agentHost/browser/disconnectedAppServer.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { ICustomViewService } from '../customView.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { projectFolders, IProjectService, type ProjectSummary } from '../../../../../platform/projects/common/projectService.js';
import { SHOW_ASH_CHAT_COMMAND } from '../../../../services/sessions/common/chatWorkspace.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { ARCHIVE_PROJECT_COMMAND, NEW_CODE_SESSION_IN_PROJECT_COMMAND, confirmProjectDelete, readCatalogProjectEdit, renameProject, bindProjectMenuContext, type SidebarProjectMenuTarget, type ChatProjectEdit } from '../projects/projectsActions.js';
import { validateProjectName, IProjectsViewService, type CatalogProjectAppearance } from '../projects/projectsView.js';
import { WorkbenchList } from '../../../../../platform/list/browser/listService.js';
import { sidebarListStyles, trackPointerFocus } from '../parts/sidebar/sidebarRenderers.js';
import { type SessionShortcut, SessionShortcutListDelegate, SessionShortcutListRenderer, rowMoreAction, SessionListSection, type SessionListSectionKind, collapseRenderers, SessionListRowRenderer } from './sessionsListRenderers.js';
import type { ObjectTreeElement, ObjectTreeNode } from '../../../../../base/browser/ui/tree/objectTreeModel.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import type { IContextMenuDelegate, ContextMenuAnchor } from '../../../../../base/browser/contextmenu.js';
import { Menus } from '../menus.js';
import type { SessionsCatalogAccessibility, SessionsCatalogListInput, SessionsCatalogProject, SessionsCatalogProjectOperations, SessionsCatalogRow } from './sessionsCatalogList.js';
import { cancelOnDispose, CancellationToken } from '../../../../../base/common/cancellation.js';
import { raceCancellationError, RunOnceScheduler } from '../../../../../base/common/async.js';
import { ISessionProviderScopeService } from '../sessionProviderScope.js';
import { DropdownMenuActionViewItem } from '../../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { conversationMenuActions, sessionCopyOperations, type ConversationMenuOptions, automationVisibilityActions, sessionSortActions } from './sessionsListActions.js';
import type { SessionsViewSelection } from '../../../../services/sessions/browser/visibleSessions.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import type { Icon } from '../../../../../base/common/icon.js';
import { SessionLeadingIcon } from '../ui/sessionLeadingIcon.js';
import { SessionListPreview, type SessionListPreviewContent } from '../sessionHoverContent.js';
import { IHoverService } from '../../../../../platform/hover/browser/hoverService.js';
import { LocalChatSessionUri } from '../../../chat/common/model/chatUri.js';
import { IAgentSessionActionsService } from '../../../chat/browser/agentSessions/agentSessionsService.js';
import { buildSessionsListModel, createSessionListRows } from './sessionsListModel.js';
import { SessionsListTree } from './sessionsListTree.js';
import { attentionSection, recentRowKey, sessionKey, threadKey } from './sessionsListCommon.js';
import { ObjectTreeElementCollapseState } from '../../../../../base/browser/ui/tree/tree.js';
import type { URI } from '../../../../../base/common/uri.js';
import { BlockedSessionReason, IBlockedSessionsIndicatorService, type IBlockedSession } from '../blockedSessions.js';

const codeFolderProjectMigrationKey = 'sessions.code.folderProjectsMigrated';
const createCodeProjectAction = 'sessions.list.createCodeProject';

const quietSessionIcon = Lxicon.circle;

export type SessionsListPresentation = 'chat' | 'code' | ({
	readonly pendingSections?: IObservable<readonly IPendingSessionSection[]>;
} & (
	| {
		readonly createProject: () => Promise<void>;
		readonly editProject: (id: string, restoreFocus: () => void) => Promise<void>;
		readonly manageProjectBots: (id: string, restoreFocus: () => void) => Promise<void>;
	}
	| { readonly createChatProject: () => Promise<void>; readonly openProjectChat: (id: string) => Promise<void>; }
	| { readonly openCommand: string; readonly activeContext: string; }
	| {
		readonly catalog: SessionsCatalogListInput;
		readonly openProjectChat?: (id: string) => Promise<void>;
		readonly createChatProject?: () => Promise<void>;
		readonly createProjectForConversation?: (creator: NonNullable<SessionListProjectOrganization['creator']>, restoreFocus: () => void) => void;
		readonly editProject?: (read: (signal: AbortSignal) => Promise<ChatProjectEdit>, restoreFocus: () => void) => Promise<void>;
		readonly accessibility: SessionsCatalogAccessibility;
	}));

/** Shared Sessions sidebar. The host supplies project dialogs and draft navigation. */
export class SessionsList extends DomWidget {
	private readonly openProjectChat: ((id: string) => Promise<void>) | undefined;
	private readonly mode: 'chat' | 'code';
	private readonly entry: Extract<SessionsListPresentation, { openCommand: string; }> | undefined;
	private readonly editCatalogProject: Extract<SessionsListPresentation, { catalog: SessionsCatalogListInput; }>['editProject'];
	private readonly editCodeProject: Extract<SessionsListPresentation, { createProject: unknown; }>['editProject'] | undefined;
	private readonly manageProjectBots: Extract<SessionsListPresentation, { createProject: unknown; }>['manageProjectBots'] | undefined;
	private readonly navigation: WorkbenchList<SessionShortcut> | undefined;
	private readonly tree: SessionsListTree;
	private readonly archiveAnimation = this._register(new MutableDisposable());
	private readonly rowMenu = this._register(new MutableDisposable<DisposableStore>());
	readonly domNode: HTMLElement;
	readonly loading: IObservable<boolean>;
	private readonly list: HTMLDivElement;
	private readonly listToolbar: WorkbenchToolBar;
	private readonly foldProjectsAction: Action;
	private readonly stateStorage: SessionsListStateStorage;
	private readonly filterAction: Action;
	private readonly createProjectAction: Action | undefined;
	private readonly automations: IAutomationService | undefined;
	private readonly scheduledCards = this._register(new DisposableMap<SessionListItem, SessionScheduledRequestsCard>());
	private readonly items = this._register(new DisposableMap<string, SessionListItem>());
	private readonly sections = this._register(new DisposableMap<string, SessionListSection>());
	private readonly contributedSessions = new Map<string, ISessionsListRecentItem>();
	private selectedNativeRow: SessionListItem | undefined;
	private readonly nativeRows = new WeakMap<SessionListItem, { session: ISession; revision: number; projectName?: string; management?: SessionManagementInfo; }>();
	private activeUnlistedSessionId: string | undefined;
	private projects: readonly (ProjectSummary & { readonly sessionIds: readonly string[]; readonly description?: string; })[] = [];
	private readonly repositoryGroups: SessionRepositoryGroups;
	private projectLoad = 0;
	private migratingCodeFolderProjects = false;
	private projectsFailed = false;
	private projectsLoading = false;
	private readonly undoNotice = this._register(new MutableDisposable<SessionsListNotification>());
	private readonly projectLoadNotice = this._register(new MutableDisposable());
	private readonly empty: HTMLParagraphElement;
	private readonly catalog: SessionsCatalogListInput | undefined;
	private readonly createProjectForConversation: ((creator: NonNullable<SessionListProjectOrganization['creator']>, restoreFocus: () => void) => void) | undefined;
	private readonly menuContext: IScopedContextKeyService | undefined;
	private readonly pendingSections?: IObservable<readonly IPendingSessionSection[]>;
	private readonly attention: IObservable<ReadonlyMap<string, IBlockedSession>>;
	private readonly catalogViewport: HTMLElement | null | undefined;
	private readonly catalogRows = new Map<string, SessionsCatalogRow>();
	private finding = false;
	private readonly catalogForks = new Map<HTMLElement, {
		readonly collapsedByDefault: boolean;
		readonly load: () => readonly ObjectTreeElement<HTMLElement>[];
	}>();
	private readonly catalogMenu = this._register(new MutableDisposable());
	private readonly inlineRename = this._register(new MutableDisposable<DisposableStore>());
	private readonly catalogProjects = new Map<string, { readonly load?: () => void; readonly anchor?: HTMLElement; }>();
	private readonly openingCatalogItem = this._register(new MutableDisposable());
	private readonly catalogPaging = this._register(new RunOnceScheduler(() => {
		if (!this.domNode.isConnected || !this.domNode.clientHeight) return;
		const viewport = this.catalogViewport;
		if (!this.catalog && viewport && viewport.scrollTop > 0 && this.sessionService.state === 'ready' && this.sessionService.hasMoreSessions?.(false)
			&& viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 96) {
			void this.sessionService.loadMoreSessions?.(false).catch(error => this.notifications.error(toErrorMessage(error)));
		}
		if (viewport && this.tree.isCollapsed('section:recent') === false
			&& viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 32) {
			this.catalog?.loadMore?.();
		}
		for (const [key, project] of this.catalogProjects) {
			const id = `section:${key}`;
			const anchor = project.anchor ? SessionsListTree.id(project.anchor) : id;
			if (project.load && this.tree.isCollapsed(id) === false && this.tree.getRelativeTop(anchor) !== null) project.load();
		}
	}, 0));

	private readonly instantiation: IInstantiationService;
	private readonly configuration: IConfigurationService;

	public get element(): HTMLElement { return this.domNode; }

	constructor(container: HTMLElement, title: string, presentation: SessionsListPresentation,
		@ISessionsManagementService private readonly sessionService: ISessionsManagementService,
		@ISessionsService private readonly viewService: ISessionsService,
		@IGitHubService private readonly github: IGitHubService,
		@ISessionGroupsService private readonly groups: ISessionGroupsService,
		@IStorageService private readonly storage: IStorageService,
		@IProjectService private readonly projectService: IProjectService,
		@ICommandService private readonly commands: ICommandService,
		@IContextMenuService private readonly contextMenus: IContextMenuService,
		@ICustomViewService private readonly customViews: ICustomViewService,
		@IMenuService private readonly menus: IMenuService,
		@INotificationService private readonly notifications: INotificationService,
		@ISessionsListModelService private readonly listModel: ISessionsListModelService,
		@ISessionSectionOrderService private readonly sectionOrder: ISessionSectionOrderService,
		@IBlockedSessionsIndicatorService indicator: IBlockedSessionsIndicatorService,
		@IDialogService private readonly dialogs: IDialogService,
		@ILogService private readonly logService: ILogService,
		@IProjectsViewService private readonly projectPreferences: IProjectsViewService,
		@IContextKeyService private readonly contextKeys?: IContextKeyService,
		@IHoverService private readonly hoverService?: IHoverService,
		@ISessionProviderScopeService providerScopes?: ISessionProviderScopeService,
		@IInstantiationService instantiation?: IInstantiationService,
		@IConfigurationService configuration?: IConfigurationService,
		@IAgentSessionActionsService private readonly sessionActions?: IAgentSessionActionsService,
		@IKeybindingService keybindings?: IKeybindingService,
	) {
		super();
		assertDefined(instantiation, 'Sessions list instantiation service');
		this.instantiation = instantiation;
		this.automations = instantiation.getOptional(IAutomationService);
		if (this.automations && this.hoverService) this._register(autorun(reader => {
			this.automations!.automations.read(reader);
			this.updateScheduledCards();
		}));
		this.repositoryGroups = this._register(new SessionRepositoryGroups(sessionService, providerScopes));
		const contributed = typeof presentation !== 'string' && 'catalog' in presentation ? presentation : undefined;
		this.catalog = contributed?.catalog;
		this.createProjectForConversation = contributed?.createProjectForConversation;
		this.editCatalogProject = contributed?.editProject;
		const code = typeof presentation !== 'string' && 'createProject' in presentation ? presentation : undefined;
		this.editCodeProject = code?.editProject;
		this.manageProjectBots = code?.manageProjectBots;
		const mode = this.mode = typeof presentation === 'string' ? presentation : code ? 'code' : 'chat';
		this.stateStorage = new SessionsListStateStorage(mode, storage);
		this.openProjectChat = typeof presentation !== 'string' && 'openProjectChat' in presentation ? presentation.openProjectChat : undefined;
		this.entry = typeof presentation !== 'string' && 'openCommand' in presentation ? presentation : undefined;
		if (typeof presentation !== 'string' && !this.entry) this.pendingSections = presentation.pendingSections;
		const showAttention = observableFromEvent(this, listModel.onDidChange, () => !this.entry && listModel.showAttentionGroup);
		this.attention = derived(reader => new Map(showAttention.read(reader)
			? indicator.blockedSessions.read(reader).map(alert => [alert.session.sessionId, alert] as const) : []));
		const nativeLoading = observableFromEvent(this, sessionService.onDidChange, () => sessionService.state === 'loading' && sessionService.sessions.length > 0);
		this.loading = nativeLoading.map((loading, reader) => loading || !!this.catalog?.snapshot.read(reader).loading);
		const ownerDocument = container.ownerDocument;
		this.domNode = h(ownerDocument, 'section');
		this.domNode.className = 'ash-sessions-list';
		if (contributed) this.domNode.classList.add('ash-chat-navigation');
		this.domNode.tabIndex = -1;
		this.domNode.dataset.mode = mode;
		const config = this.configuration = configuration ?? this._register(new InMemoryConfigurationService());
		this.navigation = this.createNavigation(config, keybindings);
		// Embedded Sessions shares Chat's viewport with the conversation history.
		this.tree = this._register(new SessionsListTree(this.domNode, title, config, {
			rowForId: id => this.items.get(id),
			searchFields: element => {
				const id = element.dataset.item!;
				const item = this.items.get(id);
				const session = item && this.nativeRows.get(item)?.session;
				const parent = this.tree.model.getParent(id)?.element;
				return [session?.providerLabel.get(), session?.workspace.get()?.root, session?.title.get(),
					this.catalogRows.get(id)?.groupingContext?.providerLabel?.get(),
					parent?.dataset.section && this.sections.get(parent.dataset.section)?.title,
					element.querySelector('.ash-sessions-list-item')?.getAttribute('aria-description')].filter(Boolean).join(' ');
			},
			sectionTitle: key => this.sections.get(key)!.title,
			trackSelection: mode === 'code' || !!contributed,
			styles: mode === 'code' || contributed ? sidebarListStyles : undefined,
			scrolling: this.entry ? 'external' : 'managed',
		}, { model: listModel, sections: this.sectionOrder, mode }, {
			id: SessionsListTree.id,
			organization: element => this.getOrganization(element),
			reference: element => {
				const target = this.items.get(element.dataset.item ?? '')?.target;
				return target && LocalChatSessionUri.forSession(target.sessionId, target.threadId);
			},
			onError: error => this.notifications.error(toErrorMessage(error)),
		}));
		this.list = this.tree.domNode;
		this._register(addDisposableListener(this.list, 'keydown', event => {
			if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f' || event.isComposing) return;
			if (isHTMLElement(event.target) && event.target.closest('input, textarea, [contenteditable="true"], [role="toolbar"]')) return;
			event.preventDefault();
			event.stopPropagation();
			this.tree.openFind();
		}, true));
		this._register(this.tree.onDidChangeFind(({ pattern }) => {
			if (this.finding === !!pattern) return;
			this.finding = !!pattern;
			// Include parked branch shortcuts only for the lifetime of a local filter.
			if (this.catalogForks.size) this.render();
		}));
		this.list.classList.add('ash-sessions-list-items');
		if (contributed) {
			this.list.classList.add('ash-chat-navigation-scrollable');
			this.tree.element.classList.add('ash-chat-navigation-list');
		}
		this.catalogViewport = this.list.querySelector(':scope > .ash-scrollbar-viewport');
		this._register(this.tree.onDidChangeCollapseState(({ element, node, collapsed }) => {
			const fork = this.catalogForks.get(element);
			if (fork) {
				this.stateStorage.saveSectionCollapseState(`fork:${node.id}`, collapsed);
				if (!collapsed && !node.children.length) this.tree.setNodeChildren(node.id, fork.load());
				this.tree.syncSelection();
				return;
			}
			const key = element.dataset.section ?? element.dataset.sessionCollapseId;
			if (!collapsed && key && this.catalogProjects.has(key)) this.catalogPaging.schedule();
			if (key === undefined) return;
			this.stateStorage.saveSectionCollapseState(key, collapsed);
			if (key === 'projects' || element.dataset.projectId !== undefined) this.updateListToolbar();
		}));
		const menuContext = this.menuContext = contextKeys && this._register(contextKeys.createScoped(this.domNode));
		const create = typeof presentation !== 'string' && 'createChatProject' in presentation ? presentation.createChatProject : code?.createProject;
		if (create) {
			const label = localize('sessions.activity.createProject', 'Create project');
			this.createProjectAction = this._register(new Action(code ? createCodeProjectAction : 'sessions.list.createChatProject', label, '', true, create));
			this.createProjectAction.tooltip = label;
			this.createProjectAction.icon = Lxicon.add;
		}
		this.foldProjectsAction = this._register(new Action('sessions.list.toggleProjectExpansion', '', '', true, () => this.toggleProjectExpansion()));
		const filterLabel = () => mode === 'chat' ? localize('sessions.list.moreChatActions', 'More Chat Actions')
			: localize('sessions.list.moreActions', 'More Sessions Actions');
		this.filterAction = this._register(new Action('sessions.list.filters', filterLabel(), '', true));
		this.filterAction.tooltip = this.filterAction.label;
		this.filterAction.icon = Lxicon.listFilter;
		const toolbarLabel = () => mode === 'chat' ? localize('sessions.list.chatHeaderActions', 'Chat List Actions')
			: localize('sessions.list.headerActions', 'Sessions List Actions');
		this.listToolbar = this._register(new WorkbenchToolBar(h(ownerDocument, 'div'), contextMenus, {
			ariaLabel: toolbarLabel(),
			actionViewItemProvider: (action, options) => {
				const iconOptions = { ...options, iconOnly: true };
				if (action === this.createProjectAction) return new CreateProjectActionViewItem(action, iconOptions);
				if (action === this.foldProjectsAction) return new ButtonActionViewItem(action, iconOptions);
				return new DropdownMenuActionViewItem(action, () => this.getFilterActions(), {
					showContextMenu: delegate => contextMenus.showContextMenu({
						...delegate,
						getMenuClassName: () => 'ash-sessions-list-menu',
						submenuClassName: 'ash-sessions-list-menu',
						iconPlacement: 'trailing',
						getCheckedActionsRepresentation: item => item.id.startsWith('sessions.list.groupBy.') || item.id.startsWith('sessions.list.workspace.') || item.id.startsWith('sessions.list.sort') ? 'radio' : 'checkbox',
					}),
				}, iconOptions);
			},
		}));
		this.listToolbar.element.classList.add('ash-sessions-list-more');
		this._register(addDisposableListener(this.listToolbar.element, 'click', event => event.stopPropagation()));
		if (!this.entry) this._register(listModel.undoService.registerPresenter({
			visible: () => this.domNode.isConnected && this.domNode.getClientRects().length > 0,
			show: (message, undo, closed) => this.undoNotice.value = new SessionsListNotification(this.domNode, message, undo, this.notifications, () => this.focus(), closed),
		}));
		if (!this.entry) this._register(listModel.registerTree(mode, {
			read: () => this.tree.readTree(),
			revealSession: sessionId => {
				for (const node of this.tree.model.visibleNodes) {
					const row = this.items.get(node.id);
					if (row?.target?.sessionId !== sessionId) continue;
					this.tree.reveal(node.id);
					return row.button;
				}
				return undefined;
			},
			navigate: target => this.navigateSession(target),
		}));
		const activeContext = this.entry?.activeContext ?? (mode === 'code' ? CodeConversationPageContext.key : ChatNavigationSelectedContext.key);
		if (!this.catalog && contextKeys) {
			const keys = new Set([activeContext]);
			this._register(contextKeys.onDidChangeContext(event => { if (event.affectsSome(keys)) this.updateNativeSelection(); }));
		}
		this.empty = h(ownerDocument, 'p');
		this.empty.className = 'ash-sessions-empty';
		if (!this.entry) this._register(new SessionsListNotice(this.domNode, mode, listModel.notices, this.notifications, () => this.focus()));
		container.append(this.domNode);
		this._register(toDisposable(() => this.domNode.remove()));
		this._register(addDisposableListener(this.domNode, 'keydown', event => {
			if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
			// Handle only movement across the boundary between shortcuts and the tree.
			const navigation = this.visibleNavigation;
			const fromNavigation = navigation && event.target === navigation.element;
			if (fromNavigation) {
				const atEnd = navigation.activeIndex === navigation.items.length - 1;
				if (event.key !== 'End' && !(atEnd && event.key === 'ArrowDown')) return;
			}
			const buttons = [...this.list.querySelectorAll<HTMLButtonElement>('button:not(:disabled, .ash-session-leading-icon button, .ash-sessions-list-actions button, .ash-sessions-list-more button)')]
				.filter(button => !button.closest('[hidden]'));
			const index = buttons.indexOf(ownerDocument.activeElement as HTMLButtonElement);
			if (index < 0 && !fromNavigation) return;
			event.preventDefault();
			event.stopPropagation();
			if (navigation && (event.key === 'Home' || (index === 0 && event.key === 'ArrowUp'))) {
				navigation.setActiveIndex(event.key === 'Home' ? 0 : navigation.items.length - 1);
				navigation.domFocus();
				return;
			}
			const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : Math.max(0, Math.min(buttons.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
			const button = buttons[next];
			const row = button?.closest<HTMLElement>('[data-item], [data-section]');
			if (row) this.tree.reveal(SessionsListTree.id(row));
			button?.focus({ preventScroll: !!row });
		}, true));
		this._register(sessionService.onDidChange(() => {
			if (this.shouldMigrateCodeFolderProjects() && !this.projectsFailed) void this.loadProjects();
			else this.render();
		}));
		const refreshArtifactIcon = (key: string) => {
			for (const [, item] of this.items) {
				item.refreshArtifactIcon(storage, key);
			}
		};
		if (mode === 'chat') this._register(onDidChangeDraftArtifactBindings(event => {
			if (event.storage === storage) refreshArtifactIcon(event.key);
		}));
		this._register(storage.onDidChangeValue(event => {
			if (mode === 'chat' && event.scope === StorageScope.WORKSPACE && event.key.startsWith(artifactSessionBindingKeyPrefix)) refreshArtifactIcon(event.key);
			if (this.stateStorage.affects(event.scope, event.key)) this.render();
		}));
		this._register(listModel.windowScope.onDidChange(() => this.render()));
		this._register(listModel.onDidChange(() => {
			if (listModel.getGrouping(this.mode) !== 'repository') {
				this.repositoryGroups.reset();
			}
			this.render();
		}));
		this._register(this.repositoryGroups.onDidChange(() => this.render()));
		this._register(onDidChangeLanguage(() => {
			if (this.createProjectAction) {
				this.createProjectAction.label = this.createProjectAction.tooltip = localize('sessions.activity.createProject', 'Create project');
			}
			this.filterAction.label = this.filterAction.tooltip = filterLabel();
			this.listToolbar.setAriaLabel(toolbarLabel());
			this.render();
		}));
		this._register(sectionOrder.onDidChange(() => this.render()));
		if (!this.catalog) { this._register(viewService.onDidChange(() => this.updateNativeSelection())); }
		this._register(github.onDidChange(() => this.render()));
		this._register(groups.onDidChange(() => this.render()));
		this._register(this.tree.onDidScroll(() => this.catalogPaging.schedule()));
		this._register(observeResize(this.domNode, () => this.catalogPaging.schedule()));
		if (contributed) {
			const { accessibility, catalog } = contributed;
			if (accessibility) {
				this._register(addDisposableListener(this.domNode, 'focusin', event => {
					if (!this.domNode.contains(event.relatedTarget as Node) && config.getValue<boolean>(accessibility.verbositySetting)) {
						status(accessibility.hint());
					}
				}));
			}
			this._register(addDisposableListener(this.list, 'focusin', () => this.catalogPaging.schedule()));
			this._register(autorun(reader => {
				catalog.snapshot.read(reader);
				this.render();
			}));
		}
		this._register(autorun(reader => {
			customViews.activeCustomView.read(reader);
			if (!this.entry) listModel.recentItems.read(reader);
			this.attention.read(reader);
			this.pendingSections?.read(reader);
			if (!this.catalog) this.projectPreferences.state.read(reader);
			if (!this.catalog && mode === 'code') sessionService.pendingArchives.read(reader);
			this.render();
		}));
		this.render();
		if (!this.catalog) {
			this._register(projectService.onDidChange(() => { void this.loadProjects(); }));
			void this.loadProjects();
		}
	}

	private navigateSession(target: SessionListTarget): void {
		// Project, pinned and recent entries can point to the same session.
		const rows = new Map<string, SessionListItem>();
		let current: string | undefined;
		for (const node of this.tree.model.visibleNodes) {
			const item = this.items.get(node.id);
			const id = item?.navigationId;
			if (!item || !id || item.button.disabled) continue;
			if (item.active) current = id;
			if (!rows.has(id)) rows.set(id, item);
		}
		const index = current === undefined ? -1 : [...rows.keys()].indexOf(current);
		const position = target === 'next' ? index + 1
			: target === 'previous' ? (index < 0 ? rows.size : index) - 1
				: target === 'last' ? rows.size - 1 : target;
		const row = [...rows.values()][position];
		if (row && position !== index) {
			this.tree.reveal(SessionsListTree.id(row.domNode));
			row.activate();
		}
	}

	private async openRow(open: (options: Parameters<ISessionsService['openSession']>[2]) => Promise<void>): Promise<void> {
		try {
			if (this.entry && !this.contextKeys?.getValue(this.entry.activeContext)) {
				await this.commands.executeCommand(this.entry.openCommand);
			} else if (!this.entry && this.mode === 'chat' && this.contextKeys?.getValue(ChatNavigationSelectedContext.key) === false) {
				// The workspace list stays mounted while a product page owns the center.
				await this.commands.executeCommand('sessions.open.chat');
			}
			if (!this.isDisposed) await open(this.mode === 'code' ? { reveal: 'code' } : undefined);
		} catch (error) {
			if (!this.isDisposed) this.notifications.error(String(error));
		}
	}

	private getFilterActions(): readonly IAction[] {
		const choice = (id: string, label: string, checked: boolean, run: () => void): IAction => ({ id, label, tooltip: '', enabled: true, checked, run });
		const submenu = (id: string, label: string, actions: readonly IAction[]): SubmenuAction =>
			Object.assign(new SubmenuAction(id, label, actions), { labelDescription: actions.find(action => action.checked)?.label });
		const sortMenu = (actions: readonly IAction[]) => submenu('sessions.list.sortBy', localize('sessions.list.sortBy', 'Sort By'), actions);
		const model = this.listModel;
		const contributed = getFlatContextMenuActions(this.menus.getMenuActions(Menus.SessionsViewFilter, undefined, this.menuContext));
		const scope = model.windowScope;
		const folders = !this.entry && !scope.fixed ? scope.options(this.sessionService.sessions) : undefined;
		const noWorkspace = folders && (scope.selected === 'none' || this.sessionService.sessions.some(session => !session.workspace.get() && scope.matchesEnvironment(session)));
		const environments = this.entry ? [] : scope.environments(this.sessionService.sessions);
		const selectedGrouping = model.getGrouping(this.mode);
		const group = (value: SessionGrouping, label: string): IAction =>
			choice(`sessions.list.groupBy.${value}`, label, selectedGrouping === value, () => {
				// Blur before reparenting the toolbar. Focus listeners can synchronously render the list.
				const focused = this.domNode.ownerDocument.activeElement;
				if (isHTMLElement(focused) && this.listToolbar.element.contains(focused)) focused.blur();
				model.setGrouping(this.mode, value);
				// The fold action may have been added or removed alongside the trigger.
				this.listToolbar.focus(this.listToolbar.getItemAction(0) === this.filterAction ? 0 : 1);
			});
		const groups = [
			group('projects', localize('projects.title', 'Projects')),
			group('none', localize('sessions.list.groupFlat', 'Flat List')),
			new Separator(),
			group('repository', localize('sessions.list.groupRepository', 'Repository')),
			group('status', localize('sessions.list.groupStatus', 'Status')),
			group('environment', localize('sessions.list.groupEnvironment', 'Environment')),
		];
		const automation = model.automationSessionsMode;
		return Separator.join([
			submenu('sessions.list.groupBy', localize('sessions.list.groupBy', 'Group By'), groups),
			sortMenu(sessionSortActions(model, this.mode)),
			...(folders && (folders.size || scope.selected === 'none') ? [submenu('sessions.list.workspace', localize('sessions.list.workspace', 'Workspace'), [
				choice('sessions.list.workspace.all', localize('sessions.list.workspace.all', 'All Workspaces'), !scope.selected, () => scope.select(undefined)),
				...(noWorkspace ? [choice('sessions.list.workspace.none', localize('sessions.list.workspace.none', 'No Workspace'), scope.selected === 'none', () => scope.select('none'))] : []),
				...Array.from(folders, ([key, uri]) => choice('sessions.list.workspace.' + key,
					uri.authority ? uri.authority + uri.path : uri.fsPath,
					!!scope.selected && scope.selected !== 'none' && workspaceFolderKey(scope.selected) === key, () => scope.select(uri))),
			])] : []),
			...(!this.entry && (environments.length > 1 || scope.environment) ? [submenu('sessions.list.environment', localize('sessions.list.groupEnvironment', 'Environment'), [
				choice('sessions.list.environment.all', localize('sessions.list.environment.all', 'All Environments'), !scope.environment, () => scope.selectEnvironment(undefined, this.sessionService.sessions)),
				...environments.map(environment => choice('sessions.list.environment.item.' + environment.id, environment.label,
					scope.environment?.id === environment.id, () => scope.selectEnvironment(environment, this.sessionService.sessions))),
			])] : []),
			new SubmenuAction('sessions.list.show', localize('sessions.list.show', 'Show'), [
				...(!this.entry ? [choice('sessions.list.showAttentionGroup', localize('sessions.list.needsAttention', 'Needs Attention'),
					model.showAttentionGroup, () => model.setShowAttentionGroup(!model.showAttentionGroup))] : []),
				...(!this.catalog ? [
					choice('sessions.list.showComparisonGroups', localize('sessions.list.showComparisonGroups', 'Comparison Groups'),
						model.showComparisonGroups, () => model.setShowComparisonGroups(!model.showComparisonGroups)),
					new Separator(),
				] : []),
				choice('sessions.list.showAutomationRuns', this.mode === 'chat'
					? localize('sessions.list.showAutomationRunsChat', 'Include Task Run Chats')
					: localize('sessions.list.showAutomationRuns', 'Include Task Run Sessions'),
					model.showAutomationRuns, () => model.setShowAutomationRuns(!model.showAutomationRuns)),
				new Separator(),
				choice('sessions.list.toggleAutomationSessions', this.mode === 'chat'
					? localize('sessions.list.showAutomationSessionsChat', 'Always Show Task Run Chats')
					: localize('sessions.list.showAutomationSessions', 'Always Show Task Run Sessions'),
					automation === 'always', () => model.setAutomationSessionsMode(automation === 'always' ? 'never' : 'always')),
				choice('sessions.list.showAutomationSessionsAfterReply', this.mode === 'chat'
					? localize('sessions.list.showAutomationSessionsAfterReplyChat', 'Show Task Run Chats After Reply')
					: localize('sessions.list.showAutomationSessionsAfterReply', 'Show Task Run Sessions After Reply'),
					automation === 'afterReply', () => model.setAutomationSessionsMode(automation === 'afterReply' ? 'never' : 'afterReply')),
			]),
		], [...contributed], [{
			id: 'sessions.list.find', label: localize('sessions.list.find', 'Find in Sessions'), enabled: true, tooltip: '',
			run: () => this.tree.openFind(),
		}, {
			id: 'sessionsViewPane.resetFilters', label: localize('sessions.list.resetFilters', 'Reset Filters'),
			tooltip: '', enabled: true, run: () => {
				const restoreScope = !this.entry ? scope.reset() : undefined;
				const restore = model.resetFilters(this.mode);
				if (!restore && !restoreScope) return;
				this.showUndo('filters', localize('sessions.list.filtersReset', 'Session list filters reset.'), () => {
					restore?.();
					restoreScope?.();
				});
			},
		}]);
	}

	private getExpandableProjects(): readonly ObjectTreeNode<HTMLElement>[] {
		const projects = this.tree.model.getNode('section:projects');
		return projects && !projects.collapsed ? projects.children.filter(node => node.collapsible) : [];
	}

	private updateListToolbar(): void {
		const projects = this.getExpandableProjects();
		const expanded = projects.some(project => !project.collapsed);
		const fold = this.foldProjectsAction;
		fold.label = expanded ? localize('sessions.list.collapseProjects', 'Collapse All Projects') : localize('sessions.list.expandProjects', 'Expand All Projects');
		fold.tooltip = fold.label;
		fold.icon = expanded ? Lxicon.fold : Lxicon.unfold;
		fold.checked = expanded;
		const create = this.createProjectAction;
		const showFold = projects.length > 0;
		if (!this.listToolbar.getItemsLength() || showFold !== (this.listToolbar.getItemAction(0) === fold)) {
			this.listToolbar.setActions([...(showFold ? [fold] : []), this.filterAction, ...(create ? [create] : [])]);
		}
	}

	private toggleProjectExpansion(): void {
		if (this.isDisposed) return;
		const projects = this.getExpandableProjects();
		if (!projects.length) return;
		const collapse = projects.some(project => !project.collapsed);
		const document = this.domNode.ownerDocument;
		const focused = document.activeElement;
		this.stateStorage.saveBulkCollapseState(projects.map(project => project.element.dataset.section!), collapse);
		if (!collapse) this.catalogPaging.schedule();
		if (focused && !focused.isConnected && document.activeElement === document.body) this.listToolbar.focus(0);
		status(collapse
			? localize('sessions.list.projectsCollapsed', 'Projects collapsed.')
			: localize('sessions.list.projectsExpanded', 'Projects expanded.'));
	}

	private openCatalogItem(open: (signal: AbortSignal) => void | Promise<void>): void {
		const controller = new AbortController();
		const operation = this.openingCatalogItem.value = toDisposable(() => controller.abort());
		void Promise.resolve().then(() => open(controller.signal)).catch(error => {
			if (!controller.signal.aborted && !isCancellationError(error)) this.notifications.error(toErrorMessage(error));
		}).finally(() => {
			if (this.openingCatalogItem.value === operation) this.openingCatalogItem.clear();
		});
	}

	private openCatalogConversation(open: () => void | Promise<void>): void {
		this.openingCatalogItem.clear();
		void open();
	}

	private get visibleNavigation(): WorkbenchList<SessionShortcut> | undefined {
		return this.navigation?.element.parentElement?.hidden ? undefined : this.navigation;
	}

	private createNavigation(configurationService: IConfigurationService, keybindings: IKeybindingService | undefined) {
		const container = h(this.domNode.ownerDocument, 'div', { className: 'ash-sessions-list-navigation' });
		this.domNode.append(container);
		container.hidden = !this.entry;
		const id = 'sessions.newSession';
		const label = this.mode === 'code'
			? localize({ bundle: 'ash.sessions', key: 'sessions.list.newSession' }, 'New Session')
			: localize({ bundle: 'ash.sessions', key: 'sessions.list.newChat' }, 'New Chat');
		const navigation = this._register(new WorkbenchList<SessionShortcut>('SessionsNavigationList', container,
			new SessionShortcutListDelegate(), [new SessionShortcutListRenderer(keybindings)], {
			configurationService,
			ariaLabel: this.mode === 'code' ? localize('sessions.list.sessionActions', 'Session actions') : localize('sessions.list.actions', 'Chat actions'),
			styles: sidebarListStyles,
			scrolling: 'external',
			openOnSingleClick: true,
			selectionNavigation: false,
			multipleSelectionSupport: false,
			getId: item => item.id,
			accessibilityProvider: { getAriaLabel: item => item.label },
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: item => item.label },
		}));
		this._register(trackPointerFocus(navigation.element));
		this._register(navigation.onDidChangeSelection(({ items }) => {
			if (items.length) navigation.setSelection([]);
		}));
		this._register(navigation.onDidOpen(({ element, browserEvent }) => {
			if ('button' in browserEvent && (browserEvent.button !== 0 || browserEvent.type === 'dblclick')) return;
			void this.commands.executeCommand(element.id).catch(error => this.notifications.error(toErrorMessage(error)));
		}));
		navigation.splice(0, 0, [{ id, label }]);
		return navigation;
	}

	focus(): void {
		const firstItem = this.list.querySelector<HTMLButtonElement>('button:not(.ash-session-leading-icon button, .ash-sessions-list-more button)');
		if (firstItem) firstItem.focus();
		else if (this.listToolbar.getItemsLength()) this.listToolbar.focus();
		else if (this.visibleNavigation) this.visibleNavigation.domFocus();
		else this.domNode.focus();
	}

	focusCreateProject(): void {
		if (this.createProjectAction?.enabled) this.listToolbar.focus(this.listToolbar.getItemsLength() - 1);
	}

	public getViewState(): { readonly top: number; readonly focus: string | undefined; } {
		const active = this.domNode.ownerDocument.activeElement;
		if (this.navigation && active === this.navigation.element) {
			return { top: this.tree.scrollTop, focus: this.navigation.activeItem?.id };
		}
		const item = [...this.items].find(([, item]) => item.domNode.contains(active));
		const section = [...this.sections].find(([, section]) => section.button === active);
		const focus = section ? `section:${section[0]}` : item?.[0];
		return { top: this.tree.scrollTop, focus };
	}

	public closePopups(): void {
		if (this.listToolbar.element.classList.contains('ash-toolbar-menu-visible')) this.contextMenus.hideContextMenu();
		this.catalogMenu.clear();
		this.rowMenu.clear();
		for (const [, item] of this.items) { item.leadingIcon?.closePicker(); }
	}

	public restoreViewState(state: ReturnType<SessionsList['getViewState']>): void {
		this.render();
		this.tree.scrollTop = state.top;
		if (state.focus && state.focus === this.visibleNavigation?.activeItem?.id) {
			this.visibleNavigation.domFocus();
		} else if (state.focus) {
			const row = this.tree.model.getElement(state.focus);
			if (row) this.tree.focusRow(row, true);
		}
	}

	private async loadProjects(): Promise<void> {
		// The migration itself publishes Project changes. Refresh once its writes finish.
		if (this.migratingCodeFolderProjects) return;
		const generation = ++this.projectLoad;
		const migrate = this.shouldMigrateCodeFolderProjects();
		this.migratingCodeFolderProjects = migrate;
		this.projectsLoading = true;
		this.render();
		try {
			if (migrate) await this.migrateCodeFolderProjects();
			const summaries = await this.projectService.list();
			const projects = await Promise.all(summaries.filter(project => !project.archived).map(project => {
				const { sessionIds, folders } = project;
				return sessionIds && (this.mode !== 'code' || folders) ? { ...project, sessionIds } : this.projectService.read(project.id);
			}));
			if (this.isDisposed || generation !== this.projectLoad) return;
			this.projects = projects.filter(project => !project.archived);
			this.projectsFailed = false;
			this.projectLoadNotice.clear();
		} catch (error) {
			if (this.isDisposed || generation !== this.projectLoad) return;
			this.projectsFailed = true;
			const cause = error instanceof Error ? error.cause ?? error : error;
			// A browser host without App Server support has nothing to retry.
			if (!(cause instanceof WebAppServerUnavailableError)) {
				this.logService.error('sessions.projects', `Could not load ${this.mode} projects`, cause instanceof Error ? cause : toErrorMessage(cause));
				this.notifyProjectLoadFailure();
			}
		} finally {
			if (migrate) this.migratingCodeFolderProjects = false;
		}
		this.projectsLoading = false;
		this.render();
		// Recovery can arrive while this load still owns the migration lock.
		if (migrate && !this.projectsFailed && this.shouldMigrateCodeFolderProjects()) void this.loadProjects();
	}

	private notifyProjectLoadFailure(): void {
		if (this.projectLoadNotice.value) return;
		const notice = this.notifications.notify({
			severity: Severity.Error,
			message: localize('sessions.list.projectsLoadFailed', 'Could not load projects.'),
			actions: {
				primary: [{
					id: `sessions.list.retryProjects.${this.mode}`,
					label: localize('sessions.list.retryProjects', 'Retry'),
					tooltip: '',
					enabled: true,
					keepOpen: true,
					run: async () => {
						if (!this.isDisposed && !this.projectsLoading) await this.loadProjects();
					},
				}],
			},
		});
		this.projectLoadNotice.value = toDisposable(() => notice.close());
		Event.once(notice.onDidClose)(() => this.projectLoadNotice.clear());
	}

	private shouldMigrateCodeFolderProjects(): boolean {
		return this.mode === 'code' && this.sessionService.state === 'ready' && this.sessionService.primaryCatalogReady
			&& !this.sessionService.hasMoreSessions?.(false)
			&& !this.storage.getBoolean(codeFolderProjectMigrationKey, StorageScope.PROFILE, false);
	}

	private async migrateCodeFolderProjects(): Promise<void> {
		const projects = await readLocalProjects(this.projectService);
		if (this.isDisposed || !this.shouldMigrateCodeFolderProjects()) return;
		const organized = new Set([...projects.flatMap(project => project.sessionIds), ...this.groups.getGroups().flatMap(group => group.sessionIds)]);
		const folders = new Map<string, { readonly resource: URI; readonly sessionIds: string[]; }>();
		for (const session of this.sessionService.sessions) {
			const resource = unassignedCodeFolder(session, organized);
			if (!resource) continue;
			const key = workspaceFolderKey(resource);
			let entry = folders.get(key);
			if (!entry) folders.set(key, entry = { resource, sessionIds: [] });
			entry.sessionIds.push(session.sessionId);
		}
		for (const [key, { resource, sessionIds }] of folders) {
			if (this.isDisposed || !this.shouldMigrateCodeFolderProjects()) return;
			const matching = projects.filter(project => projectFolders(project).some(folder => workspaceFolderKey(folder) === key));
			if (matching.length && matching.every(project => project.archived)) continue;
			let project = matching.find(project => !project.archived) ?? await projectForFolder(this.projectService, projects, resource, 'migration');
			for (const id of sessionIds) {
				if (project.sessionIds.includes(id)) continue;
				try {
					project = await this.projectService.addSession(project, id);
				} catch (error) {
					const current = (await readLocalProjects(this.projectService)).find(candidate => candidate.id === project.id);
					// Another window may have removed this project, including one replayed by the creation command.
					if (!current || current.archived) break;
					if (current.sessionIds.includes(id)) {
						project = current;
						continue;
					}
					if (current.revision === project.revision) throw error;
					project = await this.projectService.addSession(current, id);
				}
			}
		}
		// A removed project or membership stays removed on subsequent opens.
		if (!this.isDisposed && this.shouldMigrateCodeFolderProjects()) {
			this.storage.store(codeFolderProjectMigrationKey, true, StorageScope.PROFILE, StorageTarget.MACHINE);
		}
	}

	private getOrganization(element: HTMLElement): SessionListOrganization | undefined {
		const external = this.catalogRows.get(element.dataset.item ?? '');
		if (external) return external.organization();
		const id = element.dataset.rowOrderId;
		if (!id) return;
		const session = getActiveSessionById(this.sessionService, id);
		if (!session) return;
		const current = element.dataset.parentProjectId ?? this.projects.find(project => project.sessionIds.includes(id))?.id;
		return {
			pinned: this.listModel.isSessionPinned(session),
			setPinned: pinned => pinned ? this.listModel.pinSession(session) : this.listModel.unpinSession(session),
			moveToGroup: group => this.groups.move(id, group),
			project: session.backendSessionId ? undefined : sessionProjectOrganization(this.commands, id, current, this.projects),
		};
	}

	private async getCatalogActions(row: SessionsCatalogRow, item: SessionListItem, token: CancellationToken): Promise<IAction[]> {
		if (row.disabled || row.actionsDisabled) return [];
		const controller = new AbortController();
		this.catalogMenu.value = toDisposable(() => controller.abort());
		try {
			using listener = token.onCancellationRequested(() => controller.abort());
			const navigation = await row.getActions?.(controller.signal);
			if (controller.signal.aborted || !item.domNode.isConnected) return [];
			const project = row.organization()?.project;
			const session = row.sessionId && this.sessionService.getSession(row.sessionId);
			return this.getConversationActions(item, {
				target: row.sessionId ? { sessionId: row.sessionId } : { catalogId: row.id },
				catalog: row, pinned: row.pinned,
				projectMenu: project && this.projectMenu(item, project),
				groups: [
					['navigation', navigation ?? []],
					['1_state', session ? automationVisibilityActions(this.listModel, session) : []],
					['2_organize', this.tree.orderActions(item.domNode, 'row')],
				],
			});
		} catch (error) {
			if (!controller.signal.aborted) this.notifications.error(toErrorMessage(error));
			return [];
		}
	}

	private projectMenu(item: SessionListItem, project: SessionListProjectOrganization): ConversationMenuOptions['projectMenu'] {
		const restoreFocus = () => {
			if (!this.isDisposed) this.tree.focusRow(item.domNode);
		};
		const creator = project.creator;
		const createProject = this.createProjectForConversation;
		return sessionListProjectActions(this.commands, project, async run => {
			try {
				await run();
			} catch (error) {
				if (!this.isDisposed && !isCancellationError(error)) this.notifications.error(toErrorMessage(error));
			} finally {
				restoreFocus();
			}
		}, creator && createProject ? () => createProject(creator, restoreFocus) : undefined);
	}

	private showRowMenu(item: SessionListItem, delegate: IContextMenuDelegate): void {
		const menu = this.rowMenu.value = new DisposableStore();
		const cancellationToken = cancelOnDispose(menu);
		if (delegate.cancellationToken) menu.add(delegate.cancellationToken.onCancellationRequested(() => menu.dispose()));
		this.contextMenus.showContextMenu({
			...delegate, cancellationToken,
			menuTarget: { element: item.domNode }, iconPlacement: 'none',
			onHide: (cancelled, reason) => {
				if (this.rowMenu.value === menu) this.rowMenu.clear();
				delegate.onHide?.(cancelled, reason);
				if (reason === ContextViewHideReason.OutsidePointer) item.dismissMenuFromPointer();
				else if (cancelled) {
					const trigger = delegate.getAnchor();
					if (isHTMLElement(trigger) && trigger.isConnected) trigger.focus({ preventScroll: true });
				}
			},
		});
	}

	private showSectionMenu(section: SessionListSection, group: ISessionGroup, anchor: ContextMenuAnchor): void {
		const order = this.tree.orderActions(section.domNode, 'section');
		const actions: IAction[] = [];
		if (group.kind !== 'comparison') {
			actions.push(...this.appearanceActions(CHANGE_SESSION_GROUP_APPEARANCE,
				field => this.commands.executeCommand(CHANGE_SESSION_GROUP_APPEARANCE, group.sectionId, field),
				localize('sessions.list.changeGroupIcon', 'Change group icon'),
				localize('sessions.list.changeGroupColor', 'Change group color')));
			actions.push({
				id: 'sessions.list.deleteGroup', destructive: true, label: localize('sessions.list.deleteGroup', 'Delete Group'), tooltip: '', enabled: true,
				run: async () => {
					const restore = await this.groups.deleteGroup(group.sectionId);
					if (restore && !this.isDisposed) this.showUndo('group', localize('sessions.list.groupDeleted', 'Deleted group {0}.', group.name), restore);
				},
			});
		}
		if (order.length || actions.length) {
			const trigger = section.getMenuTrigger(anchor);
			this.contextMenus.showContextMenu({
				getAnchor: () => anchor, getActions: () => Separator.join(order, actions),
				menuTarget: { element: section.domNode }, iconPlacement: 'none',
				autoSelectFirstItem: trigger === section.button || !!trigger?.matches(':focus-visible'),
			});
		}
	}

	private showUndo(kind: 'filters' | 'group', message: string, undo: () => void | Promise<void>): void {
		if (!this.listModel.undoService.show(kind, [undo], count => kind === 'group' && count > 1
			? localize('sessions.list.groupsDeleted', 'Deleted {0} groups.', count) : message)) {
			this.undoNotice.value = new SessionsListNotification(this.domNode, message, undo, this.notifications, () => this.focus());
		}
	}

	private getLocalProjectActions(title: string, project: ProjectSummary, row: SessionListSection, anchor: ContextMenuAnchor): IAction[] {
		const editCode = this.editCodeProject;
		const editChat = this.editCatalogProject;
		const manageBots = this.manageProjectBots;
		const edit = editCode ? (restoreFocus: () => void) => editCode(project.id, restoreFocus)
			: editChat && ((restoreFocus: () => void) => editChat(async () => ({
				project: await this.projectService.read(project.id),
			}), restoreFocus));
		return this.getProjectActions(project.id, title, {
			localProject: project,
			archive: () => this.commands.executeCommand<boolean>(ARCHIVE_PROJECT_COMMAND, project.id, 'local'),
			remove: { removesContents: false, run: () => this.projectService.remove(project) },
		}, row, anchor, edit, manageBots && (restoreFocus => manageBots(project.id, restoreFocus)));
	}

	private setProjectPinned(projectId: string, pinned: boolean, restoreFocus: () => void): void {
		if (this.isDisposed) return;
		if (this.projectPreferences.isPinned(projectId) !== pinned) this.projectPreferences.togglePinned(projectId);
		this.tree.setSectionCollapsed(pinned ? 'pinned' : 'projects', false);
		restoreFocus();
	}

	private getProjectActions(projectId: string, title: string, operations: SessionsCatalogProjectOperations & { readonly localProject?: ProjectSummary; },
		row: SessionListSection, anchor: ContextMenuAnchor, edit?: (restoreFocus: () => void) => Promise<void>,
		manageBots?: (restoreFocus: () => void) => Promise<void>): IAction[] {
		if (!this.menuContext) return [];
		const { archive, remove } = operations;
		const target = operations.localProject ?? operations.editDetails;
		const trigger = row.getMenuTrigger(anchor);
		const restoreFocus = (preventScroll = true) => {
			const target = trigger ?? row.button;
			if (target.isConnected) target.focus({ preventScroll });
			else this.focus();
		};
		const setPinned = (pinned: boolean) => this.setProjectPinned(projectId, pinned, () => restoreFocus(false));
		const pinned = this.projectPreferences.isPinned(projectId);
		const runRemoval = async (operation: () => Promise<boolean | void>, clearPin = false): Promise<void> => {
			if (this.isDisposed) return;
			const completed = await operation();
			if (completed === false || this.isDisposed) return;
			if (clearPin && this.projectPreferences.isPinned(projectId)) this.projectPreferences.togglePinned(projectId);
			this.focus();
		};
		const menuTarget: SidebarProjectMenuTarget = {
			projectId,
			actions: {
				pin: pinned ? undefined : () => setPinned(true),
				unpin: pinned ? () => setPinned(false) : undefined,
				rename: target ? () => this.renameRow(row, title, (name, signal) => renameProject(this.projectService, target, name, signal), validateProjectName) : undefined,
				edit: edit ? () => edit(restoreFocus) : undefined,
				manageBots: manageBots && (() => manageBots(restoreFocus)),
				archive: archive ? () => runRemoval(archive) : undefined,
				remove: remove ? async () => {
					if (!await confirmProjectDelete(this.dialogs, title, remove.removesContents)) return;
					await runRemoval(() => remove.run(), true);
				} : undefined,
			},
		};
		bindProjectMenuContext(this.menuContext, menuTarget);
		const menuId = this.mode === 'code' ? Menus.SidebarCodeProjectContext : Menus.SidebarChatProjectContext;
		return getFlatContextMenuActions(this.menus.getMenuActions(menuId, { arg: menuTarget }, this.menuContext));
	}

	private renameRow(
		item: SessionListItem | SessionListSection, name: string, rename: (title: string, signal: AbortSignal) => Promise<void>,
		validate?: (title: string) => string | undefined,
	): void {
		const row = item.domNode;
		if (this.isDisposed || !row.isConnected) return;
		const project = item instanceof SessionListSection;
		const label = item.button.querySelector(project ? '.ash-sessions-list-section-label' : '.ash-sessions-list-label')!;
		const labelBounds = label.getBoundingClientRect();
		const rowBounds = row.getBoundingClientRect();
		// Keep the existing title's inset when a row has leading status or pull request icons.
		const titleInset = getWindow(row).getComputedStyle(row).direction === 'rtl'
			? rowBounds.right - labelBounds.right : labelBounds.left - rowBounds.left;
		const store = new DisposableStore();
		this.inlineRename.value = store;
		row.classList.add('renaming');
		store.add(toDisposable(() => row.classList.remove('renaming')));
		item.preview?.hide();
		const controller = new AbortController();
		store.add(toDisposable(() => controller.abort()));
		const input = startRowRename(row, store, this.notifications, {
			name, rename: title => rename(title, controller.signal), validate,
			label: project ? localize('projects.appearanceProject', 'Project name') : undefined,
			finish: restoreFocus => {
				if (this.inlineRename.value !== store) return;
				this.inlineRename.clear();
				if (restoreFocus) this.tree.focusRow(row, true);
			},
		});
		input.style.setProperty('--sessions-rename-start', `${titleInset}px`);
	}

	private appearanceActions(id: string, change: (field: 'icon' | 'color') => Promise<void>, iconLabel: string, colorLabel: string): IAction[] {
		return ([['icon', iconLabel], ['color', colorLabel]] as const).map(([field, label]) => ({
			id: `${id}.${field}`,
			label,
			tooltip: '',
			enabled: true,
			run: () => change(field).catch(error => this.notifications.error(toErrorMessage(error))),
		}));
	}

	private getItemActions(selection: SessionsViewSelection, item: SessionListItem): IAction[] {
		this.catalogMenu.clear();
		const order = this.tree.orderActions(item.domNode, 'row');
		if (selection.kind === 'untitled') {
			return this.getConversationActions(item, {
				target: { untitledSessionId: selection.session.untitledSessionId },
				groups: [['2_organize', order]],
			});
		}
		const { session, threadId } = selection.active;
		const project = this.getOrganization(item.domNode)?.project;
		const destination = this.mode === 'code' ? projectContinuationTarget(selection.active, this.projects, project?.current) : undefined;
		return this.getConversationActions(item, {
			target: { sessionId: session.sessionId, threadId },
			pinned: this.listModel.isSessionPinned(session),
			copy: sessionCopyOperations(selection.active, this.commands),
			continuation: destination && createProjectContinuationAction(selection.active, destination.id, this.commands),
			projectMenu: project && this.projectMenu(item, project),
			groups: [
				['1_state', automationVisibilityActions(this.listModel, session)],
				['2_organize', order],
			],
		});
	}

	private getConversationActions(item: SessionListItem, options: ConversationMenuOptions & { readonly catalog?: SessionsCatalogRow; }): IAction[] {
		if (!this.menuContext) return [];
		using context = this.menuContext.createScoped(item.domNode);
		const { target, catalog: row } = options;
		return conversationMenuActions(this.mode, this.menus, this.commands, context, this.sessionService, this.configuration, options).map(action => {
			if (action.id === 'agentSession.archive') return {
				...action, run: async () => {
					// Capture the row before archiving removes it from the list.
					const target = captureAnimationTarget(item.domNode);
					const archived = await action.run();
					if (archived === true && !this.isDisposed) {
						this.archiveAnimation.value = triggerConfettiAnimation(target);
					}
					return archived;
				},
			};
			if (action.id === 'agentSession.rename' && row?.rename && 'catalogId' in target) {
				const rename = row.rename;
				return { ...action, run: () => this.renameRow(item, row.title, rename, row.validateRename) };
			}
			const sessionActions = this.sessionActions;
			if (action.id === 'agentSession.rename' && sessionActions && !('catalogId' in target)) {
				return {
					...action,
					run: () => {
						const captured = sessionActions.resolveTarget(target);
						this.renameRow(item, captured.title, async title => {
							await sessionActions.renameSession((await captured.resolve()).sessionId, title);
						});
					},
				};
			}
			if (action.id === 'sessions.list.togglePin') return {
				...action, run: async () => {
					const catalogId = this.catalogRows.get(SessionsListTree.id(item.domNode))?.id;
					const id = await action.run();
					if (catalogId !== undefined) this.revealAfterPin(item, { catalogId });
					else if (typeof id === 'string') this.revealAfterPin(item, { sessionId: id });
				}
			};
			return action;
		});
	}

	private revealAfterPin(item: SessionListItem, target: { readonly sessionId: string; } | { readonly catalogId: string; }): void {
		if (this.isDisposed) return;
		let rowId: string | undefined;
		if ('catalogId' in target) {
			// Prefer the canonical shortcut when present, then a selected project row.
			if (this.catalogRows.has(target.catalogId) && this.items.get(target.catalogId)?.active) {
				rowId = target.catalogId;
			} else {
				for (const [id, row] of this.catalogRows) {
					if (row.id === target.catalogId && this.items.get(id)?.active && this.tree.model.has(id)) {
						rowId = id;
						break;
					}
				}
			}
		} else {
			const active = this.displayedSelection;
			if (active?.kind === 'session' && active.active.session.sessionId === target.sessionId) {
				const thread = threadKey(target.sessionId, active.active.threadId);
				rowId = this.tree.model.has(thread) ? thread : sessionKey(target.sessionId);
			}
		}
		const row = rowId && this.tree.model.getElement(rowId);
		if (row && rowId) {
			this.tree.expandTo(rowId);
			this.tree.syncSelection(rowId);
			// Embedded lists rely on focus to scroll their shared viewport.
			this.tree.reveal(rowId);
			this.tree.focusRow(row, this.entry === undefined);
		} else if (item.domNode.isConnected) {
			this.tree.focusRow(item.domNode, true);
		}
	}


	private updateSessionPreview(item: SessionListItem, chat: IChat, projectName: string | undefined): void {
		item.preview.update(this.hoverService, {
			kind: 'codeConversation', title: item.title, projectName, timestamp: chat.updatedAt.get()?.getTime(),
			branch: chat.gitBranch.get(),
		});
	}

	private get displayedSelection(): SessionsViewSelection | undefined {
		if (this.catalog || this.customViews.activeCustomView.get()) return undefined;
		const activeContext = this.entry?.activeContext;
		if (activeContext ? !this.contextKeys?.getValue(activeContext)
			: this.contextKeys?.getValue(this.mode === 'code' ? CodeConversationPageContext.key : ChatNavigationSelectedContext.key) === false) return undefined;
		return this.viewService.codeHost.selection.get();
	}

	private unlistedSessionId(selection: SessionsViewSelection | undefined): string | undefined {
		const session = selection?.kind === 'session' ? selection.active.session : undefined;
		return session && session.isArchived.get() === false && !this.listModel.isSessionListed(session)
			? session.sessionId : undefined;
	}

	private updateNativeSelection(): void {
		if (this.catalog) { return; }
		const selection = this.displayedSelection;
		// The active session exception can add or remove a row.
		if (this.unlistedSessionId(selection) !== this.activeUnlistedSessionId) {
			this.render();
			return;
		}
		let row: SessionListItem | undefined;
		if (selection?.kind === 'untitled') {
			row = this.items.get(`untitled:${selection.session.untitledSessionId}`);
		} else if (selection?.kind === 'session') {
			const { session, threadId } = selection.active;
			const root = this.items.get(sessionKey(session.sessionId));
			row = root?.selectionThreadId === threadId ? root : this.items.get(threadKey(session.sessionId, threadId));
		}
		if (row === this.selectedNativeRow) { return; }
		if (this.selectedNativeRow) {
			this.selectedNativeRow.setActive(false);
			this.items.get(recentRowKey(SessionsListTree.id(this.selectedNativeRow.domNode)))?.setActive(false);
		}
		this.selectedNativeRow = row;
		if (row) {
			row.setActive(true);
			this.items.get(recentRowKey(SessionsListTree.id(row.domNode)))?.setActive(true);
		}
		this.tree.syncSelection();
	}

	private updateScheduledCards(): void {
		if (this.automations && this.hoverService) {
			const messages = scheduledMessages(this.automations.automations.get());
			for (const item of this.scheduledCards.keys()) if (item.isDisposed) this.scheduledCards.deleteAndDispose(item);
			if (messages.size || this.scheduledCards.size) {
				for (const [, item] of this.items) {
					const plans = item.target && messages.get(JSON.stringify([item.target.sessionId, item.target.threadId]));
					const card = this.scheduledCards.get(item);
					if (!plans) {
						if (card) this.scheduledCards.deleteAndDispose(item);
					} else if (!card || plans.length !== card.plans.length || plans.some((plan, index) => plan !== card.plans[index])) {
						this.scheduledCards.set(item, new SessionScheduledRequestsCard(plans, item.domNode, this.hoverService, this.automations, this.instantiation, this.notifications));
					}
				}
			}
		}
	}

	private render(): void {
		const ownerDocument = this.domNode.ownerDocument;
		const { focused, restoreFocus } = this.tree.captureFocus();
		const present = new Set<string>();
		const activeSections = new Set<string>();
		const alerts = this.attention.get();
		const attentionLabel = alerts.size ? localize('sessions.list.needsAttention', 'Needs Attention') : '';
		const recent: HTMLElement[] = [];
		const childrenByRow = new Map<HTMLElement, readonly HTMLElement[]>();
		const sort = this.listModel.getSort(this.mode);
		const grouping = this.listModel.getGrouping(this.mode);
		const flat = grouping === 'none';
		const groupRecents = grouping !== 'projects' && grouping !== 'none';
		const sortKeys = new Map<HTMLElement, string | number>();
		const sortRows = (rows: readonly HTMLElement[]) => sortSessions(rows, sortKeys, sort.direction);
		this.catalogRows.clear();
		this.catalogForks.clear();
		this.catalogProjects.clear();
		const activeSelection = this.displayedSelection;
		this.activeUnlistedSessionId = this.unlistedSessionId(activeSelection);
		let selectedNativeRow: SessionListItem | undefined;
		const restingIcon = this.mode === 'code' ? quietSessionIcon : undefined;
		const itemFor = (key: string, kind: 'conversation' | 'draft' | 'command', icon = restingIcon, forkReference = false, iconKey = key): SessionListItem => {
			present.add(key);
			let item = this.items.get(key);
			if (!item) {
				const entry = this.catalogRows.get(key);
				const setIcon = entry ? entry.setIcon && ((icon: Icon | undefined) => this.catalogRows.get(key)?.setIcon?.(icon))
					: (icon: Icon | undefined) => this.listModel.setRowIcon(iconKey, icon?.id);
				const leading = kind === 'conversation'
					? this.instantiation.createInstance(SessionLeadingIcon, ownerDocument, '', forkReference ? undefined : setIcon)
					: undefined;
				item = this.items.set(key, new SessionListItem(ownerDocument, this.contextMenus, this.mode, icon, leading,
					(item, delegate) => this.showRowMenu(item, delegate),
					() => this.tree.syncSelection(key),
					(item, id) => this.revealAfterPin(item, { catalogId: id })));
			}
			item.domNode.dataset.item = key;
			if (item.leadingIcon && !forkReference && !this.catalogRows.has(key)) {
				const customId = this.listModel.getRowIcon(iconKey);
				item.customIcon = customId ? getRegisteredIcon(customId, ownerDocument) : undefined;
				item.defaultIcon = icon;
			}
			return item;
		};
		const sectionFor = (key: string, title: string, children: readonly HTMLElement[], kind: SessionListSectionKind = 'section',
			options?: {
				readonly open?: () => void;
				readonly select?: () => void;
				readonly group?: ISessionGroup;
				readonly project?: ProjectSummary;
				readonly projectAppearance?: CatalogProjectAppearance;
				readonly projectOperations?: SessionsCatalogProjectOperations;
				readonly catalogProjectId?: string;
				readonly startChat?: SessionsCatalogProject['startChat'];
				readonly preview?: SessionListPreviewContent;
				readonly showEmptyProject?: boolean;
				readonly status?: SessionsCatalogRow['status'];
			}): HTMLElement => {
			activeSections.add(key);
			const { open, group, project, projectAppearance, projectOperations, catalogProjectId } = options ?? {};
			const projectId = project?.id ?? catalogProjectId;
			const navigationOnly = project && !catalogProjectId && this.mode === 'chat';
			const section = this.sections.get(key) ?? this.sections.set(key, this.instantiation.createInstance(SessionListSection, ownerDocument, key, kind, this.mode,
				navigationOnly ? undefined : () => this.tree.setSectionCollapsed(key), projectId ? {
					id: projectId,
					unpin: (restoreFocus: () => void) => this.setProjectPinned(projectId, false, restoreFocus),
				} : undefined));
			collapseRenderers.set(section.domNode, section);
			const sorted = options?.showEmptyProject && !children.length ? [section.emptyProjectRow] : sortRows(children);
			childrenByRow.set(section.domNode, key === attentionSection ? sorted
				: reorderChildren(sorted, ids => this.listModel.getSessionOrder(this.mode, key, ids), 'rowOrderId'));
			const appearance = project ?? projectAppearance ?? group;
			section.update(title, {
				open,
				select: options?.select,
				actionLabel: open ? localize('sessions.list.openComparison', 'Open comparison {0}', title) : undefined,
				icon: appearance?.icon ? getRegisteredIcon(appearance.icon, ownerDocument) : undefined,
				color: appearance?.color ? `var(${colorCssVariable(appearance.color)})` : undefined,
			});
			if (group) {
				section.domNode.dataset.sectionOrderId = key;
				section.domNode.dataset.groupDropTarget = String(group.kind !== 'comparison');
				section.setContextMenu(anchor => this.showSectionMenu(section, group, anchor));
			}
			if (kind === 'project') {
				section.setProjectStatus(options?.status);
				if (projectId) section.setProjectPinState(this.projectPreferences.isPinned(projectId), false);
				const start = options?.startChat;
				section.setProjectNewSession(projectId && (project ? this.mode === 'code' || this.openProjectChat : start) ? () => {
					this.openCatalogItem(async signal => {
						if (signal.aborted) return;
						if (this.mode === 'code') await this.commands.executeCommand(NEW_CODE_SESSION_IN_PROJECT_COMMAND, { projectId });
						else if (this.contextKeys?.getValue(AgentWindowModeContext.key) !== 'code') {
							if (project) await this.openProjectChat?.(projectId);
							else await start?.(signal);
						}
					});
				} : undefined);
				if (options?.preview) section.preview?.update(this.hoverService, options.preview);
				if (project) {
					section.setProjectMenu(anchor => this.getLocalProjectActions(title, project, section, anchor));
				} else if (catalogProjectId) {
					const operations = projectOperations ?? {};
					const edit = this.editCatalogProject;
					const readDetails = operations.editDetails;
					section.setProjectMenu(anchor => this.getProjectActions(catalogProjectId, title, operations, section, anchor,
						edit && (readDetails || projectAppearance) ? restoreFocus => edit(
							signal => readCatalogProjectEdit(catalogProjectId, title, projectAppearance, readDetails, signal), restoreFocus,
						) : undefined));
				} else {
					section.setProjectMenu(undefined);
				}
			}
			return section.domNode;
		};
		const projectRows: HTMLElement[] = [];

		const snapshot = this.catalog?.snapshot.get();
		const external = snapshot && this.listModel.windowScope.filterCatalog(snapshot, id => this.sessionService.getSession(id));
		const pendingArchives = this.sessionService.pendingArchives.get();
		const recentItems = this.entry ? [] : this.listModel.recentItems.get().filter(item => !item.mode || item.mode === this.mode);
		this.contributedSessions.clear();
		for (const item of recentItems) {
			if (item.sessionId) this.contributedSessions.set(item.sessionId, item);
		}
		const catalog = getSessionsListEntries(this.catalog ? [] : this.sessionService.sessions.filter(session => !pendingArchives.has(session.sessionId)), this.listModel,
			activeSelection?.kind === 'session' ? activeSelection.active.session.sessionId : undefined, alerts);
		const standalone = recentItems.filter(item => !item.sessionId);
		const groups = this.groups.getGroups().filter(group => group.kind !== 'comparison' || this.listModel.showComparisonGroups);
		const sections = external?.sections ?? [];
		const catalogProjects = sections.flatMap(section => section.projects);
		const catalogEntries = new Map<string, SessionsCatalogRow>();
		const pinnedIds = new Set<string>();
		for (const section of sections) {
			for (const row of section.rows) {
				catalogEntries.set(row.id, row);
				if (section.key === 'pinned') pinnedIds.add(row.id);
			}
		}
		for (const project of catalogProjects) {
			for (const row of project.rows) if (!catalogEntries.has(row.id)) catalogEntries.set(row.id, row);
		}
		const placements = buildSessionsListModel({
			entries: [
				...standalone,
				...external ? Array.from(catalogEntries.values(), row => pinnedIds.has(row.id) ? { ...row, pinned: true } : row)
					: catalog.map(session => ({ id: sessionKey(session.sessionId), sessionId: session.sessionId, pinned: this.listModel.isSessionPinned(session) })),
			],
			projects: external ? catalogProjects.map(project => [project.key, project.rows.map(row => row.id)] as const)
				: this.projects.map(project => [project.id, project.sessionIds.map(sessionKey)] as const),
			groups: external ? sections.flatMap(section => {
				const groupId = getSessionGroupIdOfSection(section.key);
				return groupId === undefined ? [] : [[groupId, section.rows.map(row => row.id)] as const];
			})
				: groups.map(group => [group.sectionId, group.sessionIds.map(sessionKey)] as const),
			attention: alerts, showProjects: !flat && (!!external || this.mode === 'code'),
			includeShortcutsInRecents: !!external || this.mode === 'code',
		});
		const { pinned, attentionRows, sectionRows, contributedRecent, place } = createSessionListRows<HTMLElement>(placements);
		const forkChildren = new Map<string, SessionsCatalogRow[]>();
		const conversations = new Map<string, SessionsCatalogRow>();
		const catalogProjectNames = new Map<string, string>();
		for (const row of external?.forkEntries ?? []) conversations.set(row.id, row);
		for (const section of external?.sections ?? []) {
			for (const row of section.rows) conversations.set(row.id, row);
			for (const project of section.projects) {
				for (const row of project.rows) {
					conversations.set(row.id, row);
					// Pinned and flat rows can appear outside their project.
					if (!catalogProjectNames.has(row.id)) catalogProjectNames.set(row.id, project.title);
				}
			}
		}
		for (const row of conversations.values()) {
			const parent = row.forkSource?.id;
			if (!parent || parent === row.id) continue;
			const children = forkChildren.get(parent);
			if (children) children.push(row);
			else forkChildren.set(parent, [row]);
		}
		const renderCatalogRow = (row: SessionsCatalogRow, rootKey: string, ancestors: readonly string[], threadId?: string, projectName = catalogProjectNames.get(row.id)): SessionListItem => {
			const reference = ancestors.length > 0;
			const key = reference ? JSON.stringify(['fork', rootKey, row.id]) : rootKey;
			const item = itemFor(key, 'conversation', undefined, reference);
			const path = [...ancestors, row.id];
			const children = forkChildren.get(row.id)?.filter(child => !path.includes(child.id));
			const hasForks = !!children?.length;
			const openForkSource = row.forkSource?.open;
			const collapsedStatus = hasForks ? highestForkStatus(row, forkChildren, path) : undefined;
			item.updateCatalogRow(row, row.selected, () => this.openCatalogConversation(() => row.open(threadId)),
				openForkSource && (() => this.openCatalogConversation(openForkSource)),
				hasForks ? () => this.tree.setRowCollapsed(key) : undefined, reference, collapsedStatus, statusLabel => {
					item.preview.update(this.hoverService, {
						kind: 'chatConversation', title: row.title, projectName, timestamp: row.updatedAt ?? row.createdAt,
						timestampSource: row.timestampSource, statusLabel,
					});
				});
			if (hasForks) {
				this.catalogForks.set(item.domNode, {
					collapsedByDefault: !reference,
					// Keep canonical rows in their groups and only create branch shortcuts as needed.
					load: () => sortRows(children.map(child => renderCatalogRow(child, rootKey, path).domNode)).map(child => project(child, item.domNode)),
				});
			}
			const value = sort.field === 'name' ? row.title : sort.field === 'created' ? row.createdAt : row.updatedAt ?? row.createdAt;
			if (value !== undefined) sortKeys.set(item.domNode, value);
			return item;
		};
		const projectById = new Map(catalogProjects.map(project => [project.key, project]));
		for (const entry of standalone) {
			const row: SessionsCatalogRow = { ...entry, open: () => entry.open(), organization: () => undefined };
			place(entry.id, undefined, key => {
				this.catalogRows.set(key, row);
				const item = renderCatalogRow(row, key, []);
				item.button.setAttribute('aria-description', entry.description);
				item.setContextMenu(() => entry.getActions());
				return item.domNode;
			});
		}
		for (const row of catalogEntries.values()) {
			place(row.id, row.groupingContext, (key, section) => {
				const project = section.startsWith('project:') ? projectById.get(section.slice(8)) : undefined;
				const alert = section === attentionSection && row.sessionId ? alerts.get(row.sessionId) : undefined;
				this.catalogRows.set(key, row);
				const item = renderCatalogRow(row, key, [], alert?.threadId, project?.title);
				const threadId = alert?.threadId ?? row.rootThreadId;
				item.target = row.sessionId && threadId ? { sessionId: row.sessionId, threadId } : undefined;
				item.setContextMenu(token => this.getCatalogActions(row, item, token));
				if (project) item.domNode.dataset.parentProject = section;
				else delete item.domNode.dataset.parentProject;
				if (row.sessionId) item.domNode.dataset.rowOrderId = row.sessionId;
				else delete item.domNode.dataset.rowOrderId;
				return item.domNode;
			});
		}
		for (const section of sections) {
			for (const project of section.projects) {
				if (flat) continue;
				const children = sectionRows.get(`project:${project.key}`) ?? [];
				const historyComplete = project.historyComplete && !external?.loading;
				const preview = project.preview && historyComplete
					? { ...project.preview, conversationCount: project.rows.length }
					: project.preview;
				const key = `catalog-project:${project.key}`;
				const chatAnchor = children.at(-1);
				if (project.onExpand) this.catalogProjects.set(key, { load: project.onExpand });
				else if (project.loadMore) this.catalogProjects.set(key, { load: project.loadMore, anchor: chatAnchor });
				// Keep the project expandable while its first page is in flight.
				else if (project.loading) this.catalogProjects.set(key, {});
				const action = project.history ?? (project.loadMore && {
					label: localize({ bundle: 'ash.sessions', key: 'sessions.list.moreChats' }, 'Load more chats'), action: project.loadMore,
				});
				if (action) {
					const item = itemFor(`${key}:history`, 'command');
					item.update(action.label, false, action.action);
					children.push(item.domNode);
				}
				const node = sectionFor(key, project.title, children, 'project', {
					project: project.localProject, catalogProjectId: project.key, projectAppearance: project.appearance,
					startChat: project.startChat,
					showEmptyProject: historyComplete && !project.rows.length,
					status: getSessionsAggregateStatus(project.rows.map(row => forkChildren.has(row.id)
						? highestForkStatus(row, forkChildren, [row.id]) : row.status)),
					preview: { kind: 'project', mode: 'chat', title: project.title, details: preview },
					projectOperations: project.operations && {
						...project.operations,
						archive: project.operations.archive && (() => this.commands.executeCommand<boolean>(ARCHIVE_PROJECT_COMMAND, project.key, 'catalog')),
					},
				});
				node.dataset.catalogProject = 'true';
				node.dataset.projectId = project.key;
				node.dataset.item = `project:${project.key}`;
				node.classList.add('ash-chat-navigation-project');
				const sectionRow = this.sections.get(key)!;
				sectionRow.setLoading(project.loading);
				(section.key === 'pinned' ? pinned : projectRows).push(node);
			}
		}
		// Only explicit forks need a draft row under their source conversation.
		const catalogIds = new Set(catalog.map(session => session.sessionId));
		const nestedDrafts = new Map<string, HTMLElement[]>();
		for (const session of this.catalog ? [] : this.sessionService.untitledSessions) {
			if (!session.forkSource || !catalogIds.has(session.forkSource.sessionId)) continue;
			const selected = activeSelection?.kind === 'untitled' && activeSelection.session.untitledSessionId === session.untitledSessionId;
			const item = itemFor(`untitled:${session.untitledSessionId}`, 'draft');
			item.update(localize('sessions.list.draft', '{0} (draft)', session.title || localize('chat.sessions.new', 'New Session')), selected, () => this.openRow(options => this.viewService.openUntitledSession(session.untitledSessionId, options)));
			if (selected) { selectedNativeRow = item; }
			item.setContextMenu(() => this.getItemActions({ kind: 'untitled', session }, item));
			const id = session.forkSource.sessionId;
			const rows = nestedDrafts.get(id) ?? [];
			rows.push(item.domNode);
			nestedDrafts.set(id, rows);
		}
		const projectStatuses = new Map<string, SessionsCatalogRow['status']>();
		const projectNames = new Map<string, string>();
		for (const project of this.projects) {
			for (const id of project.sessionIds) if (!projectNames.has(id)) projectNames.set(id, project.name);
		}
		for (const session of catalog) {
			const current = activeSelection?.kind === 'session' && activeSelection.active.session.sessionId === session.sessionId ? activeSelection.active : undefined;
			const activeChats = session.chats.get().filter(chat => chat.isArchived.get() === false && !isInlineFollowUp(chat.origin.get()));
			const thread = getMainChat(session, activeChats) ?? activeChats[0];
			if (!thread) continue;
			if (!flat && projectNames.has(session.sessionId)) {
				const states = [session.management.get(), ...activeChats.map(chat => chat.management.get())];
				projectStatuses.set(session.sessionId, getSessionsAggregateStatus(states.map(state => getSessionListStatus(state, sessionManagementLabel(state)))));
			}
			const workspace = session.workspace.get();
			const projectName = projectNames.get(session.sessionId)
				?? getSessionWorkspaceDisplayInfo(workspace)?.label;
			const requests = this.github.getSessionPullRequests(session.sessionId);
			const requestLabels = requests.map(getPullRequestLabel);
			const nested = activeChats.filter(chat => chat !== thread && chat.origin.get().type !== 'agentSpawn');
			const id = sessionKey(session.sessionId);
			place(id, session, (key, section) => {
				const attention = section === attentionSection ? alerts.get(session.sessionId) : undefined;
				const copy = key !== id;
				const item = itemFor(key, 'conversation', restingIcon, false, id);
				sortKeys.set(item.domNode, sort.field === 'name' ? session.title.get() : sessionSortTime(session, sort.field));
				const targetId = attention?.threadId ?? thread.threadId;
				const management = attention?.reason === BlockedSessionReason.NeedsInput ? activeChats.find(chat => chat.threadId === attention.threadId)?.management.get() ?? session.management.get() : session.management.get();
				const contributed = this.contributedSessions.get(session.sessionId);
				const selected = current?.threadId === thread.threadId || !!contributed?.selected;
				if (contributed) item.defaultIcon = contributed.sidebarIcon;
				const previous = this.nativeRows.get(item);
				// A different Session's notification must not recreate menus, previews and status icons.
				if (previous?.session !== session || previous.revision !== session.revision || previous.management !== management || previous.projectName !== projectName || item.target?.threadId !== targetId) {
					this.nativeRows.set(item, { session, revision: session.revision, management, projectName });
					item.target = { sessionId: session.sessionId, threadId: targetId };
					item.selectionThreadId = thread.threadId;
					item.update(session.title.get() || localize('sessions.list.untitled', 'Untitled Session'), selected,
						() => {
							const source = this.contributedSessions.get(session.sessionId);
							if (source && targetId === thread.threadId) return source.open();
							return this.openRow(options => this.viewService.openSession(session.sessionId, targetId, options));
						}, management);
					item.setContextMenu(() => this.getItemActions({ kind: 'session', active: { session, threadId: thread.threadId } }, item));
					this.updateSessionPreview(item, thread, projectName);
				} else {
					item.setActive(selected);
				}
				if (selected && !copy) { selectedNativeRow = item; }
				item.updatePullRequests(getHighestPriorityPullRequestIcon(requests.map(request => request.icon)), requestLabels.join('\n'));
				const children = nested.map(chat => {
					const childId = threadKey(session.sessionId, chat.threadId);
					const child = itemFor(copy ? recentRowKey(childId) : childId, 'conversation', restingIcon, false, childId);
					const selected = current?.threadId === chat.threadId;
					const previous = this.nativeRows.get(child);
					if (previous?.session !== session || previous.revision !== session.revision || previous.projectName !== projectName) {
						this.nativeRows.set(child, { session, revision: session.revision, projectName });
						child.target = { sessionId: session.sessionId, threadId: chat.threadId };
						child.update(chat.title.get() || localize('sessions.list.untitledTask', 'Untitled Task'), selected,
							() => this.openRow(options => this.viewService.openSession(session.sessionId, chat.threadId, options)), chat.management.get());
						this.updateSessionPreview(child, chat, projectName);
						child.setContextMenu(() => this.getItemActions({ kind: 'session', active: { session, threadId: chat.threadId } }, child));
					} else {
						child.setActive(selected);
					}
					if (selected && !copy) selectedNativeRow = child;
					return child.domNode;
				});
				const descendants = copy ? children : [...children, ...(nestedDrafts.get(session.sessionId) ?? [])];
				item.setThreadToggle(descendants.length ? id : undefined, () => this.tree.setRowCollapsed(key));
				childrenByRow.set(item.domNode, descendants);
				item.domNode.dataset.rowOrderId = session.sessionId;
				return item.domNode;
			});
		}
		const projects = projectRows;
		let hasProjectConversations = projectRows.length > 0;
		const sessionsState = this.sessionService.state;
		const chatGroups: HTMLElement[] = [];
		for (const project of flat ? [] : this.projects) {
			const members = sectionRows.get(`project:${project.id}`) ?? [];
			const count = project.sessionIds.filter(id => projectStatuses.has(id)).length;
			if (!count && !this.catalog && this.listModel.windowScope.filtered) continue;
			hasProjectConversations ||= members.length > 0;
			const key = `project:${project.id}`;
			const destination = this.projectPreferences.isPinned(project.id) ? pinned : projects;
			if (this.mode === 'code') {
				const node = sectionFor(key, project.name, members, 'project', {
					project,
					status: getSessionsAggregateStatus(project.sessionIds.map(id => projectStatuses.get(id))),
					showEmptyProject: !count && sessionsState !== 'loading' && sessionsState !== 'error',
				});
				this.sections.get(key)!.updateCodeProjectPreview(this.hoverService, project, count);
				node.dataset.projectId = project.id;
				destination.push(node);
			} else {
				const node = sectionFor(key, project.name, [], 'project', {
					project,
					select: () => { void this.commands.executeCommand('sessions.open.projects', project.id).catch(error => this.notifications.error(String(error))); },
					preview: {
						kind: 'project', mode: 'chat', title: project.name,
						details: {
							description: project.description, conversationCount: project.sessionCount, updatedAt: project.updatedAtMs,
							descriptionSource: project.description === undefined ? {
								key: JSON.stringify([project.id, project.revision]),
								load: async token => (await raceCancellationError(this.projectService.read(project.id), token)).description,
							} : undefined,
						},
					},
				});
				node.dataset.projectId = project.id;
				node.dataset.item = key;
				destination.push(node);
			}
		}
		for (const group of groups) {
			const sectionId = getSessionGroupSectionId(group.sectionId);
			if (external ? !sections.some(section => section.key === sectionId)
				: group.sessionIds.length && !group.sessionIds.some(id => catalogIds.has(id))) continue;
			const members = sectionRows.get(sectionId) ?? [];
			(this.mode === 'code' ? recent : chatGroups).push(sectionFor(sectionId, group.name, members, this.mode === 'code' ? 'subgroup' : 'section', {
				open: group.kind === 'comparison' ? () => {
					void this.commands.executeCommand(OPEN_SESSION_COMPARISON_COMMAND_ID, group.sectionId).catch(error => this.notifications.error(String(error)));
				} : undefined,
				group,
			}));
		}
		const orderedRecent = reorderChildren(recent, ids => this.sectionOrder.getOrder(this.mode, ids), 'sectionOrderId');
		if (!groupRecents) {
			for (const [row] of contributedRecent) orderedRecent.push(row);
		} else {
			const ungrouped = contributedRecent;
			const repositoryFor = grouping === 'repository'
				? this.repositoryGroups.prepare(ungrouped.flatMap(([, session]) => session ? [session] : []))
				: undefined;
			const buckets = new Map<string, { readonly label: string; readonly rows: HTMLElement[]; }>();
			for (const [row, session] of ungrouped) {
				const resolved = session && repositoryFor?.(session);
				const context = resolved?.context ?? session;
				const { id, label } = sessionBucket(context, grouping, resolved?.repository, sessionManagementLabel(context?.management.get()));
				let bucket = buckets.get(id);
				if (!bucket) {
					bucket = { label, rows: [] };
					buckets.set(id, bucket);
				}
				bucket.rows.push(row);
			}
			for (const [id, bucket] of [...buckets].sort((left, right) => left[1].label.localeCompare(right[1].label))) {
				orderedRecent.push(sectionFor(`grouping:${grouping}:${id}`, bucket.label, bucket.rows, 'subgroup'));
			}
		}
		const drafts = this.pendingSections?.get().find(section => section.id === 'drafts');
		const draftRows: HTMLElement[] = [];
		for (const pending of drafts?.items ?? []) {
			const session = pending.draft;
			if (!this.listModel.windowScope.includesDraft(session.untitledSessionId, this.sessionService)) continue;
			// Without the compact Chat host, both modes share the same composer.
			const mode = session.mode ?? (CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND) ? 'code' : this.mode);
			if (mode !== this.mode) continue;
			const key = `untitled:${pending.id}`;
			// A fork already attached to a visible parent keeps its nested row.
			if (present.has(key)) continue;
			const item = itemFor(key, 'draft');
			item.update(pending.title, false, () => this.openRow(options => pending.open(options ?? {})));
			item.setContextMenu(() => this.getItemActions({ kind: 'untitled', session }, item));
			draftRows.push(item.domNode);
		}
		const showEmpty = !draftRows.length && orderedRecent.length === 0 && pinned.length === 0 && attentionRows.length === 0 && chatGroups.length === 0 && !hasProjectConversations;
		const loading = sessionsState === 'loading' || external?.loading;
		const busy = String(loading || this.projectsLoading);
		if (this.tree.element.getAttribute('aria-busy') !== busy) this.tree.element.setAttribute('aria-busy', busy);
		const emptyStatus = loading ? localize('sessions.list.loading', 'Loading sessions…') : this.sessionService.error;
		if (showEmpty && emptyStatus && this.empty.textContent !== emptyStatus) this.empty.textContent = emptyStatus;
		const ordered: HTMLElement[] = [];
		let toolbarSection: HTMLElement | undefined;
		if (pinned.length) ordered.push(sectionFor('pinned', localize('sessions.list.pinned', 'Pinned'), pinned));
		if (attentionRows.length) ordered.push(sectionFor(attentionSection, attentionLabel, attentionRows));
		if (drafts && draftRows.length) ordered.push(sectionFor(drafts.id, drafts.label, draftRows));
		if (!flat) {
			toolbarSection = sectionFor('projects', localize('projects.title', 'Projects'), projects);
			ordered.push(toolbarSection);
		}
		ordered.push(...reorderChildren(chatGroups, ids => this.sectionOrder.getOrder(this.mode, ids), 'sectionOrderId'));
		if (flat || orderedRecent.length || pinned.length || hasProjectConversations) {
			const label = !flat && this.mode === 'chat' && !this.catalog ? localize('sessions.list.chats', 'Chats') : localize('sessions.list.recents', 'Recents');
			const recents = sectionFor('recent', label, orderedRecent);
			ordered.push(recents);
			if (flat) toolbarSection = recents;
		}
		if (showEmpty && emptyStatus) ordered.push(this.empty);
		// A filtered or collapsed first page may not fill a viewport. Keep the cursor keyboard-accessible.
		if (!this.catalog && !loading && this.sessionService.hasMoreSessions?.(false)) {
			const more = itemFor('history:next', 'command');
			const label = this.mode === 'code'
				? localize({ bundle: 'ash.sessions', key: 'sessions.list.moreSessions' }, 'Load more sessions')
				: localize({ bundle: 'ash.sessions', key: 'sessions.list.moreChats' }, 'Load more chats');
			more.update(label, false, () => {
				void this.sessionService.loadMoreSessions?.(false).catch(error => this.notifications.error(toErrorMessage(error)));
			});
			ordered.push(more.domNode);
		}
		const toolbar = this.listToolbar.element;
		const movedTo = toolbar.parentElement !== toolbarSection ? toolbarSection : undefined;
		if (movedTo) {
			// Keep the trigger when switching groups so the menu can return focus to it.
			toolbar.parentElement?.classList.remove('ash-sessions-list-section-with-actions');
			movedTo.classList.add('ash-sessions-list-section-with-actions');
			movedTo.append(toolbar);
		}
		const project = (element: HTMLElement, parent?: HTMLElement): ObjectTreeElement<HTMLElement> => {
			const key = element.dataset.section;
			const rowChildren = childrenByRow.get(element) ?? [];
			const projectSection = key === 'projects' || (flat && key === 'recent') || element.dataset.projectId !== undefined;
			const fork = this.catalogForks.get(element);
			const codeProject = this.mode === 'code' && element.dataset.projectId !== undefined;
			const sessionId = element.dataset.sessionCollapseId;
			const collapsible = !!fork || sessionId !== undefined || key !== undefined && (!projectSection || codeProject || rowChildren.length > 0 || this.catalogProjects.has(key));
			let collapsed: ObjectTreeElementCollapseState | undefined;
			if (fork) {
				const id = SessionsListTree.id(element);
				const isCollapsed = this.stateStorage.getSavedCollapseState(`fork:${id}`, fork.collapsedByDefault);
				collapsed = isCollapsed ? ObjectTreeElementCollapseState.Collapsed : ObjectTreeElementCollapseState.Expanded;
				// A retained tree row can rebuild its toolbar without changing the twistie state.
				collapseRenderers.get(element)?.renderCollapse(isCollapsed, true);
			} else if (sessionId !== undefined) {
				const saved = this.stateStorage.getSavedCollapseState(sessionId);
				collapsed = saved ? ObjectTreeElementCollapseState.Collapsed : ObjectTreeElementCollapseState.Expanded;
			} else if (key !== undefined && collapsible) {
				const saved = this.stateStorage.getSavedCollapseState(key, key === 'drafts' || element.dataset.catalogProject === 'true');
				collapsed = saved ? ObjectTreeElementCollapseState.Collapsed : ObjectTreeElementCollapseState.Expanded;
			}
			updateSessionIndent(element, parent);
			const parentProject = parent?.dataset.projectId;
			const projectId = parentProject ?? parent?.dataset.parentProjectId;
			if (projectId) element.dataset.parentProjectId = projectId;
			else delete element.dataset.parentProjectId;
			const item = element.dataset.item && this.items.get(element.dataset.item);
			if (item) item.updateRestingIcon(this.mode === 'chat' ? this.storage : undefined, !!projectId);
			const groupDropTarget = parent?.dataset.groupDropTarget;
			if (key === undefined) {
				if (groupDropTarget) element.dataset.groupDropTarget = groupDropTarget;
				else delete element.dataset.groupDropTarget;
			}
			if (parent) {
				const { section, parentSection } = parent.dataset;
				element.dataset.parentSection = (parentProject === undefined ? section : undefined) ?? parentSection ?? '';
			} else delete element.dataset.parentSection;
			const children = fork && (this.finding || collapsed === ObjectTreeElementCollapseState.Expanded) ? fork.load() : rowChildren.map(child => project(child, element));
			return { element, children, collapsible, collapsed };
		};
		const branches = ordered.map(element => project(element));
		for (const key of this.items.keys()) if (!present.has(key)) this.items.deleteAndDispose(key);
		this.updateScheduledCards();
		for (const key of this.sections.keys()) if (!activeSections.has(key)) this.sections.deleteAndDispose(key);
		this.selectedNativeRow = selectedNativeRow;
		this.tree.updateChildren(branches);
		if (movedTo && focused && toolbar.contains(focused)) {
			this.tree.reveal(SessionsListTree.id(movedTo));
		}
		if (this.catalog || this.sessionService.hasMoreSessions?.(false)) this.catalogPaging.schedule();
		this.tree.syncSelection();
		restoreFocus(() => this.focus());
		// Restore focus after moving the toolbar before a menu refresh can replace its buttons.
		this.updateListToolbar();
	}
}

function highestForkStatus(row: SessionsCatalogRow, children: ReadonlyMap<string, readonly SessionsCatalogRow[]>, ancestors: readonly string[]): SessionsCatalogRow['status'] {
	let status = row.status;
	const seen = new Set(ancestors);
	const pending = [...children.get(row.id) ?? []];
	while (pending.length) {
		const child = pending.pop()!;
		if (seen.has(child.id)) continue;
		seen.add(child.id);
		status = getSessionsAggregateStatus([status, child.status]);
		pending.push(...children.get(child.id) ?? []);
	}
	return status;
}

class CreateProjectActionViewItem extends ButtonActionViewItem {
	override render(container: HTMLElement): void {
		super.render(container);
		this.button.element.setAttribute('aria-haspopup', 'dialog');
	}
}

class SessionListItem extends AbstractDisposable {
	readonly domNode: HTMLElement;
	target: { readonly sessionId: string; readonly threadId: string; } | undefined;
	selectionThreadId: string | undefined;
	private artifactKey: string | undefined;
	customIcon: Icon | undefined;
	defaultIcon: Icon | undefined;
	readonly button: HTMLButtonElement;
	readonly preview: SessionListPreview;
	get title(): string { return this.row.title; }
	private readonly actions: WorkbenchToolBar;
	private readonly moreAction: IAction;
	private readonly row: SessionListRowRenderer;
	private readonly pullRequest: HTMLSpanElement;
	private readonly statusAnnouncement: HTMLSpanElement;
	private managementDescription: string | undefined;
	private catalogCollapsed = false;
	private collapsedStatus: SessionsCatalogRow['status'];
	private updateCatalogPreview?: (statusLabel: string | undefined) => void;
	private pullRequestDescription = '';
	private pullRequestIconKey: string | undefined;
	private open: () => void = () => { };
	private readonly clickListener;
	private readonly contextListeners;
	private getActions: ((token: CancellationToken) => IAction[] | Promise<IAction[]>) | undefined;
	private moreDropdown: DropdownMenuActionViewItem | undefined;
	private catalogRow: SessionsCatalogRow | undefined;
	private toggleForks: (() => void) | undefined;

	describe(children: readonly ISessionsListTreeNode[]): ISessionsListTreeNode {
		const id = this.domNode.dataset.item!;
		const kind = this.selectionThreadId !== undefined ? 'session' : this.catalogRow || this.target ? 'chat' : 'draft';
		return {
			id, kind, label: this.row.title, ...this.target,
			...(children.length ? { children } : {})
		};
	}

	constructor(ownerDocument: Document, contextMenus: IContextMenuService, mode: 'chat' | 'code',
		icon: ThemeIcon | undefined, readonly leadingIcon: SessionLeadingIcon | undefined,
		showMenuForRow: (item: SessionListItem, delegate: IContextMenuDelegate) => void,
		private readonly onActivate: () => void, private readonly didPinCatalogRow: (item: SessionListItem, id: string) => void,
	) {
		super();
		this.row = new SessionListRowRenderer(ownerDocument, leadingIcon?.element);
		this.domNode = this.row.element;
		this.button = this.row.button;
		this.preview = new SessionListPreview(this.button, this.domNode);
		this.moreAction = rowMoreAction(() => this.moreDropdown?.show(true), false);
		this.actions = new WorkbenchToolBar(this.domNode, contextMenus, {
			actionViewItemProvider: (action, options) => {
				if (action !== this.moreAction) return undefined;
				return this.moreDropdown = new DropdownMenuActionViewItem(action, token => this.getActions?.(token) ?? [], {
					showContextMenu: delegate => showMenuForRow(this, delegate),
				}, { ...options, iconOnly: true });
			},
			ariaLabel: mode === 'code' ? localize('sessions.list.sessionActions', 'Session actions') : localize('sessions.list.actions', 'Chat actions'),
		});
		this.actions.element.classList.add('ash-sessions-list-actions');
		this.actions.element.hidden = true;
		this.row.observeActions(this.actions.element);
		this.row.setCollapseRenderer((collapsed, collapsible) => {
			if (this.domNode.dataset.sessionCollapseId !== undefined) {
				const toggle = this.actions.element.querySelector('[data-action-id="sessions.list.threads"] button');
				if (toggle) setAriaAttribute(toggle, 'expanded', String(!collapsed));
				return;
			}
			if (!this.toggleForks) return;
			this.catalogCollapsed = collapsed && collapsible;
			this.updateCatalogStatus();
			const toggle = this.actions.element.querySelector('[data-action-id="sessions.list.forkTree"] button');
			if (toggle) setAriaAttribute(toggle, 'expanded', collapsible ? String(!collapsed) : undefined);
		});
		this.statusAnnouncement = h(ownerDocument, 'span', {
			className: 'ash-aria-live',
			attributes: { 'aria-live': 'polite' },
		});
		this.domNode.append(this.statusAnnouncement);
		this.pullRequest = h(ownerDocument, 'span');
		this.pullRequest.className = 'ash-sessions-list-pr';
		this.pullRequest.setAttribute('aria-hidden', 'true');
		this.pullRequest.hidden = true;
		// Keep attention metadata clear of the trailing hover actions.
		this.button.prepend(this.pullRequest);
		if (icon && !leadingIcon) {
			this.button.prepend(appendIcon(icon, this.button));
		}
		this.button.setAttribute('aria-current', 'false');
		this.clickListener = addDisposableListener(this.button, 'click', () => this.activate());
		const showMenu = (event: MouseEvent | KeyboardEvent): void => {
			if (!this.getActions) return;
			event.preventDefault(); event.stopPropagation();
			const keyboard = event.type !== 'contextmenu';
			if (keyboard && event.target === this.moreButton) {
				this.moreDropdown?.show(true);
				return;
			}
			const anchor = keyboard ? this.button : {
				x: (event as MouseEvent).clientX, y: (event as MouseEvent).clientY, targetWindow: getWindow(this.domNode),
			};
			const present = (actions: IAction[]) => {
				if (actions.length && this.domNode.isConnected) showMenuForRow(this, {
					getAnchor: () => anchor, getActions: () => actions, autoSelectFirstItem: keyboard,
				});
			};
			const actions = this.getActions(CancellationToken.None);
			if (actions instanceof Promise) void actions.then(present);
			else present(actions);
		};
		this.contextListeners = [
			addDisposableListener(this.domNode, 'contextmenu', showMenu),
			addDisposableListener(this.domNode, 'focusout', event => {
				if (!isNode(event.relatedTarget) || !this.domNode.contains(event.relatedTarget)) {
					this.domNode.classList.remove('menu-dismissed-by-pointer');
				}
			}),
			addDisposableListener(this.domNode, 'keydown', event => {
				this.domNode.classList.remove('menu-dismissed-by-pointer');
				if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) showMenu(event);
			}),
		];
	}

	setThreadToggle(id: string | undefined, run: () => void): void {
		if (this.domNode.dataset.sessionCollapseId === id) return;
		if (id === undefined) {
			delete this.domNode.dataset.sessionCollapseId;
			this.actions.setActions([this.moreAction]);
			return;
		}
		this.domNode.dataset.sessionCollapseId = id;
		const label = localize('sessions.list.threads', 'Session threads');
		this.actions.setActions([{ id: 'sessions.list.threads', label, tooltip: label, enabled: true, icon: Lxicon.gitBranch, run }, this.moreAction]);
	}

	setContextMenu(actions: (token: CancellationToken) => IAction[] | Promise<IAction[]>): void {
		this.getActions = actions;
		if (!this.moreButton) this.actions.setActions([this.moreAction]);
		this.actions.element.hidden = false;
		if (this.catalogRow) this.setDisabled(!!this.catalogRow.disabled, !!this.catalogRow.actionsDisabled);
	}

	dismissMenuFromPointer(): void {
		// The shield can return focus to More without a new browser focus modality.
		this.domNode.classList.toggle('menu-dismissed-by-pointer', this.domNode.matches(':focus-within'));
	}

	get moreButton(): HTMLButtonElement | null {
		return this.actions.element.querySelector('[data-action-id="sessions.list.more"] button');
	}

	setDisabled(disabled: boolean, actionsDisabled: boolean): void {
		if (this.button.disabled !== disabled) this.button.disabled = disabled;
		const disableActions = disabled || actionsDisabled;
		for (const button of this.domNode.querySelectorAll('button')) {
			if (button !== this.button && button.disabled !== disableActions) button.disabled = disableActions;
		}
	}

	refreshArtifactIcon(storage: IStorageService, key: string): void {
		if (this.artifactKey !== key) return;
		this.artifactKey = undefined;
		this.updateRestingIcon(storage, false);
	}

	updateRestingIcon(chatStorage: IStorageService | undefined, inProject: boolean): void {
		if (!this.leadingIcon) return;
		const sessionId = this.catalogRow?.sessionId ?? this.target?.sessionId;
		const threadId = this.catalogRow?.rootThreadId ?? this.target?.threadId;
		if (chatStorage && !inProject && !this.customIcon && sessionId && threadId) {
			const key = artifactBindingKey(sessionId, threadId);
			if (this.artifactKey === key) return;
			this.artifactKey = key;
			const bindings = getThreadArtifactBindings(chatStorage, sessionId, threadId);
			if (bindings.length) {
				const counts = new Map<typeof bindings[number]['kind'], number>();
				for (const { kind } of bindings) counts.set(kind, (counts.get(kind) ?? 0) + 1);
				const description = [...counts].map(([kind, count]) => `${getArtifactTitle(kind)} × ${count}`).join(' · ');
				this.leadingIcon.setRestingIcon(counts.size === 1 ? getArtifactIcon(bindings[0].kind) : Lxicon.artifacts, description);
				return;
			}
		} else {
			this.artifactKey = undefined;
		}
		this.leadingIcon.setRestingIcon(this.customIcon ?? (inProject ? undefined : this.defaultIcon));
	}

	updateCatalogRow(entry: SessionsCatalogRow, selected: boolean, open: () => void, openForkSource: (() => void) | undefined,
		toggleForks: (() => void) | undefined, reference: boolean, collapsedStatus: SessionsCatalogRow['status'],
		updatePreview: (statusLabel: string | undefined) => void): void {
		const previous = this.catalogRow;
		const hadForks = !!this.toggleForks;
		this.catalogRow = entry;
		this.toggleForks = toggleForks;
		this.collapsedStatus = collapsedStatus;
		this.updateCatalogPreview = updatePreview;
		this.updateRow(entry.title, selected, open, this.catalogStatus()?.label);
		if (!previous) {
			this.domNode.classList.add('ash-chat-navigation-row');
			this.button.classList.add('ash-chat-navigation-item');
		}
		const icon = entry.iconId ? getRegisteredIcon(entry.iconId, this.domNode.ownerDocument) : undefined;
		this.customIcon = entry.forkSource ? Lxicon.fork : icon;
		this.defaultIcon = entry.sidebarIcon;
		this.leadingIcon?.setNavigationAction(entry.forkSource && localize('sessions.list.forkSource', 'Forked from: {0}', entry.forkSource.title), openForkSource);
		this.updateCatalogStatus();
		if (!previous || hadForks !== !!toggleForks || !!previous.setPinned !== !!entry.setPinned || previous.pinned !== entry.pinned) {
			const actions: IAction[] = [];
			if (toggleForks) {
				const label = localize('sessions.list.forkTree', 'Chat branches');
				actions.push({
					id: 'sessions.list.forkTree', label, tooltip: label, enabled: true,
					icon: Lxicon.gitBranch, run: () => this.toggleForks?.(),
				});
			}
			if (!reference && entry.setPinned) {
				const label = entry.pinned ? localize('sessions.chatList.unpin', 'Unpin chat') : localize('sessions.chatList.pin', 'Pin chat');
				actions.push({
					id: 'sessions.chatList.pin', label, tooltip: label, enabled: true, checked: !!entry.pinned,
					icon: entry.pinned ? Lxicon.pinFilled : Lxicon.pin,
					run: async () => {
						const row = this.catalogRow;
						if (!row?.setPinned) return;
						await row.setPinned(!row.pinned);
						this.didPinCatalogRow(this, row.id);
					},
				});
			}
			if (!reference) actions.push(this.moreAction);
			this.actions.setActions(actions);
		}
		if (reference) {
			this.actions.element.hidden = !toggleForks;
			this.setDisabled(!!entry.disabled, !!entry.actionsDisabled);
		}
	}

	private catalogStatus(): SessionsCatalogRow['status'] {
		return (this.catalogCollapsed && this.collapsedStatus) || this.catalogRow?.status;
	}

	private updateCatalogStatus(): void {
		const status = this.catalogStatus();
		this.leadingIcon?.setStatus(status);
		this.updateCatalogPreview?.(status?.label);
		this.managementDescription = status?.label;
		this.updateDescription();
		if (this.statusAnnouncement.textContent !== (status?.label ?? '')) {
			this.statusAnnouncement.textContent = status?.label ?? '';
		}
	}

	update(title: string, selected: boolean, open: () => void, management?: SessionManagementInfo): void {
		const state = sessionManagementLabel(management);
		this.updateRow(title, selected, open, [state, management?.activity?.text, management?.summary].filter(Boolean).join('. '));
		this.leadingIcon?.setStatus(getSessionListStatus(management, state));
		if (this.statusAnnouncement.textContent !== (state ?? '')) this.statusAnnouncement.textContent = state ?? '';
	}

	private updateRow(title: string, selected: boolean, open: () => void, description: string | undefined): void {
		this.row.setTitle(title, title);
		this.leadingIcon?.setTitle(title);
		this.managementDescription = description;
		this.updateDescription();
		this.setActive(selected);
		this.open = open;
	}

	activate(): void {
		this.onActivate();
		this.open();
	}

	get navigationId(): string | undefined {
		return this.catalogRow?.sessionId ?? this.catalogRow?.id ?? this.target?.sessionId;
	}

	active = false;

	setActive(selected: boolean): void {
		this.active = selected;
	}

	renderCurrent(selected: boolean): void {
		this.domNode.classList.toggle('selected', selected);
		const current = selected ? 'page' : 'false';
		if (this.button.getAttribute('aria-current') !== current) this.button.setAttribute('aria-current', current);
	}

	updatePullRequests(icon: ThemeIcon | undefined, description: string): void {
		const iconKey = icon && `${icon.id}:${icon.color?.id}`;
		if (this.pullRequestIconKey !== iconKey) {
			this.pullRequestIconKey = iconKey;
			this.pullRequest.replaceChildren();
			this.pullRequest.hidden = icon === undefined;
			if (icon) {
				appendIcon(icon, this.pullRequest);
				this.pullRequest.style.color = `var(${colorCssVariable(icon.color!.id)})`;
			}
		}
		this.pullRequestDescription = description;
		this.updateDescription();
	}

	private updateDescription(): void {
		const parts = [this.row.title, this.managementDescription, this.pullRequestDescription].filter(Boolean);
		this.preview.setFallback(parts.join('\n'));
		setAriaAttribute(this.button, 'label', parts.join('. '));
	}

	protected override disposeCore(): void {
		this.preview.dispose();
		this.leadingIcon?.dispose();
		this.clickListener.dispose();
		this.actions.dispose();
		for (const listener of this.contextListeners) listener.dispose();
		this.row.dispose();
	}
}
