import {
	defaultButtonStyles,
	defaultInputBoxStyles,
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
import type { IAction } from '../../../../base/common/actions.js';
import { DisposableMap, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, derived, observableValue } from '../../../../base/common/observable.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { localize } from '../../../../nls.js';
import { AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { createActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../platform/actions/browser/toolbar.js';
import { SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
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
import type { SymphonyConversation, SymphonyControl, SymphonyDisplayOptions, SymphonyProjectDetails } from '../../../../platform/symphony/common/symphonyService.js';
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
import { WorkbenchObjectTree } from '../../../../platform/list/browser/listService.js';
import { bindSidebarNavigation, sidebarNavigationRenderer, updateSidebarRows } from '../../../browser/parts/sidebar/sidebarRenderers.js';
import { accessibleIssues, boardStatus, SymphonyBoard } from './symphonyBoard.js';
import { defaultDisplay, sameDisplay } from './symphonyDisplay.js';
import { SymphonyDisplayMenu } from './symphonyDisplayMenu.js';
import { allIssues, inScope, layoutIssues, sourceLabel, type SymphonyIssueView, workflowLabel } from './symphonyIssueLayout.js';
import { SymphonyDialogs } from './symphonyDialogs.js';
import { SymphonyEmptyView, symphonyWelcomeHelp } from './symphonyEmptyView.js';
import { InSymphonyContext, SymphonyCanCreateProjectContext, SymphonyProjectCommands, SymphonyProjectPinnedContext, SymphonyProjectSortContext } from './symphonyProjectCommands.js';
import { ISymphonyService, issueColumn, projectIssues, pullSources, sourceName, type SymphonyProject } from './symphonyService.js';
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
	private readonly tree: WorkbenchObjectTree<ProjectNavigationItem>;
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
		const tree = this.tree = this._register(new WorkbenchObjectTree<ProjectNavigationItem>(navigation, {
			configurationService: configuration,
			ariaLabel: label,
			...sidebarNavigationRenderer<ProjectNavigationItem>(document, {
				getTooltip: item => item.directory,
				getRowKind: item => isGroup(item) ? 'group' : undefined,
				getGroupToolbar: item => item.id === projectsGroupId ? toolbar.element : undefined,
				getItemToolbar: getProjectToolbar,
				getIcon: item => item.pinned ? undefined : Lxicon.folder,
			}),
		}));
		const syncSelection = (current = symphony.state.get().project?.id) => tree.setSelection(current ? [current] : []);
		this._register(bindSidebarNavigation(navigation, tree, item => {
			if (!isGroup(item)) symphony.selectProject(item.id);
		}, syncSelection));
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
			updateSidebarRows<ProjectNavigationItem>(tree, [
				...(pinned.length ? [{ element: pinnedGroup, children: pinned }] : []),
				{ element: group, collapsible: group.collapsible, children: projects.filter(({ element }) => !element.pinned) },
			], (left, right) => left.label === right.label && left.directory === right.directory && left.pinned === right.pinned);
			syncSelection();
			const ids = new Set(projects.map(({ element }) => element.id));
			for (const id of projectToolbars.keys()) {
				if (!ids.has(id)) projectToolbars.deleteAndDispose(id);
			}
		}));
		const selectedProject = derived(reader => symphony.state.read(reader).project?.id);
		this._register(autorun(reader => {
			const current = selectedProject.read(reader);
			syncSelection(current);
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
	private readonly query = observableValue(this, '');
	private readonly issueView = observableValue(this, allIssues);
	public get issueFilter() { return { query: this.query.get(), view: this.issueView.get() }; }
	private readonly welcome = this._register(new MutableDisposable<SymphonyEmptyView>());
	private readonly watching = this._register(new MutableDisposable());
	private readonly pullRequestWatch = this._register(new MutableDisposable());
	private readonly inputActive = observableValue(this, false);
	private readonly visible = observableValue(this, false);
	constructor(@ISymphonyService private readonly symphony: ISymphonyService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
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

	public async runProjectAction(id: string, action: 'edit' | 'remove' | 'team'): Promise<void> {
		const catalog = this.symphony.projectCatalog;
		const project = this.symphony.state.get().projects.find(project => project.id === id)?.projectRecord;
		if (!project || !catalog) return;
		switch (action) {
			case 'team':
			case 'edit': {
				const record = await catalog.read(project.id);
				if (this.visible.get() && !record.archived) await this.dialogs.editProject(this.projectDialogHost(), record, action === 'team' ? 'team' : 'name');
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
		const headerActions = h(document, 'div', { className: 'ash-symphony-actions' });
		header.append(projectHeading, headerActions);
		const views = h(document, 'div', { className: 'ash-symphony-views', attributes: { role: 'group', 'aria-label': localize('symphony.board.views', 'Issue views') } });
		const controls = h(document, 'div', { className: 'ash-symphony-controls' }, views, toolbar);
		this.domNode.append(header, controls);
		const scopes = [
			['active', localize('symphony.board.active', 'Active')],
			['backlog', localize('symphony.board.backlog', 'Backlog')],
			['all', localize('symphony.board.all', 'All issues')],
		] as const;
		for (const [scope, label] of scopes) {
			const button = this._register(new Button(views, {
				...defaultButtonStyles, label, presentation: 'secondary',
				onClick: () => this.issueView.set({ ...this.issueView.get(), scope }),
			}));
			this._register(autorun(reader => { button.checked = this.issueView.read(reader).scope === scope; }));
		}
		const filter = this._register(new InputBox(toolbar, {
			inputBoxStyles: defaultInputBoxStyles, placeholder: localize('symphony.filterIssues', 'Filter issues'),
			ariaLabel: localize('symphony.filterIssues', 'Filter issues'), type: 'search', presentation: 'search', leadingIcon: Lxicon.filter,
		}));
		this._register(filter.onDidChange(value => this.query.set(value.trim().toLocaleLowerCase())));
		const dialogs = this.dialogs;
		const host = () => this.projectDialogHost();
		const defaultDirectory = () => {
			const workspace = selectionFromWorkspace(this.workspace.getWorkspace());
			return workspace.type === 'local' ? workspace.root : '';
		};
		const createIssue = async (): Promise<void> => {
			const project = this.symphony.state.get().project;
			if (project && await dialogs.newIssue(host(), project.projectRecord, defaultDirectory()) && this.visible.get()) {
				filter.value = '';
				const selected = this.selectedTask();
				if (selected) {
					const view = this.issueView.get();
					const stage = issueColumn(selected);
					const visibility = new Map(view.visibility);
					visibility.delete(stage);
					const keepScope = inScope(stage, view.scope);
					this.issueView.set({ scope: keepScope ? view.scope : 'all', visibility });
					board.focusCard(selected.id);
				}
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
			filter.value = '';
			this.issueView.set(allIssues);
		}));
		const newIssue = this._register(new Button(headerActions, {
			...defaultButtonStyles, label: localize('symphony.newIssue', 'New issue'), presentation: 'primary', icon: Lxicon.add, onClick: createIssue,
		}));
		const displayMenu = this._register(this.instantiation.createInstance(SymphonyDisplayMenu, toolbar, {
			change: (display: SymphonyDisplayOptions) => {
				if (display.showEmptyColumns !== this.symphony.display.get().showEmptyColumns) this.resetColumns();
				this.symphony.setDisplay(display);
			},
			reset: () => { this.resetColumns(); this.symphony.setDisplay(undefined); },
			setDefault: async () => {
				try {
					await this.symphony.setDefaultDisplay();
					if (!this.isDisposed) status(localize('symphony.display.saved', 'Project display defaults saved.'));
				} catch (error) { this.reportError(error); }
			},
		}));
		const agent = this._register(new Button(toolbar, {
			...defaultButtonStyles, label: localize('symphony.board.agent', 'Agent'), icon: Lxicon.bot, presentation: 'secondary',
			title: localize('symphony.issueTeam', 'Issue team'),
			onClick: () => {
				const id = projectId.get();
				if (id) void this.runProjectAction(id, 'team').catch(error => this.reportError(error));
			},
		}));
		agent.element.setAttribute('aria-haspopup', 'dialog');
		const record = derived(reader => this.symphony.state.read(reader).project?.projectRecord);
		this._register(autorun(reader => {
			const display = this.symphony.display.read(reader);
			const project = record.read(reader);
			displayMenu.update(project?.id, display, !sameDisplay(display, project?.defaultDisplay ?? defaultDisplay));
			if (!this.inputActive.read(reader) || !this.visible.read(reader)) displayMenu.hide();
		}));
		const notice = h(document, 'section', { className: 'ash-symphony-board-notice', attributes: { 'aria-label': localize('symphony.boardStatus', 'Board status') } });
		const noticeHeading = h(document, 'h2', { attributes: { 'aria-live': 'polite' } });
		const firstIssueActions = h(document, 'div', { className: 'ash-symphony-actions' });
		notice.append(noticeHeading, firstIssueActions);
		const pullFrom = async (project: SymphonyProject, source?: ReturnType<typeof pullSources>[number]): Promise<void> => {
			const record = project.projectRecord;
			if (this.symphony.state.get().project?.id !== project.id) return;
			const pulled = source?.workflow && !source.workflow.builtin
				? await this.symphony.pull(record, { workflowId: source.workflow.id })
				: await dialogs.pullIssues(host(), record, source?.label, defaultDirectory(), source?.workflow);
			if (pulled && this.visible.get() && this.symphony.state.get().project?.id === project.id) filter.value = '';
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
			onClick: () => { filter.value = ''; filter.focus(); },
		}));
		const error = h(document, 'p', { className: 'ash-symphony-error', attributes: { role: 'status' } });
		this.domNode.append(error, notice);
		const setColumn = (id: string, visible: boolean): void => {
			const view = this.issueView.get();
			this.issueView.set({ ...view, visibility: new Map(view.visibility).set(id, visible) });
			board.focusColumn(id, visible);
		};
		const board = this._register(new SymphonyBoard(this.domNode, {
			select: id => this.symphony.select(id),
			create: createIssue,
			restore: id => setColumn(id, true),
			columnMenu: (trigger, id) => {
				const label = localize('symphony.board.hide', 'Hide column');
				this.menus.showContextMenu({
					getAnchor: () => trigger, menuTarget: { element: trigger, getExpandedTrigger: () => trigger },
					autoSelectFirstItem: true, menuWidth: 'content', anchorAlignment: AnchorAlignment.Right,
					getActions: () => [{ id: 'symphony.hideColumn', label, tooltip: label, enabled: true, run: () => setColumn(id, false) }],
				});
			},
		}));
		const details = h(document, 'section', { className: 'ash-symphony-details', attributes: { 'aria-label': localize('symphony.issueDetails', 'Issue details') } });
		this.domNode.append(details);
		const heading = h(document, 'h2');
		const metadata = h(document, 'p', { className: 'ash-symphony-muted' });
		metadata.title = localize('symphony.cumulative', 'Totals include every run, resume and retry in this session. Runtime excludes paused time.');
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
			...defaultButtonStyles, label: localize('symphony.openConversation', 'Open session'), presentation: 'secondary',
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
			const visibleCards = this.symphony.display.read(reader).properties.includes('pullRequests') ? board.visibleCards.read(reader) : undefined;
			catalogRevision.read(reader);
			const active = this.inputActive.read(reader) && this.visible.read(reader);
			const catalog = active ? new Set(this.sessionCatalog.sessions.map(session => session.sessionId)) : new Set<string>();
			// A new job can report its Session before the window's catalog sees it.
			const ids = [...new Set(state.conversations.flatMap(item =>
				item.sessionId && catalog.has(item.sessionId) && (item.id === state.selected || visibleCards?.has(item.id)) ? [item.sessionId] : []))];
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
			const filterText = this.query.read(reader);
			const display = this.symphony.display.read(reader);
			githubRevision.read(reader);
			const { project } = state;
			const issues = projectIssues(state.conversations, project);
			const view = this.issueView.read(reader);
			const layout = layoutIssues(project, issues, display, filterText, view);
			const { items: filtered, workflows } = layout;
			// Only the project's full issue set determines whether onboarding is over.
			const hasIssues = issues.length > 0;
			const firstIssue = !!project && !hasIssues;
			const noMatches = hasIssues && !layout.matched;
			board.update(layout, display, project?.projectRecord.name ?? '', state.selected, requestsFor, hasIssues && (!noMatches || display.showEmptyColumns));
			const welcome = state.showWelcome;
			if (welcome && !this.welcome.value) {
				this.welcome.value = this.instantiation.createInstance(SymphonyEmptyView, this.domNode, () => {
					if (!this.isDisposed && this.visible.get()) {
						filter.value = '';
						newIssue.focus();
					}
				});
			} else if (!welcome) {
				this.welcome.clear();
			}
			header.hidden = controls.hidden = !project;
			views.hidden = !hasIssues;
			agent.hidden = !hasIssues || !this.symphony.projectCatalog;
			agent.enabled = !state.loading;
			this.domNode.classList.toggle('has-project', !!project);
			updateText(title, project?.projectRecord.name ?? '');
			filter.element.hidden = !hasIssues;
			newIssue.enabled = !!project && !state.loading;
			firstIssueActions.hidden = !firstIssue;
			// Keep a single pair of controls when the first issue moves them into the toolbar.
			const actions = firstIssue ? firstIssueActions : headerActions;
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
				else if (!sources[0]?.workflow || sources[0].workflow.builtin) pull.element.setAttribute('aria-haspopup', 'dialog');
				else pull.element.removeAttribute('aria-haspopup');
			}
			let message = '';
			if (firstIssue) message = noIssuesLabel;
			else if (noMatches) message = filterText || view.scope !== 'all' ? localize('symphony.noMatchingIssues', 'No matching issues.')
				: localize('symphony.display.onlySubIssues', 'All issues are hidden. Turn on Show sub-issues in Display options.');
			else if (!project && !welcome) {
				if (state.loaded) message = projectsUnavailableMessage();
				else if (this.symphony.available && !state.error) message = localize('symphony.loadingBoard', 'Loading issues…');
			}
			notice.hidden = !message;
			notice.classList.toggle('first-issue', firstIssue);
			notice.classList.toggle('inline', noMatches);
			updateText(noticeHeading, message);
			clear.hidden = !noMatches || !filterText;
			const item = filtered.find(item => item.id === state.selected);
			details.hidden = !item;
			heading.textContent = item?.title ?? '';
			const workflow = item && workflows.get(item.workflowId);
			metadata.textContent = item ? [sourceLabel(item, workflow), workflow && workflowLabel(workflow), item.identifier, item.issueState, metrics(item), ...item.labels].filter(Boolean).join(' · ') : '';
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
			blocked.textContent = item?.status === 'blocked' ? localize('symphony.blockedHint', 'This session is waiting for approval or input. Respond in its Chat to continue.') : '';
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
			const compact = !requests.length && !state.messages.length && !state.description;
			details.classList.toggle('compact', compact);
			scrollable.element.hidden = compact;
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
	private resetColumns(): void {
		this.issueView.set({ ...this.issueView.get(), visibility: allIssues.visibility });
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

function updateText(element: HTMLElement, value: string): void {
	if (element.textContent !== value) element.textContent = value;
}

function metrics(item: SymphonyConversation): string {
	const seconds = Math.floor(item.durationMs / 1000);
	const runtime = `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
	return localize('symphony.metrics', '{0} · {1} tokens · {2}', boardStatus(item), `${item.tokensComplete ? '' : '≥'}${item.tokens.toLocaleString()}`, runtime);
}
export function symphonyAccessibleContent(service: ISymphonyService, github: IGitHubService, filter?: SymphonyMonitorEditor['issueFilter']): string {
	const state = service.state.get();
	if (state.showWelcome) return [symphonyWelcomeHelp(), state.error].filter(Boolean).join('\n');
	const { project } = state;
	if (!project) return state.error ?? (state.loaded ? projectsUnavailableMessage() : '');
	const issues = projectIssues(state.conversations, project);
	const display = service.display.get();
	const layout = layoutIssues(project, issues, display, filter?.query ?? '', filter?.view);
	const item = layout.items.find(item => item.id === state.selected);
	const lanes = !issues.length ? [noIssuesLabel] : !layout.matched ? [localize('symphony.noMatchingIssues', 'No matching issues.')]
		: accessibleIssues(layout, display, project.projectRecord.name, item => item.sessionId ? github.getSessionPullRequests(item.sessionId) : []);
	const requests = item?.sessionId ? github.getSessionPullRequests(item.sessionId).map(getPullRequestLabel) : [];
	return [project.projectRecord.name, state.error, ...project.workflows.map(workflow => [sourceName(workflow), workflow.error].filter(Boolean).join('\n')),
	...lanes, item?.title, item && metrics(item), item?.error, item && state.description, ...requests, ...(item ? state.messages : []).map(message =>
		[message.role === 'user' ? localize('symphony.you', 'You') : localize('symphony.assistant', 'Assistant'), message.text].join('\n'))].filter(Boolean).join('\n\n');
}
