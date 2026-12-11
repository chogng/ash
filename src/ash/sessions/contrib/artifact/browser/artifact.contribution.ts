import { buildOpenSessionLinkUri } from '../../../../platform/agentHost/common/openSessionLink.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IArtifactCatalogService } from '../../../../workbench/services/artifactCatalog/common/artifactCatalogService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { OPEN_ARTIFACT_CONVERSATION_COMMAND_ID, CREATE_ARTIFACT_SESSION_COMMAND_ID } from '../../../common/sessionCommands.js';
import { OPEN_EXTERNAL_CHAT_CONVERSATION_COMMAND_ID } from '../../../common/chatWorkspace.js';
import { getActiveElement } from '../../../../base/browser/dom.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { URI } from '../../../../base/common/uri.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService, CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { parseArtifactLink } from '../../../../platform/artifactIntegrations/common/artifactLink.js';
import { artifactNavigationContainerId, openArtifactCommands, openLinkedArtifactCommand, type ArtifactWorkspaceId } from '../common/artifactWorkspace.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Menus } from '../../../browser/menus.js';
import { ArtifactEditorView, ArtifactEditorPane } from './artifactEditor.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { ViewContainerLocation } from '../../../../workbench/common/views.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';
import { SessionsViewRegistry } from '../../../common/views.js';
import { getArtifactWorkspace } from './artifactWorkspaceRegistry.js';
import { openArtifacts } from './artifactWorkspaceOpener.js';
import { ArtifactPins, IArtifactPins } from './artifactPins.js';
import { ArtifactNavigationView } from './artifactNavigationView.js';
import { createArtifactSession } from './newArtifactAction.js';
import { IArtifactTools } from '../../../services/appTools/common/artifactTools.js';
import { ArtifactTools } from './artifactTools.js';
import './artifactCanvasWorkspaces.js';

registerSingleton(IArtifactPins, ArtifactPins, InstantiationType.Eager);
registerSingleton(IArtifactTools, ArtifactTools, InstantiationType.Delayed);
CommandsRegistry.register(CREATE_ARTIFACT_SESSION_COMMAND_ID, createArtifactSession);

const artifactTitle = localize('sessions.artifacts.title', 'Artifacts');
SessionsViewRegistry.registerViewContainer({ id: artifactNavigationContainerId, title: artifactTitle, location: ViewContainerLocation.Sidebar, order: 9 });
SessionsViewRegistry.registerViews(artifactNavigationContainerId, [{
	id: `${artifactNavigationContainerId}.view`, title: artifactTitle, ctorDescriptor: new SyncDescriptor(ArtifactNavigationView), canToggleVisibility: false,
}]);

CommandsRegistry.register(openLinkedArtifactCommand, async (accessor, value) => {
	const link = typeof value === 'string' ? parseArtifactLink(URI.parse(value)) : undefined;
	if (!link) throw new Error(localize({ bundle: 'ash.artifacts', key: 'invalidLink' }, 'This artifact link is invalid.'));
	if (link.workspace.id !== accessor.get(IWorkspaceContextService).getWorkspace().id) return false;
	const { type, id } = link.identity;
	if (!await accessor.get(ICommandService).executeCommand<boolean>(openArtifactCommands[type], type === 'table' ? `table:${id}` : id)) {
		throw new Error(localize('sessions.artifacts.linkUnavailable', 'This artifact is unavailable.'));
	}
	return true;
});

CommandsRegistry.register(OPEN_ARTIFACT_CONVERSATION_COMMAND_ID, async (accessor, id) => {
	if (typeof id !== 'string' || !/^[a-f0-9]{64}$/u.test(id)) throw new TypeError('Invalid generated file identity');
	const opener = accessor.get(IOpenerService);
	const commands = accessor.get(ICommandService);
	const files = accessor.get(IArtifactCatalogService);
	await files.refresh();
	const source = files.files.find(file => file.id === id)?.source;
	if (!source) throw new Error(localize({ bundle: 'ash.artifacts', key: 'artifactUnavailable' }, 'This artifact is unavailable.'));
	if (source.providerId === LOCAL_AGENT_HOST_PROVIDER_ID && source.accountId === null) {
		if (await opener.open(buildOpenSessionLinkUri(source.sessionId, source.threadId, 'local'), { fromUserGesture: true })) return;
	} else if (source.accountId && CommandsRegistry.getCommand(OPEN_EXTERNAL_CHAT_CONVERSATION_COMMAND_ID)) {
		if (await commands.executeCommand<boolean>(OPEN_EXTERNAL_CHAT_CONVERSATION_COMMAND_ID, source.providerId, source.accountId, source.sessionId)) return;
	}
	throw new Error(localize('sessions.artifacts.sourceConversationUnavailable', 'The conversation that created this artifact is unavailable.'));
});

registerEditorPane({ id: 'sessions.editor.artifacts', name: 'Artifacts', canOpen: input => input.resource.scheme === 'ash-artifacts' && input.resource.path === '/page' ? EditorPaneMatch.Default : EditorPaneMatch.None, create: options => options.instantiationService!.createInstance(ArtifactEditorPane) });

CommandsRegistry.register('sessions.show.artifacts', (accessor, source) => openArtifacts(accessor, page => page.showHome(), { source: source === 'restore' ? source : undefined }));
CommandsRegistry.register('sessions.restore.artifacts', (accessor, source) => openArtifacts(accessor, undefined, { source: source === 'restore' ? source : undefined, restoreCommand: 'sessions.restore.artifacts' }));
CommandsRegistry.register('sessions.artifacts.openMode', (accessor, value) => {
	if (typeof value !== 'string' || !getArtifactWorkspace(value)) { throw new TypeError(localize('sessions.artifacts.invalidMode', 'Invalid Artifacts document mode.')); }
	return openArtifacts(accessor, page => page.openMode(value as ArtifactWorkspaceId), { restoreCommand: 'sessions.restore.artifacts' });
});
registerAction2(class OpenArtifacts extends Action2 {
	constructor() {
		super({
			id: 'sessions.open.artifacts',
			title: localize2('sessions.artifacts.title', 'Artifacts'),
			icon: Lxicon.artifacts,
			toggled: { condition: ContextKeyExpr.has('sessions.activity.artifactsSelected'), icon: Lxicon.artifactsFilled },
			menu: { id: Menus.ActivityBar, group: 'navigation', order: 45, when: ContextKeyExpr.notEquals(AgentWindowModeContext.key, 'code') },
		});
	}
	public override async run(accessor: ServicesAccessor): Promise<void> {
		if (accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key) !== 'chat') return;
		await accessor.get(ICommandService).executeCommand('sessions.show.artifacts');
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
		when: type === AccessibleViewType.Help ? ContextKeyExpr.or(ContextKeyExpr.has('sessionsArtifactsFocused'), ContextKeyExpr.has('sessionsArtifactNavigationFocused')) : ContextKeyExpr.has('sessionsArtifactsFocused'),
		getProvider: accessor => {
			const focused = getActiveElement(accessor.get(ILayoutService).activeContainer.ownerDocument) as HTMLElement;
			if (type === AccessibleViewType.Help && focused.closest('.ash-sessions-sidebar-links')) {
				return new AccessibleContentProvider(AccessibleViewProviderId.Artifacts, { type }, () => localize('sessions.artifacts.sidebarHelp', 'Use Tab and Shift+Tab to move between artifact types. Press Enter or Space to show that type in the gallery.'), () => focused.focus(), AccessibilityVerbositySettingId.Artifacts);
			}
			const page = ArtifactEditorView.getFocused(focused);
			if (!page) { return undefined; }
			return new AccessibleContentProvider(AccessibleViewProviderId.Artifacts, { type }, () => type === AccessibleViewType.Help ? `${localize('sessions.artifacts.help', 'Artifacts\nUse Tab and Shift+Tab to reach filters, search, view options, creation cards and your existing work. Press Enter on a creation card to create a blank artifact and open its Ash conversation. Ask Ash to generate or edit content in the open artifact. When the title is a button, press Enter to open the available artifact actions. Use Up and Down to move through the menu and Escape to return to the title. If Rename is available, choose it or double-click the title to edit it in place. Press Enter to save or Escape to cancel. In an artifact editor, use Left and Right in the window title bar to reach Export, Maximize editor, Restore split view, or Close editor. Close editor returns to the conversation. Show Secondary Side Bar opens canvas properties when available. Press Enter on a generated artifact to return to the conversation that created it. Open its file from that conversation. Other saved work opens in its editor. Use Left and Right to move between All, Yours and Shared with you. Press Enter or Space to apply the focused filter. Search filters titles. Sort and filter opens a menu with Sort by, Owner and Type submenus. Use Right to open a submenu and Left to return; Escape closes the menu and returns focus to its button. Sort by Last edited, Date created or Name, in ascending or descending order. Owner and Type filters combine with search. Reset filters restores the defaults. Cards show the last modified date, or the creation date when no modification date is available; opening a file does not change its date. Missing dates sort last. Layout grid switches your work between grid and list views. The Artifacts navigation item returns home and retains each workspace. The window title bar Back and Forward buttons revisit pages and restore the selected artifact workspace. In the Command Palette, Choose Docs editor sets the editor preference and can open a blank document. New Docs use Markdown with formatted document or source editing according to the Docs editor preference. All editable artifacts save automatically. Export creates a separate copy. Preview supports Left and Right to change slides and Escape to return.')}\n\n${page.getWorkspaceAccessibilityHelp() ?? ''}${page.getAccessibleContent()}` : page.getAccessibleContent(), () => focused.focus(), AccessibilityVerbositySettingId.Artifacts);
		},
	});
}
