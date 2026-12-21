import { DropdownMenu } from '../../../../base/browser/ui/dropdown/dropdown.js';
import { SessionsSearchBox } from '../../../browser/ui/sessionsSearchBox.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { textMenuProvider } from '../../../../base/browser/contextmenu.js';
import { addDisposableListener, getWindow, h, type IDimension } from '../../../../base/browser/dom.js';
import type { ActionViewItemProvider } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { ButtonActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { IActionWidgetService } from '../../../../platform/actionWidget/browser/actionWidget.js';
import { ScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import type { IAction } from '../../../../base/common/actions.js';
import { cancelOnDispose } from '../../../../base/common/cancellation.js';
import { DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, derived, observableValue } from '../../../../base/common/observable.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { localize } from '../../../../nls.js';
import { AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { createActionViewItem, getFlatContextMenuActions } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../platform/actions/browser/toolbar.js';
import { IMenuService, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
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
import type { SymphonyConversation, SymphonyControl, SymphonyDisplayOptions, SymphonyIssueEditor } from '../../../../platform/symphony/common/symphonyService.js';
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
import { ProjectBreadcrumbsBase } from '../../projects/browser/projectBreadcrumbs.js';
import { accessibleIssues, boardStatus, SymphonyBoard } from './symphonyBoard.js';
import { defaultDisplay, sameDisplay, symphonyIcon } from './symphonyDisplay.js';
import { SymphonyDisplayMenu } from './symphonyDisplayMenu.js';
import { issueActions, issueTarget, type IssueAction } from './symphonyIssueActions.js';
import { allIssues, inScope, layoutIssues, sourceLabel, type SymphonyIssueView, workflowLabel } from './symphonyIssueLayout.js';
import { SymphonyDialogs } from './symphonyDialogs.js';
import { createSymphonyProjectMenu, issueCountLabels, SymphonyProjectList } from './symphonyProjectList.js';
import { InSymphonyContext, SymphonyCanCreateProjectContext, SymphonyProjectCommands, SymphonyProjectPinnedContext, SymphonyProjectSortContext } from './symphonyProjectCommands.js';
import { ISymphonyService, issueColumn, projectIssueCounts, projectIssues, publishableIssues, pullSources, sortedProjects, sourceName, type SymphonyProject } from './symphonyService.js';
import './symphony.css';

class CreateProjectActionViewItem extends ButtonActionViewItem {
	override render(container: HTMLElement): void {
		super.render(container);
		this.button.element.setAttribute('aria-haspopup', 'dialog');
	}
}

function projectActionViewItemProvider(menus: IContextMenuService): ActionViewItemProvider {
	const provider = textMenuProvider(menus);
	return (action, options) => {
		const iconOptions = { ...options, iconOnly: true };
		return action instanceof SubmenuItemAction
			? new DropdownMenuActionViewItem(action, () => action.actions, provider, iconOptions)
			: createActionViewItem(action, menus, iconOptions);
	};
}

export class SymphonyProjectBreadcrumbs extends ProjectBreadcrumbsBase {
	constructor(
		action: IAction, options: ActionViewItemOptions,
		@IActionWidgetService widgets: IActionWidgetService,
		@ISymphonyService private readonly symphony: ISymphonyService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IHoverService private readonly hoverService: IHoverService,
	) {
		super(action, options, widgets);
	}

	override render(container: HTMLElement): void {
		const { symphony } = this;
		const { current, switcher, menuHost } = this.renderTrail(container, () => {
			const state = symphony.state.get();
			return sortedProjects(state.projects, symphony.sidebarPreferences.get()).map(project => ({
				id: 'symphony.open.' + project.id, label: project.projectRecord.name, tooltip: '', icon: symphonyIcon,
				checked: project.id === state.project?.id, enabled: true, run: () => symphony.selectProject(project.id),
			}));
		}, () => actions.focus());
		current.classList.add('ash-inline-rename-title');
		current.setAttribute('role', 'heading');
		current.setAttribute('aria-level', '1');
		current.setAttribute('aria-live', 'polite');
		this._register(this.hoverService.setupDelayedHover(current, () => {
			const project = symphony.state.get().project;
			return { content: [project?.projectRecord.name, project?.directory].filter(Boolean).join('\n') };
		}, { appearance: { compact: true } }));
		const context = this._register(this.contextKeys.createScoped(menuHost));
		const actions = this._register(this.instantiation.createInstance(MenuWorkbenchToolBar, menuHost, Menus.SymphonyProjectHeaderToolbar, {
			ariaLabel: localize('symphony.projectActions', 'Project actions'),
			contextKeyService: context,
			menuOptions: { shouldForwardArgs: true },
			actionViewItemProvider: projectActionViewItemProvider(this.menus),
		} satisfies IMenuWorkbenchToolBarOptions));
		const pinned = SymphonyProjectPinnedContext.bindTo(context);
		const record = derived(reader => symphony.state.read(reader).project?.projectRecord);
		const projectId = derived(reader => symphony.state.read(reader).project?.id);
		this._register(autorun(reader => updateText(current, record.read(reader)?.name ?? '')));
		this._register(autorun(reader => {
			switcher.hide();
			actions.context = projectId.read(reader);
		}));
		this._register(autorun(reader => {
			const id = projectId.read(reader);
			pinned.set(id !== undefined && symphony.sidebarPreferences.read(reader).pinned.includes(id));
		}));
	}
}

interface ProjectNavigationItem {
	readonly id: string;
	readonly label: string;
	readonly directory?: string;
	readonly pinned?: boolean;
}

export class SymphonyProjectsView extends ViewPane {
	private readonly tree: WorkbenchObjectTree<ProjectNavigationItem>;
	private sortAction: DropdownMenuActionViewItem | undefined;

	constructor(parent: HTMLElement, options: IViewPaneOptions,
		@ISymphonyService symphony: ISymphonyService,
		@IConfigurationService configuration: IConfigurationService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IContextMenuService contextMenus: IContextMenuService,
		@IMenuService menus: IMenuService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super(parent, options);
		const container = this.contentElement;
		const context = this._register(contextKeys.createScoped(container));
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
				if (action.id === SymphonyProjectCommands.create) return new CreateProjectActionViewItem(action, iconOptions);
				if (action.id === SymphonyProjectCommands.sort) {
					return this.sortAction = new DropdownMenuActionViewItem(action,
						() => getFlatContextMenuActions(menus.getMenuActions(Menus.SymphonyProjectSort, undefined, context)), {
						showContextMenu: delegate => contextMenus.showContextMenu({
							...delegate, autoSelectFirstItem: true, iconPlacement: 'trailing', getCheckedActionsRepresentation: () => 'radio',
						}),
					}, { ...iconOptions, menuWidth: 'content' });
				}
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
				getIcon: () => symphonyIcon,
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
			const preferences = symphony.sidebarPreferences.read(reader);
			const projects = sortedProjects(projectList.read(reader), preferences)
				.map(project => ({
					element: {
						id: project.id, label: project.projectRecord.name, directory: project.directory,
						pinned: preferences.pinned.includes(project.id),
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
		this.sortAction?.focus();
		this.sortAction?.toggle(true);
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
	public backToProjects(): void {
		const previous = this.symphony.state.get().project?.id;
		this.symphony.selectProject(undefined);
		this.projectList.restoreProject(previous);
	}

	public get viewFilters() { return { query: this.query.get(), view: this.issueView.get(), projectQuery: this.projectList.searchQuery }; }
	private projectList!: SymphonyProjectList;
	private newIssue!: Button;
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
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IThemeService theme: IThemeService, @IStorageService storage: IStorageService,
	) {
		super('sessions.editor.symphony', theme, storage);
		this.dialogs = this._register(instantiation.createInstance(SymphonyDialogs));
	}

	public async showCreateProject(): Promise<boolean> {
		if (!await this.dialogs.newProject(this.projectDialogHost()) || this.isDisposed || !this.visible.get()) return false;
		this.newIssue.focus();
		return true;
	}

	public async runProjectAction(id: string, action: 'edit' | 'archive' | 'remove' | 'team'): Promise<void> {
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
			case 'archive':
			case 'remove': {
				const answer = await this.confirmations.confirm(action === 'archive' ? {
					message: localize('projects.archiveConfirm', 'Archive project "{0}"?', project.name),
					detail: localize('symphony.archiveProjectDetail', 'You can restore this project from Archived in Settings. Running tasks will continue.'),
					primaryButton: localize('projects.archive', 'Archive'),
				} : {
					message: localize('symphony.deleteProjectConfirm', 'Delete project "{0}"?', project.name),
					detail: localize('symphony.deleteProjectDetail', 'This permanently deletes the project and its local issues. Running tasks and sync will stop. GitHub issues, repositories and local files will be kept.'),
					primaryButton: localize('projects.delete', 'Delete'), destructive: true,
				});
				if (!answer.confirmed || !this.visible.get()) return;
				const changed = action === 'archive' ? await this.symphony.archiveProject(project) : await this.symphony.deleteProject(project);
				if (changed && this.visible.get() && this.domNode.ownerDocument.activeElement === this.domNode.ownerDocument.body) this.focus();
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
		const projectList = this.projectList = this._register(this.instantiation.createInstance(SymphonyProjectList, this.domNode, () => this.domNode.focus()));
		const toolbar = h(document, 'div', { className: 'ash-symphony-board-toolbar' });
		const views = h(document, 'div', { className: 'ash-symphony-views', attributes: { role: 'group', 'aria-label': localize('symphony.board.views', 'Issue views') } });
		const controls = h(document, 'div', { className: 'ash-symphony-controls' }, views, toolbar);
		this.domNode.append(controls);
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
		const filter = this._register(new SessionsSearchBox(toolbar, localize('symphony.filterIssues', 'Filter issues'), { leadingIcon: Lxicon.listFilter }));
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
		const menuRequest = this._register(new MutableDisposable<DisposableStore>());
		const projectId = derived(reader => this.symphony.state.read(reader).project?.id);
		this._register(autorun(reader => {
			projectId.read(reader);
			menuRequest.clear();
			filter.value = '';
			this.issueView.set(allIssues);
		}));
		const publish = async (id?: string): Promise<void> => {
			const state = this.symphony.state.get();
			const project = state.project?.projectRecord;
			if (!project) return;
			const local = publishableIssues(project, state.conversations);
			const issues = id ? local.filter(item => item.id === id) : local;
			if (await dialogs.publishIssues(host(), project, issues)) {
				status(localize('symphony.publishSuccess', 'Published to GitHub.'));
			}
		};
		const publishIssues = this._register(new Button(toolbar, {
			...defaultButtonStyles, label: localize('symphony.publishIssues', 'Publish issues'), presentation: 'secondary',
			icon: Lxicon.repoPush, onClick: () => publish(),
		}));
		publishIssues.element.setAttribute('aria-haspopup', 'dialog');
		const checking = h(document, 'span', { className: 'ash-symphony-muted', attributes: { role: 'status' } });
		checking.hidden = true;
		this._register(autorun(reader => {
			if (!this.inputActive.read(reader) || !this.visible.read(reader)) menuRequest.clear();
		}));
		const issueMenu = (trigger: HTMLButtonElement, id: string): boolean => {
			menuRequest.clear();
			const state = this.symphony.state.get();
			const project = state.project;
			const item = state.conversations.find(issue => issue.id === id);
			if (!project || !item) return false;
			const keyboard = trigger.matches(':focus-visible');
			const show = (actions: IAction[]) => this.menus.showContextMenu({
				getAnchor: () => trigger, menuTarget: { element: trigger, getExpandedTrigger: () => trigger },
				autoSelectFirstItem: keyboard, iconPlacement: 'none', getActions: () => actions,
			});
			if (publishableIssues(project.projectRecord, [item]).length) {
				const label = localize('symphony.publishToGitHub', 'Publish to GitHub');
				show([{ id: 'symphony.publish', label, tooltip: label, enabled: !state.loading, run: () => publish(id) }]);
				return true;
			}
			const target = issueTarget(project, item);
			const url = item.issueUrl;
			if (!target || !url || state.loading) return false;
			// Only request viewer permissions for an explicit action, never on the one-second board refresh.
			const request = menuRequest.value = new DisposableStore();
			checking.textContent = localize('symphony.checkingPermissions', 'Checking GitHub permissions…');
			checking.hidden = false;
			trigger.setAttribute('aria-busy', 'true');
			request.add(toDisposable(() => {
				checking.hidden = true;
				trigger.removeAttribute('aria-busy');
			}));
			request.add(addDisposableListener(document, 'pointerdown', () => menuRequest.clear(), true));
			request.add(addDisposableListener(document, 'keydown', () => menuRequest.clear(), true));
			const execute = async (action: IssueAction, editor: SymphonyIssueEditor): Promise<void> => {
				if (this.isDisposed || !this.visible.get() || projectId.get() !== project.id) return;
				let saved: boolean;
				switch (action) {
					case 'open':
						await this.opener.open(url, { openExternal: true });
						return;
					case 'edit':
						saved = await dialogs.editIssue(host(), item.identifier, target, editor);
						break;
					case 'labels':
					case 'assignees':
						saved = await dialogs.editIssueList(host(), item.identifier, target, editor, action);
						break;
					case 'close':
					case 'reopen': {
						const close = action === 'close';
						const answer = await this.confirmations.confirm({
							message: close ? localize('symphony.confirmClose', 'Close {0} on GitHub?', item.identifier)
								: localize('symphony.confirmReopen', 'Reopen {0} on GitHub?', item.identifier),
							detail: close ? localize('symphony.closeEffect', 'Closing this issue also stops its running task.')
								: localize('symphony.reopenEffect', 'This issue may be dispatched again if automatic dispatch is enabled.'),
							primaryButton: close ? localize('symphony.closeIssue', 'Close issue') : localize('symphony.reopenIssue', 'Reopen issue'),
						});
						if (!answer.confirmed || this.isDisposed || projectId.get() !== project.id) return;
						saved = await this.symphony.updateIssue(target, editor.revision, { state: close ? 'closed' : 'open' });
						break;
					}
				}
				if (saved && !this.isDisposed) status(localize('symphony.issueSaved', 'Updated {0} on GitHub.', item.identifier));
			};
			void this.symphony.readIssue(target, cancelOnDispose(request)).then(editor => {
				if (request.isDisposed || !trigger.isConnected || projectId.get() !== project.id) return;
				if ((trigger.dataset.conversation ?? this.selectedTask()?.id) !== id) return;
				show(issueActions(editor, action => execute(action, editor).catch(error => this.reportError(error))));
			}).catch(error => {
				if (!request.isDisposed) this.reportError(error);
			}).finally(() => { if (menuRequest.value === request) menuRequest.clear(); });
			return true;
		};
		const newIssue = this.newIssue = this._register(new Button(toolbar, {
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
			const pulled = await dialogs.pullIssues(host(), record, source?.label, defaultDirectory(), source?.workflow);
			if (pulled && this.visible.get() && this.symphony.state.get().project?.id === project.id) filter.value = '';
		};
		const pullMenu = this._register(new MutableDisposable<DropdownMenu>());
		const pull = this._register(new Button(firstIssueActions, {
			...defaultButtonStyles, label: pullIssuesLabel, presentation: 'secondary', icon: Lxicon.repoPull,
			onClick: () => {
				const project = this.symphony.state.get().project;
				if (project && !pullMenu.value) return pullFrom(project, pullSources(project)[0]);
			},
		}));
		const pullActions = (): IAction[] => {
			const project = this.symphony.state.get().project;
			if (!project) return [];
			return pullSources(project).map(source => ({
				id: source.workflow?.id ?? source.label, label: source.label, tooltip: source.workflow?.directory ?? source.label,
				enabled: !source.workflow?.pullRequested, run: () => pullFrom(project, source),
			}));
		};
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
			issueMenu,
			columnMenu: (trigger, id) => new DropdownMenu(trigger, [{
				id: 'symphony.hideColumn', label: localize('symphony.board.hide', 'Hide column'), tooltip: '', enabled: true, run: () => setColumn(id, false),
			}], textMenuProvider(this.menus)),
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
		const more = this._register(new Button(actions, {
			...defaultButtonStyles, label: localize('symphony.moreIssueActions', 'More issue actions'),
			icon: Lxicon.ellipsis, iconOnly: true, presentation: 'secondary',
			onClick: () => {
				const item = this.selectedTask();
				if (item) issueMenu(more.element, item.id);
			},
		}));
		more.element.setAttribute('aria-haspopup', 'menu');
		actions.append(checking);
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
			board.update(layout, display, project?.projectRecord.name ?? '', state.selected, requestsFor);
			const showProjects = state.canCreateProject && !project;
			projectList.element.hidden = !showProjects;
			this.domNode.classList.toggle('show-projects', showProjects);
			controls.hidden = !project;
			views.hidden = !hasIssues;
			agent.hidden = !hasIssues || !this.symphony.projectCatalog;
			agent.enabled = !state.loading;
			this.domNode.classList.toggle('has-project', !!project);
			filter.element.hidden = !hasIssues;
			const localIssues = project ? publishableIssues(project.projectRecord, issues) : [];
			publishIssues.hidden = !localIssues.length;
			publishIssues.enabled = more.enabled = !state.loading;
			newIssue.enabled = !!project && !state.loading;
			firstIssueActions.hidden = !firstIssue;
			// Keep a single pair of controls when the first issue moves them into the toolbar.
			const actions = firstIssue ? firstIssueActions : toolbar;
			if (newIssue.element.parentElement !== actions || pull.element.parentElement !== actions) {
				if (firstIssue) actions.append(newIssue.element, pull.element);
				else agent.element.before(publishIssues.element, pull.element, newIssue.element);
			}
			if (project) {
				const sources = pullSources(project);
				const pulling = sources.length > 0 && sources.every(source => source.workflow?.pullRequested);
				const label = pulling ? pullingIssuesLabel : pullIssuesLabel;
				if (pull.label !== label) pull.label = label;
				pull.enabled = !state.loading && !pulling;
				if (sources.length > 1) {
					pullMenu.value ??= new DropdownMenu(pull.element, pullActions, this.menus);
				} else {
					pullMenu.clear();
					pull.element.setAttribute('aria-haspopup', 'dialog');
					pull.element.removeAttribute('aria-expanded');
				}
			} else {
				pullMenu.clear();
			}
			let message = '';
			if (firstIssue) message = noIssuesLabel;
			else if (noMatches) message = filterText || view.scope !== 'all' ? localize('symphony.noMatchingIssues', 'No matching issues.')
				: localize('symphony.display.onlySubIssues', 'All issues are hidden. Turn on Show sub-issues in Display options.');
			else if (!project && !showProjects) {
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
			more.hidden = !item || (!localIssues.includes(item) && !(item.issueUrl && issueTarget(project, item)));
			heading.textContent = item?.title ?? '';
			const workflow = item && workflows.get(item.workflowId);
			metadata.textContent = item ? [sourceLabel(item, workflow), workflow && workflowLabel(workflow, item), item.identifier, item.issueState, metrics(item), ...item.labels].filter(Boolean).join(' · ') : '';
			description.textContent = state.description;
			description.hidden = !state.description;
			pause.hidden = !item || ['paused', 'completed', 'stopping'].includes(item.status);
			const fromTracker = item?.issueState !== undefined;
			approve.hidden = !item?.pendingPlanTurnId;
			approve.enabled = !state.loading && !!item && state.messages.some(message => message.role === 'assistant');
			resume.hidden = !item || !['paused', 'completed'].includes(item.status)
				|| (fromTracker && item.stage === 'done');
			resume.label = item?.pendingPlanTurnId ? localize('symphony.replan', 'Revise plan') : item?.stage === 'todo' ? localize('symphony.dispatchIssue', 'Dispatch issue') : localize('symphony.resume', 'Resume');
			complete.hidden = !item || !!item.pendingPlanTurnId || item.stage === 'done'
				|| ((item.planFirst ?? workflow?.planFirst) === true && item.status !== 'completed')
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
		if (!this.projectList.element.hidden) this.projectList.focus();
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
export function symphonyAccessibleContent(service: ISymphonyService, github: IGitHubService, filter?: SymphonyMonitorEditor['viewFilters']): string {
	const state = service.state.get();
	if (state.canCreateProject && !state.project) {
		const projects = sortedProjects(state.projects, service.sidebarPreferences.get(), filter?.projectQuery);
		const empty = state.projects.length ? localize('projects.noMatches', 'No matching projects.') : localize('projects.noProjects', 'No projects');
		const counts = projectIssueCounts(projects, state.conversations);
		const names = projects.length ? projects.map(({ projectRecord }) => [projectRecord.name, ...issueCountLabels(counts.get(projectRecord.id)!)].join(' · ')) : [empty];
		return [localize('symphony.projects', 'Projects'), ...names, state.error].filter(Boolean).join('\n');
	}
	const { project } = state;
	if (!project) return state.error ?? (state.loaded ? projectsUnavailableMessage() : '');
	const issues = projectIssues(state.conversations, project);
	const display = service.display.get();
	const layout = layoutIssues(project, issues, display, filter?.query ?? '', filter?.view);
	const item = layout.items.find(item => item.id === state.selected);
	const lanes = !issues.length ? [noIssuesLabel] : !layout.matched ? [localize('symphony.noMatchingIssues', 'No matching issues.')] : [];
	if (layout.visible) {
		lanes.push(...accessibleIssues(layout, display, project.projectRecord.name, item => item.sessionId ? github.getSessionPullRequests(item.sessionId) : []));
	}
	const requests = item?.sessionId ? github.getSessionPullRequests(item.sessionId).map(getPullRequestLabel) : [];
	return [project.projectRecord.name, state.error, ...project.workflows.map(workflow => [sourceName(workflow), workflow.error].filter(Boolean).join('\n')),
	...lanes, item?.title, item && metrics(item), item?.error, item && state.description, ...requests, ...(item ? state.messages : []).map(message =>
		[message.role === 'user' ? localize('symphony.you', 'You') : localize('symphony.assistant', 'Assistant'), message.text].join('\n'))].filter(Boolean).join('\n\n');
}
