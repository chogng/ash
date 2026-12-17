import { addDisposableListener, h, stopEvent } from '../../../../base/browser/dom.js';
import { ButtonActionViewItem, type ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { textMenuProvider } from '../../../../base/browser/contextmenu.js';
import { ActionWidgetDropdown } from '../../../../platform/actionWidget/browser/actionWidgetDropdown.js';
import { IActionWidgetService } from '../../../../platform/actionWidget/browser/actionWidget.js';
import { Action, type IAction } from '../../../../base/common/actions.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { combinedDisposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, observableFromEvent } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenusRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IProjectService } from '../../../../platform/projects/common/projectService.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { EditorInputCapabilities } from '../../../../workbench/common/editor.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { Menus } from '../../../browser/menus.js';
import { startRowRename } from '../../sessions/browser/views/sessionsListActions.js';
import { projectNameLabel, validateProjectName } from './projectName.js';
import { CREATE_PROJECT_COMMAND, renameProject } from './projectsActions.js';
import { ActivityBarItemContext, AgentWindowModeContext } from '../../../common/contextkeys.js';
import { entryOpenOptions, pointerNavigation, IAgentWindowService } from '../../../services/agentWindow/common/agentWindowService.js';
import { groupChatList, IChatListCatalog } from '../../chat/browser/chatListModel.js';
import { CODE_NAVIGATION_CONTAINER_ID, SessionsView } from '../../sessions/browser/views/sessionsView.js';
import { ProjectsEditor } from './projectsEditor.js';
import { IProjectsViewService } from './projectsViewService.js';

const ProjectsInChatContext = ContextKeyExpr.notEquals(AgentWindowModeContext.key, 'code');
const showProjectsCommand = 'sessions.show.projects';

CommandsRegistry.register(showProjectsCommand, (accessor, source) =>
	accessor.get(IAgentWindowService).openEntry(
		{
			id: 'projects',
			activityContext: 'sessions.activity.projectsSelected',
			content: 'editor',
			showEditorTabs: false,
			restoreCommand: showProjectsCommand,
			editorInput: {
				resource: URI.from({ scheme: 'ash-projects', path: '/page' }),
				label: localize('projects.title', 'Projects'),
				showBreadcrumbs: false,
				readOnly: true,
				capabilities: EditorInputCapabilities.CannotClose,
			},
		},
		undefined,
		entryOpenOptions(source),
	),
);

export async function revealProjectsEditor(editor: IEditorPart, commands: ICommandService): Promise<ProjectsEditor | undefined> {
	if (!(editor.activePane instanceof ProjectsEditor) || !editor.activePane.isVisible()) {
		await commands.executeCommand(showProjectsCommand);
	}
	const pane = editor.activePane;
	return pane instanceof ProjectsEditor && pane.isVisible() ? pane : undefined;
}

export async function revealCodeProjectCreationTarget(views: IViewsService): Promise<SessionsView | undefined> {
	const id = CODE_NAVIGATION_CONTAINER_ID + '.view';
	const view = views.isViewVisible(id) ? views.getViewWithId(id) : await views.openView(id);
	if (view instanceof SessionsView && view.isVisible()) return view;
}

const projectSelected = 'sessions.projectSelected';
const backToProjects = 'sessions.projects.backToList';
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: backToProjects,
			title: localize2('projects.title', 'Projects'),
			menu: { id: Menus.TitleBarCenterLeft, group: 'navigation', when: ContextKeyExpr.and(ContextKeyExpr.has('sessions.activity.projectsSelected'), ContextKeyExpr.has(projectSelected)) },
		});
	}

	override run(accessor: ServicesAccessor): void {
		const pane = accessor.get(IEditorPart).activePane;
		if (pane instanceof ProjectsEditor && pane.isVisible()) pane.backToProjects();
	}
});

class ProjectBreadcrumbs extends ButtonActionViewItem {
	constructor(
		action: IAction, options: ActionViewItemOptions,
		@IEditorPart private readonly editor: IEditorPart,
		@IProjectService private readonly projects: IProjectService,
		@INotificationService private readonly notifications: INotificationService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IActionWidgetService private readonly widgets: IActionWidgetService,
	) {
		super(action, { ...options, iconOnly: false, buttonPresentation: 'quiet' });
	}

	override render(container: HTMLElement): void {
		const document = container.ownerDocument;
		const trail = h(document, 'nav', {
			className: 'ash-projects-breadcrumbs',
			attributes: { 'aria-label': localize('projects.breadcrumbs', 'Project breadcrumbs') },
		});
		container.append(trail);
		super.render(trail);
		const activePane = observableFromEvent(this, this.editor.onDidChangeEditors, () => this.editor.activePane);
		const switchLabel = localize('projects.switch', 'Switch project');
		const searchLabel = localize('projects.search', 'Search projects');
		const switcher = this._register(new ActionWidgetDropdown(trail, {
			label: '', ariaLabel: switchLabel,
			buttonOptions: { icon: Lxicon.chevronRightCompact, iconOnly: true, presentation: 'quiet', size: 'standard', title: switchLabel },
			actionProvider: {
				getActions: () => {
					const pane = activePane.get();
					return pane instanceof ProjectsEditor ? pane.getProjectChoices() : [];
				},
			},
			listOptions: {
				className: 'ash-project-switcher', presentation: 'details', menuIconPlacement: 'leading-with-trailing-check',
				showFilter: true, focusFilterOnOpen: true, ariaLabel: searchLabel, filterPlaceholder: searchLabel,
				minWidth: 256, maxWidth: 360,
				filterStatus: count => count ? localize('projects.matchCount', 'Projects ({0})', count) : localize('projects.noMatches', 'No matching projects.'),
			},
		}, this.widgets));
		switcher.element.classList.add('ash-titlebar-interactive-region');
		const current = h(document, 'span', { className: 'ash-titlebar-interactive-region', attributes: { 'aria-current': 'page' } });
		const menuHost = h(document, 'span', { className: 'ash-action-view-item icon ash-titlebar-interactive-region' });
		trail.append(current, menuHost);
		this._register(getHoverDelegate().setupDelayedHover(current, () => {
			const name = current.textContent ?? '';
			if (!current.classList.contains('editable')) return { content: name };
			const hint = localize('projects.renameHint', 'Double-click to rename');
			return { content: current.scrollWidth > current.clientWidth ? `${name}\n${hint}` : hint };
		}));
		const edit = this._register(new MutableDisposable<DisposableStore>());
		const action = this._register(new Action('projects.titleMenu', localize('projects.titleMenu', 'Project menu')));
		action.icon = Lxicon.chevronDownCompact;
		action.tooltip = action.label;
		const menu = this._register(new DropdownMenuActionViewItem(action, () => {
			const pane = activePane.get();
			if (!(pane instanceof ProjectsEditor)) return [];
			const id = pane.projectTitle.get()?.id;
			return pane.getTitleActions(beginRename, () => {
				if (!trail.isConnected || activePane.get() !== pane || pane.projectTitle.get()?.id !== id) return false;
				menu.focus();
				return true;
			});
		}, textMenuProvider(this.menus), { iconOnly: true, buttonPresentation: 'quiet' }));
		menu.render(menuHost);
		const beginRename = () => {
			const pane = activePane.get();
			const title = pane instanceof ProjectsEditor ? pane.projectTitle.get() : undefined;
			const target = title?.rename;
			if (!title || title.busy || !target || edit.value) return;
			menu.hide();
			const store = edit.value = new DisposableStore();
			const controller = new AbortController();
			current.hidden = menuHost.hidden = true;
			store.add(toDisposable(() => {
				controller.abort();
				current.hidden = false;
				menuHost.hidden = !title.hasActions;
			}));
			startRowRename(trail, store, this.notifications, {
				name: title.name, label: projectNameLabel(), validate: validateProjectName,
				rename: name => renameProject(this.projects, target, name, controller.signal),
				finish: restoreFocus => {
					if (edit.value !== store) return;
					edit.clear();
					if (restoreFocus) menu.focus();
				},
			});
		};
		this._register(addDisposableListener(current, 'dblclick', beginRename));
		this._register(addDisposableListener(trail, 'keydown', event => {
			if (edit.value || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
			if (event.key === 'ArrowRight' && event.target === this.button.element && !switcher.element.disabled) {
				stopEvent(event);
				switcher.focus();
			} else if (event.target === switcher.element && event.key === 'ArrowRight' && action.enabled) {
				stopEvent(event);
				menu.focus();
			} else if (event.key === 'ArrowLeft' && menuHost.contains(document.activeElement)) {
				stopEvent(event);
				switcher.focus();
			} else if (event.target === switcher.element && event.key === 'ArrowLeft') {
				stopEvent(event);
				this.focus();
			}
		}));
		let projectId: string | undefined;
		this._register(autorun(reader => {
			const pane = activePane.read(reader);
			const title = pane instanceof ProjectsEditor ? pane.projectTitle.read(reader) : undefined;
			if (projectId !== title?.id || title?.busy) {
				switcher.hide();
				menu.hide();
				edit.clear();
			}
			projectId = title?.id;
			switcher.element.hidden = !title;
			switcher.setEnabled(!!title && !title.busy);
			action.enabled = !!title?.hasActions && !title.busy;
			current.hidden = !title || !!edit.value;
			menuHost.hidden = !title?.hasActions || !!edit.value;
			current.textContent = title?.name ?? '';
			current.classList.toggle('editable', action.enabled && !!title?.rename);
		}));
	}
}

registerWorkbenchContribution('sessions.projects.titleBar', WorkbenchPhase.BlockRestore, accessor => {
	const projects = accessor.get(IProjectsViewService);
	const selected = accessor.get(IContextKeyService).createKey<boolean>(projectSelected, false);
	return combinedDisposable(
		autorun(reader => {
			const state = projects.state.read(reader);
			selected.set(state.selectedId !== undefined || state.conversationProjectId !== undefined);
		}),
		accessor.get(IActionViewItemService).register(Menus.TitleBarCenterLeft, backToProjects, (action, options, instantiation) =>
			instantiation.createInstance(ProjectBreadcrumbs, action, options)),
	);
});

const openProjectsCommand = 'sessions.open.projects';

MenusRegistry.appendMenuItem(Menus.ActivityBarItemToolbar, {
	command: { id: CREATE_PROJECT_COMMAND, title: localize2('projects.newProject', 'New project'), icon: Lxicon.add },
	group: 'navigation',
	when: ActivityBarItemContext.isEqualTo(openProjectsCommand),
});

class OpenProjects extends Action2 {
	constructor() {
		super({
			id: openProjectsCommand,
			title: localize2({ bundle: 'ash', key: 'sessions.activity.projects' }, 'Projects'),
			icon: Lxicon.projects,
			toggled: { condition: ContextKeyExpr.has('sessions.activity.projectsSelected'), icon: Lxicon.projectsFilled },
			menu: { id: Menus.ActivityBar, group: 'navigation', order: 30, when: ProjectsInChatContext },
		});
	}

	override async run(accessor: ServicesAccessor, projectId?: unknown, source?: unknown): Promise<void> {
		if (projectId === pointerNavigation) {
			source = projectId;
			projectId = undefined;
		}
		if (projectId !== undefined && (typeof projectId !== 'string' || !projectId.trim())) {
			throw new TypeError(localize('projects.invalidId', 'Choose a valid project.'));
		}
		const projects = accessor.get(IProjectsViewService);
		const commands = accessor.get(ICommandService);
		if (projectId === undefined) {
			if (source !== 'search' && accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key) !== 'chat') return;
			const { selectedId, conversationProjectId } = projects.state.get();
			if (selectedId !== undefined || conversationProjectId !== undefined) projects.showProjects();
		} else {
			const groups = groupChatList(accessor.get(IChatListCatalog).sources.map(source => source.snapshot.get()), 'projects');
			const { projects: local } = projects.state.get();
			if (!local.some(project => project.id === projectId) && groups.some(group => group.key === projectId)) {
				projects.openConversationProject(projectId);
			} else {
				await projects.openProject(projectId);
			}
		}
		await commands.executeCommand(showProjectsCommand, source);
	}
}

class ToggleArchivedProjects extends Action2 {
	constructor() {
		super({
			id: 'sessions.toggleArchivedProjects',
			title: localize2('projects.toggleArchived', 'Toggle Archived Projects'),
			f1: true,
			precondition: AgentWindowModeContext.isEqualTo('chat'),
		});
	}

	override async run(accessor: ServicesAccessor): Promise<void> {
		if (accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key) !== 'chat') return;
		const commands = accessor.get(ICommandService);
		const editor = accessor.get(IEditorPart);
		const pane = await revealProjectsEditor(editor, commands);
		pane?.toggleArchivedProjects();
	}
}

registerAction2(OpenProjects);
registerAction2(ToggleArchivedProjects);
