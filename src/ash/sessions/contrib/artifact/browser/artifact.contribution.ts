import { ArtifactHost } from './artifactHost.js';
import { IArtifactHost } from '../../../services/artifact/common/artifactHost.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';
import { artifactDetailsWhen, toggleArtifactDetails } from './artifactProperties.js';
import { CREATE_ARTIFACT_SESSION_COMMAND_ID, OPEN_CREATED_ARTIFACT_COMMAND_ID, SHARE_CREATED_ARTIFACT_COMMAND_ID } from '../../../common/sessionCommands.js';
import { getActiveElement } from '../../../../base/browser/dom.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { URI } from '../../../../base/common/uri.js';
import { Action2, MenusRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService, CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { parseArtifactLink } from '../../../../platform/artifactIntegrations/common/artifactLink.js';
import { openArtifactCommands, openLinkedArtifactCommand } from '../common/artifactWorkspace.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ArtifactsWidget, registerArtifactCatalogActions } from './artifactsWidget.js';
import { librarySectionRegistry } from '../../library/browser/library.js';
import { openLibraryCommand } from '../../library/common/library.js';
import { ArtifactWorkspaceHost } from './artifactWorkspaceHost.js';
import { ArtifactEditor } from './artifactEditor.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { chatCreationKinds } from '../../../../workbench/services/sessions/common/session.js';
import { creationIcons, getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { ActivityBarItemContext, SessionsEntryDetailsContext, SessionsEditorToolContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { getArtifactWorkspace } from './artifactWorkspaceRegistry.js';
import { prepareArtifactCatalog, restoreArtifactMode } from './artifactWorkspaceOpener.js';
import { registerArtifactCardActions } from './artifactCardActions.js';
import { ArtifactPinService, IArtifactPinService } from './artifactPinService.js';
import { addArtifactToChat, createArtifactSession, runChatArtifactAction } from './newArtifactAction.js';

librarySectionRegistry.register({
	id: ArtifactsWidget.id, order: 20, isDefault: true, get title() { return ArtifactsWidget.title; },
	create: (instantiation, host) => instantiation.createInstance(ArtifactsWidget, host),
	prepareOpen: prepareArtifactCatalog,
});
registerArtifactCatalogActions();
registerArtifactCardActions();
registerSingleton(IArtifactHost, ArtifactHost, InstantiationType.Delayed);
registerSingleton(IArtifactPinService, ArtifactPinService, InstantiationType.Eager);
CommandsRegistry.register(CREATE_ARTIFACT_SESSION_COMMAND_ID, createArtifactSession);
for (const [command, action] of [[OPEN_CREATED_ARTIFACT_COMMAND_ID, 'open'], [SHARE_CREATED_ARTIFACT_COMMAND_ID, 'share']] as const) {
	CommandsRegistry.register(command, (accessor, sessionId, threadId, id) => {
		if (typeof sessionId === 'string' && typeof threadId === 'string' && typeof id === 'string') return runChatArtifactAction(accessor, action, sessionId, threadId, id);
	});
}

CommandsRegistry.register(openLinkedArtifactCommand, async (accessor, value) => {
	const link = typeof value === 'string' ? parseArtifactLink(URI.parse(value)) : undefined;
	if (!link) throw new Error(localize({ bundle: 'ash.artifacts', key: 'invalidLink' }, 'This artifact link is invalid.'));
	if (link.workspace.id !== accessor.get(IWorkspaceContextService).getWorkspace().id) return false;
	const { type, id } = link.identity;
	const target = link.slide ? [id, undefined, link.slide] : [id];
	if (!await accessor.get(ICommandService).executeCommand<boolean>(openArtifactCommands[type], ...target)) {
		throw new Error(localize('sessions.artifacts.linkUnavailable', 'This artifact is unavailable.'));
	}
	return true;
});

registerEditorPane({
	id: ArtifactEditor.ID, name: 'Artifact',
	canOpen: input => input.resource.scheme === 'ash-artifacts' && input.resource.path !== '/page' && input.editorId === ArtifactEditor.ID ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => options.instantiationService!.createInstance(ArtifactEditor),
});

CommandsRegistry.register('sessions.restore.artifacts', restoreArtifactMode);
CommandsRegistry.register('sessions.artifacts.openMode', (accessor, value) => {
	const workspace = typeof value === 'string' && getArtifactWorkspace(value);
	if (!workspace) { throw new TypeError(localize('sessions.artifacts.invalidMode', 'Invalid Artifacts document mode.')); }
	return workspace.open(accessor);
});
for (const menu of [Menus.ActivityBarItemToolbar, Menus.ActivityBarContext]) {
	MenusRegistry.appendMenuItem(menu, {
		submenu: Menus.NewArtifact,
		title: localize2('sessions.artifacts.new', 'New artifact'),
		icon: Lxicon.addLarge,
		group: 'navigation',
		when: ActivityBarItemContext.isEqualTo(openLibraryCommand),
	});
}

for (const [order, kind] of chatCreationKinds.entries()) {
	const addId = `sessions.artifacts.addToChat.${kind}`;
	CommandsRegistry.register(addId, accessor => addArtifactToChat(accessor, kind));
	MenusRegistry.appendMenuItem(Menus.EditorAddTab, {
		when: SessionsEditorToolContext.isEqualTo('artifacts'),
		command: { id: addId, title: getArtifactTitle(kind), icon: creationIcons[kind] },
		group: 'navigation', order,
	});
	const id = `${CREATE_ARTIFACT_SESSION_COMMAND_ID}.${kind}`;
	CommandsRegistry.register(id, accessor => accessor.get(ICommandService).executeCommand(CREATE_ARTIFACT_SESSION_COMMAND_ID, kind));
	MenusRegistry.appendMenuItem(Menus.NewArtifact, {
		command: { id, title: getArtifactTitle(kind), icon: creationIcons[kind] },
		group: 'navigation',
		order,
	});
}

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: AccessibilityVerbositySettingId.Artifacts,
	defaultValue: true,
	parse(value: unknown): boolean {
		if (typeof value !== 'boolean') { throw new TypeError(localize('sessions.artifacts.verbosityInvalid', 'Artifacts accessibility verbosity must be boolean.')); }
		return value;
	},
	setting: { valueType: 'boolean', get title() { return localize('sessions.artifacts.verbosityTitle', 'Artifacts accessibility help'); }, get description() { return localize('sessions.artifacts.verbosityDescription', 'Announce how to open accessibility help in Artifacts.'); } },
});

for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
	AccessibleViewRegistry.register({
		type,
		priority: 90,
		name: `sessionsArtifacts${type}`,
		when: ContextKeyExpr.has('sessionsArtifactsFocused'),
		getProvider: accessor => {
			const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
			const page = ArtifactWorkspaceHost.getFocused(focused);
			if (!page) { return undefined; }
			return new AccessibleContentProvider(AccessibleViewProviderId.Artifacts, { type }, () => type === AccessibleViewType.Help ? `${localize('sessions.artifacts.help', 'Press Enter on the Artifact menu in the editor toolbar to open the available actions. Use Up and Down to move through the menu and Escape to return to the menu button. If Rename is available, choose it to edit the artifact name. Press Enter to save or Escape to cancel. In an artifact editor, the window title bar contains the open tabs, Add Tab, Maximize editor, Restore split view and Toggle Side Panel. Add Tab lists the available artifact types. Choose Export from the Artifact menu. Toggle Side Panel hides the editor and returns focus to the chat. Use it again to restore the same tabs. The properties button opens the properties panel for the current artifact. Your library returns to the catalog and retains each workspace. The window title bar Back and Forward buttons revisit pages and restore the selected artifact workspace. In Chat, New Document creates a Word document (.docx). In Code, open a Markdown file to edit its source or use Arkdown. All editable artifacts save automatically. Export creates a separate copy. Preview supports Left and Right to change slides and Escape to return.')}\n\n${page.getWorkspaceAccessibilityHelp() ?? ''}${page.getAccessibleContent()}` : page.getAccessibleContent(), () => focused.focus(), AccessibilityVerbositySettingId.Artifacts);
		},
	});
}

registerAction2(class ToggleArtifactDetails extends Action2 {
	constructor() {
		super({
			id: toggleArtifactDetails, title: localize2('sessions.artifacts.toggleProperties', 'Toggle Artifact Properties'),
			precondition: artifactDetailsWhen, f1: true,
		});
	}
	public override async run(accessor: ServicesAccessor): Promise<void> {
		const context = accessor.get(IContextKeyService);
		const id = context.getValue<string>(SessionsEntryDetailsContext.key);
		if (!id || !context.contextMatchesRules(this.desc.precondition)) return;
		const layout = accessor.get(IAgentWorkbenchLayoutService);
		if (layout.isPartVisible('auxiliarybar')) {
			const hadFocus = layout.mainContainer.querySelector('[data-part="auxiliarybar"]')?.contains(getActiveElement(layout.mainContainer.ownerDocument));
			layout.hidePart('auxiliarybar');
			if (hadFocus) accessor.get(IEditorService).focusActiveEditor();
		} else {
			layout.showPart('auxiliarybar');
		}
	}
});
