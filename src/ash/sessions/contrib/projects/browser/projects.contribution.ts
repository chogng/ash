import { IProjectDialogService, ProjectDialogService } from './projectDialogService.js';
import { getActiveElement } from '../../../../base/browser/dom.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { type MenuId, MenusRegistry, Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ActivityBarItemContext, AgentWindowModeContext, SessionsEntryDetailsContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { localize, localize2 } from '../../../../nls.js';
import {
	AccessibleContentProvider,
	AccessibleViewProviderId,
	AccessibleViewType,
	AccessibilityVerbositySettingId,
} from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import {
	Extensions,
	type IConfigurationRegistry,
} from '../../../../platform/configuration/common/configurationRegistry.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { ProjectsView, projectsViewId } from './projectsView.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { projectFileActions } from './projectFileActions.js';
import { projectMenuKeys, sidebarProjectActions, unpinProjectAction, type SidebarProjectAction, CREATE_PROJECT_COMMAND, ProjectCatalogCanCreateContext, ProjectCatalogCommands, ProjectSortContext, projectSortOrders, SidebarProjectPinStateContext } from '../../../../workbench/contrib/sessions/browser/projects/projectsActions.js';
import { openProjectsCommand } from './projectsViewActions.js';
import { ProjectsEditor } from './projectsEditor.js';
import { ProjectsViewService } from './projectsViewService.js';
import { IProjectsViewService, projectContextId, projectThreadsId } from '../../../../workbench/contrib/sessions/browser/projects/projectsView.js';
import { IProjectMaterialFileService, ProjectMaterialFileService } from './projectMaterialFileService.js';
import { CodeProjectEditingFocused } from './codeProjectDialog.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { createProject } from './createProjectAction.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { AuxiliaryBarVisibleContext } from '../../../../workbench/common/contextkeys.js';
import { ViewContainerLocation } from '../../../../workbench/common/views.js';
import { registerDockedViewTabs, SessionsViewRegistry } from '../../../common/views.js';
import { IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';
import { ProjectThreadsView } from './views/projectThreadsView.js';
import { ProjectContextView } from './views/projectContextView.js';
import './projectsRepairActions.js';

registerSingleton(IProjectDialogService, ProjectDialogService, InstantiationType.Delayed);
registerSingleton(IProjectsViewService, ProjectsViewService, InstantiationType.Delayed);
registerSingleton(IProjectMaterialFileService, ProjectMaterialFileService, InstantiationType.Delayed);

registerWorkbenchContribution('sessions.projectsView', WorkbenchPhase.BlockRestore, accessor =>
	accessor.get(ICustomViewService).registerCustomView({
		id: projectsViewId, ctor: new SyncDescriptor(ProjectsView, [{}]),
		layout: 'catalog', activityContext: 'sessions.activity.projectsSelected',
	}));

registerEditorPane({
	id: 'sessions.editor.projects',
	name: localize('projects.title', 'Projects'),
	canOpen: input => (input.resource.scheme === 'ash-projects' ? EditorPaneMatch.Default : EditorPaneMatch.None),
	create: options => options.instantiationService!.createInstance(ProjectsEditor),
});

for (const [id, title, pane] of [
	[projectThreadsId, localize('projects.threads', 'Threads'), ProjectThreadsView],
	[projectContextId, localize('projects.context', 'Context'), ProjectContextView],
] as const) {
	SessionsViewRegistry.registerStaticViewContainer({ id, title, location: ViewContainerLocation.AuxiliaryBar, registerActions: false });
	SessionsViewRegistry.registerStaticViews(id, [{
		id: id + '.view', title, ctorDescriptor: new SyncDescriptor(pane), canToggleVisibility: false, canMoveView: false,
	}]);
}
registerDockedViewTabs(projectThreadsId, projectContextId);

const inCodeProject = ContextKeyExpr.and(AgentWindowModeContext.isEqualTo('code'), SessionsEntryDetailsContext.isEqualTo(projectThreadsId));
registerAction2(class ToggleProjectDetails extends Action2 {
	constructor() {
		super({
			id: 'sessions.projects.toggleDetails', title: localize2('projects.toggleDetails', 'Toggle Project Details'),
			icon: Lxicon.layoutSidebarRight, precondition: inCodeProject, toggled: AuxiliaryBarVisibleContext.isEqualTo(true),
			menu: { id: Menus.TitleBarRightLayout, group: 'navigation', order: 2, when: inCodeProject },
		});
	}
	override run(accessor: ServicesAccessor): void {
		if (!accessor.get(IContextKeyService).contextMatchesRules(inCodeProject)) return;
		const layout = accessor.get(IAgentWorkbenchLayoutService);
		if (layout.isPartVisible('auxiliarybar')) layout.hidePart('auxiliarybar');
		else layout.showPart('auxiliarybar');
	}
});

CommandsRegistry.register(CREATE_PROJECT_COMMAND, createProject);

const createFromCatalog = 'sessions.projects.createFromCatalog';
CommandsRegistry.register(createFromCatalog, accessor => {
	accessor.get(ICustomViewService).showCustomView(projectsViewId, { state: 'create', preserveFocus: true });
});

MenusRegistry.appendMenuItem(Menus.ActivityBarItemToolbar, {
	command: { id: createFromCatalog, title: localize2('projects.newProject', 'New project'), icon: Lxicon.addLarge },
	group: 'navigation',
	when: ActivityBarItemContext.isEqualTo(openProjectsCommand),
});

function registerProjectMenu(menuId: MenuId, keys: readonly SidebarProjectAction[]): void {
	const toolbar = menuId === Menus.ProjectItemToolbar;
	const isChat = menuId !== Menus.SidebarCodeProjectContext;
	for (const { key, group, order, title, ...appearance } of sidebarProjectActions) {
		if (!keys.includes(key)) continue;
		const id = `sessions.sidebarProject.${key}`;
		const when = ContextKeyExpr.has(`sidebarProject.${key}`);
		if (toolbar && (key === 'pin' || key === 'unpin')) {
			MenusRegistry.appendMenuItem(menuId, {
				command: {
					id, ...appearance,
					title: key === 'pin' ? localize2('projects.pin', 'Pin project') : localize2('projects.unpin', 'Unpin project'),
					toggled: ContextKeyExpr.has('sidebarProject.unpin'),
				},
				group: 'navigation', order, when,
			});
		}
		MenusRegistry.appendMenuItem(menuId, {
			command: {
				id, title, ...appearance,
				precondition: isChat && (key === 'rename' || key === 'edit') ? ContextKeyExpr.not('sidebarProject.busy') : undefined,
			},
			menuShortcut: projectMenuKeys[key],
			group, order, when,
		});
	}
}

const cardActions = ['pin', 'unpin', 'copy', 'edit', 'schedule', 'unschedule', 'archive', 'remove'] as const;
registerProjectMenu(Menus.ProjectItemToolbar, cardActions);
registerProjectMenu(Menus.ProjectCardContext, cardActions);
registerProjectMenu(Menus.ProjectTitleContext, ['rename', 'edit', 'archive', 'remove']);
registerProjectMenu(Menus.SidebarChatProjectContext, ['pin', 'unpin', 'rename', 'copy', 'edit', 'archive', 'remove']);
registerProjectMenu(Menus.SidebarCodeProjectContext, ['pin', 'unpin', 'rename', 'edit', 'manageBots', 'archive', 'remove']);
const projectPinEnabled = SidebarProjectPinStateContext.isEqualTo('pinned');
MenusRegistry.appendMenuItems([{
	id: Menus.SessionSectionToolbar,
	item: {
		command: {
			id: `sessions.sidebarProject.${unpinProjectAction.key}`,
			title: localize2('projects.unpin', 'Unpin project'),
			icon: unpinProjectAction.icon,
			precondition: projectPinEnabled,
		},
		group: 'navigation',
		order: 1,
		when: ContextKeyExpr.or(projectPinEnabled, SidebarProjectPinStateContext.isEqualTo('busy')),
	},
}]);

MenusRegistry.appendMenuItems(projectFileActions.map(({ key, group, menuShortcut, ...presentation }, order) => ({
	id: Menus.ProjectFileContext,
	item: { command: { id: `sessions.projectFile.${key}`, ...presentation }, group, menuShortcut, order, when: ContextKeyExpr.has(`projectFile.${key}`) },
})));

MenusRegistry.appendMenuItem(Menus.ProjectCatalogToolbar, {
	command: { id: ProjectCatalogCommands.search, title: localize2('projects.search', 'Search projects'), icon: Lxicon.searchLarge },
	group: 'navigation', order: 1,
});
MenusRegistry.appendMenuItem(Menus.ProjectCatalogToolbar, {
	submenu: Menus.ProjectSort, title: localize2('projects.sort', 'Sort projects'), icon: Lxicon.sort,
	group: 'navigation', order: 2,
});
MenusRegistry.appendMenuItem(Menus.ProjectCatalogToolbar, {
	command: {
		id: ProjectCatalogCommands.create, title: localize2('projects.newProject', 'New project'),
		precondition: ProjectCatalogCanCreateContext.isEqualTo(true),
	},
	group: 'navigation', order: 3,
});

const sortLabels = {
	updated: localize2('projects.sortUpdated', 'Last updated'),
	created: localize2('projects.sortCreated', 'Date created'),
	name: localize2('projects.sortName', 'Alphabetical'),
};
MenusRegistry.appendMenuItems(projectSortOrders.map((sort, order) => ({
	id: Menus.ProjectSort,
	item: {
		command: { id: `projects.sort.${sort}`, title: sortLabels[sort], toggled: ProjectSortContext.isEqualTo(sort) },
		group: '2_organize', order,
	},
})));

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Projects,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') {
			throw new TypeError(
				localize('projects.verbosityInvalid', 'Projects accessibility verbosity must be boolean'),
			);
		}
		return value;
	},
	setting: {
		valueType: 'boolean',
		title: localize('projects.verbosityTitle', 'Projects accessibility help'),
		description: localize(
			'projects.verbosityDescription',
			'Announce how to open accessibility help when Projects receives focus.',
		),
	},
});

for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
	const projectsFocused = ContextKeyExpr.has('sessionsProjectsFocused');
	AccessibleViewRegistry.register({
		type,
		priority: 100,
		name: `sessionsProjects${type}`,
		when: type === AccessibleViewType.Help ? ContextKeyExpr.or(projectsFocused, CodeProjectEditingFocused.isEqualTo(true)) : projectsFocused,
		getProvider: accessor => {
			const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
			if (type === AccessibleViewType.Help && accessor.get(IContextKeyService).getContext(focused).getValue(CodeProjectEditingFocused.key)) {
				return new AccessibleContentProvider(
					AccessibleViewProviderId.Projects,
					{ type },
					() => localize('projects.code.primaryFolderHelp', 'When editing a project in Code, press Tab to reach Make primary, then save changes. New Code sessions start in the primary folder.'),
					() => focused.focus(),
					AccessibilityVerbositySettingId.Projects,
				);
			}
			const projects = accessor.get(IProjectsViewService);
			const project = projects.state.get();
			if (type === AccessibleViewType.Help && project.scope === 'code' && project.selected) {
				return new AccessibleContentProvider(
					AccessibleViewProviderId.Projects, { type },
					() => localize('projects.code.detailsHelp', 'Use Toggle Project Details to show or hide the dock. Select Threads to open a conversation or task. Choose List view or Kanban view to group work by status. Use the arrow keys to move between tasks. Select Context to edit instructions, view memory, and manage project sources. Choose Projects in the title bar to return to the list.'),
					() => focused.focus(), AccessibilityVerbositySettingId.Projects,
				);
			}
			return new AccessibleContentProvider(
				AccessibleViewProviderId.Projects,
				{ type },
				() =>
					type === AccessibleViewType.Help
						? localize(
							'projects.help',
							'Local projects appear in the mode where they were created. The title bar sidebar toggle hides or shows global navigation without leaving Projects. Find projects by name using Search in the top navigation or Global Search in the title bar. Select a project in the list to open its details. Choose Projects in the title bar to return to the list. Double-click the project name or choose Rename from the Project menu beside it to edit in place. Press Enter to save or Escape to cancel. Choose Duplicate from the project card menu to open a new local project with the same instructions, sources, and memory. Chats stay in the original project. Use Switch project between Projects and the project name to search for and switch projects. In the project editor, use Left and Right Arrow to move between Overview and Sources, then press Enter or Space to open the tab. Overview contains project instructions and memory. Sources contains project files and other materials. The chat input stays available on both tabs. Use the project card menu to pin or unpin a project. If Load more chats appears, activate it to keep looking. Activate Projects in the activity bar to clear the selection. Local project names and instructions are optional. On Desktop, Ash creates a shared project folder when no folder is selected. When another project source is available, choose Ash to save the project locally or select the connected service to save it to your account. Tab to About the project source to hear where the selected project is saved. Ash projects can use a local folder. When creating an Ash project, the memory button opens Chats memory settings. For projects that support memory modes, the Memory section shows the current mode. Use the Project memory field when it appears in the form to choose Default memory or Project-only memory. Use Change project appearance next to the name to choose an icon and color. Escape closes the picker and returns focus to its button. In a project, choose a model and send from the chat input at the top of the page to start a chat in the current project. The input supports attachments and the usual chat keyboard shortcuts. Project changes keep your unsent draft. If sending fails, the draft stays available for retry. If a service accepts a message and reports that it could not add the chat to the project, choose Add to project in the chat menu. In the Instructions section, activate Add instructions or Edit instructions to open the editor. Enter your changes and activate Save instructions. In the Project menu or the sidebar project menu, choose Rename to change the name or Edit to open the project form. If another window changes the project, Reload and merge preserves your draft and includes saved materials. Choose which value to keep when both versions change the same field, then save. In the Edit form, choose Project memory. On Overview, choose View memory. If the project has no saved memory, enter content to create it. In an Ash project with saved memories, choose a memory, then use Tab to reach its title and content editor. Activate Save to keep your changes. For connected projects with editable memory in Sources, changes are saved in a Markdown file. Escape or Cancel closes the dialog and asks before discarding edits. Open the Sources tab to reach the Context section. On a file card, press Shift+F10 for available actions. Open Add project materials and choose Upload or add files, or choose Add text content and enter a title and body. Activate a PDF card to open it for annotation. Activate an image or text card to open its preview. Press Escape to close the preview and return to the card. On Desktop, you can also drop files onto the Context section. For local projects, Use a folder adds a folder reference. Local files stay in their original location. Use Tab to reach Remove on a file card and confirm to remove the file and its Ash copy. Use Tab to focus a file card checkbox and Space to select it. Select one or more files, then activate Remove selected in the Context section and confirm. Folder references have their own Remove button. Open a file to use its editor, or open a folder to choose a file inside it. In connected projects, Add files uploads them to the project. Ash saves Context files locally when you open the project. Activate a material name to open its local copy. Saving PDF annotations updates that copy. In Storage settings, use Change under Project file copies to move copies and their PDF annotations. Escape requests to close the project form. If you changed the form, choose Keep editing to return to it, or Discard to close it and return focus. <keybinding:editor.action.accessibleView> reads the current project and material names.',
						) + ' ' + localize('projects.welcomeHelp', 'In the project list, choose New project to open the project form.')
						+ ' ' + localize('projects.memoryConflictHelp', 'If project memory has conflicting versions, use Tab to read the saved versions. Your draft stays in the editor. Edit it to include any saved content you want to keep, then activate Save.')
						+ ' ' + localize('projects.repairHelp', 'Use the Command Palette to run Archive Sessions in Archived Projects or Link Unassigned Code Sessions to Folder Projects. Use Space to select sessions and Enter to apply the selected changes.')
						: [
							projects.getAccessibleContent(),
							focused.closest<HTMLElement>('.ash-project-details')?.innerText,
							...Array.from(focused?.closest('.ash-projects')?.querySelectorAll<HTMLElement>(
								'.ash-projects-detail-content, .ash-projects-home:not([hidden])',
							) ?? [], item => item.innerText),
						].filter(Boolean).join('\n'),
				() => focused.focus(),
				AccessibilityVerbositySettingId.Projects,
			);
		},
	});
}
