import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenusRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { SymphonyProjectDetails, SymphonyProjectRecord } from '../../../../platform/symphony/common/symphonyService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { menuDeleteKey, Menus } from '../../../browser/menus.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';
import { entryOpenOptions, IAgentWindowService, type IAgentWindowEntryOpenOptions } from '../../../services/agentWindow/common/agentWindowService.js';
import { InSymphonyContext, SymphonyCanCreateProjectContext, SymphonyProjectCommands, SymphonyProjectPinnedContext, SymphonyProjectSortContext } from './symphonyProjectCommands.js';
import { ISymphonyService, SymphonyNavigationId, SymphonyMonitorResource, SymphonyProjectsViewId } from './symphonyService.js';
import { SymphonyMonitorEditor, type SymphonyProjectsView } from './symphonyViews.js';

const title = localize2('symphony.title', 'Symphony');

async function openSymphony(accessor: ServicesAccessor, options?: IAgentWindowEntryOpenOptions): Promise<void> {
	const symphony = accessor.get(ISymphonyService);
	await symphony.refresh();
	await accessor.get(IAgentWindowService).openEntry({
		id: 'symphony', agentWindowMode: 'current', activityContext: 'sessions.activity.symphonySelected', content: 'editor',
		showEditorTabs: false,
		sidebarContainerId: SymphonyNavigationId, restoreCommand: 'sessions.open.symphony', focus: 'editor',
		editorInput: { resource: SymphonyMonitorResource, label: title.value, readOnly: true, showBreadcrumbs: false },
	}, undefined, options);
}

registerAction2(class OpenSymphony extends Action2 {
	constructor() {
		super({
			id: 'sessions.open.symphony', title, f1: true, icon: Lxicon.kanban,
			precondition: AgentWindowModeContext.isEqualTo('code'),
			toggled: { condition: ContextKeyExpr.has('sessions.activity.symphonySelected'), icon: Lxicon.kanbanFilled },
			menu: { id: Menus.ActivityBar, group: 'more', order: 40, when: AgentWindowModeContext.isEqualTo('code') }
		});
	}
	public override async run(accessor: ServicesAccessor, source?: unknown): Promise<void> {
		if (source !== 'restore' && accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key) !== 'code') return;
		await openSymphony(accessor, entryOpenOptions(source));
	}
});

function getSymphonyView(accessor: ServicesAccessor): SymphonyProjectsView | undefined {
	if (!accessor.get(IContextKeyService).contextMatchesRules(InSymphonyContext)) return;
	const view = accessor.get(IViewsService).getActiveViewWithId<SymphonyProjectsView>(SymphonyProjectsViewId);
	return view?.isBodyVisible() ? view : undefined;
}

function getSymphonyEditor(accessor: ServicesAccessor): SymphonyMonitorEditor | undefined {
	if (!accessor.get(IContextKeyService).contextMatchesRules(InSymphonyContext)) return;
	const editor = accessor.get(IEditorService).activeEditorPane;
	return editor instanceof SymphonyMonitorEditor ? editor : undefined;
}

registerAction2(class CreateSymphonyProject extends Action2 {
	constructor() {
		super({
			id: SymphonyProjectCommands.create, title: localize2('symphony.newProject', 'New project'), category: title,
			icon: Lxicon.add, f1: true, precondition: InSymphonyContext,
			menu: { id: Menus.SymphonyProjectsToolbar, group: 'navigation', order: 2, when: SymphonyCanCreateProjectContext.isEqualTo(true) },
		});
	}
	override async run(accessor: ServicesAccessor, projectId?: unknown, name?: unknown, issueTeamId?: unknown): Promise<SymphonyProjectRecord | undefined> {
		const editor = getSymphonyEditor(accessor);
		if (!editor) return;
		const symphony = accessor.get(ISymphonyService);
		if (!symphony.state.get().canCreateProject) return;
		const view = getSymphonyView(accessor);
		const create = async (id: string, details: SymphonyProjectDetails) => {
			const project = await symphony.createProject(id, details);
			if (project) view?.revealProject('project:' + project.id);
			return project;
		};
		if (typeof projectId === 'string' && typeof name === 'string') {
			return create(projectId, { name, issueTeamId: typeof issueTeamId === 'string' ? issueTeamId : undefined, description: '', repositoryUrls: [], sourceFolders: [] });
		}
		await editor.showCreateProject(async (id, details) => !!await create(id, details));
	}
});

registerAction2(class SortSymphonyProjects extends Action2 {
	constructor() {
		super({
			id: SymphonyProjectCommands.sort, title: localize2('symphony.sortProjects', 'Sort By'), category: title,
			icon: Lxicon.sort, f1: true, precondition: InSymphonyContext,
			menu: { id: Menus.SymphonyProjectsToolbar, group: 'navigation', order: 1 },
		});
	}
	override run(accessor: ServicesAccessor): void { getSymphonyView(accessor)?.showSortMenu(); }
});

for (const [order, label, index] of [
	['updated', localize2('symphony.sortUpdated', 'Last updated'), 1],
	['created', localize2('symphony.sortCreated', 'Date created'), 2],
	['name', localize2('symphony.sortName', 'Alphabetical'), 3],
] as const) {
	registerAction2(class SetSymphonyProjectSort extends Action2 {
		constructor() {
			super({
				id: `sessions.symphony.sortBy.${order}`, title: label, precondition: InSymphonyContext,
				toggled: SymphonyProjectSortContext.isEqualTo(order), menu: { id: Menus.SymphonyProjectSort, group: '2_organize', order: index },
			});
		}
		override run(accessor: ServicesAccessor): void {
			if (getSymphonyView(accessor)) accessor.get(ISymphonyService).setProjectSortOrder(order);
		}
	});
}

for (const [id, title] of [
	[Menus.SymphonyProjectRowToolbar, localize('symphony.moreProjectActions', 'More project actions')],
	[Menus.SymphonyProjectHeaderToolbar, localize('symphony.projectActions', 'Project actions')],
] as const) {
	MenusRegistry.appendMenuItem(id, {
		submenu: Menus.SymphonyProjectContext, title, icon: Lxicon.ellipsis,
		group: 'navigation', order: 2, when: InSymphonyContext,
	});
}

for (const [pinned, label, icon] of [
	[true, localize2('symphony.pinProject', 'Pin'), Lxicon.pin],
	[false, localize2('symphony.unpinProject', 'Unpin'), Lxicon.pinFilled],
] as const) {
	registerAction2(class SetSymphonyProjectPin extends Action2 {
		constructor() {
			const when = SymphonyProjectPinnedContext.isEqualTo(!pinned);
			super({
				id: pinned ? SymphonyProjectCommands.pin : SymphonyProjectCommands.unpin, title: label, icon, precondition: InSymphonyContext,
				menu: [
					{ id: Menus.SymphonyProjectContext, group: '2_organize', order: 1, menuShortcut: 'P', when },
					...(!pinned ? [{ id: Menus.SymphonyProjectRowToolbar, group: 'navigation', order: 1, when }] : []),
				],
			});
		}
		override run(accessor: ServicesAccessor, id?: unknown): void {
			if (typeof id !== 'string' || !getSymphonyEditor(accessor)) return;
			const symphony = accessor.get(ISymphonyService);
			if (symphony.state.get().projects.some(project => project.id === id)) symphony.setProjectPinned(id, pinned);
		}
	});
}

for (const [operation, label, icon, group, order] of [
	['edit', localize2('symphony.editProject', 'Edit'), Lxicon.gear, '4_manage', 1],
	['remove', localize2('symphony.removeProject', 'Remove project'), Lxicon.close, '4_manage', 2],
] as const) {
	registerAction2(class SymphonyProjectAction extends Action2 {
		constructor() {
			super({
				id: SymphonyProjectCommands[operation], title: label, icon, destructive: operation === 'remove', precondition: InSymphonyContext,
				menu: { id: Menus.SymphonyProjectContext, group, order, menuShortcut: operation === 'edit' ? 'E' : menuDeleteKey },
			});
		}
		override async run(accessor: ServicesAccessor, id?: unknown): Promise<void> {
			if (typeof id === 'string') await getSymphonyEditor(accessor)?.runProjectAction(id, operation);
		}
	});
}
