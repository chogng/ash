import { URI } from '../../../../base/common/uri.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { EditorInputCapabilities } from '../../../../workbench/common/editor.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { entryOpenOptions, pointerNavigation, IAgentWindowService, type IAgentWindowEntry } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { groupChatList, IChatListCatalog } from '../../../../workbench/contrib/sessions/browser/chat/chatListModel.js';
import { CODE_NAVIGATION_CONTAINER_ID, SessionsView } from '../../sessions/browser/views/sessionsView.js';
import { IProjectsViewService } from '../../../../workbench/contrib/sessions/browser/projects/projectsView.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { projectsViewId, showProjectsCommand } from './projectsView.js';

CommandsRegistry.register(showProjectsCommand, (accessor, source) => {
	const projects = accessor.get(IProjectsViewService);
	const { selectedId, conversationProjectId } = projects.state.get();
	if (!selectedId && !conversationProjectId) {
		accessor.get(ICustomViewService).showCustomView(projectsViewId, {
			preserveFocus: entryOpenOptions(source)?.preserveFocus, source: source === 'restore' ? source : undefined,
		});
		return;
	}
	const entry: IAgentWindowEntry = {
		id: 'projects',
		agentWindowMode: 'current',
		activityContext: 'sessions.activity.projectsSelected',
		content: 'editor',
		showEditorTabs: false,
		pageWorkingSet: projects.pageWorkingSet,
		restoreCommand: showProjectsCommand,
		editorInput: {
			resource: URI.from({ scheme: 'ash-projects', path: '/page' }),
			label: localize('projects.title', 'Projects'),
			showBreadcrumbs: false,
			readOnly: true,
			capabilities: EditorInputCapabilities.CannotClose,
		},
	};
	return accessor.get(IAgentWindowService).openEntry(entry, () => {
		// Opening the list clears the selection. History must reselect the visited project.
		const current = projects.state.get();
		if (selectedId && current.selectedId !== selectedId) void projects.openProject(selectedId);
		if (conversationProjectId && current.conversationProjectId !== conversationProjectId) projects.openConversationProject(conversationProjectId);
		return entry;
	}, entryOpenOptions(source));
});

export async function revealCodeProjectCreationTarget(views: IViewsService): Promise<SessionsView | undefined> {
	const id = CODE_NAVIGATION_CONTAINER_ID + '.view';
	const view = views.isViewVisible(id) ? views.getViewWithId(id) : await views.openView(id);
	if (view instanceof SessionsView && view.isVisible()) return view;
}

const backToProjects = 'sessions.projects.backToList';
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: backToProjects,
			title: localize2('projects.title', 'Projects'),
		});
	}

	override run(accessor: ServicesAccessor): void {
		accessor.get(ICustomViewService).showCustomView(projectsViewId);
	}
});

export const openProjectsCommand = 'sessions.open.projects';

class OpenProjects extends Action2 {
	constructor() {
		super({
			id: openProjectsCommand,
			title: localize2({ bundle: 'ash', key: 'sessions.activity.projects' }, 'Projects'),
			icon: Lxicon.projects,
			toggled: { condition: ContextKeyExpr.has('sessions.activity.projectsSelected'), icon: Lxicon.projectsFilled },
			menu: { id: Menus.ActivityBar, group: 'navigation', order: 30 },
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
		const views = accessor.get(ICustomViewService);
		if (projectId === undefined) {
			views.showCustomView(projectsViewId, { preserveFocus: entryOpenOptions(source)?.preserveFocus });
			return;
		}
		const projects = accessor.get(IProjectsViewService);
		const commands = accessor.get(ICommandService);
		if (views.activeCustomView.get()?.id === projectsViewId) views.hideCustomView();
		const { projects: local, scope } = projects.state.get();
		const groups = scope === 'chat' ? groupChatList(accessor.get(IChatListCatalog).sources.map(source => source.snapshot.get()), 'projects') : [];
		if (!local.some(project => project.id === projectId) && groups.some(group => group.key === projectId)) {
			projects.openConversationProject(projectId);
		} else {
			await projects.openProject(projectId);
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
		const views = accessor.get(ICustomViewService);
		const current = views.activeCustomViewOpen.get();
		const archived = current?.descriptor.id === projectsViewId && current.state === 'archived';
		views.showCustomView(projectsViewId, { state: archived ? undefined : 'archived' });
	}
}

registerAction2(OpenProjects);
registerAction2(ToggleArchivedProjects);
