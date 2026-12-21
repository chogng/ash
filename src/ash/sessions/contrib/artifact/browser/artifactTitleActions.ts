import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Event } from '../../../../base/common/event.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { AppServerAvailableContext } from '../../../../workbench/common/contextkeys.js';
import { buildArtifactLink, type ArtifactIdentity } from '../../../../platform/artifactIntegrations/common/artifactLink.js';
import { handoffArtifactToCodeCommand } from '../common/artifactWorkspace.js';
import { IArtifactPinService } from './artifactPinService.js';

export const artifactCommands = {
	pin: { id: 'sessions.artifacts.pin', title: localize2('sessions.artifacts.pin', 'Pin to sidebar'), icon: Lxicon.pin },
	unpin: { id: 'sessions.artifacts.unpin', title: localize2('sessions.artifacts.unpin', 'Unpin from sidebar'), icon: Lxicon.unpin },
	rename: { id: 'sessions.artifacts.rename', title: localize2('sessions.artifacts.rename', 'Rename'), icon: Lxicon.edit },
	copyLink: { id: 'sessions.artifacts.copyLink', title: localize2('sessions.artifacts.copyLink', 'Copy link'), icon: Lxicon.link },
	delete: { id: 'sessions.artifacts.delete', title: localize2('sessions.artifacts.deleteAction', 'Delete…'), icon: Lxicon.trash, destructive: true },
} as const;

function titleAction(key: keyof typeof artifactCommands, run: IAction['run']): IAction {
	const command = artifactCommands[key];
	return { ...command, label: command.title.value, enabled: true, tooltip: '', run };
}

export interface ArtifactTitleTarget {
	readonly title: string;
	readonly identity?: ArtifactIdentity;
	readonly exportActions?: readonly IAction[];
	readonly getCodeAttachment?: () => { readonly name: string; readonly content: string; };
	readonly showVersions?: () => Promise<void>;
	readonly popOut?: () => Promise<void>;
	readonly rename?: () => void;
	readonly delete?: () => Promise<void>;
}

/** Projects the operations supplied by the selected editor and its document owner. */
export class ArtifactTitleActions {
	readonly onDidChangeHandoffAvailability: Event<void>;

	constructor(
		@IAccessibilityService private readonly accessibility: IAccessibilityService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@ICommandService private readonly commands: ICommandService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IDialogService private readonly dialogs: IDialogService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IArtifactPinService private readonly pins: IArtifactPinService,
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

	getActions(target: ArtifactTitleTarget): readonly IAction[] {
		const { identity, getCodeAttachment, popOut, rename, delete: deleteArtifact } = target;
		const openActions: IAction[] = [];
		const editActions: IAction[] = [];
		if (identity) {
			openActions.push(titleAction('copyLink', () => this.copyLink(this.link(identity))));
		}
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
				run: () => this.commands.executeCommand(handoffArtifactToCodeCommand, getCodeAttachment()),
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
		const deleteActions = deleteArtifact ? [titleAction('delete', () => this.delete(target.title, deleteArtifact))] : [];
		return Separator.join(openActions, editActions, deleteActions);
	}

	link(identity: ArtifactIdentity): string {
		return buildArtifactLink(identity, this.workspace.getWorkspace()).toString();
	}

	async copyLink(link: string): Promise<void> {
		await this.clipboard.writeText(link);
		this.accessibility.status(localize('sessions.artifacts.linkCopied', 'Artifact link copied to clipboard.'));
	}

	async delete(title: string, deleteArtifact: () => Promise<void>): Promise<void> {
		const result = await this.dialogs.confirm({
			message: localize('sessions.artifacts.deleteConfirm', 'Delete artifact “{0}”?', title),
			detail: localize('sessions.artifacts.deleteDetail', 'The artifact and its saved content will be permanently deleted.'),
			primaryButton: localize('sessions.artifacts.delete', 'Delete'),
			destructive: true,
		});
		if (!result.confirmed) return;
		await deleteArtifact();
		this.accessibility.status(localize('sessions.artifacts.deleted', 'Deleted artifact {0}.', title));
	}
}
