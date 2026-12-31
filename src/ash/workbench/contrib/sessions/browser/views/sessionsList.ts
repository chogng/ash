import { IAutomationService } from '../../../../services/automation/common/automationService.js';
import { scheduledMessages, SessionScheduledRequestsCard } from './sessionScheduledRequestsCard.js';
import { SessionsListNotification } from './sessionsListNotification.js';
import { SessionsListRenderedRows } from './sessionsListRenderedRows.js';
import { SessionsListStateStorage } from './sessionsListStateStorage.js';
import type { IPendingSessionSection } from './pendingSessions.js';
import { getActiveSessionById, ISessionsManagementService } from '../../common/sessionsManagement.js';
import { SessionRepositoryGroups } from './sessionRepositoryGroups.js';
import { artifactSessionBindingKeyPrefix, onDidChangeDraftArtifactBindings } from '../../common/artifactSessionBinding.js';
import { equals } from '../../../../../base/common/arrays.js';
import { Iterable } from '../../../../../base/common/iterator.js';
import { IContextKeyService, type IScopedContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { AgentWindowModeContext, ChatNavigationSelectedContext, CodeConversationPageContext } from '../../common/sessionContextKeys.js';
import { ISessionsListModelService, type ISessionsListRecentItem, type SessionListTarget, type SessionGrouping } from '../sessionsListModelService.js';
import { Action, Separator, SubmenuAction, type IAction } from '../../../../../base/common/actions.js';
import { ISessionSectionOrderService } from '../../../../services/sessions/browser/sessionSectionOrderService.js';
import { projectForFolder, readCodeFolderAssignments, readLocalProjects, unassignedCodeFolder, workspaceFolderKey } from '../chat/sessionWorkspaceProjects.js';
import { WorkbenchToolBar } from '../../../../../platform/actions/browser/toolbar.js';
import { getFlatContextMenuActions } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { getSessionGroupIdOfSection, getSessionGroupSectionId, ISessionGroupsService, validateSessionGroupName, type ISessionGroup } from '../sessionGroupsService.js';
import { addDisposableListener, h, isHTMLElement } from '../../../../../base/browser/dom.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { observeResize } from '../../../../../base/browser/observer.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { onDidChangeLanguage, localize } from '../../../../../nls.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { captureAnimationTarget, triggerConfettiAnimation } from '../../../../../base/browser/ui/animations/animations.js';
import { createProjectContinuationAction, projectContinuationTarget } from '../projectContinuation.js';
import { getSessionsListEntries, sessionSortTime } from './sessionsListFilters.js';
import { InlineEditInputBox, renameData } from '../../../../browser/parts/views/inlineEditInputBox.js';
import { sessionListProjectActions, sessionProjectOrganization, type SessionListOrganization, type SessionListProjectOrganization } from './sessionProjectActions.js';
import { DomWidget } from '../../../../../platform/domWidget/browser/domWidget.js';
import { ISessionsService } from '../sessionsService.js';
import { OPEN_SESSION_COMPARISON_COMMAND_ID } from '../../../../common/sessionComparisonConstants.js';
import { IGitHubService } from '../github/githubService.js';
import { getPullRequestLabel } from '../github/pullRequestIconStatus.js';
import { getHighestPriorityPullRequestIcon } from '../../../../common/chatPullRequest.js';
import { getSessionListStatus, getSessionsAggregateStatus, reorderChildren, sessionBucket, sortSessions } from './sessionsListHelpers.js';
import { getMainChat, getSessionWindowMode, isInlineFollowUp, type IChat } from '../../../../services/sessions/common/session.js';
import { getSessionWorkspaceDisplayInfo } from '../../../../services/sessions/common/sessionWorkspaceDisplay.js';
import { autorun, derived, observableFromEvent, type IObservable, type IReader } from '../../../../../base/common/observable.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { WebAppServerUnavailableError } from '../../../../../platform/agentHost/browser/disconnectedAppServer.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { ICustomViewService } from '../customView.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { projectFolders, IProjectService, type ProjectSummary } from '../../../../../platform/projects/common/projectService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { ARCHIVE_PROJECT_COMMAND, NEW_CODE_SESSION_IN_PROJECT_COMMAND, confirmProjectDelete, readCatalogProjectEdit, renameProject, bindProjectMenuContext, type SidebarProjectMenuTarget, type ChatProjectEdit } from '../projects/projectsActions.js';
import { validateProjectName, IProjectsViewService } from '../projects/projectsView.js';
import {
	renderInlineRename, resumeInlineRename, SessionHeaderTemplate, SessionItemTemplate, SessionNotificationRenderer,
	SessionSectionRenderer, SessionGroupRenderer, SessionItemRenderer, SessionShowMoreRenderer, SessionPlaceholderRenderer,
	type SessionItemActions, type SessionTemplate,
} from './sessionsListRenderers.js';
import type { ObjectTreeElement, ObjectTreeNode } from '../../../../../base/browser/ui/tree/objectTreeModel.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import type { IContextMenuDelegate, ContextMenuAnchor } from '../../../../../base/browser/contextmenu.js';
import { Menus } from '../menus.js';
import type { SessionsCatalogAccessibility, SessionsCatalogListInput, SessionsCatalogProjectOperations, SessionsCatalogRow } from './sessionsCatalogList.js';
import { cancelOnDispose, CancellationToken } from '../../../../../base/common/cancellation.js';
import { raceCancellationError, RunOnceScheduler } from '../../../../../base/common/async.js';
import { ISessionProviderScopeService } from '../sessionProviderScope.js';
import { DropdownMenuActionViewItem } from '../../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { conversationMenuActions, conversationMenuPresentation, createConversationForkAction, createSessionGroup, sessionCopyOperations, type ConversationMenuOptions, automationVisibilityActions, sessionSortActions } from './sessionsListActions.js';
import type { SessionsViewSelection } from '../../../../services/sessions/browser/visibleSessions.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import type { SessionListPreviewContent } from '../sessionHoverContent.js';
import { IHoverService } from '../../../../../platform/hover/browser/hoverService.js';
import { IAgentSessionActionsService } from '../../../chat/browser/agentSessions/agentSessionsService.js';
import { buildSessionsListModel, createSessionListRows } from './sessionsListModel.js';
import { SessionsListTree } from './sessionsListTree.js';
import { attentionSection, sessionKey, threadKey, validateSessionName, type SessionListElement, type SessionStatusGroup, type SessionListStatus, type SessionItemKind, type SessionItemData, type SessionSectionData } from './sessionsListCommon.js';
import { ObjectTreeElementCollapseState } from '../../../../../base/browser/ui/tree/tree.js';
import type { URI } from '../../../../../base/common/uri.js';
import { BlockedSessionReason, IBlockedSessionsIndicatorService, type IBlockedSession } from '../blockedSessions.js';

const codeFolderProjectMigrationKey = 'sessions.code.folderProjectsMigrated';
const createCodeProjectAction = 'sessions.list.createCodeProject';

export type SessionsListPresentation = 'chat' | 'code' | ({
	readonly rowHeight?: number;
	readonly onDidOpenConversation?: () => void;
	readonly pendingSections?: IObservable<readonly IPendingSessionSection[]>;
} & (
		| {
			readonly createProject: () => Promise<void>;
			readonly editProject: (id: string, restoreFocus: () => void) => Promise<void>;
			readonly manageProjectBots: (id: string, restoreFocus: () => void) => Promise<void>;
		}
		| { readonly createChatProject: () => Promise<void>; readonly openProjectChat: (id: string) => Promise<void>; }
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
	private readonly selectionContextKey: string;
	private readonly editCatalogProject: Extract<SessionsListPresentation, { catalog: SessionsCatalogListInput; }>['editProject'];
	private readonly editCodeProject: Extract<SessionsListPresentation, { createProject: unknown; }>['editProject'] | undefined;
	private readonly manageProjectBots: Extract<SessionsListPresentation, { createProject: unknown; }>['manageProjectBots'] | undefined;
	private readonly tree: SessionsListTree;
	private readonly statusGrouping = this._register(new DisposableStore());
	private readonly pullRequestWatch = this._register(new MutableDisposable());
	private watchedSessions: string[] = [];
	private readonly archiveAnimation = this._register(new MutableDisposable());
	private readonly rowMenu = this._register(new MutableDisposable<DisposableStore>());
	readonly domNode: HTMLElement;
	readonly loading: IObservable<boolean>;
	private readonly listToolbar: WorkbenchToolBar;
	private readonly stateStorage: SessionsListStateStorage;
	private readonly filterAction: Action;
	private readonly createProjectAction: Action | undefined;
	private readonly automations: IAutomationService | undefined;
	private readonly rows: SessionsListRenderedRows;
	private readonly contributedSessions = new Map<string, ISessionsListRecentItem>();
	private selectedNativeRow?: string;
	private selectedForkId?: string;
	private editing?: { readonly id: string; readonly editor: InlineEditInputBox; };
	private menuRow?: string;
	private activeUnlistedSessionId: string | undefined;
	private projects: readonly (ProjectSummary & { readonly sessionIds: readonly string[]; readonly description?: string; })[] = [];
	private readonly repositoryGroups: SessionRepositoryGroups;
	private projectLoad = 0;
	private migratingCodeFolderProjects = false;
	private projectsFailed = false;
	private projectsLoading = false;
	private readonly undoNotice = this._register(new MutableDisposable<SessionsListNotification>());
	private readonly projectLoadNotice = this._register(new MutableDisposable());
	private readonly catalog: SessionsCatalogListInput | undefined;
	private readonly createProjectForConversation: ((creator: NonNullable<SessionListProjectOrganization['creator']>, restoreFocus: () => void) => void) | undefined;
	private readonly menuContext: IScopedContextKeyService;
	private readonly onDidOpenConversation?: () => void;
	private readonly pendingSections?: IObservable<readonly IPendingSessionSection[]>;
	private readonly attention: IObservable<ReadonlyMap<string, IBlockedSession>>;
	private readonly catalogViewport: HTMLElement | null | undefined;
	private readonly catalogForks = new Map<string, {
		readonly collapsed: boolean;
		readonly load: () => readonly ObjectTreeElement<SessionListElement>[];
	}>();
	private readonly catalogMenu = this._register(new MutableDisposable());
	private readonly inlineRename = this._register(new MutableDisposable<DisposableStore>());
	private readonly catalogProjects = new Map<string, { readonly load?: () => void; readonly anchor?: SessionListElement; }>();
	private readonly openingCatalogItem = this._register(new MutableDisposable());
	private readonly catalogPaging = this._register(new RunOnceScheduler(() => {
		if (!this.domNode.isConnected || !this.domNode.clientHeight) return;
		const viewport = this.catalogViewport;
		if (!this.catalog && viewport && viewport.scrollTop > 0 && this.sessionService.state === 'ready' && this.sessionService.hasMoreSessions?.(false)
			&& viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 96) {
			void this.sessionService.loadMoreSessions?.(false).catch(error => this.notifications.error(toErrorMessage(error)));
		}
		if (this.catalog && viewport && viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 32) {
			const expanded = this.tree.model.rootNodes.some(({ element, collapsed }) =>
				!collapsed && (element.sectionOrderId || element.section === 'recent' || element.section?.startsWith('grouping:')));
			if (expanded) this.catalog.loadMore?.();
		}
		for (const [key, project] of this.catalogProjects) {
			const id = `section:${key}`;
			const anchor = project.anchor ? project.anchor.id : id;
			if (project.load && this.tree.isCollapsed(id) === false && this.tree.getRelativeTop(anchor) !== null) project.load();
		}
	}, 0));

	private readonly sessionActions: IAgentSessionActionsService | undefined;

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
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IHoverService private readonly hoverService: IHoverService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) {
		super();
		this.sessionActions = instantiation.getOptional(IAgentSessionActionsService);
		this.automations = instantiation.getOptional(IAutomationService);
		this.repositoryGroups = this._register(new SessionRepositoryGroups(sessionService, instantiation.getOptional(ISessionProviderScopeService)));
		const contributed = typeof presentation !== 'string' && 'catalog' in presentation ? presentation : undefined;
		this.catalog = contributed?.catalog;
		this.createProjectForConversation = contributed?.createProjectForConversation;
		this.editCatalogProject = contributed?.editProject;
		const code = typeof presentation !== 'string' && 'createProject' in presentation ? presentation : undefined;
		this.editCodeProject = code?.editProject;
		this.manageProjectBots = code?.manageProjectBots;
		const mode = this.mode = typeof presentation === 'string' ? presentation : code ? 'code' : 'chat';
		const headers = {
			getProjectAppearance: (project: ProjectSummary) => this.projectPreferences.getProjectAppearance(project),
			bindHeader: (element: SessionListElement, template: SessionHeaderTemplate) => this.bindHeader(element, template),
			bindProject: (element: SessionListElement, template: SessionHeaderTemplate) => this.bindProject(element, template),
		};
		const itemActions = {
			showMenu: (item: SessionListElement, delegate: IContextMenuDelegate) => this.showRowMenu(item, delegate),
			activate: (id: string) => this.tree.syncSelection(id),
			toggleBranches: (id: string) => this.tree.setRowCollapsed(id),
			storage, hoverService,
			isCurrent: (id: string) => this.tree.currentId === id,
			getActions: (element: SessionListElement) => this.getRowActions(element),
			updateScheduledCard: (template: SessionItemTemplate) => this.updateScheduledCard(template),
		};
		this.rows = new SessionsListRenderedRows([
			new SessionSectionRenderer(instantiation, mode, headers),
			new SessionSectionRenderer(instantiation, mode, headers, SessionSectionRenderer.PROJECT_TEMPLATE_ID),
			new SessionGroupRenderer(instantiation, mode, {
				bindHeader: headers.bindHeader,
				showGroupMenu: (element, template, group, anchor) => this.showSectionMenu(element, template, group, anchor),
			}),
			new SessionItemRenderer(mode, contextMenus, itemActions),
			new SessionItemRenderer(mode, contextMenus, itemActions, SessionItemRenderer.CHAT_TEMPLATE_ID),
			new SessionItemRenderer(mode, contextMenus, itemActions, SessionItemRenderer.PENDING_TEMPLATE_ID),
			new SessionShowMoreRenderer(),
			new SessionPlaceholderRenderer(),
		], (element, template) => this.releaseRow(element, template), id => this.tree.isCollapsed(id),
			typeof presentation === 'string' ? undefined : presentation.rowHeight);
		if (this.automations) this._register(autorun(reader => {
			this.automations!.automations.read(reader);
			this.updateScheduledCards();
		}));
		this.stateStorage = new SessionsListStateStorage(mode, storage);
		this.openProjectChat = typeof presentation !== 'string' && 'openProjectChat' in presentation ? presentation.openProjectChat : undefined;
		this.selectionContextKey = mode === 'code' ? CodeConversationPageContext.key : ChatNavigationSelectedContext.key;
		if (typeof presentation !== 'string') {
			this.pendingSections = presentation.pendingSections;
			this.onDidOpenConversation = presentation.onDidOpenConversation;
		}
		this.attention = derived(reader => new Map(indicator.blockedSessions.read(reader).map(alert => [alert.session.sessionId, alert] as const)));
		const nativeLoading = observableFromEvent(this, sessionService.onDidChange, () => sessionService.state === 'loading' && sessionService.sessions.length > 0);
		this.loading = nativeLoading.map((loading, reader) => loading || !!this.catalog?.snapshot.read(reader).loading);
		const ownerDocument = container.ownerDocument;
		this.domNode = h(ownerDocument, 'section');
		this.domNode.className = 'ash-sessions-list';
		if (contributed) this.domNode.classList.add('ash-chat-navigation');
		this.domNode.tabIndex = -1;
		this.domNode.dataset.mode = mode;
		this.tree = this._register(new SessionsListTree(this.domNode, title, configuration, this.rows, {
			model: listModel, sections: this.sectionOrder, groups, mode,
		}, {
			organization: element => this.getOrganization(element),
			onError: error => this.notifications.error(toErrorMessage(error)),
		}));
		const list = this.tree.domNode;
		list.classList.add('ash-sessions-list-items');
		if (contributed) {
			list.classList.add('ash-chat-navigation-scrollable');
			this.tree.element.classList.add('ash-chat-navigation-list');
		}
		this.catalogViewport = list.querySelector(':scope > .ash-scrollbar-viewport');
		this._register(this.tree.onDidChangeCollapseState(({ element, node, collapsed }) => {
			if (element.data.header?.expandedDescription) this.tree.updateElementHeight(element.id, undefined);
			const fork = this.catalogForks.get(element.id);
			if (fork) {
				this.stateStorage.saveSectionCollapseState(`fork:${node.id}`, collapsed);
				if (!collapsed && !node.children.length) this.tree.setNodeChildren(node.id, fork.load());
				this.tree.syncSelection();
				return;
			}
			const key = element.section ?? element.sessionCollapseId;
			if (!collapsed && key && this.catalogProjects.has(key)) this.catalogPaging.schedule();
			if (key === undefined) return;
			this.stateStorage.saveSectionCollapseState(key, collapsed);
		}));
		const menuContext = this.menuContext = this._register(contextKeys.createScoped(this.domNode));
		const create = typeof presentation !== 'string' && 'createChatProject' in presentation ? presentation.createChatProject : code?.createProject;
		if (create) {
			const label = localize('sessions.activity.createProject', 'Create project');
			this.createProjectAction = this._register(new Action(code ? createCodeProjectAction : 'sessions.list.createChatProject', label, '', true, create));
			this.createProjectAction.tooltip = label;
		}
		const filterLabel = () => localize('sessions.list.groupAndSort', 'Group and sort');
		this.filterAction = this._register(new Action('sessions.list.filters', filterLabel(), '', true));
		this.filterAction.tooltip = this.filterAction.label;
		this.filterAction.icon = Lxicon.listFilter;
		const toolbarLabel = () => mode === 'chat' ? localize('sessions.list.chatHeaderActions', 'Chat List Actions')
			: localize('sessions.list.headerActions', 'Sessions List Actions');
		this.listToolbar = this._register(new WorkbenchToolBar(h(ownerDocument, 'div'), contextMenus, {
			ariaLabel: toolbarLabel(),
			actionViewItemProvider: (action, options) => {
				const iconOptions = { ...options, iconOnly: true };
				return new DropdownMenuActionViewItem(action, () => this.getFilterActions(), {
					showContextMenu: delegate => contextMenus.showContextMenu({
						...delegate,
						menuTarget: { element: this.listToolbar.element.closest<HTMLElement>('.ash-sessions-list-section')! },
						getMenuClassName: () => 'ash-sessions-list-menu',
						submenuClassName: 'ash-sessions-list-menu',
						iconPlacement: 'trailing',
						getCheckedActionsRepresentation: item => item.id.startsWith('sessions.list.groupBy.') || item.id.startsWith('sessions.list.workspace.') || item.id.startsWith('sessions.list.sort') ? 'radio' : 'checkbox',
					}),
				}, iconOptions);
			},
		}));
		this.listToolbar.setActions([this.filterAction]);
		this.listToolbar.element.classList.add('ash-sessions-list-more');
		this._register(addDisposableListener(this.listToolbar.element, 'click', event => event.stopPropagation()));
		this._register(listModel.undoService.registerPresenter({
			visible: () => this.domNode.isConnected && this.domNode.getClientRects().length > 0,
			show: (message, undo, closed) => this.undoNotice.value = new SessionsListNotification(this.domNode, message, undo, this.instantiation, () => this.focus(), closed),
		}));
		this._register(listModel.registerTree(mode, {
			read: () => this.tree.readTree(),
			revealSession: sessionId => {
				for (const node of this.tree.model.visibleNodes) {
					if (node.element.data.item?.target?.sessionId !== sessionId) continue;
					this.tree.reveal(node.id);
					return this.rows.get(node.id)?.button;
				}
				return undefined;
			},
			navigate: target => this.navigateSession(target),
		}));
		if (!this.catalog) {
			const keys = new Set([this.selectionContextKey]);
			this._register(contextKeys.onDidChangeContext(event => { if (event.affectsSome(keys)) this.updateNativeSelection(); }));
		}
		this._register(new SessionNotificationRenderer(this.domNode, mode, listModel.notices, this.instantiation, () => this.focus()));
		container.append(this.domNode);
		this._register(toDisposable(() => this.domNode.remove()));
		this._register(sessionService.onDidChange(() => {
			if (this.shouldMigrateCodeFolderProjects() && !this.projectsFailed) void this.loadProjects();
			else this.render();
		}));
		const refreshArtifactIcon = (key: string) => {
			for (const item of this.rows.visible()) {
				if (item instanceof SessionItemTemplate) item.refreshArtifactIcon(storage, key);
			}
		};
		this._register(onDidChangeDraftArtifactBindings(event => {
			if (event.storage === storage) refreshArtifactIcon(event.key);
		}));
		this._register(storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.WORKSPACE && event.key.startsWith(artifactSessionBindingKeyPrefix)) refreshArtifactIcon(event.key);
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
					if (!this.domNode.contains(event.relatedTarget as Node) && configuration.getValue<boolean>(accessibility.verbositySetting)) {
						status(accessibility.hint());
					}
				}));
			}
			this._register(addDisposableListener(list, 'focusin', () => this.catalogPaging.schedule()));
			this._register(autorun(reader => {
				catalog.snapshot.read(reader);
				this.render();
			}));
		}
		this._register(autorun(reader => {
			customViews.activeCustomView.read(reader);
			listModel.recentItems.read(reader);
			this.attention.read(reader);
			this.pendingSections?.read(reader);
			if (!this.catalog) this.projectPreferences.state.read(reader);
			if (!this.catalog && mode === 'code') sessionService.pendingArchives.read(reader);
			this.render();
		}));
		this.render();
		if (!this.catalog && projectService.isAvailable !== false) {
			this._register(projectService.onDidChange(() => { void this.loadProjects(); }));
			void this.loadProjects();
		}
	}

	private navigateSession(target: SessionListTarget): void {
		// Count each session once, even when several of its threads are visible.
		const rows = new Map<string, SessionListElement>();
		let current: string | undefined;
		for (const node of this.tree.model.visibleNodes) {
			const item = node.element.data.item;
			const id = item?.catalog?.sessionId ?? item?.catalog?.id ?? item?.target?.sessionId;
			if (!item || !id || item.catalog?.disabled) continue;
			if (item.active) current = id;
			if (!rows.has(id)) rows.set(id, node.element);
		}
		const index = current === undefined ? -1 : [...rows.keys()].indexOf(current);
		const position = target === 'next' ? index + 1
			: target === 'previous' ? (index < 0 ? rows.size : index) - 1
				: target === 'last' ? rows.size - 1 : target;
		const row = [...rows.values()][position];
		if (row && position !== index) {
			this.tree.reveal(row.id);
			this.tree.syncSelection(row.id);
			row.data.item?.open();
		}
	}

	private async openRow(open: (options: Parameters<ISessionsService['openSession']>[2]) => Promise<void>): Promise<void> {
		try {
			if (this.mode === 'chat' && this.contextKeys.getValue(this.selectionContextKey) === false) {
				// The workspace list stays mounted while a product page owns the center.
				await this.commands.executeCommand('sessions.open.chat');
			}
			if (this.isDisposed) return;
			await open(this.mode === 'code' ? { reveal: 'code' } : undefined);
			if (!this.isDisposed) this.onDidOpenConversation?.();
		} catch (error) {
			if (!this.isDisposed) this.notifications.error(String(error));
		}
	}

	private getFilterActions(): readonly IAction[] {
		const choice = (id: string, label: string, checked: boolean, run: () => void): IAction => ({ id, label, tooltip: '', enabled: true, checked, run });
		const submenu = (id: string, label: string, actions: readonly IAction[]): SubmenuAction =>
			Object.assign(new SubmenuAction(id, label, actions), { labelDescription: actions.find(action => action.checked)?.label });
		const sortMenu = (actions: readonly IAction[]) => submenu('sessions.list.sortBy', localize('sessions.list.sortBy', 'Sort by'), actions);
		const model = this.listModel;
		const contributed = getFlatContextMenuActions(this.menus.getMenuActions(Menus.SessionsViewFilter, undefined, this.menuContext));
		const scope = model.windowScope;
		const sessions = this.sessionService.sessions.filter(session => getSessionWindowMode(session) === this.mode);
		const folders = !scope.fixed ? scope.options(sessions) : undefined;
		const noWorkspace = folders && (scope.selected === 'none' || sessions.some(session => !session.workspace.get() && scope.matchesEnvironment(session)));
		const environments = scope.environments(sessions);
		const selectedGrouping = model.getGrouping(this.mode);
		const group = (value: SessionGrouping, label: string): IAction =>
			choice(`sessions.list.groupBy.${value}`, label, selectedGrouping === value, () => {
				// The toolbar moves to the new first heading. Blur it before removing the old row can trigger another render.
				const active = this.domNode.ownerDocument.activeElement;
				if (isHTMLElement(active) && this.listToolbar.element.contains(active)) active.blur();
				model.setGrouping(this.mode, value);
				this.listToolbar.focus();
			});
		const groups = [
			group('projects', localize('sessions.list.projectsAndGroups', 'Projects & groups')),
			group('status', localize('sessions.list.groupStatus', 'Status')),
			group('repository', localize('sessions.list.groupRepository', 'Repository')),
			group('environment', localize('sessions.list.groupEnvironment', 'Environment')),
			group('none', localize('sessions.list.groupFlat', 'None')),
		];
		const projects = this.getExpandableProjects();
		const projectActions: IAction[] = [];
		if (projects.length) {
			const expanded = projects.some(project => !project.collapsed);
			projectActions.push({
				id: 'sessions.list.toggleProjectExpansion', enabled: true, tooltip: '',
				label: expanded ? localize('sessions.list.collapseProjects', 'Collapse All Projects') : localize('sessions.list.expandProjects', 'Expand All Projects'),
				run: () => this.toggleProjectExpansion(),
			});
		}
		if (this.createProjectAction) projectActions.push(this.createProjectAction);
		const automation = model.automationSessionsMode;
		return Separator.join([
			submenu('sessions.list.groupBy', localize('sessions.list.groupBy', 'Group by'), groups),
			sortMenu(sessionSortActions(model, this.mode)),
			...(folders && (folders.size || scope.selected === 'none') ? [submenu('sessions.list.workspace', localize('sessions.list.workspace', 'Workspace'), [
				choice('sessions.list.workspace.all', localize('sessions.list.workspace.all', 'All Workspaces'), !scope.selected, () => scope.select(undefined)),
				...(noWorkspace ? [choice('sessions.list.workspace.none', localize('sessions.list.workspace.none', 'No Workspace'), scope.selected === 'none', () => scope.select('none'))] : []),
				...Array.from(folders, ([key, uri]) => choice('sessions.list.workspace.' + key,
					uri.authority ? uri.authority + uri.path : uri.fsPath,
					!!scope.selected && scope.selected !== 'none' && workspaceFolderKey(scope.selected) === key, () => scope.select(uri))),
			])] : []),
			...(environments.length > 1 || scope.environment ? [submenu('sessions.list.environment', localize('sessions.list.groupEnvironment', 'Environment'), [
				choice('sessions.list.environment.all', localize('sessions.list.environment.all', 'All Environments'), !scope.environment, () => scope.selectEnvironment(undefined, sessions)),
				...environments.map(environment => choice('sessions.list.environment.item.' + environment.id, environment.label,
					scope.environment?.id === environment.id, () => scope.selectEnvironment(environment, sessions))),
			])] : []),
			new SubmenuAction('sessions.list.show', localize('sessions.list.show', 'Show'), [
				...(selectedGrouping === 'status' ? [] : [
					choice('sessions.list.showAttentionGroup', localize('sessions.list.needsAttention', 'Needs Attention'),
						model.showAttentionGroup, () => model.setShowAttentionGroup(!model.showAttentionGroup)),
				]),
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
		], projectActions, [...contributed], [{
			id: 'sessionsViewPane.resetFilters', label: localize('sessions.list.resetFilters', 'Reset Filters'),
			tooltip: '', enabled: true, run: () => {
				const restoreScope = scope.reset();
				const restore = model.resetFilters(this.mode);
				if (!restore && !restoreScope) return;
				this.showUndo('filters', localize('sessions.list.filtersReset', 'Session list filters reset.'), () => {
					restore?.();
					restoreScope?.();
				});
			},
		}]);
	}

	private getExpandableProjects(): readonly ObjectTreeNode<SessionListElement>[] {
		const pinned = this.tree.model.getNode('section:pinned');
		return pinned?.children.filter(node => node.element.projectId !== undefined && node.collapsible) ?? [];
	}

	private toggleProjectExpansion(): void {
		if (this.isDisposed) return;
		const projects = this.getExpandableProjects();
		if (!projects.length) return;
		const collapse = projects.some(project => !project.collapsed);
		const document = this.domNode.ownerDocument;
		const focused = document.activeElement;
		this.stateStorage.saveBulkCollapseState(projects.map(project => project.element.section!), collapse);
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

	private async openCatalogConversation(open: () => void | Promise<void>): Promise<void> {
		this.openingCatalogItem.clear();
		try {
			await open();
			if (!this.isDisposed) this.onDidOpenConversation?.();
		} catch (error) {
			if (!this.isDisposed && !isCancellationError(error)) this.notifications.error(toErrorMessage(error));
		}
	}

	focus(): void {
		if (this.tree.focusNavigableRow(1)) return;
		if (this.listToolbar.getItemsLength()) this.listToolbar.focus();
		else this.domNode.focus();
	}

	focusCreateProject(): void {
		this.listToolbar.focus();
	}

	public getViewState(): { readonly top: number; readonly focus: string | undefined; } {
		const active = this.domNode.ownerDocument.activeElement;
		const focus = active && this.tree.element.contains(active) ? active.closest<HTMLElement>('.ash-tree-row')?.dataset.treeId : undefined;
		return { top: this.tree.scrollElement.scrollTop, focus };
	}

	public closePopups(): void {
		if (this.listToolbar.element.classList.contains('ash-toolbar-menu-visible')) this.contextMenus.hideContextMenu();
		this.catalogMenu.clear();
		this.rowMenu.clear();
	}

	public restoreViewState(state: ReturnType<SessionsList['getViewState']>): void {
		this.render();
		// A newly mounted tree can still have the detached viewport's cached scroll limits.
		this.tree.scrollElement.scrollTop = state.top;
		if (state.focus) this.tree.focusRow(state.focus, true);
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
			const summaries = await this.projectService.list(this.mode);
			const projects = await Promise.all(summaries.filter(project => !project.archived).map(project => {
				const { sessionIds, folders } = project;
				return sessionIds && (this.mode !== 'code' || folders) ? { ...project, sessionIds } : this.projectService.read(project.id, this.mode);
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
		return this.projectService.isAvailable !== false && this.mode === 'code' && this.sessionService.state === 'ready' && this.sessionService.primaryCatalogReady
			&& !this.sessionService.hasMoreSessions?.(false)
			&& !this.storage.getBoolean(codeFolderProjectMigrationKey, StorageScope.PROFILE, false);
	}

	private async migrateCodeFolderProjects(): Promise<void> {
		const { projects, organized } = await readCodeFolderAssignments(this.projectService, this.groups.getGroups().flatMap(group => group.sessionIds));
		if (this.isDisposed || !this.shouldMigrateCodeFolderProjects()) return;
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

	private getOrganization(element: SessionListElement): SessionListOrganization | undefined {
		const external = element.kind !== 'reference' && element.data.item?.catalog;
		if (external) return external.organization();
		const id = element.rowOrderId;
		if (!id) return;
		const session = getActiveSessionById(this.sessionService, id);
		if (!session) return;
		const current = element.parentProjectId ?? this.projects.find(project => project.sessionIds.includes(id))?.id;
		return {
			pinned: this.listModel.isSessionPinned(session),
			setPinned: pinned => pinned ? this.listModel.pinSession(session) : this.listModel.unpinSession(session),
			moveToGroup: group => this.groups.move(id, group),
			project: session.backendSessionId ? undefined : sessionProjectOrganization(this.commands, id, current, this.projects),
		};
	}

	private async getCatalogActions(row: SessionsCatalogRow, item: SessionListElement, token: CancellationToken): Promise<IAction[]> {
		if (row.disabled || row.actionsDisabled) return [];
		const controller = new AbortController();
		this.catalogMenu.value = toDisposable(() => controller.abort());
		try {
			using listener = token.onCancellationRequested(() => controller.abort());
			const navigation = await row.getActions?.(controller.signal);
			if (controller.signal.aborted || !this.rows.get(item.id)) return [];
			const project = row.organization()?.project;
			const session = row.sessionId && this.sessionService.getSession(row.sessionId);
			return this.getConversationActions(item, {
				target: row.sessionId ? { sessionId: row.sessionId } : { catalogId: row.id },
				catalog: row, pinned: row.pinned,
				projectMenu: project && this.projectMenu(item, project),
				groups: [
					['navigation', navigation ?? []],
					['1_state', session ? automationVisibilityActions(this.listModel, session) : []],
					['2_organize', this.tree.orderActions(item, 'row')],
				],
			});
		} catch (error) {
			if (!controller.signal.aborted) this.notifications.error(toErrorMessage(error));
			return [];
		}
	}

	private projectMenu(item: SessionListElement, project: SessionListProjectOrganization): ConversationMenuOptions['projectMenu'] {
		const restoreFocus = () => {
			if (!this.isDisposed) this.tree.focusRow(item);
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

	private showRowMenu(item: SessionListElement, delegate: IContextMenuDelegate): void {
		const view = this.rows.get(item.id);
		if (!view) return;
		const menu = this.rowMenu.value = new DisposableStore();
		this.menuRow = item.id;
		menu.add(toDisposable(() => this.menuRow = undefined));
		const cancellationToken = cancelOnDispose(menu);
		if (delegate.cancellationToken) menu.add(delegate.cancellationToken.onCancellationRequested(() => menu.dispose()));
		this.contextMenus.showContextMenu({
			...delegate, cancellationToken,
			menuTarget: { element: view.domNode }, ...conversationMenuPresentation,
			onHide: (cancelled, reason) => {
				if (this.rowMenu.value === menu) this.rowMenu.clear();
				delegate.onHide?.(cancelled, reason);
			},
		});
	}

	private showSectionMenu(element: SessionListElement, section: SessionHeaderTemplate, group: ISessionGroup, anchor: ContextMenuAnchor): void {
		const order = this.tree.orderActions(element, 'section');
		const actions: IAction[] = [];
		if (group.kind !== 'comparison') {
			const tree = this.groups.getTree(this.mode);
			const parents = tree.getDestinations().available.filter(parent => tree.canMove(group.sectionId, parent.sectionId));
			const move = (parentId: string | undefined, label: string): IAction => ({
				id: 'sessions.list.moveToGroup.parent.' + (parentId ?? 'root'), label, tooltip: label,
				enabled: parentId !== group.parentId, checked: parentId === group.parentId,
				run: () => this.tree.moveGroup(group.sectionId, parentId),
			});
			actions.push({
				id: 'sessions.list.newSubgroup', label: localize('sessions.list.newSubgroup', 'New subgroup…'), tooltip: '', enabled: true,
				run: async () => {
					const created = await createSessionGroup(this.dialogs, async name =>
						this.isDisposed ? undefined : this.groups.createGroup(name, undefined, undefined, group.sectionId));
					if (created && !this.isDisposed) {
						this.tree.setSectionCollapsed(getSessionGroupSectionId(group.sectionId), false);
						this.tree.focusRow('section:' + getSessionGroupSectionId(created.sectionId));
					}
				},
			});
			if (parents.length) {
				actions.push(new SubmenuAction('sessions.list.moveGroup', localize('sessions.list.moveToGroup', 'Move to group'), Separator.join(
					parents.map(parent => move(parent.sectionId, tree.getLabel(parent.sectionId))),
					[move(undefined, localize('sessions.list.topLevel', 'Top level'))],
				)));
			}
			actions.push({
				id: 'sessions.list.renameGroup', label: localize('sessions.list.rename', 'Rename'), tooltip: '', enabled: true,
				run: () => this.renameRow(element.id, group.name, (name, signal) => this.groups.renameGroup(group.sectionId, name, signal), validateSessionGroupName),
			});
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
			this.showRowMenu(element, {
				getAnchor: () => anchor, getActions: () => Separator.join(order, actions),
				autoSelectFirstItem: trigger === section.button || !!trigger?.matches(':focus-visible'),
			});
		}
	}

	private showUndo(kind: 'filters' | 'group', message: string, undo: () => void | Promise<void>): void {
		if (!this.listModel.undoService.show(kind, [undo], count => kind === 'group' && count > 1
			? localize('sessions.list.groupsDeleted', 'Deleted {0} groups.', count) : message)) {
			this.undoNotice.value = new SessionsListNotification(this.domNode, message, undo, this.instantiation, () => this.focus());
		}
	}

	private getLocalProjectActions(id: string, title: string, project: ProjectSummary, row: SessionHeaderTemplate, anchor: ContextMenuAnchor): IAction[] {
		const editCode = this.editCodeProject;
		const editChat = this.editCatalogProject;
		const manageBots = this.manageProjectBots;
		const edit = editCode ? (restoreFocus: () => void) => editCode(project.id, restoreFocus)
			: editChat && ((restoreFocus: () => void) => editChat(async () => ({
				project: await this.projectService.read(project.id, this.mode),
			}), restoreFocus));
		return this.getProjectActions(id, project.id, title, {
			localProject: project,
			archive: () => this.commands.executeCommand<boolean>(ARCHIVE_PROJECT_COMMAND, project.id, 'local'),
			remove: { removesContents: false, run: () => this.projectService.remove(project) },
		}, row, anchor, edit, manageBots && (restoreFocus => manageBots(project.id, restoreFocus)));
	}

	private setProjectPinned(projectId: string, pinned: boolean, restoreFocus: () => void): void {
		if (this.isDisposed) return;
		if (this.projectPreferences.isPinned(projectId) !== pinned) this.projectPreferences.togglePinned(projectId);
		if (pinned) this.tree.setSectionCollapsed('pinned', false);
		restoreFocus();
	}

	private getProjectActions(id: string, projectId: string, title: string, operations: SessionsCatalogProjectOperations & { readonly localProject?: ProjectSummary; },
		row: SessionHeaderTemplate, anchor: ContextMenuAnchor, edit?: (restoreFocus: () => void) => Promise<void>,
		manageBots?: (restoreFocus: () => void) => Promise<void>): IAction[] {
		const { archive, remove } = operations;
		const target = operations.localProject ?? operations.editDetails;
		const more = row.getMenuTrigger(anchor) === row.moreButton;
		const restoreFocus = (preventScroll = true) => this.restoreProjectFocus(id, more, preventScroll);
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
				rename: target ? () => this.renameRow(id, title, (name, signal) => renameProject(this.projectService, target, name, signal), validateProjectName) : undefined,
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

	private restoreProjectFocus(id: string, more: boolean, preventScroll = true): void {
		if (this.isDisposed) return;
		if (!this.rows.get(id)) this.tree.reveal(id);
		const view = this.rows.get(id);
		if (view instanceof SessionHeaderTemplate) (more && view.moreButton || view.button).focus({ preventScroll });
		else this.focus();
	}

	private renameRow(
		id: string, name: string, rename: (title: string, signal: AbortSignal) => Promise<void>,
		validate?: (title: string) => string | undefined,
	): void {
		if (this.isDisposed) return;
		const element = this.tree.model.getElement(id);
		if (!element) return;
		if (!this.rows.get(id)) this.tree.reveal(id);
		const view = this.rows.get(id);
		if (!(view instanceof SessionItemTemplate || view instanceof SessionHeaderTemplate) || !view.domNode.isConnected) return;
		const store = this.inlineRename.value = new DisposableStore();
		view.preview?.hide();
		const controller = new AbortController();
		store.add(toDisposable(() => {
			controller.abort();
			this.rows.get(id)?.domNode.classList.remove('renaming');
			this.editing = undefined;
		}));
		const editor = store.add(renderInlineRename(this.instantiation, view.domNode, element.kind, renameData({
			name, rename: title => rename(title, controller.signal), validate: validate ?? validateSessionName,
			finish: restoreFocus => {
				if (this.inlineRename.value !== store) return;
				this.inlineRename.clear();
				if (restoreFocus) this.tree.focusRow(id, true);
			},
		})));
		this.editing = { id, editor };
		store.add(this.tree.onDidRenderRows(() => {
			if (!this.tree.model.has(id)) {
				this.inlineRename.clear();
				return;
			}
			const current = this.rows.get(id);
			if (current?.domNode.isConnected && !editor.inputBox.element.isConnected) {
				resumeInlineRename(current.domNode, element.kind, editor);
			}
		}));
	}

	private getItemActions(selection: SessionsViewSelection, item: SessionListElement): IAction[] {
		this.catalogMenu.clear();
		const order = this.tree.orderActions(item, 'row');
		if (selection.kind === 'untitled') {
			return this.getConversationActions(item, {
				target: { untitledSessionId: selection.session.untitledSessionId },
				groups: [['2_organize', order]],
			});
		}
		const { session, threadId } = selection.active;
		const project = this.getOrganization(item)?.project;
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

	private getBranchActions(element: SessionListElement): IAction[] {
		const item = element.data.item;
		const actions: IAction[] = [];
		const source = item?.forkSource;
		if (source?.open) {
			const label = localize('sessions.list.openForkSource', 'Go to source chat');
			actions.push({ id: 'sessions.openForkSource', label, tooltip: source.title, enabled: true, run: source.open });
		}
		if (element.kind === 'reference' && item?.catalog?.forkTarget) {
			const fork = createConversationForkAction('chat', item.catalog.forkTarget, this.commands);
			if (fork) actions.push(fork);
		}
		return actions;
	}

	private getConversationActions(item: SessionListElement, options: ConversationMenuOptions & { readonly catalog?: SessionsCatalogRow; }): IAction[] {
		const view = this.rows.get(item.id);
		if (!(view instanceof SessionItemTemplate)) return [];
		const branches = this.getBranchActions(item);
		using context = this.menuContext.createScoped(view.domNode);
		const { target, catalog: row } = options;
		return conversationMenuActions(this.mode, this.menus, this.commands, context, this.sessionService, this.groups, this.configuration, {
			...options,
			displayedSelection: row?.selected ? this.viewService.compactPane.selection.get() : this.displayedSelection,
			groups: [['navigation', branches], ...options.groups ?? []],
		}).map(action => {
			if (action.id === 'agentSession.archive') return {
				...action, run: async () => {
					// Capture the row before archiving removes it from the list.
					const target = captureAnimationTarget(this.rows.get(item.id)?.domNode ?? this.domNode);
					const archived = await action.run();
					if (archived === true && !this.isDisposed) {
						this.archiveAnimation.value = triggerConfettiAnimation(target);
					}
					return archived;
				},
			};
			if (action.id === 'agentSession.rename' && row?.rename && 'catalogId' in target) {
				const rename = row.rename;
				return { ...action, run: () => this.renameRow(item.id, row.title, rename, row.validateRename) };
			}
			const sessionActions = this.sessionActions;
			if (action.id === 'agentSession.rename' && sessionActions && !('catalogId' in target)) {
				return {
					...action,
					run: () => {
						const captured = sessionActions.resolveTarget(target);
						this.renameRow(item.id, captured.title, async title => {
							await sessionActions.renameSession((await captured.resolve()).sessionId, title);
						});
					},
				};
			}
			if (action.id === 'sessions.list.togglePin') return {
				...action, run: async () => {
					const catalogId = item.data.item?.catalog?.id;
					const id = await action.run();
					if (catalogId !== undefined) this.revealAfterPin(item, { catalogId });
					else if (typeof id === 'string') this.revealAfterPin(item, { sessionId: id });
				}
			};
			return action;
		});
	}

	private revealAfterPin(item: SessionListElement, target: { readonly sessionId: string; } | { readonly catalogId: string; }): void {
		if (this.isDisposed) return;
		let rowId: string | undefined;
		if ('catalogId' in target) {
			// A fork reference can also be the selected row.
			if (this.tree.model.getElement(target.catalogId)?.data.item?.active) {
				rowId = target.catalogId;
			} else {
				rowId = this.tree.model.visibleNodes.find(node => node.element.data.item?.active
					&& node.element.data.item.catalog?.id === target.catalogId)?.id;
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
			this.tree.reveal(rowId);
			this.tree.focusRow(row, true);
		} else if (this.tree.model.has(item.id)) {
			this.tree.focusRow(item, true);
		}
	}

	private get displayedSelection(): SessionsViewSelection | undefined {
		if (this.catalog || this.customViews.activeCustomView.get()) return undefined;
		if (this.contextKeys.getValue(this.selectionContextKey) === false) return undefined;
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
		const get = (id: string) => this.tree.model.getElement(id)?.data.item;
		let id: string | undefined;
		if (selection?.kind === 'untitled') {
			id = `untitled:${selection.session.untitledSessionId}`;
		} else if (selection?.kind === 'session') {
			const { session, threadId } = selection.active;
			const root = sessionKey(session.sessionId);
			id = get(root)?.selectionThreadId === threadId ? root : threadKey(session.sessionId, threadId);
		}
		if (id === this.selectedNativeRow) return;
		const setActive = (key: string, active: boolean) => {
			const item = get(key);
			if (item) item.active = active;
		};
		if (this.selectedNativeRow) setActive(this.selectedNativeRow, false);
		this.selectedNativeRow = id;
		if (id) setActive(id, true);
		this.tree.syncSelection();
	}

	private plans?: ReturnType<typeof scheduledMessages>;

	private updateScheduledCards(): void {
		if (!this.automations) return;
		this.plans = scheduledMessages(this.automations.automations.get());
		for (const view of this.rows.visible()) {
			if (view instanceof SessionItemTemplate) this.updateScheduledCard(view);
		}
	}

	private updateScheduledCard(view: SessionItemTemplate): void {
		if (!this.automations) return;
		const target = view.target;
		const plans = target && this.plans?.get(JSON.stringify([target.sessionId, target.threadId]));
		const card = view.scheduledCard.value;
		if (!plans) {
			if (card) view.scheduledCard.clear();
		} else if (!card || plans.length !== card.plans.length || plans.some((plan, index) => plan !== card.plans[index])) {
			view.scheduledCard.value = new SessionScheduledRequestsCard(plans, view.trailing, this.hoverService, this.automations, this.instantiation, this.notifications);
		}
	}

	private releaseRow(element: SessionListElement, view: SessionTemplate): void {
		if (this.editing?.id === element.id) {
			this.editing.editor.suspend();
			view.domNode.classList.remove('renaming');
		}
		if (this.menuRow === element.id) {
			this.menuRow = undefined;
			this.rowMenu.clear();
		}
		if (view instanceof SessionHeaderTemplate && view.trailing === this.listToolbar.element.parentElement) this.listToolbar.element.remove();
	}

	private getRowActions(element: SessionListElement): SessionItemActions | undefined {
		const { item } = element.data;
		if (!item) return;
		const { catalog, standalone, selection } = item;
		if (element.kind === 'reference') {
			return item.forkSource?.open || catalog?.forkTarget ? () => this.getBranchActions(element) : undefined;
		}
		if (standalone) return () => standalone.getActions();
		if (catalog) return token => this.getCatalogActions(catalog, element, token);
		if (selection) return () => this.getItemActions(selection, element);
	}

	private bindHeader(element: SessionListElement, section: SessionHeaderTemplate): void {
		const { projectId, section: key } = element;
		section.bind(element, delegate => this.showRowMenu(element, delegate), () => this.tree.setSectionCollapsed(key!), projectId ?
			() => this.setProjectPinned(projectId, false, () => this.restoreProjectFocus(element.id, true)) : undefined);
		const toolbar = element.data.header?.toolbar;
		section.domNode.classList.toggle('ash-sessions-list-section-with-actions', !!toolbar);
		if (toolbar && this.listToolbar.element.parentElement !== section.trailing) section.trailing.append(this.listToolbar.element);
	}

	private bindProject(element: SessionListElement, section: SessionHeaderTemplate): void {
		const { title, header: options } = element.data;
		const projectId = element.projectId;
		if (!options || !projectId) return;
		const { project, projectAppearance, projectOperations, catalogProjectId } = options;
		section.setProjectPinState(this.projectPreferences.isPinned(projectId), false);
		const start = options.startChat;
		section.setProjectNewSession((project ? this.mode === 'code' || this.openProjectChat : start) ? () => {
			this.openCatalogItem(async signal => {
				if (signal.aborted) return;
				if (this.mode === 'code') await this.commands.executeCommand(NEW_CODE_SESSION_IN_PROJECT_COMMAND, { projectId });
				else if (this.contextKeys.getValue(AgentWindowModeContext.key) !== 'code') {
					if (project) await this.openProjectChat?.(projectId);
					else await start?.(signal);
				} else return;
				if (!signal.aborted) this.onDidOpenConversation?.();
			});
		} : undefined);
		if (options.preview) section.preview?.update(this.hoverService, options.preview);
		else if (project) section.updateCodeProjectPreview(this.hoverService, project, options.conversationCount ?? 0);
		if (catalogProjectId) section.setLoading(!!options.loading);
		if (project) {
			section.setProjectMenu(anchor => this.getLocalProjectActions(element.id, title, project, section, anchor));
		} else if (catalogProjectId) {
			const operations = projectOperations ?? {};
			const edit = this.editCatalogProject;
			const readDetails = operations.editDetails;
			section.setProjectMenu(anchor => this.getProjectActions(element.id, catalogProjectId, title, operations, section, anchor,
				edit && (readDetails || projectAppearance) ? restoreFocus => edit(
					signal => readCatalogProjectEdit(catalogProjectId, title, projectAppearance, readDetails, signal), restoreFocus,
				) : undefined));
		} else {
			section.setProjectMenu(undefined);
		}
	}

	private render(): void {
		const { restoreFocus } = this.tree.captureFocus();
		const present = new Set<string>();
		// A known alert affects the dot even when the user keeps the conversation in its regular group.
		const blocked = this.attention.get();
		const attentionLabel = localize('sessions.list.needsAttention', 'Needs Attention');
		const childrenByRow = new Map<SessionListElement, readonly SessionListElement[]>();
		const sort = this.listModel.getSort(this.mode);
		const grouping = this.listModel.getGrouping(this.mode);
		const showAttention = grouping === 'status' || this.listModel.showAttentionGroup;
		const alerts = showAttention ? blocked : new Map<string, IBlockedSession>();
		const showGroups = grouping === 'projects';
		const sortKeys = new Map<SessionListElement, string | number>();
		const sortRows = (rows: readonly SessionListElement[]) => sortSessions(rows, sortKeys, sort.direction);
		this.catalogForks.clear();
		this.catalogProjects.clear();
		const activeSelection = this.displayedSelection;
		this.activeUnlistedSessionId = this.unlistedSessionId(activeSelection);
		let selectedNativeRow: string | undefined;
		const itemFor = (id: string, kind: SessionItemKind, title: string, item: SessionItemData,
			rowOrderId?: string, sessionCollapseId?: string): SessionListElement => {
			present.add(id);
			return { id, kind, rowOrderId, sessionCollapseId, data: { title, item } };
		};
		const sectionFor = (key: string, title: string, children: readonly SessionListElement[],
			options: SessionSectionData = {}): SessionListElement => {
			const { group, project, catalogProjectId } = options;
			const sorted = sortRows(children);
			const rows = key === attentionSection ? sorted
				: reorderChildren(sorted, ids => this.listModel.getSessionOrder(this.mode, key, ids), 'rowOrderId');
			const element: SessionListElement = {
				id: 'section:' + key, section: key, kind: group ? 'group' : project || catalogProjectId ? 'project' : 'section',
				projectId: project?.id ?? catalogProjectId,
				sectionOrderId: group ? key : undefined,
				groupDropTarget: group && group.kind !== 'comparison',
				data: { title, header: { ...options, readCollapsedStatus: reader => readSubtreeStatus(rows, reader) } },
			};
			childrenByRow.set(element, rows);
			return element;
		};

		const snapshot = this.catalog?.snapshot.get();
		const external = snapshot && this.listModel.windowScope.filterCatalog(snapshot, id => this.sessionService.getSession(id));
		const pendingArchives = this.sessionService.pendingArchives.get();
		const recentItems = this.listModel.recentItems.get().filter(item => !item.mode || item.mode === this.mode);
		this.contributedSessions.clear();
		for (const item of recentItems) {
			if (item.sessionId) this.contributedSessions.set(item.sessionId, item);
		}
		const catalog = getSessionsListEntries(this.catalog ? [] : this.sessionService.sessions.filter(session =>
			getSessionWindowMode(session) === this.mode && !pendingArchives.has(session.sessionId)), this.listModel,
			activeSelection?.kind === 'session' ? activeSelection.active.session.sessionId : undefined, alerts);
		if (this.mode === 'code') {
			const ids = showAttention ? catalog.map(session => session.sessionId) : [];
			if (!equals(this.watchedSessions, ids)) {
				this.watchedSessions = ids;
				this.pullRequestWatch.value = ids.length ? this.github.watchSessionPullRequests(ids) : undefined;
			}
		}
		const standalone = recentItems.filter(item => !item.sessionId);
		const sections = external?.sections ?? [];
		const catalogGroups = new Map<string, string[]>();
		// Keep all memberships for previews and actions. Only pinned projects own sidebar rows.
		const catalogProjects = sections.flatMap(section => section.projects);
		const pinnedCatalogProjects = sections.find(section => section.key === 'pinned')?.projects ?? [];
		const pinnedProjects = this.projects.filter(project => this.projectPreferences.isPinned(project.id));
		const catalogEntries = new Map<string, SessionsCatalogRow>();
		const pinnedIds = new Set<string>();
		for (const section of sections) {
			const groupId = getSessionGroupIdOfSection(section.key);
			if (showGroups && groupId !== undefined) catalogGroups.set(groupId, section.rows.map(row => row.id));
			for (const row of section.rows) {
				catalogEntries.set(row.id, row);
				if (section.key === 'pinned') pinnedIds.add(row.id);
			}
		}
		for (const project of catalogProjects) {
			for (const row of project.rows) if (!catalogEntries.has(row.id)) catalogEntries.set(row.id, row);
		}
		const showGroup = (group: ISessionGroup) => group.kind !== 'comparison' || this.listModel.showComparisonGroups;
		const groups = showGroups ? this.groups.getGroups().filter(showGroup) : [];
		const placements = buildSessionsListModel({
			entries: [
				...standalone,
				...external ? Array.from(catalogEntries.values(), row => pinnedIds.has(row.id) ? { ...row, pinned: true } : row)
					: catalog.map(session => ({ id: sessionKey(session.sessionId), sessionId: session.sessionId, pinned: this.listModel.isSessionPinned(session) })),
			],
			pinnedProjects: external ? pinnedCatalogProjects.map(project => [project.key, project.rows.map(row => row.id)] as const)
				: pinnedProjects.map(project => [project.id, project.sessionIds.map(sessionKey)] as const),
			groups: groups.map(group => [group.sectionId, external ? catalogGroups.get(group.sectionId) ?? [] : group.sessionIds.map(sessionKey)] as const),
			attention: alerts,
		});
		const { pinned, attentionRows, sectionRows, contributedRecent, place } = createSessionListRows<SessionListElement>(placements);
		const forkChildren = new Map<string, SessionsCatalogRow[]>();
		const conversations = new Map<string, SessionsCatalogRow>();
		const catalogProjectNames = new Map<string, string>();
		const forks = external?.forkEntries ?? [];
		const nestedIds = new Set(forks.map(row => row.id));
		for (const row of forks) conversations.set(row.id, row);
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
		// Reveal a newly opened fork once, so a later manual collapse survives refreshes.
		const selectedFork = forks.find(row => row.selected);
		const revealParents = new Set<string>();
		if (selectedFork && selectedFork.id !== this.selectedForkId) {
			let parent = selectedFork.forkSource?.id;
			while (parent && !revealParents.has(parent)) {
				revealParents.add(parent);
				parent = conversations.get(parent)?.forkSource?.id;
			}
		}
		this.selectedForkId = selectedFork?.id;
		const expandedKeys: string[] = [];
		const catalogElement = (row: SessionsCatalogRow, rootKey: string, ancestors: readonly string[], threadId?: string,
			projectName = catalogProjectNames.get(row.id), standalone?: ISessionsListRecentItem): SessionListElement => {
			const reference = ancestors.length > 0;
			const key = reference ? JSON.stringify(['fork', rootKey, row.id]) : rootKey;
			const path = [...ancestors, row.id];
			const children = forkChildren.get(row.id)?.filter(child => !path.includes(child.id));
			const openForkSource = row.forkSource?.open;
			const targetId = threadId ?? row.rootThreadId;
			const alert = !reference && row.sessionId ? blocked.get(row.sessionId) : undefined;
			const kind = reference ? 'reference' : 'catalog';
			const item = itemFor(key, kind, row.title, {
				statusInputs: [alert?.reason, row.readStatus, row.status, row.groupingContext],
				readStatus: reader => alert ? alertStatus(alert) : readCatalogStatus(row, reader),
				catalog: row, active: row.selected && (reference || !selectedFork || row.sessionId !== selectedFork.sessionId), projectName, standalone,
				target: !standalone && !reference && row.sessionId && targetId ? { sessionId: row.sessionId, threadId: targetId } : undefined,
				open: () => this.openCatalogConversation(() => row.open(threadId)),
				forkSource: row.forkSource && {
					title: row.forkSource.title, open: openForkSource && (() => this.openCatalogConversation(openForkSource)),
				},
				readCollapsedStatus: children?.length ? reader => getSessionsAggregateStatus(forkStatuses(row, forkChildren, path, reader, alert)) : undefined,
			}, reference ? undefined : row.sessionId);
			if (children?.length) {
				// Contributed forks also have standalone rows. Native forks only appear here.
				const collapsedByDefault = !reference && !children.some(child => nestedIds.has(child.id));
				const stateKey = `fork:${item.id}`;
				const saved = this.stateStorage.getSavedCollapseState(stateKey, collapsedByDefault);
				const collapsed = saved && !revealParents.has(row.id);
				if (saved && !collapsed) expandedKeys.push(stateKey);
				this.catalogForks.set(item.id, {
					collapsed,
					load: () => sortRows(children.map(child => catalogElement(child, rootKey, path))).map(child => project(child, item)),
				});
			}
			const value = sort.field === 'name' ? row.title : sort.field === 'created' ? row.createdAt : row.updatedAt ?? row.createdAt;
			if (value !== undefined) sortKeys.set(item, value);
			return item;
		};
		const projectById = new Map(pinnedCatalogProjects.map(project => [project.key, project]));
		for (const entry of standalone) {
			const row: SessionsCatalogRow = { ...entry, open: () => entry.open(), organization: () => undefined };
			place(entry.id, undefined, key => catalogElement(row, key, [], undefined, undefined, entry));
		}
		for (const row of catalogEntries.values()) {
			place(row.id, row.groupingContext, (key, section) => {
				const project = section.startsWith('project:') ? projectById.get(section.slice(8)) : undefined;
				const alert = section === attentionSection && row.sessionId ? alerts.get(row.sessionId) : undefined;
				const item = catalogElement(row, key, [], alert?.threadId, project?.title);
				if (project) item.parentProject = section;
				return item;
			});
		}
		for (const project of pinnedCatalogProjects) {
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
				children.push(itemFor(`${key}:history`, 'showMore', action.label, { active: false, open: action.action }));
			}
			const node = sectionFor(key, project.title, children, {
				project: project.localProject, loading: project.loading, catalogProjectId: project.key, projectAppearance: project.appearance,
				startChat: project.startChat,
				preview: { kind: 'project', mode: 'chat', title: project.title, details: preview },
				projectOperations: project.operations && {
					...project.operations,
					archive: project.operations.archive && (() => this.commands.executeCommand<boolean>(ARCHIVE_PROJECT_COMMAND, project.key, 'catalog')),
				},
			});
			pinned.push(node);
		}
		// A fork can outlive its parent or move to another session. Index sources only if needed.
		let threads: Map<string, { sessionId: string; title: string; }> | undefined;
		const forkSource = (thread: IChat): SessionItemData['forkSource'] => {
			const origin = thread.origin.get();
			if (origin.type !== 'fork') return undefined;
			if (!threads) {
				threads = new Map();
				for (const session of catalog) {
					for (const chat of session.chats.get()) {
						if (chat.isArchived.get() || isInlineFollowUp(chat.origin.get())) continue;
						threads.set(chat.threadId, { sessionId: session.sessionId, title: chat.title.get() || session.title.get() });
					}
				}
			}
			const parent = threads.get(origin.parentThreadId);
			return parent ? {
				title: parent.title,
				open: () => this.openRow(options => this.viewService.openSession(parent.sessionId, origin.parentThreadId, options)),
			} : { title: localize('sessions.list.forkSourceUnavailable', 'Source chat unavailable') };
		};
		// Only explicit forks need a draft row under their source conversation.
		const catalogIds = new Set(catalog.map(session => session.sessionId));
		const nestedDrafts = new Map<string, SessionListElement[]>();
		for (const session of this.catalog ? [] : this.sessionService.untitledSessions) {
			if (!session.forkSource || !catalogIds.has(session.forkSource.sessionId)) continue;
			const selected = activeSelection?.kind === 'untitled' && activeSelection.session.untitledSessionId === session.untitledSessionId;
			const item = itemFor(`untitled:${session.untitledSessionId}`, 'draft',
				localize('sessions.list.draft', '{0} (draft)', session.title || localize('chat.sessions.new', 'New Session')), {
				active: selected, selection: { kind: 'untitled', session },
				open: () => this.openRow(options => this.viewService.openUntitledSession(session.untitledSessionId, options)),
			});
			if (selected) selectedNativeRow = item.id;
			const id = session.forkSource.sessionId;
			const rows = nestedDrafts.get(id) ?? [];
			rows.push(item);
			nestedDrafts.set(id, rows);
		}
		const listedSessionIds = new Set<string>();
		const projectNames = new Map<string, string>();
		for (const project of this.projects) {
			for (const id of project.sessionIds) if (!projectNames.has(id)) projectNames.set(id, project.name);
		}
		for (const session of catalog) {
			const current = activeSelection?.kind === 'session' && activeSelection.active.session.sessionId === session.sessionId ? activeSelection.active : undefined;
			const activeChats = session.chats.get().filter(chat => chat.isArchived.get() === false && !isInlineFollowUp(chat.origin.get()));
			const thread = getMainChat(session, activeChats) ?? activeChats[0];
			if (!thread) continue;
			if (pinnedProjects.length) listedSessionIds.add(session.sessionId);
			const alert = blocked.get(session.sessionId);
			const workspace = session.workspace.get();
			const projectName = projectNames.get(session.sessionId)
				?? getSessionWorkspaceDisplayInfo(workspace)?.label;
			const requests = this.github.getSessionPullRequests(session.sessionId);
			const requestLabels = requests.map(getPullRequestLabel);
			const nested = activeChats.filter(chat => chat !== thread && chat.origin.get().type !== 'agentSpawn');
			const id = sessionKey(session.sessionId);
			place(id, session, (key, section) => {
				const attention = section === attentionSection ? alert : undefined;
				const targetId = attention?.threadId ?? thread.threadId;
				const attentionChat = attention?.reason === BlockedSessionReason.NeedsInput ? activeChats.find(chat => chat.threadId === attention.threadId) : undefined;
				const contributed = this.contributedSessions.get(session.sessionId);
				const selected = current?.threadId === thread.threadId || !!contributed?.selected;
				const preview = (title: string, chat: IChat): SessionListPreviewContent => ({
					kind: 'codeConversation', title, projectName, timestamp: chat.updatedAt.get()?.getTime(), branch: chat.gitBranch.get(),
				});
				const children = nested.map(chat => {
					const childId = threadKey(session.sessionId, chat.threadId);
					const title = chat.title.get() || localize('sessions.list.untitledTask', 'Untitled Task');
					const active = current?.threadId === chat.threadId;
					if (active) selectedNativeRow = childId;
					return itemFor(childId, 'thread', title, {
						active, preview: preview(title, chat), forkSource: forkSource(chat),
						target: { sessionId: session.sessionId, threadId: chat.threadId },
						selection: { kind: 'session', active: { session, threadId: chat.threadId } },
						statusInputs: [chat],
						readManagement: reader => chat.management.read(reader), readStatus: reader => getSessionListStatus(chat, { reader }),
						open: () => this.openRow(options => this.viewService.openSession(session.sessionId, chat.threadId, options)),
					});
				});
				const descendants = [...children, ...(nestedDrafts.get(session.sessionId) ?? [])];
				const title = session.title.get() || localize('sessions.list.untitled', 'Untitled Session');
				const readManagement = (reader: IReader | undefined) => attentionChat?.management.read(reader) ?? session.management.read(reader) ?? thread.management.read(reader);
				const readOwnStatus = (reader: IReader | undefined, pendingReview = false) => getSessionListStatus(session, {
					reader, management: readManagement(reader), mainChat: nested.length ? thread : undefined, pendingReview,
				});
				const pendingReview = this.mode === 'code' && requests.some(request => request.state === 'open');
				const item = itemFor(key, 'session', title, {
					statusInputs: [session, thread, attentionChat, alert?.reason, !!nested.length, pendingReview],
					readCollapsedStatus: reader => {
						// Checks can fail during execution, before a blocked-session alert is raised.
						const checks = requests.some(request => request.state === 'open' && request.status.hasFailingChecks);
						const attention = alert ? alertStatus(alert) : checks ? failingChecksStatus() : undefined;
						return readSubtreeStatus(descendants, reader, readOwnStatus(reader), attention);
					},
					readStatus: reader => alert ? alertStatus(alert) : readOwnStatus(reader, pendingReview),
					active: selected, defaultIcon: contributed?.sidebarIcon, preview: preview(title, thread), forkSource: forkSource(thread),
					target: { sessionId: session.sessionId, threadId: targetId }, selectionThreadId: thread.threadId,
					selection: { kind: 'session', active: { session, threadId: thread.threadId } }, readManagement,
					pullRequest: {
						icon: getHighestPriorityPullRequestIcon(requests.map(request => request.icon)),
						description: requestLabels.join('\n'),
					},
					open: () => {
						const source = this.contributedSessions.get(session.sessionId);
						if (source && targetId === thread.threadId) return source.open();
						return this.openRow(options => this.viewService.openSession(session.sessionId, targetId, options));
					},
				}, session.sessionId, descendants.length ? id : undefined);
				if (selected) selectedNativeRow = item.id;
				sortKeys.set(item, sort.field === 'name' ? session.title.get() : sessionSortTime(session, sort.field));
				childrenByRow.set(item, descendants);
				return item;
			});
		}
		const loading = this.sessionService.state === 'loading' || external?.loading;
		for (const project of pinnedProjects) {
			const members = sectionRows.get(`project:${project.id}`) ?? [];
			const count = project.sessionIds.filter(id => listedSessionIds.has(id)).length;
			if (!count && !this.catalog && this.listModel.windowScope.filtered) continue;
			const key = `project:${project.id}`;
			const node = sectionFor(key, project.name, members, {
				project, conversationCount: count,
				preview: this.mode === 'code' ? undefined : {
					kind: 'project', mode: 'chat', title: project.name,
					details: {
						description: project.description, conversationCount: project.sessionCount, updatedAt: project.updatedAtMs,
						descriptionSource: project.description === undefined ? {
							key: JSON.stringify([project.id, project.revision]),
							load: async token => (await raceCancellationError(this.projectService.read(project.id, this.mode), token)).description,
						} : undefined,
					},
				},
			});
			pinned.push(node);
		}
		const groupTree = groups.length ? this.groups.getTree(this.mode) : undefined;
		const groupSections = (parentId?: string): SessionListElement[] => {
			const result: SessionListElement[] = [];
			for (const group of groupTree?.getSubgroups(parentId) ?? []) {
				if (!showGroup(group)) continue;
				const subgroups = groupSections(group.sectionId);
				const visible = external ? catalogGroups.has(group.sectionId)
					: !group.sessionIds.length || group.sessionIds.some(id => catalogIds.has(id));
				// A parent can have all of its own conversations in another mode.
				if (!visible && !subgroups.length) continue;
				const key = getSessionGroupSectionId(group.sectionId);
				const members = sectionRows.get(key) ?? [];
				const empty = !loading && group.kind !== 'comparison' && !subgroups.length && !members.length;
				const heading = sectionFor(key, group.name, [...subgroups, ...members], {
					open: group.kind === 'comparison' ? () => {
						void this.commands.executeCommand(OPEN_SESSION_COMPARISON_COMMAND_ID, group.sectionId).catch(error => this.notifications.error(String(error)));
					} : undefined,
					group,
					expandedDescription: !empty ? undefined : this.mode === 'code'
						? localize('sessions.list.emptySessionGroup', 'Drag or move sessions here')
						: localize('sessions.list.emptyChatGroup', 'Drag or move chats here'),
				});
				result.push(heading);
			}
			return result;
		};
		this.statusGrouping.clear();
		const body = groupSections();
		const hasGroups = body.length > 0;
		if (grouping === 'projects' || grouping === 'none') {
			const title = showGroups && (body.length || pinned.some(row => row.projectId))
				? localize('sessions.list.ungrouped', 'Ungrouped') : localize('sessions.list.recents', 'Recents');
			body.push(sectionFor('recent', title, contributedRecent.map(([row]) => row)));
		} else if (grouping === 'status') {
			// Rows already placed by the attention indicator share the first bucket with other actionable sessions.
			const states: Record<SessionStatusGroup, { label: string; rows: SessionListElement[]; }> = {
				needsInput: { label: attentionLabel, rows: attentionRows },
				working: { label: localize('sessions.management.working', 'Working'), rows: [] },
				ready: { label: localize('sessions.list.ready', 'Ready'), rows: [] },
				idle: { label: localize('sessions.management.idle', 'Idle'), rows: [] },
			};
			for (const [row] of contributedRecent) {
				// Only a change of bucket requires rebuilding the tree.
				const bucket = derived(reader => {
					const state = row.data.item?.readStatus?.(reader)?.state ?? 'idle';
					return state === 'failed' ? 'needsInput' : state;
				});
				this.statusGrouping.add(bucket.onDidChange(() => this.render()));
				states[bucket.get()].rows.push(row);
			}
			for (const [id, { label, rows }] of Object.entries(states)) {
				if (rows.length) body.push(sectionFor('grouping:status:' + id, label, rows));
			}
		} else {
			const ungrouped = contributedRecent;
			const repositoryFor = grouping === 'repository'
				? this.repositoryGroups.prepare(ungrouped.flatMap(([, session]) => session ? [session] : []))
				: undefined;
			const buckets = new Map<string, { readonly label: string; readonly rows: SessionListElement[]; }>();
			for (const [row, session] of ungrouped) {
				const { id, label } = sessionBucket(session, grouping, session && repositoryFor?.(session));
				let bucket = buckets.get(id);
				if (!bucket) {
					bucket = { label, rows: [] };
					buckets.set(id, bucket);
				}
				bucket.rows.push(row);
			}
			for (const [id, bucket] of [...buckets].sort(([, left], [, right]) => left.label.localeCompare(right.label))) {
				body.push(sectionFor(`grouping:${grouping}:${id}`, bucket.label, bucket.rows));
			}
		}
		const drafts = this.pendingSections?.get().find(section => section.id === 'drafts');
		const draftRows: SessionListElement[] = [];
		for (const pending of drafts?.items ?? []) {
			const session = pending.draft;
			if (!this.listModel.windowScope.includesDraft(session.untitledSessionId, this.sessionService)) continue;
			const mode = session.mode ?? 'code';
			if (mode !== this.mode) continue;
			const key = `untitled:${pending.id}`;
			// A fork already attached to a visible parent keeps its nested row.
			if (present.has(key)) continue;
			draftRows.push(itemFor(key, 'draft', pending.title, {
				active: false, selection: { kind: 'untitled', session }, open: () => this.openRow(options => pending.open(options ?? {})),
			}));
		}
		const showEmpty = !draftRows.length && !contributedRecent.length && !pinned.length && !attentionRows.length && !hasGroups;
		const busy = String(loading || this.projectsLoading);
		if (this.tree.element.getAttribute('aria-busy') !== busy) this.tree.element.setAttribute('aria-busy', busy);
		const emptyStatus = loading ? localize('sessions.list.loading', 'Loading sessions…') : this.sessionService.error;
		const ordered: SessionListElement[] = [];
		if (pinned.length) ordered.push(sectionFor('pinned', localize('sessions.list.pinned', 'Pinned'), pinned));
		if (grouping !== 'status' && attentionRows.length) ordered.push(sectionFor(attentionSection, attentionLabel, attentionRows));
		if (drafts && draftRows.length) ordered.push(sectionFor(drafts.id, drafts.label, draftRows));
		if (!body.length) body.push(sectionFor('recent', localize('sessions.list.recents', 'Recents'), []));
		body[0].data.header!.toolbar = true;
		ordered.push(...body);
		if (showEmpty && emptyStatus) ordered.push({ id: 'ash-sessions-empty', kind: 'status', data: { title: emptyStatus } });
		// A filtered or collapsed first page may not fill a viewport. Keep the cursor keyboard-accessible.
		if (!this.catalog && !loading && this.sessionService.hasMoreSessions?.(false)) {
			const label = this.mode === 'code'
				? localize({ bundle: 'ash.sessions', key: 'sessions.list.moreSessions' }, 'Load more sessions')
				: localize({ bundle: 'ash.sessions', key: 'sessions.list.moreChats' }, 'Load more chats');
			ordered.push(itemFor('history:next', 'showMore', label, {
				active: false, open: () => {
					void this.sessionService.loadMoreSessions?.(false).catch(error => this.notifications.error(toErrorMessage(error)));
				}
			}));
		}
		const project = (element: SessionListElement, parent?: SessionListElement): ObjectTreeElement<SessionListElement> => {
			const key = element.section;
			const rowChildren = childrenByRow.get(element) ?? [];
			const fork = this.catalogForks.get(element.id);
			const sessionId = element.sessionCollapseId;
			const collapsible = !!fork || sessionId !== undefined || key !== undefined
				&& (element.projectId === undefined || rowChildren.length > 0 || this.catalogProjects.has(key));
			let collapsed: ObjectTreeElementCollapseState | undefined;
			if (fork) {
				collapsed = fork.collapsed ? ObjectTreeElementCollapseState.Collapsed : ObjectTreeElementCollapseState.Expanded;
			} else if (sessionId !== undefined) {
				const saved = this.stateStorage.getSavedCollapseState(sessionId);
				collapsed = saved ? ObjectTreeElementCollapseState.Collapsed : ObjectTreeElementCollapseState.Expanded;
			} else if (key !== undefined && collapsible) {
				const saved = this.stateStorage.getSavedCollapseState(key, key === 'drafts' || !!element.data.header?.catalogProjectId);
				collapsed = saved ? ObjectTreeElementCollapseState.Collapsed : ObjectTreeElementCollapseState.Expanded;
			}
			element.groupDepth = (parent?.groupDepth ?? 0) + (parent?.data.header?.group && key ? 1 : 0);
			element.threadDepth = parent?.data.item ? Math.min(4, (parent.threadDepth ?? 0) + 1) : undefined;
			element.parentProjectId = parent?.projectId ?? parent?.parentProjectId;
			if (key === undefined) element.groupDropTarget = parent?.groupDropTarget;
			if (parent) element.parentSection = parent.section ?? parent.parentSection;
			const children = fork && collapsed === ObjectTreeElementCollapseState.Expanded ? fork.load() : rowChildren.map(child => project(child, element));
			return { element, children, collapsible, collapsed };
		};
		const branches = ordered.map(element => project(element));
		this.selectedNativeRow = selectedNativeRow;
		this.tree.updateChildren(branches, groupTree);
		if (this.catalog || this.sessionService.hasMoreSessions?.(false)) this.catalogPaging.schedule();
		this.tree.syncSelection();
		restoreFocus(() => this.focus());
		if (expandedKeys.length) this.stateStorage.saveBulkCollapseState(expandedKeys, false);
	}
}

function failingChecksStatus(): SessionListStatus {
	return { state: 'failed', failingCI: true, label: localize('github.checks.failure', 'Checks failed') };
}

function alertStatus(alert: IBlockedSession): SessionListStatus {
	return alert.reason === BlockedSessionReason.FailingCI
		? failingChecksStatus()
		: { state: 'needsInput', label: localize('sessions.management.needsInput', 'Needs input') };
}

function readCatalogStatus(row: SessionsCatalogRow, reader: IReader | undefined): SessionListStatus | undefined {
	return row.readStatus?.(reader) ?? row.status ?? (row.groupingContext && getSessionListStatus(row.groupingContext, { reader }));
}

/** Use the placed rows, including subgroups and projects, regardless of their own expansion. */
function readSubtreeStatus(rows: readonly SessionListElement[], reader: IReader | undefined,
	...own: (SessionListStatus | undefined)[]): SessionListStatus | undefined {
	const children = Iterable.map(rows, ({ data: { header, item } }) => {
		const read = (header ?? item)?.readCollapsedStatus ?? item?.readStatus;
		return read?.(reader);
	});
	return getSessionsAggregateStatus(Iterable.concat(own, children));
}

// Fork nodes are materialized on expansion. Read their catalog entries without opening them.
function* forkStatuses(row: SessionsCatalogRow, children: ReadonlyMap<string, readonly SessionsCatalogRow[]>, ancestors: readonly string[],
	reader: IReader | undefined, alert: IBlockedSession | undefined): Iterable<SessionListStatus | undefined> {
	if (alert) yield alertStatus(alert);
	yield readCatalogStatus(row, reader);
	const seen = new Set(ancestors);
	const pending = [...children.get(row.id) ?? []];
	while (pending.length) {
		const child = pending.pop()!;
		if (seen.has(child.id)) continue;
		seen.add(child.id);
		yield readCatalogStatus(child, reader);
		pending.push(...children.get(child.id) ?? []);
	}
}
