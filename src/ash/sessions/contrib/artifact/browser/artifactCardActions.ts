import { SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun } from '../../../../base/common/observable.js';
import { extUri } from '../../../../base/common/resources.js';
import { localize, localize2 } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { MenusRegistry, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { parseArtifactKey } from '../../../../platform/artifactIntegrations/common/artifactLink.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr, type IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { menuDeleteKey, Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { readArtifactSessionBindings, removeArtifactSessionBindings } from '../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { EXPORT_CREATED_ARTIFACT_COMMAND_ID, SHARE_CREATED_ARTIFACT_COMMAND_ID } from '../../../common/sessionCommands.js';
import { artifactNameMaxLength, isArtifactName } from '../common/artifactWorkspace.js';
import { shareCommand } from '../../share/browser/share.js';
import { registerLibraryItemMenu } from '../../library/browser/libraryActions.js';
import { artifactCardId, type ArtifactCard } from './artifactCatalog.js';
import { ArtifactFolders } from './artifactFolders.js';
import { IArtifactPinService } from './artifactPinService.js';
import { clearActiveArtifact } from '../common/artifactStorage.js';
import { artifactCommands, ArtifactTitleActions } from './artifactTitleActions.js';

const cardCommands = {
	...artifactCommands,
	export: { id: 'sessions.artifacts.export', title: localize2('sessions.artifacts.export', 'Export'), icon: Lxicon.downloadTray },
	duplicate: { id: 'sessions.artifacts.duplicate', title: localize2('sessions.artifacts.duplicate', 'Duplicate'), icon: Lxicon.copyLarge },
};

type CardTarget = Partial<Record<keyof typeof cardCommands, () => void | Promise<void>>> & { shareSource?: ArtifactCard['shareSource']; };

export function registerArtifactCardActions(): void {
	MenusRegistry.appendMenuItem(Menus.ChatArtifactCardToolbar, {
		command: { id: SHARE_CREATED_ARTIFACT_COMMAND_ID, title: shareCommand.title, icon: shareCommand.icon },
		group: 'navigation', order: 1,
	});
	MenusRegistry.appendMenuItem(Menus.ChatArtifactCardToolbar, {
		command: { ...cardCommands.export, id: EXPORT_CREATED_ARTIFACT_COMMAND_ID },
		group: 'navigation', order: 2,
	});
	registerLibraryItemMenu(Menus.ArtifactCardToolbar, Menus.ArtifactCardContext);
	const placements = [
		['pin', 1, 'P'], ['unpin', 1, 'P'], ['rename', 2, 'R'], ['duplicate', 3], ['export', 4],
		['delete', 1, menuDeleteKey],
	] as const;
	for (const [key, order, menuShortcut] of placements) {
		const command = cardCommands[key];
		CommandsRegistry.register(command.id, (_accessor, target) => {
			const run = (target as CardTarget | undefined)?.[key];
			if (typeof run === 'function') return run();
		});
		MenusRegistry.appendMenuItem(Menus.ArtifactCardContext, {
			command, group: key === 'delete' ? '4_manage' : '2_organize', order, menuShortcut,
			when: ContextKeyExpr.has(`artifactCard.${key}`),
		});
	}
	MenusRegistry.appendMenuItem(Menus.ArtifactCardContext, {
		command: shareCommand, group: '2_organize', order: 5, when: ContextKeyExpr.has('artifactCard.shareSource'),
	});
	MenusRegistry.appendMenuItem(Menus.ArtifactCardContext, {
		submenu: Menus.ArtifactCardMoveTo, title: localize2('sessions.artifacts.moveTo', 'Move to'),
		icon: Lxicon.moveTo, group: '2_organize', order: 6,
	});
}

export class ArtifactCardActions {
	private readonly shared: ArtifactTitleActions;
	readonly folders: ArtifactFolders;

	constructor(
		@IInstantiationService instantiation: IInstantiationService,
		@IArtifactPinService private readonly pins: IArtifactPinService,
		@IDialogService private readonly dialogs: IDialogService,
		@IAccessibilityService private readonly accessibility: IAccessibilityService,
		@IEditorPart private readonly editors: IEditorPart,
		@IStorageService private readonly storage: IStorageService,
	) {
		this.shared = instantiation.createInstance(ArtifactTitleActions);
		this.folders = instantiation.createInstance(ArtifactFolders);
	}

	bind(card: ArtifactCard, context: IContextKeyService, store: DisposableStore): CardTarget {
		const identity = card.workspaceKey ? parseArtifactKey(card.workspaceKey) : undefined;
		const target: CardTarget = {};
		const { title } = card;
		if (card.rename) target.rename = async () => {
			const result = await this.dialogs.input({
				message: localize('sessions.artifacts.renameTitle', 'Rename artifact'), inputs: [{ value: title }],
				primaryButton: artifactCommands.rename.title.value,
			});
			if (!result.confirmed) return;
			const name = result.values?.[0]?.trim();
			if (!isArtifactName(name)) throw new Error(localize('sessions.artifacts.invalidName', 'Enter a name of up to 200 characters.'));
			if (name === title) return;
			await card.rename?.(name);
			this.accessibility.status(localize('sessions.artifacts.renamed', 'Artifact renamed to {0}.', name));
		};
		if (card.duplicate) target.duplicate = async () => {
			const copyName = (source: string) => localize('sessions.artifacts.copyName', 'Copy of {0}', source);
			const available = artifactNameMaxLength - copyName('').length;
			const name = copyName(title.slice(0, available).replace(/[\uD800-\uDBFF]$/u, '').trimEnd());
			await card.duplicate?.(name);
			this.accessibility.status(localize('sessions.artifacts.duplicated', 'Created {0}.', name));
		};
		if (card.export) target.export = card.export.bind(card);
		if (card.shareSource) target.shareSource = card.shareSource;
		if (card.delete) target.delete = () => this.shared.delete(title, () => this.deleteCard(card), card.shareSource?.resource);

		for (const key of Object.keys(target)) context.setContext(`artifactCard.${key}`, true);
		if (identity) {
			target.pin = () => this.pins.setPinned(identity, true);
			target.unpin = () => this.pins.setPinned(identity, false);
			store.add(autorun(reader => {
				const pinned = this.pins.has(identity, reader);
				context.bufferChangeEvents(() => {
					context.setContext('artifactCard.pin', !pinned);
					context.setContext('artifactCard.unpin', pinned);
				});
			}));
		}
		return target;
	}

	/** The caller has already confirmed deletion, either here or with a session. */
	async deleteCard(card: ArtifactCard, canDelete?: () => Promise<boolean>): Promise<void> {
		const identity = card.workspaceKey ? parseArtifactKey(card.workspaceKey) : undefined;
		const resource = card.editorResource ?? card.resource;
		let closedEditor = false;
		if (resource) {
			for (const group of this.editors.groups) {
				for (const { editor: input } of [...group.editors]) {
					if (!extUri.isEqual(input.resource, resource)) continue;
					closedEditor = true;
					if (!await group.closeEditor(input)) {
						throw new Error(localize('sessions.artifacts.closeFailed', 'Close the artifact before deleting it.'));
					}
				}
			}
		}
		if (closedEditor && canDelete && !await canDelete()) throw new Error('Artifact changed before deletion');
		await card.delete?.();
		if (identity) this.pins.setPinned(identity, false);
		if (resource) {
			const removed = new Set([resource.toString()]);
			for (const binding of readArtifactSessionBindings(this.storage)) {
				if (extUri.isEqual(binding.resource, resource)) removeArtifactSessionBindings(this.storage, binding.sessionId, removed);
			}
			clearActiveArtifact(this.storage, resource, identity?.type ?? 'docs', identity?.id);
		}
		this.folders.move(artifactCardId(card));
	}

	getActions(card: ArtifactCard, actions: readonly IAction[]): readonly IAction[] {
		return actions.map(action =>
			action instanceof SubmenuItemAction && action.item.submenu === Menus.ArtifactCardMoveTo
				? new SubmenuAction(action.id, action.label, this.folders.actions(artifactCardId(card)), action.icon)
				: action);
	}
}
