import { CREATE_ARTIFACT_SESSION_COMMAND_ID } from '../../../common/sessionCommands.js';
import { getActiveElement } from '../../../../base/browser/dom.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { URI } from '../../../../base/common/uri.js';
import { Action2, MenuId, MenusRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService, CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { entryOpenOptions } from '../../../services/agentWindow/common/agentWindowService.js';
import { parseArtifactLink } from '../../../../platform/artifactIntegrations/common/artifactLink.js';
import { openArtifactCommands, openLinkedArtifactCommand, type ArtifactWorkspaceId } from '../common/artifactWorkspace.js';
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
import { Menus } from '../../../browser/menus.js';
import { ArtifactEditorView, ArtifactEditorPane } from './artifactEditor.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { chatCreationKinds } from '../../../../workbench/services/sessions/common/session.js';
import { creationIcons, getArtifactTitle } from './artifactKindPresentation.js';
import { ActivityBarItemContext, AgentWindowModeContext } from '../../../common/contextkeys.js';
import { getArtifactWorkspace } from './artifactWorkspaceRegistry.js';
import { openArtifacts } from './artifactWorkspaceOpener.js';
import { ArtifactPins, IArtifactPins } from './artifactPins.js';
import { createArtifactSession } from './newArtifactAction.js';
import './artifactCanvasWorkspaces.js';

registerSingleton(IArtifactPins, ArtifactPins, InstantiationType.Eager);
CommandsRegistry.register(CREATE_ARTIFACT_SESSION_COMMAND_ID, createArtifactSession);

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

registerEditorPane({ id: 'sessions.editor.artifacts', name: 'Artifacts', canOpen: input => input.resource.scheme === 'ash-artifacts' && input.resource.path === '/page' ? EditorPaneMatch.Default : EditorPaneMatch.None, create: options => options.instantiationService!.createInstance(ArtifactEditorPane) });

CommandsRegistry.register('sessions.show.artifacts', (accessor, source) => openArtifacts(accessor, page => page.showHome(), entryOpenOptions(source)));
CommandsRegistry.register('sessions.restore.artifacts', (accessor, source) => openArtifacts(accessor, undefined, { source: source === 'restore' ? source : undefined, restoreCommand: 'sessions.restore.artifacts' }));
CommandsRegistry.register('sessions.artifacts.openMode', (accessor, value) => {
	if (typeof value !== 'string' || !getArtifactWorkspace(value)) { throw new TypeError(localize('sessions.artifacts.invalidMode', 'Invalid Artifacts document mode.')); }
	return openArtifacts(accessor, page => page.openMode(value as ArtifactWorkspaceId), { restoreCommand: 'sessions.restore.artifacts' });
});
const openArtifactsCommand = 'sessions.open.artifacts';
const newArtifactMenu = new MenuId('SessionsNewArtifact');
for (const menu of [Menus.ActivityBarItemToolbar, Menus.ActivityBarContext]) {
	MenusRegistry.appendMenuItem(menu, {
		submenu: newArtifactMenu,
		title: localize2('sessions.artifacts.new', 'New artifact'),
		icon: Lxicon.add,
		group: 'navigation',
		when: ActivityBarItemContext.isEqualTo(openArtifactsCommand),
	});
}

for (const [order, kind] of chatCreationKinds.entries()) {
	const id = `${CREATE_ARTIFACT_SESSION_COMMAND_ID}.${kind}`;
	CommandsRegistry.register(id, accessor => accessor.get(ICommandService).executeCommand(CREATE_ARTIFACT_SESSION_COMMAND_ID, kind));
	MenusRegistry.appendMenuItem(newArtifactMenu, {
		command: { id, title: getArtifactTitle(kind), icon: creationIcons[kind] },
		group: 'navigation',
		order,
	});
}

registerAction2(class OpenArtifacts extends Action2 {
	constructor() {
		super({
			id: openArtifactsCommand,
			title: localize2('sessions.artifacts.title', 'Artifacts'),
			icon: Lxicon.artifacts,
			toggled: { condition: ContextKeyExpr.has('sessions.activity.artifactsSelected'), icon: Lxicon.artifactsFilled },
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
			const page = ArtifactEditorView.getFocused(focused);
			if (!page) { return undefined; }
			return new AccessibleContentProvider(AccessibleViewProviderId.Artifacts, { type }, () => type === AccessibleViewType.Help ? `${localize('sessions.artifacts.help', 'Artifacts\nUse Tab and Shift+Tab to reach filters, search, view options, creation cards and your existing work. Press Enter on a creation card to select its type in New Chat. Send the first message to create and open the artifact. When the title is a button, press Enter to open the available artifact actions. Use Up and Down to move through the menu and Escape to return to the title. If Rename is available, choose it or double-click the title to edit it in place. Press Enter to save or Escape to cancel. In an artifact editor, use Left and Right in the window title bar to reach Export, Maximize editor, Restore split view, or Close editor. Close editor returns to the chat. Show Secondary Side Bar opens canvas properties when available. Press Enter on a generated artifact to return to the chat that created it. Open its file from that chat. Other saved work opens in its editor. Use Left and Right to move between All, Yours and Shared with you. Press Enter or Space to apply the focused filter. Search filters titles. Sort and filter opens a menu with Sort by, Owner and Type submenus. Use Right to open a submenu and Left to return; Escape closes the menu and returns focus to its button. Sort by Last edited, Date created or Name, in ascending or descending order. Owner and Type filters combine with search. Reset filters restores the defaults. Cards show the last modified date, or the creation date when no modification date is available; opening a file does not change its date. Missing dates sort last. Layout grid switches your work between grid and list views. The Artifacts navigation item returns home and retains each workspace. The window title bar Back and Forward buttons revisit pages and restore the selected artifact workspace. In Chat, New Document creates a Word document (.docx). In Code, open a Markdown file to edit its source or use Arkdown. All editable artifacts save automatically. Export creates a separate copy. Preview supports Left and Right to change slides and Escape to return.')}\n\n${page.getWorkspaceAccessibilityHelp() ?? ''}${page.getAccessibleContent()}` : page.getAccessibleContent(), () => focused.focus(), AccessibilityVerbositySettingId.Artifacts);
		},
	});
}
