import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize2 } from '../../../../nls.js';
import { Action2, MenusRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { entryOpenOptions, IAgentWindowService, type IAgentWindowEntryOpenOptions } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { projectMenuKeys, sidebarProjectActions } from '../../../../workbench/contrib/sessions/browser/projects/projectMenuActions.js';
import { symphonyIcon } from './symphonyDisplay.js';
import { InSymphonyContext, SymphonyCanManageScopeContext, SymphonyProjectCommands, SymphonyProjectPinnedContext, SymphonyProjectSortContext } from './symphonyProjectCommands.js';
import { ISymphonyService, SymphonyNavigationId, SymphonyMonitorResource, SymphonyProjectsViewId } from './symphonyService.js';
import { SymphonyMonitorEditor, type SymphonyProjectsView } from './symphonyViews.js';

const title = localize2('symphony.title', 'Symphony');

async function openSymphony(accessor: ServicesAccessor, options?: IAgentWindowEntryOpenOptions): Promise<void> {
	const symphony = accessor.get(ISymphonyService);
	if (options?.source !== 'restore') symphony.selectProject(undefined);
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
			id: 'sessions.open.symphony', title, f1: true, icon: symphonyIcon,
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

const backToProjects = 'sessions.symphony.backToProjects';

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: backToProjects, title: localize2('symphony.projects', 'Projects'),
		});
	}
	override run(accessor: ServicesAccessor): void { getSymphonyEditor(accessor)?.backToProjects(); }
});

registerAction2(class AddSymphonyProject extends Action2 {
	constructor() {
		super({
			id: SymphonyProjectCommands.add, title: localize2('symphony.addProject', 'Add project'), category: title,
			icon: Lxicon.add, f1: true, precondition: InSymphonyContext,
			menu: { id: Menus.SymphonyProjectsToolbar, group: 'navigation', order: 2, when: SymphonyCanManageScopeContext.isEqualTo(true) },
		});
	}
	override async run(accessor: ServicesAccessor): Promise<void> {
		const editor = getSymphonyEditor(accessor);
		const symphony = accessor.get(ISymphonyService);
		if (!editor || !symphony.state.get().canManageScope) return;
		const view = getSymphonyView(accessor);
		if (await editor.addProject()) {
			const current = symphony.state.get().project;
			if (current) view?.revealProject(current.id);
		}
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

MenusRegistry.appendMenuItem(Menus.SymphonyProjectRowToolbar, {
	submenu: Menus.SymphonyProjectContext, title: localize2('symphony.moreProjectActions', 'More project actions'), icon: Lxicon.ellipsis,
	group: 'navigation', order: 2, when: InSymphonyContext,
});

const symphonyProjectActions = sidebarProjectActions.filter(action =>
	action.key === 'pin' || action.key === 'unpin' || action.key === 'unschedule');
for (const { key, title, group, order, ...appearance } of symphonyProjectActions) {
	const when = key === 'pin' || key === 'unpin' ? SymphonyProjectPinnedContext.isEqualTo(key === 'unpin') : undefined;
	registerAction2(class SymphonyProjectAction extends Action2 {
		constructor() {
			super({
				id: SymphonyProjectCommands[key], title, ...appearance, precondition: InSymphonyContext,
				menu: [
					{ id: Menus.SymphonyProjectContext, group, order, menuShortcut: projectMenuKeys[key], when },
					...(key === 'unpin' ? [{ id: Menus.SymphonyProjectRowToolbar, group: 'navigation', order: 1, when }] : []),
				],
			});
		}
		override async run(accessor: ServicesAccessor, id?: unknown): Promise<void> {
			const editor = getSymphonyEditor(accessor);
			if (!editor || typeof id !== 'string') return;
			if (key === 'pin' || key === 'unpin') {
				const symphony = accessor.get(ISymphonyService);
				if (symphony.state.get().projects.some(project => project.id === id)) symphony.setProjectPinned(id, key === 'pin');
			} else {
				await editor.runProjectAction(id, key);
			}
		}
	});
}
