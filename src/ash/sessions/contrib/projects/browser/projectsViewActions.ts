import { URI } from '../../../../base/common/uri.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { EditorInputCapabilities } from '../../../../workbench/common/editor.js';
import { IWorkbenchLayoutService } from '../../../../workbench/services/layout/browser/layoutService.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { Menus } from '../../../browser/menus.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';
import { IAgentWindowService } from '../../../services/agentWindow/common/agentWindowService.js';
import { groupChatList, IChatListCatalog } from '../../chat/browser/chatListModel.js';
import { CODE_NAVIGATION_CONTAINER_ID, SessionsView } from '../../sessions/browser/views/sessionsView.js';
import { ProjectsEditor } from './projectsEditor.js';
import { IProjectsViewService, projectsViewContainerId, projectsViewId } from './projectsViewService.js';
import { ProjectsViewPane } from './views/projectsViewPane.js';

export const ProjectsInChatContext = ContextKeyExpr.notEquals(AgentWindowModeContext.key, 'code');
const showProjectsCommand = 'sessions.show.projects';

CommandsRegistry.register(showProjectsCommand, (accessor, source) =>
	accessor.get(IAgentWindowService).openEntry(
		{
			id: 'projects',
			activityContext: 'sessions.activity.projectsSelected',
			content: 'editor',
			sidebarContainerId: projectsViewContainerId,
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
		source === 'restore' ? { source } : undefined,
	),
);

async function revealProjectsEditor(editor: IEditorPart, commands: ICommandService): Promise<ProjectsEditor | undefined> {
	if (!(editor.activePane instanceof ProjectsEditor) || !editor.activePane.isVisible()) {
		await commands.executeCommand(showProjectsCommand);
	}
	const pane = editor.activePane;
	return pane instanceof ProjectsEditor && pane.isVisible() ? pane : undefined;
}

/** Resolves the visible Projects surface that can restore focus after the form closes. */
export async function revealChatProjectCreationTarget(
	editor: IEditorPart,
	commands: ICommandService,
	views: IViewsService,
): Promise<ProjectsViewPane | ProjectsEditor | undefined> {
	const pane = await revealProjectsEditor(editor, commands);
	if (!pane) return;
	const view = views.isViewVisible(projectsViewId) ? views.getViewWithId(projectsViewId) : undefined;
	return view instanceof ProjectsViewPane ? view : pane;
}

export async function revealCodeProjectCreationTarget(views: IViewsService): Promise<SessionsView | undefined> {
	const id = CODE_NAVIGATION_CONTAINER_ID + '.view';
	const view = views.isViewVisible(id) ? views.getViewWithId(id) : await views.openView(id);
	if (view instanceof SessionsView && view.isVisible()) return view;
}

class OpenProjects extends Action2 {
	constructor() {
		super({
			id: 'sessions.open.projects',
			title: localize2({ bundle: 'ash', key: 'sessions.activity.projects' }, 'Projects'),
			icon: Lxicon.projects,
			toggled: { condition: ContextKeyExpr.has('sessions.activity.projectsSelected'), icon: Lxicon.projectsFilled },
			menu: { id: Menus.ActivityBar, group: 'navigation', order: 30, when: ProjectsInChatContext },
		});
	}

	override async run(accessor: ServicesAccessor, projectId?: unknown, source?: unknown): Promise<void> {
		if (projectId !== undefined && (typeof projectId !== 'string' || !projectId.trim())) {
			throw new TypeError(localize('projects.invalidId', 'Choose a valid project.'));
		}
		const projects = accessor.get(IProjectsViewService);
		const commands = accessor.get(ICommandService);
		const focusChat = source === 'newProjectChat';
		if (focusChat && (!projectId || accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key) !== 'chat')) return;
		const editor = focusChat ? accessor.get(IEditorPart) : undefined;
		let load: Promise<void> | undefined;
		if (projectId === undefined) {
			if (source !== 'search' && accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key) !== 'chat') return;
			const { selectedId, conversationProjectId } = projects.state.get();
			if (selectedId !== undefined || conversationProjectId !== undefined) projects.showProjects();
		} else {
			const groups = groupChatList(accessor.get(IChatListCatalog).sources.map(source => source.snapshot.get()), 'projects');
			const { projects: local, conversationProjectId, selected } = projects.state.get();
			if (!local.some(project => project.id === projectId) && groups.some(group => group.key === projectId)) {
				if (!focusChat || conversationProjectId !== projectId) projects.openConversationProject(projectId);
			} else if (!focusChat || selected?.id !== projectId) {
				load = projects.openProject(projectId);
			}
		}
		if (editor && projectId !== undefined) {
			await Promise.all([load, commands.executeCommand(showProjectsCommand)]);
			const pane = editor.activePane;
			if (pane instanceof ProjectsEditor) pane.focusProjectChat(projectId);
			return;
		}
		if (load) await load;
		await commands.executeCommand(showProjectsCommand);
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
		const layout = accessor.get(IWorkbenchLayoutService);
		const views = accessor.get(IViewsService);
		if (!await revealProjectsEditor(editor, commands)) return;
		layout.showPart('sidebar');
		const view = await views.openView<ProjectsViewPane>(projectsViewId);
		view?.toggleArchivedProjects();
	}
}

registerAction2(OpenProjects);
registerAction2(ToggleArchivedProjects);
