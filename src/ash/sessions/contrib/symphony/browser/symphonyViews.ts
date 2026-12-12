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
import { ScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, derived, observableValue } from '../../../../base/common/observable.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { localize } from '../../../../nls.js';
import { AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { createActionViewItem } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { MenuWorkbenchToolBar, type IMenuWorkbenchToolBarOptions } from '../../../../platform/actions/browser/toolbar.js';
import { SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService, IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import type { SymphonyBoardStage, SymphonyConversation, SymphonyControl, SymphonyProjectDetails, SymphonyStatus, SymphonyWorkflow } from '../../../../platform/symphony/common/symphonyService.js';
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
import { Menus } from '../../../browser/menus.js';
import { SidebarTree } from '../../../browser/parts/sidebar/sidebarTree.js';
import { SymphonyDialogs } from './symphonyDialogs.js';
import { SymphonyEmptyView, symphonyWelcomeHelp } from './symphonyEmptyView.js';
import { InSymphonyContext, SymphonyCanCreateProjectContext, SymphonyProjectCommands, SymphonyProjectPinnedContext, SymphonyProjectSortContext } from './symphonyProjectCommands.js';
import { ISymphonyService, projectIssues, type SymphonyProject } from './symphonyService.js';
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

function pathName(path: string): string {
	return path.split(/[\\/]/u).filter(Boolean).at(-1) || path;
}

function dispatchLabel(workflow: SymphonyWorkflow): string {
	if (!workflow.enabled) return localize('symphony.dispatchPaused', 'Dispatch paused');
	if (workflow.tracker === 'local') return localize('symphony.dispatchEnabled', 'Dispatch active');
	return workflow.autoDispatch ? localize('symphony.autoDispatch', 'Automatic dispatch') : localize('symphony.manualDispatch', 'Manual dispatch');
}

function workflowName(workflow: SymphonyWorkflow): string {
	return workflow.builtin ? builtinWorkflowName() : pathName(workflow.path);
}

function builtinWorkflowName(): string { return localize('symphony.builtinWorkflow', 'Built-in local workflow'); }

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
		@IConfigurationService private readonly configuration: IConfigurationService,
		@ISessionsService private readonly sessions: ISessionsService,
		@ISessionsManagementService private readonly sessionCatalog: ISessionsManagementService,
		@IGitHubService private readonly github: IGitHubService,
		@IEditorService private readonly editors: IEditorService,
		@IOpenerService private readonly opener: IOpenerService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@INotificationService private readonly notifications: INotificationService,
		@IFileDialogService files: IFileDialogService,
		@IDialogService private readonly confirmations: IDialogService,
		@ILayoutService private readonly layoutService: ILayoutService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IThemeService theme: IThemeService, @IStorageService storage: IStorageService,
	) {
		super('sessions.editor.symphony', theme, storage);
		this.dialogs = this._register(new SymphonyDialogs(symphony, files));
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
		const title = h(document, 'h1', { attributes: { 'aria-live': 'polite' } });
		const dispatch = h(document, 'p', { className: 'ash-symphony-muted' });
		const toolbar = h(document, 'div', { className: 'ash-symphony-board-toolbar' });
		header.append(h(document, 'div', {}, title, dispatch), toolbar);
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
		const board = this._register(new SymphonyBoard(this.domNode, id => this.symphony.select(id)));
		const dialogs = this.dialogs;
		const host = () => this.projectDialogHost();
		const createIssue = async (): Promise<void> => {
			const project = this.symphony.state.get().project;
			if (!project) return;
			const workspace = selectionFromWorkspace(this.workspace.getWorkspace());
			const workflows = project.workflows.map(workflow => ({ id: workflow.id, label: workflowName(workflow) }));
			if (await dialogs.newIssue(host(), {
				workflows, defaultWorkflowLabel: builtinWorkflowName(), projectRecord: project.projectRecord,
				defaultDirectory: project.directory ?? (workspace.type === 'local' ? workspace.root : ''),
			}) && this.visible.get()) {
				clearFilters();
				board.focusCard(this.symphony.state.get().selected);
			}
		};
		const onImport = async () => {
			const project = this.symphony.state.get().project;
			if (project && await dialogs.importWorkflow(host(), project.projectRecord) && this.visible.get()) {
				clearFilters();
				(newIssue.hidden ? emptyCreate : newIssue).focus();
			}
		};
		const manage = this._register(new Button(toolbar, {
			...defaultButtonStyles, label: localize('symphony.manageWorkflows', 'Manage workflows'), presentation: 'secondary', icon: Lxicon.chevronDown,
			onClick: () => {
				const project = this.symphony.state.get().project;
				if (!project) return;
				const workflows = project.workflows;
				const actions = (workflow: SymphonyWorkflow) => Separator.join(workflow.tracker === 'github' ? [{
					id: 'symphony.pullIssues',
					label: workflow.pullRequested ? localize('symphony.pullingIssues', 'Pulling issues…') : localize('symphony.pullIssues', 'Pull issues'),
					tooltip: '', enabled: !workflow.pullRequested, run: () => this.symphony.pull(workflow.id),
				}] : [], [{
					id: 'symphony.toggleDispatch',
					label: workflow.enabled ? localize('symphony.disableWorkflow', 'Pause dispatch') : localize('symphony.enableWorkflow', 'Resume dispatch'),
					tooltip: workflow.enabled ? localize('symphony.dispatchHint', 'Pausing dispatch keeps current conversations running.') : '',
					enabled: true, run: () => this.symphony.enable(workflow.id, !workflow.enabled),
				}], [{
					id: 'symphony.copyWorkflowPath',
					label: workflow.builtin ? localize('symphony.copyExecutionFolder', 'Copy execution folder') : localize('symphony.copyWorkflowPath', 'Copy workflow path'),
					tooltip: '', enabled: true, run: () => this.clipboard.writeText(workflow.path),
				}]);
				this.menus.showContextMenu({
					getAnchor: () => manage.element,
					getActions: () => Separator.join(
						workflows.length === 1 ? actions(workflows[0]) : workflows.map(workflow =>
							new SubmenuAction(workflow.id, localize('symphony.workflowMenuLabel', '{0} · {1}', workflowName(workflow), dispatchLabel(workflow)), actions(workflow))),
						[{ id: 'symphony.importWorkflow', label: localize('symphony.importWorkflowMenu', 'Import workflow...'), tooltip: '', enabled: true, run: onImport }],
					),
				});
			},
		}));
		manage.element.setAttribute('aria-haspopup', 'menu');
		const projectActionsLabel = localize('symphony.projectActions', 'Project actions');
		const projectActions = this._register(this.instantiation.createInstance(MenuWorkbenchToolBar, toolbar, Menus.SymphonyProjectHeaderToolbar, {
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
		const importLabel = localize('symphony.importWorkflow', 'Import workflow');
		const importInToolbar = this._register(new Button(toolbar, { ...defaultButtonStyles, label: importLabel, presentation: 'secondary', onClick: onImport }));
		const newIssueLabel = localize('symphony.newIssue', 'New issue');
		const newIssue = this._register(new Button(toolbar, { ...defaultButtonStyles, label: newIssueLabel, presentation: 'primary', icon: Lxicon.add, onClick: createIssue }));
		const empty = h(document, 'section', { className: 'ash-symphony-empty', attributes: { 'aria-label': localize('symphony.boardStatus', 'Board status') } });
		const emptyHeading = h(document, 'h2', { attributes: { 'aria-live': 'polite' } });
		empty.append(emptyHeading);
		const emptyActions = h(document, 'div', { className: 'ash-symphony-actions' });
		empty.append(emptyActions);
		const emptyCreate = this._register(new Button(emptyActions, { ...defaultButtonStyles, label: newIssueLabel, presentation: 'primary', onClick: createIssue }));
		const importInEmpty = this._register(new Button(emptyActions, { ...defaultButtonStyles, label: importLabel, presentation: 'secondary', onClick: onImport }));
		const clear = this._register(new Button(emptyActions, {
			...defaultButtonStyles, label: localize('symphony.clearFilter', 'Clear filter'), presentation: 'secondary',
			onClick: () => { clearFilters(); filter.focus(); },
		}));
		const details = h(document, 'section', { className: 'ash-symphony-details', attributes: { 'aria-label': localize('symphony.issueDetails', 'Issue details') } });
		const error = h(document, 'p', { className: 'ash-symphony-error', attributes: { role: 'status' } });
		this.domNode.append(error, empty, details);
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
			const hasIssues = issues.length > 0;
			const canCreate = !!project;
			const noMatches = hasIssues && !filtered.length;
			board.update(filtered, state.selected, workflows, requestsFor);
			board.setVisible(filtered.length > 0);
			const welcome = state.showWelcome;
			if (welcome && !this.welcome.value) {
				this.welcome.value = this.instantiation.createInstance(SymphonyEmptyView, this.domNode, () => {
					if (!this.isDisposed && this.visible.get()) {
						clearFilters();
						emptyCreate.focus();
					}
				});
			} else if (!welcome) {
				this.welcome.clear();
			}
			header.hidden = !project;
			updateText(title, project?.projectRecord.name ?? '');
			title.title = project?.directory ?? '';
			const [workflow] = workflows.size === 1 ? workflows.values() : [];
			updateText(dispatch, workflow ? dispatchLabel(workflow) : '');
			dispatch.hidden = !workflow;
			filter.element.hidden = source.element.hidden = !hasIssues;
			manage.hidden = !workflows.size;
			importInToolbar.hidden = !manage.hidden || !hasIssues;
			manage.enabled = importInToolbar.enabled = canCreate && !state.loading;
			newIssue.hidden = !canCreate || !hasIssues;
			newIssue.enabled = emptyCreate.enabled = canCreate && !state.loading;
			empty.hidden = welcome || !!filtered.length;
			updateText(emptyHeading, noMatches ? localize('symphony.noMatchingIssues', 'No matching issues.')
				: project ? localize('symphony.noIssues', 'No issues yet')
					: state.loaded && !welcome ? projectsUnavailableMessage()
						: this.symphony.available && !state.error ? localize('symphony.loadingBoard', 'Loading issues…') : '');
			importInEmpty.hidden = !canCreate || hasIssues || !manage.hidden;
			importInEmpty.enabled = !state.loading;
			emptyCreate.hidden = !canCreate || hasIssues;
			clear.hidden = !noMatches;
			const item = filtered.find(item => item.id === state.selected);
			details.hidden = !item;
			heading.textContent = item?.title ?? '';
			metadata.textContent = item ? [item.identifier, item.issueState, metrics(item, boardStatus(item)), ...item.labels].filter(Boolean).join(' · ') : '';
			description.textContent = state.description;
			description.hidden = !state.description;
			pause.hidden = !item || ['paused', 'completed', 'stopping'].includes(item.status);
			const fromTracker = item?.issueState !== undefined;
			resume.hidden = !item || !['paused', 'completed'].includes(item.status) || (fromTracker && ['inReview', 'done'].includes(item.stage));
			resume.label = item?.stage === 'todo' ? localize('symphony.dispatchIssue', 'Dispatch issue') : localize('symphony.resume', 'Resume');
			complete.hidden = !item || item.stage === 'done' || (fromTracker && (item.status === 'completed' || (item.stage === 'todo' && item.status === 'paused')));
			complete.label = fromTracker ? localize('symphony.stopExecution', 'Stop execution') : localize('symphony.complete', 'Complete');
			openConversation.hidden = !item?.threadId || !item.sessionId;
			openIssue.hidden = !item?.issueUrl;
			attach.hidden = !item?.sessionId;
			pause.enabled = resume.enabled = complete.enabled = !state.loading;
			const workflowErrors = project?.workflows.flatMap(workflow => workflow.error
				? [localize('symphony.workflowError', '{0}: {1}', workflowName(workflow), workflow.error)] : []) ?? [];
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

const boardStages: readonly SymphonyBoardStage[] = ['todo', 'inProgress', 'attention', 'inReview', 'done'];

function stageLabel(stage: SymphonyBoardStage): string {
	switch (stage) {
		case 'todo': return localize('symphony.board.todo', 'To do');
		case 'inProgress': return localize('symphony.board.inProgress', 'In progress');
		case 'attention': return localize('symphony.board.attention', 'Needs attention');
		case 'inReview': return localize('symphony.board.inReview', 'In review');
		case 'done': return localize('symphony.board.done', 'Done');
	}
}

function sourceLabel(item: SymphonyConversation, workflow: SymphonyWorkflow | undefined): string {
	if (item.issueState === undefined) return localize('symphony.localIssue', 'Local issue');
	return workflow?.tracker === 'github' ? 'GitHub' : '';
}

function matchesIssue(item: SymphonyConversation, workflow: SymphonyWorkflow | undefined, filter: string): boolean {
	return !filter || [item.title, item.identifier, item.issueState, sourceLabel(item, workflow), workflow?.path, ...item.labels]
		.some(value => value?.toLocaleLowerCase().includes(filter));
}

function boardStatus(item: SymphonyConversation): string {
	if (item.stage === 'todo' && item.status === 'paused') return localize('symphony.backlog', 'Backlog');
	if (item.stage === 'attention' && item.status === 'completed') return localize('symphony.stopped', 'Stopped');
	if (item.stage === 'inReview' && item.status === 'completed') return localize('symphony.runFinished', 'Run finished');
	return statusLabel(item.status);
}

class SymphonyBoard extends Disposable {
	private readonly element: HTMLElement;
	private readonly columns = new Map<SymphonyBoardStage, { list: HTMLUListElement; count: HTMLElement; }>();
	private readonly cards = new Map<string, {
		row: HTMLLIElement; button: HTMLButtonElement; reference: HTMLElement; title: HTMLElement; status: HTMLElement; pullRequest: HTMLElement;
	}>();
	private readonly intersection: IntersectionObserver | undefined;
	private readonly visible = observableValue<ReadonlySet<string>>(this, new Set());
	readonly visibleCards = this.visible;

	constructor(parent: HTMLElement, select: (id: string) => void) {
		super();
		const document = parent.ownerDocument;
		const board = this.element = h(document, 'div', {
			className: 'ash-symphony-board', attributes: { role: 'region', 'aria-label': localize('symphony.issueBoard', 'Issue board') },
			properties: { tabIndex: 0 },
		});
		parent.append(board);
		for (const stage of boardStages) {
			const label = stageLabel(stage);
			const count = h(document, 'span', { className: 'ash-symphony-muted' });
			const heading = h(document, 'h2', { className: 'ash-symphony-column-heading' }, label, count);
			const list = h(document, 'ul', { className: 'ash-symphony-column-list', attributes: { 'aria-label': label } });
			board.append(h(document, 'section', { className: 'ash-symphony-column', attributes: { 'data-stage': stage } }, heading, list));
			this.columns.set(stage, { list, count });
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

	setVisible(visible: boolean): void { this.element.hidden = !visible; }

	focusCard(id: string | undefined): void { if (id) this.cards.get(id)?.button.focus(); }


	update(items: readonly SymphonyConversation[], selected: string | undefined, workflows: ReadonlyMap<string, SymphonyWorkflow>, requestsFor: (item: SymphonyConversation) => readonly IResolvedSessionPullRequest[]): void {
		const ids = new Set(items.map(item => item.id));
		const visible = this.visible.get();
		if ([...visible].some(id => !ids.has(id))) this.visible.set(new Set([...visible].filter(id => ids.has(id))));
		for (const [id, card] of this.cards) {
			if (ids.has(id)) continue;
			this.intersection?.unobserve(card.button);
			this.cards.delete(id);
			card.row.remove();
		}
		const counts = new Map<SymphonyBoardStage, number>();
		for (const item of items) {
			const list = this.columns.get(item.stage)!.list;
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
				const restore = card.button === list.ownerDocument.activeElement;
				list.append(card.row);
				if (restore) card.button.focus({ preventScroll: true });
			}
			const requests = requestsFor(item);
			const prLabel = requests[0] ? getPullRequestLabel(requests[0]) : '';
			updateText(card.title, item.title);
			updateText(card.reference, [sourceLabel(item, workflows.get(item.workflowId)), item.identifier].filter(Boolean).join(' · '));
			updateText(card.status, [item.issueState, boardStatus(item), item.priority ? localize('symphony.priority', 'P{0}', item.priority) : undefined].filter(Boolean).join(' · '));
			card.pullRequest.hidden = !prLabel;
			updateText(card.pullRequest, requests.length > 1 ? localize('symphony.morePullRequests', '{0} (+{1})', prLabel, requests.length - 1) : prLabel);
			card.pullRequest.title = requests.map(getPullRequestLabel).join('\n');
			const isSelected = item.id === selected;
			card.button.classList.toggle('selected', isSelected);
			card.button.setAttribute('aria-pressed', String(isSelected));
			counts.set(item.stage, (counts.get(item.stage) ?? 0) + 1);
		}
		for (const [stage, column] of this.columns) {
			updateText(column.count, String(counts.get(stage) ?? 0));
		}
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
	const lanes = boardStages.map(stage => [stageLabel(stage), ...issues.filter(item => item.stage === stage).map(item =>
		[item.identifier, item.title, item.issueState, boardStatus(item)].filter(Boolean).join(' · '))].join('\n'));
	const requests = item?.sessionId ? github.getSessionPullRequests(item.sessionId).map(getPullRequestLabel) : [];
	return [project.projectRecord.name, state.error, ...project.workflows.map(workflow => [workflow.path, workflow.error].filter(Boolean).join('\n')),
	...lanes, item?.title, item && metrics(item, boardStatus(item)), item?.error, state.description, ...requests, ...state.messages.map(message =>
		[message.role === 'user' ? localize('symphony.you', 'You') : localize('symphony.assistant', 'Assistant'), message.text].join('\n'))].filter(Boolean).join('\n\n');
}
