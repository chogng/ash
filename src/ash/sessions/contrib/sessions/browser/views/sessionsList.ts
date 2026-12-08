import { assertDefined } from '../../../../../base/common/types.js';
import { IContextKeyService, type IScopedContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { CodeConversationPageContext, SessionsMenuCanMoveConversationContext, SessionsMenuCanSetFolderContext, SessionsMenuWorkspaceIdleContext } from '../../../../common/contextkeys.js';
import { ISessionsListModelService, type ISessionsListTreeNode, type SessionGrouping, type SidebarProjectTypeFilter } from '../../../../services/sessions/browser/sessionsListModelService.js';
import { Separator, SubmenuAction, type IAction } from '../../../../../base/common/actions.js';
import { ISessionSectionOrderService } from '../../../../../workbench/services/sessions/browser/sessionSectionOrderService.js';
import { projectForFolder, projectFolders, readCodeProjects, unassignedCodeFolder, workspaceFolderKey } from '../../../chat/browser/sessionWorkspaceProjects.js';
import { MenuWorkbenchToolBar, WorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../../platform/actions/browser/toolbar.js';
import { ISessionGroupsService, type SessionGroup } from '../../../../services/sessions/browser/sessionGroupsService.js';
import { CHANGE_SESSION_GROUP_APPEARANCE } from './sessionGroupAppearancePicker.js';
import { addDisposableListener, getWindow, h, isHTMLElement, isNode } from '../../../../../base/browser/dom.js';
import { setAriaAttribute, status } from '../../../../../base/browser/ui/aria/aria.js';
import { ButtonActionViewItem } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { ContextViewHideReason } from '../../../../../base/browser/ui/contextview/contextview.js';
import { observeResize } from '../../../../../base/browser/observer.js';
import { appendIcon, getRegisteredIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize } from '../../../../../nls.js';
import { toErrorMessage } from '../../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { isValidBasename } from '../../../../../base/common/extpath.js';
import { extname } from '../../../../../base/common/path.js';
import { Event } from '../../../../../base/common/event.js';
import { AbstractDisposable, Disposable, DisposableMap, DisposableStore, type IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { SessionActionFeedback } from '../sessionActionFeedback.js';
import { getSessionsListEntries, sessionSortTime } from './sessionsListFilters.js';
import { catalogConversationActions, conversationMenuActions, sessionListProjectActions, sessionProjectOrganization, sessionSortActions, startConversationRename, type ConversationMenuTarget, type SessionListOrganization, type SessionListProjectOrganization } from './sessionsListActions.js';
import { SessionsListSearch } from './sessionsListSearch.js';
import { DomWidget } from '../../../../../platform/domWidget/browser/domWidget.js';
import { ISessionsService } from '../../../../services/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { OPEN_SESSION_COMPARISON_COMMAND_ID } from '../../../../services/sessions/common/sessionComparison.js';
import { IGitHubService } from '../../../github/browser/githubService.js';
import { getPullRequestLabel } from '../../../github/common/types.js';
import { getHighestPriorityPullRequestIcon } from '../../../../../workbench/common/chatPullRequest.js';
import { sessionManagementLabel } from '../../../../browser/sessionManagementLabels.js';
import { sessionExecutionWorkspace, type IChat, type ISession, type SessionManagementInfo, sessionWorkspaceUri } from '../../../../../workbench/services/sessions/common/session.js';
import { getSessionWorkspaceDisplayInfo } from '../../../../../workbench/services/sessions/common/sessionWorkspaceDisplay.js';
import type { ThemeIcon } from '../../../../../base/common/themables.js';
import { colorCssVariable } from '../../../../../platform/theme/common/colorUtils.js';
import { autorun, derived, observableFromEvent, type IObservable } from '../../../../../base/common/observable.js';
import { IMenuService, MenuItemAction, SubmenuItemAction, type MenuId } from '../../../../../platform/actions/common/actions.js';
import { WebAppServerUnavailableError } from '../../../../../platform/agentHost/browser/disconnectedAppServer.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { ICustomViewService } from '../../../../services/customView/browser/customViewService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IProjectService, type ProjectSummary } from '../../../../../platform/projects/common/projectService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextMenuService, type IContextMenuMenuDelegate } from '../../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { ARCHIVE_PROJECT_COMMAND, confirmProjectDelete, showSidebarProjectMenu } from '../../../projects/browser/projectsActions.js';
import { confirmProjectFileRemoval, projectFileMenuActions, revealCommand } from '../../../projects/browser/projectFileActions.js';
import { readCatalogProjectEdit, type ChatProjectEdit } from '../../../projects/browser/projectDialogService.js';
import { IProjectsService, type CatalogProjectAppearance } from '../../../projects/browser/projectsService.js';
import { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { defaultButtonStyles, defaultListStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import type { ObjectTreeElement, ObjectTreeNode } from '../../../../../base/browser/ui/tree/objectTreeModel.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { isContextMenuTriggerExpanded, type ContextMenuAnchor } from '../../../../../base/browser/contextmenu.js';
import { Menus } from '../../../../browser/menus.js';
import type { SessionGroupingContext, SessionsCatalogAccessibility, SessionsCatalogListInput, SessionsCatalogOpenOptions, SessionsCatalogProject, SessionsCatalogProjectFile, SessionsCatalogProjectOperations, SessionsCatalogRow } from './sessionsCatalogList.js';
import { cancelOnDispose, CancellationTokenSource, type CancellationToken } from '../../../../../base/common/cancellation.js';
import { raceCancellationError, RunOnceScheduler } from '../../../../../base/common/async.js';
import { extUriBiasedIgnorePathCase } from '../../../../../base/common/resources.js';
import { ISessionProviderScopeService } from '../../../../../workbench/contrib/sessions/providers/agentHost/browser/sessionProviderScopeService.js';
import { DropdownMenuActionViewItem } from '../../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { createConversationCopyMenu, createSessionItemActions, getSessionWorkspaceMenuState, sessionCopyOperations } from '../../../../browser/agentSessionsModel.js';
import type { SessionsViewSelection } from '../../../../services/sessions/browser/sessionsService.js';
import { readNewChatDraftState } from '../../../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import type { Icon } from '../../../../../base/common/icon.js';
import { rowMoreAction, SessionListSection, SessionListTitle, type SessionListSectionKind } from '../sessionListSection.js';
import { SessionLeadingIcon } from '../../../../browser/ui/sessionLeadingIcon.js';
import { SessionListPreview, type SessionListPreviewContent } from '../sessionHoverContent.js';
import { IHoverService } from '../../../../../platform/hover/browser/hoverService.js';
import { LocalChatSessionUri } from '../../../../../workbench/contrib/chat/common/model/chatUri.js';
import { IAgentSessionActionsService } from '../../../../../workbench/contrib/chat/browser/agentSessions/agentSessionsService.js';
import { fillChatReferenceDragData } from '../../../../browser/dnd.js';
import { DragAndDropDataKind } from '../../../../../base/browser/ui/dnd/dnd.js';
import { ObjectTreeElementCollapseState, type TreeDragAndDrop, type TreeDragData } from '../../../../../base/browser/ui/tree/tree.js';
import type { URI } from '../../../../../base/common/uri.js';
import { getBuiltinFileIcon } from '../../../../../workbench/common/fileIcons.js';
import { IBlockedSessionsIndicatorService, type IBlockedSession } from '../blockedSessionsIndicatorModel.js';

const attentionSection = 'attention';
const codeFolderProjectMigrationKey = 'sessions.code.folderProjectsMigrated';
const createCodeProjectAction = 'sessions.list.createCodeProject';

type ProjectMenuRow = Pick<SessionListItem, 'domNode' | 'button' | 'getMenuTrigger' | 'moreButton'>;

interface SessionBucket {
	readonly id: string;
	readonly label: string;
}

const managementIcons: Record<SessionManagementInfo['status'], Icon | undefined> = {
	idle: undefined,
	needsInput: Lxicon.question,
	working: Lxicon.sync,
	readyForReview: Lxicon.codeReview,
	completed: Lxicon.check,
	failed: Lxicon.error,
	stopped: Lxicon.stopCircle,
};

const quietSessionIcon = Lxicon.circle;
const codeManagementIcons: typeof managementIcons = {
	...managementIcons,
	completed: quietSessionIcon,
	stopped: quietSessionIcon,
};

export type SessionsListPresentation = 'chat' | 'code'
	| {
		readonly createProject: () => Promise<void>;
		readonly editProject: (id: string, restoreFocus: () => void) => Promise<void>;
		readonly manageProjectBots: (id: string, restoreFocus: () => void) => Promise<void>;
	}
	| { readonly createChatProject: () => Promise<void>; }
	| { readonly openCommand: string; readonly activeContext: string; }
	| {
		readonly catalog: SessionsCatalogListInput;
		readonly createChatProject?: () => Promise<void>;
		readonly createProjectForConversation?: (creator: NonNullable<SessionListProjectOrganization['creator']>, restoreFocus: () => void) => void;
		readonly editProject?: (read: (signal: AbortSignal) => Promise<ChatProjectEdit>, restoreFocus: () => void) => Promise<void>;
	} & ({ readonly accessibility: SessionsCatalogAccessibility; readonly projectsOnly?: never; }
		| {
			readonly projectsOnly: true;
			readonly containerId: string;
			readonly revealProjectPage: () => Promise<unknown>;
			readonly accessibility?: never;
		});

interface SessionsListDragOptions {
	organization(element: HTMLElement): SessionListOrganization | undefined;
	reference?(element: HTMLElement): URI | undefined;
	canReorder?(element: HTMLElement): boolean;
	reorder?(source: HTMLElement, target: HTMLElement): (() => void) | undefined;
	didMove?(source: HTMLElement, target: HTMLElement, from: string | undefined): void;
	onError(error: unknown): void;
}

class SessionsListDragAndDrop extends Disposable implements TreeDragAndDrop<HTMLElement> {
	private readonly referenceDrag = this._register(new MutableDisposable());

	constructor(document: Document, private readonly options: SessionsListDragOptions) {
		super();
		// A composer can consume the drag and cause the source row to be removed.
		this._register(addDisposableListener(document, 'dragend', () => this.referenceDrag.clear(), true));
	}

	getDragURI(element: HTMLElement): string | undefined {
		const reference = this.options.reference?.(element);
		if (reference) return reference.toString();
		const organization = this.options.organization(element);
		if (organization?.setPinned || organization?.project || organization?.moveToGroup || this.options.canReorder?.(element)) {
			return `ash-session-list:${encodeURIComponent(SessionsListTree.id(element))}`;
		}
	}

	onDragStart(data: TreeDragData<HTMLElement>, event: DragEvent): void {
		this.referenceDrag.clear();
		if (data.kind !== DragAndDropDataKind.Internal || !event.dataTransfer) return;
		const element = data.elements[0];
		if (!element) return;
		const reference = this.options.reference?.(element);
		if (reference) {
			this.referenceDrag.value = fillChatReferenceDragData(event.dataTransfer, reference);
			event.dataTransfer.effectAllowed = this.options.organization(element) ? 'copyMove' : 'copy';
		} else {
			event.dataTransfer.clearData('text/uri-list');
			event.dataTransfer.setData('application/x-ash-session-order', '');
			event.dataTransfer.effectAllowed = 'move';
		}
	}

	onDragOver(data: TreeDragData<HTMLElement>, target: HTMLElement | undefined): boolean {
		return !!this.operation(data, target);
	}

	drop(data: TreeDragData<HTMLElement>, target: HTMLElement | undefined): void {
		const run = this.operation(data, target);
		if (!run || !target || data.kind !== DragAndDropDataKind.Internal) return;
		const source = data.elements[0]!;
		const from = source.dataset.parentSection;
		try {
			void Promise.resolve(run()).then(() => this.options.didMove?.(source, target, from), this.options.onError);
		} catch (error) {
			this.options.onError(error);
		}
	}

	private operation(data: TreeDragData<HTMLElement>, target: HTMLElement | undefined): (() => void | Promise<void>) | undefined {
		if (data.kind !== DragAndDropDataKind.Internal || !target) return;
		const source = data.elements[0];
		if (!source?.isConnected || source === target) return;
		const reorder = this.options.reorder?.(source, target);
		if (reorder) return reorder;
		const item = this.options.organization(source);
		if (!item) return;
		const project = item.project;
		const destination = target.dataset.projectId ?? target.dataset.parentProjectId;
		const from = source.dataset.parentSection;
		const leavingPinned = from === 'pinned' && !source.dataset.parentProjectId && item.pinned;
		if (destination) {
			if (!project?.destinations.some(({ id }) => id === destination)) return;
			if (project.current === destination) {
				if (leavingPinned && item.setPinned) return () => item.setPinned!(false);
				return;
			}
			return async () => {
				await project.move(destination);
				if (leavingPinned) await item.setPinned?.(false);
			};
		}
		const section = target.dataset.section ?? target.dataset.parentSection;
		if (section === from) return;
		if (section === 'pinned' && item.setPinned) return () => item.setPinned!(true);
		if (section === 'recent') {
			if (leavingPinned && item.setPinned) return () => item.setPinned!(false);
			if (project?.current && source.dataset.parentProjectId) return () => project.move(undefined);
			if (item.moveToGroup) return () => item.moveToGroup!(null);
		}
		if (section?.startsWith('group:') && target.dataset.groupDropTarget === 'true' && item.moveToGroup) {
			return async () => {
				await item.moveToGroup!(section.slice('group:'.length));
				if (item.pinned) await item.setPinned?.(false);
			};
		}
	}
}

/** Session picker owned by the dedicated Sessions Workbench sidebar. */
export class SessionsList extends DomWidget {
	private readonly mode: 'chat' | 'code';
	private readonly entry: Extract<SessionsListPresentation, { openCommand: string; }> | undefined;
	private readonly editCatalogProject: Extract<SessionsListPresentation, { catalog: SessionsCatalogListInput; }>['editProject'];
	private readonly editCodeProject: Extract<SessionsListPresentation, { createProject: unknown; }>['editProject'] | undefined;
	private readonly manageProjectBots: Extract<SessionsListPresentation, { createProject: unknown; }>['manageProjectBots'] | undefined;
	private readonly projectsView: Extract<SessionsListPresentation, { projectsOnly: true; }> | undefined;
	private get projectsOnly(): boolean { return this.projectsView !== undefined; }
	private readonly search: SessionsListSearch | undefined;
	private readonly tree: SessionsListTree;
	private readonly feedback = this._register(new SessionActionFeedback());
	private readonly rowMenu = this._register(new MutableDisposable<DisposableStore>());
	private readonly projectFileOperations = new Set<SessionListItem>();
	readonly domNode: HTMLElement;
	readonly loading: IObservable<boolean>;
	private readonly list: HTMLDivElement;
	private readonly listToolbar: MenuWorkbenchToolBar | undefined;
	private readonly items = this._register(new DisposableMap<string, SessionListItem>());
	private readonly sections = this._register(new DisposableMap<string, SessionListSection>());
	private selectedNativeRow: SessionListItem | undefined;
	private activeUnlistedSessionId: string | undefined;
	private projects: readonly (ProjectSummary & { readonly sessionIds: readonly string[]; readonly description?: string; })[] = [];
	private readonly repositoryGroups = new Map<string, SessionBucket | undefined>();
	private readonly repositoryLookup = new MutableDisposable<CancellationTokenSource>();
	private projectLoad = 0;
	private migratingCodeFolderProjects = false;
	private projectsFailed = false;
	private projectsLoading = false;
	private readonly projectLoadNotice = this._register(new MutableDisposable());
	private readonly empty: HTMLParagraphElement;
	private readonly catalog: SessionsCatalogListInput | undefined;
	private readonly createProjectForConversation: ((creator: NonNullable<SessionListProjectOrganization['creator']>, restoreFocus: () => void) => void) | undefined;
	private readonly menuContext: IScopedContextKeyService | undefined;
	private readonly attention: IObservable<ReadonlyMap<string, IBlockedSession>>;
	private readonly catalogViewport: HTMLElement | null | undefined;
	private readonly catalogRows = new Map<string, SessionsCatalogRow>();
	private readonly catalogForks = new Map<HTMLElement, {
		readonly collapsedByDefault: boolean;
		readonly load: () => readonly ObjectTreeElement<HTMLElement>[];
	}>();
	private readonly catalogMenu = this._register(new MutableDisposable());
	private readonly inlineRename = this._register(new MutableDisposable<DisposableStore>());
	private readonly catalogProjects = new Map<string, { readonly load?: () => void; readonly anchor?: HTMLElement; }>();
	private readonly catalogFileSources = new Map<string, NonNullable<SessionsCatalogProject['files']>>();
	private readonly catalogFileLoads = this._register(new DisposableMap<string, IDisposable & {
		readonly source: string; pending: boolean; failed: boolean;
	}>());
	private readonly openingCatalogItem = this._register(new MutableDisposable());
	private readonly catalogPaging = this._register(new RunOnceScheduler(() => {
		if (!this.domNode.isConnected || !this.domNode.clientHeight) return;
		const viewport = this.catalogViewport;
		if (viewport && !this.search?.hasQuery && this.tree.isCollapsed('section:recent') === false
			&& viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 32) {
			this.catalog?.loadMore?.();
		}
		for (const [key, project] of this.catalogProjects) {
			const id = `section:${key}`;
			const anchor = project.anchor ? SessionsListTree.id(project.anchor) : id;
			if (project.load && this.tree.isCollapsed(id) === false && this.tree.getRelativeTop(anchor) !== null) project.load();
		}
		this.loadExpandedProjectFiles();
	}, 0));

	private readonly instantiation: IInstantiationService;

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
		@IProjectsService private readonly projectPreferences: IProjectsService,
		@IContextKeyService private readonly contextKeys?: IContextKeyService,
		@IHoverService private readonly hoverService?: IHoverService,
		@ISessionProviderScopeService private readonly providerScopes?: ISessionProviderScopeService,
		@IInstantiationService instantiation?: IInstantiationService,
		@IConfigurationService configuration?: IConfigurationService,
		@IAgentSessionActionsService private readonly sessionActions?: IAgentSessionActionsService,
	) {
		super();
		assertDefined(instantiation, 'Sessions list instantiation service');
		this.instantiation = instantiation;
		const contributed = typeof presentation !== 'string' && 'catalog' in presentation ? presentation : undefined;
		this.projectsView = contributed?.projectsOnly === true ? contributed : undefined;
		this.catalog = contributed?.catalog;
		this.createProjectForConversation = contributed?.createProjectForConversation;
		this.editCatalogProject = contributed?.editProject;
		const code = typeof presentation !== 'string' && 'createProject' in presentation ? presentation : undefined;
		this.editCodeProject = code?.editProject;
		this.manageProjectBots = code?.manageProjectBots;
		const mode = this.mode = typeof presentation === 'string' ? presentation : code ? 'code' : 'chat';
		this.entry = typeof presentation !== 'string' && 'openCommand' in presentation ? presentation : undefined;
		const showAttention = observableFromEvent(this, listModel.onDidChange, () => !this.entry && !this.projectsOnly && listModel.showAttentionGroup);
		this.attention = derived(reader => new Map(showAttention.read(reader)
			? indicator.blockedSessions.read(reader).map(alert => [alert.session.sessionId, alert] as const) : []));
		const nativeLoading = observableFromEvent(this, sessionService.onDidChange, () => !this.projectsOnly && sessionService.state === 'loading' && sessionService.sessions.length > 0);
		this.loading = nativeLoading.map((loading, reader) => loading || !!this.catalog?.snapshot.read(reader).loading);
		const ownerDocument = container.ownerDocument;
		this.domNode = h(ownerDocument, 'section');
		this.domNode.className = 'ash-sessions-list';
		if (contributed) this.domNode.classList.add('ash-chat-navigation');
		this.domNode.tabIndex = -1;
		this.domNode.dataset.mode = mode;
		const config = configuration ?? this._register(new InMemoryConfigurationService());
		// Embedded Sessions shares Chat's viewport with the conversation history.
		this.tree = this._register(new SessionsListTree(this.domNode, title, config, mode === 'code' || !!contributed, this.entry ? 'external' : 'managed', {
			organization: element => this.getOrganization(element),
			reference: element => {
				const target = this.items.get(element.dataset.item ?? '')?.target;
				return target && LocalChatSessionUri.forSession(target.sessionId, target.threadId);
			},
			canReorder: element => !!element.dataset.sectionOrderId,
			reorder: (source, target) => {
				if (target.dataset.parentSection === attentionSection) return undefined;
				const attribute = source.dataset.rowOrderId ? 'rowOrderId' : 'sectionOrderId';
				const id = target.dataset[attribute];
				if (source.dataset[attribute] && id && this.parentOf(source) === this.parentOf(target)) {
					return () => this.moveOrderedItem(source, attribute, id);
				}
			},
			didMove: (source, target, from) => {
				const id = target.dataset.rowOrderId;
				if (id && source.dataset.rowOrderId && source.dataset.parentSection !== from && this.parentOf(source) === this.parentOf(target)) {
					this.moveOrderedItem(source, 'rowOrderId', id);
				}
			},
			onError: error => this.notifications.error(toErrorMessage(error)),
		}));
		this.list = this.tree.domNode;
		this.list.classList.add('ash-sessions-list-items');
		if (contributed) {
			if (!this.projectsOnly) {
				this.list.classList.add('ash-chat-navigation-scrollable');
				this.tree.element.classList.add('ash-chat-navigation-list');
			}
			this.catalogViewport = this.list.querySelector(':scope > .ash-scrollbar-viewport');
		}
		if (mode === 'code' || contributed) {
			this._register(this.tree.onDidChangeSelection(({ browserEvent }) => {
				// The content shown in the main area owns selection. Tree input can still move focus.
				if (browserEvent) this.syncTreeSelection();
			}));
		}
		this._register(this.tree.onDidChangeCollapseState(({ element, node, collapsed }) => {
			const fork = this.catalogForks.get(element);
			if (fork) {
				this.storage.store(this.collapseKey(`fork:${node.id}`), collapsed, StorageScope.PROFILE, StorageTarget.MACHINE);
				if (!collapsed && !node.children.length) this.tree.setNodeChildren(node.id, fork.load());
				this.syncTreeSelection();
				return;
			}
			const key = element.dataset.section;
			if (!collapsed && key && this.catalogProjects.has(key)) this.catalogPaging.schedule();
			if (key && this.catalogFileSources.has(key)) {
				if (collapsed) this.catalogFileLoads.deleteAndDispose(key);
				else this.catalogPaging.schedule();
			}
			if (key === undefined || this.search?.hasQuery) return;
			this.storage.store(this.collapseKey(key), collapsed, StorageScope.PROFILE, StorageTarget.MACHINE);
		}));
		const menuContext = this.menuContext = contextKeys && this._register(contextKeys.createScoped(this.domNode));
		const createProjectLabel = localize('sessions.activity.createProject', 'Create project');
		const create = typeof presentation !== 'string' && 'createChatProject' in presentation ? presentation.createChatProject : code?.createProject;
		const createProject: IAction | undefined = create ? {
			id: code ? createCodeProjectAction : 'sessions.list.createChatProject',
			label: createProjectLabel,
			tooltip: createProjectLabel,
			icon: Lxicon.add,
			enabled: true,
			run: create,
		} : undefined;
		if (!this.projectsOnly) {
			this.listToolbar = createSessionsListToolbar(
				h(ownerDocument, 'div'), this._store, this.instantiation, contextMenus, menuContext,
				Menus.SidebarSessionsHeader, Menus.SessionsViewFilter, actions => this.getFilterActions(actions), createProject,
			);
			this._register(addDisposableListener(this.listToolbar.element, 'click', event => event.stopPropagation()));
			this.search = this._register(new SessionsListSearch(this.domNode, this.list, () => this.render(), () => {
				const row = [...this.list.querySelectorAll<HTMLButtonElement>('.ash-sessions-list-item')].find(button => !button.closest('[hidden]'));
				row?.focus();
			}));
			if (!this.entry) this._register(listModel.registerTree(mode, () => this.readTree()));
		}
		const activeContext = this.entry?.activeContext ?? (mode === 'code' ? CodeConversationPageContext.key : undefined);
		if (activeContext && contextKeys) {
			const keys = new Set([activeContext]);
			this._register(contextKeys.onDidChangeContext(event => { if (event.affectsSome(keys)) this.updateNativeSelection(); }));
		}
		this.empty = h(ownerDocument, 'p');
		this.empty.className = 'ash-sessions-empty';
		if (!this.entry && !this.projectsOnly) {
			const noticeView = this._register(new DisposableStore());
			this._register(autorun(reader => {
				noticeView.clear();
				const notice = listModel.notices.read(reader).find(value => !value.mode || value.mode === this.mode);
				if (!notice) return;
				const region = h(ownerDocument, 'section', { className: 'ash-sessions-list-notice', attributes: { 'aria-label': notice.message } });
				const actions = h(ownerDocument, 'div');
				region.append(h(ownerDocument, 'p', {}, notice.message), actions);
				this.domNode.append(region);
				for (const action of notice.actions) {
					const button = noticeView.add(new Button(actions, { ...defaultButtonStyles, label: action.label, size: 'small', presentation: 'secondary' }));
					noticeView.add(button.onDidClick(async () => {
						try { await action.run(); } catch (error) { this.notifications.error(toErrorMessage(error)); }
					}));
				}
				noticeView.add(addDisposableListener(region, 'keydown', event => {
					if (event.key === 'Escape') { event.stopPropagation(); notice.dismiss(); }
				}));
				noticeView.add(toDisposable(() => {
					if (region.contains(ownerDocument.activeElement)) this.focus();
					region.remove();
				}));
			}));
		}
		container.append(this.domNode);
		this._register(toDisposable(() => this.domNode.remove()));
		this._register(addDisposableListener(this.list, 'keydown', event => {
			if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
			const buttons = [...this.list.querySelectorAll<HTMLButtonElement>('button:not(.ash-session-leading-icon button, .ash-sessions-list-actions button, .ash-sessions-list-more button)')]
				.filter(button => !button.closest('[hidden]'));
			const index = buttons.indexOf(ownerDocument.activeElement as HTMLButtonElement);
			if (index < 0) return;
			event.preventDefault();
			event.stopPropagation();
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
		this._register(storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.PROFILE && event.key.startsWith(`sessions.list.${mode}.collapsed.`)
				|| event.scope === StorageScope.WORKSPACE && event.key.startsWith('sessions.inputDraft:untitled:')) this.render();
		}));
		this._register(listModel.onDidChange(() => {
			if (listModel.getGrouping(this.mode) !== 'repository') {
				this.resetRepositoryGroups();
			}
			this.render();
		}));
		if (providerScopes) {
			this._register(providerScopes.onDidChangeScopes(() => {
				this.resetRepositoryGroups();
				this.render();
			}));
		}
		this._register(toDisposable(() => this.resetRepositoryGroups()));
		this._register(sectionOrder.onDidChange(() => this.render()));
		if (!this.catalog) { this._register(viewService.onDidChange(() => this.updateNativeSelection())); }
		this._register(github.onDidChange(() => this.render()));
		this._register(groups.onDidChange(() => this.render()));
		if (contributed) {
			const { accessibility, catalog } = contributed;
			if (accessibility) {
				menuContext?.createKey(accessibility.focusContext, true);
				this._register(addDisposableListener(this.domNode, 'focusin', event => {
					if (!this.domNode.contains(event.relatedTarget as Node) && config.getValue<boolean>(accessibility.verbositySetting)) {
						status(accessibility.hint());
					}
				}));
			}
			this._register(this.tree.onDidScroll(() => this.catalogPaging.schedule()));
			this._register(addDisposableListener(this.list, 'focusin', () => this.catalogPaging.schedule()));
			this._register(observeResize(this.domNode, () => this.catalogPaging.schedule()));
			this._register(autorun(reader => {
				catalog.snapshot.read(reader);
				catalog.activeFile?.read(reader);
				this.render();
			}));
		}
		this._register(autorun(reader => {
			customViews.activeCustomView.read(reader);
			this.attention.read(reader);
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

	private async openRow(open: (options: Parameters<ISessionsService['openSession']>[2]) => Promise<void>): Promise<void> {
		try {
			if (this.entry && !this.contextKeys?.getValue(this.entry.activeContext)) {
				await this.commands.executeCommand(this.entry.openCommand);
			}
			if (!this.isDisposed) await open(this.mode === 'code' ? { reveal: 'code' } : undefined);
		} catch (error) {
			if (!this.isDisposed) this.notifications.error(String(error));
		}
	}

	private getFilterActions(contributed: readonly IAction[]): readonly IAction[] {
		const model = this.listModel;
		const choice = (id: string, label: string, checked: boolean, run: () => void): IAction => ({ id, label, tooltip: '', enabled: true, checked, run });
		const selectedGrouping = model.getGrouping(this.mode);
		const group = (value: SessionGrouping, label: string): IAction =>
			choice(`sessions.list.groupBy.${value}`, label, selectedGrouping === value, () => model.setGrouping(this.mode, value));
		const groups = [
			group('projects', localize('projects.title', 'Projects')),
			group('none', localize('sessions.list.groupFlat', 'Flat List')),
			new Separator(),
			group('repository', localize('sessions.list.groupRepository', 'Repository')),
			group('status', localize('sessions.list.groupStatus', 'Status')),
			group('environment', localize('sessions.list.groupEnvironment', 'Environment')),
		];
		const projectType = model.getProjectTypeFilter();
		const type = (value: SidebarProjectTypeFilter, label: string): IAction =>
			choice(`sessions.list.projectType.${value}`, label, projectType === value, () => model.setProjectTypeFilter(value));
		const types = this.catalog && selectedGrouping !== 'none' ? [
			type('all', localize('sessions.list.projectTypeAll', 'All')),
			type('chat', localize('sessions.list.projectTypeChat', 'Chat')),
			type('file', localize('sessions.list.projectTypeFile', 'File')),
		] : [];
		const sort = sessionSortActions(model, this.mode);
		const submenu = (id: string, label: string, actions: readonly IAction[]): SubmenuAction =>
			Object.assign(new SubmenuAction(id, label, actions), { labelDescription: actions.find(action => action.checked)?.label });
		const automation = model.automationSessionsMode;
		return Separator.join([
			submenu('sessions.list.groupBy', localize('sessions.list.groupBy', 'Group By'), groups),
			...(types.length ? [submenu('sessions.list.projectType', localize('sessions.list.projectType', 'Type'), types)] : []),
			submenu('sessions.list.sortBy', localize('sessions.list.sortBy', 'Sort By'), sort),
			new SubmenuAction('sessions.list.show', localize('sessions.list.show', 'Show'), [
				...(!this.entry ? [choice('sessions.list.showAttentionGroup', localize('sessions.list.needsAttention', 'Needs Attention'),
					model.showAttentionGroup, () => model.setShowAttentionGroup(!model.showAttentionGroup))] : []),
				...(!this.catalog ? [
					choice('sessions.list.showComparisonGroups', localize('sessions.list.showComparisonGroups', 'Comparison Groups'),
						model.showComparisonGroups, () => model.setShowComparisonGroups(!model.showComparisonGroups)),
					new Separator(),
				] : []),
				choice('sessions.list.showAutomationRuns', localize('sessions.list.showAutomationRuns', 'Include Task Run Conversations'),
					model.showAutomationRuns, () => model.setShowAutomationRuns(!model.showAutomationRuns)),
				new Separator(),
				choice('sessions.list.toggleAutomationSessions', localize('sessions.list.showAutomationSessions', 'Always Show Task Run Conversations'),
					automation === 'always', () => model.setAutomationSessionsMode(automation === 'always' ? 'never' : 'always')),
				choice('sessions.list.showAutomationSessionsAfterReply', localize('sessions.list.showAutomationSessionsAfterReply', 'Show Task Run Conversations After Reply'),
					automation === 'afterReply', () => model.setAutomationSessionsMode(automation === 'afterReply' ? 'never' : 'afterReply')),
			]),
		], [...contributed], [{
			id: 'sessionsViewPane.resetFilters', label: localize('sessions.list.resetFilters', 'Reset Filters'),
			tooltip: '', enabled: true, run: () => {
				const restore = model.resetFilters(this.mode);
				if (!restore) return;
				this.showUndo(localize('sessions.list.filtersReset', 'Session list filters reset.'), restore);
			},
		}]);
	}

	private loadExpandedProjectFiles(): void {
		if (this.search?.hasQuery) return;
		for (const [key, source] of this.catalogFileSources) {
			const id = `section:${key}`;
			const node = this.tree.model.getNode(id);
			if (!source.load || this.catalogFileLoads.has(key) || !node || node.collapsed || this.tree.getRelativeTop(id) === null) continue;
			// A known-empty project has no twistie, but can have a saved expanded state.
			if (!node.collapsible && this.storage.getBoolean(this.collapseKey(key), StorageScope.PROFILE, true)) continue;
			const controller = new AbortController();
			const request = Object.assign(toDisposable(() => controller.abort()), { source: source.key, pending: true, failed: false });
			this.catalogFileLoads.set(key, request);
			const finish = (failed: boolean): void => {
				if (controller.signal.aborted) return;
				request.pending = false;
				request.failed = failed;
				if (failed || this.catalogFileSources.get(key)?.rows === undefined) this.render();
			};
			void source.load(controller.signal).then(() => finish(false), () => finish(true));
		}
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

	private openProjectFile(key: string, open: SessionsCatalogProjectFile['open']): void {
		const restoreFocus = () => {
			const row = this.items.get(key)?.domNode;
			if (row && this.domNode.getClientRects().length) {
				this.tree.reveal(key);
				this.tree.focusRow(row, true);
			}
		};
		this.openCatalogItem(signal => open({ rowId: key, sidebarContainerId: this.projectsView?.containerId, signal, restoreFocus }));
	}

	private openCatalogConversation(open: (options?: SessionsCatalogOpenOptions) => void | Promise<void>): void {
		const sidebarContainerId = this.projectsView?.containerId;
		if (sidebarContainerId === undefined) {
			this.openingCatalogItem.clear();
			void open();
		}
		else { this.openCatalogItem(signal => open({ sidebarContainerId, signal })); }
	}

	focus(): void {
		const currentProject = this.projectsOnly && this.list.querySelector<HTMLButtonElement>('[aria-current="true"]');
		const firstItem = currentProject || this.list.querySelector<HTMLButtonElement>('button:not(.ash-session-leading-icon button, .ash-sessions-list-more button)');
		if (firstItem) firstItem.focus();
		else if (this.listToolbar?.getItemsLength()) this.listToolbar.focus();
		else this.domNode.focus();
	}

	public getViewState(): { readonly top: number; readonly focus: string | undefined; readonly query?: string; } {
		const active = this.domNode.ownerDocument.activeElement;
		const item = [...this.items].find(([, item]) => item.domNode.contains(active));
		const section = [...this.sections].find(([, section]) => section.button === active);
		const focus = this.search?.focused ? 'search' : section ? `section:${section[0]}` : item?.[0];
		return { top: this.tree.scrollTop, focus, query: this.search?.query };
	}

	public closePopups(): void {
		if (this.projectsView) this.openingCatalogItem.clear();
		if (this.listToolbar?.element.classList.contains('ash-toolbar-menu-visible')) this.contextMenus.hideContextMenu();
		this.catalogMenu.clear();
		this.rowMenu.clear();
		for (const [, item] of this.items) { item.leadingIcon?.closePicker(); }
	}

	public restoreViewState(state: ReturnType<SessionsList['getViewState']>): void {
		if (state.query !== undefined) this.search?.restore(state.query, state.focus === 'search');
		this.render();
		this.tree.scrollTop = state.top;
		if (state.focus && state.focus !== 'search') {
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
		return this.mode === 'code' && this.sessionService.state === 'ready' && this.sessionService.primaryCatalogReady
			&& !this.storage.getBoolean(codeFolderProjectMigrationKey, StorageScope.PROFILE, false);
	}

	private async migrateCodeFolderProjects(): Promise<void> {
		const projects = await readCodeProjects(this.projectService);
		if (this.isDisposed || !this.shouldMigrateCodeFolderProjects()) return;
		const organized = new Set([...projects.flatMap(project => project.sessionIds), ...this.groups.groups.flatMap(group => group.sessionIds)]);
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
			let project = matching.find(project => !project.archived) ?? await projectForFolder(this.projectService, projects, resource);
			for (const id of sessionIds) {
				if (project.sessionIds.includes(id)) continue;
				try {
					project = await this.projectService.addSession(project, id);
				} catch (error) {
					const current = (await readCodeProjects(this.projectService)).find(candidate => candidate.id === project.id);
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
		const session = this.sessionService.sessions.find(candidate => candidate.sessionId === id && candidate.status === 'active');
		if (!session) return;
		const memberships = this.projects.filter(project => project.sessionIds.includes(id));
		const current = element.dataset.parentProjectId ?? (memberships.length === 1 ? memberships[0]!.id : undefined);
		return {
			pinned: this.listModel.isSessionPinned(session),
			setPinned: pinned => pinned ? this.listModel.pinSession(session) : this.listModel.unpinSession(session),
			moveToGroup: group => this.groups.move(id, group),
			project: session.backendSessionId ? undefined : sessionProjectOrganization(this.projectService, id, current, this.projects),
		};
	}

	private async showCatalogMenu(row: SessionsCatalogRow, item: SessionListItem, anchor: ContextMenuAnchor): Promise<void> {
		if (row.disabled || row.actionsDisabled) return;
		const controller = new AbortController();
		this.catalogMenu.value = toDisposable(() => controller.abort());
		try {
			const actions = await catalogConversationActions(row, controller.signal,
				rename => this.renameConversation(item, row.title, rename, row.validateRename),
				() => {
					const project = row.organization()?.project;
					return project ? this.projectActions(item, project) : [];
				}, this.projectsView?.containerId);
			if (controller.signal.aborted || !item.domNode.isConnected) return;
			this.showConversationMenu(item, anchor, actions, row.sessionId ? { sessionId: row.sessionId } : { catalogId: row.id }, row.pinned);
		} catch (error) {
			if (!controller.signal.aborted) this.notifications.error(toErrorMessage(error));
		}
	}

	private projectActions(item: SessionListItem, project: SessionListProjectOrganization): readonly IAction[] {
		const restoreFocus = () => {
			if (!this.isDisposed) this.tree.focusRow(item.domNode);
		};
		const creator = project.creator;
		const createProject = this.createProjectForConversation;
		return sessionListProjectActions(this.mode, project, async run => {
			try {
				await run();
			} catch (error) {
				if (!this.isDisposed && !isCancellationError(error)) this.notifications.error(toErrorMessage(error));
			} finally {
				restoreFocus();
			}
		}, creator && createProject ? () => createProject(creator, restoreFocus) : undefined);
	}

	private async showProjectFileMenu(file: SessionsCatalogProjectFile, item: SessionListItem, anchor: ContextMenuAnchor): Promise<void> {
		if (this.mode !== 'chat') return;
		this.catalogMenu.clear();
		if (file.resolveActions) {
			const controller = new AbortController();
			this.catalogMenu.value = toDisposable(() => controller.abort());
			try {
				const resolved = await file.resolveActions(controller.signal);
				if (controller.signal.aborted || !item.domNode.isConnected || !resolved) return;
				file = resolved;
			} catch (error) {
				if (controller.signal.aborted || !item.domNode.isConnected || isCancellationError(error)) return;
				this.notifications.error(toErrorMessage(error));
			}
		}
		const menu = this.rowMenu.value = new DisposableStore();
		const context = this.contextKeys && menu.add(this.contextKeys.createScoped(item.domNode));
		const isCurrent = () => !this.isDisposed && this.mode === 'chat' && item.domNode.isConnected;
		const run = async (operation: () => Promise<void>) => {
			if (!isCurrent() || this.projectFileOperations.has(item)) return;
			this.projectFileOperations.add(item);
			try { await operation(); }
			catch (error) { if (!this.isDisposed && !isCancellationError(error)) this.notifications.error(toErrorMessage(error)); }
			finally {
				this.projectFileOperations.delete(item);
				if (isCurrent()) this.tree.focusRow(item.domNode, true);
			}
		};
		const { rename, remove, reveal } = file;
		this.showRowMenu(item, anchor, {
			cancellationToken: cancelOnDispose(menu),
			getActions: () => projectFileMenuActions(this.menus, context, {
				rename: rename && (() => this.renameConversation(item, file.name, async name => {
					if (isCurrent() && !this.projectFileOperations.has(item)) await rename(name);
				}, name =>
					isValidBasename(name, true) && new TextEncoder().encode(name).length <= 200
						? undefined : localize('sessions.list.invalidProjectFileName', 'Enter a valid file name.'), localize('sessions.list.projectFileName', 'File name'))),
				remove: remove && (() => run(async () => {
					if (await confirmProjectFileRemoval(this.dialogs, [file.name]) && isCurrent()) await remove();
				})),
				reveal: reveal && (() => run(() => this.commands.executeCommand(revealCommand, reveal))),
			}, file.destinations, run),
		});
	}

	private showRowMenu(item: SessionListItem, anchor: ContextMenuAnchor,
		delegate: Omit<IContextMenuMenuDelegate, 'getAnchor' | 'menuTarget' | 'autoSelectFirstItem'>): void {
		const trigger = item.getMenuTrigger(anchor);
		this.contextMenus.showContextMenu({
			...delegate,
			getAnchor: () => anchor,
			menuTarget: { element: item.domNode, getExpandedTrigger: trigger === item.moreButton ? () => item.moreButton : undefined },
			autoSelectFirstItem: anchor === trigger || !!trigger?.matches(':focus-visible'),
			getActions: () => (delegate.getActions?.() ?? []).map(action => action.id === 'agentSession.archive' ? {
				...action,
				run: () => this.feedback.archive(item.domNode, () => action.run()),
			} : action),
			onHide: (cancelled, reason) => {
				delegate.onHide?.(cancelled, reason);
				if (reason === ContextViewHideReason.OutsidePointer) {
					item.dismissMenuFromPointer();
				} else if (cancelled && trigger?.isConnected) {
					trigger.focus({ preventScroll: true });
				}
			},
		});
	}

	private moveOrderedItem(element: HTMLElement, attribute: 'rowOrderId' | 'sectionOrderId', targetId: string): void {
		const parent = this.parentOf(element);
		const id = element.dataset[attribute];
		if (!id || parent?.element.dataset.section === attentionSection) return;
		const ids = this.orderedSiblingIds(parent, attribute);
		if (attribute === 'rowOrderId') {
			const section = parent?.element.dataset.section ?? '';
			this.listModel.moveSession(this.mode, section, ids, id, targetId);
		} else {
			this.sectionOrder.reorder(this.mode, ids, id, targetId);
		}
	}

	private parentOf(element: HTMLElement): ObjectTreeNode<HTMLElement> | undefined {
		return this.tree.model.getParent(SessionsListTree.id(element));
	}

	private orderedSiblingIds(parent: ObjectTreeNode<HTMLElement> | undefined, attribute: 'rowOrderId' | 'sectionOrderId'): string[] {
		return (parent?.children ?? this.tree.model.rootNodes).flatMap(({ element }) => {
			const id = element.dataset[attribute];
			return id ? [id] : [];
		});
	}

	private orderActions(element: HTMLElement, kind: 'row' | 'section'): IAction[] {
		const attribute = kind === 'row' ? 'rowOrderId' : 'sectionOrderId';
		const id = element.dataset[attribute];
		const parent = this.parentOf(element);
		if (!id || parent?.element.dataset.section === attentionSection) {
			return [];
		}
		const ids = this.orderedSiblingIds(parent, attribute);
		const index = ids.indexOf(id);
		const action = (delta: number, label: string): IAction => ({
			id: delta < 0 ? 'sessions.list.moveUp' : 'sessions.list.moveDown',
			label,
			tooltip: label,
			enabled: ids[index + delta] !== undefined,
			run: () => { const target = ids[index + delta]; if (target !== undefined) this.moveOrderedItem(element, attribute, target); },
		});
		return ids.length < 2 ? [] : [
			action(-1, localize('sessions.list.moveUp', 'Move Up')),
			action(1, localize('sessions.list.moveDown', 'Move Down')),
		];
	}

	private showSectionMenu(section: SessionListSection, group: SessionGroup, anchor: ContextMenuAnchor): void {
		const actions = this.orderActions(section.domNode, 'section');
		if (group.kind !== 'comparison') {
			actions.push(...this.appearanceActions(CHANGE_SESSION_GROUP_APPEARANCE,
				field => this.commands.executeCommand(CHANGE_SESSION_GROUP_APPEARANCE, group.sectionId, field),
				localize('sessions.list.changeGroupIcon', 'Change group icon'),
				localize('sessions.list.changeGroupColor', 'Change group color')));
			actions.push({
				id: 'sessions.list.deleteGroup', label: localize('sessions.list.deleteGroup', 'Delete Group'), tooltip: '', enabled: true,
				run: async () => {
					const restore = await this.groups.delete(group.sectionId);
					if (restore && !this.isDisposed) this.showUndo(localize('sessions.list.groupDeleted', 'Deleted group {0}.', group.name), restore);
				},
			});
		}
		if (actions.length) {
			this.contextMenus.showContextMenu({ getAnchor: () => anchor, getActions: () => actions, autoSelectFirstItem: true });
		}
	}

	private showUndo(message: string, undo: () => void | Promise<void>): void {
		this.notifications.notify({
			severity: Severity.Info, message,
			actions: { primary: [{ id: 'sessions.list.undo', label: localize('sessions.list.undo', 'Undo'), tooltip: '', enabled: true, run: undo }] },
		});
	}

	private showLocalProjectMenu(title: string, project: ProjectSummary, row: ProjectMenuRow, anchor: ContextMenuAnchor): void {
		const editCode = this.editCodeProject;
		const editChat = this.editCatalogProject;
		const manageBots = this.manageProjectBots;
		const edit = editCode ? (restoreFocus: () => void) => editCode(project.id, restoreFocus)
			: editChat && ((restoreFocus: () => void) => editChat(async () => ({
				project: await this.projectService.read(project.id, 'chat'),
			}), restoreFocus));
		this.showProjectMenu(project.id, title, {
			archive: () => this.commands.executeCommand<boolean>(ARCHIVE_PROJECT_COMMAND, project.id, this.mode),
			remove: {
				removesContents: false, run: async () => {
					if (this.projectsOnly) return this.projectPreferences.remove(project);
					else await this.projectService.remove(project);
				}
			},
		}, row, anchor, edit, manageBots && (restoreFocus => manageBots(project.id, restoreFocus)));
	}

	private showProjectMenu(projectId: string, title: string, operations: SessionsCatalogProjectOperations,
		row: ProjectMenuRow, anchor: ContextMenuAnchor, edit?: (restoreFocus: () => void) => Promise<void>,
		manageBots?: (restoreFocus: () => void) => Promise<void>): void {
		if (!this.menuContext) return;
		const { archive, remove } = operations;
		const trigger = row.getMenuTrigger(anchor);
		const restoreFocus = (preventScroll = true) => {
			const target = trigger ?? row.button;
			if (target.isConnected) target.focus({ preventScroll });
			else this.focus();
		};
		const setPinned = (pinned: boolean): void => {
			if (this.isDisposed) return;
			if (this.projectPreferences.isPinned(projectId) !== pinned) this.projectPreferences.togglePinned(projectId);
			this.tree.setSectionCollapsed(pinned ? 'pinned' : 'projects', false);
			restoreFocus(false);
		};
		const pinned = this.projectPreferences.isPinned(projectId);
		const busy = this.projectsOnly && this.projectPreferences.state.get().busy;
		const runRemoval = async (operation: () => Promise<boolean | void>): Promise<void> => {
			if (this.isDisposed) return;
			const completed = await operation();
			if (completed !== false && !this.isDisposed) this.focus();
		};
		showSidebarProjectMenu(this.contextMenus, this.menuContext, this.mode, {
			projectId,
			actions: {
				pin: busy || pinned ? undefined : () => setPinned(true),
				unpin: !busy && pinned ? () => setPinned(false) : undefined,
				edit: !busy && edit ? () => edit(restoreFocus) : undefined,
				manageBots: manageBots && (() => manageBots(restoreFocus)),
				archive: !busy && archive ? () => runRemoval(archive) : undefined,
				remove: !busy && remove ? async () => {
					if (!await confirmProjectDelete(this.dialogs, title, remove.removesContents)) return;
					await runRemoval(async () => {
						if (await remove.run() === false) return false;
						if (this.projectPreferences.isPinned(projectId)) this.projectPreferences.togglePinned(projectId);
					});
				} : undefined,
			},
		}, {
			getAnchor: () => anchor,
			menuTarget: { element: row.domNode, getExpandedTrigger: trigger === row.moreButton ? () => row.moreButton : undefined },
		});
	}

	private renameConversation(
		item: SessionListItem, name: string, rename: (title: string) => Promise<void>,
		validate?: (title: string) => string | undefined, inputLabel?: string,
	): void {
		const row = item.domNode;
		if (this.isDisposed || !row.isConnected) return;
		const label = item.button.querySelector('.ash-sessions-list-label')!;
		const labelBounds = label.getBoundingClientRect();
		const rowBounds = row.getBoundingClientRect();
		// Keep the existing title's inset when a row has leading status or pull request icons.
		const titleInset = getWindow(row).getComputedStyle(row).direction === 'rtl'
			? rowBounds.right - labelBounds.right : labelBounds.left - rowBounds.left;
		const store = new DisposableStore();
		this.inlineRename.value = store;
		row.classList.add('renaming');
		store.add(toDisposable(() => row.classList.remove('renaming')));
		item.preview.hide();
		const input = startConversationRename(row, store, this.notifications, {
			name, rename, validate, label: inputLabel,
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

	private automationVisibilityActions(selection: SessionsViewSelection): IAction[] {
		if (selection.kind !== 'session' || selection.active.session.source !== 'automation') return [];
		const { session } = selection.active;
		const listed = this.listModel.isSessionListed(session);
		const actions: IAction[] = [{
			id: 'sessions.list.overrideAutomationVisibility',
			label: listed
				? localize('sessions.list.hideAutomationSession', 'Hide from Sessions List')
				: localize('sessions.list.showAutomationSession', 'Show in Sessions List'),
			tooltip: '',
			enabled: true,
			run: () => this.listModel.setAutomationSessionOverride(session, listed ? 'hide' : 'show'),
		}];
		if (this.listModel.getAutomationSessionOverride(session) !== undefined) {
			actions.push({
				id: 'sessions.list.resetAutomationVisibility',
				label: localize('sessions.list.resetAutomationVisibility', 'Use Default Session Visibility'),
				tooltip: '',
				enabled: true,
				run: () => this.listModel.setAutomationSessionOverride(session, undefined),
			});
		}
		return actions;
	}

	private showItemMenu(selection: SessionsViewSelection, item: SessionListItem, anchor: ContextMenuAnchor): void {
		this.catalogMenu.clear();
		const actions = this.orderActions(item.domNode, 'row');
		if (selection.kind === 'untitled') {
			this.showConversationMenu(item, anchor, [...actions, ...createSessionItemActions(selection, this.commands, this.listModel, this.notifications, {
				projectScope: this.mode,
				openInNewWindow: this.mode === 'code' ? () => this.commands.executeCommand('sessions.openInNewWindow', selection) : undefined,
				didPin: sessionId => this.revealAfterPin(item, { sessionId }),
			})], { untitledSessionId: selection.session.untitledSessionId });
			return;
		}
		const { session, threadId } = selection.active;
		const copy = createConversationCopyMenu(sessionCopyOperations(selection.active, this.commands));
		if (copy) actions.push(copy);
		const project = this.getOrganization(item.domNode)?.project;
		if (project) actions.push(...this.projectActions(item, project));
		actions.push(...this.automationVisibilityActions(selection));
		this.showConversationMenu(item, anchor, actions, { sessionId: session.sessionId, threadId }, this.listModel.isSessionPinned(session));
	}

	private showConversationMenu(item: SessionListItem, anchor: ContextMenuAnchor, actions: IAction[],
		target?: ConversationMenuTarget, pinned = false): void {
		const menu = this.rowMenu.value = new DisposableStore();
		const context = this.contextKeys && menu.add(this.contextKeys.createScoped(item.domNode));
		const workspace = this.mode === 'code' && target && 'sessionId' in target && target.threadId
			? getSessionWorkspaceMenuState(target.sessionId, target.threadId, this.sessionService)
			: undefined;
		if (context && this.mode === 'code' && target && 'sessionId' in target && target.threadId) {
			const { sessionId } = target;
			SessionsMenuCanSetFolderContext.bindTo(context).set(!!workspace);
			SessionsMenuWorkspaceIdleContext.bindTo(context).set(workspace?.enabled === true);
			SessionsMenuCanMoveConversationContext.bindTo(context).set(!!this.sessionService.getChatMoveDestinations?.(sessionId, target.threadId).length);
		}
		this.showRowMenu(item, anchor, {
			cancellationToken: cancelOnDispose(menu),
			getActions: () => conversationMenuActions(this.mode, this.menus, this.commands, context, target, pinned, actions).map(action => {
				const sessionActions = this.sessionActions;
				if (action.id === 'agentSession.rename' && sessionActions && target && !('catalogId' in target)) {
					return {
						...action,
						run: () => {
							const captured = sessionActions.resolveTarget(target);
							this.renameConversation(item, captured.title, async title => {
								await sessionActions.renameSession((await captured.resolve()).sessionId, title);
							});
						},
					};
				}
				if (action.id === 'agentSession.changeDirectory' && workspace) {
					return { ...action, label: workspace.label, tooltip: workspace.label, badge: workspace.busyBadge, run: () => action.run() };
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
			}),
			onHide: () => {
				if (this.rowMenu.value === menu) this.rowMenu.clear();
			},
		});
	}

	private revealAfterPin(item: SessionListItem, target: { readonly sessionId: string; } | { readonly catalogId: string; }): void {
		if (this.isDisposed) return;
		let rowId: string | undefined;
		if ('catalogId' in target) {
			// Prefer the canonical shortcut when present, then a selected project row.
			if (this.catalogRows.has(target.catalogId) && this.items.get(target.catalogId)?.domNode.classList.contains('selected')) {
				rowId = target.catalogId;
			} else {
				for (const [id, row] of this.catalogRows) {
					if (row.id === target.catalogId && this.items.get(id)?.domNode.classList.contains('selected') && this.tree.model.has(id)) {
						rowId = id;
						break;
					}
				}
			}
		} else {
			const active = this.displayedSelection;
			if (active?.kind === 'session' && active.active.session.sessionId === target.sessionId) {
				const thread = `chat:${JSON.stringify([target.sessionId, active.active.threadId])}`;
				rowId = this.tree.model.has(thread) ? thread : `session:${target.sessionId}`;
			}
		}
		const row = rowId && this.tree.model.getElement(rowId);
		if (row && rowId) {
			this.tree.expandTo(rowId);
			this.tree.setSelection([rowId]);
			// Embedded lists rely on focus to scroll their shared viewport.
			this.tree.reveal(rowId);
			this.tree.focusRow(row, this.entry === undefined);
		} else if (item.domNode.isConnected) {
			this.tree.focusRow(item.domNode, true);
		}
	}

	private collapseKey(key: string): string {
		return `sessions.list.${this.mode}.collapsed.${key}`;
	}

	private readTree(): readonly ISessionsListTreeNode[] {
		const read = (nodes: readonly ObjectTreeNode<HTMLElement>[]): ISessionsListTreeNode[] => nodes.flatMap(node => {
			const { element } = node;
			const children = read(node.children);
			const key = element.dataset.section;
			if (key !== undefined) {
				return [{
					id: key, kind: element.dataset.projectId === undefined ? 'section' : 'project', label: this.sections.get(key)!.title,
					collapsed: node.collapsed, children,
				}];
			}
			const item = this.items.get(element.dataset.item ?? '');
			return item ? [item.describe(children)] : [];
		});
		return read(this.tree.model.rootNodes);
	}

	private resetRepositoryGroups(): void {
		this.repositoryLookup.value?.cancel();
		this.repositoryLookup.clear();
		this.repositoryGroups.clear();
	}

	private repositoryKey(session: SessionGroupingContext): string {
		return JSON.stringify([session.sessionId, session.workspace?.authorityId, session.workspace?.root]);
	}

	private repositoryGroupingContext(session: SessionGroupingContext, catalog: ReadonlyMap<string, ISession>): SessionGroupingContext {
		const owner = catalog.get(session.sessionId);
		return owner ? { ...session, workspace: sessionExecutionWorkspace(owner) } : session;
	}

	private async loadRepositoryGroups(sessions: readonly SessionGroupingContext[], catalog: ReadonlyMap<string, ISession>): Promise<void> {
		const scopes = this.providerScopes;
		if (!scopes || this.repositoryLookup.value) {
			return;
		}
		const needsDirectory = (session: SessionGroupingContext): boolean => catalog.get(session.sessionId)?.chats.some(chat =>
			chat.origin.type === 'root' && chat.status === 'active' && chat.workspace === undefined) ?? false;
		const missing = sessions.filter(session => {
			const context = this.repositoryGroupingContext(session, catalog);
			return (context.workspace || needsDirectory(session)) && !this.repositoryGroups.has(this.repositoryKey(context));
		});
		if (!missing.length) {
			return;
		}
		const lookup = this.repositoryLookup.value = new CancellationTokenSource();
		const token = lookup.token;
		await Promise.resolve();
		const missingDirectories = missing.filter(needsDirectory).map(session => session.sessionId);
		if (missingDirectories.length) {
			// Catalog rows can arrive before their Thread directories. Use the hydrated
			// checkout when it is available, even for rows supplied by a separate sidebar.
			await raceCancellationError(this.sessionService.whenDirectoriesReady(undefined, missingDirectories), token).catch(() => undefined);
			catalog = new Map(this.sessionService.sessions.map(session => [session.sessionId, session]));
		}
		for (const session of missing) {
			if (token.isCancellationRequested || this.isDisposed) {
				return;
			}
			const context = this.repositoryGroupingContext(session, catalog);
			const workspace = context.workspace;
			const key = this.repositoryKey(context);
			if (this.repositoryGroups.has(key)) continue;
			if (!workspace) {
				this.repositoryGroups.set(key, undefined);
				continue;
			}
			let bucket: SessionBucket | undefined;
			try {
				const scope = scopes.getScope(session.sessionId);
				const root = sessionWorkspaceUri(workspace);
				const repositories = await scope.services.host.localGit.readRepositoryContexts({
					sessionId: scope.backendIdentity(session.sessionId), path: workspace.root,
				}, token);
				scope.assertCurrent();
				const repository = repositories
					.filter(repo => extUriBiasedIgnorePathCase.isEqualOrParent(root, sessionWorkspaceUri({ ...workspace, root: repo.rootPath })))
					.sort((left, right) => right.rootPath.length - left.rootPath.length)[0];
				if (repository) {
					const remote = repository.remotes.find(remote => remote.name === 'origin' && remote.identity)?.identity
						?? repository.remotes.find(remote => remote.identity)?.identity;
					bucket = remote
						? { id: JSON.stringify([remote.host, remote.owner, remote.repository]), label: `${remote.owner}/${remote.repository}` }
						: { id: JSON.stringify([workspace.authorityId, repository.rootPath]), label: repository.label };
				}
			} catch {
				// Some hosts cannot inspect Git metadata for a session's directory.
			}
			if (token.isCancellationRequested || this.isDisposed) {
				return;
			}
			this.repositoryGroups.set(key, bucket);
		}
		this.repositoryLookup.clear();
		this.render();
	}

	private sessionBucket(session: SessionGroupingContext | undefined, grouping: Exclude<SessionGrouping, 'none' | 'projects'>): SessionBucket {
		switch (grouping) {
			case 'repository':
				return (session && this.repositoryGroups.get(this.repositoryKey(session))) ?? { id: '', label: localize('sessions.list.noRepositoryGroup', 'No Repository Information') };
			case 'status':
				return { id: session?.management?.status ?? '', label: sessionManagementLabel(session?.management) ?? localize('sessions.list.unknownStatusGroup', 'Unknown Status') };
			case 'environment': {
				const workspace = session?.workspace;
				if (workspace?.runtime) {
					const runtime = workspace.runtime;
					return { id: JSON.stringify([runtime.providerId, runtime.hostAuthority, runtime.workspace]), label: runtime.workspace };
				}
				if (workspace) {
					return { id: workspace.authorityId, label: workspace.authorityId === 'local' ? localize('sessions.list.localEnvironmentGroup', 'Local') : session?.providerLabel || workspace.authorityId };
				}
				return { id: '', label: localize('sessions.list.noEnvironmentGroup', 'No Environment') };
			}
		}
	}

	private updateSessionPreview(item: SessionListItem, chat: IChat, projectName: string | undefined): void {
		item.preview.update(this.hoverService, {
			kind: 'codeConversation', title: item.title, projectName, timestamp: chat.updatedAt?.getTime(),
			branch: chat.gitBranch,
		});
	}

	private get displayedSelection(): SessionsViewSelection | undefined {
		if (this.catalog || this.customViews.activeCustomView.get()) return undefined;
		const activeContext = this.entry?.activeContext;
		if (activeContext ? !this.contextKeys?.getValue(activeContext)
			: this.mode === 'code' && this.contextKeys?.getValue(CodeConversationPageContext.key) === false) return undefined;
		return this.viewService.activeSelection;
	}

	private unlistedSessionId(selection: SessionsViewSelection | undefined): string | undefined {
		const session = selection?.kind === 'session' ? selection.active.session : undefined;
		return session?.kind === 'code' && session.status === 'active' && !this.listModel.isSessionListed(session)
			? session.sessionId : undefined;
	}

	private updateNativeSelection(): void {
		if (this.catalog) { return; }
		const selection = this.displayedSelection;
		// Search can select the parent of a filtered Thread. The active automation
		// exception can add or remove a row, so both cases use the full projection.
		if (this.search?.hasQuery || this.unlistedSessionId(selection) !== this.activeUnlistedSessionId) {
			this.render();
			return;
		}
		let row: SessionListItem | undefined;
		if (selection?.kind === 'untitled') {
			row = this.items.get(`untitled:${selection.session.untitledSessionId}`);
		} else if (selection?.kind === 'session') {
			const { session, threadId } = selection.active;
			const root = this.items.get(`session:${session.sessionId}`);
			row = root?.selectionThreadId === threadId ? root : this.items.get(`chat:${JSON.stringify([session.sessionId, threadId])}`);
		}
		if (row === this.selectedNativeRow) { return; }
		this.selectedNativeRow?.setSelected(false);
		this.selectedNativeRow = row;
		row?.setSelected(true);
		if (this.mode === 'code') { this.syncTreeSelection(); }
	}

	private render(): void {
		const ownerDocument = this.domNode.ownerDocument;
		const focused = this.list.contains(ownerDocument.activeElement) ? ownerDocument.activeElement as HTMLElement : undefined;
		const focusedRow = focused?.closest<HTMLElement>('[data-section], [data-item]');
		const present = new Set<string>();
		const activeSections = new Set<string>();
		const pinned: HTMLElement[] = [];
		const attentionRows: HTMLElement[] = [];
		const alerts = this.attention.get();
		const attentionLabel = alerts.size ? localize('sessions.list.needsAttention', 'Needs Attention') : '';
		const recent: HTMLElement[] = [];
		const remaining = new Map<string, HTMLElement>();
		const childrenByRow = new Map<HTMLElement, readonly HTMLElement[]>();
		const sort = this.listModel.getSort(this.mode);
		const grouping = this.projectsOnly ? 'projects' : this.listModel.getGrouping(this.mode);
		const flat = grouping === 'none';
		const projectType = this.listModel.getProjectTypeFilter();
		const groupRecents = grouping !== 'projects' && grouping !== 'none';
		const sortKeys = new Map<HTMLElement, string | number>();
		const sortRows = (rows: readonly HTMLElement[]): readonly HTMLElement[] => {
			const sign = sort.direction === 'ascending' ? 1 : -1;
			const sortable = rows.filter(row => sortKeys.has(row)).sort((left, right) => {
				const a = sortKeys.get(left)!;
				const b = sortKeys.get(right)!;
				return sign * (typeof a === 'string' ? a.localeCompare(String(b), undefined, { numeric: true }) : a - Number(b));
			});
			let index = 0;
			return rows.map(row => sortKeys.has(row) ? sortable[index++]! : row);
		};
		this.catalogRows.clear();
		this.catalogForks.clear();
		this.catalogProjects.clear();
		this.catalogFileSources.clear();
		const activeSelection = this.displayedSelection;
		this.activeUnlistedSessionId = this.unlistedSessionId(activeSelection);
		let selectedNativeRow: SessionListItem | undefined;
		const restingIcon = this.mode === 'code' ? quietSessionIcon : undefined;
		const statusIcons = this.mode === 'code' ? codeManagementIcons : managementIcons;
		const itemFor = (key: string, kind: 'conversation' | 'draft' | 'project' | 'file', icon = restingIcon, forkReference = false): SessionListItem => {
			present.add(key);
			let item = this.items.get(key);
			if (!item) {
				const entry = this.catalogRows.get(key);
				const setIcon = entry ? entry.setIcon && ((icon: Icon | undefined) => this.catalogRows.get(key)?.setIcon?.(icon))
					: (icon: Icon | undefined) => this.listModel.setRowIcon(key, icon?.id);
				const leading = (kind === 'conversation' || kind === 'file')
					? this.instantiation.createInstance(SessionLeadingIcon, ownerDocument, '', forkReference || kind === 'file' ? undefined : setIcon)
					: undefined;
				item = this.items.set(key, new SessionListItem(ownerDocument, this.contextMenus, statusIcons, kind, icon, leading,
					(item, id) => this.revealAfterPin(item, { catalogId: id })));
			}
			item.domNode.dataset.item = key;
			if (item.leadingIcon && !forkReference && !this.catalogRows.has(key)) {
				const customId = kind === 'file' ? undefined : this.listModel.getRowIcon(key);
				item.leadingIcon.setRestingIcon((customId ? getRegisteredIcon(customId, ownerDocument) : undefined) ?? icon);
			}
			return item;
		};
		const sectionFor = (key: string, title: string, children: readonly HTMLElement[], kind: SessionListSectionKind = 'section',
			options?: { readonly open?: () => void; readonly select?: () => void; readonly group?: SessionGroup; readonly project?: ProjectSummary; readonly projectAppearance?: CatalogProjectAppearance; readonly projectOperations?: SessionsCatalogProjectOperations; readonly catalogProjectId?: string; readonly preview?: SessionListPreviewContent; }): HTMLElement => {
			activeSections.add(key);
			const projectId = this.mode === 'code' ? options?.project?.id : undefined;
			const section = this.sections.get(key) ?? this.sections.set(key, this.instantiation.createInstance(SessionListSection, ownerDocument, key, kind, this.mode,
				() => this.tree.setSectionCollapsed(key), projectId));
			collapseRenderers.set(section.domNode, section);
			const sorted = sortRows(children);
			childrenByRow.set(section.domNode, key === attentionSection ? sorted
				: reorderChildren(sorted, ids => this.listModel.getSessionOrder(this.mode, key, ids), 'rowOrderId'));
			const { open, group, project, projectAppearance, projectOperations, catalogProjectId } = options ?? {};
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
				if (options?.preview) section.preview?.update(this.hoverService, options.preview);
				if (project) {
					section.setContextMenu(anchor => this.showLocalProjectMenu(title, project, section, anchor));
				} else if (catalogProjectId) {
					const operations = projectOperations ?? {};
					const edit = this.editCatalogProject;
					const readDetails = operations.editDetails;
					section.setContextMenu(anchor => this.showProjectMenu(catalogProjectId, title, operations, section, anchor,
						edit && (readDetails || projectAppearance) ? restoreFocus => edit(
							signal => readCatalogProjectEdit(title, projectAppearance, readDetails, signal), restoreFocus,
						) : undefined));
				} else {
					section.setContextMenu(undefined);
				}
			}
			return section.domNode;
		};
		const projectRows: HTMLElement[] = [];
		const contributedGroups = new Map<string, readonly HTMLElement[]>();
		const contributedRecent: [HTMLElement, SessionGroupingContext | undefined][] = [];
		const external = this.catalog?.snapshot.get();
		const activeFile = this.catalog?.activeFile?.get();
		const activeFileId = activeFile?.sidebarContainerId === this.projectsView?.containerId ? activeFile?.rowId : undefined;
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
			item.updateCatalogRow(row, !activeFileId && row.selected, () => this.openCatalogConversation(options => row.open(threadId, options)),
				openForkSource && (() => this.openCatalogConversation(openForkSource)),
				hasForks ? () => this.tree.setRowCollapsed(key) : undefined, reference);
			item.preview.update(this.hoverService, {
				kind: 'chatConversation', title: row.title, projectName, timestamp: row.updatedAt ?? row.createdAt,
				timestampSource: row.timestampSource,
			});
			if (hasForks) {
				this.catalogForks.set(item.domNode, {
					collapsedByDefault: !reference,
					// Keep canonical rows in their groups and only create branch shortcuts as needed.
					load: () => sortRows(children.map(child => renderCatalogRow(child, rootKey, path).domNode)).map(child => project(child, item.domNode)),
				});
			}
			if (reference) item.domNode.style.setProperty('--sessions-fork-depth', String(Math.min(ancestors.length, 4)));
			const value = sort.field === 'name' ? row.title : sort.field === 'created' ? row.createdAt : row.updatedAt ?? row.createdAt;
			if (value !== undefined) sortKeys.set(item.domNode, value);
			return item;
		};
		const externalRow = (row: SessionsCatalogRow, project?: Pick<SessionsCatalogProject, 'key' | 'title'>, alert?: IBlockedSession): HTMLElement => {
			const key = project ? JSON.stringify([row.id, project.key]) : row.id;
			this.catalogRows.set(key, row);
			const item = renderCatalogRow(row, key, [], alert?.threadId, project?.title);
			item.target = alert && { sessionId: alert.session.sessionId, threadId: alert.threadId };
			item.setContextMenu(anchor => void this.showCatalogMenu(row, item, anchor));
			if (project) item.domNode.dataset.parentProject = `project:${project.key}`;
			return item.domNode;
		};
		const placedAlerts = new Set<string>();
		const flatRecentIds = new Set<string>();
		const catalogRowsFor = (rows: readonly SessionsCatalogRow[], sectionKey: string, project?: Pick<SessionsCatalogProject, 'key' | 'title'>): HTMLElement[] => {
			const children: HTMLElement[] = [];
			for (const row of rows) {
				const alert = sectionKey !== 'pinned' && !row.pinned && !row.disabled && row.sessionId ? alerts.get(row.sessionId) : undefined;
				if (this.search?.matches(row.title, project?.title, alert && attentionLabel) === false) continue;
				if (flat && sectionKey === 'recent') {
					if (row.pinned || flatRecentIds.has(row.id)) continue;
					flatRecentIds.add(row.id);
				}
				if (!alert) {
					if (project && !flat && projectType === 'file') continue;
					const node = externalRow(row, flat ? undefined : project);
					if (!project && sectionKey === 'recent' && groupRecents) contributedRecent.push([node, row.groupingContext]);
					children.push(node);
				} else if (!placedAlerts.has(alert.session.sessionId)) {
					placedAlerts.add(alert.session.sessionId);
					attentionRows.push(externalRow(row, project, alert));
				}
			}
			return children;
		};
		for (const section of external?.sections ?? []) {
			const rows = catalogRowsFor(section.rows, section.key);
			if (section.key === 'pinned') pinned.push(...rows);
			else if (section.key === 'recent') {
				if (!groupRecents) recent.push(...rows);
			}
			else contributedGroups.set(section.key, rows);
			for (const project of section.projects) {
				if (flat) {
					// A catalog conversation can belong to multiple projects. Use its
					// primary row once in the flat list, even inside a pinned project.
					recent.push(...catalogRowsFor(project.rows, 'recent', project));
					continue;
				}
				const children = catalogRowsFor(project.rows, section.key, project);
				const key = `catalog-project:${project.key}`;
				const showChats = projectType !== 'file';
				const files = projectType !== 'chat' ? project.files : undefined;
				const chatAnchor = children.at(-1);
				for (const file of files?.rows ?? []) {
					if (this.search?.matches(file.name, project.title) === false) continue;
					const fileKey = JSON.stringify(['file', project.key, file.id]);
					const item = itemFor(fileKey, 'file', getBuiltinFileIcon(file.name));
					item.update(file.name, activeFileId === fileKey, () => this.openProjectFile(fileKey, file.open));
					item.setContextMenu(this.mode === 'chat' && (file.resolveActions || file.rename || file.remove || file.reveal || file.destinations?.length)
						? anchor => void this.showProjectFileMenu(file, item, anchor) : undefined);
					children.push(item.domNode);
				}
				if (!children.length && this.search?.matches(project.title) === false) continue;
				if (files) this.catalogFileSources.set(key, files);
				if (showChats && project.onExpand) this.catalogProjects.set(key, { load: project.onExpand });
				else if (showChats && project.loadMore) this.catalogProjects.set(key, { load: project.loadMore, anchor: chatAnchor });
				// Keep the project expandable while its first page is in flight.
				else if (showChats && project.loading) this.catalogProjects.set(key, {});
				const action = showChats && (project.history ?? (project.loadMore && {
					label: localize({ bundle: 'ash.sessions', key: 'sessions.list.moreProjectConversations' }, 'Load more conversations'), action: project.loadMore,
				}));
				if (action) {
					const item = itemFor(`${key}:history`, 'project');
					item.update(action.label, false, action.action);
					children.push(item.domNode);
				}
				const fileLoad = this.catalogFileLoads.get(key);
				if (files?.load && fileLoad?.source === files.key && fileLoad.failed) {
					const item = itemFor(`${key}:files-error`, 'project');
					item.update(localize('sessions.list.retryProjectFiles', 'Could not load project files. Retry'), false, () => {
						this.sections.get(key)?.button.focus();
						this.catalogFileLoads.deleteAndDispose(key);
						this.render();
					});
					children.push(item.domNode);
				}
				const projectsView = this.projectsView;
				const node = sectionFor(key, project.title, children, 'project', {
					select: projectsView ? () => {
						this.openingCatalogItem.clear();
						const { selectedId, conversationProjectId, message } = this.projectPreferences.state.get();
						if (project.localProject) {
							if (selectedId !== project.key || message) void this.projectPreferences.openProject(project.key);
						} else if (conversationProjectId !== project.key) {
							this.projectPreferences.openConversationProject(project.key);
						}
						void projectsView.revealProjectPage().catch(error => this.notifications.error(toErrorMessage(error)));
					} : undefined,
					project: project.localProject, catalogProjectId: project.key, projectAppearance: project.appearance,
					preview: { kind: 'project', title: project.title, details: project.preview },
					projectOperations: project.operations && {
						...project.operations,
						archive: project.operations.archive && (() => this.commands.executeCommand<boolean>(ARCHIVE_PROJECT_COMMAND, project.key, 'catalog')),
					},
				});
				node.dataset.catalogProject = 'true';
				node.dataset.projectId = project.key;
				node.dataset.item = `project:${project.key}`;
				node.classList.add('ash-chat-navigation-project');
				const loadingFiles = files?.load && files.rows === undefined && !this.storage.getBoolean(this.collapseKey(key), StorageScope.PROFILE, true)
					&& (fileLoad?.source !== files.key || fileLoad.pending);
				const sectionRow = this.sections.get(key)!;
				sectionRow.setLoading(showChats && project.loading || !!loadingFiles);
				if (this.projectsOnly) {
					const { selectedId, conversationProjectId } = this.projectPreferences.state.get();
					const selected = !activeFileId && (selectedId ?? conversationProjectId) === project.key;
					node.classList.toggle('selected', selected);
					if (selected) sectionRow.button.setAttribute('aria-current', 'true');
					else sectionRow.button.removeAttribute('aria-current');
				}
				(section.key === 'pinned' ? pinned : projectRows).push(node);
			}
		}
		// Content belongs to the composer store; an open blank welcome page is not a recent conversation.
		// Include parked drafts too, so switching conversations does not hide their only sidebar entry.
		const nestedDrafts = new Map<string, HTMLElement[]>();
		const projectDrafts = new Map<string, HTMLElement[]>();
		for (const session of this.catalog ? [] : this.sessionService.untitledSessions) {
			if (session.kind === 'chat') continue;
			let draft: ReturnType<typeof readNewChatDraftState>;
			try { draft = readNewChatDraftState(this.storage, `untitled:${session.untitledSessionId}`); }
			catch { continue; } // The composer reports unreadable drafts; one must not break the whole list.
			if (!session.forkSource && (!draft || (!draft.text.trim() && draft.contexts.length === 0))) continue;
			if (this.search?.matches(session.title) === false) continue;
			const selected = activeSelection?.kind === 'untitled' && activeSelection.session.untitledSessionId === session.untitledSessionId;
			const item = itemFor(`untitled:${session.untitledSessionId}`, 'draft');
			item.update(localize('sessions.list.draft', '{0} (draft)', session.title || localize('chat.sessions.new', 'New Session')), selected, () => this.openRow(options => this.viewService.openUntitledSession(session.untitledSessionId, options)));
			if (selected) { selectedNativeRow = item; }
			item.setContextMenu(anchor => this.showItemMenu({ kind: 'untitled', session }, item, anchor));
			if (session.forkSource) {
				const id = session.forkSource.sessionId;
				const rows = nestedDrafts.get(id) ?? [];
				rows.push(item.domNode);
				nestedDrafts.set(id, rows);
			} else if (!flat && this.mode === 'code' && session.projectId && this.projects.some(project => project.id === session.projectId)) {
				const rows = projectDrafts.get(session.projectId) ?? [];
				rows.push(item.domNode);
				projectDrafts.set(session.projectId, rows);
			} else {
				recent.push(item.domNode);
			}
		}
		const pendingArchives = this.sessionService.pendingArchives.get();
		const catalog = getSessionsListEntries(this.catalog ? [] : this.sessionService.sessions.filter(session => session.kind === 'code' && !pendingArchives.has(session.sessionId)), this.listModel,
			activeSelection?.kind === 'session' ? activeSelection.active.session.sessionId : undefined);
		const groupNames = new Map(this.groups.groups.flatMap(group => group.sessionIds.map(id => [id, group.name] as const)));
		const projectNames = new Map(this.projects.flatMap(project => project.sessionIds.map(id => [id, project.name] as const)));
		const pullRequestNumber = this.search?.pullRequestNumber;
		for (const session of catalog) {
			const isPinned = this.listModel.isSessionPinned(session);
			const alert = isPinned ? undefined : alerts.get(session.sessionId);
			const current = activeSelection?.kind === 'session' && activeSelection.active.session.sessionId === session.sessionId ? activeSelection.active : undefined;
			const activeChats = session.chats.filter(chat => chat.status === 'active');
			const thread = activeChats.find(chat => chat.threadId === session.sessionId)
				?? activeChats.find(chat => chat.origin.type === 'root') ?? activeChats[0];
			if (!thread) continue;
			const workspace = session.workspace;
			const projectName = projectNames.get(session.sessionId)
				?? getSessionWorkspaceDisplayInfo(workspace)?.label;
			const requests = this.github.getSessionPullRequests(session.sessionId);
			const requestLabels = requests.map(getPullRequestLabel);
			const fields = [session.title, session.providerLabel, workspace?.root, groupNames.get(session.sessionId), projectNames.get(session.sessionId), alert && attentionLabel];
			// A number query must not match a substring of a PR label or a number in its title.
			if (pullRequestNumber === undefined) fields.push(...requestLabels);
			const matchesSession = requests.some(request => request.number === pullRequestNumber)
				|| this.search?.matches(thread.title, ...fields) !== false;
			const nested = activeChats.filter(chat => chat !== thread && chat.origin.type !== 'agentSpawn'
				&& (matchesSession || this.search?.matches(chat.title, chat.workspace?.root, ...fields) !== false));
			if (!matchesSession && !nested.length && !nestedDrafts.has(session.sessionId)) continue;
			const item = itemFor(`session:${session.sessionId}`, 'conversation', restingIcon ?? Lxicon.cowork);
			sortKeys.set(item.domNode, sort.field === 'name' ? session.title : sessionSortTime(session, sort.field));
			const target = { sessionId: session.sessionId, threadId: alert?.threadId ?? thread.threadId };
			item.target = target;
			item.selectionThreadId = thread.threadId;
			const open = () => this.openRow(options => this.viewService.openSession(target.sessionId, target.threadId, options));
			const management = alert?.reason === 'input' ? activeChats.find(chat => chat.threadId === alert.threadId)?.management ?? session.management : session.management;
			const selected = current !== undefined && (current.threadId === thread.threadId
				|| this.search?.hasQuery === true && !nested.some(chat => chat.threadId === current.threadId));
			item.update(session.title || localize('sessions.list.untitled', 'Untitled Session'), selected, open, management);
			if (selected) { selectedNativeRow = item; }
			item.setContextMenu(anchor => this.showItemMenu({ kind: 'session', active: { session, threadId: thread.threadId } }, item, anchor));
			item.updatePullRequests(getHighestPriorityPullRequestIcon(requests.map(request => request.icon)), requestLabels.join('\n'));
			this.updateSessionPreview(item, thread, projectName);
			const children = nested.map(chat => {
				const child = itemFor(`chat:${JSON.stringify([session.sessionId, chat.threadId])}`, 'conversation', restingIcon ?? Lxicon.chatSession);
				child.target = { sessionId: session.sessionId, threadId: chat.threadId };
				const selected = current?.threadId === chat.threadId;
				child.update(chat.title || localize('sessions.list.untitledChat', 'Untitled Chat'), selected,
					() => this.openRow(options => this.viewService.openSession(session.sessionId, chat.threadId, options)), chat.management);
				if (selected) { selectedNativeRow = child; }
				this.updateSessionPreview(child, chat, projectName);
				child.setContextMenu(anchor => this.showItemMenu({ kind: 'session', active: { session, threadId: chat.threadId } }, child, anchor));
				return child.domNode;
			});
			childrenByRow.set(item.domNode, [...children, ...(nestedDrafts.get(session.sessionId) ?? [])]);
			item.domNode.dataset.rowOrderId = session.sessionId;
			if (isPinned) pinned.push(item.domNode);
			else if (alert) attentionRows.push(item.domNode);
			else remaining.set(session.sessionId, item.domNode);
		}
		const projects = projectRows;
		let hasProjectConversations = projectRows.length > 0;
		const chatGroups: HTMLElement[] = [];
		for (const project of flat ? [] : this.projects) {
			const members = this.mode === 'code' ? project.sessionIds.flatMap(id => {
				const item = remaining.get(id);
				if (!item) return [];
				remaining.delete(id);
				return [item];
			}) : [];
			hasProjectConversations ||= members.length > 0;
			const drafts = projectDrafts.get(project.id) ?? [];
			if (!members.length && !drafts.length && this.search?.matches(project.name) === false) continue;
			const key = `project:${project.id}`;
			const destination = this.projectPreferences.isPinned(project.id) ? pinned : projects;
			if (this.mode === 'code') {
				const node = sectionFor(key, project.name, [...members, ...drafts], 'project', { project });
				this.sections.get(key)!.updateCodeProjectPreview(this.hoverService, project);
				node.dataset.projectId = project.id;
				destination.push(node);
			} else {
				const item = itemFor(key, 'project');
				item.domNode.dataset.projectId = project.id;
				item.update(project.name, false, () => { void this.commands.executeCommand('sessions.open.projects', project.id).catch(error => this.notifications.error(String(error))); });
				item.updateProjectAppearance(project);
				item.preview.update(this.hoverService, {
					kind: 'project', title: project.name,
					details: {
						description: project.description, conversationCount: project.sessionCount, updatedAt: project.updatedAtMs,
						descriptionSource: project.description === undefined ? {
							key: JSON.stringify([project.id, project.revision]),
							load: async token => (await raceCancellationError(this.projectService.read(project.id, 'chat'), token)).description,
						} : undefined,
					},
				});
				item.setContextMenu(anchor => this.showLocalProjectMenu(project.name, project, item, anchor));
				destination.push(item.domNode);
			}
		}
		const catalogIds = new Set(catalog.map(session => session.sessionId));
		for (const group of this.groups.groups) {
			const contributed = contributedGroups.get(`group:${group.sectionId}`);
			if (this.catalog ? !contributed : group.sessionIds.length && !group.sessionIds.some(id => catalogIds.has(id))) continue;
			if (group.kind === 'comparison' && !this.listModel.showComparisonGroups) {
				continue;
			}
			const members = [...contributed ?? []];
			for (const id of group.sessionIds) {
				const item = remaining.get(id);
				if (item) { members.push(item); remaining.delete(id); }
			}
			if (this.search?.hasQuery && !members.length && this.search?.matches(group.name) === false) continue;
			(this.mode === 'code' ? recent : chatGroups).push(sectionFor(`group:${group.sectionId}`, group.name, members, this.mode === 'code' ? 'subgroup' : 'section', {
				open: group.kind === 'comparison' ? () => {
					void this.commands.executeCommand(OPEN_SESSION_COMPARISON_COMMAND_ID, group.sectionId).catch(error => this.notifications.error(String(error)));
				} : undefined,
				group,
			}));
		}
		const orderedRecent = reorderChildren(recent, ids => this.sectionOrder.getOrder(this.mode, ids), 'sectionOrderId');
		if (!groupRecents) {
			orderedRecent.push(...remaining.values());
		} else {
			const ungrouped = contributedRecent;
			for (const session of catalog) {
				const row = remaining.get(session.sessionId);
				if (row) ungrouped.push([row, session]);
			}
			const repositoryCatalog = grouping === 'repository' ? new Map(this.sessionService.sessions.map(session => [session.sessionId, session])) : undefined;
			if (repositoryCatalog) void this.loadRepositoryGroups(ungrouped.flatMap(([, session]) => session ? [session] : []), repositoryCatalog);
			const buckets = new Map<string, { readonly label: string; readonly rows: HTMLElement[]; }>();
			for (const [row, session] of ungrouped) {
				const context = repositoryCatalog && session ? this.repositoryGroupingContext(session, repositoryCatalog) : session;
				const { id, label } = this.sessionBucket(context, grouping);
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
		const showEmpty = orderedRecent.length === 0 && pinned.length === 0 && attentionRows.length === 0 && chatGroups.length === 0 && !hasProjectConversations;
		const loading = this.sessionService.state === 'loading' || external?.loading;
		const busy = String(loading || this.projectsLoading);
		if (this.tree.element.getAttribute('aria-busy') !== busy) this.tree.element.setAttribute('aria-busy', busy);
		const emptyStatus = loading ? localize('sessions.list.loading', 'Loading sessions…') : this.sessionService.error
			?? (this.search?.hasQuery ? localize({ bundle: 'ash.sessions', key: 'sessions.list.searchEmpty' }, 'No matching sessions.') : undefined);
		if (showEmpty && emptyStatus && this.empty.textContent !== emptyStatus) this.empty.textContent = emptyStatus;
		const ordered: HTMLElement[] = [];
		let toolbarSection: HTMLElement | undefined;
		if (this.projectsOnly) {
			ordered.push(...projectRows);
		} else {
			if (pinned.length) ordered.push(sectionFor('pinned', localize('sessions.list.pinned', 'Pinned'), pinned));
			if (attentionRows.length) ordered.push(sectionFor(attentionSection, attentionLabel, attentionRows));
			if (!flat) {
				toolbarSection = sectionFor('projects', localize('projects.title', 'Projects'), projects);
				ordered.push(toolbarSection);
			}
			ordered.push(...reorderChildren(chatGroups, ids => this.sectionOrder.getOrder(this.mode, ids), 'sectionOrderId'));
			if (flat || orderedRecent.length || !this.search?.hasQuery && (pinned.length || hasProjectConversations)) {
				const label = !flat && this.mode === 'chat' && !this.catalog ? localize('sessions.list.chats', 'Chats') : localize('sessions.list.recents', 'Recents');
				const recents = sectionFor('recent', label, orderedRecent);
				ordered.push(recents);
				if (flat) toolbarSection = recents;
			}
			if (showEmpty && emptyStatus) ordered.push(this.empty);
		}
		const toolbar = this.listToolbar?.element;
		const toolbarSectionChanged = toolbar?.parentElement !== toolbarSection;
		if (toolbar && toolbarSection && toolbarSectionChanged) {
			// Keep the trigger when switching groups so the menu can return focus to it.
			toolbar.parentElement?.classList.remove('ash-sessions-list-section-with-actions');
			toolbarSection.classList.add('ash-sessions-list-section-with-actions');
			toolbarSection.append(toolbar);
		}
		const project = (element: HTMLElement, parent?: HTMLElement): ObjectTreeElement<HTMLElement> => {
			const key = element.dataset.section;
			const rowChildren = childrenByRow.get(element) ?? [];
			const projectSection = key === 'projects' || (flat && key === 'recent') || element.dataset.projectId !== undefined;
			const fork = this.catalogForks.get(element);
			const files = key === undefined ? undefined : this.catalogFileSources.get(key);
			const needsFiles = files?.load !== undefined && files.rows === undefined;
			const collapsible = !!fork || key !== undefined && (!projectSection || rowChildren.length > 0 || this.catalogProjects.has(key) || needsFiles);
			let collapsed: ObjectTreeElementCollapseState | undefined;
			if (fork) {
				const id = SessionsListTree.id(element);
				const previous = this.tree.model.getNode(id);
				const isCollapsed = previous?.collapsible ? previous.collapsed
					: this.storage.getBoolean(this.collapseKey(`fork:${id}`), StorageScope.PROFILE, fork.collapsedByDefault);
				collapsed = isCollapsed ? ObjectTreeElementCollapseState.Collapsed : ObjectTreeElementCollapseState.Expanded;
				// A retained tree row can rebuild its toolbar without changing the twistie state.
				collapseRenderers.get(element)?.renderCollapse(isCollapsed, true);
			} else if (key !== undefined && collapsible) {
				const saved = this.storage.getBoolean(this.collapseKey(key), StorageScope.PROFILE, element.dataset.catalogProject === 'true');
				collapsed = saved && !this.search?.hasQuery ? ObjectTreeElementCollapseState.Collapsed : ObjectTreeElementCollapseState.Expanded;
			}
			const parentProject = parent?.dataset.projectId;
			const projectId = parentProject ?? parent?.dataset.parentProjectId;
			if (projectId) element.dataset.parentProjectId = projectId;
			else delete element.dataset.parentProjectId;
			const groupDropTarget = parent?.dataset.groupDropTarget;
			if (key === undefined) {
				if (groupDropTarget) element.dataset.groupDropTarget = groupDropTarget;
				else delete element.dataset.groupDropTarget;
			}
			if (parent) {
				const { section, parentSection } = parent.dataset;
				element.dataset.parentSection = (parentProject === undefined ? section : undefined) ?? parentSection ?? '';
			} else delete element.dataset.parentSection;
			const children = fork && collapsed === ObjectTreeElementCollapseState.Expanded ? fork.load() : rowChildren.map(child => project(child, element));
			return { element, children, collapsible, collapsed };
		};
		const branches = ordered.map(element => project(element));
		// Keep filtered rows available so closing search can restore the original focus target.
		if (!this.search?.hasQuery) {
			for (const key of this.items.keys()) if (!present.has(key)) this.items.deleteAndDispose(key);
			for (const key of this.sections.keys()) if (!activeSections.has(key)) this.sections.deleteAndDispose(key);
		}
		this.selectedNativeRow = selectedNativeRow;
		this.tree.updateChildren(branches);
		if (toolbarSection && toolbarSectionChanged && focused && toolbar?.contains(focused)) {
			this.tree.reveal(SessionsListTree.id(toolbarSection));
		}
		for (const [key, request] of this.catalogFileLoads) {
			const files = this.catalogFileSources.get(key);
			if (!files?.load || files.key !== request.source) this.catalogFileLoads.deleteAndDispose(key);
		}
		if (this.catalog) this.catalogPaging.schedule();
		if (this.mode === 'code' || this.catalog) this.syncTreeSelection();
		if (focused?.isConnected && !focused.closest('[hidden]') && ownerDocument.activeElement !== focused) focused.focus({ preventScroll: true });
		else if (focusedRow && !focusedRow.isConnected && this.tree.model.has(SessionsListTree.id(focusedRow))) this.tree.focusRow(focusedRow, true);
		else if (focusedRow && !focusedRow.isConnected && ownerDocument.activeElement === ownerDocument.body) this.focus();
		else if (focusedRow?.dataset.section === attentionSection && !attentionRows.length) this.focus();
	}

	private syncTreeSelection(): void {
		const current = this.catalog ? this.tree.getVisibleElements().find(element => element.classList.contains('selected')) : this.selectedNativeRow?.domNode;
		this.tree.setSelection(current ? [SessionsListTree.id(current)] : []);
	}

}

/** Project an order into movable slots while retaining fixed siblings in place. */
function reorderChildren(children: readonly HTMLElement[], order: (ids: readonly string[]) => readonly string[], attribute: 'rowOrderId' | 'sectionOrderId'): HTMLElement[] {
	const movable = new Map<string, HTMLElement>();
	for (const child of children) {
		const id = child.dataset[attribute];
		if (id) movable.set(id, child);
	}
	if (movable.size < 2) return [...children];
	const ordered = order([...movable.keys()]).map(id => movable.get(id)!);
	let next = 0;
	return children.map(child => child.dataset[attribute] ? ordered[next++]! : child);
}

/** The section toolbar controls the whole conversation catalog. */
function createSessionsListToolbar(container: HTMLElement, disposables: DisposableStore, instantiation: IInstantiationService,
	contextMenus: IContextMenuService, contextKeys: IContextKeyService | undefined,
	menuId: MenuId, submenu: MenuId, getActions: (contributed: readonly IAction[]) => readonly IAction[],
	createProject: IAction | undefined): MenuWorkbenchToolBar {
	const toolbar = disposables.add(instantiation.createInstance(MenuWorkbenchToolBar, container, menuId, {
		ariaLabel: localize('sessions.list.headerActions', 'Sessions List Actions'),
		contextKeyService: contextKeys,
		// The popup reads list state even when the submenu has no registered commands.
		menuOptions: { preserveEmptySubmenus: true },
		actionViewItemProvider: (action, options) => {
			if (action === createProject) {
				return new CreateProjectActionViewItem(action, { ...options, iconOnly: true });
			}
			if (!(action instanceof SubmenuItemAction) || action.item.submenu !== submenu) {
				return undefined;
			}
			return new DropdownMenuActionViewItem(
				action,
				() => getActions(action.actions),
				{
					showContextMenu: delegate => contextMenus.showContextMenu({
						...delegate,
						getMenuClassName: () => 'ash-sessions-list-menu',
						submenuClassName: 'ash-sessions-list-menu',
						iconPlacement: 'trailing',
						getCheckedActionsRepresentation: item => item.id.startsWith('sessions.list.groupBy.') || item.id.startsWith('sessions.list.projectType.')
							|| item.id.startsWith('sessions.list.sort') ? 'radio' : 'checkbox',
					}),
				},
				{ ...options, iconOnly: true },
			);
		},
	} satisfies IMenuWorkbenchToolBarOptions));
	if (createProject) {
		toolbar.setTrailingActions([createProject]);
	}
	toolbar.element.classList.add('ash-sessions-list-more');
	return toolbar;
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
	readonly button: HTMLButtonElement;
	readonly preview: SessionListPreview;
	get title(): string { return this.row.title; }
	private readonly actions: WorkbenchToolBar;
	private readonly moreAction: IAction;
	private readonly row: SessionListRowRenderer;
	private readonly pullRequest: HTMLSpanElement;
	private readonly statusAnnouncement: HTMLSpanElement;
	private managementDescription: string | undefined;
	private pullRequestDescription = '';
	private pullRequestIconKey: string | undefined;
	private open: () => void = () => { };
	private readonly clickListener;
	private readonly contextListeners;
	private contextMenu: ((anchor: ContextMenuAnchor) => void) | undefined;
	private catalogRow: SessionsCatalogRow | undefined;
	private toggleForks: (() => void) | undefined;
	private projectIcon: HTMLSpanElement | undefined;

	describe(children: readonly ISessionsListTreeNode[]): ISessionsListTreeNode {
		const id = this.domNode.dataset.item!;
		const kind = id.startsWith('session:') ? 'session' : id.startsWith('chat:') || this.domNode.classList.contains('ash-chat-navigation-row')
			? 'chat' : this.kind === 'file' ? 'file' : id.startsWith('project:') ? 'project' : 'draft';
		return {
			id, kind, label: this.row.title, ...this.target,
			...(children.length ? { children } : {})
		};
	}

	constructor(ownerDocument: Document, contextMenus: IContextMenuService, private readonly statusIcons: typeof managementIcons,
		private readonly kind: 'conversation' | 'draft' | 'project' | 'file', icon: ThemeIcon | undefined, readonly leadingIcon: SessionLeadingIcon | undefined,
		private readonly didPinCatalogRow: (item: SessionListItem, id: string) => void,
	) {
		super();
		this.row = new SessionListRowRenderer(ownerDocument, leadingIcon?.element);
		this.domNode = this.row.element;
		this.button = this.row.button;
		this.preview = new SessionListPreview(this.button, this.domNode);
		this.actions = new WorkbenchToolBar(this.domNode, contextMenus, {
			ariaLabel: kind === 'file' ? localize('sessions.list.projectFileActions', 'File actions') : localize('sessions.list.actions', 'Chat actions'),
		});
		this.moreAction = rowMoreAction(() => this.contextMenu?.(this.actions.element), kind === 'project');
		if (kind === 'project') this.domNode.classList.add('ash-sessions-list-project-row');
		this.actions.element.classList.add('ash-sessions-list-actions');
		this.actions.element.hidden = true;
		this.row.observeActions(this.actions.element);
		this.row.setCollapseRenderer((collapsed, collapsible) => {
			if (!this.toggleForks) return;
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
		this.clickListener = addDisposableListener(this.button, 'click', () => this.open());
		const showMenu = (event: MouseEvent | KeyboardEvent): void => {
			if (!this.contextMenu) return;
			event.preventDefault(); event.stopPropagation();
			if (event.type === 'contextmenu') {
				const { clientX: x, clientY: y } = event as MouseEvent;
				this.contextMenu({ x, y, targetWindow: getWindow(this.domNode) });
			} else {
				const more = this.moreButton;
				this.contextMenu(more && event.target === more ? more : this.button);
			}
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

	setContextMenu(menu: ((anchor: ContextMenuAnchor) => void) | undefined): void {
		this.contextMenu = menu;
		if (!menu) {
			this.actions.element.hidden = true;
			return;
		}
		if (!this.moreButton) this.actions.setActions([this.moreAction]);
		const more = this.moreButton;
		if (more) {
			setAriaAttribute(more, 'haspopup', 'menu');
			setAriaAttribute(more, 'expanded', isContextMenuTriggerExpanded(this.domNode, more));
		}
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

	getMenuTrigger(anchor: ContextMenuAnchor): HTMLButtonElement | undefined {
		if (anchor === this.button) return this.button;
		const more = this.moreButton;
		return more && (anchor === more || anchor === this.actions.element) ? more : undefined;
	}

	setDisabled(disabled: boolean, actionsDisabled: boolean): void {
		if (this.button.disabled !== disabled) this.button.disabled = disabled;
		const disableActions = disabled || actionsDisabled;
		for (const button of this.domNode.querySelectorAll('button')) {
			if (button !== this.button && button.disabled !== disableActions) button.disabled = disableActions;
		}
	}

	updateCatalogRow(entry: SessionsCatalogRow, selected: boolean, open: () => void, openForkSource: (() => void) | undefined, toggleForks?: () => void, reference = false): void {
		const previous = this.catalogRow;
		const hadForks = !!this.toggleForks;
		this.catalogRow = entry;
		this.toggleForks = toggleForks;
		this.updateRow(entry.title, selected, open, entry.status?.label);
		if (!previous) {
			this.domNode.classList.add('ash-chat-navigation-row');
			this.button.classList.add('ash-chat-navigation-item');
		}
		const icon = entry.iconId && getRegisteredIcon(entry.iconId, this.domNode.ownerDocument);
		this.leadingIcon?.setRestingIcon(entry.forkSource ? Lxicon.fork : icon || entry.defaultIcon);
		this.leadingIcon?.setNavigationAction(entry.forkSource && localize('sessions.list.forkSource', 'Forked from: {0}', entry.forkSource.title), openForkSource);
		this.leadingIcon?.setStatus(entry.status);
		if (!previous || hadForks !== !!toggleForks || !!previous.setPinned !== !!entry.setPinned || previous.pinned !== entry.pinned) {
			const actions: IAction[] = [];
			if (toggleForks) {
				const label = localize('sessions.list.forkTree', 'Conversation branches');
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

	updateProjectAppearance(project: ProjectSummary): void {
		const icon = (project.icon && getRegisteredIcon(project.icon, this.button.ownerDocument)) || Lxicon.projects;
		if (this.projectIcon?.dataset.ashIconId !== icon.id) {
			this.projectIcon?.remove();
			this.projectIcon = appendIcon(icon, this.button);
			this.button.prepend(this.projectIcon);
		}
		this.projectIcon!.style.color = project.color ? `var(${colorCssVariable(project.color)})` : '';
	}

	update(title: string, selected: boolean, open: () => void, management?: SessionManagementInfo): void {
		const state = sessionManagementLabel(management);
		this.updateRow(title, selected, open, [state, management?.activity?.text, management?.summary].filter(Boolean).join('. '));
		const icon = management && this.statusIcons[management.status];
		this.leadingIcon?.setStatus(state && icon ? {
			label: state, kind: management?.status === 'working' ? 'inProgress' : 'static', icon,
		} : undefined);
		if (this.statusAnnouncement.textContent !== (state ?? '')) this.statusAnnouncement.textContent = state ?? '';
	}

	private updateRow(title: string, selected: boolean, open: () => void, description: string | undefined): void {
		const extension = this.kind === 'file' ? extname(title) : '';
		const label = extension && title.endsWith(extension) ? title.slice(0, -extension.length) : title;
		this.row.setTitle(title, label);
		this.leadingIcon?.setTitle(title);
		this.managementDescription = description;
		this.updateDescription();
		this.setSelected(selected);
		this.open = open;
	}

	setSelected(selected: boolean): void {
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
		if (!this.preview.registered) {
			const title = parts.join('\n');
			if (this.button.title !== title) this.button.title = title;
		}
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

class SessionListRowRenderer extends Disposable {
	readonly element: HTMLElement;
	readonly button: HTMLButtonElement;
	private readonly label: SessionListTitle;
	private fullTitle = '';

	constructor(document: Document, leading?: HTMLElement) {
		super();
		this.element = h(document, 'div', { className: 'ash-sessions-list-row' });
		this.button = h(document, 'button', { className: 'ash-sessions-list-item', attributes: { type: 'button' } });
		this.label = this._register(new SessionListTitle(document, 'ash-sessions-list-label', 'fade'));
		this.button.append(this.label.element);
		if (leading) {
			this.element.classList.add('has-leading-icon');
			this.element.append(leading);
		}
		this.element.append(this.button);
		// The tree owns navigation between rows. Embedded controls own activation within a row.
		this._register(addDisposableListener(this.element, 'click', event => event.stopPropagation()));
		this._register(addDisposableListener(this.element, 'keydown', event => {
			if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
		}));
		this._register(toDisposable(() => this.element.remove()));
	}

	get title(): string {
		return this.fullTitle;
	}

	setTitle(title: string, label: string): void {
		this.fullTitle = title;
		this.label.setTitle(label);
	}

	observeActions(actions: HTMLElement): void {
		this.label.observeActions(actions);
	}

	setCollapseRenderer(renderCollapse: (collapsed: boolean, collapsible: boolean) => void): void {
		collapseRenderers.set(this.element, { renderCollapse });
	}
}

/** Shared tree renderer for the retained controls supplied by each session sidebar. */
class SessionsListTree extends WorkbenchObjectTree<HTMLElement> {
	private readonly dragAndDrop: SessionsListDragAndDrop | undefined;
	private readonly rowMetadata = new WeakMap<HTMLElement, { readonly label: string; readonly draggable: boolean; }>();

	constructor(container: HTMLElement, title: string, configurationService: IConfigurationService, highlightRows: boolean, scrolling: 'external' | 'managed', dragOptions?: SessionsListDragOptions) {
		const dnd = dragOptions && new SessionsListDragAndDrop(container.ownerDocument, dragOptions);
		super(container, {
			configurationService,
			ariaLabel: title,
			styles: highlightRows ? {
				...defaultListStyles,
				listHoverBackground: 'var(--ash-sessions-sidebar-hover-background)',
				listActiveSelectionBackground: 'var(--ash-sessions-selectionBackground)',
				listInactiveSelectionBackground: 'var(--ash-sessions-selectionBackground)',
				listActiveSelectionForeground: 'var(--ash-foreground)',
			} : {
				...defaultListStyles,
				listHoverBackground: 'transparent',
				listActiveSelectionBackground: 'transparent',
				listInactiveSelectionBackground: 'transparent',
			},
			accessibilityProvider: {
				getAriaLabel: SessionsListTree.getRowLabel,
			},
			scrolling,
			dnd,
			expandOnDoubleClick: false,
			indent: 0,
			defaultIndent: 0,
			indentGuides: 'always',
			twistieAdditionalCssClass: () => 'ash-tree-twistie-hidden',
			modelOptions: { identityProvider: { getId: SessionsListTree.id } },
			reuseRows: true,
			renderElement: element => element,
			rowClassName: element => collapseRenderers.get(element)?.rowClassName,
			renderTwistie: (element, state) => {
				collapseRenderers.get(element)?.renderCollapse(!state.expanded, state.collapsible);
			},
		});
		this.dragAndDrop = dnd;
		if (dnd) this._register(dnd);
		this.element.classList.add('ash-sessions-list-tree');
		this.element.tabIndex = -1;
		// The shared tree owns the indent outside the retained conversation button.
		this._register(this.onPointer(({ element, browserEvent }) => {
			const target = browserEvent.target;
			if (browserEvent.button === 0 && isHTMLElement(target) && target.classList.contains('ash-tree-row')
				&& element.dataset.parentProjectId && !element.classList.contains('ash-sessions-list-project-row')) {
				element.querySelector<HTMLButtonElement>('.ash-sessions-list-item')?.click();
			}
		}));
		this._register(addDisposableListener(this.element, 'keydown', event => {
			const source = event.target;
			if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !isHTMLElement(source)) return;
			const forward = event.key === 'ArrowRight';
			// Chromium sends accessibility expand/collapse to the requested row independently of keyboard focus.
			if (source.matches('[role="treeitem"]') && source.dataset.treeId) {
				const section = this.model.getNode(source.dataset.treeId);
				if (!section?.collapsible || section.element.dataset.section === undefined || !source.contains(section.element)) return;
				event.preventDefault();
				event.stopPropagation();
				this.setRowCollapsed(section.id, !forward);
				return;
			}
			// Keyboard navigation moves real focus between the nested row buttons.
			if (!source.matches('.ash-sessions-list-item, .ash-sessions-list-section-toggle')) return;
			const row = source.closest<HTMLElement>('[data-item], [data-section]');
			const node = row && this.model.getNode(SessionsListTree.id(row));
			if (!node) return;
			const toggle = node.collapsible && node.collapsed === forward;
			const target = forward ? node.children[0]?.element : this.model.getParent(node.id)?.element;
			if (!toggle && !target) return;
			event.preventDefault();
			event.stopPropagation();
			if (toggle) this.setRowCollapsed(node.id, !forward);
			else if (target) this.focusRow(target);
		}, true));
	}

	static id(element: HTMLElement): string {
		return element.dataset.section === undefined ? element.dataset.item ?? element.className : `section:${element.dataset.section}`;
	}

	private static getRowLabel(element: HTMLElement): string {
		const title = element.querySelector('h3, .ash-sessions-list-item');
		return title?.getAttribute('aria-label') ?? title?.textContent ?? element.textContent ?? '';
	}

	updateChildren(branches: readonly ObjectTreeElement<HTMLElement>[]): void {
		// The retained controls own their presentation. Reconcile the tree only for
		// structural changes and update the accessible labels of affected rows.
		let changed = false;
		const updatedLabels: string[] = [];
		const compare = (children: readonly ObjectTreeElement<HTMLElement>[], nodes: readonly ObjectTreeNode<HTMLElement>[]): void => {
			if (children.length !== nodes.length) changed = true;
			for (const [index, branch] of children.entries()) {
				const { element } = branch;
				const node = nodes[index];
				if (node?.element !== element || node.collapsible !== branch.collapsible
					|| node.collapsible && node.collapsed !== (branch.collapsed === ObjectTreeElementCollapseState.Collapsed)) {
					changed = true;
				}
				const label = SessionsListTree.getRowLabel(element);
				const draggable = this.dragAndDrop?.getDragURI(element) !== undefined;
				const previous = this.rowMetadata.get(element);
				if (previous?.label !== label || previous.draggable !== draggable) {
					if (previous?.draggable !== draggable) changed = true;
					else if (node) updatedLabels.push(node.id);
					this.rowMetadata.set(element, { label, draggable });
				}
				compare(branch.children ?? [], node?.children ?? []);
			}
		};
		compare(branches, this.model.rootNodes);
		if (changed) this.setChildren(branches);
		else for (const id of updatedLabels) this.rerender(id);
	}

	setSectionCollapsed(key: string, collapsed?: boolean): void {
		this.setRowCollapsed(`section:${key}`, collapsed);
	}

	setRowCollapsed(id: string, collapsed?: boolean): void {
		const current = this.isCollapsed(id);
		if (current === undefined || current === collapsed) return;
		if (collapsed ?? !current) {
			const active = this.element.ownerDocument.activeElement;
			const row = this.model.getElement(id);
			this.collapse(id);
			if (active && !active.isConnected && row) this.focusRow(row, true);
		} else {
			this.expand(id);
		}
	}

	focusRow(row: HTMLElement, preventScroll = false): void {
		let node = this.model.getNode(SessionsListTree.id(row));
		while (node && !node.element.isConnected) node = this.model.getParent(node.id);
		const target = node?.element ?? (row.isConnected ? row : this.getVisibleElements().find(element => element.dataset.section === row.dataset.parentSection));
		target?.querySelector<HTMLButtonElement>('.ash-sessions-list-item, .ash-sessions-list-section-toggle')?.focus({ preventScroll });
	}
}

const collapseRenderers = new WeakMap<HTMLElement, {
	readonly rowClassName?: string;
	renderCollapse(collapsed: boolean, collapsible: boolean): void;
}>();
