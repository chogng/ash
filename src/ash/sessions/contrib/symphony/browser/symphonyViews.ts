import {
	defaultButtonStyles,
	defaultInputBoxStyles,
	defaultSelectBoxStyles,
} from '../../../../platform/theme/browser/defaultStyles.js';
import type { ContextMenuAnchor, IContextMenuDelegate } from '../../../../base/browser/contextmenu.js';
import { addDisposableListener, getWindow, h, type IDimension } from '../../../../base/browser/dom.js';
import type { ActionViewItemProvider } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { ButtonActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { ScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import type { IAction } from '../../../../base/common/actions.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, derived, observableValue } from '../../../../base/common/observable.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { localize } from '../../../../nls.js';
import { AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { createActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../platform/actions/browser/toolbar.js';
import { SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IHoverService } from '../../../../platform/hover/browser/hoverService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import type { SymphonyConversation, SymphonyControl, SymphonyProjectDetails, SymphonyStatus, SymphonyWorkflow } from '../../../../platform/symphony/common/symphonyService.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { ViewPane, type IViewPaneOptions } from '../../../../workbench/browser/parts/views/viewPane.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { IGitHubService } from '../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { getPullRequestLabel, type IResolvedSessionPullRequest } from '../../../../workbench/contrib/sessions/browser/github/pullRequestIconStatus.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { selectionFromWorkspace } from '../../../../workbench/services/sessions/common/workspaceSelection.js';
import { ITeamsManagementService } from '../../../../workbench/services/teams/common/teamsManagement.js';
import { Menus } from '../../../browser/menus.js';
import { SidebarTree } from '../../../browser/parts/sidebar/sidebarTree.js';
import { SymphonyDialogs } from './symphonyDialogs.js';
import { SymphonyEmptyView, symphonyWelcomeHelp } from './symphonyEmptyView.js';
import { InSymphonyContext, SymphonyCanCreateProjectContext, SymphonyProjectCommands, SymphonyProjectPinnedContext, SymphonyProjectSortContext } from './symphonyProjectCommands.js';
import { configurableWorkflows, ISymphonyService, issueColumn, pathName, projectIssues, pullSources, sourceName, type SymphonyBoardColumn, type SymphonyProject } from './symphonyService.js';
import './symphony.css';

class SymphonyProjectActionViewItem extends ButtonActionViewItem {
	constructor(action: IAction, options: ActionViewItemOptions, private readonly popup: 'dialog' | 'menu') { super(action, options); }

	override render(container: HTMLElement): void {
		super.render(container);
		this.trigger.setAttribute('aria-haspopup', this.popup);
		if (this.popup === 'menu') this.trigger.setAttribute('aria-expanded', 'false');
	}

	get trigger(): HTMLElement { return this.button.element; }
}

function projectActionViewItemProvider(menus: IContextMenuService): ActionViewItemProvider {
	return (action, options) => {
		const iconOptions = { ...options, iconOnly: true };
		return action instanceof SubmenuItemAction
			? new DropdownMenuActionViewItem(action, () => action.actions, menus,
				{ ...iconOptions, menuWidth: 'content' }, () => ({ anchorAlignment: AnchorAlignment.Right }))
			: createActionViewItem(action, menus, iconOptions);
	};
}

function createSymphonyProjectMenu(context: IContextKeyService, menus: IContextMenuService, symphony: ISymphonyService) {
	const pinned = SymphonyProjectPinnedContext.bindTo(context);
	return (project: SymphonyProject, anchor: ContextMenuAnchor, menuTarget?: IContextMenuDelegate['menuTarget']): void => {
		pinned.set(symphony.sidebarPreferences.get().pinned.includes(project.id));
		menus.showContextMenu({
			menuId: Menus.SymphonyProjectContext, contextKeyService: context, menuActionOptions: { arg: project.id },
			getAnchor: () => anchor, menuTarget, autoSelectFirstItem: true, menuWidth: 'content',
		});
	};
}

interface ProjectNavigationItem {
	readonly id: string;
	readonly label: string;
	readonly directory?: string;
	readonly pinned?: boolean;
}

export class SymphonyProjectsView extends ViewPane {
	private readonly tree: SidebarTree<ProjectNavigationItem>;
	private readonly context: IContextKeyService;
	private sortAction: SymphonyProjectActionViewItem | undefined;

	constructor(parent: HTMLElement, options: IViewPaneOptions,
		@ISymphonyService symphony: ISymphonyService,
		@IConfigurationService configuration: IConfigurationService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IContextMenuService private readonly contextMenus: IContextMenuService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super(parent, options);
		const container = this.contentElement;
		const context = this.context = this._register(contextKeys.createScoped(container));
		context.createKey('sessionsSymphonyFocused', true);
		const canCreate = SymphonyCanCreateProjectContext.bindTo(context);
		const sortOrder = SymphonyProjectSortContext.bindTo(context);
		const showProjectMenu = createSymphonyProjectMenu(context, contextMenus, symphony);
		const document = container.ownerDocument;
		const label = localize('symphony.projects', 'Projects');
		const navigation = h(document, 'nav', { className: 'ash-sessions-sidebar-links ash-symphony-project-navigation', attributes: { 'aria-label': label } });
		container.append(navigation);
		const projectsGroupId = 'projects';
		const projectList = derived(reader => symphony.state.read(reader).projects);
		const hasUnpinnedProjects = derived(reader => {
			const { pinned } = symphony.sidebarPreferences.read(reader);
			return projectList.read(reader).some(project => !pinned.includes(project.id));
		});
		// Give the retained header a new identity when its expand control changes.
		const projectsGroup = derived(reader => ({ id: projectsGroupId, label, collapsible: hasUnpinnedProjects.read(reader) }));
		const pinnedGroup = { id: 'pinned', label: localize('symphony.pinnedProjects', 'Pinned') };
		const isGroup = (item: ProjectNavigationItem) => item.id === projectsGroupId || item === pinnedGroup;
		const actionViewItemProvider = projectActionViewItemProvider(contextMenus);
		const projectToolbars = this._register(new DisposableMap<string, DisposableStore & { readonly toolbar: MenuWorkbenchToolBar; }>());
		const getProjectToolbar = (item: ProjectNavigationItem): HTMLElement => {
			const existing = projectToolbars.get(item.id);
			if (existing) return existing.toolbar.element;
			const resources = new DisposableStore();
			const host = h(document, 'div');
			const rowContext = resources.add(context.createScoped(host));
			const pinned = SymphonyProjectPinnedContext.bindTo(rowContext);
			resources.add(autorun(reader => {
				pinned.set(symphony.sidebarPreferences.read(reader).pinned.includes(item.id));
			}));
			const toolbar = resources.add(instantiation.createInstance(MenuWorkbenchToolBar, host, Menus.SymphonyProjectRowToolbar, {
				ariaLabel: localize('symphony.projectActions', 'Project actions'),
				contextKeyService: rowContext,
				menuOptions: { arg: item.id },
				actionViewItemProvider,
			} satisfies IMenuWorkbenchToolBarOptions));
			// The tree provides one Tab stop for its rows. Tab reaches the focused row's actions.
			toolbar.setFocusable(false);
			// Let pointer activation focus the trigger so dismissing the menu returns focus to it.
			resources.add(addDisposableListener(toolbar.element, 'mousedown', event => event.stopPropagation()));
			resources.add(addDisposableListener(toolbar.element, 'click', event => event.stopPropagation()));
			resources.add(addDisposableListener(toolbar.element, 'keydown', event => {
				if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
				if (event.key === 'Tab' && event.shiftKey) {
					event.preventDefault();
					tree.domFocus();
				}
			}));
			resources.add(toolbar.actionRunner.onDidRun(({ action, error }) => {
				if (error || (action.id !== SymphonyProjectCommands.pin && action.id !== SymphonyProjectCommands.unpin)) return;
				// Pinning moves the row between groups and can detach the focused action.
				this.revealProject(item.id);
				tree.domFocus();
			}));
			projectToolbars.set(item.id, Object.assign(resources, { toolbar }));
			return toolbar.element;
		};
		const toolbar = this._register(instantiation.createInstance(MenuWorkbenchToolBar, h(document, 'div'), Menus.SymphonyProjectsToolbar, {
			ariaLabel: localize('symphony.projectActions', 'Project actions'),
			contextKeyService: context,
			tabNavigation: 'each-action',
			actionViewItemProvider: (action, options) => {
				const iconOptions = { ...options, iconOnly: true };
				if (action.id === SymphonyProjectCommands.create) return new SymphonyProjectActionViewItem(action, iconOptions, 'dialog');
				if (action.id === SymphonyProjectCommands.sort) return this.sortAction = new SymphonyProjectActionViewItem(action, iconOptions, 'menu');
				return undefined;
			},
		} satisfies IMenuWorkbenchToolBarOptions));
		this._register(addDisposableListener(toolbar.element, 'click', event => event.stopPropagation()));
		this._register(addDisposableListener(toolbar.element, 'keydown', event => {
			if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Enter', ' '].includes(event.key)) event.stopPropagation();
		}));
		this._register(autorun(reader => { canCreate.set(symphony.state.read(reader).canCreateProject); }));
		this._register(autorun(reader => { sortOrder.set(symphony.sidebarPreferences.read(reader).sortOrder); }));
		const tree = this.tree = this._register(new SidebarTree<ProjectNavigationItem>(navigation, {
			configurationService: configuration,
			ariaLabel: label,
			getId: item => item.id,
			equalElements: (left, right) => left.label === right.label && left.directory === right.directory && left.pinned === right.pinned,
			getLabel: item => item.label,
			getTooltip: item => item.directory,
			getRowKind: item => isGroup(item) ? 'group' : undefined,
			getGroupToolbar: item => item.id === projectsGroupId ? toolbar.element : undefined,
			getItemToolbar: getProjectToolbar,
			getIcon: item => item.pinned ? undefined : Lxicon.folder,
			getAction: item => isGroup(item) ? undefined : () => symphony.selectProject(item.id),
		}));
		this._register(addDisposableListener(tree.element, 'keydown', event => {
			if (event.target !== tree.element || event.key !== 'Tab' || event.shiftKey) return;
			const item = tree.focus;
			const toolbar = item && projectToolbars.get(item.id)?.toolbar;
			if (toolbar && toolbar.element.isConnected && !toolbar.element.hidden) {
				event.preventDefault();
				toolbar.focus(0);
			}
		}));
		this._register(tree.onContextMenu(({ element, anchor, browserEvent }) => {
			if (!element || !context.contextMatchesRules(InSymphonyContext)) return;
			const project = symphony.state.get().projects.find(project => project.id === element.id);
			if (!project && element.id !== projectsGroupId) return;
			browserEvent.preventDefault();
			browserEvent.stopPropagation();
			const row = document.getElementById(tree.element.getAttribute('aria-activedescendant') ?? '');
			const target = row ? { element: row } : undefined;
			if (project) showProjectMenu(project, anchor, target);
			else contextMenus.showContextMenu({
				menuId: Menus.SymphonyProjectsToolbar, contextKeyService: context,
				getAnchor: () => anchor, menuTarget: target, autoSelectFirstItem: true, menuWidth: 'content',
			});
		}));
		this._register(addDisposableListener(container, 'focusin', event => {
			if (!container.contains(event.relatedTarget as Node) && configuration.getValue<boolean>(AccessibilityVerbositySettingId.Symphony)) status(localize('symphony.helpHint', 'Press Alt+F1 for Symphony keyboard help.'));
		}));
		this._register(autorun(reader => {
			const { pinned: pinnedIds, sortOrder } = symphony.sidebarPreferences.read(reader);
			const time = (project: SymphonyProject): number => sortOrder === 'updated' ? project.projectRecord.updatedAtMs ?? 0
				: sortOrder === 'created' ? project.projectRecord.createdAtMs ?? 0 : 0;
			const projects = [...projectList.read(reader)]
				.sort((left, right) => time(right) - time(left) || left.projectRecord.name.localeCompare(right.projectRecord.name) || left.id.localeCompare(right.id))
				.map(project => ({
					element: {
						id: project.id, label: project.projectRecord.name, directory: project.directory,
						pinned: pinnedIds.includes(project.id),
					}
				}));
			const pinned = projects.filter(({ element }) => element.pinned);
			const group = projectsGroup.read(reader);
			tree.updateRows([
				...(pinned.length ? [{ element: pinnedGroup, children: pinned }] : []),
				{ element: group, collapsible: group.collapsible, children: projects.filter(({ element }) => !element.pinned) },
			]);
			const ids = new Set(projects.map(({ element }) => element.id));
			for (const id of projectToolbars.keys()) {
				if (!ids.has(id)) projectToolbars.deleteAndDispose(id);
			}
		}));
		const selectedProject = derived(reader => symphony.state.read(reader).project?.id);
		this._register(autorun(reader => {
			const current = selectedProject.read(reader);
			tree.setCurrent(current);
			if (current) tree.setFocus(current);
		}));
		const watching = this._register(new MutableDisposable());
		this._register(this.onDidChangeBodyVisibility(visible => { watching.value = visible ? symphony.watch() : undefined; }));
		if (this.isBodyVisible()) { watching.value = symphony.watch(); }
	}
	public showSortMenu(): void {
		const trigger = this.sortAction?.trigger;
		if (!trigger?.isConnected) return;
		if (trigger.getAttribute('aria-expanded') === 'true') { this.contextMenus.hideContextMenu(); return; }
		trigger.focus();
		this.contextMenus.showContextMenu({
			menuId: Menus.SymphonyProjectSort, contextKeyService: this.context,
			getAnchor: () => trigger, menuTarget: { element: trigger, getExpandedTrigger: () => trigger },
			autoSelectFirstItem: true, anchorAlignment: AnchorAlignment.Right, menuWidth: 'content',
			iconPlacement: 'trailing', getCheckedActionsRepresentation: () => 'radio',
		});
	}

	public revealProject(id: string): void {
		if (this.tree.isCollapsed(id) === undefined) return;
		this.tree.expandTo(id);
		this.tree.setFocus(id);
	}

	public override focus(): void { this.tree.domFocus(); }
}

function projectsUnavailableMessage(): string {
	return localize('symphony.projectsUnavailable', 'Symphony projects are unavailable on this connection.');
}

const noIssuesLabel = localize('symphony.noIssues', 'No issues yet');
const pullIssuesLabel = localize('symphony.pullIssues', 'Pull issues');
const pullingIssuesLabel = localize('symphony.pullingIssues', 'Pulling issues…');

export class SymphonyMonitorEditor extends EditorPane {
	public readonly id = 'sessions.editor.symphony';
	public readonly showEditorTab = false;
	private domNode!: HTMLElement;
	private readonly dialogs: SymphonyDialogs;
	private readonly welcome = this._register(new MutableDisposable<SymphonyEmptyView>());
	private readonly watching = this._register(new MutableDisposable());
	private readonly pullRequestWatch = this._register(new MutableDisposable());
	private readonly inputActive = observableValue(this, false);
	private readonly visible = observableValue(this, false);
	constructor(@ISymphonyService private readonly symphony: ISymphonyService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@ICommandService private readonly commands: ICommandService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@ISessionsService private readonly sessions: ISessionsService,
		@ITeamsManagementService private readonly teams: ITeamsManagementService,
		@ISessionsManagementService private readonly sessionCatalog: ISessionsManagementService,
		@IGitHubService private readonly github: IGitHubService,
		@IEditorService private readonly editors: IEditorService,
		@IOpenerService private readonly opener: IOpenerService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@INotificationService private readonly notifications: INotificationService,
		@IDialogService private readonly confirmations: IDialogService,
		@ILayoutService private readonly layoutService: ILayoutService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IHoverService private readonly hoverService: IHoverService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IThemeService theme: IThemeService, @IStorageService storage: IStorageService,
	) {
		super('sessions.editor.symphony', theme, storage);
		this.dialogs = this._register(instantiation.createInstance(SymphonyDialogs));
	}

	public showCreateProject(create: (id: string, details: SymphonyProjectDetails) => Promise<boolean>): Promise<boolean> {
		return this.dialogs.newProject(this.projectDialogHost(), create);
	}

	public async runProjectAction(id: string, action: 'edit' | 'remove'): Promise<void> {
		const catalog = this.symphony.projectCatalog;
		const project = this.symphony.state.get().projects.find(project => project.id === id)?.projectRecord;
		if (!project || !catalog) return;
		switch (action) {
			case 'edit': {
				const record = await catalog.read(project.id);
				if (this.visible.get() && !record.archived) await this.dialogs.editProject(this.projectDialogHost(), record);
				break;
			}
			case 'remove': {
				const answer = await this.confirmations.confirm({
					message: localize('symphony.removeProjectConfirm', 'Remove project "{0}"?', project.name),
					detail: localize('symphony.removeProjectDetail', 'You can restore this project from Archived in Settings.'),
					primaryButton: localize('symphony.removeProjectButton', 'Remove project'), destructive: true,
				});
				if (answer.confirmed && this.visible.get() && await this.symphony.archiveProject(project) && this.visible.get()) {
					if (this.domNode.ownerDocument.activeElement === this.domNode.ownerDocument.body) this.domNode.focus();
				}
				break;
			}
		}
	}

	private projectDialogHost(): HTMLElement { return this.layoutService.getContainer(getWindow(this.domNode)); }

	public override create(parent: HTMLElement): void {
		const document = parent.ownerDocument;
		this.domNode = h(document, 'section', { className: 'ash-symphony-monitor', attributes: { 'aria-label': localize('symphony.title', 'Symphony') }, properties: { tabIndex: 0 } });
		parent.append(this.domNode); super.create(this.domNode);
		const context = this._register(this.contextKeys.createScoped(this.domNode));
		context.createKey('sessionsSymphonyFocused', true);
		this._register(addDisposableListener(this.domNode, 'focusin', event => {
			if (!this.domNode.contains(event.relatedTarget as Node) && this.configuration.getValue<boolean>(AccessibilityVerbositySettingId.Symphony)) {
				status(localize('symphony.helpHint', 'Press Alt+F1 for Symphony keyboard help.'));
			}
		}));
		const header = h(document, 'header', { className: 'ash-symphony-board-header' });
		const projectHeading = h(document, 'div', { className: 'ash-symphony-project-heading' });
		appendIcon(Lxicon.kanban, projectHeading);
		const title = h(document, 'h1', { attributes: { 'aria-live': 'polite' } });
		this._register(this.hoverService.setupDelayedHover(title, () => {
			const project = this.symphony.state.get().project;
			return { content: [project?.projectRecord.name, project?.directory].filter(Boolean).join('\n') };
		}));
		const toolbar = h(document, 'div', { className: 'ash-symphony-board-toolbar' });
		projectHeading.append(h(document, 'div', { className: 'ash-symphony-project-title' }, title));
		header.append(projectHeading, toolbar);
		this.domNode.append(header);
		const filter = this._register(new InputBox(toolbar, {
			inputBoxStyles: defaultInputBoxStyles, placeholder: localize('symphony.filterIssues', 'Filter issues'),
			ariaLabel: localize('symphony.filterIssues', 'Filter issues'), type: 'search', presentation: 'search', leadingIcon: Lxicon.search,
		}));
		const query = observableValue(this, '');
		this._register(filter.onDidChange(value => query.set(value.trim().toLocaleLowerCase())));
		const source = this._register(new SelectBox(toolbar, {
			ariaLabel: localize('symphony.issueSource', 'Issue source'), presentation: 'field', options: [
				{ value: 'all', label: localize('symphony.allSources', 'All sources') },
				{ value: 'local', label: localize('symphony.localSource', 'Local') },
				{ value: 'github', label: 'GitHub' },
			],
		}, defaultSelectBoxStyles));
		const selectedSource = observableValue(this, 'all');
		this._register(source.onDidSelect(({ value }) => selectedSource.set(value)));
		const clearFilters = () => {
			source.value = 'all';
			selectedSource.set('all');
			filter.value = '';
		};
		const dialogs = this.dialogs;
		const host = () => this.projectDialogHost();
		const defaultDirectory = () => {
			const workspace = selectionFromWorkspace(this.workspace.getWorkspace());
			return workspace.type === 'local' ? workspace.root : '';
		};
		const createIssue = async (): Promise<void> => {
			const project = this.symphony.state.get().project;
			if (project && await dialogs.newIssue(host(), project.projectRecord, defaultDirectory()) && this.visible.get()) {
				clearFilters();
				board.focusCard(this.symphony.state.get().selected);
			}
		};
		const projectActionsLabel = localize('symphony.projectActions', 'Project actions');
		const projectActions = this._register(this.instantiation.createInstance(MenuWorkbenchToolBar, projectHeading, Menus.SymphonyProjectHeaderToolbar, {
			ariaLabel: projectActionsLabel,
			contextKeyService: context,
			menuOptions: { shouldForwardArgs: true },
			actionViewItemProvider: projectActionViewItemProvider(this.menus),
		} satisfies IMenuWorkbenchToolBarOptions));
		const pinned = SymphonyProjectPinnedContext.bindTo(context);
		const projectId = derived(reader => this.symphony.state.read(reader).project?.id);
		this._register(autorun(reader => {
			const id = projectId.read(reader);
			projectActions.context = id;
			pinned.set(id !== undefined && this.symphony.sidebarPreferences.read(reader).pinned.includes(id));
		}));
		this._register(autorun(reader => {
			projectId.read(reader);
			clearFilters();
		}));
		const workflowsButton = this._register(new Button(toolbar, {
			...defaultButtonStyles, label: localize('symphony.workflows', 'Workflows'), presentation: 'secondary',
			onClick: () => {
				const project = this.symphony.state.get().project;
				if (!project) return;
				const record = project.projectRecord;
				const sources = configurableWorkflows(project);
				this.menus.showContextMenu({
					getAnchor: () => workflowsButton.element,
					getActions: () => [
						...sources.map(source => ({
							id: source.id, label: source.repository ? localize('symphony.repositoryWorkflow', '{0} · {1}', source.repository, source.path) : source.path,
							tooltip: source.path, enabled: true, run: async () => { await dialogs.workflowSettings(host(), record, source); },
						})),
						{
							id: 'symphony.addWorkflow', label: localize('symphony.addWorkflow', 'Add workflow file'), tooltip: '', enabled: true,
							run: async () => { await dialogs.addWorkflow(host(), record); }
						},
						{
							id: 'sessions.manage.symphony', label: localize('symphony.openSettings', 'Symphony settings'), tooltip: '', enabled: true,
							run: async () => { await this.commands.executeCommand('sessions.manage.symphony'); }
						},
					],
				});
			},
		}));
		workflowsButton.element.setAttribute('aria-haspopup', 'menu');
		const newIssue = this._register(new Button(toolbar, {
			...defaultButtonStyles, label: localize('symphony.newIssue', 'New issue'), presentation: 'primary', icon: Lxicon.add, onClick: createIssue,
		}));
		const notice = h(document, 'section', { className: 'ash-symphony-board-notice', attributes: { 'aria-label': localize('symphony.boardStatus', 'Board status') } });
		const noticeHeading = h(document, 'h2', { attributes: { 'aria-live': 'polite' } });
		const firstIssueActions = h(document, 'div', { className: 'ash-symphony-actions' });
		notice.append(noticeHeading, firstIssueActions);
		const pullFrom = async (project: SymphonyProject, source?: ReturnType<typeof pullSources>[number]): Promise<void> => {
			const record = project.projectRecord;
			if (this.symphony.state.get().project?.id !== project.id) return;
			const pulled = source?.workflow
				? await this.symphony.pull(record, { workflowId: source.workflow.id })
				: source && record.sourceFolders.length === 1
					? await this.symphony.pull(record, { repository: source.label, directory: record.sourceFolders[0].fsPath })
					: await dialogs.pullIssues(host(), record, source?.label, defaultDirectory());
			if (pulled && this.visible.get() && this.symphony.state.get().project?.id === project.id) clearFilters();
		};
		const pull = this._register(new Button(firstIssueActions, {
			...defaultButtonStyles, label: pullIssuesLabel, presentation: 'secondary', icon: Lxicon.repoPull,
			onClick: () => {
				const project = this.symphony.state.get().project;
				if (!project) return;
				const sources = pullSources(project);
				if (sources.length < 2) return pullFrom(project, sources[0]);
				this.menus.showContextMenu({
					getAnchor: () => pull.element,
					getActions: () => sources.map(source => ({
						id: source.workflow?.id ?? source.label, label: source.label, tooltip: source.workflow?.directory ?? source.label,
						enabled: !source.workflow?.pullRequested, run: () => pullFrom(project, source),
					})),
				});
			},
		}));
		const clear = this._register(new Button(notice, {
			...defaultButtonStyles, label: localize('symphony.clearFilter', 'Clear filter'), presentation: 'secondary',
			onClick: () => { clearFilters(); filter.focus(); },
		}));
		const error = h(document, 'p', { className: 'ash-symphony-error', attributes: { role: 'status' } });
		this.domNode.append(error, notice);
		const board = this._register(new SymphonyBoard(this.domNode, id => this.symphony.select(id)));
		const details = h(document, 'section', { className: 'ash-symphony-details', attributes: { 'aria-label': localize('symphony.issueDetails', 'Issue details') } });
		this.domNode.append(details);
		const heading = h(document, 'h2');
		const metadata = h(document, 'p', { className: 'ash-symphony-muted' });
		metadata.title = localize('symphony.cumulative', 'Totals include every run, resume and retry in this conversation. Runtime excludes paused time.');
		const actions = h(document, 'div', { className: 'ash-symphony-actions' });
		details.append(heading, metadata, actions);
		const control = (value: SymphonyControl): void => {
			const id = this.symphony.state.get().selected;
			if (id) void this.symphony.control(id, value);
		};
		const pause = this._register(new Button(actions, {
			...defaultButtonStyles,
			label: localize('symphony.pause', 'Pause'),
			presentation: 'secondary',
			onClick: () => control('pause'),
		}));
		const approve = this._register(new Button(actions, {
			...defaultButtonStyles, label: localize('symphony.approvePlan', 'Approve plan and start'), presentation: 'primary',
			onClick: () => {
				const item = this.selectedTask();
				if (item?.pendingPlanTurnId) void this.symphony.control(item.id, 'run', item.pendingPlanTurnId);
			},
		}));
		const resume = this._register(new Button(actions, {
			...defaultButtonStyles,
			label: localize('symphony.resume', 'Resume'),
			presentation: 'secondary',
			onClick: () => control('run'),
		}));
		const complete = this._register(new Button(actions, {
			...defaultButtonStyles,
			label: localize('symphony.complete', 'Complete'),
			presentation: 'secondary',
			onClick: () => control('complete'),
		}));
		const openConversation = this._register(new Button(actions, {
			...defaultButtonStyles, label: localize('symphony.openConversation', 'Open conversation'), presentation: 'secondary',
			onClick: () => {
				const item = this.selectedTask();
				if (item?.sessionId && item.threadId) void this.sessions.openSession(item.sessionId, item.threadId, { reveal: 'code' }).catch(error => this.reportError(error));
			},
		}));
		const openIssue = this._register(new Button(actions, {
			...defaultButtonStyles, label: localize('symphony.openIssue', 'Open issue'), presentation: 'secondary',
			onClick: () => {
				const url = this.selectedTask()?.issueUrl;
				if (url) void this.opener.open(url, { openExternal: true }).catch(error => this.reportError(error));
			},
		}));
		const attach = this._register(new Button(actions, {
			...defaultButtonStyles, label: localize('symphony.attachPullRequest', 'Link pull request'), presentation: 'secondary',
			onClick: () => { void this.attachPullRequest().catch(error => this.reportError(error)); },
		}));
		const blocked = h(document, 'p', { attributes: { role: 'status' } });
		const description = h(document, 'p', { className: 'ash-symphony-description' });
		const pullRequests = h(document, 'ul', { className: 'ash-symphony-pull-requests', attributes: { 'aria-label': localize('symphony.pullRequests', 'Pull requests') } });
		const messages = h(document, 'div', { className: 'ash-symphony-messages', attributes: { role: 'region', 'aria-label': localize('symphony.messages', 'Messages') }, properties: { tabIndex: 0 } });
		details.append(blocked);
		const scrollable = this._register(new ScrollableElement(details, { horizontal: 'hidden', vertical: 'auto' }));
		scrollable.contentElement.append(description, pullRequests, messages);
		const reviewButtons = this._register(new DisposableMap<string, Button>());
		const reviewRows = new Map<string, HTMLLIElement>();
		const githubRevision = observableValue(this, 0);
		this._register(this.github.onDidChange(() => githubRevision.set(githubRevision.get() + 1)));
		const catalogRevision = observableValue(this, 0);
		this._register(this.sessionCatalog.onDidChange(() => catalogRevision.set(catalogRevision.get() + 1)));
		const requestsFor = (item: SymphonyConversation): readonly IResolvedSessionPullRequest[] => item.sessionId ? this.github.getSessionPullRequests(item.sessionId) : [];
		let watchedSessions = '';
		this._register(autorun(reader => {
			const state = this.symphony.state.read(reader);
			const visibleCards = board.visibleCards.read(reader);
			catalogRevision.read(reader);
			const active = this.inputActive.read(reader) && this.visible.read(reader);
			const catalog = active ? new Set(this.sessionCatalog.sessions.map(session => session.sessionId)) : new Set<string>();
			// A new job can report its Session before the window's catalog sees it.
			const ids = [...new Set(state.conversations.flatMap(item =>
				item.sessionId && catalog.has(item.sessionId) && (item.id === state.selected || visibleCards.has(item.id)) ? [item.sessionId] : []))];
			const key = JSON.stringify(ids);
			if (watchedSessions !== key) {
				watchedSessions = key;
				this.pullRequestWatch.value = ids.length ? this.github.watchSessionPullRequests(ids) : undefined;
			}
		}));
		let previousMessages = '';
		let previousRequests = '';
		this._register(autorun(reader => {
			const state = this.symphony.state.read(reader);
			const filterText = query.read(reader);
			const issueSource = selectedSource.read(reader);
			githubRevision.read(reader);
			const { project } = state;
			const workflows = new Map(project?.workflows.map(workflow => [workflow.id, workflow]));
			const issues = projectIssues(state.conversations, project);
			const filtered = issues.filter(item => {
				const workflow = workflows.get(item.workflowId);
				return (issueSource === 'all' || (item.issueState === undefined ? 'local' : workflow?.tracker) === issueSource)
					&& matchesIssue(item, workflow, filterText);
			});
			// Only the project's full issue set determines whether onboarding is over.
			const hasIssues = issues.length > 0;
			const firstIssue = !!project && !hasIssues;
			const noMatches = hasIssues && !filtered.length;
			board.update(filtered, state.selected, requestsFor);
			board.setVisible(hasIssues);
			const welcome = state.showWelcome;
			if (welcome && !this.welcome.value) {
				this.welcome.value = this.instantiation.createInstance(SymphonyEmptyView, this.domNode, () => {
					if (!this.isDisposed && this.visible.get()) {
						clearFilters();
						newIssue.focus();
					}
				});
			} else if (!welcome) {
				this.welcome.clear();
			}
			header.hidden = !project;
			this.domNode.classList.toggle('has-project', !!project);
			updateText(title, project?.projectRecord.name ?? '');
			filter.element.hidden = source.element.hidden = !hasIssues;
			workflowsButton.enabled = newIssue.enabled = !!project && !state.loading;
			firstIssueActions.hidden = !firstIssue;
			// Keep a single pair of controls when the first issue moves them into the toolbar.
			const actions = firstIssue ? firstIssueActions : toolbar;
			if (newIssue.element.parentElement !== actions || pull.element.parentElement !== actions) {
				if (firstIssue) actions.append(newIssue.element, pull.element);
				else actions.append(pull.element, newIssue.element);
			}
			if (project) {
				const sources = pullSources(project);
				const pulling = sources.length > 0 && sources.every(source => source.workflow?.pullRequested);
				const label = pulling ? pullingIssuesLabel : pullIssuesLabel;
				if (pull.label !== label) pull.label = label;
				pull.enabled = !state.loading && !pulling;
				if (sources.length > 1) pull.element.setAttribute('aria-haspopup', 'menu');
				else if (!sources[0]?.workflow && (!sources.length || project.projectRecord.sourceFolders.length !== 1)) pull.element.setAttribute('aria-haspopup', 'dialog');
				else pull.element.removeAttribute('aria-haspopup');
			}
			let message = '';
			if (firstIssue) message = noIssuesLabel;
			else if (noMatches) message = localize('symphony.noMatchingIssues', 'No matching issues.');
			else if (!project && !welcome) {
				if (state.loaded) message = projectsUnavailableMessage();
				else if (this.symphony.available && !state.error) message = localize('symphony.loadingBoard', 'Loading issues…');
			}
			notice.hidden = !message;
			notice.classList.toggle('first-issue', firstIssue);
			notice.classList.toggle('inline', noMatches);
			updateText(noticeHeading, message);
			clear.hidden = !noMatches;
			const item = filtered.find(item => item.id === state.selected);
			details.hidden = !item;
			heading.textContent = item?.title ?? '';
			const workflow = item && workflows.get(item.workflowId);
			metadata.textContent = item ? [sourceLabel(item, workflow), workflow && workflowLabel(workflow), item.identifier, item.issueState, metrics(item, boardStatus(item)), ...item.labels].filter(Boolean).join(' · ') : '';
			description.textContent = state.description;
			description.hidden = !state.description;
			pause.hidden = !item || ['paused', 'completed', 'stopping'].includes(item.status);
			const fromTracker = item?.issueState !== undefined;
			approve.hidden = !item?.pendingPlanTurnId;
			approve.enabled = !state.loading && !!item && state.messages.some(message => message.role === 'assistant');
			resume.hidden = !item || !['paused', 'completed'].includes(item.status)
				|| (fromTracker && (item.stage === 'done' || (item.stage === 'inReview' && !item.pendingPlanTurnId && !workflow?.builtin)));
			resume.label = item?.pendingPlanTurnId ? localize('symphony.replan', 'Revise plan') : item?.stage === 'todo' ? localize('symphony.dispatchIssue', 'Dispatch issue') : localize('symphony.resume', 'Resume');
			complete.hidden = !item || !!item.pendingPlanTurnId || item.stage === 'done'
				|| (workflow?.planFirst === true && item.status !== 'completed')
				|| (fromTracker && (item.status === 'completed' || (item.stage === 'todo' && item.status === 'paused')));
			complete.label = fromTracker ? localize('symphony.stopExecution', 'Stop execution') : localize('symphony.complete', 'Complete');
			openConversation.hidden = !item?.threadId || !item.sessionId;
			openIssue.hidden = !item?.issueUrl;
			attach.hidden = !item?.sessionId;
			pause.enabled = resume.enabled = complete.enabled = !state.loading;
			const workflowErrors = project?.workflows.flatMap(workflow => workflow.error
				? [localize('symphony.workflowError', '{0}: {1}', sourceName(workflow), workflow.error)] : []) ?? [];
			error.textContent = [state.error, item?.error, ...workflowErrors].filter(Boolean).join('\n');
			error.hidden = !error.textContent;
			blocked.textContent = item?.status === 'blocked' ? localize('symphony.blockedHint', 'This conversation is waiting for approval or input. Respond in its Chat to continue.') : '';
			blocked.hidden = !blocked.textContent;
			const requests = item ? requestsFor(item) : [];
			const requestKey = JSON.stringify([item?.id, requests.map(request => [request.uri.toString(), getPullRequestLabel(request)])]);
			if (requestKey !== previousRequests) {
				previousRequests = requestKey;
				const currentKeys = new Set(requests.map(request => request.uri.toString()));
				for (const [key, row] of reviewRows) {
					if (currentKeys.has(key)) continue;
					reviewButtons.deleteAndDispose(key);
					reviewRows.delete(key);
					row.remove();
				}
				for (const request of requests) {
					const key = request.uri.toString();
					const label = getPullRequestLabel(request);
					const existing = reviewButtons.get(key);
					if (existing) {
						if (existing.label !== label) { existing.label = label; existing.setTitle(label); }
						continue;
					}
					const row = h(document, 'li');
					const button = new Button(row, {
						...defaultButtonStyles, label, title: label, presentation: 'secondary',
						onClick: () => {
							const resource = request.uri.with({ scheme: 'ash-github', query: '', fragment: '' });
							void this.editors.openEditor({ resource, label: button.label, readOnly: true, showBreadcrumbs: false }).catch(error => this.reportError(error));
						},
					});
					reviewButtons.set(key, button);
					reviewRows.set(key, row);
					pullRequests.append(row);
				}
			}
			pullRequests.hidden = !requests.length;
			const serialized = JSON.stringify([state.selected, state.messages]);
			if (serialized !== previousMessages) {
				const follow = scrollable.scrollableElement.scrollHeight - scrollable.scrollableElement.scrollTop - scrollable.scrollableElement.clientHeight < 48;
				messages.replaceChildren(...state.messages.map(message => {
					const article = h(document, 'article', { className: 'ash-symphony-message' });
					article.append(h(document, 'h2', {}, message.role === 'user' ? localize('symphony.you', 'You') : localize('symphony.assistant', 'Assistant')), h(document, 'p', {}, message.text));
					return article;
				}));
				previousMessages = serialized;
				if (follow) { scrollable.scrollableElement.scrollTop = scrollable.scrollableElement.scrollHeight; }
			}
			scrollable.layout();
		}));
	}
	private selectedTask(): SymphonyConversation | undefined {
		const state = this.symphony.state.get();
		return state.conversations.find(item => item.id === state.selected);
	}
	private async attachPullRequest(): Promise<void> {
		const sessionId = this.selectedTask()?.sessionId;
		if (!sessionId) return;
		const url = await this.quickInput.input({
			title: localize('symphony.attachPullRequest', 'Link pull request'), placeHolder: 'https://github.com/owner/repo/pull/123',
		});
		if (url && !this.isDisposed && this.inputActive.get() && this.selectedTask()?.sessionId === sessionId) {
			await this.github.attachPullRequest(sessionId, url.trim());
		}
	}
	private reportError(error: unknown): void {
		if (!this.isDisposed && !isCancellationError(error)) this.notifications.error(error instanceof Error ? error : String(error));
	}
	public override async setInput(_input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		signal.throwIfAborted();
		// The Teams catalog creates the localized built-in team on its first refresh.
		if (this.symphony.projectCatalog) void this.teams.refresh().catch(error => this.reportError(error));
		this.inputActive.set(true);
		this.updateWatching();
	}
	public override clearInput(): void { this.inputActive.set(false); this.watching.clear(); }
	public override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.visible.set(visible);
		this.updateWatching();
	}
	private updateWatching(): void {
		if (this.inputActive.get() && this.visible.get()) this.watching.value ??= this.symphony.watch();
		else this.watching.clear();
	}
	public override layout(_dimension: IDimension): void { }
	public override focus(): void {
		if (this.welcome.value) this.welcome.value.focus();
		else this.domNode.focus();
	}
	public override getControl(): HTMLElement { return this.domNode; }
}

const boardColumns = [
	{ id: 'backlog', label: localize('symphony.board.backlog', 'Backlog'), icon: Lxicon.issueDraft },
	{ id: 'todo', label: localize('symphony.board.todo', 'To do'), icon: Lxicon.circleLarge },
	{ id: 'inProgress', label: localize('symphony.board.inProgress', 'In progress'), icon: Lxicon.inProgress },
	{ id: 'attention', label: localize('symphony.board.attention', 'Needs attention'), icon: Lxicon.warning },
	{ id: 'humanReview', label: localize('symphony.board.humanReview', 'Human review'), icon: Lxicon.humanReview },
	{ id: 'inReview', label: localize('symphony.board.inReview', 'In review'), icon: Lxicon.inReview },
	{ id: 'done', label: localize('symphony.board.done', 'Done'), icon: Lxicon.passFilled },
] as const;

function showColumn(id: SymphonyBoardColumn, count: number): boolean {
	return id !== 'attention' || count > 0;
}

function workflowLabel(workflow: SymphonyWorkflow): string {
	if (!workflow.builtin) return pathName(workflow.path);
	return workflow.planFirst ? localize('symphony.development', 'Feature development') : localize('symphony.maintenance', 'Project maintenance');
}

function sourceLabel(item: SymphonyConversation, workflow: SymphonyWorkflow | undefined): string {
	if (item.issueState === undefined) return localize('symphony.localIssue', 'Local issue');
	return workflow?.tracker === 'github' ? 'GitHub' : '';
}

function matchesIssue(item: SymphonyConversation, workflow: SymphonyWorkflow | undefined, filter: string): boolean {
	return !filter || [item.title, item.identifier, item.issueState, sourceLabel(item, workflow), workflow && workflowLabel(workflow), workflow?.repository, ...item.labels]
		.some(value => value?.toLocaleLowerCase().includes(filter));
}

function boardStatus(item: SymphonyConversation): string {
	if (item.pendingPlanTurnId) return localize('symphony.planReview', 'Awaiting plan approval');
	if (item.stage === 'todo' && item.status === 'paused') return localize('symphony.awaitingDispatch', 'Not dispatched');
	if (item.stage === 'attention' && item.status === 'completed') return localize('symphony.stopped', 'Stopped');
	if (item.stage === 'inReview' && item.status === 'completed') return localize('symphony.runFinished', 'Run finished');
	return statusLabel(item.status);
}

class SymphonyBoard extends Disposable {
	private readonly scrollable: ScrollableElement;
	private readonly columns = new Map<SymphonyBoardColumn, { section: HTMLElement; list: HTMLUListElement; count: HTMLElement; }>();
	private readonly cards = new Map<string, {
		row: HTMLLIElement; button: HTMLButtonElement; reference: HTMLElement; title: HTMLElement; status: HTMLElement; pullRequest: HTMLElement;
	}>();
	private readonly intersection: IntersectionObserver | undefined;
	private readonly visible = observableValue<ReadonlySet<string>>(this, new Set());
	readonly visibleCards = this.visible;

	constructor(parent: HTMLElement, select: (id: string) => void) {
		super();
		const document = parent.ownerDocument;
		this.scrollable = this._register(new ScrollableElement(parent, {
			direction: 'horizontal', ariaLabel: localize('symphony.issueBoard', 'Issue board'), scrollbarTabStop: false,
			// Let each column scroll vertically. Shift+wheel pans the board.
			wheel: { scrollYToX: false },
		}));
		const board = this.scrollable.element;
		board.classList.add('ash-symphony-board');
		this.scrollable.contentElement.classList.add('ash-symphony-columns');
		for (const { id, label, icon } of boardColumns) {
			const count = h(document, 'span', { className: 'ash-symphony-column-count' });
			const heading = h(document, 'h2', { className: 'ash-symphony-column-heading' });
			appendIcon(icon, heading);
			heading.append(label, count);
			const list = h(document, 'ul', { className: 'ash-symphony-column-list', attributes: { 'aria-label': label } });
			const section = h(document, 'section', { className: 'ash-symphony-column', attributes: { 'data-stage': id } }, heading, list);
			this.scrollable.contentElement.append(section);
			this.columns.set(id, { section, list, count });
		}
		const BrowserObserver = getWindow(board).IntersectionObserver;
		if (BrowserObserver) {
			const intersection = this.intersection = new BrowserObserver(entries => {
				const visible = new Set(this.visible.get());
				let changed = false;
				for (const entry of entries) {
					const id = (entry.target as HTMLElement).dataset.conversation!;
					if (entry.isIntersecting && this.cards.has(id)) {
						if (!visible.has(id)) { visible.add(id); changed = true; }
					} else if (visible.delete(id)) changed = true;
				}
				if (changed) this.visible.set(visible);
			}, { root: board });
			this._register(toDisposable(() => intersection.disconnect()));
		}
		this._register(addDisposableListener(board, 'click', event => {
			const id = (event.target as HTMLElement).closest<HTMLButtonElement>('.ash-symphony-card')?.dataset.conversation;
			if (id) select(id);
		}));
		this._register(addDisposableListener(board, 'keydown', event => {
			const card = (event.target as HTMLElement).closest<HTMLButtonElement>('.ash-symphony-card');
			const column = card?.closest<HTMLElement>('.ash-symphony-column');
			if (!card || !column) return;
			const siblings = [...column.querySelectorAll<HTMLButtonElement>('.ash-symphony-card')];
			const index = siblings.indexOf(card);
			let next: HTMLButtonElement | undefined;
			switch (event.key) {
				case 'ArrowUp': next = siblings[index - 1]; break;
				case 'ArrowDown': next = siblings[index + 1]; break;
				case 'Home': next = siblings[0]; break;
				case 'End': next = siblings.at(-1); break;
				case 'ArrowLeft':
				case 'ArrowRight': {
					let adjacent = event.key === 'ArrowLeft' ? column.previousElementSibling : column.nextElementSibling;
					while (adjacent && !next) {
						next = adjacent.querySelector<HTMLButtonElement>('.ash-symphony-card') ?? undefined;
						adjacent = event.key === 'ArrowLeft' ? adjacent.previousElementSibling : adjacent.nextElementSibling;
					}
					break;
				}
			}
			if (next) { event.preventDefault(); next.focus(); }
		}));
	}

	public setVisible(visible: boolean): void { this.scrollable.element.hidden = !visible; }

	public focusCard(id: string | undefined): void { if (id) this.cards.get(id)?.button.focus(); }

	public update(items: readonly SymphonyConversation[], selected: string | undefined, requestsFor: (item: SymphonyConversation) => readonly IResolvedSessionPullRequest[]): void {
		const ids = new Set(items.map(item => item.id));
		const visible = this.visible.get();
		if ([...visible].some(id => !ids.has(id))) this.visible.set(new Set([...visible].filter(id => ids.has(id))));
		for (const [id, card] of this.cards) {
			if (ids.has(id)) continue;
			this.intersection?.unobserve(card.button);
			this.cards.delete(id);
			card.row.remove();
		}
		let restoreFocus: HTMLButtonElement | undefined;
		for (const item of items) {
			const column = issueColumn(item);
			const list = this.columns.get(column)!.list;
			let card = this.cards.get(item.id);
			if (!card) {
				const document = list.ownerDocument;
				const reference = h(document, 'span', { className: 'ash-symphony-muted' });
				const title = h(document, 'span', { className: 'ash-symphony-card-title' });
				const status = h(document, 'span', { className: 'ash-symphony-card-status' });
				const pullRequest = h(document, 'span', { className: 'ash-symphony-card-pr ash-symphony-muted' });
				const button = h(document, 'button', {
					className: 'ash-symphony-card', attributes: { type: 'button', 'data-conversation': item.id },
				}, reference, title, status, pullRequest);
				card = { row: h(document, 'li', {}, button), button, reference, title, status, pullRequest };
				this.cards.set(item.id, card);
				this.intersection?.observe(button);
			}
			if (card.row.parentElement !== list) {
				if (card.button === list.ownerDocument.activeElement) restoreFocus = card.button;
				list.append(card.row);
			}
			const requests = requestsFor(item);
			const prLabel = requests[0] ? getPullRequestLabel(requests[0]) : '';
			updateText(card.title, item.title);
			updateText(card.reference, item.identifier);
			updateText(card.status, [item.issueState, boardStatus(item), item.priority ? localize('symphony.priority', 'P{0}', item.priority) : undefined].filter(Boolean).join(' · '));
			card.pullRequest.hidden = !prLabel;
			updateText(card.pullRequest, requests.length > 1 ? localize('symphony.morePullRequests', '{0} (+{1})', prLabel, requests.length - 1) : prLabel);
			card.pullRequest.title = requests.map(getPullRequestLabel).join('\n');
			const isSelected = item.id === selected;
			card.button.classList.toggle('selected', isSelected);
			card.button.setAttribute('aria-pressed', String(isSelected));
		}
		for (const [id, column] of this.columns) {
			const count = column.list.childElementCount;
			const hidden = !showColumn(id, count);
			if (column.section.hidden !== hidden) {
				column.section.hidden = hidden;
				this.scrollable.layout();
			}
			updateText(column.count, String(count));
		}
		// The destination column may have been hidden until its first card arrived.
		restoreFocus?.focus();
	}
}

function updateText(element: HTMLElement, value: string): void {
	if (element.textContent !== value) element.textContent = value;
}

export function statusLabel(value: SymphonyStatus): string {
	switch (value) {
		case 'pending': return localize('symphony.pending', 'Queued');
		case 'starting': return localize('symphony.starting', 'Starting');
		case 'running': return localize('symphony.running', 'Running');
		case 'blocked': return localize('symphony.blocked', 'Needs response');
		case 'retrying': return localize('symphony.retrying', 'Retrying');
		case 'stopping': return localize('symphony.stopping', 'Stopping');
		case 'paused': return localize('symphony.paused', 'Paused');
		case 'completed': return localize('symphony.completed', 'Completed');
	}
}
function metrics(item: SymphonyConversation, status = statusLabel(item.status)): string {
	const seconds = Math.floor(item.durationMs / 1000);
	const runtime = `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
	return localize('symphony.metrics', '{0} · {1} tokens · {2}', status, `${item.tokensComplete ? '' : '≥'}${item.tokens.toLocaleString()}`, runtime);
}
export function symphonyAccessibleContent(service: ISymphonyService, github: IGitHubService): string {
	const state = service.state.get();
	if (state.showWelcome) return [symphonyWelcomeHelp(), state.error].filter(Boolean).join('\n');
	const { project } = state;
	if (!project) return state.error ?? (state.loaded ? projectsUnavailableMessage() : '');
	const issues = projectIssues(state.conversations, project);
	const item = issues.find(item => item.id === state.selected);
	const lanes = !issues.length ? [noIssuesLabel] : boardColumns.flatMap(({ id, label }) => {
		const cards = issues.filter(item => issueColumn(item) === id);
		if (!showColumn(id, cards.length)) return [];
		return [label, ...cards.map(item =>
			[item.identifier, item.title, item.issueState, boardStatus(item)].filter(Boolean).join(' · '))].join('\n');
	});
	const requests = item?.sessionId ? github.getSessionPullRequests(item.sessionId).map(getPullRequestLabel) : [];
	return [project.projectRecord.name, state.error, ...project.workflows.map(workflow => [sourceName(workflow), workflow.error].filter(Boolean).join('\n')),
	...lanes, item?.title, item && metrics(item, boardStatus(item)), item?.error, state.description, ...requests, ...state.messages.map(message =>
		[message.role === 'user' ? localize('symphony.you', 'You') : localize('symphony.assistant', 'Assistant'), message.text].join('\n'))].filter(Boolean).join('\n\n');
}
