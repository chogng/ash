import { ButtonActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { combinedDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenusRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { EditorInputCapabilities } from '../../../../workbench/common/editor.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { Menus } from '../../../browser/menus.js';
import { CREATE_PROJECT_COMMAND } from './projectsActions.js';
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
			title: localize2('projects.backToList', 'Back'),
			icon: Lxicon.arrowLeft,
			menu: { id: Menus.TitleBarCenterLeft, group: 'navigation', when: ContextKeyExpr.and(ContextKeyExpr.has('sessions.activity.projectsSelected'), ContextKeyExpr.has(projectSelected)) },
		});
	}

	override run(accessor: ServicesAccessor): void {
		const pane = accessor.get(IEditorPart).activePane;
		if (pane instanceof ProjectsEditor && pane.isVisible()) pane.backToProjects();
	}
});

registerWorkbenchContribution('sessions.projects.titleBar', WorkbenchPhase.BlockRestore, accessor => {
	const projects = accessor.get(IProjectsViewService);
	const selected = accessor.get(IContextKeyService).createKey<boolean>(projectSelected, false);
	return combinedDisposable(
		autorun(reader => {
			const state = projects.state.read(reader);
			selected.set(state.selectedId !== undefined || state.conversationProjectId !== undefined);
		}),
		accessor.get(IActionViewItemService).register(Menus.TitleBarCenterLeft, backToProjects, (action, options) =>
			new ButtonActionViewItem(action, { ...options, iconOnly: false, buttonPresentation: 'secondary' })),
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
