import { getActiveElement } from '../../../../base/browser/dom.js';
import { localize } from '../../../../nls.js';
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
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ViewContainerLocation } from '../../../../workbench/common/views.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { IViewsService } from '../../../../workbench/services/views/common/viewsService.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';
import { SessionsViewRegistry } from '../../../common/views.js';
import { CREATE_PROJECT_COMMAND } from './projectsActions.js';
import { ProjectsEditor } from './projectsEditor.js';
import { IProjectsViewService, ProjectsViewService, projectsViewContainerId, projectsViewId } from './projectsViewService.js';
import { IProjectMaterialFileService, ProjectMaterialFileService } from './projectMaterialFileService.js';
import { IProjectDialogService } from './projectDialogService.js';
import { CodeProjectEditingFocused } from './codeProjectDialog.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { ProjectsViewPane } from './views/projectsViewPane.js';
import { ProjectsInChatContext, revealChatProjectCreationTarget, revealCodeProjectCreationTarget } from './projectsViewActions.js';
import './projectsRepairActions.js';

const projectsTitle = localize('projects.title', 'Projects');
SessionsViewRegistry.registerViewContainer({
	id: projectsViewContainerId,
	title: projectsTitle,
	location: ViewContainerLocation.Sidebar,
	order: 7,
	hideIfEmpty: true,
});
SessionsViewRegistry.registerViews(projectsViewContainerId, [{
	id: projectsViewId,
	title: projectsTitle,
	ctorDescriptor: new SyncDescriptor(ProjectsViewPane),
	when: ProjectsInChatContext,
	canToggleVisibility: false,
}]);

registerSingleton(IProjectsViewService, ProjectsViewService, InstantiationType.Delayed);
registerSingleton(IProjectMaterialFileService, ProjectMaterialFileService, InstantiationType.Delayed);

registerEditorPane({
	id: 'sessions.editor.projects',
	name: localize('projects.title', 'Projects'),
	canOpen: input => (input.resource.scheme === 'ash-projects' ? EditorPaneMatch.Default : EditorPaneMatch.None),
	create: options => options.instantiationService!.createInstance(ProjectsEditor),
});

CommandsRegistry.register(CREATE_PROJECT_COMMAND, async accessor => {
	const contextKeys = accessor.get(IContextKeyService);
	const views = accessor.get(IViewsService);
	const inCode = () => contextKeys.getValue(AgentWindowModeContext.key) === 'code';
	if (inCode()) {
		const dialogs = accessor.get(IProjectDialogService);
		const target = await revealCodeProjectCreationTarget(views);
		if (target && inCode()) await dialogs.showCodeProjectDialog(target.element);
		return;
	}
	const target = await revealChatProjectCreationTarget(accessor.get(IEditorPart), accessor.get(ICommandService), views);
	if (!inCode()) target?.createProject();
});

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
					() => localize('projects.code.primaryFolderHelp', 'In the Code project edit dialog, press Tab to reach Make primary, then save changes. New sessions start in the primary folder.'),
					() => focused.focus(),
					AccessibilityVerbositySettingId.Projects,
				);
			}
			const projects = accessor.get(IProjectsViewService);
			return new AccessibleContentProvider(
				AccessibleViewProviderId.Projects,
				{ type },
				() =>
					type === AccessibleViewType.Help
						? localize(
							'projects.help',
							'Projects organizes your work into named spaces. The title bar sidebar toggle hides or shows global navigation without leaving Projects. Use Global Search in the title bar to find projects by name. Sort and manage projects in the Projects sidebar. Expand a project in the sidebar to browse its conversations. Use Up or Down Arrow, Home and End to move between rows and Enter to open a conversation. Press Shift+F10 for conversation actions. More conversations usually load when you reach the end of the list. In the project editor, use Left and Right Arrow to move between Overview and Sources, then press Enter or Space to open the tab. Overview contains project instructions, memory and the chat input. Sources contains project files and other materials. Tab to Project actions, then use Left or Right Arrow to reach Pin project or More project actions. If Load more conversations appears, activate it to keep looking. Activate Projects in the activity bar to clear the selection. Create a project asks for a name and optional instructions. When another project source is available, choose Ash to save the project locally or select the connected service to save it to your account. Tab to About the project source to hear where the selected project is saved. Ash projects can use a local folder. When creating an Ash project, the memory button opens Chats memory settings. For projects that support memory modes, the Memory section shows the current mode. Use the Project memory field when it appears in the form to choose Default memory or Project-only memory. Use Change project appearance next to the name to choose an icon and color. Escape closes the picker and returns focus to its button. In a project, choose a model and send from the chat input at the bottom of the page to start a conversation in the current project. The input supports attachments and the usual chat keyboard shortcuts. Project changes keep your unsent draft. If sending fails, the draft stays available for retry. If a service accepts a message and reports that it could not add the conversation to the project, use Move to project in the conversation menu. In the Instructions section, activate Add instructions or Edit instructions to open the editor. Enter your changes and activate Save instructions. Choose Project settings in More project actions or in the sidebar project menu to rename the project or edit its settings. If another window changes the project, Reload and merge preserves your draft and includes saved materials. Choose which value to keep when both versions change the same field, then save. Choose Project memory in the sidebar project menu or in More project actions. On Overview, choose View memory. If the project has no saved memory, enter content to create it. In an Ash project with saved memories, choose a memory, then use Tab to reach its title and content editor. Activate Save to keep your changes. For connected projects with editable memory in Sources, changes are saved in a Markdown file. Escape or Cancel closes the dialog and asks before discarding edits. Open the Sources tab to reach the Context section. On a file card, press Shift+F10 for available actions. Open Add project materials and choose Upload or add files, or choose Add text content and enter a title and body. Activate a PDF card to open it for annotation. Activate an image or text card to open its preview. Press Escape to close the preview and return to the card. On Desktop, you can also drop files onto the Context section. For local projects, Use a folder adds a folder reference. Local files stay in their original location. Use Tab to reach Remove on a file card and confirm to remove the file and its Ash copy. Use Tab to focus a file card checkbox and Space to select it. Select one or more files, then activate Remove selected in the Context section and confirm. Folder references have their own Remove button. Open a file to use its editor, or open a folder to choose a file inside it. In connected projects, Add files uploads them to the project. Ash saves Context files locally when you open the project. Activate a material name to open its local copy. Saving PDF annotations updates that copy. In Device Storage settings, use Change under Project file copies to move copies and their PDF annotations. Escape requests to close the project form. If you changed the form, choose Keep editing to return to it, or Discard to close it and return focus. <keybinding:editor.action.accessibleView> reads the current project and material names.',
						) + ' ' + localize('projects.welcomeHelp', 'When no project is selected, press Tab to reach New project and Enter to open the project form.')
						+ ' ' + localize('projects.memoryConflictHelp', 'If project memory has conflicting versions, use Tab to read the saved versions. Your draft stays in the editor. Edit it to include any saved content you want to keep, then activate Save.')
						+ ' ' + localize('projects.repairHelp', 'Use the Command Palette to run Archive Conversations in Archived Projects or Link Unassigned Code Conversations to Folder Projects. Use Space to select conversations and Enter to apply the selected changes.')
						: [
							projects.getAccessibleContent(),
							...Array.from(focused?.closest('.ash-projects')?.querySelectorAll<HTMLElement>(
								'.ash-projects-detail-content, .ash-projects-empty:not([hidden])',
							) ?? [], item => item.innerText),
						].filter(Boolean).join('\n'),
				() => focused.focus(),
				AccessibilityVerbositySettingId.Projects,
			);
		},
	});
}
