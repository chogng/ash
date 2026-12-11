import { getActiveElement } from '../../../../base/browser/dom.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import type { SymphonyProjectDetails, SymphonyProjectRecord } from '../../../../platform/symphony/common/symphonyService.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { ViewContainerLocation } from '../../../../workbench/common/views.js';
import { IGitHubService } from '../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { Menus } from '../../../browser/menus.js';
import { SessionsViewRegistry } from '../../../common/views.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';
import { IAgentWindowService } from '../../../services/agentWindow/common/agentWindowService.js';
import { ISymphonyService, SymphonyService, SymphonyNavigationId, SymphonyMonitorResource, SymphonyProjectsViewId } from './symphonyService.js';
import { symphonyWelcomeHelp } from './symphonyEmptyView.js';
import { InSymphonyContext, SymphonyCanCreateProjectContext, SymphonyProjectCommands, SymphonyProjectPinnedContext, SymphonyProjectSortContext } from './symphonyProjectCommands.js';
import { SymphonyMonitorEditor, SymphonyProjectsView, symphonyAccessibleContent } from './symphonyViews.js';

registerSingleton(ISymphonyService, SymphonyService, InstantiationType.Delayed);

const configuration = Registry.as<IConfigurationRegistry>(Extensions.Configuration);
configuration.registerConfiguration({
	key: AccessibilityVerbositySettingId.Symphony, defaultValue: true,
	parse: value => { if (typeof value !== 'boolean') { throw new TypeError('Symphony accessibility verbosity must be boolean'); } return value; },
	setting: { valueType: 'boolean', title: localize('symphony.verbosityTitle', 'Symphony accessibility help'), description: localize('symphony.verbosityDescription', 'Announce keyboard help when Symphony controls receive focus.') },
});

const title = localize2('symphony.title', 'Symphony');
SessionsViewRegistry.registerViewContainer({ id: SymphonyNavigationId, title: title.value, location: ViewContainerLocation.Sidebar, order: 7 });
SessionsViewRegistry.registerViews(SymphonyNavigationId, [{ id: SymphonyProjectsViewId, title: title.value, ctorDescriptor: new SyncDescriptor(SymphonyProjectsView), canToggleVisibility: false }]);
registerEditorPane({ id: 'sessions.editor.symphony', name: title.value, canOpen: input => input.resource.scheme === 'ash-symphony' ? EditorPaneMatch.Default : EditorPaneMatch.None, create: options => options.instantiationService!.createInstance(SymphonyMonitorEditor) });

async function openSymphony(accessor: ServicesAccessor, source?: 'restore'): Promise<void> {
	const symphony = accessor.get(ISymphonyService);
	await symphony.refresh();
	await accessor.get(IAgentWindowService).openEntry({
		id: 'symphony', agentWindowMode: 'current', activityContext: 'sessions.activity.symphonySelected', content: 'editor',
		showEditorTabs: false,
		sidebarContainerId: SymphonyNavigationId, restoreCommand: 'sessions.open.symphony', focus: 'editor',
		editorInput: { resource: SymphonyMonitorResource, label: title.value, readOnly: true, showBreadcrumbs: false },
	}, undefined, source ? { source } : undefined);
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
		await openSymphony(accessor, source === 'restore' ? source : undefined);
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
	override async run(accessor: ServicesAccessor, projectId?: unknown, name?: unknown): Promise<SymphonyProjectRecord | undefined> {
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
			return create(projectId, { name, description: '', repositoryUrls: [], sourceFolders: [] });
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

for (const [pinned, label, icon] of [
	[true, localize2('symphony.pinProject', 'Pin'), Lxicon.pin],
	[false, localize2('symphony.unpinProject', 'Unpin'), Lxicon.pinFilled],
] as const) {
	registerAction2(class SetSymphonyProjectPin extends Action2 {
		constructor() {
			super({
				id: pinned ? SymphonyProjectCommands.pin : SymphonyProjectCommands.unpin, title: label, icon, precondition: InSymphonyContext,
				menu: { id: Menus.SymphonyProjectContext, group: '2_organize', order: 1, when: SymphonyProjectPinnedContext.isEqualTo(!pinned) },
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
	['edit', localize2('symphony.editProject', 'Edit project'), Lxicon.gear, '4_manage', 1],
	['bots', localize2('symphony.manageProjectBots', 'Manage Bots'), Lxicon.bot, '4_manage', 2],
	['remove', localize2('symphony.removeProject', 'Delete project'), Lxicon.close, '4_manage', 3],
] as const) {
	registerAction2(class SymphonyProjectAction extends Action2 {
		constructor() {
			super({
				id: SymphonyProjectCommands[operation], title: label, icon, destructive: operation === 'remove', precondition: InSymphonyContext,
				menu: { id: Menus.SymphonyProjectContext, group, order },
			});
		}
		override async run(accessor: ServicesAccessor, id?: unknown): Promise<void> {
			if (typeof id === 'string') await getSymphonyEditor(accessor)?.runProjectAction(id, operation);
		}
	});
}

for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
	AccessibleViewRegistry.register({
		type, priority: 100, name: `sessionsSymphony${type}`, when: ContextKeyExpr.has('sessionsSymphonyFocused'), getProvider: accessor => {
			const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
			const symphony = accessor.get(ISymphonyService);
			const github = accessor.get(IGitHubService);
			return new AccessibleContentProvider(AccessibleViewProviderId.Symphony, { type },
				() => type === AccessibleViewType.Help ? localize('symphony.help', 'Symphony dispatches issues inside Ash. Use the arrow keys and Enter in the Projects list to open a project board. Pinned projects appear above Projects. Use Tab to reach Sort By and New project in the Projects header. Press Shift+F10 on the Projects header for the same actions. Press Shift+F10 on a project row or open Project actions on its board to pin, edit, manage Bots, or delete the project. All projects shows every issue. The board can be filtered by text and source. New issue uses a workflow in the selected project. From All projects, choose an imported workflow or an execution folder for the built-in local workflow. Press Enter in the issue title to add it to the backlog, or choose Create and dispatch. Open Manage workflows to pull issues from GitHub or pause dispatch. In manual dispatch mode, pulled issues stay in To do. Use the arrow keys to move between cards and Enter to inspect issue details, the Agent conversation and linked pull requests. A finished local run moves to In review. Complete accepts the result. Pause stops the current Turn. Resume keeps the same conversation. Pausing dispatch prevents new executions. Closing the page leaves scheduling active. <keybinding:editor.action.accessibleView> reads the board and issue details as text.') + (symphony.state.get().showWelcome ? ' ' + symphonyWelcomeHelp() : '') : symphonyAccessibleContent(symphony, github),
				() => focused?.focus(), AccessibilityVerbositySettingId.Symphony);
		}
	});
}
