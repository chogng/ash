import { importArtifactCommand, importArtifactSource, pickArtifactSource } from './artifactSource.js';
import { registerAssetFileHandler } from '../../assets/browser/assetEditor.js';
import { ArtifactDraftEditor } from './artifactDraftEditor.js';
import { getActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ArtifactDraftService } from './artifactDraftService.js';
import { IArtifactDraftService } from '../common/artifactDraftService.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { ISessionArtifactActions } from '../../../../workbench/contrib/chat/browser/agentSessions/agentSessionsService.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ArtifactSessionBindings } from './artifactSessionBindings.js';
import { ArtifactHost } from './artifactHost.js';
import { IArtifactHost } from '../../../services/artifact/common/artifactHost.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';
import { artifactDetailsWhen, toggleArtifactDetails } from './artifactProperties.js';
import { CREATE_ARTIFACT_SESSION_COMMAND_ID, EXPORT_CREATED_ARTIFACT_COMMAND_ID, OPEN_CREATED_ARTIFACT_COMMAND_ID, SHARE_CREATED_ARTIFACT_COMMAND_ID } from '../../../common/sessionCommands.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { URI } from '../../../../base/common/uri.js';
import { Action2, MenuId, MenuRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { AuxiliaryBarVisibleContext } from '../../../../workbench/common/contextkeys.js';
import { ICommandService, CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { parseArtifactLink } from '../../../../platform/artifactIntegrations/common/artifactLink.js';
import { openArtifactCommands, openLinkedArtifactCommand } from '../common/artifactWorkspace.js';
import { artifactChatInputCommand } from './artifactChatInput.js';
import './artifactComments.js';
import { registerArtifactTitleActions } from './artifactTitleActions.js';
import { registerArtifactShareAction } from './artifactToolbarActions.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ArtifactsWidget, prepareArtifactCatalog, registerArtifactCatalogActions } from './artifactsWidget.js';
import { librarySectionRegistry } from '../../library/browser/library.js';
import { openLibraryCommand } from '../../library/common/library.js';
import { chatCreationKinds } from '../../../../workbench/services/sessions/common/session.js';
import { creationIcons, getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { ActivityBarItemContext, SessionsEntryDetailsContext, SessionsEditorToolContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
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
registerArtifactTitleActions();
registerArtifactShareAction();
registerSingleton(ISessionArtifactActions, ArtifactSessionBindings, InstantiationType.Eager);
registerWorkbenchContribution(ArtifactSessionBindings.ID, WorkbenchPhase.AfterRestored, accessor => {
	accessor.get(ISessionArtifactActions);
	return Disposable.None;
});
registerSingleton(IArtifactHost, ArtifactHost, InstantiationType.Delayed);
registerSingleton(IArtifactPinService, ArtifactPinService, InstantiationType.Eager);
CommandsRegistry.register(CREATE_ARTIFACT_SESSION_COMMAND_ID, createArtifactSession);
CommandsRegistry.register(artifactChatInputCommand.id, artifactChatInputCommand.handler);
for (const [command, action] of [[OPEN_CREATED_ARTIFACT_COMMAND_ID, 'open'], [EXPORT_CREATED_ARTIFACT_COMMAND_ID, 'export'], [SHARE_CREATED_ARTIFACT_COMMAND_ID, 'share']] as const) {
	CommandsRegistry.register(command, (accessor, sessionId, threadId, id) => {
		if (typeof sessionId === 'string' && typeof threadId === 'string' && typeof id === 'string') return runChatArtifactAction(accessor, action, sessionId, threadId, id);
	});
}

CommandsRegistry.register(openLinkedArtifactCommand, async (accessor, value) => {
	const link = typeof value === 'string' ? parseArtifactLink(URI.parse(value)) : undefined;
	if (!link) throw new Error(localize({ bundle: 'ash.artifacts', key: 'invalidLink' }, 'This artifact link is invalid.'));
	if (link.workspace.id !== accessor.get(IWorkspaceContextService).getWorkspace().id) return false;
	const { type, id } = link.identity;
	if (!await accessor.get(ICommandService).executeCommand<boolean>(openArtifactCommands[type], id, 'link', link.slide ?? link.location)) {
		throw new Error(localize('sessions.artifacts.linkUnavailable', 'This artifact is unavailable.'));
	}
	return true;
});

for (const menu of [Menus.ActivityBarItemToolbar, Menus.ActivityBarContext]) {
	MenuRegistry.appendMenuItem(menu, {
		submenu: Menus.NewArtifact,
		title: localize2('sessions.artifacts.new', 'New artifact'),
		icon: Lxicon.addLarge,
		group: 'navigation',
		when: ActivityBarItemContext.isEqualTo(openLibraryCommand),
	});
}

CommandsRegistry.register(importArtifactCommand.id, pickArtifactSource);
for (const menu of [Menus.NewArtifact, Menus.EditorAddTab]) {
	MenuRegistry.appendMenuItem(menu, {
		command: { ...importArtifactCommand, icon: Lxicon.upload },
		group: '2_import',
		when: menu === Menus.EditorAddTab ? SessionsEditorToolContext.isEqualTo('artifacts') : undefined,
	});
}
registerAssetFileHandler({
	icon: Lxicon.upload,
	matches: file => /\.ash$/iu.test(file.fileName),
	open: (services, file, signal) => importArtifactSource(services, file.blob, signal),
});

for (const [order, kind] of chatCreationKinds.entries()) {
	const addId = `sessions.artifacts.addToChat.${kind}`;
	CommandsRegistry.register(addId, accessor => addArtifactToChat(accessor, kind));
	MenuRegistry.appendMenuItem(Menus.EditorAddTab, {
		when: SessionsEditorToolContext.isEqualTo('artifacts'),
		command: { id: addId, title: getArtifactTitle(kind), icon: creationIcons[kind] },
		group: 'navigation', order,
	});
	const id = `${CREATE_ARTIFACT_SESSION_COMMAND_ID}.${kind}`;
	CommandsRegistry.register(id, accessor => accessor.get(ICommandService).executeCommand(CREATE_ARTIFACT_SESSION_COMMAND_ID, kind));
	MenuRegistry.appendMenuItem(Menus.NewArtifact, {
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

registerSingleton(IArtifactDraftService, ArtifactDraftService, InstantiationType.Delayed);
for (const type of [AccessibleViewType.Help, AccessibleViewType.View]) {
	AccessibleViewRegistry.register({
		type, priority: 95, name: `sessionsArtifactDrafts${type}`,
		getProvider: (_accessor, focused) => {
			if (!isHTMLElement(focused)) return undefined;
			const pane = ArtifactDraftEditor.getFocused(focused);
			if (!pane) return undefined;
			return new AccessibleContentProvider(AccessibleViewProviderId.Artifacts, { type },
				() => type === AccessibleViewType.Help ? pane.getAccessibilityHelp() : pane.getAccessibleContent(),
				() => focused.focus(), AccessibilityVerbositySettingId.Artifacts);
		},
	});
}

function hideArtifactDetails(accessor: ServicesAccessor): void {
	const layout = accessor.get(IAgentWorkbenchLayoutService);
	if (!layout.isPartVisible('auxiliarybar')) return;
	const hadFocus = layout.mainContainer.querySelector('[data-part="auxiliarybar"]')?.contains(getActiveElement(layout.mainContainer.ownerDocument));
	layout.hidePart('auxiliarybar');
	if (hadFocus) accessor.get(IEditorService).focusActiveEditor();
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
		if (layout.isPartVisible('auxiliarybar')) hideArtifactDetails(accessor);
		else layout.showPart('auxiliarybar');
	}
});

registerAction2(class CloseArtifactDetails extends Action2 {
	constructor() {
		super({
			id: 'sessions.artifacts.closeDetails',
			title: localize2('sessions.artifacts.closeProperties', 'Close Properties'),
			icon: Lxicon.closeLarge,
			precondition: ContextKeyExpr.and(artifactDetailsWhen, AuxiliaryBarVisibleContext.isEqualTo(true)),
			menu: { id: MenuId.AuxiliaryBarTitle, when: artifactDetailsWhen, group: 'navigation', order: 100 },
		});
	}
	public override run(accessor: ServicesAccessor): void {
		hideArtifactDetails(accessor);
	}
});
