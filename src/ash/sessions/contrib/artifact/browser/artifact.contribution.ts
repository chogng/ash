import { IArtifactAssetAccess, ArtifactAssetAccess } from './artifactAssetAccess.js';
import { ArtifactHost } from './artifactHost.js';
import { IArtifactHost } from '../../../services/artifact/common/artifactHost.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';
import { artifactDetailsWhen, toggleArtifactDetails } from './artifactProperties.js';
import { CREATE_ARTIFACT_SESSION_COMMAND_ID, OPEN_CREATED_ARTIFACT_COMMAND_ID } from '../../../common/sessionCommands.js';
import { getActiveElement } from '../../../../base/browser/dom.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { URI } from '../../../../base/common/uri.js';
import { Action2, MenusRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService, CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { entryOpenOptions } from '../../../../workbench/services/sessions/common/agentWindowService.js';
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
import { ArtifactsView } from './artifactsView.js';
import { ArtifactWorkspaceHost } from './artifactWorkspaceHost.js';
import { ArtifactEditor } from './artifactEditor.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { chatCreationKinds } from '../../../../workbench/services/sessions/common/session.js';
import { creationIcons, getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { ActivityBarItemContext, AgentWindowModeContext, SessionsEntryDetailsContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { getArtifactWorkspace } from './artifactWorkspaceRegistry.js';
import { openArtifacts, restoreArtifactMode } from './artifactWorkspaceOpener.js';
import { registerArtifactCatalogActions } from './artifactCatalogToolbar.js';
import { registerArtifactCardActions } from './artifactCardActions.js';
import { ArtifactPinService, IArtifactPinService } from './artifactPinService.js';
import { addArtifactToChat, createArtifactSession, openChatArtifact } from './newArtifactAction.js';
import { ISavedAssets, SavedAssets } from './savedAssets.js';
import './saveChatAsset.contribution.js';

registerArtifactCatalogActions();
registerArtifactCardActions();
registerSingleton(IArtifactHost, ArtifactHost, InstantiationType.Delayed);
registerSingleton(ISavedAssets, SavedAssets, InstantiationType.Delayed);
registerSingleton(IArtifactAssetAccess, ArtifactAssetAccess, InstantiationType.Delayed);
registerSingleton(IArtifactPinService, ArtifactPinService, InstantiationType.Eager);
CommandsRegistry.register(CREATE_ARTIFACT_SESSION_COMMAND_ID, createArtifactSession);
CommandsRegistry.register(OPEN_CREATED_ARTIFACT_COMMAND_ID, (accessor, sessionId, threadId, id) => {
	if (typeof sessionId === 'string' && typeof threadId === 'string' && typeof id === 'string') return openChatArtifact(accessor, sessionId, threadId, id);
});

CommandsRegistry.register(openLinkedArtifactCommand, async (accessor, value) => {
	const link = typeof value === 'string' ? parseArtifactLink(URI.parse(value)) : undefined;
	if (!link) throw new Error(localize({ bundle: 'ash.artifacts', key: 'invalidLink' }, 'This artifact link is invalid.'));
	if (link.workspace.id !== accessor.get(IWorkspaceContextService).getWorkspace().id) return false;
	const { type, id } = link.identity;
	if (!await accessor.get(ICommandService).executeCommand<boolean>(openArtifactCommands[type], id)) {
		throw new Error(localize('sessions.artifacts.linkUnavailable', 'This artifact is unavailable.'));
	}
	return true;
});

registerEditorPane({
	id: ArtifactsView.ID, name: localize('sessions.library.title', 'Your library'),
	canOpen: input => input.resource.scheme === 'ash-artifacts' && input.resource.path === '/page' ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => options.instantiationService!.createInstance(ArtifactsView),
});
registerEditorPane({
	id: ArtifactEditor.ID, name: 'Artifact',
	canOpen: input => input.resource.scheme === 'ash-artifacts' && input.resource.path !== '/page' && input.editorId === ArtifactEditor.ID ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => options.instantiationService!.createInstance(ArtifactEditor),
});

CommandsRegistry.register('sessions.show.artifacts', (accessor, source) => openArtifacts(accessor, entryOpenOptions(source)));
CommandsRegistry.register('sessions.restore.artifacts', restoreArtifactMode);
CommandsRegistry.register('sessions.artifacts.openMode', (accessor, value) => {
	const workspace = typeof value === 'string' && getArtifactWorkspace(value);
	if (!workspace) { throw new TypeError(localize('sessions.artifacts.invalidMode', 'Invalid Artifacts document mode.')); }
	return workspace.open(accessor);
});
const openArtifactsCommand = 'sessions.open.artifacts';
for (const menu of [Menus.ActivityBarItemToolbar, Menus.ActivityBarContext]) {
	MenusRegistry.appendMenuItem(menu, {
		submenu: Menus.NewArtifact,
		title: localize2('sessions.artifacts.new', 'New artifact'),
		icon: Lxicon.add,
		group: 'navigation',
		when: ActivityBarItemContext.isEqualTo(openArtifactsCommand),
	});
}

for (const [order, kind] of chatCreationKinds.entries()) {
	const addId = `sessions.artifacts.addToChat.${kind}`;
	CommandsRegistry.register(addId, accessor => addArtifactToChat(accessor, kind));
	MenusRegistry.appendMenuItem(Menus.AddArtifactToChat, {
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

registerAction2(class OpenArtifacts extends Action2 {
	constructor() {
		super({
			id: openArtifactsCommand,
			title: localize2('sessions.library.title', 'Your library'),
			icon: Lxicon.library,
			toggled: ContextKeyExpr.has('sessions.activity.artifactsSelected'),
			menu: { id: Menus.ActivityBar, group: 'navigation', order: 45, when: ContextKeyExpr.notEquals(AgentWindowModeContext.key, 'code') },
		});
	}
	public override async run(accessor: ServicesAccessor, source?: unknown): Promise<void> {
		if (accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key) !== 'chat') return;
		await accessor.get(ICommandService).executeCommand('sessions.show.artifacts', source);
	}
});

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
			const page = ArtifactWorkspaceHost.getFocused(focused) ?? ArtifactsView.getFocused(focused);
			if (!page) { return undefined; }
			return new AccessibleContentProvider(AccessibleViewProviderId.Artifacts, { type }, () => type === AccessibleViewType.Help ? `${localize('sessions.artifacts.help', 'Your library\nUse Left and Right to move between Artifacts, Chats and Assets. Press Enter or Space to open a tab. In Assets, import files or add text. Open Filter assets and choose Type to filter by image, file or text. Open a card to edit its name or text, or save a copy of a file. Select the checkboxes under previews to add multiple items to a collection. Open a folder to browse a collection. An asset can belong to several collections. Removing it from the last one returns it to the Assets tab alongside the folders. In Chats, search by title and press Enter on a chat to open it. In Artifacts, use Hide to move the creation shortcuts into New. Open New and choose Pin to page to restore the row. Searching and filtering temporarily hide the row. When the row overflows, Scroll left and Scroll right reveal more cards. Press Enter on a creation card to select its type in New Chat. The editor opens when the first content is saved. Press Enter on the Artifact menu beside the title to open the available actions. Use Up and Down to move through the menu and Escape to return to the menu button. If Rename is available, choose it or double-click the title to edit it in place. Press Enter to save or Escape to cancel. In an artifact editor, the window title bar contains the open tabs, Add Tab, Maximize editor, Restore split view and Toggle Side Panel. Add Tab lists the available artifact types. Open the Artifact menu beside the title and choose Export. Toggle Side Panel hides the editor and returns focus to the chat. Use it again to restore the same tabs. The properties button opens the properties panel for the current artifact. Press Enter on a generated artifact to return to the chat that created it. Open its file from that chat. Other saved work opens in its editor. Search filters by title or folder name. Sort and filter opens a menu with Sort by, Owner and Type submenus. Use Right to open a submenu and Left to return; Escape closes the menu and returns focus to its button. Sort by Last edited, Date created or Name, in ascending or descending order. Owner and Type filters combine with search. Reset filters restores the defaults. Hover or focus a saved card to reveal More actions, or press Shift+F10. Move to searches or creates a folder. Cards show the last modified date, or the creation date when no modification date is available; opening a file does not change its date. Missing dates sort last. Choose Grid view or List view to change how artifacts appear. Your library returns to the catalog and retains each workspace. The window title bar Back and Forward buttons revisit pages and restore the selected artifact workspace. In Chat, New Document creates a Word document (.docx). In Code, open a Markdown file to edit its source or use Arkdown. All editable artifacts save automatically. Export creates a separate copy. Preview supports Left and Right to change slides and Escape to return.')}\n\n${page.getWorkspaceAccessibilityHelp() ?? ''}${page.getAccessibleContent()}` : page.getAccessibleContent(), () => focused.focus(), AccessibilityVerbositySettingId.Artifacts);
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
