import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import type { URI } from '../../../../base/common/uri.js';
import { Event } from '../../../../base/common/event.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { isRecord } from '../../../../base/common/types.js';
import { localize, localize2 } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { MenuId, MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { AppServerAvailableContext } from '../../../../workbench/common/contextkeys.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IChatSessionNavigationService } from '../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { ILifecycleService } from '../../../../workbench/services/lifecycle/common/lifecycle.js';
import type { ArtifactIdentity } from '../../../../platform/artifactIntegrations/common/artifactLink.js';
import { handoffArtifactToCodeCommand } from '../common/artifactWorkspace.js';
import { IShareLinkService } from '../../share/browser/share.js';
import { IArtifactPinService } from './artifactPinService.js';

export const artifactCommands = {
	pin: { id: 'sessions.artifacts.pin', title: localize2('sessions.artifacts.pin', 'Pin to sidebar'), icon: Lxicon.pin },
	unpin: { id: 'sessions.artifacts.unpin', title: localize2('sessions.artifacts.unpin', 'Unpin from sidebar'), icon: Lxicon.unpin },
	rename: { id: 'sessions.artifacts.rename', title: localize2('sessions.artifacts.rename', 'Rename'), icon: Lxicon.edit },
	delete: { id: 'sessions.artifacts.delete', title: localize2('sessions.artifacts.deleteAction', 'Delete…'), icon: Lxicon.trash, destructive: true },
} as const;

export const artifactTitleMenu = new MenuId('sessions.artifacts.titleActions');
export const showArtifactTitleMenu = new RawContextKey<boolean>('sessions.artifacts.showTitleMenu', false);

export function registerArtifactTitleActions(): void {
	CommandsRegistry.register(handoffArtifactToCodeCommand, handoffArtifactToCode);
	MenusRegistry.appendMenuItem(Menus.ArtifactEditorToolbar, {
		submenu: artifactTitleMenu, title: localize2('sessions.artifacts.titleActions', 'Artifact menu'), icon: Lxicon.toolBarMore,
		group: 'navigation', order: -1, when: showArtifactTitleMenu.isEqualTo(true),
	});
}

async function handoffArtifactToCode(accessor: ServicesAccessor, value: unknown): Promise<void> {
	if (!isRecord(value) || typeof value.name !== 'string' || !value.name.trim() || typeof value.content !== 'string') {
		throw new TypeError('Invalid artifact attachment');
	}
	const { name, content } = value;
	const context = accessor.get(IContextKeyService);
	const config = accessor.get(IConfigurationService);
	const lifecycle = accessor.get(ILifecycleService);
	const available = () => !lifecycle.willShutdown && context.getValue(AppServerAvailableContext.key) && !config.getValue<boolean>(ChatAIDisabledSettingId);
	if (!available()) return;
	const commands = accessor.get(ICommandService);
	const view = accessor.get(ISessionsService);
	const chats = accessor.get(IChatSessionNavigationService);
	const revision = view.navigationRevision;
	const target = await accessor.get(ISessionsManagementService).resolveNewSessionTarget();
	if (!available() || revision !== view.navigationRevision) return;
	await commands.executeCommand('sessions.open.code', 'conversation');
	if (!available() || context.getValue(AgentWindowModeContext.key) !== 'code') return;
	view.openNewSession(undefined, target);
	chats.appendToActiveDraft('', undefined, { id: 'artifact-handoff', name, kind: 'file', resolve: async () => ({ name, content }) });
}

function titleAction(key: keyof typeof artifactCommands, run: IAction['run']): IAction {
	const command = artifactCommands[key];
	return { ...command, label: command.title.value, enabled: true, tooltip: '', run };
}

export interface ArtifactTitleTarget {
	readonly title: string;
	readonly identity?: ArtifactIdentity;
	readonly shareResource?: URI;
	readonly exportActions?: readonly IAction[];
	readonly getCodeAttachment?: () => { readonly name: string; readonly content: string; } | Promise<{ readonly name: string; readonly content: string; }>;
	readonly showVersions?: () => Promise<void>;
	readonly popOut?: () => Promise<void>;
	readonly documentActions?: readonly IAction[];
	readonly delete?: () => Promise<void>;
}

/** Projects the operations supplied by the selected editor and its document owner. */
export class ArtifactTitleActions {
	readonly onDidChangeHandoffAvailability: Event<void>;

	constructor(
		@IAccessibilityService private readonly accessibility: IAccessibilityService,
		@ICommandService private readonly commands: ICommandService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IDialogService private readonly dialogs: IDialogService,
		@IArtifactPinService private readonly pins: IArtifactPinService,
		@IShareLinkService private readonly shares: IShareLinkService,
	) {
		this.onDidChangeHandoffAvailability = Event.any(
			listener => contextKeys.onDidChangeContext(event => {
				if (event.keys.has(AppServerAvailableContext.key)) listener();
			}),
			listener => configuration.onDidChangeConfiguration(event => {
				if (event.affectsConfiguration(ChatAIDisabledSettingId)) listener();
			}),
		);
	}

	getActions(target: ArtifactTitleTarget, rename?: () => void): readonly IAction[] {
		const { identity, getCodeAttachment, popOut, delete: deleteArtifact } = target;
		const openActions: IAction[] = [];
		const editActions: IAction[] = [];
		if (target.exportActions?.length) {
			openActions.push(new SubmenuAction('sessions.artifacts.export', localize('sessions.artifacts.export', 'Export'), target.exportActions, Lxicon.downloadTray));
		}
		if (target.showVersions) {
			openActions.push({
				id: 'sessions.artifacts.versions', label: localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.title' }, 'Version history'), tooltip: '',
				icon: Lxicon.history, enabled: true, run: target.showVersions,
			});
		}
		if (getCodeAttachment && this.contextKeys.getValue(AppServerAvailableContext.key)
			&& this.configuration.getValue<boolean>(ChatAIDisabledSettingId) !== true) {
			openActions.push({
				id: handoffArtifactToCodeCommand, label: localize('sessions.artifacts.handoffToCode', 'Handoff to Ash Code'), tooltip: '',
				icon: Lxicon.code, enabled: true,
				run: async () => this.commands.executeCommand(handoffArtifactToCodeCommand, await getCodeAttachment()),
			});
		}
		if (popOut) {
			openActions.push({
				id: 'sessions.artifacts.popOut', label: localize('sessions.artifacts.popOut', 'Open in new window'), tooltip: '',
				icon: Lxicon.linkExternal, enabled: true, run: popOut,
			});
		}
		if (identity) {
			const pinned = this.pins.has(identity);
			editActions.push(titleAction(pinned ? 'unpin' : 'pin', () => this.pins.setPinned(identity, !pinned)));
		}
		if (rename) editActions.push(titleAction('rename', rename));
		const deleteActions = deleteArtifact ? [titleAction('delete', () => this.delete(target.title, deleteArtifact, target.shareResource))] : [];
		return Separator.join(target.documentActions ?? [], openActions, editActions, deleteActions);
	}

	async delete(title: string, deleteArtifact: () => Promise<void>, shareResource?: URI): Promise<void> {
		const link = shareResource && await this.shares.getShareLink(shareResource);
		const result = await this.dialogs.confirm({
			message: localize('sessions.artifacts.deleteConfirm', 'Delete artifact “{0}”?', title),
			detail: link
				? localize('sessions.artifacts.deleteSharedDetail', 'The public copy and the saved artifact will be deleted. This link will stop working.\n{0}', link.url)
				: localize('sessions.artifacts.deleteDetail', 'The artifact and its saved content will be permanently deleted.'),
			primaryButton: link ? localize('sessions.artifacts.deleteShared', 'Stop sharing and delete') : localize('sessions.artifacts.delete', 'Delete'),
			destructive: true,
		});
		if (!result.confirmed) return;
		if (link && shareResource) await this.shares.stopSharing(shareResource, link);
		await deleteArtifact();
		this.accessibility.status(localize('sessions.artifacts.deleted', 'Deleted artifact {0}.', title));
	}
}
